/**
 * network_client_worker — client-side network worker.
 *
 * Extends AbstractWorker so it shares all scene SharedArrayBuffers
 * (entity positions, components, camera, input) via the standard `init` message.
 *
 * Receives exactly one ADD_PEER message from NetworkWorkerBridge carrying
 * MessagePort proxies for the host's wReliable and wFast DataChannels:
 *   { type: MSG.ADD_PEER, peerId, reliablePort, fastPort }
 *
 * Incoming host messages are decoded on the worker's own event loop:
 *
 *   _onReliable — ordered channel:
 *     NET_MSG.SPAWN   → activates Transform + all entity-type components,
 *                       sets x/y, and updates activeEntitiesData.
 *     NET_MSG.DESPAWN → marks Transform inactive and removes from list.
 *
 *   _onFast — unordered channel:
 *     NET_MSG.SNAPSHOT → decodes full component dump for all entity slots.
 *                        Gives the client a complete memory mirror of the host.
 *
 * No logic_worker on the client; no instances created. All SAB writes are
 * direct typed-array assignments derived from the binary packets.
 *
 * The update() loop is currently a no-op — reserved for future client input.
 */

import { AbstractWorker } from './AbstractWorker.js';
import {
  MSG,
  SEND_BUF_BYTES,
  HDR_BYTES,
  MAX_PAYLOAD_BYTES,
  NET_MSG,
} from '../core/network/NetworkWorkerProtocol.js';
import { NETWORK_STATS } from './workers-utils.js';
import { Transform }      from '../components/Transform.js';
import { RigidBody }      from '../components/RigidBody.js';
import { SpriteRenderer } from '../components/SpriteRenderer.js';
import { Collider }       from '../components/Collider.js';
import { LightEmitter }   from '../components/LightEmitter.js';
import { ShadowCaster }   from '../components/ShadowCaster.js';
import { FlashComponent } from '../components/FlashComponent.js';
import { LightOccluder }  from '../components/LightOccluder.js';
import { addToActiveEntities, removeFromActiveEntities } from '../core/gameObjectActiveState.js';

// ---------------------------------------------------------------------------
// Component order — must be identical to network_host_worker.js.
// ---------------------------------------------------------------------------
const COMPONENT_ORDER = [
  Transform, RigidBody, SpriteRenderer, Collider,
  LightEmitter, ShadowCaster, FlashComponent, LightOccluder,
];

// ---------------------------------------------------------------------------
// Module-level state set during initialize()
// ---------------------------------------------------------------------------
const _sendBuf = new ArrayBuffer(SEND_BUF_BYTES); // reserved for future client→host

let _activeEntitiesData = null; // compact list — maintained here (no logic_worker)
let _typeIdComponents   = null; // Map<typeId, string[]> — component names per entity type

// ---------------------------------------------------------------------------
// Per-frame stats accumulators — reset in reportFPS() after writing to SAB.
// ---------------------------------------------------------------------------
let _frameFastBytes   = 0; // fast-channel bytes received this frame
let _frameFastPackets = 0; // snapshot packets decoded this frame
let _frameRelPackets  = 0; // reliable events (spawn/despawn) received this frame

// ---------------------------------------------------------------------------
// Full-snapshot schema — mirrors the host worker schema exactly.
// ---------------------------------------------------------------------------
let _schema    = [];
let _bpe       = 0;
let _maxPerPkt = 0;

/**
 * Builds the ordered schema list from COMPONENT_ORDER.
 * Must be called from initialize() after initializeCommonBuffers().
 */
function _buildSchema() {
  _schema = [];
  _bpe    = 0;

  for (const Comp of COMPONENT_ORDER) {
    if (!Comp?.ARRAY_SCHEMA) continue;
    for (const field of Object.keys(Comp.ARRAY_SCHEMA)) {
      const arr = Comp[field];
      if (!arr?.buffer) continue;

      let dget;
      if      (arr instanceof Uint8Array)   dget = 'getUint8';
      else if (arr instanceof Uint16Array)  dget = 'getUint16';
      else if (arr instanceof Uint32Array)  dget = 'getUint32';
      else if (arr instanceof Float32Array) dget = 'getFloat32';
      else if (arr instanceof Int32Array)   dget = 'getInt32';
      else continue;

      _schema.push({ arr, bpe: arr.BYTES_PER_ELEMENT, dget });
      _bpe += arr.BYTES_PER_ELEMENT;
    }
  }

  _maxPerPkt = _bpe > 0 ? Math.floor(MAX_PAYLOAD_BYTES / _bpe) : 0;
}

// ---------------------------------------------------------------------------
// Host channel references
// ---------------------------------------------------------------------------
let _hostPeerId   = null;
let _hostReliable = null;
let _hostFast     = null;

// ---------------------------------------------------------------------------
// Worker class
// ---------------------------------------------------------------------------

class NetworkClientWorker extends AbstractWorker {
  constructor() {
    super(self);
  }

  async initialize(data) {
    // Compact active-entities list — this worker is the sole writer (no logic_worker).
    _activeEntitiesData = this.activeEntitiesData ?? null;

    // Build typeId → component-name-array map from registeredClasses.
    // registeredClasses includes both entityType and components (string[]) — see
    // buildRegisteredClassesInfo in sceneWorkerBootstrap.js.
    _typeIdComponents = new Map();
    for (const reg of (this.registeredClasses ?? [])) {
      _typeIdComponents.set(reg.entityType, reg.components ?? []);
    }

    // Build snapshot schema after component arrays are initialized.
    _buildSchema();

    // Wire the stats SAB so reportFPS() can publish metrics.
    if (data.buffers?.networkStats) {
      this.stats = new Float32Array(data.buffers.networkStats);
    }

    this.reportLog(
      `NetworkClientWorker initialized — schema: ${_schema.length} fields, ` +
      `${_bpe} bytes/entity, ${_maxPerPkt} entities/packet`
    );
  }

  reportFPS() {
    if (!this.stats) return;
    this.stats[NETWORK_STATS.FPS]                        = this.currentFPS;
    this.stats[NETWORK_STATS.FAST_BYTES_PER_FRAME]       = _frameFastBytes;
    this.stats[NETWORK_STATS.FAST_PACKETS_PER_FRAME]     = _frameFastPackets;
    this.stats[NETWORK_STATS.RELIABLE_PACKETS_PER_FRAME] = _frameRelPackets;
    this.stats[NETWORK_STATS.PEER_COUNT]                 = _hostPeerId ? 1 : 0;
    this.stats[NETWORK_STATS.BYTES_PER_ENTITY]           = _bpe;
    _frameFastBytes = _frameFastPackets = _frameRelPackets = 0;
  }

  update(deltaTime, dtRatio) {
    // Future: send client input to host via _hostFast.
  }

  handleCustomMessage(data) {
    if (data.type === MSG.ADD_PEER) _initHost(data);
  }
}

// ---------------------------------------------------------------------------
// Host channel initialisation
// ---------------------------------------------------------------------------

function _initHost({ peerId, reliablePort, fastPort }) {
  _hostPeerId   = peerId;
  _hostReliable = reliablePort;
  _hostFast     = fastPort;
  reliablePort.onmessage = _onReliable;
  fastPort.onmessage     = _onFast;
  console.log(`[NetworkClientWorker] host proxy ready: ${peerId}`);
}

// ---------------------------------------------------------------------------
// Incoming message handlers
// ---------------------------------------------------------------------------

/**
 * Handles reliable (ordered) messages from the host.
 *
 * SPAWN packet (16 bytes):
 *   [0]     Uint8   type = 0x01
 *   [1]     Uint8   pad
 *   [2–3]   Uint16  entityTypeId  (LE)
 *   [4–5]   Uint16  entityIndex   (LE)
 *   [6–7]   Uint16  pad
 *   [8–11]  Float32 x             (LE)
 *   [12–15] Float32 y             (LE)
 *
 * DESPAWN packet (4 bytes):
 *   [0]     Uint8   type = 0x02
 *   [1]     Uint8   pad
 *   [2–3]   Uint16  entityIndex   (LE)
 */
function _onReliable({ data }) {
  if (!(data instanceof ArrayBuffer)) return;
  const dv   = new DataView(data);
  const type = dv.getUint8(0);

  _frameRelPackets++;

  if (type === NET_MSG.SPAWN) {
    const typeId      = dv.getUint16(2, true);
    const entityIndex = dv.getUint16(4, true);
    const x           = dv.getFloat32(8,  true);
    const y           = dv.getFloat32(12, true);

    // Activate the `active` flag of every component this entity type uses.
    // self[name] resolves the component class from global scope (put there by
    // exposeComponentsGlobally during initializeCommonBuffers).
    // Transform is always present regardless of entity type.
    for (const name of (_typeIdComponents?.get(typeId) ?? [])) {
      const Comp = self[name];
      if (Comp?.active) Comp.active[entityIndex] = 1;
    }
    Transform.active[entityIndex] = 1;
    Transform.x[entityIndex]      = x;
    Transform.y[entityIndex]      = y;

    // Add to the compact list so pre_render_worker iterates this entity.
    addToActiveEntities(_activeEntitiesData, entityIndex);

  } else if (type === NET_MSG.DESPAWN) {
    const entityIndex = dv.getUint16(2, true);
    Transform.active[entityIndex] = 0;
    removeFromActiveEntities(_activeEntitiesData, entityIndex);
  }
}

/**
 * Handles fast (unordered) full-component snapshot packets from the host.
 *
 * Packet format:
 *   [0]     Uint8   type = 0x03  (NET_MSG.SNAPSHOT)
 *   [1]     Uint8   packetIdx    (used to compute entityStart = packetIdx × _maxPerPkt)
 *   [2–3]   Uint16  bodyByteLen  (LE — bytes in body section)
 *   [4+]    body    N × _bpe bytes, one block per entity slot
 *
 * Each _bpe-byte block contains every field of every component in COMPONENT_ORDER,
 * in the same order used by the host when packing. The entity slot index is implicit:
 *   entityStart + slotOffset, where entityStart = packetIdx × _maxPerPkt.
 */
function _onFast({ data }) {
  if (!(data instanceof ArrayBuffer)) return;
  const dv = new DataView(data);
  if (dv.getUint8(0) !== NET_MSG.SNAPSHOT) return;
  if (_schema.length === 0 || _bpe === 0) return;

  _frameFastBytes   += data.byteLength;
  _frameFastPackets += 1;

  const packetIdx   = dv.getUint8(1);
  const byteLen     = dv.getUint16(2, true);
  const entityStart = packetIdx * _maxPerPkt;
  const entityCount = (byteLen / _bpe) | 0;

  for (let slot = 0; slot < entityCount; slot++) {
    const entityIdx = entityStart + slot;
    const entityBase = HDR_BYTES + slot * _bpe;
    let fieldOff = 0;

    for (let k = 0; k < _schema.length; k++) {
      const { arr, bpe, dget } = _schema[k];
      arr[entityIdx] = dv[dget](entityBase + fieldOff, true);
      fieldOff += bpe;
    }
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
new NetworkClientWorker();

/**
 * network_host_worker — authoritative host-side network worker.
 *
 * Extends AbstractWorker so it shares all scene SharedArrayBuffers
 * (entity positions, components, camera, input) via the standard `init` message.
 *
 * Peers arrive via MessagePort proxies sent from NetworkWorkerBridge:
 *   { type: MSG.ADD_PEER,    peerId, reliablePort, fastPort }  — new client connected
 *   { type: MSG.REMOVE_PEER, peerId }                         — client disconnected
 *
 * Each frame update() calls two routines:
 *
 *   _drainSpawnQueue() — reads spawn/despawn ring-buffer events written by logic workers
 *                        via NetworkQueue.registerSpawn/registerDespawn, and sends each
 *                        event as a compact ArrayBuffer to all connected clients over
 *                        their reliable (ordered) DataChannel port.
 *
 *   _sendSnapshot()    — packs ALL fields of ALL component arrays for EVERY entity slot
 *                        into a stream of 1400-byte packets and broadcasts them to all
 *                        clients over the fast (unordered) DataChannel port.
 *                        This gives the client a complete memory mirror of the host's
 *                        component SABs every frame. Optimization deferred.
 *
 * Binary protocol constants live in NetworkWorkerProtocol.js (NET_MSG / NET_QUEUE).
 */

import { AbstractWorker } from './AbstractWorker.js';
import {
  MSG,
  HDR_BYTES,
  MAX_PAYLOAD_BYTES,
  SEND_BUF_BYTES,
  NET_MSG,
} from '../core/network/NetworkWorkerProtocol.js';
import { NETWORK_STATS } from './workers-utils.js';
import { NetworkQueue } from '../core/network/NetworkQueue.js';
import { Transform }      from '../components/Transform.js';
import { RigidBody }      from '../components/RigidBody.js';
import { SpriteRenderer } from '../components/SpriteRenderer.js';
import { Collider }       from '../components/Collider.js';
import { LightEmitter }   from '../components/LightEmitter.js';
import { ShadowCaster }   from '../components/ShadowCaster.js';
import { FlashComponent } from '../components/FlashComponent.js';
import { LightOccluder }  from '../components/LightOccluder.js';

// ---------------------------------------------------------------------------
// Component order — must match exactly in network_client_worker.js.
// Object.keys() iteration order is insertion-order for string keys in V8,
// so both workers derive an identical schema from the same ARRAY_SCHEMA defs.
// ---------------------------------------------------------------------------
const COMPONENT_ORDER = [
  Transform, RigidBody, SpriteRenderer, Collider,
  LightEmitter, ShadowCaster, FlashComponent, LightOccluder,
];

// ---------------------------------------------------------------------------
// Spawn/despawn packet buffers (reliable channel) — pre-allocated, reused.
//
//  SPAWN (16 bytes):
//    [0]     Uint8   type = 0x01
//    [1]     Uint8   pad
//    [2–3]   Uint16  entityTypeId  (LE)
//    [4–5]   Uint16  entityIndex   (LE)
//    [6–7]   Uint16  pad
//    [8–11]  Float32 x             (LE)
//    [12–15] Float32 y             (LE)
//
//  DESPAWN (4 bytes):
//    [0]     Uint8   type = 0x02
//    [1]     Uint8   pad
//    [2–3]   Uint16  entityIndex   (LE)
// ---------------------------------------------------------------------------
const _spawnBuf  = new ArrayBuffer(16);
const _spawnDV   = new DataView(_spawnBuf);
const _despawnBuf = new ArrayBuffer(4);
const _despawnDV  = new DataView(_despawnBuf);

// ---------------------------------------------------------------------------
// Snapshot buffer (fast channel) — full component-field dump.
//
//  Header (HDR_BYTES = 4 bytes):
//    [0]     Uint8   type = 0x03  (NET_MSG.SNAPSHOT)
//    [1]     Uint8   packetIdx    (0-based within this frame; used by client to
//                                  compute entityStart = packetIdx × _maxPerPkt)
//    [2–3]   Uint16  bodyByteLen  (LE — bytes written after the header)
//
//  Body: N × _bpe bytes, where each entity's block contains every field of
//        every component in COMPONENT_ORDER, packed in DataView LE order.
// ---------------------------------------------------------------------------
const _snapBuf = new ArrayBuffer(SEND_BUF_BYTES);
const _snapDV  = new DataView(_snapBuf);

// ---------------------------------------------------------------------------
// Full-snapshot schema — built once in initialize() after component arrays
// are set up.  Each entry describes one typed-array field of one component.
// ---------------------------------------------------------------------------
let _schema    = [];   // { arr, bpe, dset } per field
let _bpe       = 0;   // bytes per entity (sum of all field bpe values)
let _maxPerPkt = 0;   // max entities per packet = floor(MAX_PAYLOAD_BYTES / _bpe)

/**
 * Builds the ordered schema list from COMPONENT_ORDER.
 * Must be called from initialize() after AbstractWorker.initializeCommonBuffers()
 * has populated all component static typed-array properties.
 */
function _buildSchema() {
  _schema = [];
  _bpe    = 0;

  for (const Comp of COMPONENT_ORDER) {
    if (!Comp?.ARRAY_SCHEMA) continue;
    for (const field of Object.keys(Comp.ARRAY_SCHEMA)) {
      const arr = Comp[field];
      if (!arr?.buffer) continue; // not initialized for this scene — skip

      let dset;
      if      (arr instanceof Uint8Array)   dset = 'setUint8';
      else if (arr instanceof Uint16Array)  dset = 'setUint16';
      else if (arr instanceof Uint32Array)  dset = 'setUint32';
      else if (arr instanceof Float32Array) dset = 'setFloat32';
      else if (arr instanceof Int32Array)   dset = 'setInt32';
      else continue;

      _schema.push({ arr, bpe: arr.BYTES_PER_ELEMENT, dset });
      _bpe += arr.BYTES_PER_ELEMENT;
    }
  }

  _maxPerPkt = _bpe > 0 ? Math.floor(MAX_PAYLOAD_BYTES / _bpe) : 0;
}

// ---------------------------------------------------------------------------
// Per-frame stats accumulators — reset in reportFPS() after writing to SAB.
// ---------------------------------------------------------------------------
let _frameFastBytes   = 0; // fast-channel bytes sent this frame
let _frameFastPackets = 0; // snapshot packets sent this frame
let _frameRelPackets  = 0; // reliable packets (spawn/despawn events) sent this frame

// ---------------------------------------------------------------------------
// Peer list
// ---------------------------------------------------------------------------
const _peers = [];

// ---------------------------------------------------------------------------
// Worker class
// ---------------------------------------------------------------------------

class NetworkHostWorker extends AbstractWorker {
  constructor() {
    super(self);
  }

  async initialize(data) {
    // Build schema AFTER initializeCommonBuffers has wired up all component arrays.
    _buildSchema();

    // Wire the stats SAB so reportFPS() can publish metrics.
    if (data.buffers?.networkStats) {
      this.stats = new Float32Array(data.buffers.networkStats);
    }

    this.reportLog(
      `NetworkHostWorker initialized — schema: ${_schema.length} fields, ` +
      `${_bpe} bytes/entity, ${_maxPerPkt} entities/packet`
    );
  }

  reportFPS() {
    if (!this.stats) return;
    this.stats[NETWORK_STATS.FPS]                        = this.currentFPS;
    this.stats[NETWORK_STATS.FAST_BYTES_PER_FRAME]       = _frameFastBytes;
    this.stats[NETWORK_STATS.FAST_PACKETS_PER_FRAME]     = _frameFastPackets;
    this.stats[NETWORK_STATS.RELIABLE_PACKETS_PER_FRAME] = _frameRelPackets;
    this.stats[NETWORK_STATS.PEER_COUNT]                 = _peers.length;
    this.stats[NETWORK_STATS.BYTES_PER_ENTITY]           = _bpe;
    _frameFastBytes = _frameFastPackets = _frameRelPackets = 0;
  }

  /**
   * Called every frame by AbstractWorker.gameLoop().
   * 1. Drain spawn/despawn events → reliable channel.
   * 2. Send full component snapshot → fast channel.
   */
  update(deltaTime, dtRatio) {
    if (_peers.length === 0) return;
    _drainSpawnQueue();
    _sendSnapshot(this.globalEntityCount);
  }

  handleCustomMessage(data) {
    switch (data.type) {
      case MSG.ADD_PEER:    _addPeer(data);          break;
      case MSG.REMOVE_PEER: _removePeer(data.peerId); break;
    }
  }
}

// ---------------------------------------------------------------------------
// Spawn / despawn queue drain
// ---------------------------------------------------------------------------

function _drainSpawnQueue() {
  const hdr = NetworkQueue._hdr;
  if (!hdr) return;

  const writeHead = Atomics.load(hdr, 0);
  const readHead  = hdr[1];
  const pending   = writeHead - readHead;
  if (pending <= 0) return;

  const i16 = NetworkQueue._i16;
  const f32 = NetworkQueue._f32;

  for (let n = 0; n < pending; n++) {
    const slot  = (readHead + n) & 255;
    const base  = 4 + slot * 8;
    const fbase = 2 + slot * 4;
    const type  = i16[base];

    if (type === NET_MSG.SPAWN) {
      _spawnDV.setUint8(0,   NET_MSG.SPAWN);
      _spawnDV.setUint8(1,   0);
      _spawnDV.setUint16(2,  i16[base + 1], true); // entityTypeId
      _spawnDV.setUint16(4,  i16[base + 2], true); // entityIndex
      _spawnDV.setUint16(6,  0, true);
      _spawnDV.setFloat32(8,  f32[fbase + 2], true); // x
      _spawnDV.setFloat32(12, f32[fbase + 3], true); // y
      for (let p = 0; p < _peers.length; p++) {
        _peers[p].reliablePort.postMessage(_spawnBuf);
      }
    } else if (type === NET_MSG.DESPAWN) {
      _despawnDV.setUint8(0,  NET_MSG.DESPAWN);
      _despawnDV.setUint8(1,  0);
      _despawnDV.setUint16(2, i16[base + 2], true); // entityIndex
      for (let p = 0; p < _peers.length; p++) {
        _peers[p].reliablePort.postMessage(_despawnBuf);
      }
    }
  }

  _frameRelPackets += pending;
  hdr[1] = writeHead;
}

// ---------------------------------------------------------------------------
// Full component snapshot broadcast
// ---------------------------------------------------------------------------

/**
 * Iterates ALL entity slots (0..globalEntityCount-1) — active and inactive —
 * and packs every field of every component in schema order into the snapshot
 * buffer. Flushes to all peers in MAX_PAYLOAD_BYTES chunks.
 *
 * The client reconstructs entity indices from packetIdx × _maxPerPkt + slotOffset,
 * so no per-entity index needs to be included in the body.
 *
 * @param {number} globalEntityCount  Total entity slots allocated for this scene.
 */
function _sendSnapshot(globalEntityCount) {
  if (_schema.length === 0 || _maxPerPkt === 0) return;

  let bodyOff   = 0; // bytes written into current packet body
  let packetIdx = 0;

  for (let i = 0; i < globalEntityCount; i++) {
    // Pack all schema fields for entity slot i
    let fieldOff = 0;
    for (let k = 0; k < _schema.length; k++) {
      const { arr, bpe, dset } = _schema[k];
      _snapDV[dset](HDR_BYTES + bodyOff + fieldOff, arr[i], true);
      fieldOff += bpe;
    }
    bodyOff += _bpe;

    if (bodyOff >= _maxPerPkt * _bpe) {
      _flushSnapshot(packetIdx++, bodyOff);
      bodyOff = 0;
    }
  }

  if (bodyOff > 0) {
    _flushSnapshot(packetIdx, bodyOff);
  }
}

function _flushSnapshot(packetIdx, byteLen) {
  _snapDV.setUint8(0,  NET_MSG.SNAPSHOT);
  _snapDV.setUint8(1,  packetIdx);
  _snapDV.setUint16(2, byteLen, true);
  _frameFastBytes   += HDR_BYTES + byteLen;
  _frameFastPackets += 1;
  for (let p = 0; p < _peers.length; p++) {
    _peers[p].fastPort.postMessage(_snapBuf);
  }
}

// ---------------------------------------------------------------------------
// Peer management
// ---------------------------------------------------------------------------

function _addPeer({ peerId, reliablePort, fastPort }) {
  reliablePort.onmessage = _onReliable;
  fastPort.onmessage     = _onFast;
  _peers.push({ peerId, reliablePort, fastPort });
  console.log(`[NetworkHostWorker] peer added: ${peerId} (total: ${_peers.length})`);
}

function _removePeer(peerId) {
  const i = _peers.findIndex(p => p.peerId === peerId);
  if (i === -1) return;
  try { _peers[i].reliablePort.close(); } catch (_) {}
  try { _peers[i].fastPort.close();     } catch (_) {}
  _peers.splice(i, 1);
  console.log(`[NetworkHostWorker] peer removed: ${peerId} (total: ${_peers.length})`);
}

// ---------------------------------------------------------------------------
// Incoming message handlers (client → host) — reserved for future use
// ---------------------------------------------------------------------------

function _onReliable({ data }) {}
function _onFast({ data }) {}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
new NetworkHostWorker();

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
 * The update() loop (60 fps via RAF) reads Transform SABs and broadcasts
 * a state snapshot to every client over their fastPort.
 * Incoming client messages (inputs, commands) arrive via reliablePort/fastPort
 * onmessage callbacks, which fire independently on the worker's event loop.
 *
 * Note on sending: port.postMessage(data) does a structured clone (one copy).
 * The pre-allocated _sendBuf is filled in place each frame then cloned on send —
 * no per-frame allocation on the worker side.
 */

import { AbstractWorker } from './AbstractWorker.js';
import { MSG, SEND_BUF_BYTES, HDR_BYTES } from '../core/network/NetworkWorkerProtocol.js';

// ---------------------------------------------------------------------------
// Module-level pre-allocated send buffer — filled each frame, never reallocated.
// ---------------------------------------------------------------------------
const _sendBuf     = new ArrayBuffer(SEND_BUF_BYTES);
const _sendHdr     = new Uint8Array(_sendBuf, 0, HDR_BYTES);
const _sendPayload = new Float32Array(_sendBuf, HDR_BYTES);

// ---------------------------------------------------------------------------
// Peer list — flat array for allocation-free indexed broadcast in update().
// Each entry: { peerId: string, reliablePort: MessagePort, fastPort: MessagePort }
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
    this.reportLog('NetworkHostWorker initialized — waiting for peer connections');
  }

  /**
   * Called every frame by AbstractWorker.gameLoop().
   * Reads entity state from SABs, packs it into _sendBuf, and broadcasts
   * to all connected clients over their fastPort.
   *
   * @param {number} deltaTime - ms since last frame
   * @param {number} dtRatio   - deltaTime / 16.67 (normalized to 60 fps)
   */
  update(deltaTime, dtRatio) {
    if (_peers.length === 0) return;

    // TODO: Pack entity snapshot from Transform SABs into _sendPayload.
    // Example:
    //   _sendHdr[0] = 1; // MSG_TYPE_SNAPSHOT
    //   for (let i = 0; i < activeCount; i++) {
    //     _sendPayload[i * 3 + 0] = entityIndex;
    //     _sendPayload[i * 3 + 1] = Transform.x[entityIndex];
    //     _sendPayload[i * 3 + 2] = Transform.y[entityIndex];
    //   }

    for (let i = 0; i < _peers.length; i++) {
      // postMessage without transfer list = structured clone (one copy of _sendBuf).
      // The buffer is immediately reusable on the worker side after this call.
      _peers[i].fastPort.postMessage(_sendBuf);
    }
  }

  /**
   * Routes non-standard messages from the main thread (those with no `msg` field
   * fall through to this from AbstractWorker.handleMessage).
   */
  handleCustomMessage(data) {
    switch (data.type) {
      case MSG.ADD_PEER:    _addPeer(data);          break;
      case MSG.REMOVE_PEER: _removePeer(data.peerId); break;
    }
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
// Incoming message handlers
// ArrayBuffer arrives from the main-thread relay; wrap in a typed view (zero copy).
// ---------------------------------------------------------------------------

function _onReliable({ data }) {
  // TODO: decode reliable (ordered) messages from this client — e.g. game events.
  // const view = new Uint8Array(data);
  // const msgType = view[0]; ...
}

function _onFast({ data }) {
  // TODO: decode fast (unordered) messages — e.g. player input each frame.
  // const view = new Float32Array(data);
  // const inputX = view[0]; ...
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
new NetworkHostWorker();

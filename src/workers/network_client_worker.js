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
 * The update() loop (60 fps via RAF) reads local input state from SABs,
 * packs it into _sendBuf, and sends it to the host over fastPort.
 * Incoming host snapshots (entity state) arrive via onmessage callbacks.
 *
 * Note on sending: port.postMessage(data) does a structured clone (one copy).
 * The pre-allocated _sendBuf is filled in place each frame then cloned on send —
 * no per-frame allocation on the worker side.
 */

import { AbstractWorker } from './AbstractWorker.js';
import { MSG, SEND_BUF_BYTES, HDR_BYTES } from '../core/network/NetworkWorkerProtocol.js';

// ---------------------------------------------------------------------------
// Module-level pre-allocated send buffer
// ---------------------------------------------------------------------------
const _sendBuf     = new ArrayBuffer(SEND_BUF_BYTES);
const _sendHdr     = new Uint8Array(_sendBuf, 0, HDR_BYTES);
const _sendPayload = new Float32Array(_sendBuf, HDR_BYTES);

// ---------------------------------------------------------------------------
// Host channel references — set once when ADD_PEER arrives.
// ---------------------------------------------------------------------------
let _hostPeerId      = null;
let _hostReliable    = null; // MessagePort
let _hostFast        = null; // MessagePort

// ---------------------------------------------------------------------------
// Worker class
// ---------------------------------------------------------------------------

class NetworkClientWorker extends AbstractWorker {
  constructor() {
    super(self);
  }

  async initialize(data) {
    this.reportLog('NetworkClientWorker initialized — waiting for host channel proxy');
  }

  /**
   * Called every frame by AbstractWorker.gameLoop().
   * Reads local input from SABs, packs it into _sendBuf, and sends to host.
   *
   * @param {number} deltaTime - ms since last frame
   * @param {number} dtRatio   - deltaTime / 16.67 (normalized to 60 fps)
   */
  update(deltaTime, dtRatio) {
    if (!_hostFast) return;

    // TODO: Pack local input / command message into _sendBuf.
    // Example:
    //   _sendHdr[0] = 1; // MSG_TYPE_INPUT
    //   _sendPayload[0] = inputX;
    //   _sendPayload[1] = inputY;

    // postMessage without transfer = structured clone (one copy).
    _hostFast.postMessage(_sendBuf);
  }

  /**
   * Routes non-standard messages from the main thread.
   */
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
// ArrayBuffer arrives via the main-thread relay; wrap in a typed view (zero copy).
// ---------------------------------------------------------------------------

function _onReliable({ data }) {
  // TODO: decode reliable (ordered) messages from the host — e.g. game events, spawns.
  // const view = new Uint8Array(data);
  // const msgType = view[0]; ...
}

function _onFast({ data }) {
  // TODO: decode fast (unordered) state snapshot from the host.
  // Write received entity positions back into Transform SABs so the renderer
  // can display them without any main-thread involvement.
  // const view = new Float32Array(data);
  // Transform.x[entityIndex] = view[i * 3 + 1]; ...
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
new NetworkClientWorker();

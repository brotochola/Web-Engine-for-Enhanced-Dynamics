/**
 * NetworkWorkerBridge — wires DataChannel I/O into the network worker via MessageChannel proxies.
 *
 * RTCDataChannel objects cannot be transferred to a Worker after the event loop
 * has advanced past their creation (Chrome: "Transfers must occur on creation").
 * MessagePort has no such restriction, so we keep the DataChannels on the main
 * thread and bridge each one with a MessageChannel pair:
 *
 *   Incoming (DC → worker):
 *     dc.onmessage = e => port1.postMessage(e.data, [e.data])   // zero-copy ArrayBuffer transfer
 *
 *   Outgoing (worker → DC):
 *     port1.onmessage = e => dc.send(e.data)
 *
 * Only port2 is transferred to the worker — MessagePort is always transferable.
 *
 * The network worker (network_host_worker / network_client_worker) is created
 * and initialized by sceneWorkerBootstrap. This class is responsible only for
 * setting up the proxies once the worker is ready.
 */

import { MSG } from './NetworkWorkerProtocol.js';

export class NetworkWorkerBridge {
  /**
   * @param {import('./Network.js').Network} network
   * @param {Worker} worker - The already-initialized networkWorker from scene.workers
   */
  constructor(network, worker) {
    this._network = network;
    this._worker  = worker;
    this._unsub   = null;
    /** @type {Map<string, { relCh: MessageChannel, fastCh: MessageChannel, reliableDc: RTCDataChannel, fastDc: RTCDataChannel }>} */
    this._peerProxies = new Map();
  }

  /**
   * Subscribes to peer connection events and sets up MessageChannel proxies.
   *
   * Host:   subscribes to onPeerConnected so every future client gets proxied.
   * Client: already connected when scene loads — proxy set up immediately.
   */
  wire() {
    if (this._network.isHost) {
      this._unsub = this._network.onPeerConnected(peerId => this._transferPeer(peerId));
    } else if (this._network.isClient) {
      this._transferPeer(this._network._hostId ?? 'host');
    }
  }

  /**
   * Closes all proxied MessageChannel ports, removes DC onmessage handlers,
   * and removes the onPeerConnected subscription.
   * The underlying Worker is terminated by the scene's own destroy() path.
   */
  destroy() {
    if (this._unsub) {
      this._unsub();
      this._unsub = null;
    }

    for (const { relCh, fastCh, reliableDc, fastDc } of this._peerProxies.values()) {
      reliableDc.onmessage = null;
      fastDc.onmessage     = null;
      relCh.port1.onmessage  = null;
      fastCh.port1.onmessage = null;
      try { relCh.port1.close();  } catch (_) {}
      try { relCh.port2.close();  } catch (_) {}
      try { fastCh.port1.close(); } catch (_) {}
      try { fastCh.port2.close(); } catch (_) {}
    }
    this._peerProxies.clear();

    this._worker  = null;
    this._network = null;
  }

  /**
   * Retrieves the worker-dedicated DataChannels for a peer, creates a
   * MessageChannel proxy for each one, and transfers port2 to the worker.
   * The DC objects remain on the main thread throughout.
   * @param {string} peerId
   */
  _transferPeer(peerId) {
    if (!this._worker || !this._network) return;
    const chs = this._network.takeWorkerChannels(peerId);
    if (!chs) {
      console.warn(`[NetworkWorkerBridge] no worker channels available for peer ${peerId}`);
      return;
    }

    const { reliableDc, fastDc } = chs;

    // Reliable proxy
    const relCh = new MessageChannel();
    reliableDc.onmessage   = e => relCh.port1.postMessage(e.data, [e.data]);
    relCh.port1.onmessage  = e => reliableDc.send(e.data);

    // Fast proxy
    const fastCh = new MessageChannel();
    fastDc.onmessage       = e => fastCh.port1.postMessage(e.data, [e.data]);
    fastCh.port1.onmessage = e => fastDc.send(e.data);

    this._peerProxies.set(peerId, { relCh, fastCh, reliableDc, fastDc });

    // Transfer only MessagePorts — no timing constraints, always transferable
    this._worker.postMessage(
      { type: MSG.ADD_PEER, peerId, reliablePort: relCh.port2, fastPort: fastCh.port2 },
      [relCh.port2, fastCh.port2],
    );
    console.log(`[NetworkWorkerBridge] proxied channels for peer ${peerId}`);
  }

  /**
   * Tears down the proxy for a specific peer and notifies the worker.
   * Called by GameEngine when onPeerDisconnected fires.
   * @param {string} peerId
   */
  removePeer(peerId) {
    const proxy = this._peerProxies.get(peerId);
    if (!proxy) return;
    const { relCh, fastCh, reliableDc, fastDc } = proxy;
    reliableDc.onmessage = null;
    fastDc.onmessage     = null;
    relCh.port1.onmessage  = null;
    fastCh.port1.onmessage = null;
    try { relCh.port1.close();  } catch (_) {}
    try { fastCh.port1.close(); } catch (_) {}
    this._peerProxies.delete(peerId);

    if (this._worker) {
      this._worker.postMessage({ type: MSG.REMOVE_PEER, peerId });
    }
  }
}

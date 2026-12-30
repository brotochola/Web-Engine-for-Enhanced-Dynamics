// roomConnection.js: the direct connections of a room's host to each other page (WebRTC), on the page. A room code finds the other page through a
// signaling store (roomSignaling.js), and from then on the two talk to each other alone. The clients do not connect to one another.
//
// Two kinds of data channel:
// - `control`: ordered and reliable, one for the whole connection. The engine's named JSON messages (send, onMessage), the
//   game's in bytes (sendGame, onGame) and the pings.
// - `state`: reliable and unordered, one a scene. This class only makes it (openState) or hands it over as it arrives
//   (onState): the misc worker owns it (netWorker.js). Chrome lets a channel move to a worker only in the task that
//   made it or brought it, so whoever takes it transfers it at once.
//
// A connection that is cut is not given up at once: the host asks for another way to the same page (an ICE restart, through the
// store) every few seconds, and what was said meanwhile comes when it is back. After KEPT_MS that page is gone.
//
// What matters once connected is the connection itself. The store may go away (Firebase drops, a proxy cuts its socket)
// and nobody leaves the game for it: the first version threw out a player whose presence in the store was gone.

import {
  NET_MSG,
  NET_PROTOCOL_VERSION,
  decodeJsonMessage,
  encodeJsonMessage,
  encodeTimeMessage,
  formatRoomCode,
  generateRoomCode,
  netNow,
  normalizeRoomCode,
} from './netProtocol.js';
import { RoomSignaling } from './roomSignaling.js';
import { FirebaseStore, LocalStorageStore } from './signalingStore.js';

const DEFAULT_ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const CONTROL = 'control';
const STATE = 'state';
const PING_INTERVAL_MS = 1000;
/** The share of each new round trip in the smoothed one. */
const RTT_SHARE = 0.25;
const DEFAULT_JOIN_TIMEOUT_MS = 20000;
/** Cut for this long, the host looks for another way, and again; and for this long, the page is gone. */
const RESTART_MS = 3000;
const KEPT_MS = 30000;
/** NET_MSG.GAME, the load, and padding: the message begins aligned, for the typed arrays in it. */
const GAME_HEADER_BYTES = 8;
/** What every browser takes in one message of a data channel. */
const MOST_GAME_BYTES = 256 * 1024 - GAME_HEADER_BYTES;

/** RoomConnection.state. */
export const NET_STATE = Object.freeze({
  IDLE: 'idle',
  CONNECTING: 'connecting',
  HOSTING: 'hosting',
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
});

/** The signaling store `config.signaling` names, or the one it is. */
function makeStore({ signaling, firebase }) {
  if (signaling && typeof signaling === 'object') return signaling;
  if (signaling === 'local') return new LocalStorageStore();
  if (signaling === 'firebase' || (signaling === undefined && firebase)) return new FirebaseStore(firebase);
  throw new Error("network.signaling: 'firebase' (with network.firebase, the project's web config), 'local' (tabs of one browser) or a store");
}

function randomPeerId() {
  let id = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(9))) id += byte.toString(16).padStart(2, '0');
  return id;
}

/**
 * @typedef {object} PeerLink
 * @property {string} id
 * @property {RTCPeerConnection} pc
 * @property {RTCDataChannel | null} control
 * @property {boolean} open whether `control` is
 * @property {number} rttMs NaN before the first pong
 * @property {object[]} pendingCandidates the ICE candidates that came before the remote description
 * @property {Function[]} unsubs
 * @property {Function | null} onOpen
 * @property {number} cutAt when it was cut (performance.now), NaN while it is not
 * @property {ReturnType<typeof setInterval> | null} mending
 */

export class RoomConnection {
  /**
   * @param {object} config
   * @param {'firebase' | 'local' | object} [config.signaling] 'firebase' (the default with config.firebase), 'local' (tabs
   *   of one browser, through localStorage: to develop and to test), or a store (signalingStore.js has the interface)
   * @param {object} [config.firebase] the project's web config, with its databaseURL (Realtime Database)
   * @param {RTCIceServer[]} [config.iceServers] STUN and TURN; Google's STUN by default, none for 'local'
   * @param {'all' | 'relay'} [config.iceTransportPolicy] 'relay': through the TURN server alone, to try it
   * @param {number} [config.joinTimeoutMs]
   * @param {boolean} [config.log] each step of the connection to the console
   */
  constructor(config = {}) {
    this.myId = randomPeerId();
    this._store = makeStore(config);
    this._signaling = new RoomSignaling(this._store);
    this._iceServers = config.iceServers ?? (config.signaling === 'local' ? [] : DEFAULT_ICE_SERVERS);
    this._icePolicy = config.iceTransportPolicy ?? 'all';
    this._joinTimeoutMs = config.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS;
    /** How many may join the room that this page hosts. */
    this._maxPeers = 1;
    this._log = config.log === true;
    // A page that closes says so: else the other one waits ten seconds and more for the link to be given up.
    this._onPageHide = () => {
      for (const link of this._peers.values()) link.pc.close();
    };
    globalThis.window?.addEventListener('pagehide', this._onPageHide);

    /** @type {'host' | 'client' | null} */
    this.role = null;
    this.state = NET_STATE.IDLE;
    /** The room's code, normalized; '' outside a room. */
    this.roomCode = '';
    this.hostId = null;

    /** @type {Map<string, PeerLink>} */
    this._peers = new Map();
    this._unsubs = [];
    this._pingTimer = null;
    /** While leave() closes its own links: nobody left. */
    this._closing = false;
    this._listeners = { peerJoined: new Set(), peerLeft: new Set(), state: new Set(), rtt: new Set() };
    /** @type {Map<string, (peerId: string, data: any) => void>} */
    this._handlers = new Map();
    /**
     * A client's: takes the host's state channel in the task that brought it. Without one the channel is closed.
     * @type {((channel: RTCDataChannel, peerId: string) => void) | null}
     */
    this.onState = null;
    /**
     * Takes the game's messages: which load of a scene each is of, and its bytes.
     * @type {((peerId: string, load: number, bytes: Uint8Array) => void) | null}
     */
    this.onGame = null;
    this._gameOut = new Uint8Array(1024);
  }

  // --- The room ---

  get isHost() {
    return this.role === 'host';
  }

  get isClient() {
    return this.role === 'client';
  }

  /** XXXX-XXXX, or '' outside a room. */
  get displayCode() {
    return formatRoomCode(this.roomCode);
  }

  /** The pages connected to this one: for a client, its host. */
  get peerIds() {
    const out = [];
    for (const [id, link] of this._peers) if (link.open) out.push(id);
    return out;
  }

  /**
   * Make a room and host it.
   * @param {{ code?: string, maxPeers?: number }} [options] a code of one's own instead of a random one; how many may join (1)
   * @returns {Promise<string>} the code, as XXXX-XXXX
   */
  async host(options = {}) {
    this._assertIdle();
    const code = normalizeRoomCode(options.code || generateRoomCode());
    if (!code) throw new Error(`Network.createRoom: "${options.code}" is not a room code (8 letters and digits, like K7F2-Q9MX)`);
    this._maxPeers = Math.max(1, options.maxPeers ?? 1);
    this.role = 'host';
    this.roomCode = code;
    this.hostId = this.myId;
    this._setState(NET_STATE.CONNECTING);
    try {
      await this._signaling.enter(code, this.myId);
      if (!(await this._signaling.claimHost(this.myId))) throw new Error(`Network.createRoom: room ${formatRoomCode(code)} has a host already`);
    } catch (e) {
      await this._reset();
      throw e;
    }
    this._unsubs.push(
      this._signaling.watchPresenceAdded((peerId) => {
        if (peerId !== this.myId) this._hostConnect(peerId);
      }),
      this._signaling.watchPresenceRemoved((peerId) => this._presenceRemoved(peerId)),
    );
    this._startPings();
    this._setState(NET_STATE.HOSTING);
    this._debug(`hosting ${this.displayCode} as ${this.myId}`);
    return this.displayCode;
  }

  /**
   * Join a room; resolves once the control channel to its host is open.
   * @param {string} code as typed (case, spaces and dashes do not matter)
   */
  async join(code) {
    this._assertIdle();
    const room = normalizeRoomCode(code);
    if (!room) throw new Error(`Network.joinRoom: "${code}" is not a room code (8 letters and digits, like K7F2-Q9MX)`);
    this.role = 'client';
    this.roomCode = room;
    this._setState(NET_STATE.CONNECTING);
    try {
      await this._signaling.enter(room, this.myId);
      const host = await this._signaling.liveHost();
      if (!host) throw new Error(`Network.joinRoom: there is no room ${formatRoomCode(room)}, or its host left`);
      this.hostId = host;
      await this._clientConnect();
    } catch (e) {
      await this._signaling.leave(this.myId, false).catch(() => {});
      await this._reset();
      throw e;
    }
    this._startPings();
    this._setState(NET_STATE.CONNECTED);
  }

  /** Close every connection and leave the room. The handlers stay. */
  async leave() {
    if (this.roomCode) await this._signaling.leave(this.myId, this.isHost).catch(() => {});
    await this._reset();
  }

  /** leave(), and let go of the store and the handlers: the instance is done. */
  async destroy() {
    await this.leave();
    globalThis.window?.removeEventListener('pagehide', this._onPageHide);
    if (this._store.close) this._store.close();
    for (const set of Object.values(this._listeners)) set.clear();
    this._handlers.clear();
    this.onState = null;
  }

  // --- Events and messages ---

  /**
   * @param {'peerJoined' | 'peerLeft' | 'state' | 'rtt'} event with the peer's id, or the new state; 'rtt', the id and the ms
   * @param {Function} fn
   * @returns {() => void} stops hearing it
   */
  on(event, fn) {
    const set = this._listeners[event];
    if (!set) throw new Error(`RoomConnection.on: "${event}" is not an event (${Object.keys(this._listeners).join(', ')})`);
    set.add(fn);
    return () => set.delete(fn);
  }

  /** What to do with a named message: fn(peerId, data). One a name. */
  onMessage(name, fn) {
    this._handlers.set(name, fn);
  }

  /** A named JSON message to a peer, on the control channel. False when it is not connected. */
  send(peerId, name, data) {
    return this._sendTo(peerId, encodeJsonMessage(name, data));
  }

  /** send() to every peer connected. */
  broadcast(name, data) {
    const bytes = encodeJsonMessage(name, data);
    for (const id of this._peers.keys()) this._sendTo(id, bytes);
  }

  /** One of the game's messages (messageCodec.js), of load `load`. False when the peer is not connected. */
  sendGame(peerId, load, bytes) {
    if (bytes.length > MOST_GAME_BYTES) {
      throw new RangeError(`a message of ${Math.round(bytes.length / 1024)} KB: at most ${MOST_GAME_BYTES / 1024}. Give it in parts, or let networkSync carry it`);
    }
    const length = GAME_HEADER_BYTES + bytes.length;
    if (this._gameOut.length < length) this._gameOut = new Uint8Array(length * 2);
    this._gameOut[0] = NET_MSG.GAME;
    this._gameOut[1] = load;
    this._gameOut.set(bytes, GAME_HEADER_BYTES);
    return this._sendTo(peerId, this._gameOut.subarray(0, length));
  }

  /** A peer out: what was sent to it goes first. */
  drop(peerId) {
    setTimeout(() => this._dropPeer(peerId), 500);
  }

  /** The round trip to a peer in ms, smoothed; NaN before the first pong. */
  rtt(peerId) {
    const link = this._peers.get(peerId);
    return link ? link.rttMs : NaN;
  }

  /**
   * The host's: a state channel to a peer, or null when it is not connected. Transfer it in this same task.
   * @param {string} peerId
   * @returns {RTCDataChannel | null}
   */
  openState(peerId) {
    const link = this._peers.get(peerId);
    return link && link.open ? link.pc.createDataChannel(STATE, { ordered: false }) : null;
  }

  // --- The host's side of a connection ---

  _hostConnect(clientId) {
    if (this._peers.has(clientId)) return;
    if (this._peers.size >= this._maxPeers) {
      this._debug(`the room is full: ${clientId} is not answered`);
      return;
    }
    const pc = new RTCPeerConnection({ iceServers: this._iceServers, iceTransportPolicy: this._icePolicy });
    const link = this._newLink(clientId, pc);
    this._debug(`connecting to ${clientId}`);
    pc.onicecandidate = (e) => {
      if (e.candidate) this._signaling.sendCandidate(clientId, 'host', e.candidate.toJSON()).catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      this._debug(`${clientId}: ${pc.connectionState}`);
      this._mend(link);
    };
    this._wireControl(link, pc.createDataChannel(CONTROL));

    let pendingOfferId = null;
    pc.onnegotiationneeded = async () => {
      if (pc.signalingState !== 'stable') return;
      const offerId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      pendingOfferId = offerId;
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await this._signaling.clearAnswer(clientId);
        await this._signaling.sendOffer(clientId, {
          type: offer.type,
          sdp: offer.sdp,
          offerId,
          fromId: this.myId,
          protocol: NET_PROTOCOL_VERSION,
        });
      } catch (e) {
        console.error(`WeedJS network: the offer to ${clientId} failed:`, e);
      }
    };
    link.unsubs.push(
      this._signaling.watchAnswer(clientId, async ({ type, sdp, offerId }) => {
        if (offerId !== pendingOfferId || pc.signalingState !== 'have-local-offer') return;
        try {
          await pc.setRemoteDescription({ type, sdp });
          pendingOfferId = null;
          this._flushCandidates(link);
        } catch (e) {
          console.error(`WeedJS network: the answer from ${clientId} was not taken:`, e);
        }
      }),
      this._signaling.watchCandidates(clientId, 'client', (candidate) => {
        link.pendingCandidates.push(candidate);
        this._flushCandidates(link);
      }),
    );
  }

  /**
   * A peer is gone from the store. Before it connected, its page closed; once it is connected, only the store is gone
   * (Firebase removes the presence of whoever its socket drops), and the connection says whether the peer is.
   */
  _presenceRemoved(peerId) {
    const link = this._peers.get(peerId);
    if (link && !link.open) this._dropPeer(peerId);
  }

  // --- The client's side ---

  _clientConnect() {
    return new Promise((resolve, reject) => {
      const pc = new RTCPeerConnection({ iceServers: this._iceServers, iceTransportPolicy: this._icePolicy });
      const link = this._newLink(this.hostId, pc);
      let settled = false;
      const settle = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(
        () => settle(new Error('Network.joinRoom: no answer from the host (the room is full, or a network between the two blocks direct connections: see network.iceServers)')),
        this._joinTimeoutMs,
      );
      link.onOpen = () => settle(null);

      pc.onicecandidate = (e) => {
        if (e.candidate) this._signaling.sendCandidate(this.myId, 'client', e.candidate.toJSON()).catch(() => {});
      };
      pc.onconnectionstatechange = () => {
        this._debug(`host: ${pc.connectionState}`);
        const s = pc.connectionState;
        if (settled) this._mend(link);
        else if (s === 'failed' || s === 'closed') settle(new Error(`Network.joinRoom: the connection to the host ${s}`));
      };
      pc.ondatachannel = (e) => {
        if (e.channel.label === CONTROL) this._wireControl(link, e.channel);
        // In this task: later the channel can no longer move to the misc worker.
        else if (e.channel.label === STATE && this.onState !== null) this.onState(e.channel, link.id);
        else e.channel.close();
      };

      let lastOfferId = null;
      link.unsubs.push(
        this._signaling.watchCandidates(this.myId, 'host', (candidate) => {
          link.pendingCandidates.push(candidate);
          this._flushCandidates(link);
        }),
        this._signaling.watchOffer(this.myId, async ({ type, sdp, offerId, fromId, protocol }) => {
          if (offerId && offerId === lastOfferId) return;
          lastOfferId = offerId || null;
          if (protocol !== NET_PROTOCOL_VERSION) {
            settle(new Error(`Network.joinRoom: the host's page has network protocol ${protocol} and this one ${NET_PROTOCOL_VERSION}: reload both`));
            return;
          }
          if (fromId && fromId !== this.hostId) return; // a host that is gone
          try {
            await pc.setRemoteDescription({ type, sdp });
            this._flushCandidates(link);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await this._signaling.sendAnswer(this.myId, { type: answer.type, sdp: answer.sdp, offerId });
          } catch (e) {
            settle(e);
          }
        }),
      );
    });
  }

  // --- Links ---

  /** Its connection's state is another: one that is cut is waited for, and the host asks for another way (its pc makes an offer). */
  _mend(link) {
    const { pc } = link;
    const state = pc.connectionState;
    if (state === 'closed' || (state === 'failed' && !link.open)) {
      this._dropPeer(link.id);
      return;
    }
    if (state !== 'disconnected' && state !== 'failed') {
      if (state === 'connected') this._mended(link);
      return;
    }
    if (link.mending !== null) return;
    link.cutAt = performance.now();
    link.mending = setInterval(() => {
      if (performance.now() - link.cutAt > KEPT_MS) this._dropPeer(link.id);
      else if (this.isHost && pc.connectionState !== 'connecting') pc.restartIce();
    }, RESTART_MS);
  }

  _mended(link) {
    if (link.mending !== null) clearInterval(link.mending);
    link.mending = null;
    link.cutAt = NaN;
  }

  /** @returns {PeerLink} */
  _newLink(id, pc) {
    const link = { id, pc, control: null, open: false, rttMs: NaN, pendingCandidates: [], unsubs: [], onOpen: null, cutAt: NaN, mending: null };
    this._peers.set(id, link);
    return link;
  }

  _wireControl(link, channel) {
    channel.binaryType = 'arraybuffer';
    link.control = channel;
    channel.onmessage = (e) => this._receive(link, e.data);
    channel.onopen = () => {
      link.open = true;
      this._debug(`control channel open with ${link.id}`);
      if (link.onOpen) link.onOpen();
      this._emit('peerJoined', link.id);
    };
    channel.onclose = () => {
      if (link.open) this._dropPeer(link.id);
    };
  }

  _sendTo(peerId, bytes) {
    const link = this._peers.get(peerId);
    if (!link || !link.open || link.control.readyState !== 'open') return false;
    try {
      link.control.send(bytes);
      return true;
    } catch (e) {
      this._debug(`send to ${peerId} failed: ${e.message}`);
      return false;
    }
  }

  _receive(link, data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0) return;
    const bytes = new Uint8Array(data);
    if (bytes[0] === NET_MSG.JSON) {
      const msg = decodeJsonMessage(bytes);
      const fn = msg ? this._handlers.get(msg.name) : undefined;
      if (!fn) return;
      try {
        fn(link.id, msg.data);
      } catch (e) {
        console.error(`WeedJS network: the handler of "${msg.name}" threw:`, e);
      }
      return;
    }
    if (bytes[0] === NET_MSG.GAME) {
      if (bytes.length > GAME_HEADER_BYTES && this.onGame !== null) this.onGame(link.id, bytes[1], bytes.subarray(GAME_HEADER_BYTES));
      return;
    }
    if (data.byteLength < 9) return;
    const time = new DataView(data).getFloat64(1, true);
    if (bytes[0] === NET_MSG.PING) {
      this._sendTo(link.id, encodeTimeMessage(NET_MSG.PONG, time));
    } else if (bytes[0] === NET_MSG.PONG) {
      const sample = netNow() - time;
      link.rttMs = Number.isNaN(link.rttMs) ? sample : link.rttMs + RTT_SHARE * (sample - link.rttMs);
      this._emit('rtt', link.id, link.rttMs);
    }
  }

  _flushCandidates(link) {
    if (!link.pc.remoteDescription) return;
    while (link.pendingCandidates.length) {
      const init = link.pendingCandidates.shift();
      if (!init || !init.candidate) continue;
      const c = init.sdpMLineIndex == null && init.sdpMid == null ? { ...init, sdpMLineIndex: 0 } : init;
      link.pc.addIceCandidate(c).catch((e) => this._debug(`addIceCandidate: ${e.message}`));
    }
  }

  _dropPeer(peerId) {
    const link = this._peers.get(peerId);
    if (!link) return;
    this._peers.delete(peerId);
    this._mended(link);
    for (const unsub of link.unsubs) unsub();
    link.pc.close();
    // One's own leave() is no news.
    if (this._closing) return;
    if (this.isHost) this._signaling.clearConnection(peerId).catch(() => {});
    if (link.open) this._emit('peerLeft', peerId);
    if (this.isClient && peerId === this.hostId) this._setState(NET_STATE.DISCONNECTED);
  }

  _startPings() {
    if (this._pingTimer !== null) return;
    this._pingTimer = setInterval(() => {
      const bytes = encodeTimeMessage(NET_MSG.PING, netNow());
      for (const id of this._peers.keys()) this._sendTo(id, bytes);
    }, PING_INTERVAL_MS);
  }

  async _reset() {
    if (this._pingTimer !== null) clearInterval(this._pingTimer);
    this._pingTimer = null;
    for (const unsub of this._unsubs) unsub();
    this._unsubs = [];
    this._closing = true;
    try {
      for (const id of [...this._peers.keys()]) this._dropPeer(id);
    } finally {
      this._closing = false;
    }
    this.role = null;
    this.roomCode = '';
    this.hostId = null;
    this._setState(NET_STATE.IDLE);
  }

  _assertIdle() {
    if (this.role) throw new Error(`network: already ${this.isHost ? 'hosting' : 'in'} room ${this.displayCode}; leave() first`);
  }

  _setState(state) {
    if (this.state === state) return;
    this.state = state;
    this._emit('state', state);
  }

  _emit(event, ...args) {
    for (const fn of [...this._listeners[event]]) {
      try {
        fn(...args);
      } catch (e) {
        console.error(`WeedJS network: a listener of "${event}" threw:`, e);
      }
    }
  }

  _debug(text) {
    if (this._log) console.log(`[network] ${text}`);
  }
}

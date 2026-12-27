// networkPage.js: the page's side of Network, in a game made with a `network`: the room, who sits where, and the scenes the
// room plays (docs/internal/MULTIPLAYER_PLAN.md). One page hosts: it runs the game, and its loadScene loads the scene on the
// others too. The connection itself (roomConnection.js) loads with the first createRoom() or joinRoom().
//
// A scene's start for a client, whether it was in the room when the host loaded it or came later:
//   host    'scene': which one of `scenes` it is, with its data and params
//   client  loads the same one, with no physics, and answers what it is made of (sceneFingerprint)
//   host    with its own up and the same one there, opens the scene's state channel; each page hands its end to its misc
//           worker in the task that brought it. The units come, and the player plays: onPlayerJoined

import { NET_ROLE } from './netStateLayout.js';
import { Network, TOLD } from './network.js';
import { AWAY, SEATS, SEAT, Seats, createSeats } from './networkPlayers.js';
import { warnOnce } from '../../util/dxWarn.js';
import { toAbsoluteScriptUrl } from '../../util/sceneScript.js';
import { SharedResource } from '../sharedResource.js';

const nameOf = (scene) => (typeof scene === 'string' ? scene : scene.name);
/** Players a room takes, its host among them: what the config says, or this many. */
const DEFAULT_PLAYERS = 4;
const MOST_PLAYERS = 64;
/** Pages past a full room that are let in to be told so. */
const AT_THE_DOOR = 4;
/** Once seen again, a client has this long (ms) to hear from its host before it says that it waits. */
const BACK_MS = 1500;

/**
 * @typedef {object} Sitter a client in a seat of the host's room
 * @property {string} peerId
 * @property {{ load: number, fingerprint: [string, string][] } | null} ready what it said of the scene it loaded, until it is taken
 * @property {boolean} plays its page has this scene
 * @property {boolean} hidden its page is hidden
 */

export class NetworkPage {
  /**
   * @param {import('../gameEngine.js').GameEngine} game
   * @param {object} config GameEngineConfig.network
   */
  constructor(game, config) {
    const { scenes, maxPlayers = DEFAULT_PLAYERS } = config;
    if (!Array.isArray(scenes) || scenes.length === 0 || scenes.some((s) => typeof s !== 'string' && typeof s !== 'function')) {
      throw new TypeError('GameEngine network.scenes: the scenes played over the network, classes or module URLs: [BattleScene]');
    }
    if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > MOST_PLAYERS) {
      throw new RangeError(`GameEngine network.maxPlayers: from 2 to ${MOST_PLAYERS}, the host among them; not ${maxPlayers}`);
    }
    this._game = game;
    this._config = config;
    this._scenes = scenes;
    this.maxPlayers = maxPlayers;
    /** @type {import('./roomConnection.js').RoomConnection | null} the connection, from the first createRoom() or joinRoom() */
    this._net = null;
    this._connecting = null;
    /** @type {typeof import('./netSync.js') | null} */
    this._sync = null;
    /** Which load of a scene this is: the pages and the state packets name it (a byte; 0: none yet). */
    this._load = 0;
    /** The host's: what it told the clients to load, or null outside one of `scenes`; and that its own is up. */
    this._told = null;
    this._up = false;
    /** The host's: who sits in each seat. Its own is 0. @type {(Sitter | null)[]} */
    this._sitters = new Array(maxPlayers).fill(null);
    /** The host's: seats whose player left, and the game has not heard it yet: nobody sits there before it does. */
    this._leaving = new Set();
    /** How many pages are in the room, the host's among them; and a client's joinRoom() until the host has said yes or no. */
    this._inRoom = 1;
    /** @type {{ resolve: () => void, reject: (error: Error) => void } | null} */
    this._welcome = null;
    /** The client's: its seat, the newest scene it was told to load, until it is, and what came for that one meanwhile. */
    this._seat = 0;
    this._toLoad = null;
    this._loading = false;
    /** @type {{ load: number, bytes: Uint8Array }[]} */
    this._early = [];
    /** Whether this page is hidden, and when it was last seen again; and the state last told. */
    this._hidden = globalThis.document?.visibilityState === 'hidden';
    this._seenAt = -Infinity;
    this._toldState = 'alone';
    /** The role of the scene being made. */
    this._role = 0;
    /** @type {Seats | null} the scene's */
    this._seats = null;
    Network._page = this;
  }

  // --- The room ---

  get state() {
    if (this._net === null || this._net.state === 'idle') return 'alone';
    // A hidden page is told nothing, and asked for: once it is seen again it takes a moment.
    if (this._net.state === 'connected' && this._seats !== null && Atomics.load(this._seats.ints, SEATS.SILENT) === 1
      && !this._hidden && performance.now() - this._seenAt > BACK_MS) return 'waiting';
    return this._net.state;
  }

  /** Each frame of the page: the state said when it is another. */
  watch() {
    if (this._net !== null && this.state !== this._toldState) this._tellState();
  }

  /** The page is seen, or is not. */
  _seen(seen) {
    this._hidden = !seen;
    if (seen) this._seenAt = performance.now();
    if (this._net === null) return;
    if (this.isClient) this._net.send(this._net.hostId, 'hidden', this._hidden);
    else if (this.isHost) {
      this._playOn();
      this._tellPlayers();
    }
  }

  /** The host's: its page hidden, the game goes on for the others while there are any (Scene._playUnseen). */
  _playOn() {
    const others = this._sitters.some((sitter) => sitter !== null && sitter.plays);
    this._game.currentScene?._playUnseen(this._hidden && this._role === NET_ROLE.HOST && this._up && others);
  }

  /** The host's: a client's page is hidden, or seen again. */
  _hearHidden(peerId, hidden) {
    const seat = this.isHost ? this._seatOf(peerId) : -1;
    if (seat < 0) return;
    this._sitters[seat].hidden = hidden === true;
    this._tellPlayers();
  }

  get code() {
    return this._net ? this._net.displayCode : '';
  }

  /** Whether there is somebody at the other end. */
  get connected() {
    return this._net !== null && this._net.peerIds.length > 0;
  }

  get inRoom() {
    return this._inRoom;
  }

  get isHost() {
    return this._net !== null && this._net.isHost;
  }

  get isClient() {
    return this._net !== null && this._net.isClient;
  }

  async host(options) {
    const net = await this._connection();
    return net.host(options);
  }

  async join(code) {
    const net = await this._connection();
    const welcome = new Promise((resolve, reject) => {
      this._welcome = { resolve, reject };
    });
    welcome.catch(() => {}); // net.join's own error may come first
    try {
      await net.join(code);
      await welcome;
    } catch (error) {
      if (net.role !== null) await net.leave();
      throw error;
    } finally {
      this._welcome = null;
    }
  }

  async leave() {
    this._told = null;
    this._toLoad = null;
    if (this._net) await this._net.leave();
    for (let seat = 1; seat < this.maxPlayers; seat++) this._standUp(seat);
    this._inRoom = 1;
  }

  /**
   * What the misc worker sent or received since the scene started, and on a client what logic0 took (netWorker.js's stats).
   * @returns {Promise<{ channel: object, puppets: object | null } | null>}
   */
  async stats() {
    const scene = this._game.currentScene;
    if (!scene || this._seats === null) return null;
    const ask = (worker) => new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (e) => {
        port1.close();
        resolve(e.data);
      };
      worker.postMessage({ msg: 'networkStats', port: port2 }, [port2]);
    });
    const [channel, puppets] = await Promise.all([
      ask(scene.workers.misc),
      this._role === NET_ROLE.CLIENT ? ask(scene.workers.logicWorkers[0]) : null,
    ]);
    return { channel, puppets };
  }

  async _connection() {
    if (this._net) return this._net;
    this._connecting ??= import('./roomConnection.js').then(({ RoomConnection }) => {
      const { signaling, firebase, iceServers, iceTransportPolicy, joinTimeoutMs, log } = this._config;
      const net = new RoomConnection({ signaling, firebase, iceServers, iceTransportPolicy, joinTimeoutMs, log, maxPeers: this.maxPlayers - 1 + AT_THE_DOOR });
      net.on('state', () => this._tellState());
      net.on('peerJoined', (id) => this._peerJoined(id));
      net.on('peerLeft', (id) => this._peerLeft(id));
      net.on('rtt', (id, ms) => this._heardRtt(id, ms));
      net.onMessage('welcome', (_, { seat }) => {
        this._seat = seat | 0;
        if (this._hidden) this._seen(false);
        this._welcome?.resolve();
      });
      net.onMessage('room', (_, inRoom) => {
        this._inRoom = inRoom | 0;
        this._tellState();
      });
      net.onMessage('scene', (_, told) => this._hearScene(told));
      net.onMessage('ready', (id, ready) => this._hearReady(id, ready));
      net.onMessage('refused', (_, why) => {
        if (this._welcome) this._welcome.reject(new Error(why));
        else this._fail(new Error(why));
      });
      net.onMessage('players', (_, said) => this._hearPlayers(said));
      net.onMessage('hidden', (id, hidden) => this._hearHidden(id, hidden));
      net.onGame = (id, load, bytes) => this._hearGame(id, load, bytes);
      net.onState = (channel) => this._handOver(channel, 0);
      this._net = net;
      return net;
    });
    this._connecting.catch(() => {
      this._connecting = null;
    });
    return this._connecting;
  }

  _tellState() {
    this._toldState = this.state;
    Network._inbox.tell(TOLD.STATE, this.state, this._inRoom);
  }

  /** The host's: who is in the room changed. */
  _countRoom() {
    this._inRoom = 1 + this._sitters.filter((sitter) => sitter !== null).length;
    this._net.broadcast('room', this._inRoom);
    this._tellState();
  }

  // --- Messages (Network.sendToHost, sendToAllPlayers, sendToPlayer) ---

  sendToHost(bytes) {
    this._net.sendGame(this._net.hostId, this._load, bytes);
  }

  sendToAll(bytes) {
    for (const sitter of this._sitters) if (sitter !== null) this._net.sendGame(sitter.peerId, this._load, bytes);
  }

  sendToPlayer(seat, bytes) {
    const sitter = this._sitters[seat];
    if (sitter) this._net.sendGame(sitter.peerId, this._load, bytes);
  }

  /** One of the game's messages. Of a scene that is over it says nothing to this one; of one that loads yet, it waits for it. */
  _hearGame(peerId, load, bytes) {
    const seat = this.isClient ? 0 : this._seatOf(peerId);
    if (this._loading && load !== this._load) this._early.push({ load, bytes });
    else if (load === this._load && seat >= 0 && this._seats !== null) this._take(bytes, seat);
  }

  _take(bytes, seat) {
    try {
      Network._inbox.take(bytes, seat);
    } catch (error) {
      console.error(`WeedJS: a message of player ${seat}'s that cannot be read (${error.message}): is its page another version?`);
    }
  }

  // --- The scenes (GameEngine.loadScene calls _loadBegins, _sceneMade and _loadEnded) ---

  /** The place in `scenes` of what loadScene was given; -1 when it is not played over the network. */
  _indexOf(source) {
    const href = (s) => toAbsoluteScriptUrl(s, location.origin);
    return this._scenes.findIndex((s) => s === source || (typeof s === 'string' && typeof source === 'string' && href(s) === href(source)));
  }

  /**
   * A load begins: its role, and on the host the clients told.
   * @param {string | Function} source
   * @param {{ data?: unknown }} options loadScene's
   * @param {string} params what WEED.params reads in it
   */
  _loadBegins(source, options, params) {
    this._role = 0;
    this._up = false;
    const index = this._net && this._net.role ? this._indexOf(source) : -1;
    if (this.isClient) {
      if (index < 0) return;
      if (!this._loading) {
        throw new Error(`loadScene(${nameOf(source)}): on a client the host's scenes load by themselves, when the host loads them`);
      }
      this._role = NET_ROLE.CLIENT;
      return;
    }
    this._told = null;
    for (const sitter of this._sitters) if (sitter !== null) sitter.ready = null;
    if (index < 0) return;
    this._role = NET_ROLE.HOST;
    this._load = (this._load & 255) === 255 ? 1 : this._load + 1;
    this._told = { index, load: this._load, data: options.data ?? null, params };
    this._net.broadcast('scene', this._told);
  }

  /** This page's player in the scene being made. */
  get mySeat() {
    return this._role === NET_ROLE.CLIENT ? this._seat : 0;
  }

  /** The scene that was is over, on this page. */
  _sceneEnds() {
    this._seats = null;
    for (const sitter of this._sitters) if (sitter !== null) sitter.plays = false;
    this._leaving.clear();
  }

  /** The role the scene being made plays (config.network.role). */
  get sceneRole() {
    return this._role;
  }

  /**
   * The scene is made and not started: its networkSync checked, on a page alone too, so a wrong name shows before there is
   * another player; and on a client the ticks of the classes the host thinks for taken out (its logic workers do the same).
   */
  async _sceneMade(scene) {
    if (this._sync === null && this._scenes.every((s) => s !== scene.constructor && typeof s !== 'string')) return;
    this._sync ??= await import('./netSync.js');
    const classes = scene.registeredClasses.map((r) => r.class);
    for (const EntityClass of classes) {
      this._sync.networkSyncFields(EntityClass);
      this._sync.networkPredictField(EntityClass);
    }
    this._checkResources(scene.constructor);
    this._sync.bindNetworkTicks(classes, this._role === NET_ROLE.CLIENT);
  }

  /** Its SharedResources' networkSync; and one that has none said, since what it holds is then each page's own. */
  _checkResources(SceneClass) {
    for (const { class: Resource, schema, name } of SharedResource.parseRows(SceneClass.sharedResources)) {
      this._sync.resourceSyncFields(Resource, schema);
      if (Resource.networkSync !== undefined) continue;
      warnOnce(name, 'network-sync', `${name} does not travel: each page has its own. What the others must see of it goes in its networkSync, as { ${Object.keys(schema)[0]}: { width: 128 } }; false says that nothing does`);
    }
  }

  /** The scene's buffers are being made: its seats, or null in a scene of one page. */
  makeSeats(keys) {
    if (this._role === 0) return null;
    const payload = createSeats(keys, this.maxPlayers);
    this._seats = new Seats(payload);
    const me = this.mySeat;
    Atomics.store(this._seats.ints, SEATS.ME, me);
    Atomics.store(this._seats.ints, SEATS.CATCHING_UP, me > 0 ? 1 : 0);
    this._seats.seat(0, true);
    if (me !== 0) this._seats.seat(me, true);
    return payload;
  }

  _loadEnded() {
    if (this._role === NET_ROLE.CLIENT) this._sync.closeNetworkPuppets();
    if (this._role !== NET_ROLE.HOST) return;
    this._up = true;
    this._sitters.forEach((sitter, seat) => {
      if (sitter !== null) this._start(seat);
    });
    this._playOn();
  }

  // --- The host's seats ---

  _seatOf(peerId) {
    return this._sitters.findIndex((sitter) => sitter !== null && sitter.peerId === peerId);
  }

  _peerJoined(id) {
    if (!this.isHost) return;
    let seat = 1;
    while (seat < this.maxPlayers && (this._sitters[seat] !== null || this._leaving.has(seat))) seat++;
    if (seat >= this.maxPlayers) {
      this._net.send(id, 'refused', 'the room is full');
      this._net.drop(id);
      return;
    }
    this._sitters[seat] = { peerId: id, ready: null, plays: false, hidden: false };
    this._net.send(id, 'welcome', { seat });
    this._countRoom();
    if (this._told) this._net.send(id, 'scene', this._told);
  }

  _peerLeft(id) {
    this._welcome?.reject(new Error('Network.joinRoom: the host left'));
    if (this.isHost) this._standUp(this._seatOf(id));
    // A client's host is gone: onConnectionStateChanged says so, and nobody else plays.
    else if (this._seats !== null) for (let seat = 0; seat < this.maxPlayers; seat++) if (seat !== this._seat && this._seats.present(seat)) this._seats.seat(seat, false);
  }

  /** The player of a seat is gone: the game hears it on its next frame, and then the seat is free. */
  _standUp(seat) {
    const sitter = seat > 0 ? this._sitters[seat] : null;
    if (!sitter) return;
    this._sitters[seat] = null;
    if (this.isHost) this._countRoom();
    const scene = this._game.currentScene;
    if (scene && this._seats !== null) scene.workers?.misc?.postMessage({ msg: 'networkGone', seat });
    if (!sitter.plays || this._seats === null) return;
    this._seats.seat(seat, false);
    this._leaving.add(seat);
    this._tellPlayers();
  }

  /** A client says its scene is up. */
  _hearReady(peerId, ready) {
    const seat = this.isHost ? this._seatOf(peerId) : -1;
    if (seat < 0) return;
    this._sitters[seat].ready = ready;
    this._start(seat);
  }

  /** The host's: both scenes are up; the same one? Then the units go, and its player plays. */
  _start(seat) {
    const sitter = this._sitters[seat];
    const { ready } = sitter;
    if (!this._up || !ready || !this._told || ready.load !== this._told.load) return;
    sitter.ready = null;
    const scene = this._game.currentScene;
    const difference = this._sync.fingerprintDifference(this._sync.sceneFingerprint(scene), ready.fingerprint || []);
    if (difference !== '') {
      const why = `network: the two pages do not have the same ${scene.constructor.name}. In ${difference}. Give both the same version of the game and the same URL parameters`;
      this._net.send(sitter.peerId, 'refused', why);
      this._fail(new Error(why));
      return;
    }
    const channel = this._net.openState(sitter.peerId);
    if (!channel) return;
    sitter.plays = true;
    this._seats.seat(seat, true);
    this._handOver(channel, seat);
    this._tellPlayers();
    this._playOn();
  }

  /** The clients' lists are the host's: who plays, and whose page is hidden. */
  _tellPlayers() {
    if (this._seats === null) return;
    const present = [0];
    const hidden = this._hidden ? [0] : [];
    this._sitters.forEach((sitter, seat) => {
      if (sitter === null || !sitter.plays) return;
      present.push(seat);
      if (sitter.hidden) hidden.push(seat);
    });
    this._hide(hidden);
    this._net.broadcast('players', { load: this._load, present, hidden });
  }

  _hearPlayers({ load, present, hidden }) {
    if (!this.isClient || this._seats === null || load !== this._load) return;
    for (let seat = 0; seat < this.maxPlayers; seat++) {
      const here = seat === this._seat || present.includes(seat);
      if (this._seats.present(seat) !== here) this._seats.seat(seat, here);
    }
    this._hide(hidden);
  }

  _hide(hidden) {
    for (let seat = 0; seat < this.maxPlayers; seat++) this._seats.setAway(seat, AWAY.HIDDEN, hidden.includes(seat));
  }

  _heardRtt(peerId, ms) {
    if (this._seats === null) return;
    const seat = this.isHost ? this._seatOf(peerId) : this._seat;
    if (seat >= 0) this._seats.floats[this._seats.at(seat) + SEAT.PING] = ms;
  }

  /** The host's: the seats whose player left since the last call, which are free from now on; null when none. */
  takeGone() {
    if (this._leaving.size === 0) return null;
    const gone = [...this._leaving];
    this._leaving.clear();
    // This frame is the last one of a hidden page with nobody else in its game.
    this._playOn();
    return gone;
  }

  // --- The client's scenes ---

  /** Load what the host loads. A newer one that comes meanwhile is loaded after. */
  async _hearScene(told) {
    if (!this.isClient) return;
    const source = this._scenes[told?.index];
    if (source === undefined) {
      this._fail(new Error(`network: the host loads scene ${told?.index} of its network.scenes, and this page has ${this._scenes.length}`));
      return;
    }
    this._toLoad = told;
    if (this._loading) return;
    this._loading = true;
    try {
      while (this._toLoad !== null) {
        const next = this._toLoad;
        this._toLoad = null;
        const loaded = await this._game.loadScene(this._scenes[next.index], { data: next.data ?? undefined, params: next.params });
        if (!loaded) {
          // Another load was under way (a menu's): this one after it.
          this._toLoad ??= next;
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        this._load = next.load;
        if (this._toLoad !== null) continue;
        const early = this._early;
        this._early = [];
        for (const { load, bytes } of early) if (load === this._load) this._take(bytes, 0);
        this._net.send(this._net.hostId, 'ready', { load: next.load, fingerprint: this._sync.sceneFingerprint(this._game.currentScene) });
      }
    } catch (error) {
      this._net.send(this._net.hostId, 'refused', `player ${this._seat}'s page could not load ${nameOf(source)}: ${error?.message ?? error}`);
      this._fail(error);
    } finally {
      this._loading = false;
    }
  }

  /** A state channel to the misc worker, in the task that made it or brought it (Chrome moves it at no other time). */
  _handOver(channel, seat) {
    const scene = this._game.currentScene;
    if (!scene || this._seats === null) {
      channel.close();
      return;
    }
    scene.workers.misc.postMessage({ msg: 'networkChannel', channel, scene: this._load, seat }, [channel]);
  }

  _fail(error) {
    console.error('WeedJS', error);
    Network._inbox.tell(TOLD.ERROR, error);
  }

  async _destroy() {
    if (this._net) await this._net.destroy();
    this._net = null;
    this._connecting = null;
    if (Network._page === this) Network._page = null;
  }
}

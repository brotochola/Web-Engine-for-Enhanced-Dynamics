// gameNetwork.js: game.network, one against one between two pages (docs/internal/MULTIPLAYER_PLAN.md). One page hosts: it
// runs the game, and its loadScene loads the scene on the other page too. This is the part every game's page has; the
// connection itself (network.js) loads with the first host() or join().
//
// A scene's start, once the two are connected:
//   host    loadScene(BattleScene): tells the client which scene of `scenes` it is, with its data and params, and loads it
//   client  loads the same one, with no physics, and answers what it is made of (sceneFingerprint)
//   host    with its own scene up and the same one on the client, opens the scene's state channel; each page hands its
//           end to its misc worker in the task that brought it, and the units come

import { NETWORK_CLIENT, NETWORK_HOST, NO_NETWORK } from './sceneNetwork.js';
import { toAbsoluteScriptUrl } from '../../util/sceneScript.js';

const nameOf = (scene) => (typeof scene === 'string' ? scene : scene.name);

export class GameNetwork {
  /**
   * @param {import('../gameEngine.js').GameEngine} game
   * @param {object} config GameEngineConfig.network
   */
  constructor(game, config) {
    const { scenes } = config;
    if (!Array.isArray(scenes) || scenes.length === 0 || scenes.some((s) => typeof s !== 'string' && typeof s !== 'function')) {
      throw new TypeError('GameEngine network.scenes: the scenes played over the network, classes or module URLs: [BattleScene]');
    }
    this._game = game;
    this._config = config;
    this._scenes = scenes;
    /** @type {import('./network.js').Network | null} the connection, from the first host() or join() */
    this._net = null;
    this._connecting = null;
    /** @type {typeof import('./netSync.js') | null} */
    this._sync = null;
    this._listeners = { peerJoined: new Set(), peerLeft: new Set(), state: new Set(), error: new Set() };
    /** Which load of a scene this is: the two pages and the state packets name it (a byte). */
    this._load = 0;
    /** The host's: what it told the client to load, or null outside one of `scenes`. */
    this._told = null;
    /** The host's: its scene is up. And what the client said of its own ({ load, fingerprint }). */
    this._up = false;
    this._clientReady = null;
    /** The client's: the newest scene it was told to load, until it is. */
    this._toLoad = null;
    this._loading = false;
    /** The role of the scene being made (Scene's constructor asks). */
    this._role = NO_NETWORK;
  }

  // --- The room ---

  /** 'idle', 'connecting', 'hosting', 'connected' (a client's) or 'disconnected'. */
  get state() {
    return this._net ? this._net.state : 'idle';
  }

  get isHost() {
    return this._net !== null && this._net.isHost;
  }

  get isClient() {
    return this._net !== null && this._net.isClient;
  }

  /** The room's code, as XXXX-XXXX; '' outside one. */
  get code() {
    return this._net ? this._net.displayCode : '';
  }

  /** Whether the other player is connected. */
  get connected() {
    return this._net !== null && this._net.peerIds.length > 0;
  }

  /** The round trip to the other player in ms, smoothed; NaN with nobody there. */
  get rtt() {
    const peer = this._net ? this._net.peerIds[0] : undefined;
    return peer === undefined ? NaN : this._net.rtt(peer);
  }

  /**
   * Make a room and host the game. Resolves with its code, for the other player to join().
   * @param {{ code?: string }} [options]
   */
  async host(options) {
    const net = await this._connection();
    return net.host(options);
  }

  /** Join the room of a code: the host's scenes load here by themselves. */
  async join(code) {
    const net = await this._connection();
    await net.join(code);
  }

  /** Leave the room. The scene stays as it is. */
  async leave() {
    this._told = null;
    this._clientReady = null;
    this._toLoad = null;
    if (this._net) await this._net.leave();
  }

  /**
   * @param {'peerJoined' | 'peerLeft' | 'state' | 'error'} event the other player came or went; the new state; an Error the
   *   two pages found in each other (another scene, another version)
   * @returns {() => void} stops hearing it
   */
  on(event, fn) {
    const set = this._listeners[event];
    if (!set) throw new Error(`game.network.on: "${event}" is not an event (${Object.keys(this._listeners).join(', ')})`);
    set.add(fn);
    return () => set.delete(fn);
  }

  /**
   * What the misc worker sent or received since the scene started, and on the client what logic0 took: sends, packets,
   * bytes, units and the rest (netWorker.js's stats). Null with no scene played over the network.
   * @returns {Promise<{ channel: object, puppets: object | null } | null>}
   */
  async stats() {
    const scene = this._game.currentScene;
    if (!scene || !scene.network.active) return null;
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
      scene.network.isClient ? ask(scene.workers.logicWorkers[0]) : null,
    ]);
    return { channel, puppets };
  }

  async _connection() {
    if (this._net) return this._net;
    this._connecting ??= import('./network.js').then(({ Network }) => {
      const { signaling, firebase, iceServers, joinTimeoutMs, log } = this._config;
      const net = new Network({ signaling, firebase, iceServers, joinTimeoutMs, log, maxPeers: 1 });
      net.on('state', (state) => this._emit('state', state));
      net.on('peerJoined', (id) => this._peerJoined(id));
      net.on('peerLeft', (id) => this._peerLeft(id));
      net.onMessage('scene', (_, told) => this._hearScene(told));
      net.onMessage('ready', (_, ready) => this._hearReady(ready));
      net.onMessage('refused', (_, why) => this._fail(new Error(why)));
      net.onMessage('command', (_, said) => this._hearCommand(said));
      net.onState = (channel) => this._handOver(channel);
      this._net = net;
      return net;
    });
    this._connecting.catch(() => {
      this._connecting = null;
    });
    return this._connecting;
  }

  // --- The scenes (GameEngine.loadScene calls _loadBegins, _sceneMade and _loadEnded) ---

  /** The place in `scenes` of what loadScene was given; -1 when it is not played over the network. */
  _indexOf(source) {
    const href = (s) => toAbsoluteScriptUrl(s, location.origin);
    return this._scenes.findIndex((s) => s === source || (typeof s === 'string' && typeof source === 'string' && href(s) === href(source)));
  }

  /**
   * A load begins: its role, and on the host the client told.
   * @param {string | Function} source
   * @param {{ data?: unknown }} options loadScene's
   * @param {string} params what WEED.params reads in it
   */
  _loadBegins(source, options, params) {
    this._role = NO_NETWORK;
    this._up = false;
    const index = this._net && this._net.role ? this._indexOf(source) : -1;
    if (this.isClient) {
      if (index < 0) return;
      if (!this._loading) {
        throw new Error(`loadScene(${nameOf(source)}): on the client the host's scenes load by themselves, when the host loads them`);
      }
      this._role = NETWORK_CLIENT;
      return;
    }
    this._told = null;
    this._clientReady = null;
    if (index < 0) return;
    this._role = NETWORK_HOST;
    this._load = (this._load + 1) & 255;
    this._told = { index, load: this._load, data: options.data ?? null, params };
    this._net.broadcast('scene', this._told);
  }

  /** What Scene's constructor takes as scene.network. */
  _sceneRole() {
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
    for (const EntityClass of classes) this._sync.networkSyncFields(EntityClass);
    if (scene.network.active && !classes.some(this._sync.isNetworkSynced)) {
      throw new Error(`network: no class of ${scene.constructor.name} has networkSync, so the other player would see none. Add static networkSync = true to the ones it must see`);
    }
    this._sync.bindNetworkTicks(classes, scene.network.isClient);
  }

  _loadEnded(scene) {
    if (!scene.network.active || !scene.network.isHost) return;
    this._up = true;
    this._start();
  }

  _peerJoined(id) {
    this._emit('peerJoined', id);
    if (this.isHost && this._told) this._net.send(id, 'scene', this._told);
  }

  _peerLeft(id) {
    this._clientReady = null;
    this._emit('peerLeft', id);
  }

  /** The client's: load what the host loads. A newer one that comes meanwhile is loaded after. */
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
        if (this._toLoad === null) this._net.send(this._net.hostId, 'ready', { load: next.load, fingerprint: this._sync.sceneFingerprint(this._game.currentScene) });
      }
    } catch (error) {
      this._net.send(this._net.hostId, 'refused', `the other player's page could not load ${nameOf(source)}: ${error?.message ?? error}`);
      this._fail(error);
    } finally {
      this._loading = false;
    }
  }

  _hearReady(ready) {
    if (!this.isHost) return;
    this._clientReady = ready;
    this._start();
  }

  /** The host's: both scenes are up; the same one? Then the units go. */
  _start() {
    const ready = this._clientReady;
    if (!this._up || !ready || !this._told || ready.load !== this._told.load) return;
    this._clientReady = null;
    const scene = this._game.currentScene;
    const difference = this._sync.fingerprintDifference(this._sync.sceneFingerprint(scene), ready.fingerprint || []);
    if (difference !== '') {
      const why = `network: the two pages do not have the same ${scene.constructor.name}. In ${difference}. Give both the same version of the game and the same URL parameters`;
      this._net.broadcast('refused', why);
      this._fail(new Error(why));
      return;
    }
    const channel = this._net.openState(this._net.peerIds[0]);
    if (channel) this._handOver(channel);
  }

  // --- Orders ---

  /** The client's: an order of its player's to the host. Lost with the connection, as the rest of the game is. */
  _sendCommand(order) {
    if (this.connected) this._net.send(this._net.hostId, 'command', { load: this._load, order });
  }

  /** The host's: one of the other player's. Of a scene that is over it says nothing to this one. */
  _hearCommand(said) {
    if (!this.isHost || !this._up || said?.load !== this._load) return;
    this._game.currentScene._takeCommand(1, said.order);
  }

  /** A state channel to the misc worker, in the task that made it or brought it (Chrome moves it at no other time). */
  _handOver(channel) {
    const scene = this._game.currentScene;
    if (!scene || !scene.network.active) {
      channel.close();
      return;
    }
    scene.workers.misc.postMessage({ msg: 'networkChannel', channel, scene: this._load }, [channel]);
  }

  _fail(error) {
    console.error('WeedJS', error);
    this._emit('error', error);
  }

  _emit(event, arg) {
    for (const fn of [...this._listeners[event]]) {
      try {
        fn(arg);
      } catch (e) {
        console.error(`WeedJS: a listener of game.network's "${event}" threw:`, e);
      }
    }
  }

  async _destroy() {
    if (this._net) await this._net.destroy();
    this._net = null;
    this._connecting = null;
  }
}

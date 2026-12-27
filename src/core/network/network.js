// network.js: Network, all a game says to the network, on any thread (docs/guide/MULTIPLAYER.md). Who plays and what each has
// pressed is read from shared memory (networkPlayers.js); a message is bytes by the time it leaves this thread
// (messageCodec.js). The room and the connection are the page's (networkPage.js), and the units go by themselves
// (`static networkSync`, netWorker.js). On a page alone the same calls are a game for one.

import { onSceneReset } from '../../util/sceneReset.js';
import { warnOnce } from '../../util/dxWarn.js';
import { poseTimeOf } from '../../util/poseSlots.js';
import { MessageReader, MessageWriter } from './messageCodec.js';
import { NetworkPlayer, SEATS, Seats } from './networkPlayers.js';

/** Names Network.on hears of the engine: nobody sends them. */
const ENGINE_EVENTS = ['join', 'leave', 'state', 'error'];
/** Past this many messages of a name in a second, it is something that changes every frame. */
const TOO_MANY = 150;

function assertName(name, call) {
  if (typeof name !== 'string' || name === '') throw new TypeError(`${call}: a message has a name, as in ${call}('build', { x, y })`);
  if (ENGINE_EVENTS.includes(name)) throw new Error(`${call}('${name}'): that name is the engine's (${ENGINE_EVENTS.join(', ')}). Use another`);
}

/** Every handler of 'join' told of each of `players` it has not met. */
function greet(handlers, players) {
  if (!handlers) return;
  for (const handler of handlers) {
    for (const player of players) {
      if (handler.met.has(player.id)) continue;
      handler.met.add(player.id);
      Network._inbox._call('join', handler.fn, [player]);
    }
  }
}

/** What the page does with the messages: the ones heard wait for the next frame, and go to who asked for them. */
class Inbox {
  constructor() {
    /** @type {Map<string, { fn: Function, ofScene: boolean, met: Set<number> }[]>} */
    this.handlers = new Map();
    /** @type {{ name: string, data: unknown, player: NetworkPlayer }[]} */
    this.waiting = [];
    /** Whether what is asked for now goes with the scene. */
    this.inScene = false;
    this.reader = new MessageReader();
  }

  on(name, fn) {
    const handler = { fn, ofScene: this.inScene, met: new Set() };
    const all = this.handlers.get(name);
    // A copy: one that asks for another while it is told changes nothing of the round under way.
    this.handlers.set(name, all ? [...all, handler] : [handler]);
    return () => {
      const left = (this.handlers.get(name) ?? []).filter((h) => h !== handler);
      this.handlers.set(name, left);
    };
  }

  /** The scene ends: with it, what it asked for and what nobody took. */
  sceneEnds() {
    for (const [name, all] of this.handlers) {
      const left = all.filter((h) => !h.ofScene);
      for (const handler of left) handler.met.clear();
      this.handlers.set(name, left);
    }
    this.waiting.length = 0;
    this.inScene = false;
  }

  /** A message's bytes (its name, its data), from `player`. */
  take(bytes, player) {
    const { reader } = this;
    reader.open(bytes);
    this.waiting.push({ name: reader.string(), data: reader.value(), player });
  }

  tell(name, ...args) {
    for (const { fn } of this.handlers.get(name) ?? []) this._call(name, fn, args);
  }

  /** What came since the last frame, in its order. */
  deliver() {
    if (this.waiting.length === 0) return;
    const { waiting } = this;
    this.waiting = [];
    for (const { name, data, player } of waiting) {
      const all = this.handlers.get(name);
      if (!all || all.length === 0) {
        warnOnce('Network', `unheard-${name}`, `a '${name}' came and nothing hears it: Network.on('${name}', (data, player) => {})`);
        continue;
      }
      for (const { fn } of all) this._call(name, fn, [data, player]);
    }
  }

  _call(name, fn, args) {
    try {
      fn(...args);
    } catch (error) {
      console.error(`WeedJS: what Network.on('${name}') runs threw:`, error);
    }
  }
}

export class Network {
  /** This thread's players by their id, and those who play now. */
  static _byId = [];
  static _list = [];
  static _me = null;
  static _seats = null;
  static _version = 0;
  static _client = false;
  /** The page's: its room (networkPage.js) in a game made with a `network`, and its messages. */
  static _page = null;
  static _inbox = new Inbox();
  /** A worker's: to its page. Null on the page. */
  static _post = null;
  static _writer = new MessageWriter();
  static _counts = new Map();
  static _countedAt = 0;

  // --- Connecting: the page's ---

  /**
   * Make a room and run the game for everyone in it. Resolves with its code, for the others to join().
   * @param {{ code?: string }} [options] a code of one's own
   * @returns {Promise<string>} as K7F2-Q9MX
   */
  static host(options) {
    return this._room('host').host(options);
  }

  /** Join the room of a code (case, spaces and dashes do not matter). The host's scenes load here by themselves. */
  static join(code) {
    return this._room('join').join(code);
  }

  /** Leave the room. The scene stays as it is. */
  static leave() {
    return this._room('leave').leave();
  }

  /**
   * 'alone', 'connecting', 'hosting', 'connected' (a client's), 'waiting' (a client's to which nothing comes: its host is paused,
   * asleep or out of reach for the moment) or 'disconnected' (its host is gone).
   */
  static get state() {
    return this._page !== null ? this._page.state : 'alone';
  }

  /** The room's code, as K7F2-Q9MX; '' outside one. */
  static get code() {
    return this._page !== null ? this._page.code : '';
  }

  /** How many pages are in the room, this one among them: some may have no scene yet, so they are not in players. */
  static get inRoom() {
    return this._page !== null ? this._page.inRoom : 1;
  }

  /** What went and came since the scene started, by player (netWorker.js); null in a scene of one page. */
  static stats() {
    return this._room('stats').stats();
  }

  // --- Who plays ---

  /** Whether this page runs the game: the room's host, or a page alone. */
  static get isHost() {
    return !this._client;
  }

  /**
   * On a client, from its scene's start until it has all that there was on the host when it came. What spawns and despawns
   * meanwhile did not happen now: `if (!Network.isJoining)` before the noise and the smoke of an onSpawned or an onDespawned.
   */
  static get isJoining() {
    return this._client && this._seats !== null && Atomics.load(this._seats.ints, SEATS.JOINING) === 1;
  }

  /** This page's player. */
  static get me() {
    return this._me;
  }

  /** Everyone who plays, this page's player too, by their ids. The same list every frame, until one comes or goes. */
  static get players() {
    return this._list;
  }

  /**
   * The player of an id. One that left is there still, with nothing pressed, until another takes its place.
   * @returns {NetworkPlayer | undefined} undefined past the most there can be
   */
  static getPlayer(id) {
    return this._byId[id];
  }

  // --- Messages ---

  /**
   * From this page's player to the host, whose Network.on(name) runs once, on its next frame. On the host, and on a page
   * alone, it is the same: to itself.
   * @param {string} name
   * @param {unknown} [data] numbers, strings, booleans, lists, typed arrays, entities, and plain objects of them
   */
  static send(name, data) {
    assertName(name, 'Network.send');
    this._go(name, data, 'send', 0);
  }

  /** From the host to everyone, itself too. */
  static broadcast(name, data) {
    assertName(name, 'Network.broadcast');
    if (this._client) throw new Error(`Network.broadcast('${name}'): only the host's page speaks to everyone. From a client, Network.send, and the host broadcasts`);
    this._go(name, data, 'broadcast', 0);
  }

  /**
   * What to do when a message comes: fn(data, player), `player` who sent it. The engine's own: 'join' and 'leave', fn(player),
   * on the host (its own player's too, and those already there); 'state', fn(state, inRoom), also when somebody comes into
   * the room or leaves it; 'error', fn(error). Asked for while there is a scene, it goes with the scene.
   * @param {string} name
   * @param {Function} fn
   * @returns {() => void} stops hearing it
   */
  static on(name, fn) {
    if (this._post !== null) {
      throw new Error(`Network.on('${name}'): in the scene (create), not in a worker: a message is obeyed once, and there may be many workers. An entity reads what the scene writes in a component`);
    }
    if (typeof fn !== 'function') throw new TypeError(`Network.on('${name}'): (data, player) => {}`);
    return this._inbox.on(name, fn);
  }

  // --- The engine's ---

  static _room(call) {
    if (this._page !== null) return this._page;
    if (this._post !== null) throw new Error(`Network.${call}: the page's, not a worker's`);
    throw new Error(`Network.${call}: the game was made with no network: new GameEngine({ network: { scenes: [MyScene], signaling: 'local' } })`);
  }

  static _go(name, data, how, to) {
    this._count(name);
    const writer = this._writer;
    writer.length = 0;
    writer.string(name);
    writer.value(data);
    if (this._post !== null) {
      // A worker's: its page has the connection.
      const bytes = writer.written().slice();
      this._post({ msg: 'networkSend', how, to, bytes }, [bytes.buffer]);
      return;
    }
    this._route(how, to, writer.written());
  }

  /** The page's: a message's bytes on their way. `bytes` are the caller's again when it returns. */
  static _route(how, to, bytes) {
    const outside = this._page !== null && this._page.connected;
    if (how === 'send') {
      if (this._client) {
        if (outside) this._page.sendToHost(bytes);
      } else this._inbox.take(bytes.slice(), this._me);
      return;
    }
    if (how === 'player') {
      if (to === this._me.id) this._inbox.take(bytes.slice(), this._byId[0]);
      else if (outside) this._page.sendToPlayer(to, bytes);
      return;
    }
    if (outside) this._page.sendToAll(bytes);
    this._inbox.take(bytes.slice(), this._byId[0]);
  }

  static _sendTo(player, name, data) {
    assertName(name, 'player.send');
    if (Network._client) throw new Error(`player.send('${name}'): the host's page speaks to one player. From a client, Network.send, to the host`);
    Network._go(name, data, 'player', player.id);
  }

  /** A name said more often than there are frames is a control, or a field that networkSync takes: said once. */
  static _count(name) {
    const now = performance.now();
    if (now - this._countedAt > 1000) {
      this._counts.clear();
      this._countedAt = now;
    }
    const n = (this._counts.get(name) ?? 0) + 1;
    this._counts.set(name, n);
    if (n === TOO_MANY) {
      warnOnce('Network', `often-${name}`, `${TOO_MANY} '${name}' in a second. What changes all the time goes by itself: a player's controls (player.keyboard, player.mouse), or a component's field in networkSync`);
    }
  }

  /** This thread's players: a scene's seats (networkPlayers.js createSeats), or null for a page of its own. */
  static _bind(payload) {
    this._seats = payload ? new Seats(payload) : null;
    this._byId = [];
    if (this._seats === null) {
      // On a client whose scene is being made it is a client already.
      const me = this._page !== null ? this._page.mySeat | 0 : 0;
      this._client = me !== 0;
      this._me = this._byId[me] = new NetworkPlayer(me, true, null, this._sendTo);
    } else {
      const me = Atomics.load(this._seats.ints, SEATS.ME);
      this._client = me !== 0;
      for (let id = 0; id < this._seats.players; id++) this._byId.push(new NetworkPlayer(id, id === me, this._seats, this._sendTo));
      this._me = this._byId[me];
    }
    this._relist();
  }

  static _relist() {
    if (this._seats !== null) this._version = Atomics.load(this._seats.ints, SEATS.VERSION);
    this._byId.forEach((player) => player._seated());
    // A list of its own each time: whoever goes through the last one goes through it to its end.
    this._list = this._byId.filter((player) => player.connected);
  }

  /** The page's: a scene is about to be made, and what it asks for goes with it. */
  static _sceneBegins() {
    this._bind(null);
    this._inbox.inScene = true;
  }

  static _sceneEnds() {
    this._counts.clear();
    this._countedAt = 0;
    this._version = 0;
    this._post = null;
    this._inbox.sceneEnds();
    if (this._page !== null) this._page._sceneEnds();
    this._bind(null);
  }

  /** The start of this thread's frame, at `began` (ms, epoch). `resuming`: the first one after a pause. */
  static _beginFrame(resuming, began) {
    if (this._seats === null) return;
    const time = poseTimeOf(began);
    if (Atomics.load(this._seats.ints, SEATS.VERSION) !== this._version) this._relist();
    for (let i = 0; i < this._list.length; i++) this._list[i]._beginFrame(resuming, time);
  }

  /** The page's, before the scene's update: who left and who came, on the host and on a page alone; then the messages. */
  static _hear() {
    const inbox = this._inbox;
    if (this._page !== null) this._page.watch();
    if (!this._client) {
      const gone = this._page !== null ? this._page.takeGone() : null;
      if (gone !== null) {
        for (const id of gone) {
          for (const handler of inbox.handlers.get('join') ?? []) handler.met.delete(id);
          inbox.tell('leave', this._byId[id]);
        }
      }
      greet(inbox.handlers.get('join'), this._list);
    }
    inbox.deliver();
  }

  static _endFrame() {
    if (this._seats === null) return;
    for (let i = 0; i < this._list.length; i++) this._list[i]._endFrame();
  }
}

Network._bind(null);
onSceneReset(() => Network._sceneEnds());

export default Network;

// network.js: Network, all a game says to the network, on any thread (docs/guide/MULTIPLAYER.md). Who plays and what each has
// pressed is read from shared memory (networkPlayers.js); a message is bytes by the time it leaves this thread
// (messageCodec.js). The room and the connection are the page's (networkPage.js), and the units go by themselves
// (`static networkSync`, netWorker.js). On a page alone the same calls are a game for one.

import { onSceneReset } from '../../util/sceneReset.js';
import { warnOnce } from '../../util/dxWarn.js';
import { poseTimeOf } from '../../util/poseSlots.js';
import { MessageReader, MessageWriter } from './messageCodec.js';
import { NetworkPlayer, SEATS, Seats, nobody } from './networkPlayers.js';

/** What the engine tells, by the call that asks for it: no message has a space in front. */
export const TOLD = Object.freeze({ JOINED: ' onPlayerJoined', LEFT: ' onPlayerLeft', STATE: ' onConnectionStateChanged', ERROR: ' onError' });
/** Past this many messages of a name in a second, it is something that changes every frame. */
const TOO_MANY = 150;

function assertName(name, call) {
  if (typeof name !== 'string' || name === '' || name[0] === ' ') throw new TypeError(`${call}: a message has a name, as in ${call}('build', { x, y })`);
}

/** Every handler of onPlayerJoined told of each of `playerIds` it has not met. */
function greet(handlers, playerIds) {
  if (!handlers) return;
  for (const handler of handlers) {
    for (const playerId of playerIds) {
      if (handler.met.has(playerId)) continue;
      handler.met.add(playerId);
      Network._inbox._call(TOLD.JOINED, handler.fn, [playerId]);
    }
  }
}

/** What the page does with the messages: the ones heard wait for the next frame, and go to who asked for them. */
class Inbox {
  constructor() {
    /** @type {Map<string, { fn: Function, ofScene: boolean, met: Set<number> }[]>} */
    this.handlers = new Map();
    /** @type {{ name: string, data: unknown, playerId: number }[]} */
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

  /** A message's bytes (its name, its data), from player `playerId`. */
  take(bytes, playerId) {
    const { reader } = this;
    reader.open(bytes);
    this.waiting.push({ name: reader.string(), data: reader.value(), playerId });
  }

  tell(name, ...args) {
    for (const { fn } of this.handlers.get(name) ?? []) this._call(name, fn, args);
  }

  /** What came since the last frame, in its order. */
  deliver() {
    if (this.waiting.length === 0) return;
    const { waiting } = this;
    this.waiting = [];
    for (const { name, data, playerId } of waiting) {
      const all = this.handlers.get(name);
      if (!all || all.length === 0) {
        warnOnce('Network', `unheard-${name}`, `a '${name}' came and nothing hears it: Network.onMessage('${name}', (data, playerId) => {})`);
        continue;
      }
      for (const { fn } of all) this._call(name, fn, [data, playerId]);
    }
  }

  _call(name, fn, args) {
    try {
      fn(...args);
    } catch (error) {
      const call = name[0] === ' ' ? name.slice(1) : `onMessage('${name}')`;
      console.error(`WeedJS: what Network.${call} runs threw:`, error);
    }
  }
}

export class Network {
  /** This thread's players by their id, those who play now, their ids, and the input of an entity that nobody drives. */
  static _byId = [];
  static _list = [];
  static _ids = [];
  static _nobody = null;
  static _me = null;
  static _seats = null;
  static _version = 0;
  static _client = false;
  /**
   * On a client, while the tick of an entity that its player drives runs (netSync.js bindNetworkTicks). The host runs that tick too:
   * what it says to the others, spawns or despawns happens there, once, and here it is nothing, with no word about it.
   */
  static _predicting = false;
  /** The page's: its room (networkPage.js) in a game made with a `network`, and its messages. */
  static _page = null;
  static _inbox = new Inbox();
  /** A worker's: to its page. Null on the page. */
  static _post = null;
  static _writer = new MessageWriter();
  static _counts = new Map();
  static _countedAt = 0;

  // --- The room: the page's ---

  /**
   * Make a room and run the game for everyone in it. Resolves with its code, for the others to joinRoom().
   * @param {{ maxPlayers?: number, roomCode?: string }} [options] how many play in it, the host among them (2 to 64; 4 by default),
   *   and a code of one's own
   * @returns {Promise<string>} as K7F2-Q9MX
   */
  static createRoom(options) {
    return this._room('createRoom').host(options);
  }

  /** Join the room of a code (case, spaces and dashes do not matter). The host's scenes load here by themselves. */
  static joinRoom(roomCode) {
    return this._room('joinRoom').join(roomCode);
  }

  /** Leave the room. The scene stays as it is. */
  static leaveRoom() {
    return this._room('leaveRoom').leave();
  }

  /** The room's code, as K7F2-Q9MX; '' outside one. */
  static get roomCode() {
    return this._page !== null ? this._page.code : '';
  }

  /** How many are in the room, this page's player among them: some may have no scene yet, so they are not in playerIds. */
  static get playerCountInRoom() {
    return this._page !== null ? this._page.inRoom : 1;
  }

  /**
   * 'alone', 'connecting', 'hosting', 'connected' (a client's), 'waiting' (a client's to which nothing comes: its host is paused,
   * asleep or out of reach for the moment) or 'disconnected' (its host is gone).
   */
  static get connectionState() {
    return this._page !== null ? this._page.state : 'alone';
  }

  /** What went and came since the scene started, by player (netWorker.js); null in a scene of one page. */
  static getStats() {
    return this._room('getStats').stats();
  }

  // --- Who plays ---

  /** Whether this page runs the game: the room's host, or a page alone. */
  static get isHost() {
    return !this._client;
  }

  /**
   * On a client, from its scene's start until it has all that there was on the host when it came. What spawns and despawns
   * meanwhile did not happen now: `if (!Network.isCatchingUp)` before the noise and the smoke of an onSpawned or an onDespawned.
   */
  static get isCatchingUp() {
    return this._client && this._seats !== null && Atomics.load(this._seats.ints, SEATS.CATCHING_UP) === 1;
  }

  /** The id of this page's player: 0 on the host. */
  static get myPlayerId() {
    return this._me.playerId;
  }

  /**
   * The ids of everyone who plays, this page's player's too, from the lowest: 0 is the host's, and one who comes takes the lowest
   * that is free and keeps it until it leaves. The same list every frame, until one comes or goes.
   */
  static get playerIds() {
    return this._ids;
  }

  /**
   * What a player presses: its keyboard, mouse and gamepad, used as Keyboard, Mouse and Gamepad. On the host, any player's; on the
   * others this page's own, and nothing pressed of the rest. The same object for as long as the scene lasts. For one who is not there
   * (it left, or -1: nobody), one with nothing pressed.
   * @param {number} playerId
   * @returns {{ playerId: number, keyboard: typeof import('../keyboard.js').Keyboard, mouse: typeof import('../mouse.js').Mouse,
   *   gamepad: typeof import('../gamepad.js').Gamepad }}
   */
  static getPlayerInput(playerId) {
    // Inside the list only: a[-1] is a property's name to V8, and slow.
    const player = playerId >= 0 && playerId < this._byId.length ? this._byId[playerId] : undefined;
    return player ?? this._nobody ?? (this._nobody = nobody(this._seats));
  }

  /** The round trip between a player's page and the host's, ms: 0 for the host, NaN when it is not known. */
  static getPlayerPing(playerId) {
    return this.getPlayerInput(playerId).ping;
  }

  /** Whether a player plays now. */
  static isPlayerConnected(playerId) {
    return this.getPlayerInput(playerId).connected;
  }

  /**
   * Whether a player's page is hidden (another tab, a phone's other app) or, on the host, out of reach for the moment: it is in the
   * game still, with nothing pressed until it is back.
   */
  static isPlayerAway(playerId) {
    return this.getPlayerInput(playerId).isAway;
  }

  // --- Messages ---

  /**
   * From this page's player to the host, whose onMessage(name) hears it once, on its next frame. On the host, and on a page alone,
   * it is the same: to itself. From any thread.
   * @param {string} name
   * @param {unknown} [data] numbers, strings, booleans, lists, typed arrays, entities, and plain objects of them
   */
  static sendToHost(name, data) {
    assertName(name, 'Network.sendToHost');
    if (this._predicting) return;
    this._go(name, data, 'host', 0);
  }

  /** From the host to every page, its own too. */
  static sendToAllPlayers(name, data) {
    assertName(name, 'Network.sendToAllPlayers');
    if (this._predicting) return;
    if (this._client) throw new Error(`Network.sendToAllPlayers('${name}'): only the host's page speaks to everyone. From a client, Network.sendToHost, and the host tells the rest`);
    this._go(name, data, 'all', 0);
  }

  /** From the host to one player's page. */
  static sendToPlayer(playerId, name, data) {
    if (!Number.isInteger(playerId)) throw new TypeError(`Network.sendToPlayer(playerId, name, data): a player's id, one of Network.playerIds; not ${String(playerId)}`);
    assertName(name, 'Network.sendToPlayer');
    if (this._predicting) return;
    if (this._client) throw new Error(`Network.sendToPlayer(${playerId}, '${name}'): only the host's page speaks to a player. From a client, Network.sendToHost`);
    this._go(name, data, 'player', playerId);
  }

  /**
   * What to do when a message of that name comes: fn(data, playerId), the id of who sent it. In the scene, not in a worker. Asked
   * for while there is a scene, it goes with the scene.
   * @param {string} name
   * @param {(data: any, playerId: number) => void} fn
   * @returns {() => void} stops hearing it
   */
  static onMessage(name, fn) {
    assertName(name, 'Network.onMessage');
    return this._hearFrom(name, fn, `onMessage('${name}', `, '(data, playerId) => {}');
  }

  /**
   * What to do when somebody comes to play: fn(playerId), on the host's page and on a page alone. It is told of those already there
   * too, its own player among them, so what each one needs is made here: Sheep.spawn({ playerId, x, y }).
   */
  static onPlayerJoined(fn) {
    return this._hearFrom(TOLD.JOINED, fn, 'onPlayerJoined(', '(playerId) => {}');
  }

  /** What to do when a player leaves: fn(playerId), on the host's page. */
  static onPlayerLeft(fn) {
    return this._hearFrom(TOLD.LEFT, fn, 'onPlayerLeft(', '(playerId) => {}');
  }

  /** fn(connectionState, playerCountInRoom), when either is another: for the page's menu. */
  static onConnectionStateChanged(fn) {
    return this._hearFrom(TOLD.STATE, fn, 'onConnectionStateChanged(', '(connectionState, playerCountInRoom) => {}');
  }

  /** fn(error): the pages found something in each other, as another version of the scene. */
  static onError(fn) {
    return this._hearFrom(TOLD.ERROR, fn, 'onError(', '(error) => {}');
  }

  // --- The engine's ---

  static _hearFrom(name, fn, call, shape) {
    if (this._post !== null) {
      throw new Error(`Network.${call}…): in the scene (create), not in a worker: it is heard once, and there may be many workers. An entity reads what the scene writes in a component`);
    }
    if (typeof fn !== 'function') throw new TypeError(`Network.${call}${shape})`);
    return this._inbox.on(name, fn);
  }

  static _room(call) {
    if (this._page !== null) return this._page;
    if (this._post !== null) throw new Error(`Network.${call}: the page's, not a worker's`);
    throw new Error(`Network.${call}: the game was made with no network: new GameEngine({ scenes: [MyScene], network: { signaling: 'local' } })`);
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
    if (how === 'host') {
      if (this._client) {
        if (outside) this._page.sendToHost(bytes);
      } else this._inbox.take(bytes.slice(), 0);
      return;
    }
    if (how === 'player') {
      if (to === 0) this._inbox.take(bytes.slice(), 0);
      else if (outside) this._page.sendToPlayer(to, bytes);
      return;
    }
    if (outside) this._page.sendToAll(bytes);
    this._inbox.take(bytes.slice(), 0);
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
      warnOnce('Network', `often-${name}`, `${TOO_MANY} '${name}' in a second. What changes all the time goes by itself: a player's controls (Network.getPlayerInput(playerId).keyboard, mouse), or a component's field in networkSync`);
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
      this._me = this._byId[me] = new NetworkPlayer(me, true, null);
    } else {
      const me = Atomics.load(this._seats.ints, SEATS.ME);
      this._client = me !== 0;
      for (let id = 0; id < this._seats.players; id++) this._byId.push(new NetworkPlayer(id, id === me, this._seats));
      this._me = this._byId[me];
    }
    this._nobody = null; // made when it is asked for
    this._relist();
  }

  static _relist() {
    if (this._seats !== null) this._version = Atomics.load(this._seats.ints, SEATS.VERSION);
    this._byId.forEach((player) => player._seated());
    // A list of its own each time: whoever goes through the last one goes through it to its end.
    this._list = this._byId.filter((player) => player.connected);
    this._ids = this._list.map((player) => player.playerId);
  }

  /** The page's: a scene is about to be made, and what it asks for goes with it. */
  static _sceneBegins() {
    this._bind(null);
    this._inbox.inScene = true;
  }

  static _sceneEnds() {
    this._predicting = false;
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
        for (const playerId of gone) {
          for (const handler of inbox.handlers.get(TOLD.JOINED) ?? []) handler.met.delete(playerId);
          inbox.tell(TOLD.LEFT, playerId);
        }
      }
      greet(inbox.handlers.get(TOLD.JOINED), this._ids);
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

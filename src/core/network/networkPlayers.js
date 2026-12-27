// networkPlayers.js: who plays, on every thread of a page: what Network.getPlayerInput gives, and the shared memory it reads (the seats),
// which a scene played over the network has. A seat is a player's id: what it is, and on the host its keyboard, mouse and
// gamepads as its page last said (netControls.js writes them on the misc worker). They are read through Keyboard, Mouse and
// Gamepad themselves, over a table of that player's: the same names and the same rules, and nothing made in a frame.

import { Gamepad } from '../gamepad.js';
import { Keyboard } from '../keyboard.js';
import { Mouse } from '../mouse.js';

/** The seats' words, once. */
export const SEATS = Object.freeze({
  /** Goes up when a player comes or goes: each thread then makes its list again. */
  VERSION: 0,
  /** This page's player. */
  ME: 1,
  /** On the host, which controls its game has read of the others' (CONTROLS): those they send. On a client, the host's word. */
  WANTED: 2,
  /** On a client, the number of the last change of its controls (netControls.js ControlsWatcher). */
  NUMBER: 3,
  /** On a client, 1 until it has all that there was on the host when it came (Network.isCatchingUp). */
  CATCHING_UP: 4,
  /** On a client, 1 while nothing comes from its host (Network.connectionState 'waiting'). */
  SILENT: 5,
});
const HEADER = 16;

/** A player's words in its seat, before its controls. */
export const SEAT = Object.freeze({
  /** 1: it plays in this scene. */
  PRESENT: 0,
  /** f32: ms there and back; NaN not known. */
  PING: 1,
  /** On the host, the number of the last change of its controls that is in. */
  HEARD: 2,
  /** Goes up each time somebody sits down or gets up: what a thread knew of its keys was of another. */
  TIMES: 3,
  /**
   * On the host, of its last USED_FRAMES logic frames: when each began (a TIME word), the number of the change of its controls that
   * it read, and when the first frame that read it began (netControls.js ControlsUsed).
   */
  USED: 4,
  /** AWAY's bits: nothing of its is pressed while there is one. */
  AWAY: 16,
});
/** Why a player is away: its page is hidden, as it says; and, on the host, nothing comes from it. */
export const AWAY = Object.freeze({ HIDDEN: 1, SILENT: 2 });
export const USED_FRAMES = 4;
export const USED_WORDS = 3;
const META = 32;
/**
 * A seat's controls are the last KEPT states of them, as its page's packets said, each with the number of its change and from
 * when on it is to be read (a TIME word, poseSlots.js poseTimeOf; 0, at once): every thread's frame that begins then reads the
 * same one (Seats.pick), and none half of the next.
 */
const KEPT = 8;
const STATE_HEAD = 2;

export const CONTROLS = Object.freeze({ KEYBOARD: 1, MOUSE: 2, GAMEPAD: 4 });

const MOUSE_WORDS = Mouse.BUFFER_SIZE / 4;
const PAD_WORDS = Gamepad.BUFFER_SIZE / 4;
/** A cache line, in words: two players' controls are not in one. */
const LINE = 16;

/**
 * A player's controls, word after word: its keys (held, 1 or 0), how many times each was pressed, Mouse's table (f32) and
 * Gamepad's (f32). Each kind's words, [first, end).
 * @param {number} keys
 * @returns {{ keyboard: [number, number], mouse: [number, number], gamepad: [number, number], words: number }}
 */
export function controlWords(keys) {
  const mouse = keys * 2;
  const gamepad = mouse + MOUSE_WORDS;
  return { keyboard: [0, mouse], mouse: [mouse, gamepad], gamepad: [gamepad, gamepad + PAD_WORDS], words: gamepad + PAD_WORDS };
}

/** The words of `out`, a player's controls, that are something held down: let go. A place, a count and an axis's rest stay. */
function letGo(out, { mouse, gamepad }, keys) {
  out.fill(0, 0, keys);
  const [m] = mouse;
  out[m + Mouse._BTN1] = out[m + Mouse._BTN2] = 0;
  for (let k = 0; k < Mouse.MAX; k++) out[m + Mouse.HEADER + k * Mouse.STRIDE + Mouse._DOWN] = 0;
  for (let pad = 0; pad < Gamepad.MAX_PADS; pad++) {
    const at = gamepad[0] + pad * Gamepad.STRIDE;
    out.fill(0, at + Gamepad._AXIS0, at + Gamepad._BUTTON0 + Gamepad.BUTTONS_PER_PAD);
  }
}

/** On a client: how many of the last changes of its controls it knows when its logic began to read them. */
export const TIMES_KEPT = 256;

const seatWords = (keys) => Math.ceil((META + KEPT * (STATE_HEAD + controlWords(keys).words)) / LINE) * LINE;

/** The seats' memory: what a scene's buffers have of them. After the seats, a client's own controls as it says them. */
export function createSeats(keys, players) {
  const words = HEADER + seatWords(keys) * players + controlWords(keys).words * 2 + TIMES_KEPT * 2 + 2;
  return { sab: new SharedArrayBuffer(words * 4), keys, players };
}

/** The seats of createSeats' `payload`, on any thread. */
export class Seats {
  constructor({ sab, keys, players }) {
    this.keys = keys;
    this.players = players;
    this.ints = new Int32Array(sab);
    this.floats = new Float32Array(sab);
    this.controls = controlWords(keys);
    this._words = seatWords(keys);
    const n = this.controls.words;
    const mine = HEADER + this._words * players;
    /** A client's: each word of its controls as last said, and the number of the change that was in. */
    this.said = this.ints.subarray(mine, mine + n);
    this.since = this.ints.subarray(mine + n, mine + n * 2);
    /** When its logic began to read change k (netNow's clock): saidAt[k % TIMES_KEPT]. */
    this.saidAt = new Float64Array(sab, Math.ceil((mine + n * 2) / 2) * 8, TIMES_KEPT);
  }

  /** Where seat `id`'s words begin. */
  at(id) {
    return HEADER + id * this._words;
  }

  /** Where the state of change `number` of its controls is, or goes: its number, from when on, its words. */
  stateAt(id, number) {
    return this.at(id) + META + (number % KEPT) * (STATE_HEAD + this.controls.words);
  }

  /** The host's: change `number` of its controls, to be read from `due` on: the last one's words, to write what changed in. */
  put(id, number, due) {
    const { ints, controls } = this;
    const heard = this.at(id) + SEAT.HEARD;
    const [last, at] = [this.stateAt(id, ints[heard] >>> 0), this.stateAt(id, number)];
    // Not itself, for as long as it is written.
    Atomics.store(ints, at, -1);
    if (last !== at) ints.copyWithin(at + STATE_HEAD, last + STATE_HEAD, last + STATE_HEAD + controls.words);
    ints[at + 1] = due;
    return at + STATE_HEAD;
  }

  /** put()'s is whole. */
  done(id, number) {
    Atomics.store(this.ints, this.stateAt(id, number), number | 0);
    Atomics.store(this.ints, this.at(id) + SEAT.HEARD, number | 0);
  }

  /** The newest change of its controls that a frame which began at `time` (a TIME word) reads. */
  pick(id, time) {
    const { ints } = this;
    const newest = Atomics.load(ints, this.at(id) + SEAT.HEARD) >>> 0;
    for (let number = newest; number > 0 && newest - number < KEPT - 1; number--) {
      const at = this.stateAt(id, number);
      if (Atomics.load(ints, at) !== (number | 0)) continue; // a change that no packet said
      const due = ints[at + 1];
      if (due === 0 || ((time - due) << 2) >> 2 >= 0) return number;
    }
    return 0;
  }

  /** The words of change `number` into `out`; none pressed for 0. False when they are another's already. */
  read(id, number, out) {
    const { ints, controls } = this;
    if (number === 0) {
      out.fill(0);
      return true;
    }
    const at = this.stateAt(id, number);
    out.set(ints.subarray(at + STATE_HEAD, at + STATE_HEAD + controls.words));
    return Atomics.load(ints, at) === (number | 0);
  }

  present(id) {
    return Atomics.load(this.ints, this.at(id) + SEAT.PRESENT) === 1;
  }

  /** Whether player `id` is away, for one of the reasons in `why`. */
  isAway(id, why = AWAY.HIDDEN | AWAY.SILENT) {
    return (Atomics.load(this.ints, this.at(id) + SEAT.AWAY) & why) !== 0;
  }

  setAway(id, why, on) {
    const at = this.at(id) + SEAT.AWAY;
    if (on) Atomics.or(this.ints, at, why);
    else Atomics.and(this.ints, at, ~why);
  }

  /** A player sits down or gets up: nothing of whoever was there before is left pressed. */
  seat(id, present) {
    const from = this.at(id);
    this.ints.fill(0, from + META, from + this._words);
    this.ints[from + SEAT.HEARD] = 0;
    this.ints[from + SEAT.AWAY] = 0;
    this.ints.fill(0, from + SEAT.USED, from + SEAT.USED + USED_FRAMES * USED_WORDS);
    this.floats[from + SEAT.PING] = NaN;
    Atomics.store(this.ints, from + SEAT.PRESENT, present ? 1 : 0);
    Atomics.add(this.ints, from + SEAT.TIMES, 1);
    Atomics.add(this.ints, SEATS.VERSION, 1);
  }
}

// --- Keyboard, Mouse and Gamepad over another table ---

/** A keyboard's or a gamepad's counts as they are now, and nothing pressed in this frame. */
function settle(view) {
  view.updateEdgeFlags();
  view.updateEdgeFlags();
}

function keyboardOver(table, keys) {
  const view = Object.create(Keyboard);
  view._inputData = table;
  view._keyCount = keys;
  view._pressCounterOffset = keys;
  view._lastPressCounts = new Int32Array(keys);
  view._pressedThisFrame = new Uint8Array(keys);
  settle(view);
  return view;
}

/**
 * This page's own, as another's: Keyboard's table, and its counts, which it keeps. What reads any player's keys finds objects of one
 * shape: with Keyboard itself among them it took twice as long (four keys, 11.5 ns against 7).
 */
function ownKeyboard() {
  const view = Object.create(Keyboard);
  view._inputData = Keyboard._inputData;
  view._keyCount = Keyboard._keyCount;
  view._pressCounterOffset = Keyboard._pressCounterOffset;
  view._lastPressCounts = Keyboard._lastPressCounts;
  view._pressedThisFrame = Keyboard._pressedThisFrame;
  return view;
}

function mouseOver(table) {
  const view = Object.create(Mouse);
  for (const name of ['_lastDownPress', '_lastDownRelease', '_prevXs', '_prevYs', '_prevCXs', '_prevCYs']) view[name] = new Float32Array(Mouse.MAX);
  for (const name of ['_downPressed', '_downReleased']) view[name] = new Uint8Array(Mouse.MAX);
  view._pinchPair = new Int32Array(2);
  view._prevWheel = 0;
  view._prevPinchA = view._prevPinchB = -1;
  view.initialize(table);
  return view;
}

function gamepadOver(table) {
  const view = Object.create(Gamepad);
  view._data = table;
  const { MAX_PADS, BUTTONS_PER_PAD } = Gamepad;
  view._pressedThisFrame = new Uint8Array(MAX_PADS * BUTTONS_PER_PAD);
  view._lastPressCounts = new Float32Array(MAX_PADS * BUTTONS_PER_PAD);
  settle(view);
  // Only the page polls, and its own.
  view.poll = () => {};
  return view;
}

/** A player: what it presses, which is what a game gets of it, and how it is. The same object for as long as the scene lasts, whoever sits there. */
export class NetworkPlayer {
  /**
   * @param {number} playerId
   * @param {boolean} isMe
   * @param {Seats | null} seats null on a page of its own
   */
  constructor(playerId, isMe, seats) {
    /** 0, the host's. The lowest free one when it came, and its own until it leaves. */
    this.playerId = playerId;
    /** Whether it is this page's. */
    this.isMe = isMe;
    this._seats = seats;
    this._keyboard = null;
    this._mouse = null;
    this._gamepad = null;
    /** Its controls as they were when this thread's frame began, for all of it: its page's packets come at any moment. */
    this._ints = null;
    this._floats = null;
    this._number = 0;
    /** Which of those who sat there this thread knows (SEAT.TIMES). */
    this._times = seats === null ? 0 : seats.ints[seats.at(playerId) + SEAT.TIMES];
    /** When this thread's frame began, a TIME word. */
    this._time = 0;
  }

  /** Whether it plays now. One that left has nothing pressed. */
  get connected() {
    return this._seats === null ? this.isMe : this._seats.present(this.playerId);
  }

  /**
   * Whether its page is hidden (another tab, a phone's other app) or, on the host, out of reach for the moment: it is in the game
   * still, with nothing pressed until it is back.
   */
  get isAway() {
    return this._seats !== null && this._seats.isAway(this.playerId);
  }

  /** The round trip between its page and the host's, ms: 0 for the host, NaN when it is not known. */
  get ping() {
    if (this.playerId === 0) return 0;
    return this._seats === null ? NaN : this._seats.floats[this._seats.at(this.playerId) + SEAT.PING];
  }

  /**
   * Its keyboard, used as Keyboard. This page's player's is this computer's. Another's is what it pressed on the host, and nothing
   * pressed on the rest: only the host hears the controls.
   */
  get keyboard() {
    return this._keyboard ?? (this._keyboard = this.isMe ? ownKeyboard() : keyboardOver(this._table('keyboard', CONTROLS.KEYBOARD), this._seats.keys));
  }

  /** Its mouse, used as Mouse; x and y in the world, wherever its own camera looks. */
  get mouse() {
    return this._mouse ?? (this._mouse = this.isMe ? Mouse : mouseOver(this._table('mouse', CONTROLS.MOUSE)));
  }

  /** Its gamepads, used as Gamepad. */
  get gamepad() {
    return this._gamepad ?? (this._gamepad = this.isMe ? Gamepad : gamepadOver(this._table('gamepad', CONTROLS.GAMEPAD)));
  }

  /** Another's of a kind. The first read asks them all to send that kind from now on: a game that reads none has none sent. */
  _table(kind, control) {
    const { controls, ints } = this._seats;
    if (Atomics.load(ints, SEATS.ME) === 0) Atomics.or(ints, SEATS.WANTED, control);
    if (this._ints === null) {
      this._ints = new Int32Array(controls.words);
      this._floats = new Float32Array(this._ints.buffer);
      this._latch();
    }
    return (kind === 'keyboard' ? this._ints : this._floats).subarray(...controls[kind]);
  }

  /** The controls that a frame which began at `time` reads; the last one's time when none is given. */
  _latch(time = this._time) {
    this._time = time;
    // Never back to an older one: a change that is late is read when it comes.
    const number = Math.max(this._number, this._seats.pick(this.playerId, time));
    if (this._seats.read(this.playerId, number, this._ints)) this._number = number;
    if (this.isAway) letGo(this._ints, this._seats.controls, this._seats.keys);
  }

  /** Somebody sat down there or got up: what was pressed before is of nobody. */
  _seated() {
    if (this._seats === null) return;
    const times = Atomics.load(this._seats.ints, this._seats.at(this.playerId) + SEAT.TIMES);
    if (times === this._times) return;
    this._times = times;
    this._number = 0;
    if (this._ints !== null) this._latch();
    if (this._keyboard !== null) settle(this._keyboard);
    if (this._gamepad !== null) settle(this._gamepad);
    if (this._mouse !== null) this._mouse.initialize(this._mouse._data);
  }

  /** The start of this thread's frame: what was pressed since its last one. */
  _beginFrame(resuming, time) {
    this._time = time;
    if (this.isMe || this._ints === null) return;
    this._latch(time);
    const { _keyboard, _mouse, _gamepad } = this;
    if (_keyboard !== null) {
      if (resuming) _keyboard.updateEdgeFlags();
      _keyboard.updateEdgeFlags();
    }
    if (_gamepad !== null) {
      if (resuming) _gamepad.updateEdgeFlags();
      _gamepad.updateEdgeFlags();
    }
    if (_mouse !== null) {
      if (resuming) _mouse._dropPausedPresses();
      _mouse.updateEdgeFlags();
    }
  }

  _endFrame() {
    if (!this.isMe && this._mouse !== null) this._mouse.snapshotPreviousFrame();
  }
}

/** Of an entity that nobody drives, and of a player who is not there: nothing is pressed, ever. */
export function nobody(seats) {
  const none = new NetworkPlayer(-1, false, null);
  const keys = seats !== null ? seats.keys : Keyboard._keyCount;
  none._keyboard = keyboardOver(new Int32Array(keys * 2), keys);
  none._mouse = mouseOver(new Float32Array(MOUSE_WORDS));
  none._gamepad = gamepadOver(new Float32Array(PAD_WORDS));
  return none;
}

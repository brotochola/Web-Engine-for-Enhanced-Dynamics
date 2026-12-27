// networkPlayers.js: who plays, on every thread of a page: Network.players' objects, and the shared memory they read (the seats),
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
  /** On a client, the number of the last change of its controls that it sent. */
  SAID: 3,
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
});
const META = 16;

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

const seatWords = (keys) => Math.ceil((META + controlWords(keys).words) / LINE) * LINE;

/** The seats' memory: what a scene's buffers have of them. */
export function createSeats(keys, players) {
  return { sab: new SharedArrayBuffer((HEADER + seatWords(keys) * players) * 4), keys, players };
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
  }

  /** Where seat `id`'s words begin. */
  at(id) {
    return HEADER + id * this._words;
  }

  /**
   * Its words of a kind of control, or all of them.
   * @param {Int32Array | Float32Array} words this.ints or this.floats
   * @param {[number, number]} [kind] one of controlWords' */
  of(id, words, kind = [0, this.controls.words]) {
    const from = this.at(id) + META;
    return words.subarray(from + kind[0], from + kind[1]);
  }

  present(id) {
    return Atomics.load(this.ints, this.at(id) + SEAT.PRESENT) === 1;
  }

  /** A player sits down or gets up: nothing of whoever was there before is left pressed. */
  seat(id, present) {
    const from = this.at(id);
    this.ints.fill(0, from + META, from + this._words);
    this.ints[from + SEAT.HEARD] = 0;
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

/** One of Network.players. The same object for as long as the scene lasts, whoever sits there. */
export class NetworkPlayer {
  /**
   * @param {number} id
   * @param {boolean} isMe
   * @param {Seats | null} seats null on a page of its own
   * @param {(player: NetworkPlayer, name: string, data: unknown) => void} send
   */
  constructor(id, isMe, seats, send) {
    /** 0, the host's. The lowest free one when it came, and its own until it leaves. */
    this.id = id;
    /** Whether it is this page's. */
    this.isMe = isMe;
    this._seats = seats;
    this._send = send;
    this._keyboard = null;
    this._mouse = null;
    this._gamepad = null;
    /** Which of those who sat there this thread knows (SEAT.TIMES). */
    this._times = seats === null ? 0 : seats.ints[seats.at(id) + SEAT.TIMES];
  }

  /** Whether it plays now. One that left has nothing pressed. */
  get connected() {
    return this._seats === null || this._seats.present(this.id);
  }

  /** The round trip between its page and the host's, ms: 0 for the host, NaN when it is not known. */
  get ping() {
    if (this._seats === null || this.id === 0) return 0;
    return this._seats.floats[this._seats.at(this.id) + SEAT.PING];
  }

  /**
   * Its keyboard, used as Keyboard. This page's player's is Keyboard. Another's is what it pressed on the host, and nothing
   * pressed on the rest: only the host hears the controls.
   */
  get keyboard() {
    return this._keyboard ?? (this._keyboard = this._over(Keyboard, CONTROLS.KEYBOARD, () => keyboardOver(this._table('keyboard'), this._seats.keys)));
  }

  /** Its mouse, used as Mouse; x and y in the world, wherever its own camera looks. */
  get mouse() {
    return this._mouse ?? (this._mouse = this._over(Mouse, CONTROLS.MOUSE, () => mouseOver(this._table('mouse'))));
  }

  /** Its gamepads, used as Gamepad. */
  get gamepad() {
    return this._gamepad ?? (this._gamepad = this._over(Gamepad, CONTROLS.GAMEPAD, () => gamepadOver(this._table('gamepad'))));
  }

  /** The host's: a message to this player alone, whose page hears it with Network.on. */
  send(name, data) {
    this._send(this, name, data);
  }

  /** The first read of another's asks them all to send that kind from now on: a game that reads none has none sent. */
  _over(own, control, make) {
    if (this.isMe || this._seats === null) return own;
    const { ints } = this._seats;
    if (Atomics.load(ints, SEATS.ME) === 0) Atomics.or(ints, SEATS.WANTED, control);
    return make();
  }

  _table(kind) {
    const { ints, floats, controls } = this._seats;
    return this._seats.of(this.id, kind === 'keyboard' ? ints : floats, controls[kind]);
  }

  /** Somebody sat down there or got up: what was pressed before is of nobody. */
  _seated() {
    if (this._seats === null) return;
    const times = Atomics.load(this._seats.ints, this._seats.at(this.id) + SEAT.TIMES);
    if (times === this._times) return;
    this._times = times;
    if (this._keyboard !== null) settle(this._keyboard);
    if (this._gamepad !== null) settle(this._gamepad);
    if (this._mouse !== null) this._mouse.initialize(this._mouse._data);
  }

  /** The start of this thread's frame: what was pressed since its last one. */
  _beginFrame(resuming) {
    if (this.isMe) return;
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

// netControls.js: a client's keyboard, mouse and gamepads on the host's page. Its logic0 says at the start of each frame which
// words of them (networkPlayers.js controlWords) are not as they were in the last, and gives the change a number
// (ControlsWatcher); its misc worker sends the ones the host has not said it has, with their values as they are now
// (ControlsSender): a lost packet's press comes with the next one, a frame later, and not when the lost one is sent again. So
// the host takes the newest packet and passes over any older one. A press is a count that went up, so one made and let go
// between two packets is a press.
//
// Only the kinds the host's game reads go (the seats' WANTED), and nothing goes while nothing changes.

import { Gamepad } from '../gamepad.js';
import { poseTimeOf } from '../../util/poseSlots.js';
import { Mouse } from '../mouse.js';
import { CONTROLS, SEAT, SEATS, TIMES_KEPT, USED_FRAMES, USED_WORDS } from './networkPlayers.js';
import { HEARD_BYTES, STATE_PACKET } from './statePacket.js';

/** type u8, scene u8, words u16, the number u32, when its game first read it (a TIME word, i32); and each word: which, u16, and its value, 4 bytes. */
const HEADER_BYTES = 12;
const WORD_BYTES = 6;
/** A frame this part of the period before its time is on time: frames come a few ms early and late. */
const EARLY = 0.3;
/** A change that the host has not said it has goes again so long after (ms): a lost packet is sent again by itself, but late. */
const AGAIN_MS = [20, 50];

const KINDS = [['keyboard', CONTROLS.KEYBOARD], ['mouse', CONTROLS.MOUSE], ['gamepad', CONTROLS.GAMEPAD]];

/** Which words of Mouse's and Gamepad's tables count up from the scene's start on that page. */
const mouseCounts = (word) => word === Mouse._WHEEL || (word >= Mouse._PRESS1 && word < Mouse.HEADER) ||
  (word >= Mouse.HEADER && [Mouse._PRESS, Mouse._RELEASE].includes((word - Mouse.HEADER) % Mouse.STRIDE));
const padCounts = (word) => word % Gamepad.STRIDE >= Gamepad._PRESS0;

/** The client's, on logic0: which of its player's controls changed, by the frame of its game that read them first. */
export class ControlsWatcher {
  /**
   * @param {import('./networkPlayers.js').Seats} seats
   * @param {{ inputData: SharedArrayBuffer, mouseData: SharedArrayBuffer, gamepadData: SharedArrayBuffer }} buffers the page's
   */
  constructor(seats, buffers) {
    const { controls, keys } = seats;
    this.seats = seats;
    /** The kinds the host asked for that it says already. */
    this.wanted = 0;
    /** Each kind's words, where the page has them; a count goes from what it was when the host first asked for it. */
    this.kinds = KINDS.map(([name, bit]) => {
      const [first, end] = controls[name];
      const source = { keyboard: buffers.inputData, mouse: buffers.mouseData, gamepad: buffers.gamepadData }[name];
      const counts = Array.from({ length: end - first }, (_, w) => (name === 'keyboard' ? w >= keys : name === 'mouse' ? mouseCounts(w) : padCounts(w)));
      return {
        bit, first, words: end - first,
        ints: new Int32Array(source), floats: name === 'keyboard' ? null : new Float32Array(source),
        counts: Uint8Array.from(counts, Number),
      };
    });
    this._base = new Int32Array(controls.words);
    this._baseFloats = new Float32Array(this._base.buffer);
    this._scratch = new Float32Array(1);
    this._scratchInt = new Int32Array(this._scratch.buffer);
  }

  /** At the start of a frame that began at `local` (netNow's clock). Whether something changed. */
  frame(local) {
    const { ints, saidAt } = this.seats;
    const wanted = Atomics.load(ints, SEATS.WANTED);
    if (wanted === 0) return false;
    const next = ints[SEATS.NUMBER] + 1;
    let changed = false;
    for (const kind of this.kinds) {
      if ((wanted & kind.bit) === 0) continue;
      if ((this.wanted & kind.bit) === 0) {
        // Asked for from now on: the presses before are none of the host's.
        this.wanted |= kind.bit;
        this._base.set(kind.ints.subarray(0, kind.words), kind.first);
      }
      if (this._compare(kind, next)) changed = true;
    }
    if (!changed) return false;
    saidAt[next % TIMES_KEPT] = local;
    Atomics.store(ints, SEATS.NUMBER, next);
    return true;
  }

  /** A kind's words against what was last said of them: whether one changed. */
  _compare({ first, words, ints, floats, counts }, next) {
    const { _base: base, _baseFloats: baseFloats, _scratch: scratch, _scratchInt: scratchInt } = this;
    const { said, since } = this.seats;
    let changed = false;
    for (let w = 0; w < words; w++) {
      const at = first + w;
      let value = ints[w];
      if (counts[w] !== 0) {
        if (floats === null) value = (value - base[at]) | 0;
        else {
          scratch[0] = floats[w] - baseFloats[at];
          value = scratchInt[0];
        }
      }
      if (value === said[at]) continue;
      said[at] = value;
      since[at] = next;
      changed = true;
    }
    return changed;
  }
}

/** The client's, on the misc worker: what the watcher said, to the host. */
export class ControlsSender {
  /**
   * @param {import('./networkPlayers.js').Seats} seats
   * @param {number} perSecond
   */
  constructor(seats, perSecond) {
    this.seats = seats;
    this.period = 1000 / perSecond;
    this._packet = new Uint8Array(HEADER_BYTES + seats.controls.words * WORD_BYTES);
    this._view = new DataView(this._packet.buffer);
    this.stats = { packets: 0, bytes: 0 };
    this.forget();
  }

  /** The host knows nothing of them. */
  forget() {
    /** The last change that went, and the last that the host has with every one before. */
    this.sent = 0;
    this.heard = 0;
    this.nextAt = 0;
    /** How many times the last one has gone again, and when it went first. */
    this.again = 0;
    this.sentAt = 0;
  }

  /** The host's word (STATE_PACKET.HEARD). */
  hear(view) {
    const number = view.getUint32(4, true);
    if (number > this.heard && number <= this.sent) this.heard = number;
    Atomics.or(this.seats.ints, SEATS.WANTED, view.getUint8(2));
  }

  /** Each frame, and when logic0 says that something changed. */
  frame(now, channel, scene) {
    const number = Atomics.load(this.seats.ints, SEATS.NUMBER);
    if (number === this.sent) {
      if (this.heard === number || this.again === AGAIN_MS.length || now - this.sentAt < AGAIN_MS[this.again]) return;
      this.again++;
    } else {
      if (now < this.nextAt - this.period * EARLY) return;
      this.nextAt = now - this.nextAt > this.period ? now + this.period : this.nextAt + this.period;
      this.sent = number;
      this.sentAt = now;
      this.again = 0;
    }
    this._send(channel, scene, number);
  }

  _send(channel, scene, number) {
    const { _view: view, heard } = this;
    const { said, since } = this.seats;
    let count = 0;
    let at = HEADER_BYTES;
    for (let w = 0; w < said.length; w++) {
      if (since[w] <= heard) continue;
      view.setUint16(at, w, true);
      view.setInt32(at + 2, said[w], true);
      at += WORD_BYTES;
      count++;
    }
    view.setUint8(0, STATE_PACKET.CONTROLS);
    view.setUint8(1, scene);
    view.setUint16(2, count, true);
    view.setUint32(4, number, true);
    view.setInt32(8, poseTimeOf(this.seats.saidAt[number % TIMES_KEPT]), true);
    channel.send(this._packet.subarray(0, at));
    this.stats.packets++;
    this.stats.bytes += at;
  }
}

/** The host's, on logic0: which change of each client's controls each frame of the game read, and since when. */
export class ControlsUsed {
  /** @param {import('./networkPlayers.js').Seats} seats */
  constructor(seats) {
    this.seats = seats;
    this._number = new Int32Array(seats.players);
    this._since = new Int32Array(seats.players);
    this._frame = 0;
  }

  /** @param {number} time the frame's, as its capture has it (poseSlots.js poseTimeOf) */
  frame(time) {
    const { ints, players } = this.seats;
    const slot = (this._frame++ % USED_FRAMES) * USED_WORDS;
    for (let id = 1; id < players; id++) {
      const at = this.seats.at(id);
      // Never back, as a player's (NetworkPlayer._latch), but for another's in that seat.
      const picked = this.seats.pick(id, time);
      const number = Atomics.load(ints, at + SEAT.HEARD) === 0 ? 0 : Math.max(picked, this._number[id]);
      if (number !== this._number[id]) {
        this._number[id] = number;
        this._since[id] = time;
      }
      ints[at + SEAT.USED + slot + 1] = number;
      ints[at + SEAT.USED + slot + 2] = this._since[id];
      Atomics.store(ints, at + SEAT.USED + slot, time);
    }
  }
}

/** Of ControlsUsed's, what the frame that began at `time` read of player `id`'s: { number, since }; null when it is not known. */
export function controlsUsedAt(seats, id, time) {
  const at = seats.at(id) + SEAT.USED;
  for (let k = 0; k < USED_FRAMES * USED_WORDS; k += USED_WORDS) {
    if (Atomics.load(seats.ints, at + k) === time) return { number: seats.ints[at + k + 1] >>> 0, since: seats.ints[at + k + 2] };
  }
  return null;
}

/** The most a change waits for its time (ms), and how much of what the packets are late by, on average, it waits. */
const MOST_WAIT_MS = 25;
const WAIT = 2.5;
/** The packets' delay over the least: how much of a new one's goes in the average, and of a longer least in the least. */
const LATE_SHARE = 0.05;
const LEAST_SHARE = 0.005;
const WORDS_A_MS = 16;

/**
 * The host's, on the misc worker: a client's packets (STATE_PACKET.CONTROLS) into its seat. In a scene with something that isPredicted each
 * change is read from a time on, as long after the one before as on its own page: a key held for 200 ms there is held for
 * 200 here, whatever the packets took, and what its page made of it is what happens here.
 */
export class ControlsTaker {
  /** @param {import('./networkPlayers.js').Seats} seats @param {number} seat @param {boolean} timed */
  constructor(seats, seat, timed) {
    this.seats = seats;
    this.seat = seat;
    this.timed = timed;
    this.forget();
  }

  forget() {
    /** The least that a packet took, with what the two pages' clocks are apart (TIME words), and what they take over it. */
    this._least = NaN;
    this._late = 0;
  }

  /** Whether it is one. `now`: a TIME word. */
  take(data, now) {
    const view = new DataView(data);
    const count = view.getUint16(2, true);
    if (data.byteLength !== HEADER_BYTES + count * WORD_BYTES) return false;
    const { seats, seat } = this;
    const number = view.getUint32(4, true);
    if (number <= seats.ints[seats.at(seat) + SEAT.HEARD] >>> 0) return true;
    const due = this.timed ? this._due(view.getInt32(8, true), now) : 0;
    const table = seats.put(seat, number, due);
    for (let k = 0; k < count; k++) {
      const at = HEADER_BYTES + k * WORD_BYTES;
      const word = view.getUint16(at, true);
      if (word < seats.controls.words) seats.ints[table + word] = view.getInt32(at + 2, true);
    }
    seats.done(seat, number);
    return true;
  }

  _due(said, now) {
    const took = ((now - said) << 2) >> 2;
    if (Number.isNaN(this._least) || took < this._least) this._least = took;
    else this._least += (took - this._least) * LEAST_SHARE;
    this._late += (took - this._least - this._late) * LATE_SHARE;
    const wait = Math.min(MOST_WAIT_MS * WORDS_A_MS, this._late * WAIT);
    return ((Math.round(said + this._least + wait) << 2) >> 2) || 1;
  }
}

/** The host's answer: which kinds its game reads, and the newest packet of the client's controls it has. */
export function heardPacket(scene, wanted, number) {
  const view = new DataView(new ArrayBuffer(HEARD_BYTES));
  view.setUint8(0, STATE_PACKET.HEARD);
  view.setUint8(1, scene);
  view.setUint8(2, wanted);
  view.setUint32(4, number, true);
  return view.buffer;
}

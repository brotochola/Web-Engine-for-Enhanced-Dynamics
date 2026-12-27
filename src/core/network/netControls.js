// netControls.js: a client's keyboard, mouse and gamepads on the host's page, on the misc workers. The client says which
// words of its controls (networkPlayers.js controlWords) are not as the host has them, with their values as they are now, in
// every packet until the host has said that it has them: a lost packet's press comes with the next one, a frame later, and
// not when the lost one is sent again. So the host takes the newest packet and passes over any older one. A press is a count
// that went up, so one made and let go between two packets is a press.
//
// Only the kinds the host's game reads go (the seats' WANTED), and nothing goes while nothing changes.

import { Gamepad } from '../gamepad.js';
import { Mouse } from '../mouse.js';
import { CONTROLS, SEAT, SEATS } from './networkPlayers.js';
import { HEARD_BYTES, STATE_PACKET } from './statePacket.js';

/** type u8, scene u8, words u16, the number u32; and each word: which, u16, and its value, 4 bytes. */
const HEADER_BYTES = 8;
const WORD_BYTES = 6;
/** A frame this part of the period before its time is on time: frames come a few ms early and late. */
const EARLY = 0.3;

const KINDS = [['keyboard', CONTROLS.KEYBOARD], ['mouse', CONTROLS.MOUSE], ['gamepad', CONTROLS.GAMEPAD]];

/** Which words of Mouse's and Gamepad's tables count up from the scene's start on that page. */
const mouseCounts = (word) => word === Mouse._WHEEL || (word >= Mouse._PRESS1 && word < Mouse.HEADER) ||
  (word >= Mouse.HEADER && [Mouse._PRESS, Mouse._RELEASE].includes((word - Mouse.HEADER) % Mouse.STRIDE));
const padCounts = (word) => word % Gamepad.STRIDE >= Gamepad._PRESS0;

/** The client's: what goes of its controls. */
export class ControlsSender {
  /**
   * @param {import('./networkPlayers.js').Seats} seats
   * @param {{ inputData: SharedArrayBuffer, mouseData: SharedArrayBuffer, gamepadData: SharedArrayBuffer }} buffers the page's
   * @param {number} perSecond
   */
  constructor(seats, buffers, perSecond) {
    const { controls, keys } = seats;
    this.seats = seats;
    this.period = 1000 / perSecond;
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
    const n = controls.words;
    this._base = new Int32Array(n);
    this._baseFloats = new Float32Array(this._base.buffer);
    /** What was last said of each word, and in which packet that was first said. */
    this._said = new Int32Array(n);
    this._since = new Uint32Array(n);
    this._scratch = new Float32Array(1);
    this._scratchInt = new Int32Array(this._scratch.buffer);
    this._packet = new Uint8Array(HEADER_BYTES + n * WORD_BYTES);
    this._view = new DataView(this._packet.buffer);
    this.stats = { packets: 0, bytes: 0 };
    this.forget();
  }

  /** The host knows nothing of them. */
  forget() {
    this.wanted = 0;
    this.number = 0;
    /** The host has every change up to this one. */
    this.heard = 0;
    this.nextAt = 0;
    this._said.fill(0);
    this._since.fill(0);
    Atomics.store(this.seats.ints, SEATS.SAID, 0);
  }

  /** The host's word (STATE_PACKET.HEARD). */
  hear(view) {
    const number = view.getUint32(4, true);
    if (number > this.heard && number <= this.number) this.heard = number;
    const wanted = view.getUint8(2);
    for (const kind of this.kinds) {
      if ((wanted & kind.bit) === 0 || (this.wanted & kind.bit) !== 0) continue;
      // Asked for from now on: the presses before are none of the host's.
      this.wanted |= kind.bit;
      this._base.set(kind.ints.subarray(0, kind.words), kind.first);
    }
    Atomics.store(this.seats.ints, SEATS.WANTED, this.wanted);
  }

  /** Each frame: a packet when something changed. */
  frame(now, channel, scene) {
    if (this.wanted === 0 || now < this.nextAt - this.period * EARLY) return;
    const next = this.number + 1;
    let changed = false;
    for (const kind of this.kinds) {
      if ((this.wanted & kind.bit) !== 0 && this._compare(kind, next)) changed = true;
    }
    if (!changed) return;
    this.nextAt = now - this.nextAt > this.period ? now + this.period : this.nextAt + this.period;
    this.number = next;
    this._send(channel, scene);
    Atomics.store(this.seats.ints, SEATS.SAID, next);
  }

  /** A kind's words against what was last said of them: whether one changed. */
  _compare({ first, words, ints, floats, counts }, next) {
    const { _said: said, _since: since, _base: base, _baseFloats: baseFloats, _scratch: scratch, _scratchInt: scratchInt } = this;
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

  _send(channel, scene) {
    const { _view: view, _said: said, _since: since, heard } = this;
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
    view.setUint32(4, this.number, true);
    channel.send(this._packet.subarray(0, at));
    this.stats.packets++;
    this.stats.bytes += at;
  }
}

/** The host's: a client's packet (STATE_PACKET.CONTROLS) into its seat. False for one that is not. */
export function takeControls(data, seats, seat) {
  const view = new DataView(data);
  const count = view.getUint16(2, true);
  if (data.byteLength !== HEADER_BYTES + count * WORD_BYTES) return false;
  const heardAt = seats.at(seat) + SEAT.HEARD;
  const number = view.getUint32(4, true);
  if (number <= seats.ints[heardAt] >>> 0) return true;
  const table = seats.of(seat, seats.ints);
  for (let k = 0; k < count; k++) {
    const at = HEADER_BYTES + k * WORD_BYTES;
    const word = view.getUint16(at, true);
    if (word < table.length) table[word] = view.getInt32(at + 2, true);
  }
  Atomics.store(seats.ints, heardAt, number | 0);
  return true;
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

// netPredict.js: on a client, the entities its own player drives (their PlayerInput says whose each is; netSync.js isPredicted).
// Everything else is drawn as it was on the host a moment ago; these run their tick() here, at once, with
// this page's controls. The host says where each one was, and after which change of the controls and how long into it; what is
// compared is where this one was then, not where it is now. What differs is what happened on the host alone (somebody pushed
// it, a wall that was not here yet) and is taken off over a few frames. Nothing is run again, so any tick will do.

import { warnOnce } from '../../util/dxWarn.js';
import { SEATS, TIMES_KEPT } from './networkPlayers.js';
import { TIMES_A_MS } from './statePacket.js';

/** The most that one player drives so; its others are as everybody's. */
export const MOST_OWN = 64;
/** Frames remembered: over a second at 120 a second. */
const KEPT = 256;
/** A difference under this (px) is left; the half of a larger one goes in this long (ms). */
const LEAST = 0.3;
const HALF_MS = 45;
const TURN = 2 * Math.PI;
/** How much of a new change's lag goes in the average; and one further off than this (ms) is taken whole. */
const LAG_SHARE = 0.1;
const JUMP_MS = 60;
/** Under this (radians) an angle is right. */
const LEAST_ANGLE = 0.01;

const halfTurn = (a) => a - Math.round(a / TURN) * TURN;

/** One of them: where it was after each of its last frames, its fields too, and what it has yet to be moved by. */
class Own {
  constructor(i, fields) {
    this.i = i;
    this.fields = fields;
    this.time = new Float64Array(KEPT);
    this.x = new Float64Array(KEPT);
    this.y = new Float64Array(KEPT);
    this.angle = new Float64Array(KEPT);
    this.values = fields.map(() => new Float64Array(KEPT));
    this.count = 0;
    this.owedX = 0;
    this.owedY = 0;
    this.owedAngle = 0;
  }

  /** The frame it was at `time`: { k, w }, w of the way from frame k to the next; null when that is not remembered. */
  at(time) {
    const { count } = this;
    const oldest = Math.max(0, count - KEPT);
    if (count === 0 || time < this.time[oldest % KEPT]) return null;
    let k = count - 1;
    while (k > oldest && this.time[k % KEPT] > time) k--;
    if (k === count - 1) return { k, w: 0 };
    const from = this.time[k % KEPT];
    return { k, w: Math.min(1, (time - from) / Math.max(1e-6, this.time[(k + 1) % KEPT] - from)) };
  }

  of(column, { k, w }) {
    const a = column[k % KEPT];
    return w > 0 ? a + (column[(k + 1) % KEPT] - a) * w : a;
  }

  /** What was remembered since the oldest was `x`, `y` and `angle` further on. */
  shift(x, y, angle) {
    for (let k = 0; k < Math.min(KEPT, this.count); k++) {
      this.x[k] += x;
      this.y[k] += y;
      this.angle[k] += angle;
    }
  }
}

export class Prediction {
  /**
   * @param {{ classes: { first: number, end: number, whose: any }[], strips: import('./netFields.js').Strip[],
   *   seats: import('./networkPlayers.js').Seats, me: number, transform: any, kernel: import('./netStateKernel.js').ClientKernel,
   *   state: Uint8Array, snap: number }} options classes: the places of each one that isPredicted, and its
   *   playerIds; state: the kernel's, by which it moves a unit
   */
  constructor({ classes, strips, seats, me, transform, kernel, state, snap }) {
    this.classes = classes;
    this.strips = strips;
    this.seats = seats;
    this.me = me;
    this.transform = transform;
    this.kernel = kernel;
    this.state = state;
    this.snap2 = snap * snap;
    /** @type {Map<number, Own>} by their place */
    this.own = new Map();
    /** This page's clock less the host's, at which its own were what the host said they were; NaN before it said. */
    this.lag = NaN;
    this._number = 0;
    this._used = 0;
    this._last = NaN;
    /** Told of each that goes by itself from now on. */
    this.taken = () => {};
    this.stats = { corrections: 0, corrected: 0, snaps: 0 };
  }

  has(i) {
    return this.own.has(i);
  }

  /**
   * At the start of a frame, before its ticks: whose is whose, and a part of what each has to be moved by. `now`: the time the
   * client draws, for one that is this page's no more.
   */
  frame(local, now) {
    const { active, x, y } = this.transform;
    for (const i of this.own.keys()) {
      if (active[i] === 1 && this._isMine(i)) continue;
      this.own.delete(i);
      // From where it is to where the host had it a moment ago.
      if (active[i] === 1) this.kernel.goFrom(i, x[i], y[i], now);
    }
    for (const { first, end, whose } of this.classes) {
      for (let i = first; i < end; i++) {
        if (active[i] !== 1 || whose[i] !== this.me || this.own.has(i)) continue;
        if (this.own.size < MOST_OWN) this._take(i);
        else warnOnce('Network', 'predict-most', `player ${this.me} drives over ${MOST_OWN} entities (PlayerInput). The rest go as the host says, a moment later: a PlayerInput is for the few that answer to one's keys, and an army takes its orders from messages (Network.sendToHost)`);
      }
    }
    const part = Number.isNaN(this._last) ? 0 : 1 - 0.5 ** ((local - this._last) / HALF_MS);
    this._last = local;
    for (const own of this.own.values()) {
      // The host's word moves it no more, until it is another's.
      this.state[own.i] = 0;
      if (own.owedX === 0 && own.owedY === 0 && own.owedAngle === 0) continue;
      const rest = Math.abs(own.owedX) + Math.abs(own.owedY) < 0.05 && Math.abs(own.owedAngle) < 0.002 ? 1 : part;
      this._move(own, own.owedX * rest, own.owedY * rest, own.owedAngle * rest);
      own.owedX -= own.owedX * rest;
      own.owedY -= own.owedY * rest;
      own.owedAngle -= own.owedAngle * rest;
    }
  }

  _isMine(i) {
    for (const { first, end, whose } of this.classes) if (i >= first && i < end) return whose[i] === this.me;
    return false;
  }

  _take(i) {
    const fields = [];
    this.strips.forEach((strip, s) => {
      // Who drives it is the host's to say, whatever this page's tick thinks.
      if (strip.component !== null && strip.stride === 1 && i >= strip.first && i < strip.end && strip.component.name !== 'PlayerInput') fields.push(s);
    });
    this.own.set(i, new Own(i, fields));
    this.taken(i);
  }

  _move(own, x, y, angle) {
    const { transform: t } = this;
    const { i } = own;
    if (x !== 0 || y !== 0) {
      t.x[i] += x;
      t.y[i] += y;
      t._poseMoved[i] = 1;
    }
    if (angle !== 0) {
      const a = halfTurn(t.rotation[i] + angle);
      t.rotation[i] = a;
      t.rotC[i] = Math.cos(a);
      t.rotS[i] = Math.sin(a);
      t._poseTurned[i] = 1;
    }
  }

  /** At the end of the frame that began at `local`, after its ticks: where each one is, once it is where it has to be. */
  remember(local) {
    const { x, y, rotation } = this.transform;
    for (const own of this.own.values()) {
      const k = own.count++ % KEPT;
      own.time[k] = local;
      own.x[k] = x[own.i] + own.owedX;
      own.y[k] = y[own.i] + own.owedY;
      // On from the last, not round: between two frames an angle goes the short way.
      const last = own.count > 1 ? own.angle[(own.count - 2) % KEPT] : rotation[own.i];
      own.angle[k] = last + halfTurn(rotation[own.i] + own.owedAngle - last);
      for (let f = 0; f < own.fields.length; f++) own.values[f][k] = this.strips[own.fields[f]].live[own.i];
    }
  }

  /**
   * The host's word (STATE_PACKET.OWN): at its time `then` (eighths of a ms) it had read change `used` of this page's controls for
   * `since` eighths of a ms, and unit `i` was at x, y, turned `angle`. `arrival` and `ping`: when it came, and the ms there and back.
   */
  time(number, then, used, since, arrival, ping) {
    if (number <= this._number) return false;
    this._number = number;
    const { ints, saidAt } = this.seats;
    const newest = Atomics.load(ints, SEATS.NUMBER);
    // With no control ever said, what it had then left here a round trip before.
    let lag = NaN;
    if (used === 0) lag = arrival - (Number.isNaN(ping) ? 0 : ping) - then / TIMES_A_MS;
    else if (newest - used < TIMES_KEPT) lag = saidAt[used % TIMES_KEPT] + (since - then) / TIMES_A_MS;
    else return false;
    // One change is read a part of a frame sooner than another: that is no news of where the unit was.
    const off = lag - this.lag;
    if (used > 0 && this._used > 0 && Math.abs(off) < JUMP_MS) {
      if (used !== this._used) this.lag += off * LAG_SHARE;
    } else this.lag = lag;
    this._used = used;
    this._then = then / TIMES_A_MS + this.lag;
    // With no control read there, what was here before the first one.
    return used > 0 || newest === 0 || this._then < saidAt[1];
  }

  /** After time(): where one was. */
  was(i, x, y, angle) {
    const own = this.own.get(i);
    if (own === undefined) return;
    const at = own.at(this._then);
    if (at === null) return;
    const dx = x - own.of(own.x, at);
    const dy = y - own.of(own.y, at);
    let da = halfTurn(angle - own.of(own.angle, at));
    if (Math.abs(da) < LEAST_ANGLE) da = 0;
    const d2 = dx * dx + dy * dy;
    if (d2 < LEAST * LEAST) {
      if (da === 0) return;
      own.shift(0, 0, da);
      own.owedAngle += da;
      return;
    }
    own.shift(dx, dy, da);
    this.stats.corrections++;
    this.stats.corrected += Math.sqrt(d2);
    if (d2 > this.snap2) {
      this.stats.snaps++;
      this._move(own, own.owedX + dx, own.owedY + dy, own.owedAngle + da);
      own.owedX = own.owedY = own.owedAngle = 0;
      return;
    }
    own.owedX += dx;
    own.owedY += dy;
    own.owedAngle += da;
  }

  /**
   * The host tells that field `s` of unit `i` became `value` at its time `then`. Where this page's was that then, its own tick had
   * done it already; else it is the host's news, as a wound is, and holds from then on. Whether to write it now.
   */
  isNews(i, s, value, then) {
    const own = this.own.get(i);
    const f = own.fields.indexOf(s);
    const at = f < 0 || Number.isNaN(this.lag) ? null : own.at(then / TIMES_A_MS + this.lag);
    if (at === null) return true;
    const column = own.values[f];
    const had = Number(value);
    const { tolerance, smooth } = this.strips[s];
    // Of a frame before or after too: a value steps, and the two pages' frames fall apart by a part of one.
    const near = smooth === 'angle' ? Math.max(LEAST_ANGLE * 2, tolerance) : Math.max(1e-4, tolerance);
    let [least, most] = [Infinity, 0];
    // Until the host has read a control of this page's, when `then` was here is a guess: any of its moments will do.
    const [before, after] = this._used === 0 ? [KEPT, KEPT] : [1, 2];
    for (let k = Math.max(0, own.count - KEPT, at.k - before); k <= Math.min(own.count - 1, at.k + after); k++) {
      const d = smooth === 'angle' ? Math.abs(halfTurn(had - column[k % KEPT])) : Math.abs(had - column[k % KEPT]);
      least = Math.min(least, d);
      const step = k > 0 && k > own.count - KEPT ? Math.abs(column[k % KEPT] - column[(k - 1) % KEPT]) : 0;
      most = Math.max(most, smooth === 'angle' ? Math.abs(halfTurn(step)) : step);
    }
    if (least <= near + most) return false;
    for (let k = at.k; k < own.count; k++) column[k % KEPT] = had;
    return true;
  }
}

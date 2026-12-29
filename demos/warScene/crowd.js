// crowd.js: how a crowd walks, for whoever measures it (bench.js): who gets nowhere, who goes backwards, who is inside a wall, who
// stands on somebody else, and how many are where they were sent. It only looks, from the page.

import { isFree } from './nav.js';
import { ARMY, Man } from './soldier.js';
import { Unit } from './unit.js';

const { Transform } = WEED;

/** Of a great army, so many are looked at. */
const MOST = 2000;
const LOOKS_MS = 100;
/** One that wants to walk and is not this far from where it was, px, after so long, is stuck. */
const STUCK_MS = 2000;
const STUCK_PX = 12;
/** This near to where it was sent, px, it is there. */
const NEAR = 400;
/** A soldier is 12 px wide: two that are nearer than this, middle to middle, stand one on the other. */
const ON_TOP = 6;

const share = (n, of) => Math.round((1000 * n) / Math.max(1, of)) / 10;
const walks = (i) => Man.wayX[i] !== 0 || Man.wayY[i] !== 0;

export class Crowd {
  constructor() {
    const all = [...ARMY[0].getAllActive(), ...ARMY[1].getAllActive()];
    const step = Math.max(1, Math.ceil(all.length / MOST));
    this.men = all.filter((_, k) => k % step === 0);
    const { length } = this.men;
    this.x = new Float32Array(length);
    this.y = new Float32Array(length);
    this.fromX = new Float32Array(length);
    this.fromY = new Float32Array(length);
    /** Whether it walked all the time since `from`. */
    this.walked = new Uint8Array(length);
    this.sum = { looks: 0, walking: 0, back: 0, inWall: 0, stuck: 0, stuckOf: 0 };
    this.lookMs = 0;
    this.stuckMs = 0;
    this.men.forEach((i, k) => this.mark(i, k));
    this.men.forEach((i, k) => {
      this.x[k] = this.fromX[k];
      this.y[k] = this.fromY[k];
    });
  }

  /** From here it is seen whether it gets on. */
  mark(i, k) {
    this.fromX[k] = Transform.x[i];
    this.fromY[k] = Transform.y[i];
    this.walked[k] = walks(i) ? 1 : 0;
  }

  /** Every frame of the page. */
  update(ms) {
    this.stuckMs += ms;
    if ((this.lookMs += ms) < LOOKS_MS) return;
    this.lookMs = 0;
    const { men, x, y, sum, walked } = this;
    for (let k = 0; k < men.length; k++) {
      const i = men[k];
      const dx = Transform.x[i] - x[k];
      const dy = Transform.y[i] - y[k];
      x[k] += dx;
      y[k] += dy;
      sum.looks++;
      if (!isFree(x[k], y[k])) sum.inWall++;
      if (!walks(i)) {
        walked[k] = 0;
        continue;
      }
      sum.walking++;
      if (dx * Man.wayX[i] + dy * Man.wayY[i] < -0.3) sum.back++;
    }
    if (this.stuckMs < STUCK_MS) return;
    this.stuckMs = 0;
    for (let k = 0; k < men.length; k++) {
      if (walked[k] === 1) {
        sum.stuckOf++;
        if ((x[k] - this.fromX[k]) ** 2 + (y[k] - this.fromY[k]) ** 2 < STUCK_PX * STUCK_PX) sum.stuck++;
      }
      this.mark(men[k], k);
    }
  }

  /** How many are near where they were sent, %. */
  there() {
    return share(this.men.filter((i) => (Transform.x[i] - Unit.goalX[i]) ** 2 + (Transform.y[i] - Unit.goalY[i]) ** 2 < NEAR * NEAR).length, this.men.length);
  }

  /** How many of those looked at stand on somebody, %: by squares as wide as ON_TOP, so only the nine round one are looked through. */
  onTop() {
    const square = (v) => Math.floor(v / ON_TOP);
    const places = new Map();
    for (const army of ARMY) {
      for (const i of army.getAllActive()) {
        if (Unit.alive[i] !== 1) continue;
        const key = square(Transform.y[i]) * 65536 + square(Transform.x[i]);
        const there = places.get(key);
        if (there) there.push(i);
        else places.set(key, [i]);
      }
    }
    const touched = (i) => {
      const x = Transform.x[i];
      const y = Transform.y[i];
      for (let r = -1; r <= 1; r++) {
        for (let c = -1; c <= 1; c++) {
          for (const j of places.get((square(y) + r) * 65536 + square(x) + c) ?? []) {
            if (j !== i && (Transform.x[j] - x) ** 2 + (Transform.y[j] - y) ** 2 < ON_TOP * ON_TOP) return true;
          }
        }
      }
      return false;
    };
    const alive = this.men.filter((i) => Unit.alive[i] === 1);
    return share(alive.filter(touched).length, alive.length);
  }

  /** All in %: on top of somebody; walking, of those looked at; backwards, of the walkers; stuck, of who walked for two seconds; inside a wall, of all. */
  result() {
    const { looks, walking, back, stuck, stuckOf, inWall } = this.sum;
    return { onTop: this.onTop(), walking: share(walking, looks), back: share(back, walking), stuck: share(stuck, stuckOf), inWall: share(inWall, looks) };
  }
}

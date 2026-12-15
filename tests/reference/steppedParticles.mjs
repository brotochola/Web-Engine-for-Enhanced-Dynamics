// What a particle does, stepped: a frame at a time, from its numbers as they are drawn (GPU_REC), in float32 columns. It
// is the rule the shaders' closed form stands for (gpuParticleEval.mjs, and the shaders themselves), written the plain way, so
// the tests hold the one against the other.
//
// A frame: gravity changes the speed, the speed moves the particle (semi-implicit Euler). One with height flies while its
// z is over the floor. On the first frame it starts at or under it, falling, it bounces: up at `bounciness` of the speed it
// fell at, along at `bounceFriction` of its own. With no bounce left, or with one no stronger than two frames of gravity,
// it lands: it stays there, still, and despawnOnGroundContact, stayOnTheFloor and fadeOnTheFloor take it from that frame.

import { GPU_FLAG, GPU_FLOOR, GPU_REC, GPU_RECORD_FLOATS } from '../../src/util/gpuParticleLayout.js';
import { PARTICLE_EASE_SHIFT, applyParticleEase } from '../../src/util/particleTween.js';

/** The weakest rebound there is, px/frame, where two frames of gravity are less. */
const LEAST_REBOUND = 0.05;

export class SteppedParticles {
  /**
   * @param {Float32Array} records GPU_RECORD_FLOATS a particle
   * @param {number} count
   */
  constructor(records, count) {
    const column = (field) => Float32Array.from({ length: count }, (_, i) => records[i * GPU_RECORD_FLOATS + field]);
    const bits = new Uint32Array(records.buffer, records.byteOffset, count * GPU_RECORD_FLOATS);
    const floor = Uint32Array.from({ length: count }, (_, i) => bits[i * GPU_RECORD_FLOATS + GPU_REC.FLOOR_T]);
    const share = (shift) => Float32Array.from(floor, (word) => ((word >>> shift) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE);
    this.count = count;
    this.active = new Uint8Array(count).fill(1);
    this.age = new Float64Array(count);
    this.x = column(GPU_REC.X0);
    this.y = column(GPU_REC.Y0);
    this.z = column(GPU_REC.Z0);
    this.vx = column(GPU_REC.VX);
    this.vy = column(GPU_REC.VY);
    this.vz = column(GPU_REC.VZ);
    this.gravity = column(GPU_REC.GRAVITY);
    this.life = column(GPU_REC.LIFE);
    this.alpha = column(GPU_REC.ALPHA_FROM);
    this.scaleX = column(GPU_REC.SCALE_X_FROM);
    this.bounces = Uint8Array.from(floor, (word) => (word >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES);
    this.bounciness = share(GPU_FLOOR.BOUNCINESS_SHIFT);
    this.bounceFriction = share(GPU_FLOOR.FRICTION_SHIFT);
    this._floor = floor;
    this._eases = Uint32Array.from({ length: count }, (_, i) => bits[i * GPU_RECORD_FLOATS + GPU_REC.EASES_T]);
    this._ends = { alpha: column(GPU_REC.ALPHA_TO), scaleX: column(GPU_REC.SCALE_X_TO) };
    this._births = { alpha: this.alpha.slice(), scaleX: this.scaleX.slice() };
    this._landedAlpha = new Float32Array(count);
    this._faded = new Float32Array(count); // ms of fadeOnTheFloor
  }

  /** One frame, `ms` long for its age: the motion is a whole frame's. */
  step(ms) {
    for (let i = 0; i < this.count; i++) if (this.active[i]) this._stepOne(i, ms);
  }

  _stepOne(i, ms) {
    const { x, y, z, vx, vy, vz, gravity } = this;
    this.age[i] += ms;
    if (this.age[i] >= this.life[i]) {
      this.active[i] = 0;
      return;
    }
    const through = this.age[i] / this.life[i];
    this._tween('alpha', i, through, PARTICLE_EASE_SHIFT.ALPHA);
    this._tween('scaleX', i, through, PARTICLE_EASE_SHIFT.SCALEX);
    if ((this._eases[i] & GPU_FLAG.HEIGHTED) === 0) {
      vy[i] += gravity[i];
      x[i] += vx[i];
      y[i] += vy[i];
      return;
    }
    vz[i] -= gravity[i];
    if (!(z[i] > 0) && !this._bounce(i)) {
      this._land(i, ms);
      return;
    }
    x[i] += vx[i];
    y[i] += vy[i];
    z[i] += vz[i];
  }

  _tween(name, i, through, shift) {
    const from = this._births[name][i];
    const to = this._ends[name][i];
    if (from !== to) this[name][i] = from + (to - from) * applyParticleEase(through, (this._eases[i] >>> shift) & 15);
  }

  /** At the floor: whether it goes up from it. */
  _bounce(i) {
    if (this.vz[i] > 0) {
      this.z[i] = 0; // thrown up from the floor
      return true;
    }
    const rebound = -this.vz[i] * this.bounciness[i];
    if (this.bounces[i] === 0 || !(rebound > Math.max(2 * this.gravity[i], LEAST_REBOUND))) return false;
    this.bounces[i]--;
    this.vx[i] *= this.bounceFriction[i];
    this.vy[i] *= this.bounceFriction[i];
    this.vz[i] = rebound;
    this.z[i] = 0;
    return true;
  }

  _land(i, ms) {
    for (const column of [this.z, this.vx, this.vy, this.vz]) column[i] = 0;
    this.bounces[i] = 0;
    const floor = this._floor[i];
    if ((floor & (GPU_FLOOR.DESPAWN | GPU_FLOOR.STAY)) !== 0) {
      this.active[i] = 0;
      return;
    }
    const fade = (floor & GPU_FLOOR.FADE_MASK) * GPU_FLOOR.FADE_MS;
    if (fade === 0) return;
    if (this._faded[i] === 0) this._landedAlpha[i] = this.alpha[i];
    this._faded[i] += ms;
    this.alpha[i] = this._landedAlpha[i] * (1 - Math.min(this._faded[i] / fade, 1));
    if (this.alpha[i] <= 0) this.active[i] = 0;
  }
}

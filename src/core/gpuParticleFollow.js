// DX-GPFOLLOW: emitters that follow an entity, so a game emits a trail, a smoking wreck or an engine's exhaust without a
// call every frame. A follower lives on the thread that started it (ParticleEmitter.follow) and emits into that thread's
// own ring, once a frame from the thread's own loop (the page's frame, each logic worker's update): no ring, no message
// and no wake-up of another worker. It reads the entity's pose from shared memory (Transform), emits `rate` particles a
// second of sim time from its preset, and ends by itself once the entity's life moves (a despawn, or its slot taken by
// another entity). Its state is in typed arrays, so a frame of followers allocates nothing (gpuParticleFollow.test.js).

import { Transform } from '../components/transform.js';
import { ARG_COUNT, ARG_DIR_X, ARG_DIR_Y, ARG_X, ARG_Y, ARG_Z, EMIT_ARGS } from './emitArgs.js';
import { GpuParticles } from './gpuParticles.js';
import { Time } from './timeScale.js';

/** The most sim time one frame emits for: a frame after a long stall does not empty a burst's worth at once. */
const MOST_FRAME_MS = 250;

/** What a follower may owe short of a whole particle and still emit it: the rounding of rate times dt. */
const OWED_ROUNDING = 1e-6;

const NOW = new Float64Array(1);
/** The sim ms of this thread's last tick (NaN: none yet, or the scene changed). */
const LAST = new Float64Array(1).fill(NaN);

/** This thread's followers, packed from 0 to `count` - 1: a column each. */
const F = {
  count: 0,
  /** GpuParticles' layers when the followers started: another array is another scene, and they are gone. */
  layers: [],
  nextHandle: 1,
  handle: new Int32Array(0),
  entity: new Int32Array(0),
  life: new Int32Array(0),
  preset: new Int32Array(0),
  turn: new Uint8Array(0),
  // rate a sim second, the part of a particle owed, the offset and direction in the entity's frame
  num: new Float64Array(0),
};
const NUM_RATE = 0;
const NUM_OWED = 1;
const NUM_OFFSET_X = 2;
const NUM_OFFSET_Y = 3;
const NUM_OFFSET_Z = 4;
const NUM_DIR_X = 5;
const NUM_DIR_Y = 6;
const NUMS = 7;

function grow(most) {
  const n = Math.max(16, most * 2);
  const widen = (old, Kind, per = 1) => {
    const next = new Kind(n * per);
    next.set(old);
    return next;
  };
  F.handle = widen(F.handle, Int32Array);
  F.entity = widen(F.entity, Int32Array);
  F.life = widen(F.life, Int32Array);
  F.preset = widen(F.preset, Int32Array);
  F.turn = widen(F.turn, Uint8Array);
  F.num = widen(F.num, Float64Array, NUMS);
}

/** Follower k leaves: the last one takes its place. */
function remove(k) {
  const last = --F.count;
  if (k === last) return;
  F.handle[k] = F.handle[last];
  F.entity[k] = F.entity[last];
  F.life[k] = F.life[last];
  F.preset[k] = F.preset[last];
  F.turn[k] = F.turn[last];
  F.num.copyWithin(k * NUMS, last * NUMS, last * NUMS + NUMS);
}

function find(handle) {
  for (let k = 0; k < F.count; k++) if (F.handle[k] === handle) return k;
  return -1;
}

const finiteOr = (value, fallback, what) => {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`ParticleEmitter.follow: ${what} must be a finite number, got ${String(value)}`);
  return value;
};

export class GpuParticleFollow {
  /**
   * ParticleEmitter.follow.
   * @param {number|{ index: number }} entity
   * @param {number} preset ParticleEmitter.define's id
   * @param {{ rate?: number, offsetX?: number, offsetY?: number, offsetZ?: number, dirX?: number, dirY?: number, turn?: boolean }} [options]
   * @returns {number} the follower's handle, or -1 (warned once) where this thread cannot emit
   */
  static follow(entity, preset, options = {}) {
    const i = typeof entity === 'number' ? entity : entity?.index;
    if (!Number.isInteger(i) || i < 0 || i >= Transform.life.length || Transform.x == null) {
      throw new TypeError(`ParticleEmitter.follow: ${String(entity)} is not an entity of this scene (an entity or its index)`);
    }
    if (!GpuParticles._hasPreset(preset)) {
      throw new TypeError('ParticleEmitter.follow: the second argument is a preset, ParticleEmitter.define\'s id');
    }
    if (GpuParticles.writerSlot < 0) {
      GpuParticles._warnOnce('follow-writer', 'ParticleEmitter.follow: particles are emitted from the main thread or a logic worker');
      return -1;
    }
    const rate = finiteOr(options.rate, 60, 'rate');
    if (rate < 0) throw new RangeError(`ParticleEmitter.follow: rate is particles a second, 0 or more, got ${rate}`);
    if (F.layers !== GpuParticles.layers) GpuParticleFollow.reset();
    F.layers = GpuParticles.layers;
    if (F.count === F.handle.length) grow(F.count + 1);
    const k = F.count++;
    const handle = F.nextHandle;
    F.nextHandle = F.nextHandle >= 0x7fffffff ? 1 : F.nextHandle + 1;
    F.handle[k] = handle;
    F.entity[k] = i;
    F.life[k] = Transform.life[i];
    F.preset[k] = preset;
    F.turn[k] = options.turn === false ? 0 : 1;
    const n = k * NUMS;
    F.num[n + NUM_RATE] = rate;
    F.num[n + NUM_OWED] = 0;
    F.num[n + NUM_OFFSET_X] = finiteOr(options.offsetX, 0, 'offsetX');
    F.num[n + NUM_OFFSET_Y] = finiteOr(options.offsetY, 0, 'offsetY');
    F.num[n + NUM_OFFSET_Z] = finiteOr(options.offsetZ, 0, 'offsetZ');
    // NaN: the preset's own direction
    F.num[n + NUM_DIR_X] = finiteOr(options.dirX, NaN, 'dirX');
    F.num[n + NUM_DIR_Y] = finiteOr(options.dirY, NaN, 'dirY');
    return handle;
  }

  /** ParticleEmitter.setFollowRate: whether the follower is still there (it ends with its entity). */
  static setRate(handle, rate) {
    if (typeof rate !== 'number' || !(rate >= 0) || rate === Infinity) {
      throw new RangeError(`ParticleEmitter.setFollowRate: rate is particles a second, 0 or more, got ${String(rate)}`);
    }
    const k = find(handle);
    if (k < 0) return false;
    F.num[k * NUMS + NUM_RATE] = rate;
    return true;
  }

  /** ParticleEmitter.unfollow: whether there was such a follower on this thread. */
  static stop(handle) {
    const k = find(handle);
    if (k < 0) return false;
    remove(k);
    return true;
  }

  /** The followers this thread runs. */
  static get count() {
    return F.count;
  }

  /** No follower; the next tick starts the clock again (a scene's end, a worker's new scene). */
  static reset() {
    F.count = 0;
    LAST[0] = NaN;
  }

  /**
   * One frame of this thread's followers: each emits what its rate owes since the last frame, at its entity's place and
   * turn. A follower whose entity's life moved ends; one whose entity is not live yet (its spawn under way) waits.
   */
  static tick() {
    if (F.count !== 0 && F.layers !== GpuParticles.layers) GpuParticleFollow.reset();
    if (F.count === 0) {
      LAST[0] = NaN;
      return;
    }
    Time.readSimNowInto(NOW, 0);
    const last = LAST[0];
    LAST[0] = NOW[0];
    if (!(NOW[0] > last)) return; // the first frame, a pause, or the clock set back
    const dt = NOW[0] - last > MOST_FRAME_MS ? MOST_FRAME_MS : NOW[0] - last;
    const lives = Transform.life;
    const active = Transform.active;
    const num = F.num;
    for (let k = F.count - 1; k >= 0; k--) {
      const i = F.entity[k];
      if (lives[i] !== F.life[k]) {
        remove(k);
        continue;
      }
      if (active[i] !== 1) continue;
      const n = k * NUMS;
      const owed = num[n + NUM_OWED] + (num[n + NUM_RATE] * dt) / 1000;
      // A rate that divides a frame evenly (60 a second at 60 Hz) owes 0.9999999 of a particle: it is one.
      const count = Math.floor(owed + OWED_ROUNDING);
      num[n + NUM_OWED] = owed - count;
      if (count > 0) GpuParticleFollow._emit(k, i, count);
    }
  }

  /** Follower k's emit of `count` at entity i. */
  static _emit(k, i, count) {
    const num = F.num;
    const n = k * NUMS;
    let ox = num[n + NUM_OFFSET_X];
    let oy = num[n + NUM_OFFSET_Y];
    let dx = num[n + NUM_DIR_X];
    let dy = num[n + NUM_DIR_Y];
    if (F.turn[k] === 1) {
      const rotC = Transform.rotC;
      const rotS = Transform.rotS;
      const c = rotC ? rotC[i] : 1;
      const s = rotS ? rotS[i] : 0;
      const tx = ox * c - oy * s;
      oy = ox * s + oy * c;
      ox = tx;
      const tdx = dx * c - dy * s;
      dy = dx * s + dy * c;
      dx = tdx;
    }
    const zs = Transform.z;
    const a = EMIT_ARGS;
    a[ARG_X] = Transform.x[i] + ox;
    a[ARG_Y] = Transform.y[i] + oy;
    a[ARG_Z] = (i < zs.length ? zs[i] : 0) + num[n + NUM_OFFSET_Z];
    a[ARG_COUNT] = count;
    a[ARG_DIR_X] = dx;
    a[ARG_DIR_Y] = dy;
    GpuParticles._emitPreset(false, F.preset[k]);
  }
}

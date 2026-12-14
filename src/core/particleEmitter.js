// ParticleEmitter: the particles a game emits. An emit leaves what its particles are drawn from, once, in the memory of a
// layer, and the GPU works out each of them every frame from its age (core/gpuParticles.js, which holds the keys a config
// can have and everything behind the calls here): however many they are, an emit costs the same and nothing runs for them
// on the CPU afterwards. Nothing reads them back: they do not collide, cannot be asked for, and are not saved.
//
// ParticleEmitter.emit({ texture: 'spark', x, y, z, count: 20, ... })   the one-off form
// const SPARKS = ParticleEmitter.define({ ... })                        once, at module level
// ParticleEmitter.emitPreset(SPARKS, x, y, z, count, dirX, dirY)        per shot: only what varies
// ParticleEmitter.withVz(vz).withScaleFactor(f).emitPreset(...)         the few other keys a game changes per emit: a
//                                                                       chain, spent by its own emit (nothing leaks)
//
// A particle has a height (z and vz are Transform.z's: px above the floor, positive up), falls to the floor and stands
// among the sprites by its place on it; one emitted `flat` has neither, and its gravity pulls down the picture.

import {
  CHAIN_ALPHA_FACTOR,
  CHAIN_ARGS,
  CHAIN_CLEAR,
  CHAIN_FLIP_X,
  CHAIN_FLIP_Y,
  CHAIN_SCALE_FACTOR,
  CHAIN_SPEED_FACTOR,
  CHAIN_VZ,
  EMIT_ARGS,
} from './emitArgs.js';
import { GpuParticleFollow } from './gpuParticleFollow.js';
import { GpuParticles } from './gpuParticles.js';

/** How a particle's decal blends with what the floor already has (the emit's `blendMode`, Decal.stamp's). */
export const DECAL_STAMPS_BLEND_MODE = Object.freeze({
  normal: 0,
  multiply: 1,
});

/**
 * A with* chain: what ParticleEmitter.withVz and the other with* return. Its with* add to the chain, and its emit or
 * emitPreset is the emit the chain's overrides apply to; that emit spends them. A with* on ParticleEmitter starts a new
 * chain (every override cleared first), and an emit straight from ParticleEmitter (or a follower's) reads none, so a chain
 * whose emit a branch skipped changes nothing else. One for the thread: the chain is this class, and allocates nothing.
 */
export class ParticleEmitChain {
  /** emitPreset's arguments, as ParticleEmitter._emitArgs. */
  static _emitArgs = EMIT_ARGS;

  /**
   * Every particle of the chain's emit is launched at this vz, whatever its preset or config says.
   * @param {number} vz px of height a second, positive up
   */
  static withVz(vz) {
    CHAIN_ARGS[CHAIN_VZ] = vz;
    return this;
  }

  /**
   * Every particle of the chain's emit is flipped so (true / false each), whatever its preset or config says.
   * @param {boolean} flipX
   * @param {boolean} flipY
   */
  static withFlip(flipX, flipY) {
    CHAIN_ARGS[CHAIN_FLIP_X] = flipX ? 1 : 0;
    CHAIN_ARGS[CHAIN_FLIP_Y] = flipY ? 1 : 0;
    return this;
  }

  /**
   * The chain's emit multiplies its scale by `factor`: every value and range end of scale (or scaleX and scaleY), from and
   * to alike, before the draws.
   * @param {number} factor
   */
  static withScaleFactor(factor) {
    CHAIN_ARGS[CHAIN_SCALE_FACTOR] = factor;
    return this;
  }

  /**
   * The chain's emit multiplies its alpha by `factor` (every value and range end, from and to).
   * @param {number} factor
   */
  static withAlphaFactor(factor) {
    CHAIN_ARGS[CHAIN_ALPHA_FACTOR] = factor;
    return this;
  }

  /**
   * The chain's emit multiplies its `speed` by `factor` (both range ends): the launch speed along a direction or an
   * angleXY, not vx, vy or vz.
   * @param {number} factor
   */
  static withSpeedFactor(factor) {
    CHAIN_ARGS[CHAIN_SPEED_FACTOR] = factor;
    return this;
  }

  /**
   * ParticleEmitter.emit with the chain's overrides, which it spends.
   * @param {Object} config
   * @returns {number} how many were emitted
   */
  static emit(config) {
    return GpuParticles._emitPreset(true, 0, config ?? null);
  }

  /**
   * ParticleEmitter.emitPreset with the chain's overrides, which it spends. The same front, its core bound with `chained`
   * true, so it is no larger (particlePresetFronts.test.js).
   * @param {number} preset
   * @param {number} [x]
   * @param {number} [y]
   * @param {number} [z]
   * @param {number} [count]
   * @param {number} [dirX]
   * @param {number} [dirY]
   * @returns {number} how many were emitted
   */
  static emitPreset(preset, x, y, z, count, dirX, dirY) {
    const a = this._emitArgs;
    a[0] = x;
    a[1] = y;
    a[2] = z;
    a[3] = count;
    a[4] = dirX;
    a[5] = dirY;
    return this._emitCompiled(preset);
  }

  static _emitCompiled = GpuParticles._emitPreset.bind(GpuParticles, true);
}

export class ParticleEmitter {
  /** emitPreset's arguments (EMIT_ARGS): read through the class, not the module's binding, whose load and hole check would
   * take emitPreset past V8's 75-byte inline size (particlePresetFronts.test.js). */
  static _emitArgs = EMIT_ARGS;

  /**
   * Emit particles from a config, read on every call. What a game emits again and again is a preset (define).
   *
   * Every number is a value, a { min, max } range each particle draws its own from, or, for what changes over a life
   * (scale, alpha, tint, rotation, angularVelocity), { from, to, ease }. One number of `rng()` is drawn a call (and one
   * more for a `count` range), and a particle's numbers come from it, so a seeded scene emits the same particles again.
   *
   * Any thread that runs game code can call it: the main thread and each logic worker. A key it does not know throws a
   * TypeError, as define's do.
   * @param {Object} config the keys: docs/guide/PARTICLES.md
   * @returns {number} how many were emitted
   */
  static emit(config) {
    return GpuParticles._emitPreset(false, 0, config ?? null);
  }

  /**
   * A preset: a config compiled once, for emitPreset. Define presets once, at module level: a preset lives as long as its
   * module (a scene change keeps it), and each thread that imports the module has its own. A key emit does not read
   * throws a TypeError.
   * @param {Object} config emit's; `x`, `y` and `z` are from where each emit is: `x: { min: -5, max: 5 }` is 5 px either
   *   side of emitPreset's x
   * @returns {number} the preset's id
   */
  static define(config) {
    return GpuParticles._define(config);
  }

  /**
   * Particles from a preset, with what varies per emit. Each argument left undefined keeps the preset's value. It emits
   * what emit() would with the preset's config and these keys, and allocates nothing.
   *
   * A front small enough to be inlined whatever its caller's budget (V8 inlines a callee of 75 bytes of bytecode or
   * less when it is passed a heap number): the doubles go through a Float64Array, and the core it calls takes the
   * preset's id and is too big for TurboFan to inline, so a caller spends no more of its inlining budget than the
   * front's own bytes.
   * @param {number} preset - define()'s id
   * @param {number} [x]
   * @param {number} [y]
   * @param {number} [z] - px of height above the floor, positive up (not for a `flat` preset)
   * @param {number} [count] - Rounded, as emit's count
   * @param {number} [dirX] - With dirY: the direction of a preset with `speed` (turned by its `spread`), and where a
   *   `faceDirection` preset's particles face
   * @param {number} [dirY]
   * @returns {number} how many were emitted
   */
  static emitPreset(preset, x, y, z, count, dirX, dirY) {
    const a = this._emitArgs;
    a[0] = x;
    a[1] = y;
    a[2] = z;
    a[3] = count;
    a[4] = dirX;
    a[5] = dirY;
    return this._emitCompiled(preset);
  }

  /** The core (GpuParticles._emitPreset), by way of the class for the same reason as _emitArgs. Bound, not a method that
   * calls it: a wrapper TurboFan inlines counts toward emitPreset's 75 bytes, and past them a caller over its budget leaves
   * emitPreset out and boxes the doubles it passes (particlePresetAlloc.test.js). Bound with `chained` false: an emit from
   * here reads no with* chain's overrides. */
  static _emitCompiled = GpuParticles._emitPreset.bind(GpuParticles, false);

  /** A with* chain's overrides, which each with* here clears first (a new chain), and the chain they return. */
  static _chainArgs = CHAIN_ARGS;
  static _chainClear = CHAIN_CLEAR;
  static _chain = ParticleEmitChain;

  /**
   * DX-GPCLEAR: every particle of a layer is gone at once, those still in the air and those resting on the floor, on every
   * thread's ring (a level restart without a scene reload). Emits after it, on this thread, are drawn as usual. The decals
   * that already landed stay: they are the floor's (Decal). Any thread can call it, the physics and particle workers too.
   * @param {string|number} [layer] the layer's name or id; the entities' particles when left out
   * @returns {boolean} false when the scene has no such layer of particles (warned once)
   */
  static clear(layer) {
    return GpuParticles.clear(layer);
  }

  /**
   * What a layer holds and has taken, read from shared memory: for a HUD, a check or a test, not for every emit (it makes
   * a few objects). Each thread that emits (the page and each logic worker) has its own ring of the layer; the top-level
   * numbers are the calling thread's ring, and `threads` has every ring's, the page's first, then each logic worker's.
   * `capacity`: the particles the ring draws at once (maxParticlesPerThread, up to the next power of two; 0 on a thread
   * that cannot emit). `emitted` and `emits`: the particles and the emits it has taken since the scene began, uint32 counts
   * that wrap (a difference of two is `(b - a) >>> 0`). `overflows`: how many times its live particles were lost, written
   * over by newer emits or more in view than `capacity` (it should stay 0: raise maxParticlesPerThread, or emit less often).
   * @param {string|number} [layer] the layer's name or id; the entities' particles when left out
   * @returns {{ capacity: number, emitted: number, emits: number, overflows: number,
   *   threads: { capacity: number, emitted: number, emits: number, overflows: number }[] } | null} null when the scene
   *   has no such layer of particles
   */
  static stats(layer) {
    const rings = GpuParticles.stats(layer);
    if (rings === null) return null;
    const threads = rings.map((r) => ({ capacity: r.capacity, emitted: r.published, emits: r.calls, overflows: r.overflows }));
    const own = threads[GpuParticles.writerSlot] ?? { capacity: 0, emitted: 0, emits: 0, overflows: 0 };
    return { capacity: own.capacity, emitted: own.emitted, emits: own.emits, overflows: own.overflows, threads };
  }

  /**
   * DX-GPFOLLOW: a preset emitted from an entity every frame, with no call from the game after this one: a trail, a smoking
   * wreck, an engine's exhaust. `rate` particles a second of sim time (a pause stops it, Time.scale slows it), at the
   * entity's place (Transform) moved by the offset, which turns with it. It ends by itself when the entity despawns.
   * It runs on the thread that called it (the page or a logic worker), from that thread's own frame, and allocates
   * nothing a frame. unfollow and setFollowRate take its handle on that same thread.
   * @param {number|{ index: number }} entity an entity, or its index
   * @param {number} preset define()'s id
   * @param {{ rate?: number, offsetX?: number, offsetY?: number, offsetZ?: number, dirX?: number, dirY?: number,
   *   turn?: boolean }} [options] rate: particles a second (default 60); offsetX, offsetY: where on the entity, in its own
   *   frame (x the way it faces); offsetZ: px above its z; dirX, dirY: the direction of a preset with `speed`, in the
   *   entity's frame (-1, 0 is out of its back), the preset's own when left out; turn: false keeps the offset and the
   *   direction in the world's frame
   * @returns {number} the follower's handle (above 0); -1 on a thread that cannot emit (warned once)
   */
  static follow(entity, preset, options) {
    return GpuParticleFollow.follow(entity, preset, options);
  }

  /**
   * DX-GPFOLLOW: a follower emits no more (follow's handle, on the thread that started it).
   * @param {number} handle
   * @returns {boolean} false when there is no such follower (its entity despawned, or it was stopped already)
   */
  static unfollow(handle) {
    return GpuParticleFollow.stop(handle);
  }

  /**
   * DX-GPFOLLOW: another rate for a follower, particles a second (0 holds it, without ending it).
   * @param {number} handle follow's, on the thread that started it
   * @param {number} rate
   * @returns {boolean} false when there is no such follower
   */
  static setFollowRate(handle, rate) {
    return GpuParticleFollow.setRate(handle, rate);
  }

  /**
   * Starts a with* chain (ParticleEmitChain): every particle of its emit is launched at this vz, whatever its preset or
   * config says. The emit goes on the chain: `ParticleEmitter.withVz(vz).emitPreset(...)`. A new chain clears what an
   * earlier one left, and only the chain's own emit reads it.
   * @param {number} vz px of height a second, positive up
   * @returns {typeof ParticleEmitChain}
   */
  static withVz(vz) {
    const c = this._chainArgs;
    c.set(this._chainClear);
    c[CHAIN_VZ] = vz;
    return this._chain;
  }

  /**
   * Starts a with* chain: every particle of its emit is flipped so (true / false each), whatever its preset or config says.
   * @param {boolean} flipX
   * @param {boolean} flipY
   * @returns {typeof ParticleEmitChain}
   */
  static withFlip(flipX, flipY) {
    const c = this._chainArgs;
    c.set(this._chainClear);
    c[CHAIN_FLIP_X] = flipX ? 1 : 0;
    c[CHAIN_FLIP_Y] = flipY ? 1 : 0;
    return this._chain;
  }

  /**
   * Starts a with* chain: its emit multiplies its scale by `factor` (every value and range end of scale, or scaleX and
   * scaleY, from and to alike, before the draws).
   * @param {number} factor
   * @returns {typeof ParticleEmitChain}
   */
  static withScaleFactor(factor) {
    const c = this._chainArgs;
    c.set(this._chainClear);
    c[CHAIN_SCALE_FACTOR] = factor;
    return this._chain;
  }

  /**
   * Starts a with* chain: its emit multiplies its alpha by `factor` (every value and range end, from and to).
   * @param {number} factor
   * @returns {typeof ParticleEmitChain}
   */
  static withAlphaFactor(factor) {
    const c = this._chainArgs;
    c.set(this._chainClear);
    c[CHAIN_ALPHA_FACTOR] = factor;
    return this._chain;
  }

  /**
   * Starts a with* chain: its emit multiplies its `speed` by `factor` (both range ends): the launch speed along a
   * direction or an angleXY, not vx, vy or vz.
   * @param {number} factor
   * @returns {typeof ParticleEmitChain}
   */
  static withSpeedFactor(factor) {
    const c = this._chainArgs;
    c.set(this._chainClear);
    c[CHAIN_SPEED_FACTOR] = factor;
    return this._chain;
  }
}

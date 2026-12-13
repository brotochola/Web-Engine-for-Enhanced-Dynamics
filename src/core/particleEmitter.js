// ParticleEmitter: the particles a game emits. An emit leaves what its particles are drawn from, once, in the memory of a
// layer, and the GPU works out each of them every frame from its age (core/gpuParticles.js, which holds the keys a config
// can have and everything behind the calls here): however many they are, an emit costs the same and nothing runs for them
// on the CPU afterwards. Nothing reads them back: they do not collide, cannot be asked for, and are not saved.
//
// ParticleEmitter.emit({ texture: 'spark', x, y, z, count: 20, ... })   the one-off form
// const SPARKS = ParticleEmitter.define({ ... })                        once, at module level
// ParticleEmitter.emitPreset(SPARKS, x, y, z, count, dirX, dirY)        per shot: only what varies
// ParticleEmitter.withVz(vz).withScaleFactor(f).emitPreset(...)         the few other keys a game changes per emit
//
// A particle has a height (z and vz are Transform.z's: px above the floor, positive up), falls to the floor and stands
// among the sprites by its place on it; one emitted `flat` has neither, and its gravity pulls down the picture.

import {
  ARG_ALPHA_FACTOR,
  ARG_FLIP_X,
  ARG_FLIP_Y,
  ARG_SCALE_FACTOR,
  ARG_SPEED_FACTOR,
  ARG_VZ,
  EMIT_ARGS,
} from './emitArgs.js';
import { GpuParticleFollow } from './gpuParticleFollow.js';
import { GpuParticles } from './gpuParticles.js';

/** How a particle's decal blends with what the floor already has (the emit's `blendMode`, Decal.stamp's). */
export const DECAL_STAMPS_BLEND_MODE = Object.freeze({
  normal: 0,
  multiply: 1,
});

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
   * Any thread that runs game code can call it: the main thread and each logic worker.
   * @param {Object} config the keys: docs/guide/PARTICLES.md
   * @returns {number} how many were emitted
   */
  static emit(config) {
    return GpuParticles._emit(config);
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
   * emitPreset out and boxes the doubles it passes (particlePresetAlloc.test.js). */
  static _emitCompiled = GpuParticles._emitPreset.bind(GpuParticles);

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
   * The next emit on this thread (emitPreset or emit) launches every particle at this vz, whatever its preset or config
   * says. Returns ParticleEmitter, to chain into the emit.
   * @param {number} vz px of height per frame, positive up
   */
  static withVz(vz) {
    EMIT_ARGS[ARG_VZ] = vz;
    return this;
  }

  /**
   * The next emit on this thread flips every particle so (true / false each), whatever its preset or config says.
   * @param {boolean} flipX
   * @param {boolean} flipY
   */
  static withFlip(flipX, flipY) {
    EMIT_ARGS[ARG_FLIP_X] = flipX ? 1 : 0;
    EMIT_ARGS[ARG_FLIP_Y] = flipY ? 1 : 0;
    return this;
  }

  /**
   * The next emit on this thread multiplies its scale by `factor`: every value and range end of scale (or scaleX and
   * scaleY), from and to alike, before the draws.
   * @param {number} factor
   */
  static withScaleFactor(factor) {
    EMIT_ARGS[ARG_SCALE_FACTOR] = factor;
    return this;
  }

  /**
   * The next emit on this thread multiplies its alpha by `factor` (every value and range end, from and to).
   * @param {number} factor
   */
  static withAlphaFactor(factor) {
    EMIT_ARGS[ARG_ALPHA_FACTOR] = factor;
    return this;
  }

  /**
   * The next emit on this thread multiplies its `speed` by `factor` (both range ends): the launch speed along a
   * direction or an angleXY, not vx, vy or vz.
   * @param {number} factor
   */
  static withSpeedFactor(factor) {
    EMIT_ARGS[ARG_SPEED_FACTOR] = factor;
    return this;
  }
}

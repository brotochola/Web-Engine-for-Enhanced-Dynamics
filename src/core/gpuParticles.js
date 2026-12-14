// The particles' memory, and the emits into it (ParticleEmitter is the public front). A particle is emitted from any
// thread that runs game code and computed in the renderer's vertex shader from then on, from the recipe of the call that
// emitted it (tests/reference/gpuParticleEval.mjs is the same math in JS).
//
// Particles belong to a layer: the entities' (`particle.maxParticlesPerThread` in the scene's config: an emit with no `layer`), or
// one of LAYER_KIND.PARTICLES. Each has one SharedArrayBuffer (gpuParticleLayout.js) with a ring for each thread that
// runs game code (main, each logic worker). A thread only ever touches its own ring, so there are no locks: it writes a
// call's row (gpuCallRow.js), then publishes the counts.

import { Layer } from './layer.js';
import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { Time } from './timeScale.js';
import { checkEmit, checkPreset } from './debug/devChecks.js';
import { lookPassesOf } from '../render/lookPassConfig.js';
import { ARG_COUNT, EMIT_ARGS, clearEmitArgs, takeChain } from './emitArgs.js';
import { GPU_CALL_BIRTH, writeAlong, writeGpuCall } from './gpuCallRow.js';
import { BOX, GpuEffect } from './gpuEffect.js';
import { cameraHeightScaleY } from '../util/cameraView.js';
import { LAYER_KIND, PARTICLE_DEFAULTS, resolveZenithalMaxHeight } from '../util/configDefaults.js';
import { nearestKey } from '../util/configKeys.js';
import { gpuParticleRecords } from '../util/gpuParticleRecord.js';
import { rngFill } from '../util/utils.js';
import { bindBulletEnds, createBulletEnds } from '../util/bulletEnds.js';
import {
  GPU_CALL,
  GPU_CALL_PARTICLES,
  GPU_CALL_WORDS,
  GPU_ENDS,
  GPU_RECIPE,
  GPU_RECIPE_WORDS,
  GPU_RECORD_FLOATS,
  GPU_RING,
  GPU_FRAME_MS,
  GPU_RECIPE_HAS,
  GPU_STREAK,
  gpuLayerLayout,
  gpuRingCapacity,
  gpuWriterCount,
} from '../util/gpuParticleLayout.js';
import { onSceneReset } from '../util/sceneReset.js';

/** A ring with nothing alive moves its epoch to now when it is this far behind (keeps float32 births precise). */
const EPOCH_REBASE_MS = 60000;
/** DX-GPUBULLETS: the calls the entities' ring holds per bullet of the pool (its shots since the oldest in flight). */
const BULLET_CALLS = 4;
/** Particles a thread of a layer whose config says no `maxParticlesPerThread`. */
const LAYER_PARTICLES = 100000;
/** The most a layer can hold a thread. */
const MOST_PARTICLES = 1 << 24;

/** The keys of an emit's config: emit and define refuse any other, so a typo in one shows. */
export const EMIT_KEYS = new Set([
  'layer', 'flat', 'count', 'x', 'y', 'z', 'toX', 'toY', 'dirX', 'dirY', 'speed', 'spread', 'angleXY', 'vx', 'vy', 'vz', 'gravity',
  'drag', 'lifespan', 'delay', 'scale', 'scaleX', 'scaleY', 'alpha', 'tint', 'lightRadius', 'rotation', 'angularVelocity',
  'faceDirection', 'rotC', 'rotS', 'flipX', 'flipY', 'texture', 'spritesheet', 'animation', 'frame', 'anim',
  'bounces', 'bounciness', 'bounceFriction', 'stayOnTheFloor', 'blendMode', 'despawnOnGroundContact', 'fadeOnTheFloor',
  'streakMs', 'unshaded',
]);

/**
 * `cfg` is an object of EMIT_KEYS alone, or a TypeError says the first key that is not one, and the key it may have
 * meant. A for-in, not Object.keys: V8 walks the keys its shape keeps, so a literal emit allocates nothing more for the
 * check and pays a lookup in the Set a key.
 * @param {object} cfg
 * @param {string} what the call: 'emit' or 'define'
 */
function checkEmitKeys(cfg, what) {
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) notAConfig(what);
  for (const key in cfg) if (!EMIT_KEYS.has(key)) unknownEmitKey(key, what);
}

function notAConfig(what) {
  clearEmitArgs();
  throw new TypeError(`ParticleEmitter.${what}(config): config must be an object`);
}

function unknownEmitKey(key, what) {
  clearEmitArgs();
  const near = nearestKey(key, EMIT_KEYS);
  throw new TypeError(`ParticleEmitter.${what}: "${key}" is not an emit key${near ? `; did you mean "${near}"?` : ''} (${[...EMIT_KEYS].join(', ')})`);
}

/**
 * DX-GPUBULLETS: a bullet's own numbers for _emitBullet, beside EMIT_ARGS' place: its velocity (px/frame), its slot in
 * the table of ends, its generation, its lifespan (ms: where its head stops) and its streak (ms).
 */
export const BULLET_SHOT = new Float64Array(6);
export const SHOT = Object.freeze({ VX: 0, VY: 1, SLOT: 2, GENERATION: 3, LIFESPAN: 4, STREAK: 5 });
const ENDS_HAS = GPU_RECIPE_HAS.ENDS << 16;
const AIMED_FACE_HAS = (GPU_RECIPE_HAS.AIMED | GPU_RECIPE_HAS.FACE) << 16;

/** The sim clock of the call, and the numbers it draws: typed arrays, so no double is boxed. */
const NOW = new Float64Array(1);
const DRAWN = new Float64Array(1);
/**
 * ParticleEmitter.define's presets, for as long as this thread's modules live. A preset is compiled on its first emit, and again once
 * the scene's layers or atlas are others: its layer and its textures are names.
 * @type {{ config: object, effect: GpuEffect, info: object | null, layers: object[] | null, atlas: object | null }[]}
 */
const PRESETS = [];
const makePreset = (config) => ({ config, effect: new GpuEffect(), info: null, layers: null, atlas: null });
/** Preset 0: the config of a literal emit, compiled by it. */
const LITERAL = makePreset(null);
PRESETS.push(LITERAL);

/** One ring's views. The writer's own state lives here too (only the owning realm writes it). */
function bindRing(sab, r) {
  const recipeWords = r.callRows * GPU_RECIPE_WORDS;
  const callWords = r.callRows * GPU_CALL_WORDS;
  return {
    capacity: r.capacity,
    callRows: r.callRows,
    readableCalls: r.readableCalls,
    header: new Int32Array(sab, r.headerByte, 16),
    epoch: new Float64Array(sab, r.headerByte + GPU_RING.EPOCH_F64 * 8, 1),
    recipes: new Float32Array(sab, r.recipesByte, recipeWords),
    recipeBits: new Uint32Array(sab, r.recipesByte, recipeWords),
    calls: new Float32Array(sab, r.callsByte, callWords),
    callBits: new Uint32Array(sab, r.callsByte, callWords),
    // writer-side: the oldest call that may still be alive, and the sim ms the last of them all ends
    oldestLive: 0,
    liveUntil: new Float64Array(1).fill(-Infinity),
    // writer-side: the CLEARED mark (DX-GPCLEAR) as the writer last applied it, the header's int32
    clearedSeen: 0,
  };
}

export class GpuParticles {
  /** This realm's ring in every layer that has particles (gpuParticleLayout writer slots); -1 = this thread cannot emit. */
  static writerSlot = -1;
  /** Writer rings per layer (gpuWriterCount): main, each logic worker. */
  static writers = 0;
  /** Whether the scene's particles light it (lighting.particleLights): an emit's lightRadius is drawn. */
  static lights = false;
  /** @type {Array<null | { id: number, name: string, sab: SharedArrayBuffer, layout: object, rings: object[], sortWithEntities: boolean, look: boolean, heightScaleY: number, growth: number, fade: number, lights: boolean }>} */
  static _layers = [];
  static _warned = new Set();
  /** DX-GPUBULLETS: the bullets' ends (bulletEnds.js), in a scene with bullets; null in one without. */
  static bulletEnds = null;
  /** bulletEnds bound (bindBulletEnds), for the overflow check of the rings that hold bullets: null without bullets. */
  static _endsView = null;
  /**
   * Main thread, after Layer.initializeFromConfig: the memory of every layer that has particles.
   * @param {object} config the scene's: layers, particle, camera, lighting
   * @param {number} [numberOfLogicWorkers=1]
   */
  static initializeFromConfig(config, numberOfLogicWorkers = 1) {
    this.reset();
    this.writers = gpuWriterCount(numberOfLogicWorkers);
    this.lights = config.lighting?.enabled === true && config.lighting.particleLights === true;
    // DX-GPUBULLETS: a bullet is a particle of the entities' layer (or of its preset's), one call of one each. A ring's
    // calls go in order, so it holds every shot since the oldest still flying: BULLET_CALLS times the pool, for bullets
    // that hit in a fraction of their lifespan (a pool kept full fires again as fast as they hit).
    const maxBullets = config.bullet?.maxBullets | 0;
    this.bulletEnds = maxBullets > 0 ? createBulletEnds(maxBullets) : null;
    this._endsView = this.bulletEnds === null ? null : bindBulletEnds(this.bulletEnds);
    const inEntities = Math.max(config.particle?.maxParticlesPerThread | 0, maxBullets * BULLET_CALLS);
    const entities = Layer.getById(Layer.entitiesId);
    if (inEntities > 0 && entities) this._makeLayer(entities, inEntities, { sortWithEntities: config.renderer?.ySort === true }, config);
    for (const [name, layerConfig] of Object.entries(config.layers || {})) {
      const layer = layerConfig?.kind === LAYER_KIND.PARTICLES ? Layer.get(name) : null;
      if (layer) this._makeLayer(layer, layerConfig.maxParticlesPerThread ?? LAYER_PARTICLES, layerConfig, config);
    }
    return this;
  }

  /** A layer's memory: every thread's ring holds `perThread` particles. One that never emits never touches its own. */
  static _makeLayer(layer, perThread, layerConfig, { camera, particle }) {
    if (!Number.isInteger(perThread) || perThread < 1 || perThread > MOST_PARTICLES) {
      throw new RangeError(`The "${layer.name}" layer's maxParticlesPerThread must be a whole number from 1 to ${MOST_PARTICLES}, got ${perThread}`);
    }
    const layout = gpuLayerLayout(new Array(this.writers).fill(gpuRingCapacity(perThread)));
    // DX-WORLD3D 1e: what a px of height does on the screen, for every thread that emits into the layer and for its
    // renderer. It draws a particle higher up; in a view where height points at the camera (straight down, or from the
    // side), larger and fainter.
    const heightScaleY = cameraHeightScaleY({ camera });
    const towardsCamera = heightScaleY === 0 ? 1 / resolveZenithalMaxHeight(particle) : 0;
    this._bindLayer({
      id: layer.id,
      name: layer.name,
      sab: new SharedArrayBuffer(layout.bytes),
      layout,
      sortWithEntities: layerConfig.sortWithEntities === true,
      look: lookPassesOf(layerConfig.shader).length > 0,
      heightScaleY,
      growth: towardsCamera * (particle?.zenithalScaleFactor ?? PARTICLE_DEFAULTS.zenithalScaleFactor),
      fade: towardsCamera * Math.max(0, particle?.zenithalAlphaFade ?? PARTICLE_DEFAULTS.zenithalAlphaFade),
      lights: this.lights,
    });
  }

  static _bindLayer(info) {
    const rings = info.layout.rings.map((r) => bindRing(info.sab, r));
    // This realm's once-only warnings for the layer (emit warns on a cut call and on lapping live particles).
    this._layers[info.id] = { ...info, rings, warnedClamp: false, warnedOverflow: false };
  }

  /** Posted to workers with the scene's init data. */
  static getSerializableData() {
    return {
      writers: this.writers,
      lights: this.lights,
      bulletEnds: this.bulletEnds,
      layers: this._layers
        .filter(Boolean)
        .map(({ rings, warnedClamp, warnedOverflow, ...rest }) => rest),
    };
  }

  /** Workers: bind the memories the main thread made. */
  static initializeFromBuffers(data) {
    this._layers = [];
    this._warned.clear();
    this.writers = data?.writers | 0;
    this.lights = data?.lights === true;
    this.bulletEnds = data?.bulletEnds ?? null;
    this._endsView = this.bulletEnds === null ? null : bindBulletEnds(this.bulletEnds);
    for (const info of data?.layers || []) this._bindLayer(info);
  }

  static reset() {
    this._layers = [];
    this._warned.clear();
    this.writers = 0;
    this.lights = false;
    this.bulletEnds = null;
    this._endsView = null;
    this.writerSlot = -1;
  }

  /** The layers that have particles, by id (holes for the others). */
  static get layers() {
    return this._layers;
  }

  /** @param {string|number} [layer] a name or an id; the entities' when not given */
  static layerOf(layer) {
    if (layer === undefined || layer === null) return this._layers[Layer.entitiesId] || null;
    if (typeof layer === 'number') return this._layers[layer] || null;
    const l = typeof layer === 'string' ? Layer.get(layer) : null;
    return l ? this._layers[l.id] || null : null;
  }

  /**
   * Whether some layer's particles stand among the entities (theirs, or a layer of `sortWithEntities`): each pixel of theirs leaves its place on the
   * floor in the depth, and the layer's pixels test it (render/pixi/sortedParticles.js). It takes the entities' y-sort
   * (renderer.ySort). Pre-render and Pixi decide it the same way.
   * @param {object} config the scene's config
   */
  static sortsWithEntities(config) {
    return config?.renderer?.ySort === true && this._layers.some((l) => !!l && l.sortWithEntities);
  }

  /** Warn once per key in this realm; the message is built only the first time. */
  static _warnOnce(key, msg) {
    if (this._warned.has(key)) return;
    this._warned.add(key);
    console.warn(msg);
  }

  /**
   * ParticleEmitter.emit's config, compiled as preset 0 and emitted: _emitPreset's, for an emit given a config. Returns how
   * many were emitted.
   * @param {object} cfg
   */
  static _emitLiteral(cfg) {
    checkEmitKeys(cfg, 'emit');
    const info = this._emitLayer(cfg.layer);
    if (info === null) {
      clearEmitArgs(); // the with* overrides were this emit's
      return 0;
    }
    checkEmit(cfg, this.lights);
    try {
      const ring = info.rings[this.writerSlot];
      LITERAL.effect.compileInto(ring, ring.header[GPU_RING.CALLS] & (ring.callRows - 1), cfg);
    } catch (error) {
      clearEmitArgs();
      throw error;
    }
    LITERAL.info = info;
    LITERAL.layers = this._layers;
    LITERAL.atlas = SpriteSheetRegistry.atlas;
    const n = this._emitPreset(false, 0);
    LITERAL.layers = null; // 0 is nobody's preset: an emitPreset(0) throws
    return n;
  }

  /**
   * ParticleEmitter.define. Returns the preset's id.
   * @param {object} config emit's
   */
  static _define(config) {
    checkEmitKeys(config, 'define');
    const preset = makePreset(structuredClone(config));
    // One defined while its scene runs is ready for its first emit; a module's own are compiled by it.
    if (this.writerSlot >= 0 && this.layerOf(config.layer) !== null) this._compilePreset(preset);
    return PRESETS.push(preset) - 1;
  }

  /**
   * DX-GPUBULLETS: preset `k` (from _define) with another config, compiled again at its next emit (BulletPool.spawn's
   * one-off shot reuses its preset so).
   */
  static _redefine(k, config) {
    const preset = PRESETS[k];
    preset.config = config;
    preset.layers = null;
  }

  /** Whether `k` is one of ParticleEmitter.define's ids. */
  static _hasPreset(k) {
    return Number.isInteger(k) && k > 0 && k < PRESETS.length;
  }

  /** A preset's effect for the layers and the atlas of now. */
  static _compilePreset(preset) {
    const { config } = preset;
    if (config === null) {
      clearEmitArgs();
      throw new TypeError("ParticleEmitter.emitPreset: 0 is not a preset (ParticleEmitter.define's id)");
    }
    preset.info = this._emitLayer(config.layer);
    if (preset.info === null) return;
    try {
      preset.effect.compile(config);
    } catch (error) {
      preset.info = null;
      clearEmitArgs();
      throw error;
    }
    preset.layers = this._layers;
    preset.atlas = SpriteSheetRegistry.atlas;
  }

  /**
   * One emit of preset `k` (0: the config _emitLiteral has just compiled), with EMIT_ARGS over it, into this thread's ring
   * of its layer. The one core of every emit: past the 460 bytes of bytecode TurboFan inlines, so a game's code that emits
   * ten presets pays the size of their fronts and no more (particlePresetFronts.test.js). `chained` comes first, so a
   * front binds it (ParticleEmitter's false, a with* chain's true) and passes the preset alone: a chain's emit takes its
   * overrides (takeChain), any other emit leaves them. A literal emit comes in here too, with its config (`cfg`, and `k`
   * 0): what it compiles and checks costs its caller no inlining budget.
   * @param {boolean} chained
   * @param {number} k
   * @param {object} [cfg] ParticleEmitter.emit's config
   */
  static _emitPreset(chained, k, cfg) {
    if (chained) takeChain();
    if (cfg !== undefined) return this._emitLiteral(cfg);
    const preset = PRESETS[k];
    if (preset === undefined) {
      clearEmitArgs();
      throw new TypeError(`ParticleEmitter.emitPreset: ${k} is not a preset (ParticleEmitter.define's id)`);
    }
    if (preset.layers !== this._layers || preset.atlas !== SpriteSheetRegistry.atlas) this._compilePreset(preset);
    const { effect, info } = preset;
    if (info === null) {
      clearEmitArgs();
      return 0;
    }
    checkPreset(preset, this.lights);
    const ring = info.rings[this.writerSlot];
    const { box } = effect;
    let count = EMIT_ARGS[ARG_COUNT];
    if (count !== count) {
      count = box[BOX.COUNT];
      if (box[BOX.COUNT_TO] !== count) {
        rngFill(DRAWN, 0, 1);
        count += DRAWN[0] * (box[BOX.COUNT_TO] - count);
      }
    }
    count = Math.round(count);
    if (!(count > 0)) {
      clearEmitArgs();
      return 0;
    }
    const n = count > ring.capacity ? ring.capacity : count;
    if (n < count && !info.warnedClamp) {
      info.warnedClamp = true;
      console.warn(`ParticleEmitter: an emit of ${count} particles is more than "${info.name}" holds (${ring.capacity}); ${n} were emitted. Raise its maxParticlesPerThread.`);
    }

    // This thread is the ring's only writer: it reads its own counts plainly, and the readers see a call by CALLS, stored
    // last and alone as an atomic (a store that waits for the row's before it).
    const { header, callBits } = ring;
    Time.readSimNowInto(NOW, 0);
    this._moveEpoch(ring);
    GPU_CALL_BIRTH[0] = NOW[0] - ring.epoch[0];
    const particles = header[GPU_RING.PUBLISHED] >>> 0;
    const calls = header[GPU_RING.CALLS] >>> 0;
    const rows = n <= GPU_CALL_PARTICLES ? 1 : Math.ceil(n / GPU_CALL_PARTICLES);
    if (((calls + rows - ring.oldestLive) >>> 0) > ring.readableCalls) this._checkOverflow(info, ring, calls + rows);

    const row = calls & (ring.callRows - 1);
    writeGpuCall(effect, ring, row, info);
    clearEmitArgs();
    const epochGen = header[GPU_RING.EPOCH_GEN] >>> 0;
    for (let k = 0; k < rows; k++) {
      // A call of more particles than a word can tell apart is as many rows, each with a seed of its own.
      const r = (calls + k) & (ring.callRows - 1);
      const c = r * GPU_CALL_WORDS;
      if (k > 0) {
        ring.recipeBits.copyWithin(r * GPU_RECIPE_WORDS, row * GPU_RECIPE_WORDS, (row + 1) * GPU_RECIPE_WORDS);
        callBits.copyWithin(c, row * GPU_CALL_WORDS, (row + 1) * GPU_CALL_WORDS);
      }
      rngFill(DRAWN, 0, 1);
      ring.recipeBits[r * GPU_RECIPE_WORDS + GPU_RECIPE.SEED] = DRAWN[0] * 4294967296;
      const before = k * GPU_CALL_PARTICLES;
      callBits[c + GPU_CALL.FIRST] = particles + before;
      callBits[c + GPU_CALL.COUNT] = Math.min(n - before, GPU_CALL_PARTICLES);
      callBits[c + GPU_CALL.EPOCH_GEN] = epochGen;
    }
    if (effect.along) {
      for (let k = 0; k < rows; k++) writeAlong(effect, ring, (calls + k) & (ring.callRows - 1), k * GPU_CALL_PARTICLES, n);
    }
    const end = ring.epoch[0] + ring.calls[row * GPU_CALL_WORDS + GPU_CALL.END_F];
    if (end > ring.liveUntil[0]) ring.liveUntil[0] = end;
    header[GPU_RING.PUBLISHED] = particles + n;
    Atomics.store(header, GPU_RING.CALLS, (calls + rows) | 0);
    return n;
  }

  /**
   * DX-GPUBULLETS: one bullet, a call of one particle of preset `k` (BulletPool's, defined with ParticleEmitter's keys)
   * at EMIT_ARGS' x, y and z, with BULLET_SHOT's numbers: a straight flight at a float velocity, its slot and generation
   * in the table of ends, and a box from the muzzle to where its lifespan takes it. Returns 1, or 0 when it has no layer.
   */
  static _emitBullet(k) {
    const preset = PRESETS[k];
    if (preset.layers !== this._layers || preset.atlas !== SpriteSheetRegistry.atlas) this._compilePreset(preset);
    const { effect, info } = preset;
    if (info === null) {
      clearEmitArgs();
      return 0;
    }
    const ring = info.rings[this.writerSlot];
    const { header, callBits, recipeBits: bits, recipes: floats, calls: callFloats } = ring;
    Time.readSimNowInto(NOW, 0);
    this._moveEpoch(ring);
    GPU_CALL_BIRTH[0] = NOW[0] - ring.epoch[0];
    const particles = header[GPU_RING.PUBLISHED] >>> 0;
    const calls = header[GPU_RING.CALLS] >>> 0;
    if (((calls + 1 - ring.oldestLive) >>> 0) > ring.readableCalls) this._checkOverflow(info, ring, calls + 1);
    const row = calls & (ring.callRows - 1);
    const x = EMIT_ARGS[0];
    const y = EMIT_ARGS[1];
    const z = EMIT_ARGS[2];
    writeGpuCall(effect, ring, row, info);
    clearEmitArgs();
    const shot = BULLET_SHOT;
    const b = row * GPU_RECIPE_WORDS;
    bits[b + GPU_RECIPE.FRAME_0_HAS] = (bits[b + GPU_RECIPE.FRAME_0_HAS] & ~AIMED_FACE_HAS) | ENDS_HAS
      | (shot[SHOT.STREAK] > 0 ? 0 : GPU_RECIPE_HAS.FACE << 16);
    bits[b + GPU_STREAK.GENERATION] = shot[SHOT.GENERATION];
    floats[b + GPU_STREAK.STREAK_F] = shot[SHOT.STREAK];
    bits[b + GPU_STREAK.SLOT] = shot[SHOT.SLOT];
    floats[b + GPU_STREAK.VX_F] = shot[SHOT.VX];
    floats[b + GPU_STREAK.VY_F] = shot[SHOT.VY];
    rngFill(DRAWN, 0, 1);
    bits[b + GPU_RECIPE.SEED] = DRAWN[0] * 4294967296;
    // The box: the flight from the muzzle to where the lifespan stops its head, the picture's half round it.
    const c = row * GPU_CALL_WORDS;
    const reach = shot[SHOT.LIFESPAN] / GPU_FRAME_MS;
    const toX = x + shot[SHOT.VX] * reach;
    const toY = y + shot[SHOT.VY] * reach;
    const half = effect.box[BOX.HALF] + effect.box[BOX.LIGHT];
    const above = effect.heighted && z > 0 ? z * info.heightScaleY : 0;
    callFloats[c + GPU_CALL.MIN_X_F] = (x < toX ? x : toX) - half;
    callFloats[c + GPU_CALL.MAX_X_F] = (x > toX ? x : toX) + half;
    callFloats[c + GPU_CALL.MIN_Y_F] = (y < toY ? y : toY) - half - above;
    callFloats[c + GPU_CALL.MAX_Y_F] = (y > toY ? y : toY) + half;
    callBits[c + GPU_CALL.FIRST] = particles;
    callBits[c + GPU_CALL.COUNT] = 1;
    callBits[c + GPU_CALL.EPOCH_GEN] = header[GPU_RING.EPOCH_GEN] >>> 0;
    const end = ring.epoch[0] + callFloats[c + GPU_CALL.END_F];
    if (end > ring.liveUntil[0]) ring.liveUntil[0] = end;
    header[GPU_RING.PUBLISHED] = particles + 1;
    Atomics.store(header, GPU_RING.CALLS, (calls + 1) | 0);
    return 1;
  }

  /** The layer an emit of this thread goes to, or null with the reason said once. */
  static _emitLayer(layer) {
    const info = this.layerOf(layer);
    if (!info) {
      this._warnOnce(`layer:${layer}`, layer === undefined
        ? 'ParticleEmitter: this scene holds no particles among its entities: set particle.maxParticlesPerThread in its config, or name a layer of LAYER_KIND.PARTICLES in the emit'
        : `ParticleEmitter: "${layer}" is not a layer of particles (LAYER_KIND.PARTICLES)`);
      return null;
    }
    if (this.writerSlot < 0 || !info.rings[this.writerSlot]) {
      this._warnOnce('writer', 'ParticleEmitter: particles are emitted from the main thread or a logic worker');
      return null;
    }
    return info;
  }

  /** Births are float32 ms after the ring's epoch, so a quiet ring moves it to now (NOW[0]). */
  static _moveEpoch(ring) {
    const now = NOW[0];
    const header = ring.header;
    if (now < ring.liveUntil[0] || (now - ring.epoch[0] <= EPOCH_REBASE_MS && Atomics.load(header, GPU_RING.EPOCH_GEN) !== 0)) return;
    ring.epoch[0] = now;
    Atomics.add(header, GPU_RING.EPOCH_GEN, 1);
    // Every call before has ended, by the old epoch: the new one would read their ends as times to come.
    ring.oldestLive = Atomics.load(header, GPU_RING.CALLS) >>> 0;
  }

  /** Calls still alive about to be written over, with the ring at `calls` (absolute). */
  static _checkOverflow(info, ring, calls) {
    const now = NOW[0];
    const epoch = ring.epoch[0];
    const before = ring.header[GPU_RING.CALLS] >>> 0;
    if (Atomics.load(ring.header, GPU_RING.CLEARED) !== ring.clearedSeen) this._dropCleared(ring);
    if (((before - ring.oldestLive) >>> 0) > ring.callRows) ring.oldestLive = (before - ring.callRows) >>> 0;
    const ends = this._endsView;
    while (ring.oldestLive !== before) {
      const row = ring.oldestLive & (ring.callRows - 1);
      if (epoch + ring.calls[row * GPU_CALL_WORDS + GPU_CALL.END_F] > now) {
        // DX-GPUBULLETS: a bullet's call lives its whole lifespan by END_F, but most end sooner (a hit), and a ring would
        // lap the calls of bullets long gone. The table of ends says when one is over: its end told and its streak
        // drained since, or a newer shot of its slot ended since. (Inline: a first call of a helper this late allocates.)
        const b = row * GPU_RECIPE_WORDS;
        if (ends === null || ((ring.recipeBits[b + GPU_RECIPE.FRAME_0_HAS] >>> 16) & GPU_RECIPE_HAS.ENDS) === 0) break;
        const at = ring.recipeBits[b + GPU_STREAK.SLOT] * GPU_ENDS.WORDS;
        if (at >= ends.table.length) break;
        const generation = ring.recipeBits[b + GPU_STREAK.GENERATION];
        const told = Atomics.load(ends.table, at + GPU_ENDS.GENERATION);
        if (told !== generation ? ((told - generation) | 0) <= 0
          : epoch + ring.recipes[b + GPU_RECIPE.BIRTH_F] + ends.tableFloats[at + GPU_ENDS.END_F] + ring.recipes[b + GPU_STREAK.STREAK_F] > now) break;
      }
      ring.oldestLive = (ring.oldestLive + 1) >>> 0;
    }
    if (((calls - ring.oldestLive) >>> 0) <= ring.readableCalls) return;
    this.lost(info, ring, `wrote over emits whose particles were still alive: a thread's ring holds ${ring.callRows} emits here, from the oldest alive to the newest. Emit more particles a call, or raise its maxParticlesPerThread.`);
  }

  /**
   * DX-GPCLEAR: every particle of `layer` emitted so far is gone, on every thread's ring; an emit after the call, on this
   * thread, is drawn. Any thread can call it: it takes no ring of its own, it raises each ring's CLEARED mark to the calls
   * that ring has, and the renderer and the decal stamps leave out what is before it. An emit another thread makes at
   * the same moment may fall either side.
   * @param {string|number} [layer] a name or an id; the entities' when not given
   * @returns {boolean} whether the layer has particles (one that has none warns once)
   */
  static clear(layer) {
    const info = this.layerOf(layer);
    if (info === null) {
      this._warnOnce(`clear:${layer}`, layer === undefined
        ? 'ParticleEmitter.clear: this scene holds no particles among its entities (particle.maxParticlesPerThread)'
        : `ParticleEmitter.clear: "${layer}" is not a layer of particles (LAYER_KIND.PARTICLES)`);
      return false;
    }
    for (let r = 0; r < info.rings.length; r++) {
      const ring = info.rings[r];
      const header = ring.header;
      const calls = Atomics.load(header, GPU_RING.CALLS);
      // Raised, never lowered: a clear on another thread may have read more calls.
      for (let mark = Atomics.load(header, GPU_RING.CLEARED); ((calls - mark) | 0) > 0;) {
        const was = Atomics.compareExchange(header, GPU_RING.CLEARED, mark, calls);
        if (was === mark) break;
        mark = was;
      }
      if (r === this.writerSlot) this._dropCleared(ring);
    }
    return true;
  }

  /** The writer's view of its ring after a clear: what is before the mark is not alive, and its time need not pass. */
  static _dropCleared(ring) {
    ring.clearedSeen = Atomics.load(ring.header, GPU_RING.CLEARED);
    const cleared = ring.clearedSeen >>> 0;
    if (((cleared - ring.oldestLive) | 0) <= 0) return;
    ring.oldestLive = cleared;
    if (cleared === Atomics.load(ring.header, GPU_RING.CALLS) >>> 0) ring.liveUntil[0] = -Infinity;
  }

  /** Particles of `ring` still alive were lost: counted, and said once a layer and thread. */
  static lost(info, ring, how) {
    Atomics.add(ring.header, GPU_RING.OVERFLOW, 1);
    if (info.warnedOverflow) return;
    info.warnedOverflow = true;
    console.warn(`ParticleEmitter: "${info.name}" ${how}`);
  }

  /**
   * Where GPU particle `slot` of `layer`'s writer ring `ring` is now (debugging). Null when the slot holds nothing.
   * @param {string|number} layer
   * @param {number} ring writer slot
   * @param {number} slot the particle's slot in that ring: its absolute count & (capacity - 1)
   * @param {(rec: Float32Array, base: number, now: number, out: object, heightScaleY: number, towards: { growth: number, fade: number }) => object} evaluate
   *   the shader's math in JS: evaluateGpuParticle of tests/reference/gpuParticleEval.mjs
   */
  static evaluate(layer, ring, slot, evaluate) {
    const info = this.layerOf(layer);
    const r = info?.rings[ring | 0];
    if (!r || slot < 0 || slot >= r.capacity) return null;
    const calls = Atomics.load(r.header, GPU_RING.CALLS) >>> 0;
    for (let back = 1; back <= Math.min(calls, r.callRows); back++) {
      const row = (calls - back) & (r.callRows - 1);
      const c = row * GPU_CALL_WORDS;
      const index = (slot - r.callBits[c + GPU_CALL.FIRST]) & (r.capacity - 1);
      if (index >= r.callBits[c + GPU_CALL.COUNT]) continue;
      const rec = new Float32Array(GPU_RECORD_FLOATS);
      gpuParticleRecords(r, row, index, 1, rec, new Uint32Array(rec.buffer), 0);
      return evaluate(rec, 0, Time.simNowMs - r.epoch[0], {}, info.heightScaleY, info);
    }
    return null;
  }

  /**
   * Fill stats per writer ring of a layer: the particles and calls it ever took, overflows, capacity.
   * @param {string|number} layer
   */
  static stats(layer) {
    const info = this.layerOf(layer);
    if (!info) return null;
    return info.rings.map((r) => ({
      capacity: r.capacity,
      published: Atomics.load(r.header, GPU_RING.PUBLISHED) >>> 0,
      calls: Atomics.load(r.header, GPU_RING.CALLS) >>> 0,
      overflows: Atomics.load(r.header, GPU_RING.OVERFLOW) >>> 0,
    }));
  }
}

onSceneReset(() => GpuParticles.reset());

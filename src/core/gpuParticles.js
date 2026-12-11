// GPU particles: emitted from any writer thread into LAYER_KIND.GPU_PARTICLES layers, then computed entirely in the
// renderer's vertex shader from the recipe of the call that emitted them (tests/reference/gpuParticleEval.mjs is the same
// math in JS). Nothing reads them back: they do not collide, cannot be queried, are not saved, and cost nothing per frame
// on the CPU; a call costs the same whatever its count.
//
// Memory (gpuParticleLayout.js): each GPU layer has one SharedArrayBuffer with one ring per writer thread (main,
// each logic worker, the particle worker). A writer only ever touches its own ring, so there are no locks: it
// writes a call's row (gpuCallRow.js), then publishes the counts. ParticleEmitter.emitGpu is the public entry
// point.

import { Layer } from './layer.js';
import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { Time } from './timeScale.js';
import { lookPassesOf } from '../render/lookPassConfig.js';
import { ARG_COUNT, EMIT_ARGS, clearEmitArgs } from './emitArgs.js';
import { GPU_CALL_BIRTH, writeGpuCall } from './gpuCallRow.js';
import { BOX, GpuEffect } from './gpuEffect.js';
import { LAYER_KIND } from '../util/configDefaults.js';
import { gpuParticleRecords } from '../util/gpuParticleRecord.js';
import { rngFill } from '../util/utils.js';
import {
  GPU_CALL,
  GPU_CALL_PARTICLES,
  GPU_CALL_WORDS,
  GPU_RECIPE,
  GPU_RECIPE_WORDS,
  GPU_RECORD_FLOATS,
  GPU_RING,
  gpuLayerLayout,
  gpuRingCapacities,
  gpuWriterCount,
} from '../util/gpuParticleLayout.js';

/** A ring with nothing alive moves its epoch to now when it is this far behind (keeps float32 births precise). */
const EPOCH_REBASE_MS = 60000;
/** CPU emit keys GPU particles do not have; each is reported once. */
export const UNSUPPORTED_KEYS = [
  'lightRadius', 'layers', 'renderOnly', 'blendMode', 'rotC', 'rotS', 'wind', 'turbulence',
];

/** The keys of an emitGpu config. */
const EMIT_KEYS = new Set([
  'layer', 'heighted', 'count', 'x', 'y', 'z', 'dirX', 'dirY', 'speed', 'spread', 'angleXY', 'vx', 'vy', 'vz', 'gravity', 'drag',
  'lifespan', 'delay', 'scale', 'scaleX', 'scaleY', 'alpha', 'tint', 'rotation', 'angularVelocity', 'flipX', 'flipY',
  'texture', 'spritesheet', 'animation', 'frame', 'anim',
  'bounces', 'bounciness', 'bounceFriction', 'stayOnTheFloor', 'despawnOnGroundContact', 'fadeOnTheFloor',
]);

/** The sim clock of the call, and the numbers it draws: typed arrays, so no double is boxed. */
const NOW = new Float64Array(1);
const DRAWN = new Float64Array(1);
/** The config of a literal emit, compiled. */
const LITERAL = new GpuEffect();

/**
 * defineGpu's presets, for as long as this thread's modules live. A preset is compiled on its first emit, and again once
 * the scene's layers or atlas are others: its layer and its textures are names.
 * @type {{ config: object, effect: GpuEffect, info: object | null, layers: object[] | null, atlas: object | null }[]}
 */
const PRESETS = [];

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
    // writer-side: the oldest call that may still be alive, and the absolute time the last of them all ends
    oldestLive: 0,
    liveUntil: new Float64Array(1).fill(-Infinity),
  };
}

export class GpuParticles {
  /** This realm's ring in every GPU layer (gpuParticleLayout writer slots); -1 = this thread cannot emit. */
  static writerSlot = -1;
  /** Writer rings per GPU layer (gpuWriterCount): main, each logic worker, the particle worker. */
  static writers = 0;
  /** @type {Array<null | { id: number, name: string, sab: SharedArrayBuffer, layout: object, rings: object[], sortWithEntities: boolean, look: boolean, pixelSnap: boolean, heightScaleY: number, maxParticles: number }>} */
  static _layers = [];
  static _warned = new Set();
  /**
   * Main thread, after Layer.initializeFromConfig: one memory per GPU_PARTICLES layer.
   * @param {Record<string, object>} layersConfig scene config.layers
   * @param {number} numberOfLogicWorkers
   * @param {number} [heightScaleY=1] the camera's (cameraHeightScaleY): screen px a px of a heighted particle's height
   *   rises
   */
  static initializeFromConfig(layersConfig = {}, numberOfLogicWorkers = 1, heightScaleY = 1) {
    this.reset();
    const writers = gpuWriterCount(numberOfLogicWorkers);
    this.writers = writers;
    for (const [name, config] of Object.entries(layersConfig || {})) {
      if (config?.kind !== LAYER_KIND.GPU_PARTICLES) continue;
      const layer = Layer.get(name);
      if (!layer) continue;
      const shares = this._ringShares(config.gpuRings, numberOfLogicWorkers, writers);
      const caps = gpuRingCapacities(config.maxParticles ?? 100000, writers, shares);
      const layout = gpuLayerLayout(caps);
      const sab = new SharedArrayBuffer(layout.bytes);
      this._bindLayer({
        id: layer.id,
        name,
        sab,
        layout,
        sortWithEntities: config.sortWithEntities === true,
        look: lookPassesOf(config.shader).length > 0,
        pixelSnap: config.pixelSnap === true,
        // DX-WORLD3D 1e: the camera's heightScaleY, for every thread that emits into the layer and for its renderer.
        heightScaleY: +heightScaleY >= 0 ? +heightScaleY : 1,
        maxParticles: caps.reduce((a, b) => a + b, 0),
        // What the config asked for, for the warnings that say how much of it a thread's ring got.
        requested: config.maxParticles ?? 100000,
      });
    }
    return this;
  }

  /** `gpuRings: { main, logic, particle }` weights: logic's weight goes to every logic worker. */
  static _ringShares(spec, numberOfLogicWorkers, writers) {
    if (!spec || typeof spec !== 'object') return null;
    const shares = new Array(writers).fill(1);
    const num = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
    shares[0] = num(spec.main, 1);
    const logic = num(spec.logic, 1);
    for (let i = 1; i < writers - 1; i++) shares[i] = logic / Math.max(1, numberOfLogicWorkers | 0);
    shares[writers - 1] = num(spec.particle, 1);
    return shares;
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
    for (const info of data?.layers || []) this._bindLayer(info);
  }

  /** The particle worker's writer slot (the last ring). */
  static get particleWorkerSlot() {
    return this.writers - 1;
  }

  static reset() {
    this._layers = [];
    this._warned.clear();
    this.writers = 0;
    this.writerSlot = -1;
  }

  /** The GPU layers, by id (null holes for other layers). */
  static get layers() {
    return this._layers;
  }

  /** @param {string|number} layer */
  static layerOf(layer) {
    if (typeof layer === 'number') return this._layers[layer] || null;
    const l = typeof layer === 'string' ? Layer.get(layer) : null;
    return l ? this._layers[l.id] || null : null;
  }

  /**
   * Whether some GPU layer stands among the entities (`sortWithEntities`): each pixel of theirs leaves its place on the
   * floor in the depth, and the layer's pixels test it (render/pixi/sortedParticles.js). It takes the entities' y-sort
   * (renderer.ySort). Pre-render and Pixi decide it the same way.
   * @param {object} config the scene's config
   */
  static sortsWithEntities(config) {
    return config?.renderer?.ySort === true && this._layers.some((l) => !!l && l.sortWithEntities);
  }

  /** How a thread's ring came out of the layer's maxParticles, and how to give it more (the warnings' advice). */
  static _ringShareText(info, ring) {
    const writers = info.rings.length;
    return `maxParticles ${info.requested} is split between ${writers} writer rings (the main thread, each logic worker, the particle worker), each rounded down to a power of two: this one got ${ring.capacity}. Give the thread that emits a larger share with gpuRings (for example { main: 0, logic: 1, particle: 0 } when only entities emit), or raise maxParticles.`;
  }

  /** Warn once per key in this realm; the message is built only the first time. */
  static _warnOnce(key, msg) {
    if (this._warned.has(key)) return;
    this._warned.add(key);
    console.warn(msg);
  }

  /** Once per key: the config's keys GPU particles ignore (a config that has one, off the hot path). */
  static _warnUnsupported(cfg) {
    for (let k = 0; k < UNSUPPORTED_KEYS.length; k++) {
      const key = UNSUPPORTED_KEYS[k];
      if (cfg[key] !== undefined) {
        this._warnOnce(key, `ParticleEmitter.emitGpu: "${key}" is not supported by GPU particles and is ignored`);
      }
    }
  }

  /**
   * Emit GPU particles: ParticleEmitter.emitGpu's body (the one public way to emit a config). Returns how many were
   * written.
   * @param {object} cfg
   */
  static _emit(cfg) {
    const info = cfg ? this._emitLayer(cfg.layer) : null;
    if (info === null) {
      clearEmitArgs(); // the with* overrides were this emit's
      return 0;
    }
    this._warnIgnored(cfg);
    try {
      const ring = info.rings[this.writerSlot];
      LITERAL.compileInto(ring, ring.header[GPU_RING.CALLS] & (ring.callRows - 1), cfg);
    } catch (error) {
      clearEmitArgs();
      throw error;
    }
    return this._emitEffect(LITERAL, info);
  }

  /**
   * A preset of GPU particles (ParticleEmitter.defineGpu). Returns its number here.
   * @param {object} config emitGpu's
   */
  static _define(config) {
    if (config === null || typeof config !== 'object' || Array.isArray(config)) {
      throw new TypeError('ParticleEmitter.defineGpu(config): config must be an object');
    }
    for (const key of Object.keys(config)) {
      if (!EMIT_KEYS.has(key)) throw new TypeError(`ParticleEmitter.defineGpu: "${key}" is not an emitGpu key (${[...EMIT_KEYS].join(', ')})`);
    }
    const preset = { config: structuredClone(config), effect: new GpuEffect(), info: null, layers: null, atlas: null };
    // One defined while its scene runs is ready for its first emit; a module's own are compiled by it.
    if (this.writerSlot >= 0 && this.layerOf(config.layer) !== null) this._compilePreset(preset);
    return PRESETS.push(preset) - 1;
  }

  /** A preset's effect for the layers and the atlas of now. */
  static _compilePreset(preset) {
    const { config } = preset;
    preset.info = this._emitLayer(config.layer);
    if (preset.info === null) return;
    this._warnIgnored(config);
    preset.effect.compile(config);
    preset.layers = this._layers;
    preset.atlas = SpriteSheetRegistry.atlas;
  }

  /** One emit of preset `k`, with EMIT_ARGS over it. */
  static _emitPreset(k) {
    const preset = PRESETS[k];
    if (preset === undefined) {
      clearEmitArgs();
      throw new TypeError(`ParticleEmitter.emitPreset: ${-1 - k} is not a preset (ParticleEmitter.defineGpu's id)`);
    }
    if (preset.layers !== this._layers || preset.atlas !== SpriteSheetRegistry.atlas) this._compilePreset(preset);
    if (preset.info === null) {
      clearEmitArgs();
      return 0;
    }
    return this._emitEffect(preset.effect, preset.info);
  }

  /** The layer an emit of this thread goes to, or null with the reason said once. */
  static _emitLayer(layer) {
    const info = this.layerOf(layer);
    if (!info) {
      this._warnOnce(`layer:${layer}`, `ParticleEmitter.emitGpu: "${layer}" is not a GPU_PARTICLES layer`);
      return null;
    }
    if (this.writerSlot < 0 || !info.rings[this.writerSlot]) {
      this._warnOnce('writer', 'ParticleEmitter.emitGpu: GPU particles are emitted from the main thread, a logic worker or the particle worker');
      return null;
    }
    return info;
  }

  /** One emit of a compiled effect, with EMIT_ARGS over it, into this thread's ring of the layer. */
  static _emitEffect(effect, info) {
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
      console.warn(`ParticleEmitter.emitGpu: ${count} particles is more than this thread's ring in "${info.name}" holds (${ring.capacity}); ${n} were emitted. ${this._ringShareText(info, ring)}`);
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
    const end = ring.epoch[0] + ring.calls[row * GPU_CALL_WORDS + GPU_CALL.END_F];
    if (end > ring.liveUntil[0]) ring.liveUntil[0] = end;
    header[GPU_RING.PUBLISHED] = particles + n;
    Atomics.store(header, GPU_RING.CALLS, (calls + rows) | 0);
    return n;
  }

  /** Once a key: what the config asks that GPU particles do not do. */
  static _warnIgnored(cfg) {
    // E-172: one named read per key (a config normally has none of them), not a loop of keyed reads by their names
    // on every call; the keys are UNSUPPORTED_KEYS (gpuParticleUnsupportedKeys.test.js holds the two lists together).
    if (
      cfg.lightRadius !== undefined ||
      cfg.layers !== undefined ||
      cfg.renderOnly !== undefined ||
      cfg.blendMode !== undefined ||
      cfg.rotC !== undefined ||
      cfg.rotS !== undefined ||
      cfg.wind !== undefined ||
      cfg.turbulence !== undefined
    ) {
      this._warnUnsupported(cfg);
    }
    if (cfg.heighted !== true) this._warnHeightKeys(cfg);
  }

  /** Once: a flat particle's keys of height and floor, which emit's model has and emitFlat's (the default) has not. */
  static _warnHeightKeys(cfg) {
    if (
      cfg.z === undefined && cfg.vz === undefined && cfg.bounces === undefined && cfg.stayOnTheFloor === undefined &&
      cfg.despawnOnGroundContact === undefined && cfg.fadeOnTheFloor === undefined
    ) return;
    this._warnOnce('flat-z', 'ParticleEmitter.emitGpu: "z", "vz" and the floor\'s keys ("bounces", "stayOnTheFloor", "despawnOnGroundContact", "fadeOnTheFloor") act only with heighted: true (emit\'s model); without it they are ignored and gravity pulls on vy, as in emitFlat');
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
    if (((before - ring.oldestLive) >>> 0) > ring.callRows) ring.oldestLive = (before - ring.callRows) >>> 0;
    while (ring.oldestLive !== before) {
      const c = (ring.oldestLive & (ring.callRows - 1)) * GPU_CALL_WORDS;
      if (epoch + ring.calls[c + GPU_CALL.END_F] > now) break;
      ring.oldestLive = (ring.oldestLive + 1) >>> 0;
    }
    if (((calls - ring.oldestLive) >>> 0) <= ring.readableCalls) return;
    this.lost(info, ring, `wrote over calls whose particles were still alive: this thread's ring holds ${ring.callRows} emitGpu calls. Make fewer, larger calls.`);
  }

  /** Particles of `ring` still alive were lost: counted, and said once a layer and thread. */
  static lost(info, ring, how) {
    Atomics.add(ring.header, GPU_RING.OVERFLOW, 1);
    if (info.warnedOverflow) return;
    info.warnedOverflow = true;
    console.warn(`ParticleEmitter.emitGpu: "${info.name}" ${how} ${this._ringShareText(info, ring)}`);
  }

  /**
   * Where GPU particle `slot` of `layer`'s writer ring `ring` is now (debugging). Null when the slot holds nothing.
   * @param {string|number} layer
   * @param {number} ring writer slot
   * @param {number} slot the particle's slot in that ring: its absolute count & (capacity - 1)
   * @param {(rec: Float32Array, base: number, now: number, out: object, heightScaleY: number) => object} evaluate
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
      return evaluate(rec, 0, Time.simNowMs - r.epoch[0], {}, info.heightScaleY);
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

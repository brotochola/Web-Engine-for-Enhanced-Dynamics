// N-667 (the outside review's F6): does a GPU particle that stays where it lands (stayOnTheFloor) leave the screen before
// its decal is on it? A burst lands on a floor of decal tiles, and every main frame of sim time the parts run in Node as
// they run in a scene: the real particle worker (its stamps into the tiles: gpuDecalStamps.js), the renderer's real decal
// upload (PixiDecalTiles.update over a stand-in GL) and the renderer's real particle list and uniforms
// (GpuParticleLayerBatch). The worker and the renderer may tick every frame (60 Hz) or every second one (30 Hz: a scene's
// workers at fixedFps 30, the phone's).
//
// For each particle followed: when it lands; the frames it is drawn after that (in its call's list, and alive by
// tests/reference/gpuParticleEval.mjs, the shaders' math, with the uniforms the batch set); the frame its stamp was
// flushed into the tiles, and the first frame its tile shows it (uploaded after the stamp, and in the tiles' instances:
// a tile stamped for the first time is drawn from the next frame's cull). A blink is a frame after the landing that
// shows neither the particle nor its stain.
//
//   node tests/bench/stampHoldProbe.mjs [--drops 200000] [--per-call 8] [--worker-every 1] [--renderer-every 1]
//     [--renderer-phase 0] [--max-uploads 32] [--sample 8] [--frames 150] [--together 0] [--json]
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { bindDecalPremultiply } from '../../src/render/decalPremultiplyClient.js';
import { GpuParticleEnds } from '../../src/render/gpuParticleEnds.js';
import { GpuParticleLayerBatch } from '../../src/render/gpuParticleBatch.js';
import { PixiDecalTiles } from '../../src/render/pixi/decalTiles.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { createDecalMemory } from '../../src/util/decalMemory.js';
import { GPU_LANDING, GPU_LANDING_FIELDS, gpuParticleLandings } from '../../src/util/gpuParticleLanding.js';
import { GPU_CALL, GPU_CALL_WORDS, GPU_FRAME_MS, GPU_REC, GPU_RECORD_FLOATS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import { seededRandom } from '../../src/util/utils.js';
import { Texture } from '../../src/vendor/pixi.min.js';
import { readEngineShader } from '../node/engineShaderSources.mjs';
import { evaluateGpuParticle } from '../reference/gpuParticleEval.mjs';
import { bloodTexture } from './decalStampWasmMicrobench.mjs';
import { initWorker, loadWorker, quietly } from './workerHarness.mjs';

/** landingDecalsScene's floor and view: 4096 x 2304 world px, 256 px tiles at a decal px a world px, a 1600 x 900 view. */
const WORLD_W = 4096;
const WORLD_H = 2304;
const TILE = 256;
const VIEW_W = 1600;
const VIEW_H = 900;
const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
const EVERYWHERE = new Float32Array([-1e9, -1e9, 1e9, 1e9]);

/**
 * @param {object} [o]
 * @param {number} [o.drops] particles of the burst, all emitted in one frame
 * @param {number} [o.perCall] particles an emit (landingDecalsScene's 8)
 * @param {number} [o.workerEvery] the particle worker ticks every this many frames (1: 60 Hz, 2: 30 Hz)
 * @param {number} [o.rendererEvery] the renderer draws every this many frames
 * @param {number} [o.rendererPhase] the frame of each `rendererEvery` it draws on (the worker's is 0)
 * @param {number} [o.maxUploads] renderer.maxDecalTileUploadsPerFrame
 * @param {number} [o.sample] one particle in this many is followed
 * @param {number} [o.frames] frames after the burst
 * @param {boolean} [o.together] they fall straight down from 20 px and land in the same frame
 * @returns {Promise<object>} what was seen
 */
export async function runStampHoldProbe(o = {}) {
  const drops = o.drops ?? 200000;
  const perCall = o.perCall ?? 8;
  const workerEvery = o.workerEvery ?? 1;
  const rendererEvery = o.rendererEvery ?? 1;
  const rendererPhase = o.rendererPhase ?? 0;
  const sample = o.sample ?? 8;
  const frames = o.frames ?? 150;
  const together = !!o.together;

  const layers = { drops: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 524288 } };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const clockData = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clockData, 0, 1)[0] = 1;
  Time.bind(clockData);
  Time._setSimNow(1000);
  globalThis.rng = seededRandom(0x667, 'stamp-hold');

  // The floor: the decal memory, its dirty flags and changed rectangles, shared by the worker and the renderer.
  const tilesX = WORLD_W / TILE;
  const tilesY = WORLD_H / TILE;
  const totalTiles = tilesX * tilesY;
  const textures = { 0: bloodTexture() };
  const m = createDecalMemory({ totalTiles, tilePixelSize: TILE, textures });
  const tilesDirty = new SharedArrayBuffer(totalTiles);
  const tilesRect = new SharedArrayBuffer(totalTiles * 4);

  const loaded = await loadWorker('particleWorker.js', 'particleWorker');
  const worker = new loaded.constructor(globalThis.self);
  await initWorker(worker, {
    config: { worldWidth: WORLD_W, worldHeight: WORLD_H, particle: { decals: true, decalsTileSize: TILE, decalsResolution: 1, decalsTilePixelSize: TILE } },
    globalEntityCount: 16,
    buffers: { decalsTilesRGBA: m.buffer, clockData },
    extra: {
      gpuParticles: GpuParticles.getSerializableData(),
      decals: {
        enabled: true, tileSize: TILE, tilePixelSize: TILE, resolution: 1, tilesX, tilesY, totalTiles, tilesRGBA: m.buffer,
        tilesDirty, tilesRect, stampRing: null, textures, memory: m.memory, memoryLayout: m.layout,
      },
    },
  });
  GpuParticles.writerSlot = 0;

  // The renderer: its decal tiles over a GL that takes the uploads and keeps nothing, and the layer's batch (WebGPU's
  // buffers, which need no context).
  const gl = {
    TEXTURE_2D_ARRAY: 1, TEXTURE_BINDING_2D_ARRAY: 2, RGBA: 3, UNSIGNED_BYTE: 4, UNPACK_ALIGNMENT: 5,
    UNPACK_FLIP_Y_WEBGL: 6, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 7,
    getParameter: () => null, bindTexture() {}, pixelStorei() {}, texSubImage3D() {},
  };
  const dirtyFlags = new Uint8Array(tilesDirty);
  const renderer = {
    decalsEnabled: true,
    decalsTileSize: TILE,
    decalsTilePixelSize: TILE,
    decalsTilesX: tilesX,
    decalsTilesY: tilesY,
    decalsTotalTiles: totalTiles,
    maxDecalTileUploadsPerFrame: o.maxUploads ?? 32,
    decalsTilesDirty: dirtyFlags,
    decalsTilesRect: new Int32Array(tilesRect),
    _decalDirtyWords: new Uint32Array(tilesDirty, 0, totalTiles >> 2),
    _decalPremultiply: await bindDecalPremultiply(m.memory, m.layout),
    _useWebGpu: false,
    pixiApp: { renderer: { uid: 0, gl, gpu: null, texture: { bind() {}, getGlSource: () => ({ texture: null }) } } },
    _decalTilesDirtyThisFrame: 0,
    _decalTilesUploadedThisFrame: 0,
  };
  const tiles = new PixiDecalTiles(renderer);
  tiles.stamped = new Uint8Array(totalTiles);
  tiles.tileSlot = new Int32Array(totalTiles).fill(-1);
  tiles.layersPerChunk = 64;
  tiles.runCap = 4;
  tiles.run = new Uint8ClampedArray(tiles.runCap * TILE * TILE * 4);
  tiles.part = new Uint8ClampedArray(TILE * TILE * 4);
  tiles._makeChunk = () => {
    tiles.chunks.push({ source: { update() {} }, used: 0 });
  };
  const shaders = {
    gpuParticle: readEngineShader('gpuParticle.wgsl'),
    gpuParticleVert: readEngineShader('gpuParticle.vert.glsl'),
    gpuParticleFrag: readEngineShader('gpuParticle.frag.glsl'),
    gpuParticleFragAdd: readEngineShader('gpuParticle.frag.glsl'),
  };
  // GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough (set after the
  // worker loaded: sceneParams reads location where a document is).
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
  const ends = new GpuParticleEnds(null, null);
  const info = GpuParticles.layerOf('drops');
  const batch = new GpuParticleLayerBatch({
    info, textures: null, shaders, atlasSource: Texture.WHITE.source, lutSource: Texture.WHITE.source,
    animStartSource: Texture.WHITE.source, blendMode: 'normal', ends,
  });
  const ring = info.rings[0];
  const draw = batch.rings[0];

  // The burst, over the view in the middle of the world (landingDecalsScene's Thrower, its numbers).
  const x0 = (WORLD_W - VIEW_W) / 2;
  const y0 = (WORLD_H - VIEW_H) / 2;
  const emitted = await quietly(() => {
    let n = 0;
    for (let k = 0; k < drops / perCall; k++) {
      n += ParticleEmitter.emit({
        layer: 'drops', count: perCall, x: x0 + rng() * VIEW_W, y: y0 + rng() * VIEW_H,
        z: together ? 20 : { min: 10, max: 30 }, angleXY: { min: 0, max: Math.PI * 2 }, speed: together ? 0 : { min: 12, max: 72 },
        vz: together ? 120 : { min: 60, max: 240 }, gravity: 936, stayOnTheFloor: true, lifespan: 10000, scale: { min: 0.5, max: 0.9 },
        tint: 0xff2020,
      });
    }
    return n;
  });

  // The particles followed, as the worker works them out: where and when each lands.
  const followed = [];
  const byPlace = new Map();
  const calls = Atomics.load(ring.header, GPU_RING.CALLS) >>> 0;
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const recBits = new Uint32Array(rec.buffer);
  const landing = new Float64Array(GPU_LANDING_FIELDS);
  let seen = 0;
  for (let call = 0; call < calls; call++) {
    const row = call & (ring.callRows - 1);
    const count = ring.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT];
    for (let index = 0; index < count; index++, seen++) {
      if (seen % sample !== 0) continue;
      gpuParticleRecords(ring, row, index, 1, rec, recBits, 0);
      gpuParticleLandings(rec, recBits, 1, landing);
      const age = landing[GPU_LANDING.AGE];
      if (age === Infinity) continue;
      const x = Math.fround(landing[GPU_LANDING.X]);
      const y = Math.fround(landing[GPU_LANDING.Y]);
      const p = {
        row, index, rec: Float32Array.from(rec), lands: ring.epoch[0] + rec[GPU_REC.BIRTH] + age,
        tile: Math.floor(x / TILE) + Math.floor(y / TILE) * tilesX, stampFrame: -1, hiddenFrame: -1, shownFrame: -1,
        landedFrame: -1, blinks: 0,
      };
      followed.push(p);
      const key = `${x},${y}`;
      if (!byPlace.has(key)) byPlace.set(key, []);
      byPlace.get(key).push(p);
    }
  }

  // Each stamp flushed into the tiles, back to its particle by where it is.
  let frame = 0;
  const flush = worker.flushDecalStamps;
  worker.flushDecalStamps = function flushWatched() {
    const b = this._decalWasm;
    for (let k = 0; k < b.count; k++) {
      const list = byPlace.get(`${b.f64[k * 9]},${b.f64[k * 9 + 1]}`);
      const p = list?.find((q) => q.stampFrame < 0);
      if (p) p.stampFrame = frame;
    }
    return flush.call(this);
  };

  const clock = new Float64Array(1);
  const out = {};
  const claimed = new Int32Array(totalTiles).fill(-1); // the last frame each tile went up
  const firstUp = new Int32Array(totalTiles).fill(-1); // the frame each went up first (drawn from the next one)
  const listedFrom = new Int32Array(ring.callRows);
  const was = new Uint8Array(totalTiles);
  let blinkFrames = 0;
  let renderFrames = 0;
  for (frame = 0; frame < frames; frame++) {
    Time._advanceSimNow(GPU_FRAME_MS);
    if (frame % workerEvery === 0) worker.update(GPU_FRAME_MS * workerEvery, workerEvery);
    if (frame % rendererEvery !== rendererPhase) continue;
    renderFrames++;
    // The renderer's frame, in pixiWorker's order: the particles' list and uniforms, then the decal tiles go up.
    Time.readSimNowInto(clock, 0);
    batch.update(clock, EVERYWHERE, tiles);
    was.set(dirtyFlags);
    tiles.update();
    for (let t = 0; t < totalTiles; t++) {
      if (was[t] === 1 && dirtyFlags[t] === 0) {
        claimed[t] = frame;
        if (firstUp[t] < 0) firstUp[t] = frame;
      }
    }
    listedFrom.fill(-1);
    const { words, count } = draw.calls;
    for (let w = 0; w < count; w++) {
      const row = words[w] >>> 12;
      if (listedFrom[row] < 0) listedFrom[row] = words[w] & 4095;
    }
    const now = clock[0] - ring.epoch[0];
    // N-667: the decals on the screen, as the shaders take them (none before it).
    const stamped = draw.uniforms.uniforms.uStamped;
    let blinked = false;
    for (const p of followed) {
      if ((p.shownFrame >= 0 && p.hiddenFrame >= 0) || clock[0] < p.lands) continue;
      if (p.landedFrame < 0) p.landedFrame = frame;
      const t = p.tile;
      if (p.shownFrame < 0 && p.stampFrame >= 0 && claimed[t] >= p.stampFrame && firstUp[t] < frame) p.shownFrame = frame;
      if (p.hiddenFrame >= 0) continue;
      const listed = listedFrom[p.row] >= 0 && p.index >= listedFrom[p.row];
      const read = stamped !== undefined && ((stamped[1] - p.row) & stamped[2]) >= stamped[3];
      const drawn = listed && evaluateGpuParticle(p.rec, 0, now, out, 1, undefined, read ? Math.fround(stamped[0]) : -Infinity).alive;
      if (drawn) continue;
      p.hiddenFrame = frame;
      if (p.shownFrame >= 0) continue;
      p.blinks++;
      blinked = true;
    }
    // Those that blink: each frame until their stain shows.
    for (const p of followed) {
      if (p.blinks === 0 || p.shownFrame >= 0 || p.hiddenFrame === frame) continue;
      p.blinks++;
      blinked = true;
    }
    if (blinked) blinkFrames++;
  }

  const blinking = followed.filter((p) => p.blinks > 0);
  const stampedLate = followed.filter((p) => p.stampFrame < 0 || p.shownFrame < 0);
  // Frames (of the main thread's, 16.67 ms) a particle was drawn after its landing, and with its stain.
  const holds = followed.filter((p) => p.hiddenFrame >= 0 && p.landedFrame >= 0).map((p) => p.hiddenFrame - p.landedFrame);
  const both = followed.filter((p) => p.hiddenFrame >= 0 && p.shownFrame >= 0).map((p) => Math.max(0, p.hiddenFrame - p.shownFrame));
  const result = {
    drops: emitted,
    followed: followed.length,
    workerHz: 60 / workerEvery,
    rendererHz: 60 / rendererEvery,
    maxUploads: renderer.maxDecalTileUploadsPerFrame,
    blinked: blinking.length,
    blinkedShare: followed.length > 0 ? blinking.length / followed.length : 0,
    blinkFramesMost: blinking.reduce((most, p) => Math.max(most, p.blinks), 0),
    blinkFramesMean: blinking.length > 0 ? blinking.reduce((sum, p) => sum + p.blinks, 0) / blinking.length : 0,
    framesWithABlink: blinkFrames,
    renderFrames,
    neverShown: stampedLate.length,
    holdFramesMean: holds.length > 0 ? holds.reduce((a, b) => a + b, 0) / holds.length : NaN,
    holdFramesMost: holds.reduce((a, b) => Math.max(a, b), 0),
    neverHidden: followed.length - holds.length,
    withStainFramesMean: both.length > 0 ? both.reduce((a, b) => a + b, 0) / both.length : NaN,
  };

  batch.destroy();
  ends.destroy();
  GpuParticles.reset();
  Layer.reset();
  Time.unbind();
  return result;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(`--${name}`);
    return at > 0 ? Number(process.argv[at + 1]) : fallback;
  };
  const result = await runStampHoldProbe({
    drops: arg('drops', 200000),
    perCall: arg('per-call', 8),
    workerEvery: arg('worker-every', 1),
    rendererEvery: arg('renderer-every', 1),
    rendererPhase: arg('renderer-phase', 0),
    maxUploads: arg('max-uploads', 32),
    sample: arg('sample', 8),
    frames: arg('frames', 150),
    together: arg('together', 0) === 1,
  });
  console.log(process.argv.includes('--json') ? JSON.stringify(result) : result);
}

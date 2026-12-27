#!/usr/bin/env node
/**
 * Kernel (E-76 W4c, E-116): the entity queue's persist path in WASM (persist_frame and persist_remember in
 * wasm/preRenderEmit.c) against the shipped PreRenderWorker._type0PersistHit,
 * _writeType0PosesOnly and _rememberType0Set, on a real worker with BunnyMark's queue: 250 000 sprites of
 * one texture, no animation, no shadow casters, no order, the collect's poses already in the queue (E-98d).
 *
 *   persist   a frame whose rows are the ones its buffer last held: the check, then the poses-only pass;
 *             the buffers alternate as pre-render's frames do (BunnyMark's every frame)
 *   remember  the rows a full emit leaves, remembered for the next check (a frame the check missed)
 *   keyed     (--variant keyed, E-557) a persist frame of a scene whose sprites go keyed (Pixi draws every frame before
 *             the next is emitted): emitSpriteQueue whole, so what it decides a frame is timed too
 *
 *   --dead 0.05 leaves that share of the sprites out of the queue: the rows' ids then come in runs (of twenty there).
 *   --animated 1 (E-727) that share of the sprites plays a clip of eight frames at 12 frames a second, each from a moment of
 *             its own: a fifth of them moves to another frame every drawn one. With --variant keyed they are animation
 *             records (src/render/animRecord.js), whose frame the GPU picks. The report's `frames`: the rows that moved to
 *             another frame of their clip in a timed frame, the rows marked for Pixi, and the share of the timed frames whose
 *             walk went over the keys.
 *   --moving 0|1|half|all or a number: how many of the animated sprites move to another frame every drawn one (evenly
 *             spread over the rows); the others' clocks run too slow to. Left out: the 12 frames a second.
 *   --records 0  the clip is one whose number an animation record has no bits for: the CPU gives every sprite's frame.
 *   --ysort 1    the rows carry a y-sort key: the persist walk's general loop, not the plain scene's.
 *
 *   js    the shipped functions, as emitSpriteQueue calls them
 *   wasm  the kernel as emitSpriteQueue calls it: the column table written (preRenderEmitClient.js), then
 *         the worker's _persistFrameWasm (the check and the poses-only pass in one walk, E-116) or its
 *         _rememberType0SetWasm
 * (W4c's sitting timed persist_check and persist_poses, two calls; E-116's the one walk, as a test module.)
 *
 * Every column is where the scene keeps it: the render-queue memory with the emit spec
 * (createRenderQueueMemory), the worker bound to it at init. The checksum covers both queue buffers'
 * rows, the animation state and the remembered rows after a fixed run of both cases.
 *
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/preRenderPersistWasmMicrobench.mjs --variants js,wasm --rounds 5
 *   node tests/bench/preRenderPersistWasmMicrobench.mjs --variant wasm [--scale 0.1] [--output path]
 */
import { Transform } from '../../src/components/transform.js';
import { Layer } from '../../src/core/layer.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { ANIM_CLIP_MAX } from '../../src/render/animRecord.js';
import { computeBufferSize, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import { computeGpuQueueBufferSize, gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { PIXI_KEYED_HEADER } from '../../src/util/wasmMemoryMap.js';
import { writeEmitColumns, writePersistColumns } from '../../src/workers/preRenderEmitClient.js';
import { isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { bindPoseColumns, coreComponentData, initWorker, loadWorker } from './workerHarness.mjs';
import { machineState, warmWasm } from './wasmKernelHelpers.mjs';
import { installEmitJs } from '../reference/preRenderEmitJs.mjs';
import { clockRate, fromHalf } from '../../src/util/animationClock.js';

/** DX-GPUANIM: the clock rate of animationSpeed 1 (60 frames a second). */
const SPEED_1_RATE = clockRate(1);

// --scale shrinks the population (a cache-resident one, a diagnostic; the verdict is at 1).
const ARGS = parseArgs();
const SCALE = Number(ARGS.scale ?? 1);
const N = Math.max(1024, Math.round(250000 * SCALE));
const MAX_ITEMS = N;
const DT = 1000 / 60;
/** The sprites' clock (sim ms) at the first frame. */
const CLOCK_START = 424242;

/** --animated's clip: its frames, and its animationSpeed (12 frames a second). */
const ANIMATED_FRAMES = 8;
const ANIMATED_SPEED = 0.2;
/** --moving's: two frames of the clip a drawn frame (one to three, as the clock's whole ms fall: never the same one again)... */
const MOVING_SPEED = 2;
/** ...and the slowest clock there is, a frame every 4.6 hours. */
const STANDING_RATE = fromHalf(1);

/**
 * BunnyMark's metadata: sheet 1's state 0 is the 'bunny' (one frame, --animated's more), then the builtin textures.
 * `records` false: the bunny is the first animation an animation record has no bits for, after enough one-frame ones.
 */
function textureMetadata(bunnyFrames, records = true) {
  const bunny = records ? 0 : ANIM_CLIP_MAX + 1;
  const animationNameToIndex = { bunny };
  const animationFrameCount = new Array(bunny).fill(1);
  animationFrameCount.push(bunnyFrames);
  for (const name of ['_lightHalo', '_whiteCircle', '_bulletTrail']) {
    animationNameToIndex[name] = animationFrameCount.length;
    animationFrameCount.push(1);
  }
  const animationFrameStart = [];
  let totalFrames = 0;
  for (const frames of animationFrameCount) {
    animationFrameStart.push(totalFrames);
    totalFrames += frames;
  }
  return {
    animationFrameStart,
    animationFrameCount,
    proxyToGlobalAnim: { 1: [bunny] }, // a state's array, as buildTextureMetadata makes it
    animationNameToIndex,
    totalFrames,
    frameWidth: new Uint16Array(totalFrames).fill(64).fill(26, bunny, bunny + bunnyFrames),
    frameHeight: new Uint16Array(totalFrames).fill(64).fill(37, bunny, bunny + bunnyFrames),
  };
}

/** --moving's number of sprites, of `animated` ones: a word or a number. */
function movingSprites(word, animated) {
  if (word === 'all') return animated;
  if (word === 'half') return animated >> 1;
  const n = Number(word);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--moving ${word}: 0, 1, half, all or a number of sprites`);
  return Math.min(n, animated);
}

export async function setupPersistKernel(opts = {}) {
  const caps = gpuQueueCaps(MAX_ITEMS, { enabled: false });
  const m = createRenderQueueMemory(MAX_ITEMS, computeBufferSize(MAX_ITEMS), computeGpuQueueBufferSize(caps), {
    entities: N,
    // DX-ONEPATH decision 2: room for the texture tables of the test's atlas (wasmMemoryMap.js emitTextureTablesLayout).
    textureBytes: 1 << 20,
    spriteBytes: SpriteRenderer.getBufferSize(N),
    casterBytes: 0,
    decorationBytes: 0,
    pixiKeyed: !!opts.keyed,
  });
  if (!m) throw new Error('the render-queue memory does not fit');
  const e = m.layout.emit;
  if (opts.ySort) Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: { ySort: true }, lighting: {} });
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  // The JS emit the kernel replaced, for the js variant (tests/reference).
  installEmitJs(worker);
  await initWorker(worker, {
    config: {
      worldWidth: 1920,
      worldHeight: 1080,
      canvasWidth: 1920,
      canvasHeight: 1080,
      preRender: { interpolation: false, skipCull: true },
      renderer: { ySort: false },
      debug: { collectDetailedStats: false },
    },
    globalEntityCount: N,
    buffers: {
      componentData: { ...coreComponentData(N), SpriteRenderer: m.buffer },
      componentDataByte: { SpriteRenderer: e.spriteRendererByte },
    },
    extra: {
      textureMetadata: textureMetadata(opts.animated ? ANIMATED_FRAMES : 1, opts.records !== false),
      renderQueueMemory: m.memory,
      renderQueueLayout: m.layout,
      renderQueue: {
        maxItems: MAX_ITEMS,
        sync: new SharedArrayBuffer(12),
        dataA: m.buffer,
        dataAByte: m.layout.queueAByte,
        dataB: m.buffer,
        dataBByte: m.layout.queueBByte,
        cameraA: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        entityTextureData: m.buffer,
        entityTextureByte: e.lastTextureByte,
      },
    },
  });
  bindPoseColumns(N);
  const b = worker._emitWasm;
  if (!b || !b.texturesReady) throw new Error('the worker did not bind the emit kernel');
  if (SpriteRenderer.scaleX.buffer !== m.buffer) throw new Error('SpriteRenderer is not in the memory');
  if (worker._persistType[0].buffer !== m.buffer) throw new Error('the persist rows are not in the memory');
  if (worker._queueHasOrder() !== !!opts.ySort) throw new Error('the rows carry a sort key, or none, against --ysort');

  // BunnyMark's bunnies (Bunny.onSpawned): the one texture, a random tint, centred, unrotated.
  const rng = mulberry32(opts.seed ?? 0xb0b);
  const sr = SpriteRenderer;
  for (let i = 0; i < N; i++) {
    Transform.x[i] = 8 + rng() * 1904;
    Transform.y[i] = 8 + rng() * 1064;
    sr.active[i] = 1;
    sr.renderVisible[i] = 1;
    sr.scaleX[i] = 1;
    sr.scaleY[i] = 1;
    sr.alpha[i] = 1;
    sr.tint[i] = (rng() * 0xffffff) | 0;
    sr.anchorX[i] = 0.5;
    sr.anchorY[i] = 0.5;
    sr.inheritTransformRotation[i] = 1;
    sr.spriteRotC[i] = 1;
    sr.spriteRotS[i] = 0;
    sr.spritesheetId[i] = 1;
    sr.animationState[i] = 0;
    sr.isAnimated[i] = 0;
    sr.animationSpeed[i] = 1;
    sr.animationRate[i] = SPEED_1_RATE;
    sr.loop[i] = 1;
  }
  // Their own random numbers: the rest of the scene is the one without them.
  const clips = mulberry32(0xc11b);
  const animated = [];
  for (let i = 0; opts.animated && i < N; i++) {
    if (clips() >= opts.animated) continue;
    sr.isAnimated[i] = 1;
    sr.animationSpeed[i] = ANIMATED_SPEED;
    sr.animationRate[i] = clockRate(ANIMATED_SPEED);
    sr.animationStart[i] = CLOCK_START - Math.floor(clips() * 4000);
    animated.push(i);
  }
  if (opts.moving !== undefined) {
    for (const i of animated) sr.animationRate[i] = STANDING_RATE;
    const moving = movingSprites(opts.moving, animated.length);
    for (let k = 0; k < moving; k++) {
      const i = animated[Math.floor(((k + 0.5) * animated.length) / moving)];
      sr.animationSpeed[i] = MOVING_SPEED;
      sr.animationRate[i] = clockRate(MOVING_SPEED);
    }
  }

  // The collector after the sprite collect (skipCull: every bunny, in index order), poses in each buffer.
  const cType = worker._renderableType;
  const cIndex = worker._renderableIndex;
  const cY = worker._renderableY;
  const alive = mulberry32(0xdead);
  let count = 0;
  for (let i = 0; i < N; i++) {
    if (opts.dead && alive() < opts.dead) continue;
    cType[count] = 0;
    cIndex[count] = i;
    cY[count] = Transform.y[i];
    count++;
  }
  for (const q of worker.renderQueueBuffers) {
    for (let k = 0; k < count; k++) {
      q.x[k] = Transform.x[cIndex[k]];
      q.y[k] = Transform.y[cIndex[k]];
      q.rotC[k] = 1;
      q.rotS[k] = 0;
    }
  }

  let frame = 0;
  /** Pre-render's next frame: the other queue buffer, its emit source as buildRenderQueue fills it. */
  const nextFrame = () => {
    // DX-GPUANIM: each frame 1/60 s later on the sprites' clock.
    worker._clockNow = (CLOCK_START + Math.floor(frame * DT)) & 0x3fffffff;
    const buf = frame++ & 1;
    worker._queueBuf = buf;
    worker._setWriteBuffer(buf);
    const hasOrder = worker._queueHasOrder();
    worker._fillEmitSource(count, MAX_ITEMS, cY, cType, cIndex, worker.renderQueueX, worker.renderQueueY,
      worker.renderQueueRotC, worker.renderQueueRotS, worker.renderQueueZ, true, hasOrder, hasOrder && worker._entityYSort());
    return buf;
  };

  const persistJs = (rows = count) => {
    const buf = nextFrame();
    if (!worker._type0PersistHit(buf, rows, cType, cIndex)) throw new Error('the persist check missed');
    return worker._writeType0PosesOnly(rows, cType, cIndex, cY, worker.renderQueueX, worker.renderQueueY,
      worker.renderQueueRotC, worker.renderQueueRotS, worker.renderQueueZ, DT);
  };
  const rememberJs = (rows = count) => {
    const buf = nextFrame();
    worker._rememberType0Set(buf, rows, cType, cIndex);
    return worker._persistCount[buf];
  };

  /** The column table for this frame's buffer, as the wiring writes it. */
  const table = (buf) => {
    if (!writeEmitColumns(b, worker, SpriteRenderer, ShadowCaster, worker._emitSource)
      || !writePersistColumns(b, worker, SpriteRenderer, buf)) {
      throw new Error('a column is not in the memory');
    }
  };
  const persistWasm = (rows = count) => {
    const buf = nextFrame();
    table(buf);
    const others = worker._persistFrameWasm(buf, rows, MAX_ITEMS, DT);
    if (others < 0) throw new Error('the persist check missed');
    return others;
  };
  const rememberWasm = (rows = count) => {
    const buf = nextFrame();
    table(buf);
    const taken = b.persistTakeDirty(b.tableByte, rows, MAX_ITEMS) !== 0;
    worker._rememberType0SetWasm(buf, rows, MAX_ITEMS, taken);
    return worker._persistCount[buf];
  };

  /** A keyed scene's frame: emitSpriteQueue, Pixi having drawn the frame before (its header's DRAWN). */
  let hits = 0;
  let movedRows = 0;
  let keyFrames = 0;
  let markedRows = 0;
  const frameHit = b.persistFrame;
  b.persistFrame = (...args) => {
    const others = frameHit(...args);
    if (others >= 0) {
      hits++;
      movedRows += b.results[1];
      keyFrames += b.results[3];
      markedRows += b.results[4];
    }
    return others;
  };
  const emitKeyed = (rows = count) => {
    nextFrame();
    const source = worker._emitSource;
    source.count = rows;
    Atomics.store(worker._keyedHeader, PIXI_KEYED_HEADER.DRAWN, worker.renderQueueFrame >>> 0);
    const written = worker.emitSpriteQueue(DT, source);
    worker.renderQueueFrame++;
    return written;
  };

  const queueBytes = computeBufferSize(MAX_ITEMS);
  const hashed = [
    new Uint8Array(m.buffer, m.layout.queueAByte, queueBytes),
    new Uint8Array(m.buffer, m.layout.queueBByte, queueBytes),
    ...[worker.entityFrameIndex, worker.entityLastTextureId, sr.boundsHalfW, sr.boundsHalfH,
      sr.renderDirty, ...worker._persistType, ...worker._persistEntity, ...worker._persistFrame, ...worker._persistAnim]
      .map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)),
  ];
  const hashState = (h) => {
    for (const bytes of hashed) h = hashBytes(h, bytes);
    return h;
  };
  /** The persist hits so far, the rows that moved to another frame of their clip and those marked in them, and the hits that
      went over the keys. */
  const counts = () => ({ hits, movedRows, markedRows, keyFrames });
  return { worker, count, persistJs, rememberJs, persistWasm, rememberWasm, emitKeyed, counts, hashState, kernel: b };
}

function hashBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619) >>> 0;
  return h;
}

async function main() {
  const args = parseArgs();
  const variant = String(args.variant || 'js');
  if (!['js', 'wasm', 'keyed'].includes(variant)) throw new Error(`unknown variant ${variant}`);
  const moving = args.moving === undefined ? undefined : String(args.moving);
  const k = await setupPersistKernel({
    seed: Number(args.seed ?? 0xb0b), keyed: variant === 'keyed', dead: Number(args.dead ?? 0), animated: Number(args.animated ?? 0),
    moving, records: Number(args.records ?? 1) !== 0, ySort: Number(args.ysort ?? 0) !== 0,
  });
  if (variant === 'keyed') return mainKeyed(args, k);
  const persist = variant === 'wasm' ? k.persistWasm : k.persistJs;
  const remember = variant === 'wasm' ? k.rememberWasm : k.rememberJs;

  // Both buffers remembered (the two frames a scene's first emit misses), then six persist frames.
  let checksum = 2166136261;
  for (let f = 0; f < 2; f++) checksum = Math.imul(checksum ^ remember(), 16777619) >>> 0;
  for (let f = 0; f < 6; f++) checksum = Math.imul(checksum ^ persist(), 16777619) >>> 0;
  checksum = k.hashState(checksum);

  // Normal compiles, not OSR: short calls over the first 64 rows. A 64-row remember leaves 64 as the
  // buffers' count, so both are remembered at full size again before the timed calls.
  let tier = null;
  if (variant === 'wasm') {
    for (let f = 0; f < 2; f++) remember(64);
    tier = await warmWasm(k.kernel.persistFrame, () => persist(64));
    await warmWasm(k.kernel.persistRemember, () => remember(64));
  } else {
    for (let f = 0; f < 2; f++) remember(64);
    warmNormalCompile(() => persist(64));
    warmNormalCompile(() => remember(64));
  }
  for (let f = 0; f < 2; f++) remember();
  const cases = {
    persist: timeIt(`preRender persist ${variant} (${k.count} sprites)`, () => persist(), { iterations: 40, warmup: 10 }),
    remember: timeIt(`preRender remember ${variant} (${k.count} rows)`, () => remember(), { iterations: 40, warmup: 10 }),
  };
  const report = {
    feature: 'preRender-persist-wasm',
    variant,
    functions: ['PreRenderWorker._type0PersistHit', 'PreRenderWorker._writeType0PosesOnly', 'PreRenderWorker._rememberType0Set',
      'preRenderEmit.persist_frame', 'preRenderEmit.persist_remember'],
    rows: k.count,
    checksum,
    wasmTier: tier,
    machine: machineState(),
    cases,
  };
  if (args.output) writeReport(String(args.output), report);
  else console.log(`checksum ${checksum} rows ${k.count}${tier ? ` tier ${tier}` : ''} persist ${cases.persist.opsPerSec.toFixed(1)} ops/s remember ${cases.remember.opsPerSec.toFixed(1)} ops/s`);
}

async function mainKeyed(args, k) {
  let checksum = 2166136261;
  for (let f = 0; f < 10; f++) checksum = Math.imul(checksum ^ k.emitKeyed(), 16777619) >>> 0;
  checksum = k.hashState(checksum);
  // Short frames (64 rows, with their own misses) until the kernel is optimized, then the whole queue's again.
  const tier = await warmWasm(k.kernel.emitRows, () => k.emitKeyed(64));
  for (let f = 0; f < 400; f++) k.emitKeyed(64);
  for (let f = 0; f < 10; f++) k.emitKeyed();
  const before = k.counts();
  const cases = {
    keyed: timeIt(`preRender keyed persist frame (${k.count} sprites)`, () => k.emitKeyed(), { iterations: 60, warmup: 20 }),
  };
  const after = k.counts();
  const hits = after.hits - before.hits;
  if (hits < 80) throw new Error('a timed frame was no persist hit');
  const frames = {
    movedRows: Math.round((after.movedRows - before.movedRows) / hits),
    markedRows: Math.round((after.markedRows - before.markedRows) / hits),
    withKeys: Number(((after.keyFrames - before.keyFrames) / hits).toFixed(3)),
  };
  const report = { feature: 'preRender-persist-keyed', variant: 'keyed', functions: ['PreRenderWorker.emitSpriteQueue', 'preRenderEmit.persist_frame'],
    rows: k.count, animated: Number(args.animated ?? 0), moving: args.moving ?? null, records: Number(args.records ?? 1), ysort: Number(args.ysort ?? 0),
    frames, checksum, wasmTier: tier, machine: machineState(), cases };
  if (args.output) writeReport(String(args.output), report);
  else {
    console.log(`checksum ${checksum} rows ${k.count}${tier ? ` tier ${tier}` : ''} keyed ${cases.keyed.opsPerSec.toFixed(1)} ops/s `
      + `(${(1e3 / cases.keyed.opsPerSec).toFixed(3)} ms); ${frames.movedRows} rows moved and ${frames.markedRows} marked a frame, the keys walked in ${(frames.withKeys * 100).toFixed(0)} % of the frames`);
  }
}

if (isCli(import.meta.url)) await main();

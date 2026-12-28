// E-76 W10, wired: the painter sort through the workers' real paths (painterRadix.wasm on the worker's painter state
// in the render-queue memory, the slot lists there too), against the JS painter it replaced
// (tests/reference/painterJs.mjs) run on the same frames: one state across them, as the worker's.
// - Pre-render (sortSprites 'preRender', the painter stress scenes): packSpriteAndShadowQueues on queues it
//   writes in the memory, A and B in turn, with the pack kernel (gpuPack.wasm) on both runs.
// - Pixi (sortSprites 'pixi', Predator): updateSpritesFromRenderQueue on the same queues, with its own sprite
//   rows in the memory (W9d) and the glow rows split into their batch.
// The frames walk every way the order is made: the first sort, keys that move (a few slots to most), ties, keys above
// the world origin, runs of one key (an Adobe character's pieces), a count change and a type change at the same count,
// a frame with every key the same, one with two rows, and frames that repeat the one before, whose order stands. Every
// frame the sprite order and the glow order must be the JS painter's, and each packed row the queue row at its slot.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { computeBufferSize, createViews, RENDER_QUEUE_CAMERA_BYTES } from '../../src/render/renderQueueLayout.js';
import {
  computeGpuQueueBufferSize, GPU_FLAG_SORTED, GPU_HDR_FLAGS, GPU_HDR_GLOW, GPU_HDR_SPRITE,
  gpuQueueCaps, makePackContext,
} from '../../src/render/gpuQueueLayout.js';
import { spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createRenderQueueMemory } from '../../src/util/renderQueueMemory.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { coreComponentData, emitSpec, emitSpriteBuffers, initWorker, loadWorker, quietly } from '../bench/workerHarness.mjs';
import { createPainterState, orderPainterSlots, radixSortIndicesBySortKey } from '../reference/painterJs.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const MAX = 6000;
const FRAMES = 36;
/** The frames that are the one before again. */
const STILL = [4, 22, 23];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The frames both runs draw: each a queue of `n` rows (pose, type, sort key). */
function makeFrames(seed) {
  const r = rng(seed);
  const baseY = new Float64Array(MAX);
  for (let i = 0; i < MAX; i++) baseY[i] = r() * 4000 - 600;
  const y = Float64Array.from(baseY);
  const frames = [];
  for (let f = 0; f < FRAMES; f++) {
    if (STILL.includes(f)) {
      frames.push(frames[f - 1]);
      continue;
    }
    // The row count changes now and then, and once to two rows; the type mix shifts at frame 20.
    const n = f === 30 ? 2 : f < 8 ? 5200 : f < 16 ? MAX : 5900;
    const glowEvery = f < 20 ? 11 : 13;
    // Who moves: none (frame 1), a few, most; frame 24 sends every key to one value, frame 25 back.
    const share = f === 1 ? 0 : f % 5 === 0 ? 0.6 : f % 3 === 0 ? 0.002 : 0.08;
    for (let i = 0; i < MAX; i++) if (r() < share) y[i] = baseY[i] + (r() * 2 - 1) * 40;
    const x = new Float32Array(n);
    const yy = new Float32Array(n);
    const type = new Uint8Array(n);
    const key = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = (i % 97) * 30 + r() * 4;
      yy[i] = y[i];
      type[i] = i % glowEvery === 0 ? 3 : i % 7 === 0 ? 1 : 0;
      key[i] = spriteYSortKey(y[i], 128);
    }
    // Runs: from frame 10, slots 3000-3999 come in runs of 8 under one key (Adobe pieces).
    if (f >= 10 && n > 4000) for (let i = 3000; i < 4000; i++) key[i] = key[i & ~7];
    // Ties onto other rows' keys.
    for (let k = 0; k < 40; k++) key[(r() * n) | 0] = key[(r() * n) | 0];
    if (f === 24) key.fill(256 * 128);
    frames.push({ n, x, y: yy, type, key });
  }
  return frames;
}

/** The frame's rows into queue `q`. */
function writeQueue(q, fr) {
  const n = fr.n;
  q.count[0] = n;
  for (let k = 0; k < n; k++) {
    const i = k;
    q.x[k] = fr.x[i];
    q.y[k] = fr.y[i];
    q.scaleX[k] = 1 + (i % 3) * 0.25;
    q.scaleY[k] = 1;
    q.rotC[k] = 1;
    q.rotS[k] = 0;
    q.alpha[k] = 1;
    q.tint[k] = 0xffffff;
    q.textureId[k] = i % 5;
    q.anchorX[k] = 0.5;
    q.anchorY[k] = 0.5;
    q.type[k] = fr.type[i];
    q.sortKey[k] = fr.key[i];
  }
}

const copyU32 = (view, words) => (view ? Uint32Array.from(new Uint32Array(view.buffer, view.byteOffset, words)) : new Uint32Array(0));

function firstDiff(a, b) {
  if (a.length !== b.length) return Math.min(a.length, b.length);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return -1;
}

/**
 * The orders packSpriteLayer's glow split gives each frame with the JS painter: the rows that are not glows (type 3)
 * through orderPainterSlots on one state across the frames, the glow rows by the stable radix.
 */
function jsOrders(frames) {
  const state = createPainterState(MAX);
  return frames.map((fr) => {
    const keys = new Uint32Array(fr.key.buffer);
    const idxE = [];
    const idxG = [];
    for (let i = 0; i < fr.n; i++) (fr.type[i] === 3 ? idxG : idxE).push(i);
    const e = Uint32Array.from(idxE);
    const spriteOrder = e.length < 2 ? e : Uint32Array.from(orderPainterSlots(state, e, e.length, keys).subarray(0, e.length));
    const glowOrder = Uint32Array.from(idxG);
    if (glowOrder.length > 1) radixSortIndicesBySortKey(glowOrder, glowOrder.length, keys, new Uint32Array(glowOrder.length), new Uint32Array(256));
    return { spriteOrder, glowOrder };
  });
}

/** Every frame's orders are the JS painter's, and each packed row's x and y the frame's row at its slot. */
function sameFrames(want, got, frames, label) {
  assert.equal(got.length, want.length);
  let sorted = 0;
  for (let f = 0; f < want.length; f++) {
    for (const part of ['spriteOrder', 'glowOrder']) {
      const at = firstDiff(got[f][part], want[f][part]);
      assert.equal(at, -1, `${label} frame ${f}: ${part} differs at ${at} (${got[f][part].length} vs ${want[f][part].length} slots)`);
    }
    const fr = frames[f];
    for (const [rows, order, stride] of [[got[f].spriteXY, got[f].spriteOrder, got[f].spriteStride], [got[f].glowXY, got[f].glowOrder, got[f].glowStride]]) {
      for (let k = 0; k < order.length; k++) {
        const slot = order[k];
        // Stride 0: a keyed batch's instances, each its queue row (DX-GPUANIM phase 6: row | layer << 24, no layer here).
        if (stride === 0 ? rows[k] !== slot : rows[k * stride] !== fr.x[slot] || rows[k * stride + 1] !== fr.y[slot]) {
          assert.fail(`${label} frame ${f}: row ${k} is not slot ${slot}'s`);
        }
      }
    }
    if (want[f].spriteOrder.length > 1) sorted++;
  }
  assert.ok(sorted >= FRAMES - 2, `${label}: ${sorted} frames sorted`);
}

/**
 * DX-ONEPATH step 3: pre-render packs its sprites as keyed frames (queue rows, in draw order). These tests look at
 * the painter's order and the pack spec's glow split, so the sprites go through a writer of the keyed frame's row words
 * alone (each instance's queue row at spriteRows, in the order the pack is given) instead of the keyed kernel; the glows
 * through pre-render's own writer, their queue rows in the glow region (a word each).
 */
function rowsWriter(pre) {
  return (opts) => {
    const q = pre._spritePack._packQ;
    const dst = pre._spritePack._packDst;
    const cap = pre.gpuQueueCaps.maxSprites;
    const ctx = makePackContext(q, opts, cap, pre._spritePack._gpuPackCtx);
    if (!ctx) return 0;
    const n = ctx.scanCount < cap ? ctx.scanCount : cap;
    const rows = new Uint32Array(dst.spriteRows.buffer, dst.spriteRows.byteOffset, n);
    for (let k = 0; k < n; k++) rows[k] = ctx.useIndices ? ctx.indices[k] : k;
    return n;
  };
}

/** Count the kernel's sorts on a painter state (the sprites', the glow rows'). */
function countKernel(state) {
  const k = state.kernel;
  const calls = { order: 0, radix: 0 };
  state.kernel = {
    ...k,
    order: (...a) => (calls.order++, k.order(...a)),
    radix: (...a) => (calls.radix++, k.radix(...a)),
  };
  return calls;
}

/** Every frame's sprites sorted, but the still frames' and the one with a single sprite (two rows, one a glow). */
const SORTED_FRAMES = FRAMES - STILL.length - 1;

// ---- pre-render ----

/** Pre-render sorting (sortSprites 'preRender', Y-sort) on a render-queue memory, with or without its painter state. */
async function initPreRender(pre, withPainter) {
  // The caps the scene makes for this config: the halos added (lightGlow 'add') with lighting off, a glow region of the
  // queue's rows, a word each (pre-render lists the halos there and Pixi's glow batch draws them, as Pixi's own pack does
  // with its painter).
  const lighting = { enabled: false, lightGlow: 'add' };
  const caps = gpuQueueCaps(MAX, lighting, true, true, false, MAX, true);
  const m = createRenderQueueMemory(MAX, computeBufferSize(MAX), computeGpuQueueBufferSize(caps), emitSpec(64, { pixiKeyed: true }), null, false, null,
    withPainter ? { preRender: true, pixi: false } : null);
  await initWorker(pre, {
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      renderer: { ySort: true },
      preRender: { packGpuSprites: 'preRender', sortSprites: 'preRender' },
      // The halos on the lightGlows layer, as Pixi's half below has them (_lightGlowAdd).
      lighting,
      wasm: { ...WASM_DEFAULTS },
    },
    globalEntityCount: 64,
    buffers: { componentData: { ...coreComponentData(64), ...emitSpriteBuffers(m).componentData }, componentDataByte: emitSpriteBuffers(m).componentDataByte },
    extra: {
      renderQueueMemory: m.memory,
      renderQueueLayout: m.layout,
      renderQueue: {
        maxItems: MAX,
        sync: new SharedArrayBuffer(12),
        dataA: m.buffer,
        dataAByte: m.layout.queueAByte,
        dataB: m.buffer,
        dataBByte: m.layout.queueBByte,
        cameraA: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
        cameraB: new SharedArrayBuffer(RENDER_QUEUE_CAMERA_BYTES),
      },
      gpuQueue: { dataA: m.buffer, dataB: m.buffer, dataAByte: m.layout.gpuAByte, dataBByte: m.layout.gpuBByte, caps },
    },
  });
  return m;
}

async function preRenderRun(pre, frames) {
  const m = await initPreRender(pre, true);
  const painter = pre._spritePack._gpuPainter;
  assert.ok(painter, 'pre-render has its painter');
  assert.ok(pre._spritePack._gpuPackWasm, 'pre-render packs through gpuPack.wasm');
  assert.ok(painter.kernel, 'the kernel sorts');
  assert.equal(painter.order.buffer, m.buffer, 'the state is in the memory');
  assert.equal(painter.order.byteOffset, m.layout.preRenderPainter.orderByte);
  assert.equal(pre._spritePack._gpuIdxEntity.buffer, m.buffer, 'the slot lists too');
  assert.equal(pre._spritePack._gpuIdxEntity.byteOffset, m.layout.preRenderPainter.idxEntityByte);
  assert.equal(pre._spritePack._gpuIdxGlow.byteOffset, m.layout.preRenderPainter.idxGlowByte);
  const calls = countKernel(painter);
  pre._spritePack._bindGpuPackWriters();
  pre._spritePack._gpuPackSpec.writeSprites = rowsWriter(pre);
  let spriteOrder = null;
  let glowOrder = null;
  pre._spritePack._gpuPackSpec.afterSprites = (n, idx) => {
    spriteOrder = idx ? Uint32Array.from(idx.subarray(0, n)) : new Uint32Array(0);
  };
  pre._spritePack._gpuPackSpec.afterGlow = (n, idx) => {
    glowOrder = idx ? Uint32Array.from(idx.subarray(0, n)) : new Uint32Array(0);
  };
  const out = [];
  for (const fr of frames) {
    pre.selectWriteBuffers();
    writeQueue(pre.renderQueueBuffers[pre._queueBuf], fr);
    // The glow rows the collect counts as it makes them (E-216).
    pre._frameGlowRows = fr.type.reduce((n, t) => n + (t === 3 ? 1 : 0), 0);
    pre._emitWriteCount = 0;
    spriteOrder = new Uint32Array(0);
    glowOrder = new Uint32Array(0);
    pre.packSpriteAndShadowQueues();
    const dst = pre.gpuQueueBuffers[pre._queueBuf];
    const nS = dst.header[GPU_HDR_SPRITE] | 0;
    const nG = dst.header[GPU_HDR_GLOW] | 0;
    // The sprites and the glows as their queue rows.
    out.push({
      spriteXY: copyU32(dst.spriteRows, nS),
      spriteStride: 0,
      glowXY: Uint32Array.from(dst.glowU32.subarray(0, nG)),
      glowStride: 0,
      spriteOrder,
      glowOrder,
    });
    pre.publishFrame();
  }
  return { out, calls };
}

// E-216: a frame whose collect made no glow rows (type 3) has nothing to split out. It packs without
// the entity list the split built and copied into the pack's memory, to the same rows as the split packs: sorted by
// the painter over every row, and unsorted (no painter) in queue order with no list at all.
test('E-216: a frame without glow rows packs the same rows without the glow split', async () => {
  const frames = makeFrames(0xe216).map((fr) => ({ ...fr, type: fr.type.map((t) => (t === 3 ? 0 : t)) }));
  for (const withPainter of [true, false]) {
    const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
    await initPreRender(pre, withPainter);
    pre._spritePack._bindGpuPackWriters();
    pre._spritePack._gpuPackSpec.writeSprites = rowsWriter(pre);
    let listed = null;
    pre._spritePack._gpuPackSpec.afterSprites = (n, idx) => {
      listed = idx !== null && idx !== undefined;
    };
    const pack = (fr, glowRows) => {
      writeQueue(pre.renderQueueBuffers[pre._queueBuf], fr);
      pre._emitWriteCount = 0;
      // The old split, forced by a glow count the collect would not give, against the count it gives.
      pre._frameGlowRows = glowRows;
      pre.packSpriteAndShadowQueues();
      const dst = pre.gpuQueueBuffers[pre._queueBuf];
      const nS = dst.header[GPU_HDR_SPRITE] | 0;
      const nG = dst.header[GPU_HDR_GLOW] | 0;
      return {
        sprites: copyU32(dst.spriteRows, nS),
        counts: [nS, nG],
        sorted: (dst.header[GPU_HDR_FLAGS] & GPU_FLAG_SORTED) !== 0,
        listed,
      };
    };
    const label = withPainter ? 'sorted' : 'unsorted';
    frames.forEach((fr, f) => {
      pre.selectWriteBuffers();
      const want = pack(fr, 1);
      const got = pack(fr, 0);
      assert.deepEqual(got.counts, want.counts, `${label} frame ${f}: rows`);
      for (const part of ['sprites']) {
        const at = firstDiff(got[part], want[part]);
        assert.equal(at, -1, `${label} frame ${f}: ${part} differ at word ${at}`);
      }
      assert.equal(got.sorted, want.sorted, `${label} frame ${f}: the sorted flag`);
      if (!withPainter) assert.equal(got.listed, false, `${label} frame ${f}: no slot list`);
      pre.publishFrame();
    });
  }
});

test('pre-render\'s painter kernel orders the rows as the JS painter does, frame after frame, and the pack takes that order', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const frames = makeFrames(0x9a17);
  const on = await preRenderRun(pre, frames);
  const want = jsOrders(frames);
  sameFrames(want, on.out, frames, 'pre-render');
  assert.equal(on.calls.order, SORTED_FRAMES, 'the kernel sorted the frames that changed, and only them');
  assert.ok(on.calls.radix >= FRAMES - 2, `and sorted the glow rows ${on.calls.radix} times`);
  assert.ok(want[5].glowOrder.length > 300, 'the glow rows are split and sorted');
});

// The scene lays a painter state out whenever pre-render sorts; a memory without one (made by hand) leaves pre-render
// without a painter, and it says so at init instead of drawing unsorted in silence.
test('pre-render told to sort on a memory without its painter state has no painter, and says so', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const errors = [];
  const error = console.error;
  console.error = (msg) => errors.push(String(msg));
  try {
    await initPreRender(pre, false);
  } finally {
    console.error = error;
  }
  assert.ok(pre._spritePack._gpuPainter === null, 'no painter');
  assert.ok(pre._spritePack._gpuPainterWasm === null, 'no painter kernel');
  assert.equal(errors.filter((e) => e.includes('no painter state')).length, 1, 'said once');
});

// ---- Pixi ----

// Pixi runs on the WebGPU program path, which builds in Node (the GL one probes a canvas); with no renderer,
// its uploads stop before the GPU.
const readShader = readEngineShader;
const GPU_SHADERS = {
  sprite: readShader('instancedSprite.wgsl'),
};

class Thing extends GameObject {}
Thing.components = [RigidBody, Collider, SpriteRenderer];

/** The main thread's buffers for a Predator-shaped pipeline: Pixi packs and sorts (W9d, W10). */
function pixiScene() {
  Query.reset();
  const scene = {
    totalEntityCount: 64,
    nextComponentId: 4,
    registeredClasses: [{ class: Thing, count: 64, startIndex: 0, entityType: 0, components: Thing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, lightGlow: 'add', maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: true },
      preRender: { packGpuSprites: 'pixi', sortSprites: 'pixi' },
      layers: {},
      wasm: { ...WASM_DEFAULTS },
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
    preInitializeEntityTypeArrays() {},
    constructor: { queries: [] },
  };
  createSceneSharedBuffers(scene);
  return scene;
}

/** Pixi bound to the scene's render queues as its init binds them, its ENTITIES batches made by its own code. */
async function bindPixi(px, scene) {
  const m = scene.renderQueueMemory;
  const data = { renderQueueMemory: m.memory, renderQueueLayout: m.layout };
  px.config = scene.config;
  px._ySort = true;
  px._packGpuSpritesOn = 'pixi';
  px._queueInterp = false;
  px._lightGlowAdd = true;
  px._useWebGpu = true;
  px._engineShaders = GPU_SHADERS;
  px.renderQueueEnabled = true;
  px.renderQueueMaxItems = MAX;
  px.gpuQueueBuffers = null;
  for (const b of [0, 1]) {
    const views = createViews(m.buffer, MAX, b ? m.layout.queueBByte : m.layout.queueAByte);
    px.renderQueueBuffers[b] = views;
    px._sortKeyU32ByBuf[b] = views.sortKeyU32;
    px.renderQueueCameraBuffers[b] = null;
    px.renderQueuePoseReadyBuffers[b] = null;
  }
  await px._bindPixiGpuPack(data);
  await px._bindPainterRadix(data);
  px.layerBatches.createEntities(MAX);
  for (const batch of [px.entitiesBatch, px.entitiesGlowBatch]) for (const buf of batch.ring.rows) buf.update = () => {};
}

async function pixiRun(px, frames) {
  const scene = await quietly(() => pixiScene());
  const layout = scene.renderQueueMemory.layout;
  await quietly(() => bindPixi(px, scene));
  assert.ok(px._pixiGpuPack, 'Pixi packs the sprite rows through gpuPack.wasm (W9d)');
  const painter = px._painter;
  assert.ok(px.layerBatches.idxEntity instanceof Uint32Array && px.layerBatches.idxGlow instanceof Uint32Array, 'u32 slot lists');
  assert.ok(px._painterWasm && painter.kernel, 'the kernel sorts');
  assert.equal(painter.order.buffer, scene.renderQueueMemory.buffer, 'the state is in the memory');
  assert.equal(painter.order.byteOffset, layout.pixiPainter.orderByte);
  assert.equal(px.layerBatches.idxEntity.byteOffset, layout.pixiPainter.idxEntityByte, 'the slot lists too');
  assert.equal(px.layerBatches.idxGlow.byteOffset, layout.pixiPainter.idxGlowByte);
  const calls = countKernel(painter);
  // E-123: what the batches upload are arrays of their own.
  assert.ok(!(px.entitiesBatch.data.buffer instanceof SharedArrayBuffer));
  px.layerBatches.bindPackWriters();
  let spriteOrder = null;
  let glowOrder = null;
  px.layerBatches.entityPack.afterSprites = (n, idx) => {
    spriteOrder = idx ? Uint32Array.from(idx.subarray(0, n)) : new Uint32Array(0);
  };
  px.layerBatches.entityPack.afterGlow = (n, idx) => {
    glowOrder = idx ? Uint32Array.from(idx.subarray(0, n)) : new Uint32Array(0);
  };
  const out = [];
  frames.forEach((fr, f) => {
    const b = f & 1;
    writeQueue(px.renderQueueBuffers[b], fr);
    px._setReadBuffer(b);
    spriteOrder = new Uint32Array(0);
    glowOrder = new Uint32Array(0);
    px.keyedFrames.updateSpritesFromRenderQueue();
    const nS = px.visibleEntityCount | 0;
    const nG = glowOrder.length;
    // The keyed batches (the entities', and the glows' against the entities' statics, DX-ONEPATH step 2) draw by queue
    // row: each instance its row, in draw order.
    const batch = px.entitiesBatch;
    const glow = px.entitiesGlowBatch;
    assert.ok(batch.keyed && glow.keyed, 'keyed, by queue row');
    out.push({
      spriteXY: Uint32Array.from(batch.dataU32.subarray(0, nS)),
      spriteStride: 0,
      glowXY: Uint32Array.from(glow.dataU32.subarray(0, nG)),
      glowStride: 0,
      spriteOrder,
      glowOrder,
    });
  });
  return { out, calls };
}

test('Pixi\'s painter kernel orders the rows as the JS painter does, frame after frame, and its batches upload that order', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const frames = makeFrames(0x51c0);
  const on = await pixiRun(px, frames);
  const want = jsOrders(frames);
  sameFrames(want, on.out, frames, 'Pixi');
  assert.equal(on.calls.order, SORTED_FRAMES, 'the kernel sorted the frames that changed, and only them');
  assert.ok(on.calls.radix >= FRAMES - 2, `and sorted the glow rows ${on.calls.radix} times`);
  assert.ok(want[5].glowOrder.length > 300, 'the glow rows are split and sorted');
});

// DX-DUALPATH: sortSprites 'preRender' and 'pixi' are one job a game moves between workers (a Pixi worker loaded by its
// shaders hands the painter to pre-render). On the same frames both workers draw the sprites and the glows in the same
// order, frame after frame, each through its own painter state: compared with each other, not only each with the JS painter.
test('DX-DUALPATH: pre-render\'s painter and Pixi\'s order the same frames the same way', async () => {
  const frames = makeFrames(0xd0a1);
  const pre = await preRenderRun(await loadWorker('preRenderWorker.js', 'preRenderWorker'), frames);
  const px = await pixiRun(await loadWorker('pixiWorker.js', 'pixiRenderer'), frames);
  assert.equal(pre.out.length, FRAMES);
  assert.equal(px.out.length, FRAMES);
  let sorted = 0;
  for (let f = 0; f < FRAMES; f++) {
    for (const part of ['spriteOrder', 'glowOrder']) {
      const at = firstDiff(px.out[f][part], pre.out[f][part]);
      assert.equal(at, -1, `frame ${f}: ${part} differs at ${at} (Pixi ${px.out[f][part].length}, pre-render ${pre.out[f][part].length} slots)`);
    }
    if (pre.out[f].spriteOrder.length > 1) sorted++;
  }
  assert.ok(sorted >= FRAMES - 2, `${sorted} frames sorted by both`);
});

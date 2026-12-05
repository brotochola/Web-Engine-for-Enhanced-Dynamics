// E-162, wired: Pixi's entity batch taking pre-render's indexed frames , through
// updateSpritesFromRenderQueue. On WebGL an indexed frame commits its poses and slot pairs every frame and the statics
// rows to the statics texture only when their generation or the rows moved, drawn by the indexed program; a split frame
// between them draws with the split program again, its statics its own; the chunks of the y-sort painter's proxies draw
// with the batch's program of the frame; and a batch made without the texture refuses an indexed frame, saying why. On
// WebGPU the statics go to a storage buffer the same way, and a device that cannot bind it stops the batch.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BufferUsage, Container, TextureSource } from '../../src/vendor/pixi.min.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { createViews } from '../../src/render/renderQueueLayout.js';
import {
  GPU_FLAG_INDEXED,
  GPU_FLAG_SPLIT,
  GPU_INDEXED_SLOT_FLOATS,
  GPU_INDEXED_STATIC_FLOATS,
  GPU_POSE_FLOATS,
  GPU_STATIC_FLOATS,
  createGpuQueueViews,
  writeGpuQueueHeader,
} from '../../src/render/gpuQueueLayout.js';
import { EntityChunks } from '../../src/render/gpuParticleChunks.js';
import { PROXY, PROXY_ENTRY_WORDS } from '../../src/render/gpuParticleProxies.js';
import { STATICS_TEXELS_PER_ROW, STATICS_TEX_ROW } from '../../src/render/spriteIndexed.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

const MAX = 3000;

// GlProgram.from probes shader precision on a canvas (the worker's adapter makes an OffscreenCanvas); Node has none,
// and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};
const readShader = readEngineShader;
const GL_SHADERS = spriteGlslShaders();
const GPU_SHADERS = { sprite: readShader('instancedSprite.wgsl') };

class Thing extends GameObject {}
Thing.components = [SpriteRenderer];

function scene() {
  Query.reset();
  const s = {
    totalEntityCount: 64,
    nextComponentId: 2,
    registeredClasses: [{ class: Thing, count: 64, startIndex: 0, entityType: 0, components: Thing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticles: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: true, backend: 'webgl' },
      preRender: { packGpuSprites: 'preRender', sortSprites: 'preRender' },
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
  createSceneSharedBuffers(s);
  return s;
}

/**
 * Pixi on the scene's queues: on WebGL its texture helper a stand-in that records what is made and sent; on WebGPU a
 * device whose storage binding size is `maxStorageBytes`.
 */
async function bindPixi(px, s, { webgpu = false, maxStorageBytes = 1 << 27 } = {}) {
  const m = s.renderQueueMemory;
  const caps = s.gpuQueueCaps;
  px.config = s.config;
  px._ySort = false;
  px._packGpuSpritesOn = 'preRender';
  px._queueInterp = false;
  px._lightGlowAdd = false;
  px._useWebGpu = webgpu;
  px._engineShaders = webgpu ? GPU_SHADERS : GL_SHADERS;
  if (webgpu) px.pixiApp = { renderer: { gpu: { device: { limits: { maxStorageBufferBindingSize: maxStorageBytes } } } } };
  px.renderQueueEnabled = true;
  px.renderQueueMaxItems = MAX;
  px.atlasScaleMode = 'linear';
  px._newQueueThisFrame = 1;
  px.lastReadFrame = 1;
  for (const b of [0, 1]) {
    const views = createViews(m.buffer, MAX, b ? m.layout.queueBByte : m.layout.queueAByte);
    px.renderQueueBuffers[b] = views;
    px._sortKeyU32ByBuf[b] = views.sortKeyU32;
    px.renderQueueCameraBuffers[b] = null;
    px.renderQueuePoseReadyBuffers[b] = null;
  }
  px.gpuQueueBuffers = [
    createGpuQueueViews(m.buffer, caps, m.layout.gpuAByte),
    createGpuQueueViews(m.buffer, caps, m.layout.gpuBByte),
  ];
  const log = { made: [], uploads: [], statics: 0, slots: 0 };
  px._gpuRecordTexture = () => ({
    maxSize: 16384,
    make(bits, width, height, label) {
      // DX-GPUANIM phase 4: the clip table (animClipTable.js) is made here too; the log follows the statics.
      if (label === 'weed-anim-clips') return new TextureSource({ width, height, label });
      log.made.push({ bits, width, height, label });
      return new TextureSource({ width, height, label });
    },
    upload(source, bits, width, height, y0, rows) {
      log.uploads.push([y0, rows]);
    },
  });
  px.createEntitiesInstancedBatch(MAX);
  const batch = px.entitiesBatch;
  for (const buf of batch._buffers) buf.update = () => {};
  for (const buf of batch._staticBuffers) buf.update = () => { log.statics++; };
  if (batch._slotBuffers) for (const buf of batch._slotBuffers) buf.update = () => { log.slots++; };
  return log;
}

/**
 * One indexed frame in buffer b: n slots over `rows` queue rows, the slots in an order from `orderSeed` (the frame's by
 * default), their generation `slotsGen` (0: none), the poses moving every frame, the statics the generation's. Returns
 * what the batch should hold: the poses, the slots and the statics.
 */
function writeIndexedFrame(px, b, n, rows, gen, frame, slotsGen = 0, orderSeed = frame) {
  const g = px.gpuQueueBuffers[b];
  const key = (i) => (i * 7919 + orderSeed * 31) % rows;
  const order = Array.from({ length: rows }, (_, i) => i).sort((a, c) => key(a) - key(c));
  const pose = new Float32Array(n * GPU_POSE_FLOATS);
  const slots = new Float32Array(n * GPU_INDEXED_SLOT_FLOATS);
  const stat = new Float32Array(rows * GPU_INDEXED_STATIC_FLOATS);
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < GPU_POSE_FLOATS; j++) pose[k * GPU_POSE_FLOATS + j] = k * 4 + j + frame * 0.5;
    slots[k * GPU_INDEXED_SLOT_FLOATS] = order[k];
  }
  for (let r = 0; r < rows; r++) {
    for (let j = 0; j < GPU_STATIC_FLOATS; j++) stat[r * GPU_INDEXED_STATIC_FLOATS + j] = r + j * 0.01 + gen * 100;
  }
  g.spritePose.set(pose);
  g.spriteSlots.set(slots);
  g.spriteRowStatics.set(stat);
  writeGpuQueueHeader(g.header, { sprite: n, staticGen: gen, indexedRows: rows, slotsGen: slotsGen | 0 }, GPU_FLAG_INDEXED);
  px.renderQueueBuffers[b].count[0] = rows;
  return { pose, slots, stat };
}

/** One split frame in buffer b. */
function writeSplitFrame(px, b, n, gen, frame) {
  const g = px.gpuQueueBuffers[b];
  const pose = new Float32Array(n * GPU_POSE_FLOATS).map((_, i) => i + frame);
  const stat = new Float32Array(n * GPU_STATIC_FLOATS).map((_, i) => i * 0.5 + gen);
  g.spritePose.set(pose);
  g.spriteStatic.set(stat);
  writeGpuQueueHeader(g.header, { sprite: n, staticGen: gen }, GPU_FLAG_SPLIT);
  px.renderQueueBuffers[b].count[0] = n;
  return { pose, stat };
}

const same = (a, b, n, what) => {
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) assert.fail(`${what}: word ${i}, ${a[i]} vs ${b[i]}`);
};



test('on WebGPU a device that cannot bind the statics stops the entity batch, saying why', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const s = await quietly(() => scene());
  await assert.rejects(() => quietly(() => bindPixi(px, s, { webgpu: true, maxStorageBytes: 1024 })), /storage buffer of \d+ bytes/);
});


// E-387, wired: Pixi's entity batch on a scene whose SpriteRenderer and ShadowCaster live in the render-queue memory
// (packGpuSprites and sortSprites 'pixi', a lighting config that asks for the G-buffer), through
// updateSpritesFromRenderQueue. A frame drawn keyed takes each instance's G-buffer words from the keyed pack (the columns
// _writeEntitySprites hands the batch): writeGbufWords' words (gbufWord.js) for the frame's rows in the painter's order,
// bit for bit, with zIndex bands while a sprite has a zIndex. A frame the batch cannot draw keyed (DX-ONEPATH step 2)
// keeps the frame before on screen, its words too. On WebGL, by pose and by queue row, and on WebGPU.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { createViews } from '../../src/render/renderQueueLayout.js';
import { GPU_GBUF_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_ROW_WORDS } from '../../src/render/gpuPackClient.js';
import { GBUF_STATICS_MARK } from '../../src/render/spriteIndexed.js';
import { GPU_KEYED_CHANGED } from '../../src/render/gpuPackClient.js';
import { writeGbufWords } from '../../src/render/gbufWord.js';
import { spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { PIXI_KEYED_HEADER as H, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

const MAX = 3000;
const ENTITIES = 7000;
const KEY_NONE = 0xffffffff;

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
Thing.components = [RigidBody, Collider, SpriteRenderer, ShadowCaster];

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

function pixiScene(backend) {
  Query.reset();
  const scene = {
    totalEntityCount: ENTITIES,
    nextComponentId: 5,
    registeredClasses: [{ class: Thing, count: ENTITIES, startIndex: 0, entityType: 0, components: Thing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
      ShadowCaster: { ComponentClass: ShadowCaster },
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
      renderer: { maxVisibleRenderables: MAX, ySort: true, backend },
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

/** Pixi bound as its init binds it, its config's lighting asking for the G-buffer (gbufWanted: unshaded sprites). */
async function bindPixi(px, scene, webgpu, byRow) {
  const m = scene.renderQueueMemory;
  const data = { renderQueueMemory: m.memory, renderQueueLayout: m.layout };
  px.config = { ...scene.config, lighting: { ...scene.config.lighting, enabled: true, unshaded: true } };
  px._ySort = true;
  px._packGpuSpritesOn = 'pixi';
  px._queueInterp = false;
  px._lightGlowAdd = false;
  px._useWebGpu = webgpu;
  px._keyedPosesByRow = byRow;
  px._engineShaders = webgpu ? GPU_SHADERS : GL_SHADERS;
  px.atlasScaleMode = 'linear';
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
  // A statics helper that keeps nothing: this test reads the words alone.
  px._gpuRecordTexture = () => ({
    maxSize: 16384,
    make: (bits, width, height, label) => new TextureSource({ width, height, label }),
    upload() {},
    scatter() {},
  });
  if (webgpu) {
    px.pixiApp = { renderer: { gpu: { device: { limits: { maxStorageBufferBindingSize: 1 << 27 } } } } };
    px._scatterStaticsGpu = () => {};
  }
  await px._bindPixiGpuPack(data);
  await px._bindPainterRadix(data);
  px.createEntitiesInstancedBatch(MAX);
  const batch = px.entitiesBatch;
  for (const x of [...batch._buffers, ...(batch._staticBuffers || []), ...(batch._slotBuffers || []), ...(batch._gbufBuffers || [])]) {
    x.update = () => {};
  }
  px._bindPixiPackWriters();
}

const COLUMNS = ['x', 'y', 'scaleX', 'scaleY', 'rotC', 'rotS', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY', 'type', 'key', 'sortKey'];

/**
 * Queue frame `frame`'s first n rows as the emit writes them: row k entity 2k (a row in 17 a particle, without a key),
 * every sprite moved, every key marked when the frame's marks count from no frame (E-312). Returns the buffer.
 */
function emitFrame(px, m, w, frame, n) {
  for (let k = 0; k < MAX; k++) {
    w.x[k] += 1;
    w.sortKey[k] = spriteYSortKey(w.y[k], 128);
  }
  const h = new Uint32Array(m.buffer, m.layout.emit.keyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  const drawn = Atomics.load(h, H.DRAWN);
  const since = drawn < frame ? drawn : 0;
  const b = (frame - 1) & 1;
  const q = px.renderQueueBuffers[b];
  q.count[0] = n;
  for (const c of COLUMNS) q[c].set(w[c].subarray(0, n));
  if (since === 0) for (let k = 0; k < n; k++) if (w.key[k] !== KEY_NONE) q.key[k] = (w.key[k] | GPU_KEYED_CHANGED) >>> 0;
  Atomics.store(h, H.SINCE0 + b, since);
  return { b, h };
}

/** The committed words against writeGbufWords' for the same rows, bit for bit; the entity rows and the top band. */
/** E-455 step 3: each statics update's lane 11 is its slot's word (writeGbufWords' formula, no bands), as a float's bits. */
function assertStaticsWords(label, updates, flags, self) {
  if (updates.length === 0) return;
  const f = new Float32Array(updates.buffer, updates.byteOffset, updates.length);
  const selfN = self ? self.length : 0;
  for (let u = 0; u < updates.length; u += GPU_KEYED_ROW_WORDS) {
    const slot = updates[u + 12];
    const want = slot >= flags.length ? 0 : (slot % 65535) + 1 + ((flags[slot] & 63) << 16) + (slot < selfN ? (self[slot] & 3) << 22 : 0);
    if (f[u + 11] !== want) assert.fail(`${label}: slot ${slot}'s statics word ${f[u + 11]}, not ${want}`);
  }
}

function assertWords(label, got, n, order, keys, flags, self, z) {
  const want = new Float32Array(n * GPU_GBUF_FLOATS);
  writeGbufWords(want, n, order, null, null, keys, flags.length, flags, self, z);
  const g = new Uint32Array(got.buffer, got.byteOffset, n * GPU_GBUF_FLOATS);
  const w = new Uint32Array(want.buffer, 0, n * GPU_GBUF_FLOATS);
  for (let i = 0; i < w.length; i++) {
    if (g[i] !== w[i]) assert.fail(`${label}: slot ${i >> 1} ${i & 1 ? 'band' : 'word'} ${got[i]}, not ${want[i]}`);
  }
  let words = 0;
  let bands = 0;
  for (let k = 0; k < n; k++) {
    if (want[3 * k] !== 0) words++;
    if (want[3 * k + 1] > bands) bands = want[3 * k + 1];
  }
  return { words, bands };
}

// E-567: WebGPU draws keyed frames by queue row too (the pose buffer written by Pixi's block writes).
for (const [backend, byRow] of [['webgl', false], ['webgl', true], ['webgpu', false], ['webgpu', true]]) {
  test(`Pixi's keyed frames commit the pack's G-buffer words, a frame kept from before keeps its words (${backend}${byRow ? ', by row' : ''})`, async () => {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    const scene = await quietly(() => pixiScene(backend));
    const m = scene.renderQueueMemory;
    // The columns the words read live in the render-queue memory, beside the queue, where the pack reads them.
    for (const [name, col] of [['gbufFlags', SpriteRenderer.gbufFlags], ['zIndex', SpriteRenderer.zIndex], ['selfShadow', ShadowCaster.selfShadow]]) {
      assert.equal(col.buffer, m.buffer, `${name} is in the render-queue memory`);
      assert.equal(col.length, ENTITIES, `${name}: an entity each`);
    }
    await quietly(() => bindPixi(px, scene, backend === 'webgpu', byRow));
    const batch = px.entitiesBatch;
    assert.equal(batch.keyed, true, 'the entity batch goes keyed');
    assert.equal(batch.gbuf, true, 'with the G-buffer words');
    assert.equal(batch.posesByRow, byRow);
    assert.equal(batch.packedGbuf.buffer, px._pixiGpuPack.buffer, 'the pack writes the words in its memory');
    const r = rng(388);
    for (let e = 0; e < ENTITIES; e++) {
      SpriteRenderer.gbufFlags[e] = (r() * 64) | 0;
      ShadowCaster.selfShadow[e] = (r() * 3) | 0;
      SpriteRenderer.zIndex[e] = (r() * 4) | 0;
    }
    const w = {
      x: new Float32Array(MAX), y: new Float32Array(MAX), scaleX: new Float32Array(MAX).fill(1), scaleY: new Float32Array(MAX).fill(1),
      rotC: new Float32Array(MAX).fill(1), rotS: new Float32Array(MAX), alpha: new Float32Array(MAX).fill(1), tint: new Uint32Array(MAX),
      textureId: new Uint16Array(MAX), anchorX: new Float32Array(MAX), anchorY: new Float32Array(MAX), type: new Uint8Array(MAX),
      key: new Uint32Array(MAX), sortKey: new Float32Array(MAX),
    };
    for (let k = 0; k < MAX; k++) {
      w.type[k] = k % 17 === 0 ? 1 : 0;
      w.key[k] = w.type[k] === 1 ? KEY_NONE : k * 2;
      w.x[k] = r() * 4000;
      w.y[k] = r() * 4000;
    }
    let order = null;
    px._pixiEntityPack.afterSprites = (n, idx) => {
      order = idx ? Uint32Array.from(idx.subarray(0, n)) : null;
    };
    const zUsers = SpriteRenderer._zIndexUsers;
    // The frame before's count, words and shader, for the frame kept.
    let last = null;
    try {
      for (let f = 1; f <= 5; f++) {
        const n = MAX - 50 * f;
        const { b, h } = emitFrame(px, m, w, f, n);
        // Frame 3 is kept (DX-ONEPATH step 2): its marks count from past the frame the statics hold, so the frame before
        // stays on screen, its words with it, and every row is asked for (DRAWN 0), which frame 4's marks are.
        const kept = f === 3;
        if (kept) Atomics.store(h, H.SINCE0 + b, 0xffffff);
        // zIndex bands on frames 2 and 3 (a sprite has a zIndex).
        const bands = f === 2 || f === 3;
        Atomics.store(zUsers, 0, bands ? 1 : 0);
        px.lastReadFrame = f;
        px._setReadBuffer(b);
        batch.gbufData.fill(-9);
        px.updateSpritesFromRenderQueue();
        if (kept) {
          assert.equal(px.visibleEntityCount, last.n, `frame ${f}: the frame before's instances`);
          assert.equal(batch.mesh.shader, last.shader, `frame ${f}: drawn as the frame before, not split`);
          assert.equal(batch.pieceFrameRows, -1, `frame ${f}: kept`);
          assert.equal(Atomics.load(h, H.DRAWN), 0, `frame ${f}: every row asked for`);
          assert.deepEqual([batch.gbufPacked, batch.gbufInStatics], [true, false], `frame ${f}: the frame before's word forms`);
          const words = new Uint32Array(batch.gbufData.buffer, batch.gbufData.byteOffset, last.n * 3);
          for (let i = 0; i < words.length; i++) if (words[i] !== last.words[i]) assert.fail(`frame ${f}: word ${i} is not the frame before's`);
          continue;
        }
        assert.equal(px.visibleEntityCount, n, `frame ${f}: every row drawn`);
        assert.ok(order && order.length === n, `frame ${f}: the painter's order`);
        assert.notEqual(batch.mesh.shader, batch.shader, `frame ${f}: drawn keyed`);
        assert.equal(Atomics.load(h, H.DRAWN), f, `frame ${f}: DRAWN moves on`);
        const q = px.renderQueueBuffers[b];
        if (!bands) {
          // E-455 step 3: keyed without bands, the words in the slots' statics updates; the instances carry the mark.
          assert.equal(batch.gbufInStatics, true, `frame ${f}: the words in the statics`);
          assert.equal(batch.gbufPacked, false, `frame ${f}: none a drawn instance`);
          for (let k = 0; k < n; k++) {
            if (batch.gbufData[3 * k] !== GBUF_STATICS_MARK || batch.gbufData[3 * k + 1] !== 0) assert.fail(`frame ${f}: instance ${k} not marked`);
          }
          const updates = batch._keyUpdates.subarray(0, batch._keyedPack.updates * GPU_KEYED_ROW_WORDS);
          assertStaticsWords(`frame ${f}`, updates, SpriteRenderer.gbufFlags, ShadowCaster.selfShadow);
          continue;
        }
        assert.equal(batch.gbufInStatics, false, `frame ${f}: bands, the words a drawn instance`);
        assert.equal(batch.gbufPacked, true, `frame ${f}: the words from the pack`);
        const seen = assertWords(`frame ${f}`, batch.gbufData, n, order, q.key, SpriteRenderer.gbufFlags, ShadowCaster.selfShadow,
          bands ? SpriteRenderer.zIndex : null);
        assert.ok(seen.words > n * 0.9 && seen.words < n, `frame ${f}: the sprites' words, 0 for the particles (${seen.words})`);
        assert.equal(seen.bands > 0, bands, `frame ${f}: bands while a sprite has a zIndex`);
        last = {
          n, shader: batch.mesh.shader,
          words: Uint32Array.from(new Uint32Array(batch.gbufData.buffer, batch.gbufData.byteOffset, n * 3)),
        };
      }
    } finally {
      Atomics.store(zUsers, 0, 0);
    }
  });
}

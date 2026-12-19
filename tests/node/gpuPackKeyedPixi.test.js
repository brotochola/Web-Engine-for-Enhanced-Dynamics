// E-177, wired: Pixi's entity batch on a Predator-shaped scene (packGpuSprites and sortSprites 'pixi', WebGL), through
// updateSpritesFromRenderQueue. The scene lays out the keyed regions, Pixi's batch goes keyed with them, and the queue is
// written as pre-render's emit writes it (the changed bit in a sprite's key for a change after the frame Pixi last drew
// keyed, E-312). Every frame
// draws each slot's pose from its queue row in the painter's order; a keyed frame (the indexed program) also finds, in its
// key's row of the statics texture after the frame's scatter, that row's statics; rows without an entity take the slots
// past the entities. A frame changes few statics, so few go up. The first frame sends every row; the frame after one
// Pixi did not draw sends the changes of both, keyed (E-312: no frame drawn split, no resync).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { Query } from '../../src/core/query.js';
import { pieceClipBases } from '../../src/render/pieceClipTable.js';
import { createViews } from '../../src/render/renderQueueLayout.js';
import { GPU_INDEXED_SLOT_FLOATS, GPU_INDEXED_STATIC_FLOATS, gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS, GPU_KEYED_TINT_WORDS,
} from '../../src/render/gpuPackClient.js';
import { spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { PIXI_KEYED_HEADER as H, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { installAtlas } from '../helpers/atlas.mjs';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

const MAX = 4000;
const ENTITIES = 9000;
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
Thing.components = [RigidBody, Collider, SpriteRenderer];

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

function pixiScene(backend, renderer = {}) {
  Query.reset();
  const scene = {
    totalEntityCount: ENTITIES,
    nextComponentId: 4,
    registeredClasses: [{ class: Thing, count: ENTITIES, startIndex: 0, entityType: 0, components: Thing.components }],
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
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: true, backend, ...renderer },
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

/**
 * Pixi bound to the scene's render queues as its init binds them; on WebGL a statics texture that keeps its texels.
 */
async function bindPixi(px, scene, webgpu) {
  const m = scene.renderQueueMemory;
  const data = { renderQueueMemory: m.memory, renderQueueLayout: m.layout };
  px.config = scene.config;
  // As init keeps it (_initCastedShadows): the batches' arenas copy out of it (W30).
  px._renderQueueMemory = m.memory;
  px._ySort = true;
  px._packGpuSpritesOn = 'pixi';
  px._queueInterp = false;
  px._lightGlowAdd = false;
  px._useWebGpu = webgpu;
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
  const tex = { made: [], texels: null, scattered: 0, tinted: 0, uploads: 0, poses: null, poseUploads: 0 };
  // N-521: a tint update writes its row's word 5 alone (the second texel's green channel; the storage buffer's word 5).
  const tint = (tintUpdates, tintCount) => {
    for (let u = 0; u < (tintCount | 0); u++) {
      const at = u * GPU_KEYED_TINT_WORDS;
      tex.texels[tintUpdates[at] * GPU_INDEXED_STATIC_FLOATS + 5] = tintUpdates[at + 1];
    }
    tex.scattered += tintCount | 0;
    tex.tinted += tintCount | 0;
  };
  px.gpuRecording.textureOps = () => ({
    maxSize: 16384,
    make(bits, width, height, label) {
      // DX-GPUANIM phase 4: the clip table (animClipTable.js) is made here too; this fake follows the statics. E-201: so
      // is a by-row batch's pose texture, which it keeps apart. E-577: and the opaque pass's rectangles.
      // E-203: and the decorations' copy.
      if (label === 'weed-anim-clips' || label === 'weed-decoration-copy' || label.endsWith('-opaque-rects')) {
        return new TextureSource({ width, height, label });
      }
      if (/-poses$/.test(label)) {
        tex.poses = new TextureSource({ width, height, label });
        return tex.poses;
      }
      tex.made.push({ width, height, label });
      tex.texels = Uint32Array.from(bits.subarray(0, width * height * 4));
      return new TextureSource({ width, height, label });
    },
    upload(source, bits, width, height, y0, rows) {
      if (source === tex.poses) {
        tex.poseUploads++;
        return;
      }
      tex.texels.set(bits.subarray(y0 * width * 4, (y0 + rows) * width * 4), y0 * width * 4);
      tex.uploads++;
    },
    scatter(source, updates, count, width, height, texUpdates, texCount, tintUpdates, tintCount) {
      for (let u = 0; u < count; u++) {
        const at = u * GPU_KEYED_ROW_WORDS;
        tex.texels.set(updates.subarray(at, at + GPU_INDEXED_STATIC_FLOATS), updates[at + GPU_KEYED_KEY_WORD] * GPU_INDEXED_STATIC_FLOATS);
      }
      // E-189: a texture update writes its row's texture word alone.
      for (let u = 0; u < (texCount | 0); u++) tex.texels[texUpdates[2 * u] * GPU_INDEXED_STATIC_FLOATS + 6] = texUpdates[2 * u + 1];
      tex.scattered += count + (texCount | 0);
      tint(tintUpdates, tintCount);
    },
    // DX-ONEPATH: a by-row batch's changed pose quads (the wiring test below looks at what the batch was given alone).
    scatterPoses() {},
  });
  if (webgpu) {
    // E-187: the storage buffer's compute pass, as the shader writes it (staticsScatterGpu.js), into a copy of the buffer.
    px.pixiApp = { renderer: { gpu: { device: { limits: { maxStorageBufferBindingSize: 1 << 27 } } } } };
    px.gpuRecording.scatterStaticsGpu = (source, updates, count, texUpdates, texCount, tintUpdates, tintCount) => {
      tex.source = source;
      tex.texels ||= new Uint32Array(source.data.length);
      for (let u = 0; u < count; u++) {
        const at = u * GPU_KEYED_ROW_WORDS;
        tex.texels.set(updates.subarray(at, at + GPU_INDEXED_STATIC_FLOATS), updates[at + GPU_KEYED_KEY_WORD] * GPU_INDEXED_STATIC_FLOATS);
      }
      for (let u = 0; u < (texCount | 0); u++) tex.texels[texUpdates[2 * u] * GPU_INDEXED_STATIC_FLOATS + 6] = texUpdates[2 * u + 1];
      tex.scattered += count + (texCount | 0);
      tint(tintUpdates, tintCount);
    };
    // DX-ONEPATH: a dense rewrite of a range of a buffer (writeBuffer from the batch's copy): the statics' into the same
    // copy, a by-row batch's poses' counted.
    px.gpuRecording.writeRangeGpu = (source, from, byteOffset, bytes) => {
      if (source !== px.entitiesBatch.keyedStatics.source) {
        tex.poseUploads++;
        return;
      }
      tex.source = source;
      tex.texels ||= new Uint32Array(source.data.length);
      tex.texels.set(new Uint32Array(from.buffer, from.byteOffset + byteOffset, bytes / 4), byteOffset / 4);
      tex.uploads++;
    };
  }
  await px._bindPixiGpuPack(data);
  await px._bindPainterRadix(data);
  px.layerBatches.createEntities(MAX);
  const batch = px.entitiesBatch;
  for (const buf of [...batch.ring.rows, ...batch.ring.slots]) buf.update = () => {};
  px.layerBatches.bindPackWriters();
  return tex;
}

const COLUMNS = ['x', 'y', 'scaleX', 'scaleY', 'rotC', 'rotS', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY', 'type', 'key', 'sortKey'];

/** The scene's sprites, row k entity 2k (a row in 17 a particle, without one): what pre-render writes either buffer. */
function makeWorld(r) {
  const w = {
    x: new Float32Array(MAX), y: new Float32Array(MAX), scaleX: new Float32Array(MAX), scaleY: new Float32Array(MAX),
    rotC: new Float32Array(MAX).fill(1), rotS: new Float32Array(MAX), alpha: new Float32Array(MAX), tint: new Uint32Array(MAX),
    textureId: new Uint32Array(MAX), anchorX: new Float32Array(MAX), anchorY: new Float32Array(MAX), type: new Uint8Array(MAX),
    key: new Uint32Array(MAX), sortKey: new Float32Array(MAX),
  };
  for (let k = 0; k < MAX; k++) {
    w.type[k] = k % 17 === 0 ? 1 : 0;
    w.key[k] = w.type[k] === 1 ? KEY_NONE : k * 2;
    w.x[k] = r() * 4000;
    w.y[k] = r() * 4000;
    w.sortKey[k] = spriteYSortKey(w.y[k], 128);
    restyle(w, k, r);
  }
  return w;
}

function restyle(w, k, r) {
  w.scaleX[k] = 0.5 + r();
  w.scaleY[k] = 0.5 + r();
  w.alpha[k] = r();
  w.tint[k] = (r() * 0xffffff) >>> 0;
  w.textureId[k] = (r() * 64) | 0;
  w.anchorX[k] = r();
  w.anchorY[k] = r();
}

/**
 * Queue frame `frame` as pre-render's emit writes it (preRenderWorker.emitSpriteQueue, preRenderEmit.c): every sprite
 * moves and a twentieth change a static, each change stamped with the frame (E-312); the first n rows go into the
 * frame's buffer, a sprite's key its entity with the changed bit when it changed after the frame Pixi last drew keyed
 * (the header's DRAWN; 0: every sprite), and that frame goes into the buffer's SINCE word. Returns the buffer.
 */
function emitFrame(px, m, w, changedAt, frame, n, r, style = restyle, share = 0.05) {
  for (let k = 0; k < MAX; k++) {
    w.x[k] += 1;
    if (r() < share) {
      style(w, k, r);
      changedAt[k] = frame;
    }
  }
  const h = new Uint32Array(m.buffer, m.layout.emit.keyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  const drawn = Atomics.load(h, H.DRAWN);
  const since = drawn < frame ? drawn : 0;
  const b = (frame - 1) & 1;
  const q = px.renderQueueBuffers[b];
  q.count[0] = n;
  for (const c of COLUMNS) q[c].set(w[c].subarray(0, n));
  for (let k = 0; k < n; k++) {
    if (w.key[k] === KEY_NONE) continue;
    const marked = since === 0 || changedAt[k] > since ? 1 : 0;
    q.key[k] = (w.key[k] | (marked << 31)) >>> 0;
  }
  Atomics.store(h, H.SINCE0 + b, since);
  return b;
}

/** The statics words gpuPack.c sprite_static writes for queue row i, in the indexed layout (depth 0, a zero). */
function rowStatics(q, i) {
  const f = new Float32Array(GPU_INDEXED_STATIC_FLOATS);
  const u = new Uint32Array(f.buffer);
  f[0] = q.scaleX[i];
  f[1] = q.scaleY[i];
  f[2] = q.anchorX[i];
  f[3] = q.anchorY[i];
  let a = q.alpha[i];
  if (!(a >= 0)) a = 0;
  else if (a > 1) a = 1;
  u[5] = ((((a * 255 + 0.5) | 0) & 255) << 24 | (q.tint[i] & 0xffffff)) >>> 0;
  f[6] = q.textureId[i];
  f[7] = q.tileMulX[i];
  f[8] = q.tileMulY[i];
  f[9] = q.tileOffsetU[i] * (1 / 65536);
  f[10] = q.tileOffsetV[i] * (1 / 65536);
  return u;
}

for (const backend of ['webgl', 'webgpu']) test(`Pixi draws a scene's sprites as keyed frames (${backend}): poses in the painter's order, statics by key`, async () => {
  const webgpu = backend === 'webgpu';
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => pixiScene(backend));
  const layout = scene.renderQueueMemory.layout;
  assert.equal(layout.pixiKeyBase, ENTITIES, 'the scene lays out the keyed regions');
  assert.equal(layout.pixiKeyRows, gpuIndexedStaticRows(ENTITIES + MAX));
  assert.ok(layout.pixiKeyHeaderByte >= 0 && layout.pixiKeyHeaderByte === layout.emit.keyHeaderByte, 'one resync header');
  const tex = await quietly(() => bindPixi(px, scene, webgpu));
  const batch = px.entitiesBatch;
  assert.equal(batch.keyed, true, 'the entity batch goes keyed');
  if (webgpu) {
    // E-187: a storage buffer of a row for every key, which Pixi must never make again from its CPU copy (zeros).
    assert.equal(tex.made.length, 0, 'no statics texture');
    assert.equal(batch.keyedStatics.source.data.length, layout.pixiKeyRows * GPU_INDEXED_STATIC_FLOATS, 'a row for every key');
    assert.equal(batch.keyedStatics.source.autoGarbageCollect, false, 'out of Pixi\'s resource GC');
  } else {
    assert.equal(tex.made.length, 1, 'one statics texture');
    assert.equal(tex.made[0].height, layout.pixiKeyRows / 1024, 'a row for every key');
  }
  let order = null;
  px.layerBatches.entityPack.afterSprites = (n, idx) => {
    order = idx ? Uint32Array.from(idx.subarray(0, n)) : null;
  };
  const r = rng(177);
  const world = makeWorld(r);
  // The frame each slot's statics last changed in (E-312; every one at frame 1, as a spawn leaves it).
  const changedAt = new Uint32Array(MAX).fill(1);
  const scattered = [];
  // Frame 9 is written but not drawn (Pixi took frame 10 next).
  for (let f = 1; f <= 12; f++) {
    const b = emitFrame(px, scene.renderQueueMemory, world, changedAt, f, f < 7 ? MAX - 100 : MAX - 300, r);
    if (f === 9) continue;
    const q = px.renderQueueBuffers[b];
    px.lastReadFrame = f;
    px._setReadBuffer(b);
    const before = tex.scattered;
    px.keyedFrames.updateSpritesFromRenderQueue();
    scattered[f] = tex.scattered - before;
    const n = px.visibleEntityCount | 0;
    assert.equal(n, q.count[0], `frame ${f}: every row drawn`);
    assert.ok(order && order.length === n, `frame ${f}: the painter's order`);
    // E-312: every frame keyed, the first and the one after the frame Pixi did not draw included.
    const split = false;
    assert.equal(batch.mesh.shader, split ? batch.shader : batch._rowShader, `frame ${f}: drawn ${split ? 'split' : 'keyed'}`);
    const taken = new Set();
    for (let k = 0; k < n; k++) {
      const i = order[k];
      // Drawn by queue row (E-201): each slot carries its row.
      if (batch.dataU32[k] !== i) assert.fail(`frame ${f}: slot ${k} carries row ${batch.dataU32[k]}, not row ${i}`);
      if (split) continue;
      const row = batch._slotData[k * GPU_INDEXED_SLOT_FLOATS];
      const key = q.key[i] === KEY_NONE ? KEY_NONE : (q.key[i] & ~GPU_KEYED_CHANGED) >>> 0;
      if (key !== KEY_NONE && row !== key) assert.fail(`frame ${f}: slot ${k} takes row ${row}, its key is ${key}`);
      if (key === KEY_NONE && row !== ENTITIES + k) assert.fail(`frame ${f}: a row without a key takes ${row}`);
      assert.ok(!taken.has(row));
      taken.add(row);
      const want = rowStatics(q, i);
      for (let j = 0; j < GPU_INDEXED_STATIC_FLOATS; j++) {
        if (tex.texels[row * GPU_INDEXED_STATIC_FLOATS + j] !== want[j]) assert.fail(`frame ${f}: slot ${k} static ${j}`);
      }
    }
  }
  // The first frame sends every row; the others the rows without a key and the sprites whose statics changed after the
  // frame Pixi last drew (a twentieth a frame; frame 10, after the frame Pixi skipped, two frames' worth). DX-ONEPATH:
  // every row is many for the texture rows they span, so the first frame's go up densely, in one upload; the others are
  // few for theirs, scattered.
  const h = new Uint32Array(scene.renderQueueMemory.buffer, layout.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  assert.equal(Atomics.load(h, H.DRAWN), 12, 'Pixi\'s last keyed frame');
  assert.equal(tex.uploads, 1, 'the first frame\'s statics in one upload, the rest scattered');
  assert.equal(batch.keyedCounts.staticsDense, 1);
  assert.equal(scattered[1], 0, 'frame 1: every row, densely');
  for (const f of [2, 3, 4, 5, 6, 7, 8, 11, 12]) assert.ok(scattered[f] < MAX / 5, `frame ${f}: ${scattered[f]} scattered`);
  assert.ok(scattered[10] > scattered[11] && scattered[10] < (2 * MAX) / 5, `frame 10: ${scattered[10]} scattered (two frames)`);
});

// N-521: a sprite whose tint or alpha alone changes (a flash, a fade: keyedPackStressScene's churn) goes up as a tint
// update, its key and its packed tint word, and the statics end as the queue's, row for row, as with whole updates.
for (const backend of ['webgl', 'webgpu']) test(`a sprite whose tint alone changes goes up as a tint update (${backend})`, async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => pixiScene(backend));
  assert.ok(scene.renderQueueMemory.layout.pixiKeyTintUpdatesByte > 0, 'the scene lays out the tint updates');
  const tex = await quietly(() => bindPixi(px, scene, backend === 'webgpu'));
  const batch = px.entitiesBatch;
  let order = null;
  px.layerBatches.entityPack.afterSprites = (n, idx) => {
    order = idx ? Uint32Array.from(idx.subarray(0, n)) : null;
  };
  const r = rng(521);
  const world = makeWorld(r);
  const changedAt = new Uint32Array(MAX).fill(1);
  // Half the sprites a frame: a new tint, or a new alpha (the same packed word, its top byte).
  const recolor = (w, k, g) => {
    if (g() < 0.5) w.tint[k] = (g() * 0xffffff) >>> 0;
    else w.alpha[k] = g();
  };
  let tinted = 0;
  for (let f = 1; f <= 6; f++) {
    const b = emitFrame(px, scene.renderQueueMemory, world, changedAt, f, MAX - 100, r, f === 1 ? restyle : recolor, f === 1 ? 0.05 : 0.5);
    const q = px.renderQueueBuffers[b];
    px.lastReadFrame = f;
    px._setReadBuffer(b);
    const before = tex.tinted;
    px.keyedFrames.updateSpritesFromRenderQueue();
    if (f > 1) {
      assert.ok(tex.tinted - before > MAX / 4, `frame ${f}: ${tex.tinted - before} tint updates`);
    }
    tinted += tex.tinted - before;
    const n = px.visibleEntityCount | 0;
    assert.equal(n, q.count[0], `frame ${f}: every row drawn`);
    for (let k = 0; k < n; k++) {
      const i = order[k];
      const row = batch._slotData[k * GPU_INDEXED_SLOT_FLOATS];
      const want = rowStatics(q, i);
      for (let j = 0; j < GPU_INDEXED_STATIC_FLOATS; j++) {
        if (tex.texels[row * GPU_INDEXED_STATIC_FLOATS + j] !== want[j]) assert.fail(`frame ${f}: slot ${k} static ${j}`);
      }
    }
  }
  assert.ok(tinted > 0);
  // Only the rows without a key go up whole after the first frame: the sprites' changes are their tint words.
  assert.ok(batch.keyedStatics.pack.updates < MAX / 10, `${batch.keyedStatics.pack.updates} whole updates in the last frame`);
});

// E-562: the keyed statics' CPU copy (E-395's staticsMirror) on either backend, a slot for every key, filled from the keyed
// updates. The maps draw pre-render's keyed caster rows only with it in an atlas with maps (shadowMaps.registerKeyedCasters):
// a WebGPU batch kept none, so its sun and lamp rows went up whole, 88 bytes a caster against a keyed row's 28 and 44.
for (const backend of ['webgl', 'webgpu']) test(`a keyed batch keeps the statics' CPU copy (${backend}): a slot a key, its texture and scale`, async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => pixiScene(backend));
  const layout = scene.renderQueueMemory.layout;
  await quietly(() => bindPixi(px, scene, backend === 'webgpu'));
  const batch = px.entitiesBatch;
  assert.equal(batch.keyed, true);
  assert.equal(batch.enableStaticsMirror(), true, 'the copy is kept');
  assert.ok(batch.staticsMirror.length >= layout.pixiKeyRows * 3, 'three floats for every key');
  const r = rng(562);
  const world = makeWorld(r);
  const changedAt = new Uint32Array(MAX).fill(1);
  const b = emitFrame(px, scene.renderQueueMemory, world, changedAt, 1, MAX - 100, r);
  px.lastReadFrame = 1;
  px._setReadBuffer(b);
  px.keyedFrames.updateSpritesFromRenderQueue();
  const q = px.renderQueueBuffers[b];
  const M = batch.staticsMirror;
  let checked = 0;
  for (let i = 0; i < MAX - 100; i++) {
    if (q.key[i] === KEY_NONE) continue;
    const key = (q.key[i] & ~GPU_KEYED_CHANGED) >>> 0;
    const want = [q.textureId[i], Math.fround(q.scaleX[i]), Math.fround(q.scaleY[i])];
    assert.deepEqual(Array.from(M.subarray(key * 3, key * 3 + 3)), want, `row ${i}: key ${key}'s copy`);
    checked++;
  }
  assert.ok(checked > MAX / 2, `${checked} keys checked`);
});

// DX-ONEPATH: the scene lays out the regions a by-row keyed batch sends its poses as they change with (the poses the GPU
// holds, the pose diff's records, the keyed results), Pixi hands them to its entity batch with helpers that scatter poses
// and send ranges, and the batch's arena holds the copies those go up from (the statics' staging of a dense rewrite, the
// pose records), so they copy out of the render-queue memory as memory.copy.
for (const backend of ['webgl', 'webgpu']) test(`a by-row keyed batch sends its poses as they change, its copies in its arena (${backend})`, async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => pixiScene(backend));
  const layout = scene.renderQueueMemory.layout;
  assert.ok(layout.pixiKeyPosesByte > 0 && layout.pixiKeyPoseRecordsByte > 0 && layout.pixiKeyExtraByte > 0, 'the regions');
  await quietly(() => bindPixi(px, scene, backend === 'webgpu'));
  const batch = px.entitiesBatch;
  // DX-ONEPATH step 3: the opaque pass, built from its keyed programs (Pixi's helper on WebGPU; the fake's make on WebGL).
  assert.equal(batch.opaque.on, true, 'the opaque pass over its keyed frames');
  assert.equal(batch.opaque.rowShader, batch.opaque.mesh.shader);
  assert.equal(batch.poses._diff.on, true, 'its poses go up as they change');
  assert.equal(batch.poses._diff.heldByte, layout.pixiKeyPosesByte);
  assert.equal(batch.poses._diff.recordCap, layout.pixiKeyPoseRecordCap);
  assert.equal(batch.keyedStatics._dense, true, 'its statics may go up densely');
  assert.ok(batch._arena._buffer !== null, 'an arena (multi-memory)');
  const copies = { 'keyedStatics._rows': batch.keyedStatics._rows, 'poses._records': batch.poses._records, 'poses._rows': batch.poses._rows, _slotData: batch._slotData };
  for (const [name, array] of Object.entries(copies)) assert.equal(array.buffer, batch._arena._buffer, `${name} in the arena`);
  // A frame of the scene's sprites, drawn by queue row: every pose and every statics row goes up (from zeros), densely.
  const r = rng(201);
  const world = makeWorld(r);
  const b = emitFrame(px, scene.renderQueueMemory, world, new Uint32Array(MAX).fill(1), 1, MAX - 100, r);
  px.lastReadFrame = 1;
  px._setReadBuffer(b);
  px.keyedFrames.updateSpritesFromRenderQueue();
  assert.equal(px.visibleEntityCount, MAX - 100);
  assert.equal(batch.mesh.shader, batch._rowShader, 'drawn keyed by queue row');
  assert.deepEqual([batch.keyedCounts.posesDense, batch.keyedCounts.staticsDense], [1, 1]);
});

// DX-ONEPATH step 2: Pixi tells pre-render its piece clips (the keyed header's PIECES) as its clip table is filled, at
// load: a by-row batch made says them before any frame is uploaded (pre-render's first frame then sends a root as one
// row, never its layers), and an atlas's clips set again tell them again.
test('a by-row keyed batch stores its piece clips in PIECES when it is made, before the first upload', async () => {
  AdobeAnimRegistry.clearForSceneUnload();
  AdobeAnimRegistry.register('lpc', lpcPieceAsset('lpc', await lpcFixtureDoc()));
  try {
    const clips = pieceClipBases(AdobeAnimRegistry.assetById).clips;
    assert.ok(clips > 0, 'a registry with piece clips');
    {
      const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
      const scene = await quietly(() => pixiScene('webgl'));
      const m = scene.renderQueueMemory;
      const h = new Uint32Array(m.buffer, m.layout.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
      // The worker is the module's one instance: an earlier test made its clip table from an empty registry. The atlas's
      // clips are what fill a clip table (assets.loadAtlas keeps them), so a one-animation atlas is loaded first.
      px._animClips = null;
      installAtlas({ animations: { rock: 1 } });
      px.rebuildInstancedTextureLut = () => {};
      px.assets.loadAtlas({ imageBitmaps: [{ width: 64, height: 32 }], mapsBitmap: null });
      delete px.rebuildInstancedTextureLut;
      await quietly(() => bindPixi(px, scene, false));
      assert.equal(px.entitiesBatch.keyed, true);
      assert.equal(px.entitiesBatch.geometry.instanceCount | 0, 0, 'nothing uploaded yet');
      assert.equal(Atomics.load(h, H.DRAWN), 0, 'none drawn');
      assert.equal(Atomics.load(h, H.PIECES), clips, 'told as the batch is made');
      // The atlas's clips set again (rebuildInstancedTextureLut) with another registry: told at once.
      AdobeAnimRegistry.register('lpc2', lpcPieceAsset('lpc2', await lpcFixtureDoc()));
      px._setAnimClips();
      assert.equal(Atomics.load(h, H.PIECES), pieceClipBases(AdobeAnimRegistry.assetById).clips);
      assert.equal(Atomics.load(h, H.PIECES), 2 * clips);
    }
  } finally {
    AdobeAnimRegistry.clearForSceneUnload();
    // The worker is shared: the tests after this one have no atlas loaded in it.
    const { assets } = await loadWorker('pixiWorker.js', 'pixiRenderer');
    Object.assign(assets, { atlas: null, atlasSource: null, animationFrameStart: null, animationFrameCount: null });
  }
});

// DX-ONEPATH step 2: with shadows, the shadow maps register the keyed caster rows (the keyed header's LIVE) as the entity
// batch is made, before any frame: pre-render's first frame sends the sun's casters as keyed rows, and its piece roots
// as one row each with them. They used to register on the first frame the maps drew.
test('with shadows, the keyed casters are registered in LIVE when the entity batch is made, before the first frame', async () => {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const scene = await quietly(() => pixiScene('webgl'));
  const m = scene.renderQueueMemory;
  const h = new Uint32Array(m.buffer, m.layout.pixiKeyHeaderByte, PIXI_KEYED_HEADER_WORDS);
  const before = { shadows: px.shadowsEnabled, casters: px.gpuCasterBatch };
  px.shadowsEnabled = true;
  // The keyed caster rows' copy is made before the entity batch (_initCastedShadows); and the shadow programs' sources
  // count (this test's shaders are the sprite's alone).
  px.gpuCasterBatch = {};
  const sourcesLoaded = px.shadowMaps.shadowSourcesLoaded;
  px.shadowMaps.shadowSourcesLoaded = () => true;
  try {
    await quietly(() => bindPixi(px, scene, false));
    assert.equal(px.entitiesBatch.geometry.instanceCount | 0, 0, 'nothing uploaded yet');
    assert.equal(Atomics.load(h, H.LIVE), 1, 'registered');
    assert.equal(px.entitiesBatch.keyedCasters, true);
  } finally {
    px.shadowsEnabled = before.shadows;
    px.gpuCasterBatch = before.casters;
    px.shadowMaps.shadowSourcesLoaded = sourcesLoaded;
  }
});

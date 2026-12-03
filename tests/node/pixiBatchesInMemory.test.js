// Close-out group B: Pixi's glow batch (pixi pack mode) and its custom sprite layers' batches pack through gpuPack.wasm.
// Their rows are regions of the render-queue memory (the glow batch's in pixi pack mode, each custom layer's next to
// its queues) and Pixi's pack scratch is there in either pack mode, with a column table for every queue buffer it
// packs; before, both batches packed in JS. The kernel's glow rows are the JS packer's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Query } from '../../src/core/query.js';
import { createViews } from '../../src/render/renderQueueLayout.js';
import { BATCH_SPACE, InstancedSpriteBatch, INSTANCED_SPRITE_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { GPU_PACK_TABLE_SLOTS } from '../../src/util/renderQueueMemory.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { installBatchPackJs } from '../reference/gpuPackJs.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const MAX = 2000;
const readShader = readEngineShader;
const GPU_SHADERS = { sprite: readShader('instancedSprite.wgsl') };

class Thing extends GameObject {}
Thing.components = [RigidBody, Collider, SpriteRenderer];

function scene(pack, layers = {}) {
  Query.reset();
  const s = {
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
      particle: { maxParticles: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      // The glow rows in the glow batch: 'add' (Pixi's _lightGlowAdd below).
      lighting: { enabled: true, lightGlow: 'add', maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: false },
      preRender: { packGpuSprites: pack, sortSprites: 'none' },
      layers,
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

test('Pixi\'s pack scratch is in the memory in either pack mode, with a table per custom layer buffer, and its glow rows', () => {
  const pre = scene('preRender', { fx: {}, sparks: {} });
  const L = pre.renderQueueMemory.layout;
  assert.ok(L.pixiTableByte > 0 && L.pixiIndexByte > 0 && L.pixiParticlesByte > 0, 'the scratch, pre-render pack mode');
  // DX-ONEPATH step 1(c): pre-render runs the keyed pack, and Pixi's keyed batch is made as where Pixi packs (its opaque
  // rows and tables in those rows).
  assert.equal(L.pixiInstanceRows, MAX, 'the entity rows: the keyed batch is made as in pixi pack mode');
  assert.equal(L.pixiTableSlots, GPU_PACK_TABLE_SLOTS + 4, 'two tables per custom layer');
  // DX-ONEPATH step 2: with keyed frames the glow batch draws keyed in either pack mode (pre-render lists the glow rows).
  assert.equal(L.pixiGlowRows, MAX, 'the glow batch\'s rows, pre-render pack mode');
  assert.ok(L.pixiGlowByte > 0);
  for (const q of Object.values(pre.customLayerRenderQueues)) {
    assert.ok(q.rowsByte > 0 && q.rowsByte % 64 === 0, `${q.layerName}: its rows on a line of the memory`);
  }
  const pixi = scene('pixi');
  const P = pixi.renderQueueMemory.layout;
  assert.equal(P.pixiInstanceRows, MAX, 'pixi pack mode: the entity rows');
  assert.equal(P.pixiGlowRows, MAX, 'and the glow batch\'s');
  assert.ok(P.pixiGlowByte > 0);
});

// DX-ONEPATH step 2: in pixi pack mode the glow batch draws keyed against the entities batch's statics: its rows by the
// entities' queue rows and poses (the same queue), its keyless slots at the end of the entities' range. Before, it packed
// 15-float rows through the kernel's general entry (the JS packer's rows, which this test compared with).
test("in pixi pack mode the glow batch draws the glow rows keyed, against the entities batch's statics and poses", async () => {
  const s = scene('pixi');
  const m = s.renderQueueMemory;
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.config = s.config;
  px._ySort = false;
  px._packGpuSpritesOn = 'pixi';
  px._queueInterp = false;
  px._lightGlowAdd = true;
  px._useWebGpu = true;
  px._engineShaders = GPU_SHADERS;
  px.renderQueueEnabled = true;
  px.renderQueueMaxItems = MAX;
  // renderer.keyedPosesByRow's default, as init reads it.
  px._keyedPosesByRow = true;
  px.pixiApp = null;
  // The statics' and poses' GPU writes (a device's compute pass and writeBuffer), counted.
  const sent = [];
  px._scatterStaticsGpu = (source, updates, count) => sent.push({ source, count });
  px._writeBlocksGpu = () => {};
  // A dense rewrite of the statics (a key's 12 words, 48 bytes), its keys counted as the scatter's are.
  px._writeRangeGpu = (source, data, byteOffset, bytes) => {
    if (source === px.entitiesBatch._staticsSource) sent.push({ source, count: bytes / 48, dense: true });
  };
  px._scatterPosesGpu = () => {};
  await px._bindPixiGpuPack({ renderQueueMemory: m.memory, renderQueueLayout: m.layout });
  assert.ok(px._pixiGpuPack, 'Pixi bound its pack');
  px.createEntitiesInstancedBatch(MAX);
  const owner = px.entitiesBatch;
  const glow = px.entitiesGlowBatch;
  assert.ok(owner.keyed && owner.posesByRow, 'the entities draw keyed by queue row');
  assert.ok(glow.keyed && glow.posesByRow, 'and so do the glows');
  assert.equal(glow._keyOwner, owner, "against the entities batch's statics");
  assert.equal(glow._staticsSource, owner._staticsSource);
  assert.equal(glow._poseSource, owner._poseSource, 'and its poses');
  assert.equal(glow._gpuPack, px._pixiGpuPack, "packed through Pixi's pack");
  assert.equal(glow._sharedRows.buffer, m.buffer, 'into its rows of the memory');
  assert.ok(px._keyedFollowers.includes(glow), 'a new clip table re-points it');

  // The main queue: sprites (keyed, marked) and glow rows (type 3, keyless).
  const q = createViews(m.buffer, MAX, m.layout.queueAByte);
  let seed = 0x6107;
  const r = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const n = 1500;
  const idxE = [];
  const idxG = [];
  for (let i = 0; i < n; i++) {
    q.x[i] = (r() - 0.5) * 6000;
    q.y[i] = (r() - 0.5) * 6000;
    q.scaleX[i] = q.scaleY[i] = 0.2 + r() * 3;
    q.rotC[i] = 1;
    q.alpha[i] = r();
    q.tint[i] = (r() * 0xffffff) >>> 0;
    q.textureId[i] = (r() * 300) | 0;
    q.anchorX[i] = q.anchorY[i] = 0.5;
    q.type[i] = i % 4 === 0 ? 3 : 0;
    q.key[i] = q.type[i] === 3 ? 0xffffffff : ((i % 64) | 0x80000000) >>> 0;
    (q.type[i] === 3 ? idxG : idxE).push(i);
  }
  // One entity a row of the queue: 64 entities, the rest keyless particles.
  for (let i = 0; i < n; i++) if (q.type[i] === 0 && i >= 256) q.key[i] = 0xffffffff;
  q.count[0] = n;
  const bq = { ...q, count: n };
  for (const b of [owner, glow]) {
    for (const x of [...b._buffers, ...(b._staticBuffers || []), ...(b._slotBuffers || [])]) x.update = () => {};
    b.keyedFrame = 1;
    b.keyedBuffer = 0;
  }
  const opts = (list) => ({ space: BATCH_SPACE.WORLD, type: q.type, indices: Uint32Array.from(list), indexCount: list.length, depthDenom: MAX });
  assert.equal(owner.upload(bq, opts(idxE)), idxE.length, 'the entities drawn');
  sent.length = 0;
  let keyedRows = 0;
  const real = px._pixiGpuPack.spritesKeyedRows;
  px._pixiGpuPack.spritesKeyedRows = (...a) => {
    keyedRows++;
    return real(...a);
  };
  const drawn = glow.upload(bq, opts(idxG));
  px._pixiGpuPack.spritesKeyedRows = real;
  assert.equal(drawn, n / 4, 'every glow row and none else');
  assert.equal(keyedRows, 1, 'packed by the keyed kernel, by queue row');
  assert.equal(glow.mesh.shader, glow._rowShader);
  // New slots, consecutive: the commit rewrites their span densely, one write.
  assert.ok(sent.length === 1 && sent[0].source === owner._staticsSource && sent[0].count === n / 4 && sent[0].dense,
    "every glow's statics (new slots) into the entities' statics");
  const keyBase = owner._keyedPack.keyBase;
  for (let k = 0; k < drawn; k++) {
    assert.equal(glow.dataU32[k], idxG[k], `glow ${k}: its queue row`);
    assert.equal(glow._slotData[k], keyBase + MAX - drawn + k, `glow ${k}: a slot at the end of the entities' range`);
  }
});

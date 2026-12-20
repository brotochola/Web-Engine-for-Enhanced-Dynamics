// DX-ONEPATH step 2: in a scene whose sprites draw keyed, Pixi's custom sprite layers draw keyed against the entities
// batch's statics (the layout gives each layer a slot range of the keyed table, which pre-render's emit reads too), and a
// render-target layer draws its keyed rows, world space, into its target through the camera's transform (as a MESH
// layer's vertices are drawn) where it used to pack them in screen space (gpuPack.c pack_general). Checked on Pixi's real
// init of the layers, a frame of them through PixiCustomLayers.update, and the transform against the screen pack.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Layer } from '../../src/core/layer.js';
import { Query } from '../../src/core/query.js';
import { Matrix } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { gbufWord } from '../../src/render/gbufWord.js';
import { GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS } from '../../src/render/gpuPackClient.js';
import { makePackContext } from '../../src/render/gpuQueueLayout.js';
import { RepeatPrograms } from '../../src/render/repeatPrograms.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { packInstancedRows } from '../reference/gpuPackJs.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const MAX = 2000;
const FX_ROWS = 600;
const FLAT_ROWS = 300;
const GPU_SHADERS = { sprite: readEngineShader('instancedSprite.wgsl') };
const KEY_NONE = 0xffffffff;

class Thing extends GameObject {}
Thing.components = [RigidBody, Collider, SpriteRenderer];

/** `gbuf`: with shadows (so the G-buffer), shadow casters and a pool of decorations. */
function scene({ gbuf = false } = {}) {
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
      ...(gbuf ? { ShadowCaster: { ComponentClass: ShadowCaster } } : {}),
    },
    config: {
      worldWidth: 4000,
      worldHeight: 4000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: gbuf ? 32 : 0 },
      bullet: { maxBullets: 0 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: gbuf, maxLights: 10, shadows: gbuf, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: MAX, ySort: false },
      preRender: { packGpuSprites: 'pixi', sortSprites: 'none' },
      layers: { fx: { ySort: false, maxItems: FX_ROWS }, flat: { ySort: false, maxItems: FLAT_ROWS } },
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

/** Pixi with the scene's render-queue memory, its keyed entities batch, then its real init of the custom layers. */
async function initPixi(s, repeatPrograms = null) {
  const m = s.renderQueueMemory;
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.config = s.config;
  px._useWebGpu = true;
  px._engineShaders = GPU_SHADERS;
  px._repeatPrograms = repeatPrograms;
  px.customLayers.list = [];
  px.globalEntityCount = s.totalEntityCount;
  px.renderQueueEnabled = true;
  px.renderQueueMaxItems = MAX;
  px._packGpuSpritesOn = 'pixi';
  px._lightGlowAdd = false;
  px._ySort = false;
  px.pixiApp = { stage: { addChild() {}, sortChildren() {} }, renderer: null };
  px._renderQueueMemory = m.memory;
  // The statics' and poses' GPU writes, recorded (a device's compute pass and writeBuffer).
  const writes = [];
  px.gpuRecording.scatterStaticsGpu = (source, updates, count) => writes.push({ source, count });
  px.gpuRecording.writeRangeGpu = (source, data, byteOffset, bytes) => writes.push({ source, bytes });
  px.gpuRecording.writeBlocksGpu = (source) => writes.push({ source, poses: true });
  px.gpuRecording.scatterPosesGpu = () => {};
  await px._bindPixiGpuPack({ renderQueueMemory: m.memory, renderQueueLayout: m.layout });
  px.layerBatches.createEntities(MAX);
  await quietly(() => px.customLayers.initialize({
    config: s.config,
    layerData: Layer.getSerializableData(),
    customLayerRenderQueues: s.customLayerRenderQueues,
  }));
  return { px, writes };
}

const layerNamed = (px, name) => px.customLayers.list.find((l) => l.layerName === name);

function fillLayer(ref, n, seed) {
  let a = seed >>> 0;
  const r = () => ((a = (a * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < n; i++) {
    ref.x[i] = r() * 4000;
    ref.y[i] = r() * 4000;
    const t = r() * 6.283;
    ref.rotC[i] = Math.cos(t);
    ref.rotS[i] = Math.sin(t);
    ref.scaleX[i] = 0.3 + r();
    ref.scaleY[i] = 0.3 + r();
    ref.anchorX[i] = ref.anchorY[i] = 0.5;
    ref.alpha[i] = 1;
    ref.tint[i] = 0xffffff;
    ref.textureId[i] = 0;
    ref.type[i] = i % 9 === 0 ? 1 : 0;
    ref.key[i] = ref.type[i] === 1 ? KEY_NONE : ((i % 64) | 0x80000000) >>> 0;
  }
  // One entity a row: the first 64 sprite rows hold the 64 entities, the rest are keyless.
  let seen = 0;
  for (let i = 0; i < n; i++) if (ref.key[i] !== KEY_NONE && seen++ >= 64) ref.key[i] = KEY_NONE;
  ref.count[0] = n;
}

test('in a keyed scene each custom layer\'s batch draws keyed against the entities batch\'s statics, in its own slot range', async () => {
  const s = scene();
  const { px } = await initPixi(s);
  const owner = px.entitiesBatch;
  assert.ok(owner.keyed, 'the entities batch draws keyed (by queue row)');
  const L = s.renderQueueMemory.layout;
  const emitLayers = L.emit.customLayers;
  assert.equal(emitLayers.length, 2);
  // The keyed table: the entities' keys, the entities' queue's slots, then each layer's rows, in turn.
  assert.equal(emitLayers[0].keyBase, L.pixiKeyBase + MAX);
  assert.equal(emitLayers[1].keyBase, emitLayers[0].keyBase + emitLayers[0].maxItems);
  assert.ok(L.pixiKeyRows >= emitLayers[1].keyBase + emitLayers[1].maxItems, 'the table holds every layer\'s slots');
  for (const name of ['fx', 'flat']) {
    const cl = layerNamed(px, name);
    const at = emitLayers.find((c) => c.layerId === cl.layerId);
    assert.equal(s.customLayerRenderQueues[cl.layerId].keyBase, at.keyBase, `${name}: the layer's queues carry its key base`);
    assert.ok(cl.batch.keyed, `${name}: keyed (by queue row)`);
    assert.equal(cl.batch._keyOwner, owner, `${name}: against the entities batch's statics`);
    assert.equal(cl.batch.keyedStatics.pack.keyBase, at.keyBase, `${name}: its keyless rows in its range`);
    assert.equal(cl.batch._rowShader.resources.uStatics, owner.keyedStatics.source);
    assert.ok(px.layerBatches.followers.includes(cl.batch), `${name}: a new clip table re-points it`);
  }
});

function rtTarget(w, h) {
  return { width: w, height: h, source: { pixelWidth: w, pixelHeight: h, scaleMode: 'linear' } };
}

for (const turn of [0, 0.4]) {
  test(`a render-target layer draws its keyed rows world space into its target through the camera's transform (turn ${turn})`, async () => {
    const s = scene();
    const { px, writes } = await initPixi(s);
    const cl = layerNamed(px, 'fx');
    // A render-target layer at half the canvas (what a look shader layer is made with), drawn straight from its target.
    cl.resolution = 0.5;
    cl.rt = rtTarget(400, 300);
    cl.shaderBypass = true;
    for (const b of [...cl.batch.ring.rows, ...cl.batch.ring.slots]) b.update = () => {};
    px.customLayers.list = [cl];
    px.canvasWidth = 800;
    px.canvasHeight = 600;
    px._renderZoom = 1.5;
    px._renderCameraX = 1200;
    px._renderCameraY = 900;
    px._renderCameraRot = turn;
    px.lastReadFrame = 1;
    fillLayer(cl.readRef, 400, 0xfa11);
    const submits = [];
    px._submitRender = (opts) => {
      submits.push({ target: opts.target, container: opts.container, transform: opts.transform ? opts.transform.clone() : null });
      return true;
    };
    px.customLayers.update();
    const drawn = submits.find((x) => x.target === cl.rt);
    assert.ok(drawn, 'the layer drawn into its target');
    assert.equal(drawn.container, cl.batch.mesh, 'its batch\'s mesh');
    assert.equal(cl.batch.mesh.shader, cl.batch._rowShader, 'its rows drawn keyed, by queue row');
    assert.equal(cl.batch.geometry.instanceCount, 400);
    assert.ok(writes.some((w) => w.source === px.entitiesBatch.keyedStatics.source), 'its statics into the entities\' statics');
    // The camera's transform at the layer's resolution, as a MESH layer's target takes it.
    const z = 1.5 * 0.5;
    const want = new Matrix();
    if (!turn) {
      want.set(z, 0, 0, z, -1200 * z, -900 * z);
    } else {
      const c = Math.cos(turn);
      const sn = Math.sin(turn);
      const fx = 1200 + 800 / 3;
      const fy = 900 + 600 / 3;
      want.set(z * c, z * sn, -z * sn, z * c, 200 - z * c * fx + z * sn * fy, 150 - z * sn * fx - z * c * fy);
    }
    for (const k of ['a', 'b', 'c', 'd', 'tx', 'ty']) {
      assert.ok(Math.abs(drawn.transform[k] - want[k]) < 1e-9, `transform ${k}: ${drawn.transform[k]} against ${want[k]}`);
    }
    // The rows are world space: their poses are the queue's own (no camera folded into them).
    assert.equal(cl.batch.dataU32[7], 7, 'row 7 drawn as queue row 7');
    // The next submits draw with no transform (the shared options are left clean).
    assert.equal(px._rtRenderOpts.transform, null);
  });
}

test('a render-target layer with no rows clears its target with the empty container, then draws its mesh once it has rows (N-692)', async () => {
  const s = scene();
  const { px } = await initPixi(s);
  const cl = layerNamed(px, 'fx');
  cl.resolution = 0.5;
  cl.rt = rtTarget(400, 300);
  cl.shaderBypass = true;
  for (const b of [...cl.batch.ring.rows, ...cl.batch.ring.slots]) b.update = () => {};
  px.customLayers.list = [cl];
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  px._renderZoom = 1;
  px.lastReadFrame = 1;
  const submits = [];
  px._submitRender = (opts) => {
    submits.push({ target: opts.target, container: opts.container, clear: opts.clear });
    return true;
  };
  fillLayer(cl.readRef, 0, 0xe0);
  px.customLayers.update();
  const empty = submits.find((x) => x.target === cl.rt);
  assert.ok(empty, 'the target is still drawn: last frame\'s rows must go');
  assert.equal(cl.batch.geometry.instanceCount, 0);
  // assert.ok: a failing equal would print both Pixi objects whole.
  assert.ok(empty.container === px._rtEmptyContainer, 'an instanced mesh of no instances is not submitted');
  assert.equal(empty.clear, true);
  submits.length = 0;
  px.lastReadFrame = 2;
  fillLayer(cl.readRef, 40, 0xe1);
  px.customLayers.update();
  const drawn = submits.find((x) => x.target === cl.rt);
  assert.equal(cl.batch.geometry.instanceCount, 40);
  assert.ok(drawn.container === cl.batch.mesh, 'its batch\'s mesh, once it has rows');
});

test('the camera\'s transform puts each sprite where the screen-space pack put it before', async () => {
  const s = scene();
  const { px } = await initPixi(s);
  const cl = layerNamed(px, 'fx');
  const ref = cl.readRef;
  fillLayer(ref, 300, 0x5c2e);
  // The screen pack (the old path's rows, as the JS pack writes them: DX-ONEPATH step 3 left no batch that packs plain
  // rows, and 4b took out their kernel) into the layer's rows.
  const rows = new Float32Array(s.renderQueueMemory.buffer, s.customLayerRenderQueues[cl.layerId].rowsByte, FX_ROWS * INSTANCED_SPRITE_FLOATS);
  const q = px._entityUploadQ;
  px._bindSpriteQueue(q, ref, 300);
  for (const turn of [0, 0.4, -1.1]) {
    const cam = { zoom: 1.25, x: 700, y: 450, res: 0.5 };
    const ctx = makePackContext(q, {
      space: BATCH_SPACE.SCREEN, zoom: cam.zoom, cameraX: cam.x, cameraY: cam.y, resolution: cam.res, cameraRot: turn,
      canvasW: 800, canvasH: 600, type: ref.type, depthDenom: FX_ROWS,
    }, FX_ROWS, {});
    const n = packInstancedRows(q, ctx, rows, new Uint32Array(rows.buffer, rows.byteOffset, rows.length), INSTANCED_SPRITE_FLOATS,
      FX_ROWS, false);
    assert.equal(n, 300);
    px._renderZoom = cam.zoom;
    px._renderCameraX = cam.x;
    px._renderCameraY = cam.y;
    px._renderCameraRot = turn;
    px.canvasWidth = 800;
    px.canvasHeight = 600;
    const m = px.customLayers._rtCameraMatrix({ resolution: cam.res });
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const row = rows.subarray(i * INSTANCED_SPRITE_FLOATS, (i + 1) * INSTANCED_SPRITE_FLOATS);
      const x = m.a * ref.x[i] + m.c * ref.y[i] + m.tx;
      const y = m.b * ref.x[i] + m.d * ref.y[i] + m.ty;
      worst = Math.max(worst, Math.abs(x - row[0]), Math.abs(y - row[1]));
      // The scale: the transform's (its determinant's root) times the row's world scale.
      const scale = Math.sqrt(m.a * m.d - m.b * m.c);
      assert.ok(Math.abs(row[2] - ref.scaleX[i] * scale) < 1e-4 * Math.abs(row[2]) + 1e-6, `row ${i}: scale x`);
      // The turn: the screen row's rotation is the world one turned by the camera's.
      const rc = Math.fround(ref.rotC[i] * Math.cos(turn) - ref.rotS[i] * Math.sin(turn));
      assert.ok(Math.abs(row[6] - rc) < 1e-5, `row ${i}: turned with the camera`);
    }
    assert.ok(worst < 1e-3, `turn ${turn}: every sprite within ${worst.toFixed(6)} px of the screen pack's place`);
  }
});

// N-505, DX-GPUDECO: a decoration's G-buffer word is its owner's. No queue row is a decoration's: the renderer writes
// every live decoration's statics, its owner's word among them, into the entities batch's statics, which a custom layer's
// batch reads (its keyed owner's), so a decoration drawn on a custom layer carries its owner's id too.
test('a decoration\'s owner reaches the statics a custom layer reads, written by the renderer', async () => {
  const s = scene({ gbuf: true });
  const { px } = await initPixi(s);
  assert.ok(px.entitiesBatch.gbuf, 'the G-buffer is on');
  const cl = layerNamed(px, 'fx');
  assert.equal(cl.batch._keyOwner, px.entitiesBatch, 'the custom layer reads the entities batch\'s statics');
  // The copy made again for the scene's pool (initPixi's worker was handed none).
  px._decoCopy = null;
  px.maxDecorations = s.config.decoration.maxDecorations;
  px._decorationCopy();
  assert.ok(px._decoDraw !== null, 'every decoration is drawn from the copy');
  const words = new Map();
  px.gpuRecording.scatterStaticsGpu = (source, updates, count) => {
    for (let u = 0; u < count; u++) {
      const at = u * GPU_KEYED_ROW_WORDS;
      // N-185: the statics word is a u32 (the word | its id's high part << 24, 0 under 65 535 entities).
      words.set(updates[at + GPU_KEYED_KEY_WORD], updates[at + 11]);
    }
  };
  const entities = s.totalEntityCount;
  // The column holds an owner as its entity + 1, 0 for none.
  DecorationComponent.active[7] = 1;
  DecorationComponent.owner[7] = 43;
  DecorationComponent.active[8] = 1;
  DecorationComponent.owner[8] = 0;
  px._decoDraw.takeAll();
  const warn = console.warn;
  console.warn = () => {};
  try {
    px._flushDecorationStatics();
  } finally {
    console.warn = warn;
  }
  assert.equal(words.get(entities + 7), gbufWord(42, 0, 0), 'a decoration of entity 42: its id');
  assert.equal(words.get(entities + 8), 0, 'a decoration of no entity');
});

// N-563: the programs that read a repeated texture without a line at each repeat's edge (repeatPrograms.test.js) are drawn
// with by the queues whose frame holds one (the repeats column pre-render writes), and by no other.
test('each queue draws with the programs for repeated textures in the frames that hold one, the glow rows never', async () => {
  const s = scene();
  const repeat = new RepeatPrograms({ pipeline: { weedTwinPipelines: () => true } }, true);
  const { px } = await initPixi(s, repeat);
  // N-699: a program drawn is a twin when RepeatPrograms made it as one (each twin to its first program).
  const isTwin = (shader) => repeat._plain.has(shader.gpuProgram);
  const owner = px.entitiesBatch;
  const layers = ['fx', 'flat'].map((name) => layerNamed(px, name));
  const batches = [owner, ...layers.map((cl) => cl.batch)];
  for (const batch of batches) for (const b of [...batch.ring.rows, ...batch.ring.slots]) b.update = () => {};
  const drawnWith = () => batches.map((batch) => isTwin(batch.mesh.shader));
  const q = px._entityUploadQ;
  const drawFrame = (repeats) => {
    batches.forEach((batch, i) => {
      // The entities' batch on the rows of a layer's queue: it takes any queue of the render-queue memory.
      const ref = layers[i === 0 ? 0 : i - 1].readRef;
      fillLayer(ref, 50, 7);
      ref.repeats[0] = repeats[i];
      px._bindSpriteQueue(q, ref, 50);
      assert.equal(batch.upload(q, { type: ref.type, depthDenom: MAX }), 50, batch._label);
    });
  };
  // A batch starts one second program a frame: enough frames for all of them.
  const draw = (repeats) => {
    for (let frame = 0; frame < 8; frame++) drawFrame(repeats);
    return drawnWith();
  };
  assert.deepEqual(draw([0, 0, 0]), [false, false, false]);
  assert.deepEqual(draw([1, 0, 0]), [true, false, false], 'the entities alone');
  assert.ok(isTwin(owner.opaque.rowShader), 'the rows of the opaque pass too');
  assert.ok(!isTwin(owner.opaque.innerRowShader), 'not its inner draw, which leaves them out');
  assert.deepEqual(draw([0, 0, 1]), [false, false, true], 'one layer alone');
  assert.deepEqual(draw([0, 0, 0]), [false, false, false]);
  assert.equal(px.layerBatches.followerOptions(MAX, 0, true).batch.repeatPrograms, null, 'a glow row never repeats its texture');
});

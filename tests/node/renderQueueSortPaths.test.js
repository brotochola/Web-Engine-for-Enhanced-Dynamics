import test from 'node:test';
import assert from 'node:assert/strict';

import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { Layer } from '../../src/core/layer.js';
import { Application, Container } from '../../src/vendor/pixi.min.js';
import {
  GPU_FLAG_KEYED, GPU_FLAG_SORTED, GPU_HDR_FLAGS, GPU_HDR_SPRITE, GPU_HDR_VERSION, GPU_QUEUE_VERSION,
} from '../../src/render/gpuQueueLayout.js';
import { PACK_GPU_SPRITES_PRERENDER, SORT_SPRITES_PRERENDER } from '../../src/render/rendererBackend.js';

// The sort paths' wiring in the real Pixi worker (workerHarness), its GPU work stubbed. The orders themselves are
// painterRadixWired.test.js's (pre-render's painter and Pixi's against the JS one), packSpriteLayer.test.js's and
// customLayerPainter.test.js's.

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** The worker's own copy for one test: the harness hands out one instance, and a stub put on it would outlive the test. */
const pixi = async () => cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));

test('pixi commits pre-render\'s packed sprites only if they are painter-sorted when ySort or zIndex needs an order', async () => {
  Layer.reset();
  const px = await pixi();
  const seen = [];
  px.renderQueueEnabled = true;
  px.renderQueueSync = null;
  px.renderQueueCount = Uint32Array.of(4);
  px._newQueueThisFrame = 1;
  px.screenLayers.shown = () => false;
  px._entitiesRoot = null;
  px.entitiesGlowBatch = null;
  px.entitiesBatch = { keyed: true, gbuf: false, setPixelDepthTerms() {}, opaque: { setAllowed() {}, setView() {} }, hide() {} };
  px._syncEntityOrder = () => {};
  px.keyedFrames.commitPreRenderKeyed = (batch, gpu, n) => {
    seen.push('commit');
    return n;
  };
  px.keyedFrames.refusePackedFrame = (reason) => {
    seen.push(`refuse: ${reason}`);
    return 0;
  };
  px._sortSpritesOn = SORT_SPRITES_PRERENDER;
  px._packGpuSpritesOn = PACK_GPU_SPRITES_PRERENDER;
  const header = new Int32Array(16);
  header[GPU_HDR_VERSION] = GPU_QUEUE_VERSION;
  header[GPU_HDR_SPRITE] = 4;
  px._gpuQueueRead = { header };
  const frame = (ySort, flags) => {
    px._entityYSort = () => ySort;
    header[GPU_HDR_FLAGS] = flags;
    seen.length = 0;
    px.keyedFrames.updateSpritesFromRenderQueue();
    return seen.slice();
  };
  const [refused] = frame(true, GPU_FLAG_KEYED);
  assert.match(refused, /^refuse: .*they need an order and pre-render did not sort them/);
  assert.deepEqual(frame(true, GPU_FLAG_KEYED | GPU_FLAG_SORTED), ['commit']);
  assert.deepEqual(frame(false, GPU_FLAG_KEYED), ['commit'], 'no order needed: the rows as they came');
});

test('a custom layer uploads through its painter while it y-sorts, and in queue order once ySort is off (DBG-4)', async () => {
  Layer.reset();
  try {
    Layer.initializeFromConfig({ ys: { zIndex: 2, ySort: true } }, BUILT_INS);
    const px = await pixi();
    const uploads = [];
    px.layerBatches.uploadSorted = (batch, q, opts, painter, keys, idxE, count) => uploads.push({ batch, q, painter, keys, count });
    px.lastReadFrame = 3;
    const id = Layer.get('ys').id;
    const ref = { count: Uint32Array.of(5), type: new Uint8Array(5), repeatX: new Uint16Array(5), tileMulX: new Float32Array(5) };
    const cl = { layerId: id, readRef: ref, batch: {}, painter: { name: 'painter' }, sortKeyU32: new Uint32Array(5), maxItems: 5 };
    px.customLayers._uploadSpriteLayer(cl);
    Layer.get('ys').ySort = false;
    px.customLayers._uploadSpriteLayer(cl);
    assert.deepEqual(uploads.map((u) => u.painter), [cl.painter, null]);
    for (const u of uploads) {
      assert.equal(u.batch, cl.batch);
      assert.equal(u.keys, cl.sortKeyU32);
      assert.equal(u.count, 5);
      // The layer's own queue columns, its repeats and tiles among them.
      assert.equal(u.q.repeatX, ref.repeatX);
      assert.equal(u.q.tileMulX, ref.tileMulX);
    }
  } finally {
    Layer.reset();
  }
});

test('pixi: WebGPU hands Pixi the engine\'s device (requestWeedGpu: timestamp-query), on the backend asked', async () => {
  const px = await pixi();
  const device = { features: new Set(['timestamp-query']), limits: {} };
  const adapter = { features: new Set(['timestamp-query']), limits: {}, requestDevice: async () => device };
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { gpu: { requestAdapter: async () => adapter } }, configurable: true, writable: true });
  const init = Application.prototype.init;
  const asked = [];
  // Pixi cannot start in Node: its init options are what this reads, then it stops.
  Application.prototype.init = async function (options) {
    asked.push(options);
    throw new Error('stop here');
  };
  try {
    px._useWebGpu = true;
    await assert.rejects(() => px._initPixiApp({}, 'webgpu'), /stop here/);
    px._useWebGpu = false;
    await assert.rejects(() => px._initPixiApp({}, 'webgl'), /stop here/);
  } finally {
    Application.prototype.init = init;
    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
    else delete globalThis.navigator;
  }
  assert.equal(asked[0].preference, 'webgpu');
  assert.equal(asked[0].gpu.device, device);
  assert.equal(asked[0].gpu.adapter, adapter);
  assert.equal(asked[1].preference, 'webgl');
  assert.equal(asked[1].gpu, undefined);
});

test('pixi: entities share one root so layer zIndex cannot invert the mesh', async () => {
  Layer.reset();
  try {
    Layer.initializeFromConfig({ ground: { zIndex: 1 } }, BUILT_INS);
    const px = await pixi();
    const stage = [];
    px.renderQueueEnabled = true;
    px.renderQueueMaxItems = 8;
    px.pixiApp = { stage: { addChild: (child) => stage.push(child) } };
    px.spriteGlowMesh = null;
    px.layerBatches.createEntities = function () {
      this.worker.entitiesBatch = { opaque: { host: null }, markHost: null, pixelDepthMeshes: () => ({ before: null, after: null }) };
      this.worker.spriteMesh = new Container();
    };
    px._initEntitiesLayer();
    const root = px._entitiesRoot;
    assert.ok(root instanceof Container);
    assert.equal(px.spriteMesh.parent, root);
    assert.equal(px._layerRuntime.entities, root, 'the layer\'s zIndex, alpha and visibility go on the root');
    assert.equal(root.zIndex, Layer.get('entities').zIndex);
    assert.deepEqual(stage, [root], 'the root on the stage, not the mesh');
  } finally {
    Layer.reset();
  }
});

// LW-6: the list of lights in view is Pixi's (VisibleLights, made at the start of the frame's light), not pre-render's: it
// is made whatever the shadows, before the lights' inputs are read from it.
test('the list of lights in view is made even when shadows are off', async () => {
  const px = await pixi();
  const calls = [];
  px.shadowsEnabled = false;
  px._collectVisibleLights = () => calls.push('list');
  px.lighting.computeVisibleLights = () => calls.push('read');
  px.lighting.updateLighting = () => calls.push('update');
  px.lighting.drawFrameLights(true, true, false);
  assert.deepEqual(calls, ['list', 'read', 'update']);

  const other = await pixi();
  const collected = [];
  other._visibleLights = { collect: (list) => collected.push(list) };
  other.lighting.visibleLightsData = { lights: [] };
  other._collectVisibleLights();
  assert.deepEqual(collected, [other.lighting.visibleLightsData], 'into the light\'s list');
});

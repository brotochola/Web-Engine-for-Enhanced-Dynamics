import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuFramePacer } from '../../src/render/gpuFramePacer.js';

// pixiWorker.js registers its instance on `self` rather than exporting it, and
// it reads `self` at module scope. Stub first, import, then read the prototype.
const previousSelf = globalThis.self;
const previousPostMessage = globalThis.postMessage;
globalThis.self = globalThis;
globalThis.postMessage = () => {};
await import('../../src/workers/pixiWorker.js');
const PixiRenderer = globalThis.pixiRenderer.constructor;

/**
 * B-01. `PixiRenderer.update` acquires a render queue frame in
 * `consumeNextRenderQueue` (it sets `_deferredRenderQueueRelease`) and releases
 * it in `releaseRenderQueueIfHeld`. An early `return` between the two skipped
 * the `finally`, so `Atomics.store(renderQueueSync, 1, frame)` never ran.
 * `preRenderWorker.pixiIsMoreThanOneFrameBehind` then saw the renderer as
 * permanently two frames behind and skipped every subsequent frame.
 *
 * The invariant under test is the one that matters, not the fix shape:
 *   after update() returns, any consumed frame must have been released, i.e.
 *   Atomics.load(renderQueueSync, 1) === lastReadFrame.
 */

test.after(() => {
  globalThis.self = previousSelf;
  globalThis.postMessage = previousPostMessage;
});

function makeSync() {
  const sab = new SharedArrayBuffer(8);
  const sync = new Int32Array(sab);
  Atomics.store(sync, 0, 0); // [0] readyFrame (pre-render publishes)
  Atomics.store(sync, 1, 0); // [1] consumedFrame (renderer releases)
  return sync;
}

/**
 * Minimal worker context. Only the handful of members `update()` and
 * `consumeNextRenderQueue()` touch are stubbed; the two methods under test are
 * the real ones taken off the prototype.
 */
function makeContext({ sync, gpuLive, presenting = true, backpressure = true }) {
  return {
    renderQueueSync: sync,
    collectDetailedStats: false,
    queueTimeThisFrame: 0,
    presentTimeThisFrame: 0,
    lastReadFrame: 0,
    _queueBackpressure: backpressure,
    _queueInterp: false,
    _queueInterpSnapshot: false,
    // N-256 PW-3: the custom layers, as consumeNextRenderQueue reads them.
    customLayers: { list: [], snapshotComputePose() {} },
    _presenting: presenting,
    _deferredRenderQueueRelease: 0,
    renderQueueX: null,
    renderQueueY: null,
    renderQueueCount: null,
    renderQueueCamera: null,
    renderQueuePoseReady: null,
    _meshPoseLists: [],
    // N-687: no lights' pose lists (a scene without lighting).
    _lightPoseLists: [],
    _lightPoseFrame: 0,
    _parentPoseLists: [],
    _decoDraw: null,
    _newQueueThisFrame: 0,
    _latchedPrevX: null,
    _latchedPrevY: null,
    _latchedPrevCount: 0,
    _renderZoom: 1,
    _renderCameraX: 0,
    _renderCameraY: 0,
    _cameraInitialized: false,
    _poseSnap: false,
    _injectedDeltaTime: 0,
    _framePacer: new GpuFramePacer(),
    _pacedTick: false,
    _gpuLive: () => gpuLive,
    presentationIsActive() {
      return true;
    },
    _stopGpuClock() {},
    renderQuality: { frame() {} },
    rememberDeltaTime() {},
    _setReadBuffer() {},
    // LW-6, LW-7: the light slot a frame takes, counted; giving back what is not held does nothing (as the real one).
    lightSlotsTaken: 0,
    lightSlotsGiven: 0,
    _lightTaken: 0,
    _takeLightSlot() {
      if (this._lightTaken !== 0) this._giveLightSlotBack();
      this._lightTaken = 1;
      this.lightSlotsTaken++;
    },
    _giveLightSlotBack() {
      if (this._lightTaken === 0) return;
      this._lightTaken = 0;
      this.lightSlotsGiven++;
    },
    _latchPose() {},
    _notePosePublish() {},
  };
}

// The methods under test come from the real prototype, not from a stub.
function withRealMethods(ctx) {
  const P = PixiRenderer.prototype;
  for (const name of ['consumeNextRenderQueue', 'releaseRenderQueueIfHeld', 'gpuIsAvailable', '_lightBeforeQueue',
    '_nextQueueFrame', '_takeLightPoses']) {
    assert.equal(typeof P[name], 'function', `${name} must exist on PixiRenderer.prototype`);
    ctx[name] = P[name];
  }
  return ctx;
}

function update(ctx) {
  withRealMethods(ctx);
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  // LW-6: on every path, a light slot the frame took is given back before update() returns.
  assert.equal(ctx.lightSlotsGiven, ctx.lightSlotsTaken, 'every light slot taken is given back');
}

test('B-01: a queue frame consumed while the GPU is unavailable is still released', { concurrency: false }, () => {
  const sync = makeSync();
  Atomics.store(sync, 0, 1); // pre-render published frame 1
  const ctx = makeContext({ sync, gpuLive: false });

  update(ctx);

  assert.equal(
    Atomics.load(sync, 1),
    ctx.lastReadFrame,
    'renderQueueSync[1] must be released to the last frame update() consumed',
  );
});

test('B-01: release happens on the normal (GPU available) path too', { concurrency: false }, () => {
  const sync = makeSync();
  Atomics.store(sync, 0, 1);
  const ctx = makeContext({ sync, gpuLive: true });
  // Stub the draw passes so update() reaches its finally without a GPU.
  ctx.ensureCameraBeforeFirstFrame = () => {};
  ctx.updateCameraTransform = () => {};
  ctx.particleLayers = { update() {} };
  ctx.syncLayerAlphaFromSharedState = () => {};
  ctx.syncLayerPresentationFromSharedState = () => {};
  ctx.shouldDrawFrameLockedPasses = () => false;
  ctx.applyLayerVisibility = () => {};
  ctx.presentStage = () => {};

  update(ctx);

  assert.equal(ctx.lastReadFrame, 1, 'frame 1 should have been consumed');
  assert.equal(Atomics.load(sync, 1), 1, 'the consumed frame must be released');
});

test('B-01: nothing is released when no frame is ready', { concurrency: false }, () => {
  const sync = makeSync();
  Atomics.store(sync, 0, 0); // nothing published
  const ctx = makeContext({ sync, gpuLive: false });

  update(ctx);

  assert.equal(ctx.lastReadFrame, 0);
  assert.equal(Atomics.load(sync, 1), 0, 'must not release a frame that was never consumed');
});

test('B-01: not presenting releases immediately inside consumeNextRenderQueue', { concurrency: false }, () => {
  const sync = makeSync();
  Atomics.store(sync, 0, 1);
  // gpuLive must be true here: after the B-01 fix an unavailable GPU returns
  // before the consume, so the not-presenting branch is only reachable with a
  // live GPU.
  const ctx = makeContext({ sync, gpuLive: true, presenting: false });
  ctx.ensureCameraBeforeFirstFrame = () => {};
  ctx.updateCameraTransform = () => {};
  ctx.particleLayers = { update() {} };
  ctx.syncLayerAlphaFromSharedState = () => {};
  ctx.syncLayerPresentationFromSharedState = () => {};
  ctx.shouldDrawFrameLockedPasses = () => false;
  ctx.applyLayerVisibility = () => {};
  ctx.presentStage = () => {};

  update(ctx);

  assert.equal(ctx.lastReadFrame, 1, 'frame 1 should have been consumed');
  assert.equal(Atomics.load(sync, 1), 1, 'the non-presenting path stores the release directly');
});

test('B-01: an unavailable GPU takes no queue at all', { concurrency: false }, () => {
  const sync = makeSync();
  Atomics.store(sync, 0, 1);
  const ctx = makeContext({ sync, gpuLive: false });

  update(ctx);

  assert.equal(ctx.lastReadFrame, 0, 'no queue is consumed while the GPU is unavailable');
  assert.equal(Atomics.load(sync, 1), 0, 'and so nothing is released or stranded');
  assert.equal(ctx._deferredRenderQueueRelease, 0, 'no frame is held');
});

test('B-01: catch-up after an outage walks forward one frame at a time', { concurrency: false }, () => {
  const sync = makeSync();
  Atomics.store(sync, 0, 1);
  const ctx = makeContext({ sync, gpuLive: true });
  const drawStubs = () => {
    ctx.ensureCameraBeforeFirstFrame = () => {};
    ctx.updateCameraTransform = () => {};
    ctx.particleLayers = { update() {} };
    ctx.syncLayerAlphaFromSharedState = () => {};
    ctx.syncLayerPresentationFromSharedState = () => {};
    ctx.shouldDrawFrameLockedPasses = () => false;
    ctx.applyLayerVisibility = () => {};
    ctx.presentStage = () => {};
  };
  drawStubs();

  // Normal frame: consume 1.
  update(ctx);
  assert.equal(ctx.lastReadFrame, 1);

  // GPU drops. pre-render manages to publish 2 and 3 before it sees the lag.
  ctx._gpuLive = () => false;
  Atomics.store(sync, 0, 3);
  update(ctx);
  assert.equal(ctx.lastReadFrame, 1, 'no queue taken during the outage');
  assert.equal(Atomics.load(sync, 1), 1, 'nothing stranded during the outage');

  // GPU returns. Backpressure must walk us forward one frame at a time.
  ctx._gpuLive = () => true;
  update(ctx);
  assert.equal(ctx.lastReadFrame, 2, 'backpressure clamps the catch-up to one frame');
  assert.equal(Atomics.load(sync, 1), 2, 'and that frame is released');

  update(ctx);
  assert.equal(ctx.lastReadFrame, 3, 'the next frame follows on the next tick');
  assert.equal(Atomics.load(sync, 1), 3);
});

// E-97. A fake WebGL2 context whose fences stay unsignaled until the test says so.
function busyGl() {
  return {
    SYNC_STATUS: 0x9114,
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
    fences: [],
    fenceSync() {
      const f = { done: false };
      this.fences.push(f);
      return f;
    },
    getSyncParameter(f) {
      return f.done ? 0x9119 : 0x9118;
    },
    deleteSync() {},
  };
}

function drawableContext(sync) {
  const ctx = makeContext({ sync, gpuLive: true });
  ctx.ensureCameraBeforeFirstFrame = () => {};
  ctx.updateCameraTransform = () => {};
  ctx.particleLayers = { update() {} };
  ctx.syncLayerAlphaFromSharedState = () => {};
  ctx.syncLayerPresentationFromSharedState = () => {};
  ctx.shouldDrawFrameLockedPasses = () => false;
  ctx.applyLayerVisibility = () => {};
  ctx.presents = 0;
  ctx.presentStage = () => { ctx.presents++; };
  return ctx;
}

test('E-97: a paced tick takes no queue and strands nothing; the next free tick takes it', { concurrency: false }, () => {
  const sync = makeSync();
  const ctx = drawableContext(sync);
  const gl = busyGl();
  ctx._framePacer.bindGl(gl);

  for (let f = 1; f <= 3; f++) {
    Atomics.store(sync, 0, f);
    update(ctx);
  }
  assert.equal(ctx.presents, 3, 'three frames in flight (E-675)');
  assert.equal(ctx.lastReadFrame, 3);

  Atomics.store(sync, 0, 4);
  update(ctx); // frame 1 still on the GPU
  assert.equal(ctx._pacedTick, true);
  assert.equal(ctx.presents, 3, 'nothing submitted');
  assert.equal(ctx.lastReadFrame, 3, 'queue 4 is not taken');
  assert.equal(Atomics.load(sync, 1), 3, 'and nothing is held');
  assert.equal(ctx._deferredRenderQueueRelease, 0);

  gl.fences[0].done = true;
  update(ctx);
  assert.equal(ctx._pacedTick, false);
  assert.equal(ctx.presents, 4);
  assert.equal(ctx.lastReadFrame, 4);
  assert.equal(Atomics.load(sync, 1), 4);
});

test('E-97: a lockstep step draws while the GPU is busy', { concurrency: false }, () => {
  const sync = makeSync();
  const ctx = drawableContext(sync);
  ctx._framePacer.bindGl(busyGl());
  for (let f = 1; f <= 4; f++) {
    Atomics.store(sync, 0, f);
    ctx._injectedDeltaTime = 16.67;
    update(ctx);
  }
  assert.equal(ctx.presents, 4);
  assert.equal(ctx.lastReadFrame, 4);
});

test('E-97: a paced tick publishes no stats', { concurrency: false }, () => {
  const r = globalThis.pixiRenderer;
  const stats = new Float32Array(64).fill(-1);
  const prevStats = r.stats;
  r.stats = stats;
  try {
    r._pacedTick = true;
    r.reportFPS();
    assert.ok(stats.every((v) => v === -1), 'a paced tick wrote a stat');
  } finally {
    r._pacedTick = false;
    r.stats = prevStats;
  }
});

/**
 * DX-GPUDECALS: the decals are drawn after the queue is taken, the camera placed and the particle layers read (their
 * calls are what the landings read), in this order: the ring drained, the landings, the page table, the pages' stamps,
 * a save's readback; and the margin's page after the present. A scene without decals runs none of it.
 */
function decalOrderContext({ webgpu, decals }) {
  const sync = makeSync();
  Atomics.store(sync, 0, 1);
  const ctx = makeContext({ sync, gpuLive: true });
  const order = [];
  ctx._useWebGpu = webgpu;
  ctx.decalsEnabled = decals;
  ctx._drawDecals = PixiRenderer.prototype._drawDecals;
  ctx.decalStamps = { drain() { order.push('drain'); } };
  ctx.decalLandings = { update(clock) { order.push(clock === ctx.particleLayers._clock ? 'landings' : 'landings-other-clock'); } };
  ctx.decalPages = {
    flush() { order.push('flush'); },
    renderStamps() { order.push('stamps'); },
    poll() { order.push('poll'); },
    afterPresent() { order.push('margin'); },
  };
  ctx.pixiApp = { renderer: { gl: { flush() { order.push('gl-flush'); } } } };
  ctx._setReadBuffer = () => { order.push('queue'); };
  ctx.ensureCameraBeforeFirstFrame = () => {};
  ctx.updateCameraTransform = () => { order.push('camera'); };
  ctx.particleLayers = { _clock: new Float64Array(1), update() { order.push('particles'); } };
  ctx.syncLayerAlphaFromSharedState = () => {};
  ctx.syncLayerPresentationFromSharedState = () => {};
  ctx.shouldDrawFrameLockedPasses = () => false;
  ctx.applyLayerVisibility = () => {};
  ctx.presentStage = () => { order.push('present'); };
  return { ctx, order };
}

const DECAL_FRAME = ['queue', 'camera', 'particles', 'drain', 'landings', 'flush', 'stamps', 'poll', 'present', 'margin'];

test('DX-GPUDECALS: a frame draws its decals after the queue, the camera and the particles (WebGL)', { concurrency: false }, () => {
  const { ctx, order } = decalOrderContext({ webgpu: false, decals: true });
  update(ctx);
  assert.deepEqual(order, DECAL_FRAME);
  assert.equal(Atomics.load(ctx.renderQueueSync, 1), 1, 'the frame is still released');
});

test('DX-GPUDECALS: the same order on WebGPU, and none of it without decals', { concurrency: false }, () => {
  const gpu = decalOrderContext({ webgpu: true, decals: true });
  update(gpu.ctx);
  assert.deepEqual(gpu.order, DECAL_FRAME);
  const off = decalOrderContext({ webgpu: false, decals: false });
  update(off.ctx);
  assert.deepEqual(off.order, ['queue', 'camera', 'particles', 'present']);
});

// LW-6, LW-7: Pixi holds the light slot only while it reads it. Before its wait for the queue (the real
// _lightBeforeQueue, the real lightTick, the real _takeLightSlot and _giveLightSlotBack on the light slots' state word)
// it takes the newest slot whose rows are no newer than the frame after the last one drawn, plans the lamps' tiles, draws
// the maps and gives it back; then it packs the light data. After the queue, maps it did not draw are drawn after the
// sprites from the slot taken then (given back right after them); maps drawn around a camera the frame left are drawn
// again from the copy kept of it, without a take. A frame that throws gives back what it holds.
async function lightFrameContext({ rowsFrame, rowsBefore = 0, cameraX = 0, queueFrame = 5, backpressure = true }) {
  const lightSlots = await import('../../src/render/lightSlots.js');
  const { PixiLightTick } = await import('../../src/render/pixi/lightTick.js');
  const { ctx, order } = decalOrderContext({ webgpu: false, decals: false });
  // Queue frame 5 comes (or `queueFrame`, the newest published, taken whole without backpressure); 4 was the last drawn.
  ctx.lastReadFrame = 4;
  ctx._queueBackpressure = backpressure;
  Atomics.store(ctx.renderQueueSync, 0, queueFrame);
  ctx.renderQueueCamera = Float32Array.of(1, cameraX, 0, 0);
  ctx._cameraInitialized = true;
  ctx.canvasWidth = 800;
  ctx.canvasHeight = 600;
  ctx._lightSlotViews = [lightSlots.emptyLightSlotViews(), lightSlots.emptyLightSlotViews()];
  ctx._lightEmpty = lightSlots.emptyLightSlotViews();
  ctx._lightKept = lightSlots.keptLightSlotViews();
  ctx._lightRead = ctx._lightEmpty;
  ctx._lightTaken = 0;
  ctx._lightRowsFrame = 0;
  ctx._lightRowsAge = 0;
  ctx._lightMapsSerial = -1;
  ctx._lightMapFrames = 0;
  ctx._lightRowsOld = 0;
  ctx._lightState = new Int32Array(lightSlots.LIGHT_STATE_WORDS);
  // The lighting worker published a pack made from queue frame `rowsFrame`, and one from `rowsBefore` before it.
  for (const rows of rowsBefore > 0 ? [rowsBefore, rowsFrame] : [rowsFrame]) {
    const written = lightSlots.lightSlotToWrite(ctx._lightState, 0);
    ctx._lightSlotViews[written].header[lightSlots.LIGHT_HDR_FRAME] = rows;
    lightSlots.lightSlotPublish(ctx._lightState, 0, written);
  }
  const held = () => (Atomics.load(ctx._lightState, 0) >> 1) & 3;
  ctx._takeLightSlot = function takeLightSlot(newest) {
    const fits = PixiRenderer.prototype._takeLightSlot.call(this, newest);
    order.push(held() !== 0 ? 'take' : 'take-nothing');
    return fits;
  };
  ctx._giveLightSlotBack = function giveLightSlotBack() {
    const had = this._lightTaken !== 0;
    PixiRenderer.prototype._giveLightSlotBack.call(this);
    if (had) order.push(held() === 0 ? 'give' : 'give-kept');
  };
  ctx._lightBeforeQueue = PixiRenderer.prototype._lightBeforeQueue;
  ctx.shouldDrawFrameLockedPasses = () => true;
  ctx.syncLayerResolutionFromSharedState = () => {};
  ctx.uploadTextureLookupIfNeeded = () => {};
  ctx._facesUsed = true;
  ctx.lightingEnabled = true;
  ctx.shadowsEnabled = true;
  ctx._lampMapOn = true;
  ctx.shadowMaps = { drawsEarly: () => true };
  ctx.lampMap = { readTiles() { order.push(held() !== 0 ? 'tiles' : 'tiles-from-copy'); } };
  ctx.lighting = {
    lightingShader: {},
    lightingRT: null,
    lightPrepared: false,
    prepareLightEarly() {
      this.lightPrepared = true;
      order.push('prepare');
    },
    drawFrameLights(light, maps, prepared) {
      order.push(prepared ? 'lights-prepared' : maps ? 'lights+tiles' : 'lights');
      if (maps) ctx.lampMap.readTiles();
    },
    renderLightingToTexture() { order.push('light'); },
  };
  ctx.lightTick = new PixiLightTick(ctx);
  ctx.drawFrameSprites = () => order.push('sprites');
  ctx.drawFrameShadows = (drawMaps, early, again) => {
    const what = !drawMaps ? 'maps-stand' : early ? 'maps-early' : again ? 'maps-again' : 'maps';
    order.push(drawMaps && !again && held() === 0 ? `${what}-unheld` : what);
  };
  ctx.drawFrameCustomLayers = () => {};
  ctx.glowLayer = { draw() {} };
  withRealMethods(ctx);
  const realRelease = ctx.releaseRenderQueueIfHeld;
  ctx.releaseRenderQueueIfHeld = function release() {
    order.push('release-queue');
    return realRelease.call(this);
  };
  return { ctx, order, held };
}

test('LW-7: rows no newer than the last frame drawn: the maps drawn and the slot given back before the queue wait', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 3 });
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'take', 'tiles', 'maps-early', 'give', 'prepare',
    'queue', 'camera', 'particles', 'lights-prepared', 'sprites', 'maps-stand', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
  assert.equal(ctx._lightTaken, 0);
  assert.equal(ctx._lightRowsAge, 2, 'rows from queue frame 3 drawn with frame 5');
  assert.equal(ctx._lightMapFrames, 1);
  assert.equal(ctx.lightTick.mapsLate, 0);
});

test('LW-8: rows from the frame after the last one drawn: the maps drawn before the queue wait too (that frame is out)', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 5 });
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'take', 'tiles', 'maps-early', 'give', 'prepare',
    'queue', 'camera', 'particles', 'lights-prepared', 'sprites', 'maps-stand', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
  assert.equal(ctx._lightRowsAge, 0, 'rows from queue frame 5 drawn with frame 5');
  assert.equal(ctx.lightTick.mapsLate, 0);
});

test('LW-7, LW-8: rows newer than the frame after the last one drawn wait for the queue: taken again with a queue that brings them, the maps after the sprites, given back after them', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 6, queueFrame: 6, backpressure: false });
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'take-nothing',
    'queue', 'camera', 'particles', 'take', 'lights+tiles', 'tiles', 'sprites', 'maps', 'give', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
  assert.equal(ctx._lightRowsAge, 0);
  assert.equal(ctx.lightTick.mapsLate, 1, 'counted');
});

test('LW-7: rows newer than the frame drawn even after the queue: the maps stand, the next frame draws both', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 6 });
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'take-nothing',
    'queue', 'camera', 'particles', 'take-nothing', 'lights', 'sprites', 'maps-stand', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
  assert.equal(ctx._lightMapFrames, 0, 'no maps drawn from a slot');
  assert.equal(ctx.lightTick.forced, true, 'the next frame draws both');
});

test('N-726: rows newer than the frame drawn, as a renderer slower than pre-render always finds them: the maps from the pack before', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 6, rowsBefore: 5, queueFrame: 6 });
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'take', 'tiles', 'maps-early', 'give', 'prepare',
    'queue', 'camera', 'particles', 'lights-prepared', 'sprites', 'maps-stand', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
  assert.equal(ctx.lastReadFrame, 5);
  assert.equal(ctx._lightRowsAge, 0, 'the rows of the frame drawn');
  assert.equal(ctx._lightMapsSerial, 1, 'the first pack, not the newest');
  assert.equal(ctx._lightMapFrames, 1);
  assert.equal(ctx.lightTick.mapsLate, 0);
});

test('LW-7: a camera jump past the margin: the maps drawn again after the sprites from the copy kept of the slot, no take', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 4, cameraX: 100 });
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'take', 'tiles', 'maps-early', 'give', 'prepare',
    'queue', 'camera', 'particles', 'lights+tiles', 'tiles-from-copy', 'sprites', 'maps-again', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
  assert.equal(ctx._lightRead, ctx._lightKept, 'the copy');
  assert.equal(ctx.lightTick.mapsLate, 1);
});

test('LW-7: a frame that throws after a late take gives the slot back', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 6, queueFrame: 6, backpressure: false });
  ctx.drawFrameSprites = () => {
    order.push('sprites');
    throw new Error('a frame that throws');
  };
  assert.throws(() => PixiRenderer.prototype.update.call(ctx, 16.67, 1, false), /a frame that throws/);
  assert.deepEqual(order, ['take-nothing', 'queue', 'camera', 'particles', 'take', 'lights+tiles', 'tiles', 'sprites', 'give', 'release-queue']);
  assert.equal(held(), 0, 'nothing held after the frame');
  assert.equal(ctx._lightTaken, 0);
});

test('LW-7: a lockstep step does the light\'s work after the queue, as LW-6 did', { concurrency: false }, async () => {
  const { ctx, order, held } = await lightFrameContext({ rowsFrame: 5 });
  ctx._injectedDeltaTime = 16.67;
  PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
  assert.deepEqual(order, [
    'queue', 'camera', 'particles', 'take', 'lights+tiles', 'tiles', 'sprites', 'maps', 'give', 'light', 'present', 'release-queue',
  ]);
  assert.equal(held(), 0);
});

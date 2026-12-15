import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuFramePacer } from '../../src/render/gpuFramePacer.js';
import { FrameEncoder } from '../../src/render/webgpu/frameEncoder.js';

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
    // Unbound (no WebGPU renderer): its frame is a no-op, as on WebGL.
    _frameEncoder: new FrameEncoder(),
    _gpuLive: () => gpuLive,
    presentationIsActive() {
      return true;
    },
    _stopGpuClock() {},
    renderQuality: { frame() {} },
    rememberDeltaTime() {},
    _setReadBuffer() {},
    // LW-6: the light slot held for the frame (taken at its start, given back in its finally), counted.
    lightSlotsTaken: 0,
    lightSlotsGiven: 0,
    _takeLightSlot() {
      this.lightSlotsTaken++;
    },
    _giveLightSlotBack() {
      this.lightSlotsGiven++;
    },
    _latchPose() {},
    _notePosePublish() {},
  };
}

// The three methods under test come from the real prototype, not from a stub.
function withRealMethods(ctx) {
  const P = PixiRenderer.prototype;
  for (const name of ['consumeNextRenderQueue', 'releaseRenderQueueIfHeld', 'gpuIsAvailable']) {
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

  Atomics.store(sync, 0, 1);
  update(ctx);
  Atomics.store(sync, 0, 2);
  update(ctx);
  assert.equal(ctx.presents, 2, 'two frames in flight');
  assert.equal(ctx.lastReadFrame, 2);

  Atomics.store(sync, 0, 3);
  update(ctx); // frame 1 still on the GPU
  assert.equal(ctx._pacedTick, true);
  assert.equal(ctx.presents, 2, 'nothing submitted');
  assert.equal(ctx.lastReadFrame, 2, 'queue 3 is not taken');
  assert.equal(Atomics.load(sync, 1), 2, 'and nothing is held');
  assert.equal(ctx._deferredRenderQueueRelease, 0);

  gl.fences[0].done = true;
  update(ctx);
  assert.equal(ctx._pacedTick, false);
  assert.equal(ctx.presents, 3);
  assert.equal(ctx.lastReadFrame, 3);
  assert.equal(Atomics.load(sync, 1), 3);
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

// LW-6: Pixi holds the light slot it reads from the frame's start to its end: taken (the real _takeLightSlot: the newest
// the lighting worker published, lightSlotAcquire) right after the queue frame, kept through the lights, the maps and the
// present, and given back (_giveLightSlotBack) in the frame's finally, before the queue frame is; the worker writes the
// other slot meanwhile. A frame that throws gives it back too.
test('LW-6: the light slot is taken after the queue frame and given back after the maps and the present', { concurrency: false }, async () => {
  const { LIGHT_HDR_FRAME, LIGHT_HEADER_INTS, LIGHT_STATE_WORDS, lightSlotPublish, lightSlotToWrite } =
    await import('../../src/render/lightSlots.js');
  for (const throws of [false, true]) {
    const { ctx, order } = decalOrderContext({ webgpu: false, decals: false });
    const slot = () => ({ header: new Int32Array(LIGHT_HEADER_INTS) });
    ctx._lightSlotViews = [slot(), slot()];
    ctx._lightEmpty = slot();
    ctx._lightRead = ctx._lightEmpty;
    ctx._lightTaken = 0;
    ctx._lightRowsAge = 0;
    ctx._lightState = new Int32Array(LIGHT_STATE_WORDS);
    // The lighting worker published queue frame 1's pack into its first slot.
    const written = lightSlotToWrite(ctx._lightState, 0);
    ctx._lightSlotViews[written].header[LIGHT_HDR_FRAME] = 1;
    lightSlotPublish(ctx._lightState, 0, written);
    const held = () => (Atomics.load(ctx._lightState, 0) >> 1) & 3;
    ctx._takeLightSlot = function takeLightSlot() {
      PixiRenderer.prototype._takeLightSlot.call(this);
      order.push(held() !== 0 ? 'take' : 'take-nothing');
    };
    ctx._giveLightSlotBack = function giveLightSlotBack() {
      PixiRenderer.prototype._giveLightSlotBack.call(this);
      order.push(held() === 0 ? 'give' : 'give-kept');
    };
    ctx.lightSlotsTaken = 0;
    ctx.lightSlotsGiven = 0;
    const realRelease = ctx.releaseRenderQueueIfHeld;
    ctx.shouldDrawFrameLockedPasses = () => true;
    ctx.syncLayerResolutionFromSharedState = () => {};
    ctx.uploadTextureLookupIfNeeded = () => {};
    ctx._facesUsed = true;
    ctx.lightingEnabled = true;
    ctx.lightTick = { drawLight: true, drawMaps: true, begin() {} };
    ctx.lighting = {
      drawFrameLights() {
        order.push(ctx._lightRead === ctx._lightSlotViews[written] ? 'lights' : 'lights-other-slot');
      },
      renderLightingToTexture() { order.push('light'); },
    };
    ctx.drawFrameSprites = () => order.push('sprites');
    ctx.drawFrameShadows = () => {
      order.push('maps');
      if (throws) throw new Error('a frame that throws');
    };
    ctx.drawFrameCustomLayers = () => {};
    ctx.glowLayer = { draw() {} };
    withRealMethods(ctx);
    ctx.releaseRenderQueueIfHeld = function release() {
      order.push('release-queue');
      return realRelease === undefined ? PixiRenderer.prototype.releaseRenderQueueIfHeld.call(this) : realRelease.call(this);
    };
    if (throws) {
      assert.throws(() => PixiRenderer.prototype.update.call(ctx, 16.67, 1, false), /a frame that throws/);
      assert.deepEqual(order, ['queue', 'take', 'camera', 'particles', 'lights', 'sprites', 'maps', 'give', 'release-queue']);
    } else {
      PixiRenderer.prototype.update.call(ctx, 16.67, 1, false);
      assert.deepEqual(order, [
        'queue', 'take', 'camera', 'particles', 'lights', 'sprites', 'maps', 'light', 'present', 'give', 'release-queue',
      ]);
      assert.equal(ctx._lightRowsAge, 0, 'the rows are queue frame 1\'s, the frame drawn');
    }
    assert.equal(held(), 0, 'nothing held after the frame');
    assert.equal(ctx._lightTaken, 0);
  }
});

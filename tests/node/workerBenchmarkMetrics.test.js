import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createStatsWriter,
  createMultiWorkerStatsWriter,
  PHYSICS_STATS,
  RENDERER_STATS,
  PARTICLE_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  WORKER_DISPLAY_CONFIG,
  computeRestMs,
} from '../../src/util/workersUtils.js';
import {
  getWorkerFrameRateLayout,
  createWorkerBenchmarkReader,
  summarizeWorkerBenchmarkWindow,
  readWorkerStatsFields,
} from '../bench/workerBenchmarkMetrics.js';

function createBenchmarkSceneStub() {
  const scene = {
    constructor: { name: 'BenchmarkSceneStub' },
    config: {
      spatial: { numberOfSpatialWorkers: 2 },
      logic: { numberOfLogicWorkers: 2 },
    },
    numberOfLogicWorkers: 2,
    buffers: {
      physicsStats: new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE),
      rendererStats: new SharedArrayBuffer(RENDERER_STATS.BUFFER_SIZE),
      particleStats: new SharedArrayBuffer(PARTICLE_STATS.BUFFER_SIZE),
      preRenderStats: new SharedArrayBuffer(PRE_RENDER_STATS.BUFFER_SIZE),
      spatialStats: new SharedArrayBuffer(SPATIAL_STATS.BUFFER_SIZE_PER_WORKER * 2),
      logicStats: new SharedArrayBuffer(LOGIC_STATS.BUFFER_SIZE_PER_WORKER * 2),
    },
    views: {
      frameRate: new Float32Array(new SharedArrayBuffer(16 * 8 * 4)),
    },
    mainFrameNumber: 0,
    mainFPS: 0,
  };

  scene.writers = {
    physics: createStatsWriter(scene.buffers.physicsStats, PHYSICS_STATS),
    renderer: createStatsWriter(scene.buffers.rendererStats, RENDERER_STATS),
    particle: createStatsWriter(scene.buffers.particleStats, PARTICLE_STATS),
    preRender: createStatsWriter(scene.buffers.preRenderStats, PRE_RENDER_STATS),
    spatial0: createMultiWorkerStatsWriter(scene.buffers.spatialStats, SPATIAL_STATS, 0),
    spatial1: createMultiWorkerStatsWriter(scene.buffers.spatialStats, SPATIAL_STATS, 1),
    logic0: createMultiWorkerStatsWriter(scene.buffers.logicStats, LOGIC_STATS, 0),
    logic1: createMultiWorkerStatsWriter(scene.buffers.logicStats, LOGIC_STATS, 1),
  };

  return scene;
}

test('worker frame-rate layout stays contiguous across all active workers', () => {
  assert.deepEqual(getWorkerFrameRateLayout({ spatialWorkerCount: 2, logicWorkerCount: 2 }), [
    { id: 'spatial0', type: 'spatial', workerIndex: 0, frameRateIndex: 0 },
    { id: 'spatial1', type: 'spatial', workerIndex: 1, frameRateIndex: 1 },
    { id: 'physics', type: 'physics', workerIndex: 0, frameRateIndex: 2 },
    { id: 'renderer', type: 'renderer', workerIndex: 0, frameRateIndex: 3 },
    { id: 'particle', type: 'particle', workerIndex: 0, frameRateIndex: 4 },
    { id: 'logic0', type: 'logic', workerIndex: 0, frameRateIndex: 5 },
    { id: 'logic1', type: 'logic', workerIndex: 1, frameRateIndex: 6 },
    { id: 'preRender', type: 'preRender', workerIndex: 0, frameRateIndex: 7 },
  ]);
});

test('worker benchmark reader summarizes average FPS from sampled worker snapshots', () => {
  const scene = createBenchmarkSceneStub();
  const reader = createWorkerBenchmarkReader(scene);

  scene.mainFrameNumber = 100;
  scene.mainFPS = 58;

  scene.writers.spatial0[SPATIAL_STATS.FPS] = 120;
  scene.writers.logic1[LOGIC_STATS.FPS] = 90;
  scene.writers.preRender[PRE_RENDER_STATS.FPS] = 75;

  const startSnapshot = reader.snapshot(1000);

  scene.mainFPS = 62;
  scene.writers.spatial0[SPATIAL_STATS.FPS] = 140;
  scene.writers.logic1[LOGIC_STATS.FPS] = 100;
  scene.writers.preRender[PRE_RENDER_STATS.FPS] = 85;
  const midSnapshot = reader.snapshot(4000);

  scene.mainFrameNumber = 460;
  scene.mainFPS = 61;

  scene.writers.spatial0[SPATIAL_STATS.FPS] = 122;
  scene.writers.logic1[LOGIC_STATS.FPS] = 95;
  scene.writers.preRender[PRE_RENDER_STATS.FPS] = 80;

  const endSnapshot = reader.snapshot(7000);
  const summary = summarizeWorkerBenchmarkWindow(startSnapshot, endSnapshot, {
    sampleSnapshots: [midSnapshot],
  });

  assert.equal(summary.sceneName, 'BenchmarkSceneStub');
  assert.equal(summary.measurementDurationMs, 6000);
  assert.equal(summary.mainThread.frameDelta, 360);
  assert.equal(summary.mainThread.averageFPS, 61.5);

  const spatial0 = summary.workers.find((worker) => worker.id === 'spatial0');
  const logic1 = summary.workers.find((worker) => worker.id === 'logic1');
  const preRender = summary.workers.find((worker) => worker.id === 'preRender');

  assert.equal(spatial0.averageFPS, 131);
  assert.equal(logic1.averageFPS, 97.5);
  assert.equal(preRender.averageFPS, 82.5);
  assert.equal(spatial0.sampleCount, 2);
  assert.equal(summary.workersByType.logic.length, 2);
});

test('readWorkerStatsFields skips schema stride metadata keys', () => {
  const buf = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const view = createStatsWriter(buf, PHYSICS_STATS);
  view[PHYSICS_STATS.FPS] = 55;
  view[PHYSICS_STATS.BODY_COUNT] = 12345;
  view[PHYSICS_STATS.BOX2D_MS] = 6.25;
  view[PHYSICS_STATS.CONTACT_DROPPED] = 7;
  const fields = readWorkerStatsFields(view, PHYSICS_STATS);
  assert.equal(fields.FPS, 55);
  assert.equal(fields.BODY_COUNT, 12345);
  assert.equal(fields.BOX2D_MS, 6.25);
  assert.equal(fields.CONTACT_DROPPED, 7);
  assert.equal('STRIDE_FLOATS' in fields, false);
});

test('PHYSICS_STATS.LIQUIDFUN_MS slot + display row', () => {
  assert.equal(PHYSICS_STATS.LIQUIDFUN_MS, 36);
  const buf = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const view = createStatsWriter(buf, PHYSICS_STATS);
  view[PHYSICS_STATS.LIQUIDFUN_MS] = 4.5;
  const fields = readWorkerStatsFields(view, PHYSICS_STATS);
  assert.equal(fields.LIQUIDFUN_MS, 4.5);
  const physicsRows = WORKER_DISPLAY_CONFIG.physics.stats;
  assert.ok(physicsRows.some((r) => r.key === 'LIQUIDFUN_MS'));
});

test('PHYSICS_STATS LF pass slots 37-44 stay inside stride 51', () => {
  assert.equal(PHYSICS_STATS.LF_PASS_GRID_MS, 37);
  assert.equal(PHYSICS_STATS.LF_PASS_REST_MS, 44);
  // E-01 took 47 (WAIT_MS) and 48 (IDLE_MS), so the stride moved 48 -> 49;
  // E-56 took 49 (QUERY_WAKE_MS), 49 -> 50; BM-3 took 50 (MEMORY_PEAK_KB), 50 -> 51.
  assert.equal(PHYSICS_STATS.WAIT_MS, 47);
  assert.equal(PHYSICS_STATS.IDLE_MS, 48);
  assert.equal(PHYSICS_STATS.QUERY_WAKE_MS, 49);
  assert.equal(PHYSICS_STATS.MEMORY_PEAK_KB, 50);
  assert.equal(PHYSICS_STATS.STRIDE_FLOATS, 51);
  const physicsRows = WORKER_DISPLAY_CONFIG.physics.stats;
  assert.ok(physicsRows.some((r) => r.key === 'LF_PASS_FIND_CONTACTS_MS'));
});

test('GPU row is counts only, so Rest has no step to partition', () => {
  const gpu = WORKER_DISPLAY_CONFIG.gpu;
  assert.equal(gpu.stats.some((r) => r.key === 'MSG_MS'), false);
  assert.equal(gpu.stats.some((r) => r.key === 'SHADOWS_MS'), false);
  assert.equal(gpu.stats.some((r) => r.key === 'GPU_CUSTOM_MS'), false);
  const view = new Float32Array(RENDERER_STATS.STRIDE_FLOATS);
  view[RENDERER_STATS.GPU_STEP_MS] = 10;
  assert.equal(computeRestMs(gpu, view, RENDERER_STATS), 0);
});

test('physics Rest ignores nested LF passes', () => {
  // BOX2D_MS wraps world.step, and LiquidFun steps inside step_world, so
  // LIQUIDFUN_MS and its passes are all inside BOX2D_MS (review M3).
  const view = new Float32Array(PHYSICS_STATS.STRIDE_FLOATS);
  view[PHYSICS_STATS.STEP_MS] = 10;
  view[PHYSICS_STATS.BOX2D_MS] = 4;
  view[PHYSICS_STATS.LIQUIDFUN_MS] = 3;
  view[PHYSICS_STATS.LF_PASS_GRID_MS] = 2;
  assert.equal(computeRestMs(WORKER_DISPLAY_CONFIG.physics, view, PHYSICS_STATS), 6);
});

test('summarizeWorkerBenchmarkWindow averages stats fields across samples', () => {
  const scene = createBenchmarkSceneStub();
  const reader = createWorkerBenchmarkReader(scene);

  scene.writers.physics[PHYSICS_STATS.BODY_COUNT] = 1000;
  scene.writers.physics[PHYSICS_STATS.STEP_MS] = 1;
  const startSnapshot = reader.snapshot(0);

  scene.writers.physics[PHYSICS_STATS.BODY_COUNT] = 2000;
  scene.writers.physics[PHYSICS_STATS.STEP_MS] = 4;
  const midSnapshot = reader.snapshot(1);

  scene.writers.physics[PHYSICS_STATS.BODY_COUNT] = 4000;
  scene.writers.physics[PHYSICS_STATS.STEP_MS] = 8;
  const endSnapshot = reader.snapshot(2);

  const summary = summarizeWorkerBenchmarkWindow(startSnapshot, endSnapshot, {
    sampleSnapshots: [midSnapshot],
  });

  const physics = summary.workers.find((w) => w.id === 'physics');
  assert.ok(physics.statsEnd);
  assert.equal(physics.statsEnd.BODY_COUNT, 4000);
  assert.equal(physics.statsEnd.STEP_MS, 8);
  assert.ok(physics.statsSamplesAverage);
  assert.equal(physics.statsSamplesAverage.BODY_COUNT, 3000);
  assert.equal(physics.statsSamplesAverage.STEP_MS, 6);
});

test('with the frame totals, each worker and the main thread get an exact window between the two ends', async () => {
  const frameTotals = await import('../../src/util/frameTotals.js');
  const { frameClockSlot } = await import('../../src/util/frameClock.js');
  const scene = createBenchmarkSceneStub();
  scene.buffers.frameTotals = frameTotals.createFrameTotalsBuffer();
  const view = frameTotals.bindFrameTotals(scene.buffers.frameTotals);
  const reader = createWorkerBenchmarkReader(scene, { frameTotals });
  assert.equal(typeof reader.totalsWindow, 'function');
  // Warm-up, outside the window.
  frameTotals.addFrame(view, frameClockSlot('logic', 1), 40, 0, 0);
  const start = reader.snapshot(1000, { totals: true });
  for (let i = 0; i < 300; i++) {
    frameTotals.addFrame(view, frameClockSlot('logic', 1), i % 2 ? 4 : 6, 1, 0);
    frameTotals.addFrame(view, frameClockSlot('physics'), 7, 0, 0.5);
    frameTotals.addFrame(view, frameClockSlot('main'), 1.25, 0, 0);
  }
  scene.mainFrameNumber = 300;
  const mid = reader.snapshot(3500);
  assert.equal(mid.workers[0].totals, null, 'samples do not copy the totals');
  const end = reader.snapshot(6000, { totals: true });
  const summary = summarizeWorkerBenchmarkWindow(start, end, { sampleSnapshots: [mid], totalsWindow: reader.totalsWindow });
  const logic1 = summary.workers.find((w) => w.id === 'logic1');
  assert.equal(logic1.exact.frames, 300);
  assert.equal(logic1.exact.stepMs, 5);
  assert.equal(logic1.exact.workMs, 4);
  const physics = summary.workers.find((w) => w.id === 'physics');
  assert.equal(physics.exact.extraMs, 0.5);
  // A worker that published nothing in the window has no exact window, rather than a zero.
  assert.equal(summary.workers.find((w) => w.id === 'spatial0').exact, null);
  assert.equal(summary.mainThread.exactFPS, 60);
  assert.equal(summary.mainThread.exact.stepMs, 1.25);
});

test('without the totals module the reader stays sampled', () => {
  const scene = createBenchmarkSceneStub();
  const reader = createWorkerBenchmarkReader(scene);
  assert.equal(reader.totalsWindow, null);
  const a = reader.snapshot(0, { totals: true });
  const b = reader.snapshot(1000, { totals: true });
  const summary = summarizeWorkerBenchmarkWindow(a, b, { totalsWindow: reader.totalsWindow });
  assert.ok(summary.workers.every((w) => w.exact === null));
  assert.equal(summary.mainThread.exactFPS, null);
});

// LW-5: the lighting worker's row follows pre-render's and the custom workers' (frameRateData's order); a scene without
// the worker has no row, and its reader reads the worker's own stats block.
test('the lighting worker\'s row follows the custom workers\', and only a scene with it has one', async () => {
  const { LIGHTING_STATS } = await import('../../src/util/workersUtils.js');
  const layout = getWorkerFrameRateLayout({ spatialWorkerCount: 1, logicWorkerCount: 1, customWorkerCount: 2, lightingWorker: true });
  // spatial0 0, physics 1, renderer 2, particle 3, logic0 4, preRender 5, two custom copies 6 and 7.
  assert.deepEqual(layout.at(-1), { id: 'lighting', type: 'lighting', workerIndex: 0, frameRateIndex: 8 });
  assert.equal(getWorkerFrameRateLayout({ spatialWorkerCount: 1, logicWorkerCount: 1 }).some((e) => e.type === 'lighting'), false);

  const scene = createBenchmarkSceneStub();
  assert.equal(createWorkerBenchmarkReader(scene).workerLayout.some((e) => e.type === 'lighting'), false);
  scene.buffers.lightingStats = new SharedArrayBuffer(LIGHTING_STATS.BUFFER_SIZE);
  const lighting = createStatsWriter(scene.buffers.lightingStats, LIGHTING_STATS);
  lighting[LIGHTING_STATS.FPS] = 60;
  lighting[LIGHTING_STATS.STEP_MS] = 1.5;
  const row = createWorkerBenchmarkReader(scene).snapshot(0).workers.find((w) => w.type === 'lighting');
  assert.equal(row.id, 'lighting');
  // The stub's two spatial and two logic workers: pre-render at 7, no custom copy, the lighting worker at 8.
  assert.equal(row.frameRateIndex, 8);
  assert.equal(row.currentFPS, 60);
  assert.equal(row.stats.STEP_MS, 1.5);
});

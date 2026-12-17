import test from 'node:test';
import assert from 'node:assert/strict';

import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { weedjsPostFunctions } from '../helpers/weedjsPostFunctions.mjs';
import { DecorationPool } from '../../src/core/decorationPool.js';
import {
  LOGIC_STATS,
  MISC_STATS,
  PHYSICS_STATS as PS,
  PRE_RENDER_STATS,
  SPATIAL_STATS,
} from '../../src/util/workersUtils.js';

// The load keys of the A/B gate (the counts that say both sides ran the same scene) are published with the detailed
// stats off: the protocol's deciding pairs run with them off, and a key written only behind the gate reads 0 there.

/**
 * weedjsPost.js's stats write as shipped, on a world of 7 bodies, 5 awake, 3 moved and 2 MB of heap; `reads` counts
 * what it asks Box2D for. HEAP_READ_STEPS is 5 here (N-71: mallinfo every that many writes).
 */
function physicsStats(collectDetailedStats) {
  const reads = { heap: 0, awake: 0, moved: 0 };
  const env = {
    PS,
    statsF32: new Float32Array(PS.STRIDE_FLOATS).fill(-1),
    collectDetailedStats,
    denseCount: 7,
    world: {
      worldId: 1,
      _getAwakeBodyCount: () => (reads.awake++, 5),
      getJointCount: () => 2,
    },
    Box2dMovedBodies: { getMovedBodiesViews: () => (reads.moved++, { count: 3 }) },
    weedjsHeapBytesUsed: () => (reads.heap++, 2048 * 1024),
    weedjsMemoryPeakBytes: null,
    HEAP_READ_STEPS: 5,
    stepsUntilHeapRead: 0,
    heapUsedKb: 0,
    heapHighWaterKb: 0,
    memoryWarnKb: 0,
    memoryWarned: false,
    warnLostEventsOnce() {},
    lastBodySyncVisited: 0,
    readBox2dCommandRingOverflow: () => 0,
    cmdI32: null,
    EVENT_HEADER: {},
    contactRingI32: null,
    jointViews: null,
  };
  const { writePhysicsStats } = weedjsPostFunctions(['writePhysicsStats'], env);
  return { env, reads, stats: env.statsF32, writePhysicsStats };
}

test('a lean physics step (detailed stats off) publishes BODY_COUNT, AWAKE_COUNT, BODY_MOVED_COUNT and HEAP_USED_KB', () => {
  const p = physicsStats(false);
  const calls = [];
  Object.assign(p.env, { latencyI32: null, hostEntityCount: 7, hostSubSteps: 4, hostDt: 0, hostSteps: 1 });
  // The step as shipped, its other parts stand-ins that note their call; its stats write the real one.
  const { weedjsDoStep } = weedjsPostFunctions(['weedjsDoStep', 'doStep'], p.env, calls);
  p.env.writePhysicsStats = (...args) => {
    calls.push('writePhysicsStats');
    p.writePhysicsStats(...args);
  };
  weedjsDoStep(1 / 60, 4, 1);
  assert.ok(calls.includes('stepWorld'), 'the world stepped');
  assert.equal(calls.at(-1), 'writePhysicsStats', 'the lean step ends with the stats write');
  assert.deepEqual(
    [p.stats[PS.BODY_COUNT], p.stats[PS.AWAKE_COUNT], p.stats[PS.BODY_MOVED_COUNT], p.stats[PS.HEAP_USED_KB]],
    [7, 5, 3, 2048],
  );
  assert.equal(p.stats[PS.JOINT_COUNT], -1, 'a detailed stat stays behind the gate');
  const detailed = physicsStats(true);
  detailed.writePhysicsStats(0, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.equal(detailed.stats[PS.JOINT_COUNT], 2, 'and is written with the detailed stats on');
  assert.equal(detailed.stats[PS.BODY_COUNT], 7);
});

test('physics reads mallinfo, the awake count and the moved list once per stats write (BM-4)', () => {
  // The detailed block used to read all three again after the always-on block had written them; mallinfo walks every
  // chunk under the heap lock.
  const p = physicsStats(true);
  p.writePhysicsStats(0, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.deepEqual(p.reads, { heap: 1, awake: 1, moved: 1 });
  // N-71: mallinfo only every HEAP_READ_STEPS writes, the last figure published in between.
  p.env.weedjsHeapBytesUsed = () => (p.reads.heap++, 4096 * 1024);
  for (let k = 1; k < 5; k++) {
    p.writePhysicsStats(0, 0, 0, 0, 0, 0, 0, 0, 0);
    assert.equal(p.stats[PS.HEAP_USED_KB], 2048, `write ${k + 1}: the last figure`);
  }
  assert.equal(p.reads.heap, 1);
  p.writePhysicsStats(0, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.equal(p.reads.heap, 2, 'read again on the sixth write');
  assert.equal(p.stats[PS.HEAP_USED_KB], 4096);
  assert.deepEqual([p.reads.awake, p.reads.moved], [6, 6]);
});

/** A copy of a loaded worker with zeroed stats, detailed stats off; `detail` a slot written only behind the gate. */
async function leanReport(file, key, schema, fields, detail) {
  const w = cloneWorker(await loadWorker(file, key));
  w.stats = new Float32Array(schema.STRIDE_FLOATS).fill(-1);
  w.collectDetailedStats = false;
  Object.assign(w, fields);
  w.reportFPS();
  assert.equal(w.stats[detail], -1, `${file}: a detailed stat stays behind the gate`);
  return w.stats;
}

test('misc writes ACTIVE_BULLETS and ACTIVE_DECORATIONS with the detailed stats off, and no decal stat', async () => {
  const saved = DecorationPool.activeDecorationsData;
  DecorationPool.activeDecorationsData = Int32Array.of(41);
  try {
    const stats = await leanReport('miscWorker.js', 'miscWorker', MISC_STATS, { activeBulletsData: Int32Array.of(12) }, MISC_STATS.ACTIVE_ENTITIES);
    assert.equal(stats[MISC_STATS.ACTIVE_BULLETS], 12);
    assert.equal(stats[MISC_STATS.ACTIVE_DECORATIONS], 41);
  } finally {
    DecorationPool.activeDecorationsData = saved;
  }
  // DX-GPUDECALS (decals drawn on the GPU): this worker stamps no decals, so it publishes none of the stamp stats the
  // renderer owns now.
  assert.deepEqual(Object.keys(MISC_STATS).filter((k) => /STAMPED|DECAL_/.test(k)), []);
});

test('preRender writes VISIBLE_ENTITIES with the detailed stats off', async () => {
  const stats = await leanReport('preRenderWorker.js', 'preRenderWorker', PRE_RENDER_STATS,
    { skippedFramesThisFrame: 0, visibleEntitiesCount: 321 }, PRE_RENDER_STATS.VISIBLE_PARTICLES);
  assert.equal(stats[PRE_RENDER_STATS.VISIBLE_ENTITIES], 321);
});

test('logic writes ENTITIES_PROCESSED with the detailed stats off', async () => {
  const stats = await leanReport('logicWorker.js', 'logicWorker', LOGIC_STATS, { entitiesProcessedThisFrame: 654 }, LOGIC_STATS.SYSTEMS_EXECUTED);
  assert.equal(stats[LOGIC_STATS.ENTITIES_PROCESSED], 654);
});

test('spatial writes NEIGHBORS_REUSED with the detailed stats off', async () => {
  const stats = await leanReport('spatialWorker.js', 'spatialWorker', SPATIAL_STATS, { neighborsReusedThisFrame: 987 }, SPATIAL_STATS.NEIGHBOR_CHECKS);
  assert.equal(stats[SPATIAL_STATS.NEIGHBORS_REUSED], 987);
});

test('scoreboard load gate fails when ACTIVE_DECORATIONS median is 0', async () => {
  const { workloadOk } = await import('../bench/measureLib.mjs');
  const zero = { ACTIVE_DECORATIONS: { median: 0, cv: 0 } };
  const other = { ACTIVE_DECORATIONS: { median: 12000, cv: 0 } };
  const miss = workloadOk(zero, other, ['ACTIVE_DECORATIONS']);
  assert.equal(miss.ok, false);
  assert.ok(miss.drifts.some((d) => d.key === 'ACTIVE_DECORATIONS'));
});

test('scoreboard load gate fails when ACTIVE_BULLETS median is 0', async () => {
  const { workloadOk } = await import('../bench/measureLib.mjs');
  const zero = { ACTIVE_BULLETS: { median: 0, cv: 0 } };
  const other = { ACTIVE_BULLETS: { median: 2048, cv: 0 } };
  const miss = workloadOk(zero, other, ['ACTIVE_BULLETS']);
  assert.equal(miss.ok, false);
  assert.ok(miss.drifts.some((d) => d.key === 'ACTIVE_BULLETS'));
});

test('scoreboard load gate fails when Balls-equivalent BODY_COUNT median is 0', async () => {
  const { workloadOk } = await import('../bench/measureLib.mjs');
  const zero = { BODY_COUNT: { median: 0, cv: 0 } };
  const other = { BODY_COUNT: { median: 9004, cv: 0 } };
  const miss = workloadOk(zero, other, ['BODY_COUNT']);
  assert.equal(miss.ok, false);
  assert.ok(miss.drifts.some((d) => d.key === 'BODY_COUNT'));
});

test('N-322: scoreboard load gate fails when a key the base counts as 0 is 1 or more on the other side', async () => {
  const { workloadOk } = await import('../bench/measureLib.mjs');
  const none = { NEIGHBORS_REUSED: { median: 0, cv: 0 } };
  const some = { NEIGHBORS_REUSED: { median: 4210, cv: 0.01 } };
  const miss = workloadOk(none, some, ['NEIGHBORS_REUSED']);
  assert.equal(miss.ok, false);
  assert.ok(miss.drifts.some((d) => d.key === 'NEIGHBORS_REUSED'));
  // Both 0, or a key the base does not publish (an older revision): no drift.
  assert.equal(workloadOk(none, none, ['NEIGHBORS_REUSED']).ok, true);
  assert.equal(workloadOk({}, some, ['NEIGHBORS_REUSED']).ok, true);
});

test('scoreboard load gate fails when a load key cv is 50% or higher', async () => {
  const { workloadOk } = await import('../bench/measureLib.mjs');
  const noisy = {
    VISIBLE_PARTICLES: { median: 80, cv: 0.75 },
    BODY_COUNT: { median: 200, cv: 0.01 },
  };
  const stable = {
    VISIBLE_PARTICLES: { median: 80, cv: 0.02 },
    BODY_COUNT: { median: 200, cv: 0.01 },
  };
  const miss = workloadOk(noisy, stable, ['BODY_COUNT', 'VISIBLE_PARTICLES']);
  assert.equal(miss.ok, false);
  assert.ok(miss.drifts.some((d) => d.key === 'VISIBLE_PARTICLES' && /cv too high/.test(d.reason || '')));
});

test('--headed-only forces headed only for named feature ids', async () => {
  const { parseMeasureArgs, sceneWantsHeaded } = await import('../bench/measureLib.mjs');
  const args = parseMeasureArgs(['--headed-only', 'box2d,steadyCombat']);
  assert.deepEqual(args.headedOnly, ['box2d', 'steadyCombat']);
  const headedScene = { headed: true };
  const stressScene = { headed: false };
  assert.equal(sceneWantsHeaded(headedScene, args, 'box2d'), true);
  assert.equal(sceneWantsHeaded(headedScene, args, 'compute'), false);
  assert.equal(sceneWantsHeaded(headedScene, args, 'decorations'), false);
  assert.equal(sceneWantsHeaded(stressScene, args, 'emit'), false);
  const allHeaded = parseMeasureArgs([]);
  assert.equal(allHeaded.headedOnly, null);
  assert.equal(sceneWantsHeaded(headedScene, allHeaded, 'compute'), true);
  const headless = parseMeasureArgs(['--headless', '--headed-only', 'box2d']);
  assert.equal(sceneWantsHeaded(headedScene, headless, 'box2d'), false);
});

test('explainHit names both sides and the 3% rule for a slower physics step', async () => {
  const { explainHit } = await import('../bench/measureLib.mjs');
  const text = explainHit({
    metric: 'physics_STEP_MS',
    base: 8.168,
    hyp: 8.705,
    deltaPct: 6.58,
    higherBetter: false,
  });
  assert.match(text, /8\.168/);
  assert.match(text, /8\.705/);
  assert.match(text, /\+6\.6%/);
  assert.match(text, /WORSE/);
});

test('the renderer writes VISIBLE_PARTICLES with the detailed stats off: what the particle layers drew', async () => {
  const { RENDERER_STATS } = await import('../../src/util/workersUtils.js');
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  const stats = new Float32Array(64).fill(-1);
  px.stats = stats;
  px.collectDetailedStats = false;
  px.particleLayers.drawn = 1234;
  px.reportFPS();
  assert.equal(stats[RENDERER_STATS.VISIBLE_PARTICLES], 1234);
  assert.equal(stats[RENDERER_STATS.DRAW_CALLS], -1, 'the detailed stats are off');
  px.particleLayers.drawn = 0;
  px.reportFPS();
  assert.equal(stats[RENDERER_STATS.VISIBLE_PARTICLES], 0, 'and a frame that draws none says so');
  px.collectDetailedStats = true;
  px.particleLayers.drawn = 77;
  px.reportFPS();
  assert.equal(stats[RENDERER_STATS.VISIBLE_PARTICLES], 77);
  assert.notEqual(stats[RENDERER_STATS.DRAW_CALLS], -1, 'the detailed stats are on');
});

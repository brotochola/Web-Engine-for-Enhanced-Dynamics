import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function readSrc(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * The text of `reportFPS()` from `marker` onward.
 *
 * The window was 900 characters and every assertion below is "is this key written
 * BEFORE the `if (!this.collectDetailedStats) return;` line". Adding a stat above the
 * gate -- which is the normal way to add a stat, and what E-37 did -- pushes the gate
 * out of a fixed window and fails every test in this file for a reason that has
 * nothing to do with what they check. A window sized to the assertion is the bug, not
 * the insertion.
 *
 * 8192 is comfortably larger than `reportFPS` in every worker and small enough not to
 * swallow the next method. If a future `reportFPS` genuinely exceeds it, the failure
 * mode to look for is "assert on the wrong method", not "shrink the window".
 */
const REPORT_BLOCK_CHARS = 8192;

function reportBlock(src, marker) {
  const i = src.indexOf(marker);
  assert.ok(i >= 0, `missing ${marker}`);
  return src.slice(i, i + REPORT_BLOCK_CHARS);
}

test('lean physics step still calls writePhysicsStats so load counts publish', () => {
  const src = readSrc('src/box2d/weedjsPost.js');
  const needle = 'if (!collectDetailedStats) {\n      syncBodies(entityCount);';
  const lean = src.slice(src.indexOf(needle));
  const write = lean.indexOf('writePhysicsStats(0, 0, 0, 0, 0, 0, 0, 0, 0);');
  const ret = lean.indexOf('return;');
  assert.ok(write >= 0 && ret >= 0 && write < ret);
});

test('physics writes BODY_COUNT / AWAKE / MOVED before the detailed-stats gate', () => {
  const src = readSrc('src/box2d/weedjsPost.js');
  const fn = src.slice(src.indexOf('function writePhysicsStats'));
  const body = fn.indexOf('statsF32[PS.BODY_COUNT]');
  const awake = fn.indexOf('statsF32[PS.AWAKE_COUNT]');
  const moved = fn.indexOf('statsF32[PS.BODY_MOVED_COUNT]');
  const gate = fn.indexOf('if (!collectDetailedStats) return;');
  assert.ok(body >= 0 && awake >= 0 && moved >= 0 && gate >= 0);
  assert.ok(body < gate && awake < gate && moved < gate);
  assert.match(fn.slice(0, gate), /if \(!statsF32\) return;/);
});

test('particle writes ACTIVE_BULLETS and ACTIVE_DECORATIONS before the detailed-stats gate, and no decal stat', () => {
  const block = reportBlock(readSrc('src/workers/particleWorker.js'), 'reportFPS() {');
  const bullets = block.indexOf('PARTICLE_STATS.ACTIVE_BULLETS');
  const decos = block.indexOf('PARTICLE_STATS.ACTIVE_DECORATIONS');
  const gate = block.indexOf('if (!this.collectDetailedStats) return;');
  assert.ok(bullets >= 0 && decos >= 0 && gate >= 0);
  assert.ok(bullets < gate && decos < gate);
  // DX-GPUDECALS: this worker stamps no decals, so it publishes none of the stamp stats the renderer owns now.
  assert.doesNotMatch(block, /STAMPED|DECAL_/);
});

test('physics writes HEAP_USED_KB before the detailed-stats gate', () => {
  const src = readSrc('src/box2d/weedjsPost.js');
  const fn = src.slice(src.indexOf('function writePhysicsStats'));
  const heap = fn.indexOf('statsF32[PS.HEAP_USED_KB]');
  const gate = fn.indexOf('if (!collectDetailedStats) return;');
  assert.ok(heap >= 0 && gate >= 0 && heap < gate);
});

test('physics reads mallinfo, the awake count and the moved list once per stats write (BM-4)', () => {
  // The detailed block used to read all three again after the always-on block had written them;
  // mallinfo walks every chunk under the heap lock.
  const src = readSrc('src/box2d/weedjsPost.js');
  const start = src.indexOf('function writePhysicsStats');
  const fn = src.slice(start, src.indexOf('\n  function ', start + 1));
  const count = (needle) => fn.split(needle).length - 1;
  assert.equal(count('weedjsHeapBytesUsed()'), 1);
  assert.equal(count('_getAwakeBodyCount('), 1);
  assert.equal(count('getMovedBodiesViews()'), 1);
  // N-71: and mallinfo only every HEAP_READ_STEPS writes, the last figure published in between.
  const read = fn.indexOf('weedjsHeapBytesUsed()');
  const cadence = fn.indexOf('if (--stepsUntilHeapRead <= 0) {');
  assert.ok(cadence >= 0 && cadence < read && read < fn.indexOf('}', cadence));
  assert.match(src, /const HEAP_READ_STEPS = \d+;/);
});

test('preRender writes VISIBLE_ENTITIES before the detailed-stats gate', () => {
  const block = reportBlock(readSrc('src/workers/preRenderWorker.js'), 'reportFPS() {');
  const visible = block.indexOf('PRE_RENDER_STATS.VISIBLE_ENTITIES');
  const gate = block.indexOf('if (!this.collectDetailedStats) return;');
  assert.ok(visible >= 0 && gate >= 0 && visible < gate);
});

test('logic writes ENTITIES_PROCESSED before the detailed-stats gate', () => {
  const block = reportBlock(readSrc('src/workers/logicWorker.js'), 'reportFPS() {');
  const ents = block.indexOf('LOGIC_STATS.ENTITIES_PROCESSED');
  const gate = block.indexOf('if (!this.collectDetailedStats) return;');
  assert.ok(ents >= 0 && gate >= 0 && ents < gate);
});

test('spatial writes NEIGHBORS_REUSED before the detailed-stats gate', () => {
  const block = reportBlock(readSrc('src/workers/spatialWorker.js'), 'reportFPS() {');
  const reused = block.indexOf('SPATIAL_STATS.NEIGHBORS_REUSED');
  const gate = block.indexOf('if (!this.collectDetailedStats) return;');
  assert.ok(reused >= 0 && gate >= 0 && reused < gate);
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
  const { cloneWorker, loadWorker } = await import('../bench/workerHarness.mjs');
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

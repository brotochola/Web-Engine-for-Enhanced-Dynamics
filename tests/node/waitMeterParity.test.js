// E-01 parity test: the WAIT_MS meter must be a measurement.
//
// Three things are being pinned here, and the third is the one that matters most:
//
//   1. The schemas expose WAIT_MS and IDLE_MS with no slot collisions and a
//      stride large enough to hold them.
//   2. The meter accumulates, resets, and ignores non-positive deltas.
//   3. `waitUntilDoneSync` behaves IDENTICALLY to the version it replaced -
//      same terminal-status outcomes, same number of Atomics.load calls, no
//      clock read on the fast path.
//
// (3) is the real test. A speed metric that changes the behaviour it measures is
// worse than no metric, and the previous state of this code - a hardcoded zero -
// was harmless precisely because it could not affect anything.
//
// E-01 in docs/internal/EXECUTION_PLAN.md.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import {
  RENDERER_STATS,
  PARTICLE_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  LIGHTING_STATS,
} from '../../src/util/workersUtils.js';
import { waitMeterMs, resetWaitMeter, WAIT_METER_GLOBAL_KEY } from '../../src/util/waitMeter.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---------------------------------------------------------------- schemas ---

const SCHEMAS = [
  ['RENDERER_STATS', RENDERER_STATS],
  ['PARTICLE_STATS', PARTICLE_STATS],
  ['PHYSICS_STATS', PHYSICS_STATS],
  ['SPATIAL_STATS', SPATIAL_STATS],
  ['LOGIC_STATS', LOGIC_STATS],
  ['PRE_RENDER_STATS', PRE_RENDER_STATS],
  ['LIGHTING_STATS', LIGHTING_STATS],
];

test('every worker schema exposes WAIT_MS and IDLE_MS', () => {
  for (const [name, s] of SCHEMAS) {
    assert.equal(typeof s.WAIT_MS, 'number', `${name}.WAIT_MS`);
    assert.equal(typeof s.IDLE_MS, 'number', `${name}.IDLE_MS`);
    assert.notEqual(s.WAIT_MS, s.IDLE_MS, `${name}: WAIT_MS and IDLE_MS collide`);
  }
});

test('WAIT_MS and IDLE_MS fit inside the published stride', () => {
  // A slot at or past STRIDE_FLOATS would be silently dropped by the SAB read on
  // the consumer side, and the debug panel would show 0 forever - which is the
  // exact failure this hypothesis exists to fix.
  for (const [name, s] of SCHEMAS) {
    assert.ok(s.WAIT_MS < s.STRIDE_FLOATS, `${name}.WAIT_MS (${s.WAIT_MS}) >= STRIDE_FLOATS (${s.STRIDE_FLOATS})`);
    assert.ok(s.IDLE_MS < s.STRIDE_FLOATS, `${name}.IDLE_MS (${s.IDLE_MS}) >= STRIDE_FLOATS (${s.STRIDE_FLOATS})`);
  }
});

test('no slot aliasing in any worker schema', () => {
  // Guards the whole layout, not just the two new fields: a duplicate key in a
  // frozen schema literal silently drops one and the panel shows the other.
  for (const [name, s] of SCHEMAS) {
    const seen = new Map();
    for (const [k, v] of Object.entries(s)) {
      if (k === 'STRIDE_FLOATS' || k === 'BUFFER_SIZE' || k === 'BUFFER_SIZE_PER_WORKER') continue;
      assert.ok(Number.isInteger(v) && v >= 0, `${name}.${k} is not a slot index`);
      assert.ok(!seen.has(v), `${name}: ${k} and ${seen.get(v)} both claim slot ${v}`);
      seen.set(v, k);
    }
  }
});

test('multi-worker buffer sizes cover the stride', () => {
  // sceneSharedBuffers allocates BUFFER_SIZE / BUFFER_SIZE_PER_WORKER floats.
  // If those were left at the old stride the new fields would not be published.
  assert.equal(RENDERER_STATS.BUFFER_SIZE, RENDERER_STATS.STRIDE_FLOATS * 4);
  assert.equal(PARTICLE_STATS.BUFFER_SIZE, PARTICLE_STATS.STRIDE_FLOATS * 4);
  assert.equal(PHYSICS_STATS.BUFFER_SIZE, PHYSICS_STATS.STRIDE_FLOATS * 4);
  assert.equal(PRE_RENDER_STATS.BUFFER_SIZE, PRE_RENDER_STATS.STRIDE_FLOATS * 4);
  assert.equal(PRE_RENDER_STATS.BUFFER_SIZE_PER_WORKER, PRE_RENDER_STATS.STRIDE_FLOATS * 4);
  assert.equal(LIGHTING_STATS.BUFFER_SIZE, LIGHTING_STATS.STRIDE_FLOATS * 4);
  for (const [n, s] of [['SPATIAL', SPATIAL_STATS], ['LOGIC', LOGIC_STATS]]) {
    assert.equal(s.BUFFER_SIZE_PER_WORKER, s.STRIDE_FLOATS * 4, n);
  }
});

// ------------------------------------------------------------------ meter ---

test('wait meter accumulates through the global and resets', () => {
  // The query files add to the shared global, as here (addWaitMs, an ESM
  // helper nothing in the engine called, was removed by review D4).
  resetWaitMeter();
  assert.equal(waitMeterMs(), 0);
  globalThis[WAIT_METER_GLOBAL_KEY].ms += 5;
  globalThis[WAIT_METER_GLOBAL_KEY].ms += 2.5;
  assert.equal(waitMeterMs(), 7.5);
  resetWaitMeter();
  assert.equal(waitMeterMs(), 0);
});

test('wait meter is reachable by the UMD impls that cannot import ESM', () => {
  // The six box2d*/liquidFun* factories are loaded with importScripts, so they
  // reach the counter only through the global. If this key drifts, WAIT_MS goes
  // back to a silent zero with no error anywhere.
  assert.equal(typeof globalThis[WAIT_METER_GLOBAL_KEY], 'object');
  assert.equal(typeof globalThis[WAIT_METER_GLOBAL_KEY].ms, 'number');
});

// ------------------------------------------------------ the shared slot wait ---

// Review R3: the six sync query kinds share one slot protocol, and every wait
// on it lives in box2dSyncSlotImpl.js.
const QUERY_IMPLS = [
  'src/box2d/box2dCastRayAllImpl.js',
  'src/box2d/box2dOverlapCircleImpl.js',
  'src/box2d/box2dQueryAabbImpl.js',
  'src/box2d/box2dRayCastImpl.js',
  'src/box2d/liquidFunExtractImpl.js',
  'src/box2d/liquidFunQueryImpl.js',
];

const QUERY_KINDS = [
  { facade: 'box2dQueryAabb.js', create: 'createQueryAabbSab', bind: 'bindQueryAabbSab', service: 'servicePendingQuery', call: 'm.box2dQueryAABB(0, 0, 1, 1, new Int32Array(4))', answer: () => 0 },
  { facade: 'box2dOverlapCircle.js', create: 'createOverlapCircleSab', bind: 'bindOverlapCircleSab', service: 'servicePendingOverlapCircle', call: 'm.box2dOverlapCircle(0, 0, 1, new Int32Array(4))', answer: () => 0 },
  { facade: 'box2dRayCast.js', create: 'createRayCastSab', bind: 'bindRayCastSab', service: 'servicePendingRayCast', call: 'm.box2dCastRayClosest(0, 0, 1, 0)', answer: () => ({ hit: false }) },
  { facade: 'box2dCastRayAll.js', create: 'createCastRayAllSab', bind: 'bindCastRayAllSab', service: 'servicePendingCastRayAll', call: 'm.box2dCastRayAll(0, 0, 1, 0, [])', answer: () => 0 },
  { facade: 'liquidFunQuery.js', create: 'createLiquidFunQuerySab', bind: 'bindLiquidFunQuerySab', service: 'servicePendingLiquidFunQuery', call: 'm.liquidFunQueryAABB(0, 0, 1, 1, new Int32Array(4))', answer: () => 0 },
  { facade: 'liquidFunExtract.js', create: 'createLiquidFunExtractSab', bind: 'bindLiquidFunExtractSab', service: 'servicePendingLiquidFunExtract', call: 'm.liquidFunExtract(0, new Int32Array(1), 0)', answer: () => -1 },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A worker blocks in the sync call; the main thread answers 30 ms after the
// request lands. Returns the wait the worker's own meter recorded.
async function blockedWaitMs(kind) {
  const url = new URL(`../../src/box2d/${kind.facade}`, import.meta.url).href;
  const mod = await import(url);
  const sab = mod[kind.create]();
  mod[kind.bind](sab);
  const worker = new Worker(
    `const { workerData, parentPort } = require('node:worker_threads');
     (async () => {
       const m = await import(workerData.url);
       m[workerData.bind](workerData.sab);
       const meter = () => globalThis.__weedWaitMeter.ms;
       const before = meter();
       ${kind.call};
       return meter() - before;
     })().then(
       (ms) => parentPort.postMessage({ ok: true, ms }),
       (e) => parentPort.postMessage({ ok: false, e: String((e && e.message) || e) }),
     );`,
    { eval: true, workerData: { sab, url, bind: kind.bind } },
  );
  const reply = new Promise((r) => worker.once('message', r));
  try {
    const i32 = new Int32Array(sab);
    for (let i = 0; i < 5000 && Atomics.load(i32, 0) !== 1; i++) await sleep(1);
    await sleep(30);
    assert.ok(mod[kind.service](kind.answer), `${kind.facade}: nothing was pending`);
    const msg = await reply;
    assert.ok(msg.ok, `${kind.facade}: ${msg.e}`);
    return msg.ms;
  } finally {
    await worker.terminate();
    mod[kind.bind](null);
  }
}

test('a sync query blocked on physics counts as wait, for every query kind', async () => {
  for (const kind of QUERY_KINDS) {
    const ms = await blockedWaitMs(kind);
    assert.ok(ms >= 20, `${kind.facade}: blocked ~30 ms, metered ${ms.toFixed(2)} ms`);
  }
});

test('the slot wait keeps the original load/check/wait order, and only the slot waits', () => {
  // The original was:
  //   for (;;) { s = load(); if (DONE|ERROR) return; wait(s); }
  // The replacement must not add or remove an Atomics.load on any path, or the
  // single-flight protocol with the physics worker changes shape.
  const rel = 'src/box2d/box2dSyncSlotImpl.js';
  const src = read(rel);
  const body = src.slice(src.indexOf('function waitDoneSync(i32)'));
  const fn = body.slice(0, body.indexOf('\n  }'));
  const loads = (fn.match(/Atomics\.load\(i32, HDR_STATUS\)/g) || []).length;
  assert.equal(loads, 2, `${rel}: expected 2 HDR_STATUS loads in the wait, found ${loads}`);
  assert.match(fn, /var t0 = performance\.now\(\);/, `${rel}: no clock read`);
  // The clock must start AFTER the terminal check, so the fast path is free.
  assert.ok(
    fn.indexOf('if (s === STATUS_DONE || s === STATUS_ERROR) return;') < fn.indexOf('var t0 = performance.now();'),
    `${rel}: clock starts before the terminal-status check`,
  );
  // And it must break, not return, so the meter is always folded in.
  assert.match(fn, /if \(s === STATUS_DONE \|\| s === STATUS_ERROR\) break;/, `${rel}: loop must break, not return`);
  // A private copy of a wait is how the six files drifted before.
  for (const impl of QUERY_IMPLS) {
    assert.doesNotMatch(read(impl), /Atomics\.wait(Async)?\(/, `${impl} waits on its own; use Box2dSyncSlot`);
  }
});

test('the physics host publishes IDLE_MS from its own loop', () => {
  // physicsHostImpl.js is not an AbstractWorker, so it cannot inherit the idle
  // measurement and has to do its own bookkeeping.
  const src = read('src/box2d/physicsHostImpl.js');
  // CR-20: the slots are box2dConstantsImpl.js's one table, which the host reads.
  assert.match(read('src/box2d/box2dConstantsImpl.js'), /IDLE_MS:\s*48/, 'PHYSICS_STATS does not carry IDLE_MS');
  assert.match(src, /var PS = global\.Box2dConstants\.PHYSICS_STATS;/, 'the host does not read the stats table');
  assert.match(src, /_lastFrameEndAt/, 'physics host never stamps its frame end');
  assert.match(src, /PS\.IDLE_MS\]\s*=\s*Math\.max\(0, frameStart - state\._lastFrameEndAt\)/);
});

// ---------------------------------------------------------------- idle split ---

/**
 * Isolate the body of the `_runFrame` *definition*.
 *
 * Two separate near-misses had to be avoided here, and both produced an empty or
 * truncated slice before this helper existed:
 *   - `gameLoop` CALLS `_runFrame(resuming)`, so a plain `indexOf('_runFrame(')`
 *     lands in the call site, not the definition.
 *   - `gameLoop` also calls `this.scheduleNextFrame()`, and it sits above the
 *     definition, so an end bound of plain `indexOf('scheduleNextFrame()')`
 *     lands before the start.
 * So: match the definition signature, then bound the end from there.
 */
function runFrameBody() {
  const src = read('src/workers/abstractWorker.js');
  const start = src.indexOf('_runFrame(resuming = false) {');
  assert.ok(start > 0, 'could not find the _runFrame definition');
  const end = src.indexOf('\n  scheduleNextFrame(', start);
  assert.ok(end > start, 'could not find the end of _runFrame');
  return src.slice(start, end);
}

test('idle is measured before the step, so it can never be part of STEP_MS', async () => {
  const frame = runFrameBody();
  const idleAt = frame.indexOf('this.idleTimeThisFrame =');
  const stepAt = frame.indexOf('this.stepTimeThisFrame = frameEnd - frameStart;');
  const callAt = frame.indexOf('this.update(timing.deltaTime');
  assert.ok(idleAt >= 0 && stepAt >= 0 && callAt >= 0, 'could not locate the three points in _runFrame');
  assert.ok(idleAt < stepAt, 'idle must be measured before STEP_MS is recorded');
  assert.ok(idleAt < callAt, 'idle must be measured before update() runs');
  assert.ok(
    !frame.includes('stepTimeThisFrame += this.idleTimeThisFrame'),
    'idle must never be folded into STEP_MS (HOW_WE_MEASURE: WAIT_MS "is not algorithm time")',
  );
});

test('the wait meter is reset before update, after updateFrameTiming', () => {
  // Order matters twice: waits happen inside update(), and resetWaitMeter() after
  // reportFPS() would publish the previous frame's number.
  const frame = runFrameBody();
  const reset = frame.indexOf('resetWaitMeter();');
  const update = frame.indexOf('this.update(timing.deltaTime');
  const report = frame.indexOf('this.reportFPS();');
  assert.ok(reset > 0, 'resetWaitMeter() missing from _runFrame');
  assert.ok(reset < update, 'the meter must be reset before update() accumulates into it');
  assert.ok(reset < report, 'the meter must be reset before reportFPS() publishes it');
});

test('every worker publishes its frame meters with detailed stats off', async () => {
  // The gate is the trap: a stat published only under collectDetailedStats is
  // invisible on exactly the runs that write a verdict, because the protocol
  // requires detailed stats OFF for the pair that decides. Review R4 put the
  // four meters in one AbstractWorker._writeFrameMeters; pre-render's WAIT_MS
  // used to sit behind its gate.
  for (const [file, key, schema] of [
    ['spatialWorker.js', 'spatialWorker', SPATIAL_STATS],
    ['logicWorker.js', 'logicWorker', LOGIC_STATS],
    ['particleWorker.js', 'particleWorker', PARTICLE_STATS],
    ['preRenderWorker.js', 'preRenderWorker', PRE_RENDER_STATS],
    ['lightingWorker.js', 'lightingWorker', LIGHTING_STATS],
  ]) {
    const w = await loadWorker(file, key);
    w.stats = new Float32Array(schema.STRIDE_FLOATS);
    w.collectDetailedStats = false;
    w.currentFPS = 59;
    w.stepTimeThisFrame = 4.5;
    w.idleTimeThisFrame = 12.5;
    resetWaitMeter();
    globalThis[WAIT_METER_GLOBAL_KEY].ms += 3;
    w.reportFPS();
    assert.deepEqual(
      [w.stats[schema.FPS], w.stats[schema.STEP_MS], w.stats[schema.IDLE_MS], w.stats[schema.WAIT_MS]],
      [59, 4.5, 12.5, 3],
      `${file}: FPS, STEP_MS, IDLE_MS, WAIT_MS with detailed stats off`,
    );
  }
  resetWaitMeter();
  // The Pixi worker needs a GPU context to load; it calls the same helper.
  const pixi = read('src/workers/pixiWorker.js');
  const report = pixi.slice(pixi.indexOf('reportFPS() {'));
  assert.match(report.slice(0, report.indexOf('\n  }')), /this\._writeFrameMeters\(RENDERER_STATS\)/);
});
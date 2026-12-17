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
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';

import {
  RENDERER_STATS,
  MISC_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  LIGHTING_STATS,
} from '../../src/util/workersUtils.js';
import { waitMeterMs, resetWaitMeter, WAIT_METER_GLOBAL_KEY } from '../../src/util/waitMeter.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { bootPhysicsHost } from '../helpers/physicsHostVm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---------------------------------------------------------------- schemas ---

const SCHEMAS = [
  ['RENDERER_STATS', RENDERER_STATS],
  ['MISC_STATS', MISC_STATS],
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
  assert.equal(MISC_STATS.BUFFER_SIZE, MISC_STATS.STRIDE_FLOATS * 4);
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

/**
 * box2dSyncSlotImpl.js run in a vm whose Atomics and clock are the test's: loads and waits are counted, a wait is where
 * the physics worker answers (`answers`: the statuses it leaves, one a wait) while `waitMs` pass.
 */
function slotWait({ answers, waitMs = 0 }) {
  const counts = { loads: 0, waits: 0, clockReads: 0 };
  let now = 1000;
  const meter = { ms: 0 };
  const atomics = Object.create(Atomics);
  atomics.load = (a, i) => {
    counts.loads++;
    return Atomics.load(a, i);
  };
  atomics.wait = (a, i) => {
    counts.waits++;
    now += waitMs;
    Atomics.store(a, i, answers.shift());
    return 'ok';
  };
  const context = vm.createContext({
    Atomics: atomics,
    performance: { now: () => (counts.clockReads++, now) },
    __weedWaitMeter: meter,
  });
  vm.runInContext(read('src/box2d/box2dSyncSlotImpl.js'), context);
  return { slot: context.Box2dSyncSlot, counts, meter };
}

test('the slot wait keeps the original load/check/wait order, and meters only a wait that blocks', () => {
  // The original was:
  //   for (;;) { s = load(); if (DONE|ERROR) return; wait(s); }
  // The replacement must not add or remove an Atomics.load on any path, or the single-flight protocol with the physics
  // worker changes shape; the clock starts after the terminal check, so the fast path is free; and the meter is folded
  // in on every way out of the wait.
  const ready = slotWait({ answers: [] });
  const { STATUS_PENDING, STATUS_DONE, STATUS_ERROR } = ready.slot;
  const i32 = (status) => Int32Array.of(status);
  ready.slot.waitDoneSync(i32(STATUS_DONE));
  assert.deepEqual(ready.counts, { loads: 1, waits: 0, clockReads: 0 }, 'answered already: one load, no clock read');
  assert.equal(ready.meter.ms, 0);

  const once = slotWait({ answers: [STATUS_DONE], waitMs: 30 });
  once.slot.waitDoneSync(i32(STATUS_PENDING));
  assert.deepEqual(once.counts, { loads: 2, waits: 1, clockReads: 2 }, 'one wait: a load before it and one after');
  assert.equal(once.meter.ms, 30, 'the blocked time is metered');

  // A wake with the request still pending (a notify for another change) waits again; an error ends the wait too.
  const twice = slotWait({ answers: [STATUS_PENDING, STATUS_ERROR], waitMs: 12 });
  twice.slot.waitDoneSync(i32(STATUS_PENDING));
  assert.deepEqual(twice.counts, { loads: 3, waits: 2, clockReads: 2 });
  assert.equal(twice.meter.ms, 24);
});

test('only the slot waits: no query impl keeps a wait of its own', () => {
  // A private copy of a wait is how the six files drifted before.
  for (const impl of QUERY_IMPLS) {
    assert.doesNotMatch(read(impl), /Atomics\.wait(Async)?\(/, `${impl} waits on its own; use Box2dSyncSlot`);
  }
});

test('the physics host publishes IDLE_MS from its own loop', () => {
  // physicsHostImpl.js is not an AbstractWorker, so it cannot inherit the idle measurement and has to do its own
  // bookkeeping. The host as a scene runs it, on a fake clock; each step takes 3 ms.
  const host = bootPhysicsHost({ stepMs: 3 });
  host.stats[PHYSICS_STATS.IDLE_MS] = -1;
  host.send('start');
  assert.equal(host.stats[PHYSICS_STATS.IDLE_MS], -1, 'the first frame has no previous frame end');
  host.clock.advance(17);
  host.frames.vsync();
  assert.equal(host.stats[PHYSICS_STATS.IDLE_MS], 17, 'from the last frame\'s end to this frame\'s start');
  assert.equal(host.stats[PHYSICS_STATS.STEP_MS], 3, 'and none of it in the step');
});

// ---------------------------------------------------------------- idle split ---

/**
 * A copy of the misc worker whose frames run on a fake clock: `work` is what one update() does (it may add to the wait
 * meter), and `published` what each frame's reportFPS saw.
 */
async function frameOnFakeClock(work) {
  const w = cloneWorker(await loadWorker('miscWorker.js', 'miscWorker'));
  const clock = { t: 5000 };
  const published = [];
  w._lastFrameEndAt = 0; // no frame before the test's first
  w.lastFrameTime = clock.t;
  w.update = () => work(clock);
  w.reportFPS = function () {
    published.push({ idle: this.idleTimeThisFrame, step: this.stepTimeThisFrame, wait: waitMeterMs() });
  };
  const run = () => {
    const realNow = performance.now;
    performance.now = () => clock.t;
    try {
      w._runFrame(false);
    } finally {
      performance.now = realNow;
    }
  };
  return { clock, published, run };
}

test('idle is measured before the step, so it can never be part of STEP_MS', async () => {
  // Each frame works 4 ms; 10 ms of nothing between two frames.
  const f = await frameOnFakeClock((clock) => {
    clock.t += 4;
  });
  f.run();
  f.clock.t += 10;
  f.run();
  assert.deepEqual(f.published.map(({ idle, step }) => ({ idle, step })), [{ idle: 0, step: 4 }, { idle: 10, step: 4 }]);
});

test('the wait meter is reset before update, so a frame publishes its own waits', async () => {
  // Order matters twice: waits happen inside update(), and resetWaitMeter() after reportFPS() would publish the previous
  // frame's number.
  const f = await frameOnFakeClock(() => {
    globalThis[WAIT_METER_GLOBAL_KEY].ms += 2.5;
  });
  globalThis[WAIT_METER_GLOBAL_KEY].ms = 99; // a wait outside any frame
  f.run();
  f.run();
  resetWaitMeter();
  assert.deepEqual(f.published.map((p) => p.wait), [2.5, 2.5]);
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
    ['miscWorker.js', 'miscWorker', MISC_STATS],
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
  // The renderer, the same way (a copy: its loaded instance is shared with other tests).
  const pixi = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  pixi.stats = new Float32Array(RENDERER_STATS.STRIDE_FLOATS);
  pixi.collectDetailedStats = false;
  pixi.currentFPS = 59;
  pixi.stepTimeThisFrame = 4.5;
  pixi.idleTimeThisFrame = 12.5;
  resetWaitMeter();
  globalThis[WAIT_METER_GLOBAL_KEY].ms += 3;
  pixi.reportFPS();
  resetWaitMeter();
  assert.deepEqual(
    [pixi.stats[RENDERER_STATS.FPS], pixi.stats[RENDERER_STATS.STEP_MS], pixi.stats[RENDERER_STATS.IDLE_MS], pixi.stats[RENDERER_STATS.WAIT_MS]],
    [59, 4.5, 12.5, 3],
    'pixiWorker.js: FPS, STEP_MS, IDLE_MS, WAIT_MS with detailed stats off',
  );
});
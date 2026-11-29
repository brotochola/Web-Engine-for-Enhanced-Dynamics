import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { waitTotals } from '../../src/util/waitMeter.js';

// N-146: physics's wait for the logic workers' frame (E-198, weedjsPost's waitForLogic), run as shipped. It waited in
// 0.25 ms slices, answering sync queries between them, and below 1 ms V8's Atomics.wait spins on Windows: physics
// burned a core as long as it waited. It now sleeps on the frame chain's bell ([2]), which a logic worker rings at
// its frame's end and when it posts a sync query (box2dSyncSlotImpl's post), and answers the queries each time it rings.

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const post = readFileSync(join(root, 'src/box2d/weedjsPost.js'), 'utf8');

function loadWait() {
  const start = post.indexOf('// chain-wait-start');
  const end = post.indexOf('// chain-wait-end');
  assert.ok(start >= 0 && end > start, 'the chain wait block is missing in weedjsPost.js');
  return new Function('env', `
    let { chainI32, chainLogicWorkers } = env;
    let chainSeen = 0, chainOffUntil = 0, chainSteps = 0, chainStepMs = env.stepMs, chainPeriodMs = env.periodMs;
    let chainLastStart = NaN, chainWaited = 0;
    const serviceQueryAabb = env.service, serviceOverlapCircle = () => {}, serviceRayCast = () => {};
    const serviceCastRayAll = () => {}, serviceLiquidFunQuery = () => {}, serviceLiquidFunExtract = () => {};
    ${post.slice(start, end)}
    return { wait() { waitForLogic(); return { waited: chainWaited, offUntil: chainOffUntil, steps: chainSteps }; } };
  `);
}

// A thread that, once go() is called, spins until each event's time and then rings the bell (and adds frames). N-401:
// before each ring it waits (up to 500 ms) until the waiter has made one service pass per ring so far (`passes`, which
// the test's service counts), so two rings never land in one sleep of the waiter: on 2 cores under the suite's parallel
// files the ringer, late, rang twice at once, and the pass count read 2.
const RINGER = `
const { workerData, parentPort } = require('node:worker_threads');
const a = new Int32Array(workerData.sab);
const go = new Int32Array(workerData.go);
const passes = new Int32Array(workerData.passes);
parentPort.postMessage('ready');
Atomics.wait(go, 0, 0);
const t0 = performance.now();
workerData.events.forEach((e, i) => {
  const until = performance.now() + 500;
  for (let p = Atomics.load(passes, 0); p < i + 1 && performance.now() < until; p = Atomics.load(passes, 0)) {
    Atomics.wait(passes, 0, p, 5);
  }
  while (performance.now() - t0 < e.at);
  if (e.frames) Atomics.add(a, 0, e.frames);
  Atomics.add(a, 2, 1);
  Atomics.notify(a, 2);
});
`;

async function ringer(sab, events, passes) {
  const go = new Int32Array(new SharedArrayBuffer(4));
  const w = new Worker(RINGER, { eval: true, workerData: { sab, events, go: go.buffer, passes: passes.buffer } });
  await new Promise((resolve) => w.once('message', resolve));
  return {
    go() {
      Atomics.store(go, 0, 1);
      Atomics.notify(go, 0);
    },
    stop: () => w.terminate(),
  };
}

test('physics sleeps until the bell rings: a query posted mid-wait is answered, the frames end the wait', async () => {
  const chain = new Int32Array(new SharedArrayBuffer(16));
  let services = 0;
  // N-156: a long frame (250 ms, an own step of 1 ms: a budget of 100 ms) leaves room for a thread the full suite's load
  // starts late (it overran 16 ms once in 2550 tests). The ringer starts from the wait's first service pass, which runs
  // before it sleeps, so its rings come after the wait began (started before the call, a main thread descheduled
  // between the two let it ring early: 3 of 144 runs under 48 parallel copies waited 2.9 to 7.8 ms).
  let r = null;
  const passes = new Int32Array(new SharedArrayBuffer(4));
  const w = loadWait()({ chainI32: chain, chainLogicWorkers: 2, stepMs: 1, periodMs: 250, service: () => {
    Atomics.add(passes, 0, 1);
    Atomics.notify(passes, 0);
    if (services++ === 0) r.go();
  } });
  r = await ringer(chain.buffer, [{ at: 3 }, { at: 6, frames: 1 }, { at: 9, frames: 1 }], passes);
  const out = w.wait();
  await r.stop();
  assert.equal(Atomics.load(chain, 0), 2, 'both logic frames in');
  assert.ok(out.waited >= 8, `it waited for the second frame (${out.waited.toFixed(2)} ms)`);
  // One pass before it sleeps, one per ring (3). The 0.25 ms slices made one every 0.25 ms: about 36 here.
  assert.ok(services >= 3 && services <= 5, `a service pass per ring, not per slice (${services})`);
  assert.equal(out.offUntil, 0, 'within the budget: not turned off');
});

test('no logic frame within the budget turns the waits off for 120 steps', () => {
  const chain = new Int32Array(new SharedArrayBuffer(16));
  let services = 0;
  // A 2 ms budget (period 40, own step 32, 6 for pre-render and Pixi).
  const w = loadWait()({ chainI32: chain, chainLogicWorkers: 1, stepMs: 32, periodMs: 40, service: () => { services++; } });
  // E-581: the hand copy of noteWaitEnd adds to the totals waitMeter.js reads (the same global).
  const totals = waitTotals();
  const waitsBefore = totals[0];
  const overBefore = totals[2];
  const out = w.wait();
  assert.ok(out.waited >= 2, `it waited out the budget (${out.waited.toFixed(2)} ms)`);
  assert.equal(out.offUntil, out.steps + 120);
  assert.ok(services <= 3, `no ring, no pass but the first (${services})`);
  assert.equal(totals[0], waitsBefore + 1, 'one bounded wait counted');
  // Whatever the OS timer did, the time past the budget counted is the time waited past 2 ms (0 if it ended on time).
  const past = out.waited - 2;
  assert.ok(Math.abs(totals[2] - overBefore - (past > 0.05 ? past : 0)) < 0.2, `${totals[2] - overBefore} vs ${past}`);
});

test('the wait answers queries as the idle wake does: bursts end on the short spin', () => {
  const chain = new Int32Array(new SharedArrayBuffer(16));
  const previous = globalThis.Box2dSyncSlot;
  let wake = false;
  const seen = [];
  globalThis.Box2dSyncSlot = { setWakeService: (on) => { wake = !!on; } };
  try {
    // One logic frame already in: the first pass answers, then the wait ends.
    Atomics.store(chain, 0, 0);
    const w = loadWait()({ chainI32: chain, chainLogicWorkers: 1, stepMs: 1, periodMs: 40, service: () => {
      seen.push(wake);
      Atomics.store(chain, 0, 1);
    } });
    w.wait();
  } finally {
    globalThis.Box2dSyncSlot = previous;
  }
  assert.deepEqual(seen, [true], 'served in wake mode');
  assert.equal(wake, false, 'wake mode off after the pass');
});

test('a sync query post rings the chain bell of the worker that posts it', async () => {
  await import('../../src/box2d/box2dSyncSlotImpl.js');
  const Slot = globalThis.Box2dSyncSlot;
  const slot = new Int32Array(new SharedArrayBuffer(16));
  const chain = new Int32Array(new SharedArrayBuffer(16));
  Slot.setChainBell(chain);
  Slot.post(slot);
  assert.equal(Atomics.load(slot, 0), Slot.STATUS_PENDING);
  assert.equal(Atomics.load(chain, Slot.CHAIN_BELL), 1, 'rung');
  Slot.setChainBell(null);
  Slot.post(slot);
  assert.equal(Atomics.load(chain, Slot.CHAIN_BELL), 1, 'no bell bound: not rung');
});

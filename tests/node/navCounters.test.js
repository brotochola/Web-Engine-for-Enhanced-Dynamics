// E-37: the nav counters that decide whether E-11, E-12 and E-14 are real.
//
// E-35, written after E-13 and E-21 both burned a hypothesis: a static reading produced
// a *frequency* claim the source did not support. Twice the description of what the
// code does was right and the "how often it runs" was supplied by the reader.
//
// E-11's premise is exactly that shape. "`computeFlowfield` runs five full-size `fill()`s
// plus a post-pass and a smoothing pass per request" is a true reading of the code. But
// `_processNextFlowfieldRequest` checks `_findExistingFlowfieldSlot` first and returns on
// a hit without computing anything, and the `REQUEST_FLOWFIELD` message handler checks
// the same LRU before it even enqueues. So "per request" and "per computation" can
// differ by orders of magnitude, and only the second one costs anything.
//
// The counter that answers it -- `flowfieldsComputedThisFrame` -- existed since the nav
// system landed, was incremented and zeroed every frame, and **was published nowhere**.
// It could not answer the question it was written to answer.
//
// This file pins three things:
//   1. the counters are published (the ADOBE_MS failure mode, in a new costume),
//   2. serviced counts requests and computed counts misses, so their ratio is the miss
//      rate and not two copies of the same number,
//   3. the load keys reach the A/B gate, so a nav hypothesis can tell "my code ran"
//      from "the cache was warm".
//
// E-37 in docs/internal/EXECUTION_PLAN.md.

import test from 'node:test';
import assert from 'node:assert/strict';

import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { decideAbab, predatorMetrics } from '../bench/runPredatorAbab.mjs';
import { extractMetrics } from '../bench/measureLib.mjs';
import { MISC_STATS, STAT_KIND, WORKER_DISPLAY_CONFIG } from '../../src/util/workersUtils.js';


const COUNTERS = ['flowfieldsComputedThisFrame', 'flowfieldsServicedThisFrame', 'pathsComputedThisFrame'];

/** A copy of the real misc worker, uninitialised: the methods under test touch only what each test gives it. */
const misc = async () => cloneWorker(await loadWorker('miscWorker.js', 'miscWorker'));

// ---------------------------------------------------------------------------
// 1. The slots
// ---------------------------------------------------------------------------

test('the nav stat slots exist and the stride accounts for them', () => {
  const S = MISC_STATS;
  assert.equal(S.FLOWFIELDS_COMPUTED, 12);
  assert.equal(S.PATHS_COMPUTED, 13);
  assert.equal(S.FLOWFIELDS_SERVICED, 14);
  assert.equal(S.STRIDE_FLOATS, 15);
  assert.equal(S.BUFFER_SIZE, 15 * 4);
});

test('every particle stat slot is distinct, integer, and inside the stride', () => {
  const S = MISC_STATS;
  const DERIVED = new Set(['STRIDE_FLOATS', 'BUFFER_SIZE']);
  const slots = Object.entries(S).filter(([k]) => !DERIVED.has(k) && typeof S[k] === 'number');
  const seen = new Map();
  for (const [k, v] of slots) {
    assert.ok(Number.isInteger(v), `${k} = ${v} is not an integer slot`);
    assert.ok(v >= 0 && v < S.STRIDE_FLOATS, `${k} = ${v} is outside the ${S.STRIDE_FLOATS}-slot stride`);
    assert.ok(!seen.has(v), `${k} and ${seen.get(v)} both claim slot ${v}`);
    seen.set(v, k);
  }
  // Slots 1 and 3 are retired (PARTICLES_STAMPED and DECAL_STAMP_MS: the worker stamps no decals since DX-GPUDECALS). A
  // retired slot stays unused so that no other stat moves; nothing else may be missing.
  for (let slot = 0; slot < S.STRIDE_FLOATS; slot++) {
    if (slot === 1 || slot === 3) assert.ok(!seen.has(slot), `retired slot ${slot} was reused by ${seen.get(slot)}`);
    else assert.ok(seen.has(slot), `slot ${slot} is claimed by no stat`);
  }
});

test('no pre-existing particle stat moved when the three slots were added or two were retired', () => {
  // Renumbering would silently change what a saved sitting's sub-timer means.
  const S = MISC_STATS;
  const expected = {
    FPS: 0, FLASHES_UPDATED: 2,
    ACTIVE_ENTITIES: 4, TOTAL_ENTITIES: 5, MSG_MS: 6, STEP_MS: 7,
    ACTIVE_BULLETS: 8, ACTIVE_DECORATIONS: 9, WAIT_MS: 10, IDLE_MS: 11,
  };
  for (const [k, v] of Object.entries(expected)) {
    assert.equal(S[k], v, `${k} moved from slot ${v} to ${S[k]}`);
  }
});

// ---------------------------------------------------------------------------
// 2. The counters mean different things
// ---------------------------------------------------------------------------

// Serviced counting requests (hits and coalesced repeats included) and computed counting misses, so their ratio is the
// miss rate: flowfieldServicedCount.test.js, on the real worker.

test('the LRU hit path the premise depends on still exists', async () => {
  // If someone removes the cache as "redundant", E-11's premise changes completely and this file's whole reasoning
  // inverts. Both stages answer a cached target without computing it: the request (a message or, since E-213, a ring
  // record) never enqueues it, and the processing loop skips one that was cached after it was queued.
  const w = await misc();
  const cached = new Set([5]);
  const queued = [];
  const touched = [];
  const computed = [];
  w.totalCells = 64;
  w.flowfieldRequests = { enqueue: (cell) => queued.push(cell), dequeue: () => (queued.length ? queued.shift() : -1) };
  w._findExistingFlowfieldSlot = (cell) => (cached.has(cell) ? cell : -1);
  w._updateFlowfieldLRU = (slot) => touched.push(slot);
  w.computeFlowfield = (cell) => computed.push(cell);
  w._requestFlowfieldCell(5);
  w._requestFlowfieldCell(7);
  assert.deepEqual(queued, [7], 'the request handler filters hits before enqueueing, and enqueues misses');
  cached.add(7);
  assert.equal(w._processNextFlowfieldRequest(), true);
  assert.deepEqual(computed, [], 'the processing-stage LRU early-out is gone');
  assert.deepEqual(touched, [5, 7]);
});

test('all three counters start at 0 and are zeroed every frame', async () => {
  // Not reset, a counter reads the last frame that counted: a frame that services nothing would publish old work.
  const shared = await loadWorker('miscWorker.js', 'miscWorker');
  for (const c of COUNTERS) assert.equal(shared[c], 0, `${c} starts at 0`);
  const w = cloneWorker(shared);
  for (const c of COUNTERS) w[c] = 3;
  w.maxBullets = 0;
  w.navEnabled = false;
  w.update(16, 1);
  for (const c of COUNTERS) assert.equal(w[c], 0, `${c} is reset by the frame`);
});

// ---------------------------------------------------------------------------
// 3. Published, and reachable
// ---------------------------------------------------------------------------

test('the counters are published, and before the detailed-stats gate', async () => {
  // The ADOBE_MS failure mode in a new costume: incremented, zeroed, published nowhere,
  // so the panel shows 0 forever and the phase looks free. E-37 exists because that is
  // exactly what happened to these three counters. A lean run (no detailed stats) publishes them too.
  const w = await misc();
  w.stats = new Float32Array(MISC_STATS.STRIDE_FLOATS);
  w.collectDetailedStats = false;
  w.flowfieldsComputedThisFrame = 3;
  w.flowfieldsServicedThisFrame = 5;
  w.pathsComputedThisFrame = 2;
  w.reportFPS();
  const S = MISC_STATS;
  assert.deepEqual([w.stats[S.FLOWFIELDS_COMPUTED], w.stats[S.FLOWFIELDS_SERVICED], w.stats[S.PATHS_COMPUTED]], [3, 5, 2]);
});

test('the nav counters reach the A/B load gate', () => {
  // A nav hypothesis changes only what the misc worker does with flowfields. Without
  // these load keys the gate cannot distinguish "my code ran" from "the cache was warm",
  // which is the same blind spot VISIBLE_ENTITIES was added for.
  const keys = ['FLOWFIELDS_COMPUTED', 'FLOWFIELDS_SERVICED', 'PATHS_COMPUTED'];
  // A run's report as the bench writes it, the misc worker's averages in it: both collectors take the counters.
  const avg = { STEP_MS: 2, FLOWFIELDS_COMPUTED: 3, FLOWFIELDS_SERVICED: 40, PATHS_COMPUTED: 5 };
  const report = { workers: [{ id: 'misc', type: 'misc', statsSamplesAverage: avg }] };
  const abab = predatorMetrics(report);
  const ml = extractMetrics(report);
  for (const k of keys) {
    assert.equal(abab[k], avg[k], `the A/B runner does not collect ${k}`);
    assert.equal(ml[k], avg[k], `measureLib does not collect ${k}`);
  }
  // And the gate judges them: the same work on both sides, but each count doubled on B, fails the sitting on load.
  const side = (scale) => ({ misc_STEP_MS: 2, ...Object.fromEntries(keys.map((k) => [k, avg[k] * scale])) });
  const d = decideAbab([0, 1, 2, 3].map(() => ({ A: side(1), B: side(2) })), 'misc');
  assert.equal(d.verdict, 'FAIL (load)');
  for (const k of keys) assert.ok(d.reasons.some((r) => r.startsWith(`load ${k} `)), `${k} is not a load key`);
});

test('the debug panel shows both sides of the ratio', () => {
  // One without the other is not interpretable, and a panel that shows the miss count
  // alone would report a warm cache as an idle system.
  const row = (key) => WORKER_DISPLAY_CONFIG.misc.stats.find((s) => s.key === key);
  assert.deepEqual(
    ['FLOWFIELDS_COMPUTED', 'FLOWFIELDS_SERVICED', 'PATHS_COMPUTED'].map((k) => [row(k)?.label, row(k)?.kind]),
    [['FlowCalc', STAT_KIND.COUNT], ['FlowReq', STAT_KIND.COUNT], ['PathCalc', STAT_KIND.COUNT]],
  );
});
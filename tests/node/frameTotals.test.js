// The running totals the bench reads a window from exactly (HOW_WE_MEASURE "Known limits", tool 1).
//
// What can go wrong without a browser seeing it: the physics host's hand copy drifting from addFrame,
// a frame counted that published no meters (pre-render's backpressure skip), the wait not subtracted
// from the histogram, a percentile off by a bin.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HEADER_BYTES,
  HIST_BINS,
  HIST_BIN_MS,
  HIST_CEILING_MS,
  SLOT_BYTES,
  FRAME_TOTALS_BYTES,
  createFrameTotalsBuffer,
  bindFrameTotals,
  addFrame,
  readTotals,
  setWaitTotals,
} from '../../src/util/frameTotals.js';
import * as windowModule from '../bench/frameTotalsWindow.mjs';
import { formatHistMs, totalsWindow } from '../bench/frameTotalsWindow.mjs';
import { WAIT_OVERRUN_SLACK_MS, noteWaitEnd, waitTotals } from '../../src/util/waitMeter.js';
import { SLOT_COUNT, frameClockSlot } from '../../src/util/frameClock.js';
import { PRE_RENDER_STATS, SPATIAL_STATS } from '../../src/util/workersUtils.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('layout: one slot per frame clock slot, each on its own cache lines', () => {
  assert.equal(SLOT_BYTES, HEADER_BYTES + HIST_BINS * 4);
  assert.equal(SLOT_BYTES % 64, 0);
  assert.equal(FRAME_TOTALS_BYTES, SLOT_COUNT * SLOT_BYTES);
  assert.equal(HIST_BIN_MS * HIST_BINS, 128);
  assert.equal(bindFrameTotals(new SharedArrayBuffer(16)), null);
});

test('the physics host adds byte for byte what addFrame adds', () => {
  const host = fs.readFileSync(path.join(ROOT, 'src/box2d/physicsHostImpl.js'), 'utf8');
  const start = host.indexOf('  var FT_HEADER = 64;');
  const end = host.indexOf('\n  // Mirrors Transform / RigidBody ARRAY_SCHEMA');
  assert.ok(start > 0 && end > start, 'frame totals block not found in physicsHostImpl.js');
  const { ftAdd, ftWaits } = new Function(`${host.slice(start, end)}\nreturn { ftAdd: ftAdd, ftWaits: ftWaits };`)();
  const ours = bindFrameTotals(createFrameTotalsBuffer());
  const hosts = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('physics');
  const state = { ftI32: hosts.i32, ftF64: hosts.f64, ftU32: hosts.u32, fcSlot: slot };
  const frames = [[7.31, 0, 0], [8.02, 1.5, 0.25], [0.04, 0, 0], [140, 0, 3], [6.5, 6.5, 0]];
  // E-581: the wait totals the host copies are the thread's own (weedjsPost writes the global waitTotals reads).
  const totals = waitTotals();
  const before = Float64Array.from(totals);
  try {
    for (const [step, wait, wake] of frames) {
      noteWaitEnd(wait, 1.2);
      addFrame(ours, slot, step, wait, wake);
      setWaitTotals(ours, slot, totals);
      ftAdd(state, step, wait, wake);
      ftWaits(state);
    }
  } finally {
    totals.set(before);
  }
  assert.deepEqual(new Uint8Array(hosts.sab), new Uint8Array(ours.sab));
});

test('E-581: the wait totals count the bounded waits, those past their budget, by how much, and those 1 ms past', () => {
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('preRender');
  const totals = waitTotals();
  const before = Float64Array.from(totals);
  try {
    // Before the window: one overrun that must not count.
    noteWaitEnd(9, 2);
    addFrame(view, slot, 5, 1, 0);
    setWaitTotals(view, slot, totals);
    const start = readTotals(view, slot);
    // On time, a hair past (the clock read after a timeout), 0.5 ms past, 3 ms past.
    for (const [waited, budget] of [[0.4, 0.95], [0.95 + WAIT_OVERRUN_SLACK_MS / 2, 0.95], [1.45, 0.95], [5, 2]]) {
      noteWaitEnd(waited, budget);
      addFrame(view, slot, 6, waited, 0);
      setWaitTotals(view, slot, totals);
    }
    const w = totalsWindow(start, readTotals(view, slot));
    assert.equal(w.frames, 4);
    assert.equal(w.waits, 4);
    assert.equal(w.overruns, 2);
    assert.ok(Math.abs(w.overrunMeanMs - (0.5 + 3) / 2) < 1e-9, `mean ${w.overrunMeanMs}`);
    assert.equal(w.bigOverruns, 1);
    // A slot whose writer never copies wait totals reads none.
    const other = frameClockSlot('logic', 0);
    const s0 = readTotals(view, other);
    addFrame(view, other, 4, 0, 0);
    const w0 = totalsWindow(s0, readTotals(view, other));
    assert.equal(w0.waits, 0);
    assert.equal(w0.overruns, 0);
    assert.equal(w0.overrunMeanMs, 0);
  } finally {
    totals.set(before);
  }
});

test('a window is the difference of two reads: frames, means, median and p95 of the work', () => {
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('logic', 2);
  // Warm-up frames before the window must not count.
  for (let i = 0; i < 50; i++) addFrame(view, slot, 30, 0, 0);
  const start = readTotals(view, slot);
  // 200 frames: step 1..200 × 0.05 ms, each with 0.5 ms of wait.
  let stepSum = 0;
  for (let i = 1; i <= 200; i++) {
    addFrame(view, slot, i * 0.05 + 0.5, 0.5, 0);
    stepSum += i * 0.05 + 0.5;
  }
  const end = readTotals(view, slot);
  const w = totalsWindow(start, end);
  assert.equal(w.frames, 200);
  assert.ok(Math.abs(w.stepMs - stepSum / 200) < 1e-9);
  assert.ok(Math.abs(w.waitMs - 0.5) < 1e-12);
  assert.ok(Math.abs(w.workMs - (stepSum / 200 - 0.5)) < 1e-9);
  assert.equal(w.extraMs, 0);
  // Work is 0.05..10 ms uniform: the median is 5 ms and the p95 9.5 ms, to within a bin.
  assert.ok(Math.abs(w.p50Ms - 5) <= HIST_BIN_MS, `p50 ${w.p50Ms}`);
  assert.ok(Math.abs(w.p95Ms - 9.5) <= HIST_BIN_MS, `p95 ${w.p95Ms}`);
  assert.ok(Math.abs(w.p99Ms - 9.9) <= HIST_BIN_MS, `p99 ${w.p99Ms}`);
  // The longest frame's work is 10 ms: its bin's edge; the warm-up's 30 ms frames are outside the window.
  assert.ok(w.maxMs >= 10 && w.maxMs <= 10 + HIST_BIN_MS, `max ${w.maxMs}`);
  assert.equal(w.longFrames, 0);
  // Another slot saw nothing.
  assert.equal(totalsWindow(readTotals(view, 0), readTotals(view, 0)), null);
});

test('steps past the histogram land in its last bin; extra time is summed apart', () => {
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('physics');
  const start = readTotals(view, slot);
  for (let i = 0; i < 10; i++) addFrame(view, slot, 500, 0, 2);
  const w = totalsWindow(start, readTotals(view, slot));
  assert.equal(w.frames, 10);
  assert.equal(w.stepMs, 500);
  assert.equal(w.extraMs, 2);
  // The last bin holds them all, however long: the tail reads its lower edge, and a report prints "at least".
  assert.equal(w.p95Ms, HIST_CEILING_MS);
  assert.equal(w.p99Ms, HIST_CEILING_MS);
  assert.equal(w.maxMs, HIST_CEILING_MS);
  assert.equal(HIST_CEILING_MS, (HIST_BINS - 1) * HIST_BIN_MS);
  assert.equal(formatHistMs(w.p99Ms), '≥127.9');
  assert.equal(formatHistMs(127.874), '127.87');
  assert.equal(w.longFrames, 10);
});

test('a tail just under the ceiling keeps its value; one frame past it moves only the max', () => {
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('physics');
  const start = readTotals(view, slot);
  for (let i = 0; i < 199; i++) addFrame(view, slot, 100, 0, 0);
  addFrame(view, slot, 300, 0, 0);
  const w = totalsWindow(start, readTotals(view, slot));
  assert.ok(w.p99Ms >= 100 && w.p99Ms <= 100 + HIST_BIN_MS, `p99 ${w.p99Ms}`);
  assert.equal(w.maxMs, HIST_CEILING_MS);
  assert.equal(formatHistMs(w.maxMs), '≥127.9');
});

test('long frames count the frames whose work reached 16 ms, at the bin edge', () => {
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('physics');
  const start = readTotals(view, slot);
  for (let i = 0; i < 97; i++) addFrame(view, slot, 4, 0, 0);
  addFrame(view, slot, 15.99, 0, 0);
  addFrame(view, slot, 16, 0, 0);
  addFrame(view, slot, 21, 1, 0);
  const w = totalsWindow(start, readTotals(view, slot));
  assert.equal(w.frames, 100);
  assert.equal(w.longFrames, 2);
  assert.equal(w.maxMs, 20 + HIST_BIN_MS);
});

test('out-of-range slots and non-numbers are ignored', () => {
  const view = bindFrameTotals(createFrameTotalsBuffer());
  addFrame(view, -1, 5, 0, 0);
  addFrame(view, SLOT_COUNT, 5, 0, 0);
  addFrame(view, 0, NaN, 0, 0);
  addFrame(view, 0, -1, 0, 0);
  assert.equal(readTotals(view, SLOT_COUNT), null);
  assert.equal(readTotals(view, 0).frames, 0);
  assert.ok(new Uint8Array(view.sab).every((b) => b === 0));
});

test('a worker counts the frames it publishes meters for, and pre-render\'s backpressure skip is not one', async () => {
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('preRender');
  pre.stats = new Float32Array(PRE_RENDER_STATS.STRIDE_FLOATS);
  pre._frameTotals = view;
  pre._frameClockSlot = slot;
  const start = readTotals(view, slot);
  for (const [step, skipped] of [[6.25, 0], [0.01, 1], [7.75, 0], [0.02, 1]]) {
    pre.stepTimeThisFrame = step;
    pre.skippedFramesThisFrame = skipped;
    pre.reportFPS();
  }
  const w = totalsWindow(start, readTotals(view, slot));
  assert.equal(w.frames, 2);
  assert.equal(w.stepMs, 7);
  // The stats slot keeps the last frame that worked, as before.
  assert.equal(pre.stats[PRE_RENDER_STATS.STEP_MS], 7.75);
});

test('the base worker\'s frame loop feeds the totals with the step it publishes', async () => {
  const spatial = await loadWorker('spatialWorker.js', 'spatialWorker');
  const { AbstractWorker } = await import('../../src/workers/abstractWorker.js');
  const view = bindFrameTotals(createFrameTotalsBuffer());
  const slot = frameClockSlot('spatial', 1);
  // A real AbstractWorker subclass instance, its update replaced by a fixed amount of work.
  const w = Object.create(Object.getPrototypeOf(spatial));
  Object.assign(w, spatial);
  w.stats = new Float32Array(SPATIAL_STATS.STRIDE_FLOATS);
  w._frameTotals = view;
  w._frameClockSlot = slot;
  w._frameClock = null;
  w.needsGameScripts = false;
  w.update = function () {
    const until = performance.now() + 0.3;
    while (performance.now() < until);
  };
  w.reportFPS = function () {
    this._writeFrameMeters(SPATIAL_STATS);
  };
  assert.ok(w instanceof AbstractWorker);
  const start = readTotals(view, slot);
  let published = 0;
  for (let i = 0; i < 20; i++) {
    w._runFrame(false);
    published += w.stats[SPATIAL_STATS.STEP_MS];
  }
  const win = totalsWindow(start, readTotals(view, slot));
  assert.equal(win.frames, 20);
  assert.ok(win.stepMs >= 0.3, `step ${win.stepMs}`);
  // The totals hold the doubles the Float32 stats slot rounds.
  assert.ok(Math.abs(win.stepMs - published / 20) < 1e-3, `${win.stepMs} vs ${published / 20}`);
});

test("the benches' window module writes the histogram as frameTotals.js lays it out", () => {
  assert.equal(windowModule.HIST_BINS, HIST_BINS);
  assert.equal(windowModule.HIST_BIN_MS, HIST_BIN_MS);
  assert.equal(windowModule.HIST_CEILING_MS, HIST_CEILING_MS);
});

// frameTotals.js — running totals of every published frame, so a window is measured exactly.
//
// HOW_WE_MEASURE "Known limits", planned tool 1. The stats buffers hold the last frame's STEP_MS
// and the bench reads them every 100 ms: one frame in six at 60 Hz, at a phase that a staggered
// cycle can keep landing on. These totals count every frame a worker publishes its meters for
// (pre-render's backpressure skips and Pixi's paced ticks publish nothing, so they count
// nothing), so the difference between two reads is that window exactly: how many frames, the
// mean step and wait, and a histogram for the median and p95.
//
// Same slots as the frame clock (`frameClockSlot`), one writer per slot. Doubles, not stats
// slots: a Float32 sum of 10 ms steps loses the hundredth of a millisecond after a minute.
//
// Layout per slot, little-endian (SLOT_BYTES is a multiple of 64, so two writers never share a
// cache line):
//   0   i32  seq        odd while the writer is inside addFrame or setWaitTotals
//   4   u32  bigOverruns  E-581: bounded waits that ended 1 ms or more past their budget (waitMeter.js)
//   8   f64  frames
//   16  f64  stepSum    STEP_MS
//   24  f64  waitSum    WAIT_MS: blocked on a sibling, inside the step
//   32  f64  extraSum   physics' QUERY_WAKE_MS (queries answered between steps); 0 elsewhere
//   40  f64  waits      E-581: bounded waits that blocked
//   48  f64  overruns   E-581: those that ended past their budget (by more than WAIT_OVERRUN_SLACK_MS)
//   56  f64  overrunSum E-581: the ms past the budget, summed over those
//   64  u32  hist[HIST_BINS]  frames by STEP_MS − WAIT_MS, HIST_BIN_MS wide; the last bin holds
//                             everything from (HIST_BINS − 1) · HIST_BIN_MS up
// The wait fields are the worker's own running totals (waitMeter.js waitTotals), copied once a frame.
//
// src/box2d/physicsHostImpl.js keeps a copy of addFrame and setWaitTotals (a classic script cannot
// import this); tests/node/frameTotals.test.js compares the two byte for byte.

import { SLOT_COUNT } from './frameClock.js';
import { memoryFence } from './memoryFence.js';

export const HEADER_BYTES = 64;
export const HIST_BINS = 1024;
/** 1/8 ms: the bin index is `(work * 8) | 0`, exact in binary. Covers 0 to 128 ms. */
export const HIST_BIN_MS = 0.125;
/**
 * The last bin's lower edge: that bin holds every frame from here up, however long, so a percentile or a longest frame
 * that lands in it reads as this value and means "at least this" (tests/bench/frameTotalsWindow.mjs's formatHistMs prints it
 * with a ≥).
 */
export const HIST_CEILING_MS = (HIST_BINS - 1) * HIST_BIN_MS;

export const SLOT_BYTES = HEADER_BYTES + HIST_BINS * 4;
export const FRAME_TOTALS_BYTES = SLOT_COUNT * SLOT_BYTES;

const SEQ = 0;
const BIG_OVERRUNS = 1; // u32 index after the seq word
const FRAMES = 1;
const STEP = 2;
const WAIT = 3;
const EXTRA = 4;
const WAITS = 5;
const OVERRUNS = 6;
const OVERRUN_SUM = 7;
const BINS_PER_MS = 1 / HIST_BIN_MS;

export function createFrameTotalsBuffer() {
  return new SharedArrayBuffer(FRAME_TOTALS_BYTES);
}

export function bindFrameTotals(sab) {
  if (!sab || sab.byteLength < FRAME_TOTALS_BYTES) return null;
  return {
    sab,
    f64: new Float64Array(sab),
    i32: new Int32Array(sab),
    u32: new Uint32Array(sab),
  };
}

/**
 * One published frame. Called once per frame by the slot's only writer.
 * @param {{ f64: Float64Array, i32: Int32Array, u32: Uint32Array }} view
 */
export function addFrame(view, slot, stepMs, waitMs, extraMs) {
  if (slot < 0 || slot >= SLOT_COUNT || !(stepMs >= 0)) return;
  const i32 = view.i32;
  const f64 = view.f64;
  const f0 = (slot * SLOT_BYTES) >> 3;
  const seq = (slot * SLOT_BYTES) >> 2;
  const work = waitMs > 0 ? stepMs - waitMs : stepMs;
  let bin = work > 0 ? (work * BINS_PER_MS) | 0 : 0;
  if (bin >= HIST_BINS) bin = HIST_BINS - 1;
  Atomics.add(i32, seq + SEQ, 1);
  memoryFence();
  f64[f0 + FRAMES] += 1;
  f64[f0 + STEP] += stepMs;
  if (waitMs > 0) f64[f0 + WAIT] += waitMs;
  if (extraMs > 0) f64[f0 + EXTRA] += extraMs;
  view.u32[((slot * SLOT_BYTES + HEADER_BYTES) >> 2) + bin]++;
  Atomics.add(i32, seq + SEQ, 1);
}

/**
 * E-581: the slot's writer copies its running wait totals (waitMeter.js waitTotals: waits, overruns, ms past the
 * budget, overruns of 1 ms or more) after addFrame, once a frame. Stores, not sums: the totals already run.
 * @param {{ f64: Float64Array, i32: Int32Array, u32: Uint32Array }} view
 * @param {Float64Array} totals
 */
export function setWaitTotals(view, slot, totals) {
  if (slot < 0 || slot >= SLOT_COUNT) return;
  const i32 = view.i32;
  const f64 = view.f64;
  const f0 = (slot * SLOT_BYTES) >> 3;
  const seq = (slot * SLOT_BYTES) >> 2;
  Atomics.add(i32, seq + SEQ, 1);
  memoryFence();
  f64[f0 + WAITS] = totals[0];
  f64[f0 + OVERRUNS] = totals[1];
  f64[f0 + OVERRUN_SUM] = totals[2];
  view.u32[seq + BIG_OVERRUNS] = totals[3];
  Atomics.add(i32, seq + SEQ, 1);
}

/**
 * One slot's frames and STEP_MS sum into `out` ([frames, stepSum]), read stable, with no histogram copied: the debug
 * panel's window (performancePanel.js StepWindows), a read a refresh per worker row.
 * @param {Float64Array} out
 * @returns {boolean} whether the slot is in range and settled
 */
export function readStepTotals(view, slot, out) {
  if (!view || slot < 0 || slot >= SLOT_COUNT) return false;
  const i32 = view.i32;
  const f64 = view.f64;
  const f0 = (slot * SLOT_BYTES) >> 3;
  const seq = (slot * SLOT_BYTES) >> 2;
  for (let spin = 0; spin < 64; spin++) {
    const s1 = Atomics.load(i32, seq + SEQ);
    if (s1 & 1) continue;
    const frames = f64[f0 + FRAMES];
    const stepSum = f64[f0 + STEP];
    memoryFence();
    if (Atomics.load(i32, seq + SEQ) === s1) {
      out[0] = frames;
      out[1] = stepSum;
      return true;
    }
  }
  return false;
}

/**
 * A stable copy of one slot's totals, or null when the slot is out of range or never settled.
 * @returns {null | { frames: number, stepSum: number, waitSum: number, extraSum: number, waits: number,
 *   overruns: number, overrunSum: number, bigOverruns: number, hist: Uint32Array }}
 */
export function readTotals(view, slot) {
  if (!view || slot < 0 || slot >= SLOT_COUNT) return null;
  const i32 = view.i32;
  const f64 = view.f64;
  const f0 = (slot * SLOT_BYTES) >> 3;
  const seq = (slot * SLOT_BYTES) >> 2;
  const h0 = (slot * SLOT_BYTES + HEADER_BYTES) >> 2;
  const hist = new Uint32Array(HIST_BINS);
  for (let spin = 0; spin < 64; spin++) {
    const s1 = Atomics.load(i32, seq + SEQ);
    if (s1 & 1) continue;
    const frames = f64[f0 + FRAMES];
    const stepSum = f64[f0 + STEP];
    const waitSum = f64[f0 + WAIT];
    const extraSum = f64[f0 + EXTRA];
    const waits = f64[f0 + WAITS];
    const overruns = f64[f0 + OVERRUNS];
    const overrunSum = f64[f0 + OVERRUN_SUM];
    const bigOverruns = view.u32[seq + BIG_OVERRUNS];
    hist.set(view.u32.subarray(h0, h0 + HIST_BINS));
    memoryFence();
    if (Atomics.load(i32, seq + SEQ) === s1) {
      return { frames, stepSum, waitSum, extraSum, waits, overruns, overrunSum, bigOverruns, hist };
    }
  }
  return null;
}

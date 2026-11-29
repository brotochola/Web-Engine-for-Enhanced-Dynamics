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
 * that lands in it reads as this value and means "at least this" (formatHistMs prints it with a ≥).
 */
export const HIST_CEILING_MS = (HIST_BINS - 1) * HIST_BIN_MS;

/** A window's ms (totalsWindow) for a report: two decimals, or "≥127.9" at the histogram's ceiling (HIST_CEILING_MS). */
export function formatHistMs(ms, digits = 2) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return String(ms);
  return ms >= HIST_CEILING_MS ? `≥${HIST_CEILING_MS.toFixed(1)}` : ms.toFixed(digits);
}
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

function percentile(hist, total, q) {
  // The frame at rank q·total, placed linearly inside its bin; in the last bin, which holds every longer frame too,
  // only its lower edge is known (HIST_CEILING_MS: at least that).
  const rank = q * total;
  const last = hist.length - 1;
  let below = 0;
  for (let b = 0; b < last; b++) {
    const n = hist[b];
    if (n > 0 && below + n >= rank) return (b + (rank - below) / n) * HIST_BIN_MS;
    below += n;
  }
  return HIST_CEILING_MS;
}

/**
 * The upper edge of the highest bin that holds a frame (the longest frame, to within a bin); HIST_CEILING_MS (at least
 * that) when the last bin holds one; 0 when empty.
 */
function maxBinEdge(hist) {
  if (hist[hist.length - 1] > 0) return HIST_CEILING_MS;
  for (let b = hist.length - 2; b >= 0; b--) if (hist[b] > 0) return (b + 1) * HIST_BIN_MS;
  return 0;
}

/** Bins from this one up hold the frames whose own work took 16 ms or more (a vsync at 60 Hz by itself). */
const LONG_FRAME_BIN = 16 * BINS_PER_MS;

/**
 * The window between two reads of one slot: frame count, mean STEP_MS, WAIT_MS and extra, the mean
 * of STEP_MS − WAIT_MS (`workMs`) and its median, p95 and p99, the longest frame (`maxMs`, the edge of its
 * bin) and how many frames took 16 ms or more of work (`longFrames`: the tail a mean hides). E-581: the bounded waits
 * that blocked (`waits`), how many ended past their budget (`overruns`), by how much on average (`overrunMeanMs`) and
 * how many by 1 ms or more (`bigOverruns`). Null when the slot published no frame.
 */
export function totalsWindow(start, end) {
  if (!start || !end) return null;
  const frames = end.frames - start.frames;
  if (!(frames > 0)) return null;
  const hist = new Uint32Array(HIST_BINS);
  for (let b = 0; b < HIST_BINS; b++) hist[b] = end.hist[b] - start.hist[b];
  const stepMs = (end.stepSum - start.stepSum) / frames;
  const waitMs = (end.waitSum - start.waitSum) / frames;
  let longFrames = 0;
  for (let b = LONG_FRAME_BIN; b < HIST_BINS; b++) longFrames += hist[b];
  const overruns = (end.overruns ?? 0) - (start.overruns ?? 0);
  return {
    frames,
    stepMs,
    waitMs,
    extraMs: (end.extraSum - start.extraSum) / frames,
    workMs: stepMs - waitMs,
    p50Ms: percentile(hist, frames, 0.5),
    p95Ms: percentile(hist, frames, 0.95),
    p99Ms: percentile(hist, frames, 0.99),
    maxMs: maxBinEdge(hist),
    longFrames,
    waits: (end.waits ?? 0) - (start.waits ?? 0),
    overruns,
    overrunMeanMs: overruns > 0 ? ((end.overrunSum ?? 0) - (start.overrunSum ?? 0)) / overruns : 0,
    bigOverruns: (end.bigOverruns ?? 0) - (start.bigOverruns ?? 0),
  };
}

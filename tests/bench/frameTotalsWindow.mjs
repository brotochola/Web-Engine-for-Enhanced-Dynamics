// frameTotalsWindow.mjs — the benches' reading of src/util/frameTotals.js's running totals: the window between two reads
// (totalsWindow: frame count, means, median, p95, p99, the longest frame) and its ms for a report (formatHistMs). Only the
// benches and tests use them, so they live here (N-303); the layout, its writer and its reader (readTotals) stay in src.

/**
 * src/util/frameTotals.js's histogram, written again (frameTotals.test.js checks they agree): no import of src/, so the
 * bench page (workerBenchmarkMetrics.js) still loads against a baseline src/ older than the totals, whose windows stay
 * sampled.
 */
export const HIST_BINS = 1024;
export const HIST_BIN_MS = 0.125;
export const HIST_CEILING_MS = (HIST_BINS - 1) * HIST_BIN_MS;

const BINS_PER_MS = 1 / HIST_BIN_MS;

/** A window's ms (totalsWindow) for a report: two decimals, or "≥127.9" at the histogram's ceiling (HIST_CEILING_MS). */
export function formatHistMs(ms, digits = 2) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return String(ms);
  return ms >= HIST_CEILING_MS ? `≥${HIST_CEILING_MS.toFixed(1)}` : ms.toFixed(digits);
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

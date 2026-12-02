/**
 * One-frame jump detector over a filmed scene (filmScene.mjs --jumps): a frame whose pixels differ from BOTH
 * neighbours while the neighbours agree with each other is a sprite drawn in a wrong place, stale or missing for
 * exactly one frame. Pure: grayscale frames in (Uint8Array of w * h each), counts out.
 *
 * Steps: (1) drop a frame whose mean absolute difference to the last kept frame is under `dupMean` (the screencast
 * repeats frames; a repeated frame would hide a jump behind a neighbour that equals it); (2) for each kept frame i
 * with kept neighbours i-1 and i+1, count the pixels where |prev - next| <= `same` and |frame - (prev + next) / 2| >=
 * `jump`; (3) the frame is a jump when that count reaches `minPixels`.
 */

export const JUMP_DEFAULTS = Object.freeze({ dupMean: 0.5, same: 6, jump: 48, minPixels: 30 });

/** Mean absolute difference of two equal-length frames. */
export function meanAbsDiff(a, b) {
  const n = a.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d < 0 ? -d : d;
  }
  return n > 0 ? sum / n : 0;
}

/** Indices (into `frames`) that survive the duplicate drop: each is at least `dupMean` away from the last kept one. */
export function dedupFrames(frames, dupMean = JUMP_DEFAULTS.dupMean) {
  const kept = [];
  for (let i = 0; i < frames.length; i++) {
    if (kept.length === 0 || meanAbsDiff(frames[kept[kept.length - 1]], frames[i]) >= dupMean) kept.push(i);
  }
  return kept;
}

/** Pixels of `frame` that jump away from two agreeing neighbours. */
export function countJumpPixels(prev, frame, next, same = JUMP_DEFAULTS.same, jump = JUMP_DEFAULTS.jump) {
  const n = frame.length;
  const twiceJump = 2 * jump;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const p = prev[i];
    const x = next[i];
    const apart = p - x;
    if (apart > same || apart < -same) continue;
    const away = 2 * frame[i] - (p + x);
    if (away >= twiceJump || away <= -twiceJump) count++;
  }
  return count;
}

/**
 * @param {Uint8Array[]} frames grayscale frames, all the same size, in film order
 * @param {{dupMean?: number, same?: number, jump?: number, minPixels?: number}} [options]
 * @returns {{filmed: number, analysed: number, jumpFrames: {index: number, pixels: number}[],
 *   worst: {index: number, pixels: number}[], prevIndex: Map<number, number>, nextIndex: Map<number, number>}}
 *   `index` is the position in `frames`; prevIndex / nextIndex give a jump's kept neighbours (for a strip).
 */
export function analyseJumps(frames, options = {}) {
  const { dupMean, same, jump, minPixels } = { ...JUMP_DEFAULTS, ...options };
  const kept = dedupFrames(frames, dupMean);
  const counts = [];
  const prevIndex = new Map();
  const nextIndex = new Map();
  for (let k = 1; k < kept.length - 1; k++) {
    const pixels = countJumpPixels(frames[kept[k - 1]], frames[kept[k]], frames[kept[k + 1]], same, jump);
    counts.push({ index: kept[k], pixels });
    prevIndex.set(kept[k], kept[k - 1]);
    nextIndex.set(kept[k], kept[k + 1]);
  }
  const jumpFrames = counts.filter((c) => c.pixels >= minPixels);
  const worst = counts
    .filter((c) => c.pixels > 0)
    .sort((a, b) => b.pixels - a.pixels || a.index - b.index)
    .slice(0, 5);
  return { filmed: frames.length, analysed: kept.length, jumpFrames, worst, prevIndex, nextIndex };
}

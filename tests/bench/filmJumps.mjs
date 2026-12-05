/**
 * One-frame jump detector over a filmed scene (filmScene.mjs --jumps): a frame whose pixels differ from BOTH
 * neighbours while the neighbours agree with each other is a sprite drawn in a wrong place, stale or missing for
 * exactly one frame. Pure: grayscale frames in (Uint8Array of width * height each), counts out.
 *
 * Steps: (1) drop a frame whose mean absolute difference to the last kept frame is under `dupMean` (the screencast
 * repeats frames; a repeated frame would hide a jump behind a neighbour that equals it); (2) for each kept frame
 * with kept neighbours prev and next, count the pixels that the neighbours do not explain:
 *   appear: the frame is `jump` or more brighter (or darker) than everything within `radius` pixels of the pixel in
 *           BOTH neighbours (the thing is drawn where neither neighbour has it);
 *   vanish: a neighbour is `jump` or more brighter (or darker) than everything within `radius` pixels of the pixel
 *           in the frame, while the other neighbour has it within 2 * radius (the thing is missing, not gone for good);
 * (3) the frame is a jump when the count reaches `minPixels`.
 * The radius is the motion the film may show between two frames (a pan moves every sprite a few pixels): with 0 a
 * thin feature that moves by its own width counts as a jump, and a camera pan floods the count (every frame of a
 * 30 000 sprite pan, at radius 0). Pixels within `margin` of the border are not counted: a pan brings sprites in
 * and takes them out there.
 */

export const JUMP_DEFAULTS = Object.freeze({ dupMean: 0.05, jump: 48, minPixels: 30, radius: 8, margin: 8 });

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

/** Max (or min) of each (2 * radius + 1) square window of `src`, as two sliding passes. */
export function windowExtreme(src, width, height, radius, isMax) {
  if (radius <= 0) return src;
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const from = x - radius < 0 ? 0 : x - radius;
      const to = x + radius >= width ? width - 1 : x + radius;
      let v = src[row + from];
      for (let k = from + 1; k <= to; k++) {
        const s = src[row + k];
        if (isMax ? s > v : s < v) v = s;
      }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < height; y++) {
    const from = y - radius < 0 ? 0 : y - radius;
    const to = y + radius >= height ? height - 1 : y + radius;
    for (let x = 0; x < width; x++) {
      let v = tmp[from * width + x];
      for (let k = from + 1; k <= to; k++) {
        const s = tmp[k * width + x];
        if (isMax ? s > v : s < v) v = s;
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/** The windows a frame needs as a neighbour and as the middle: max and min at `radius` and at twice it. */
function frameWindows(frame, width, height, radius) {
  const max1 = windowExtreme(frame, width, height, radius, true);
  const min1 = windowExtreme(frame, width, height, radius, false);
  return {
    frame,
    max1,
    min1,
    max2: radius > 0 ? windowExtreme(max1, width, height, radius, true) : max1,
    min2: radius > 0 ? windowExtreme(min1, width, height, radius, false) : min1,
  };
}

/** Pixels of the middle frame that neither neighbour explains (see the header). */
export function countJumpPixels(prev, mid, next, width, height, jump = JUMP_DEFAULTS.jump, margin = JUMP_DEFAULTS.margin) {
  let count = 0;
  const x0 = Math.min(margin, width >> 1);
  const y0 = Math.min(margin, height >> 1);
  for (let y = y0; y < height - y0; y++) {
    for (let x = x0, i = y * width + x0; x < width - x0; x++, i++) {
      const f = mid.frame[i];
      // appear: bright or dark in the frame only
      const nearMax = prev.max1[i] > next.max1[i] ? prev.max1[i] : next.max1[i];
      if (f - nearMax >= jump) count++;
      const nearMin = prev.min1[i] < next.min1[i] ? prev.min1[i] : next.min1[i];
      if (nearMin - f >= jump) count++;
      // vanish: bright or dark in a neighbour only (the other neighbour has it within twice the radius)
      const keptMax = mid.max1[i];
      const pb = prev.frame[i] < next.max2[i] ? prev.frame[i] : next.max2[i];
      if (pb - keptMax >= jump) count++;
      const nb = next.frame[i] < prev.max2[i] ? next.frame[i] : prev.max2[i];
      if (nb - keptMax >= jump) count++;
      const keptMin = mid.min1[i];
      const pd = prev.frame[i] > next.min2[i] ? prev.frame[i] : next.min2[i];
      if (keptMin - pd >= jump) count++;
      const nd = next.frame[i] > prev.min2[i] ? next.frame[i] : prev.min2[i];
      if (keptMin - nd >= jump) count++;
    }
  }
  return count;
}

/**
 * @param {Uint8Array[]} frames grayscale frames, all width * height, in film order
 * @param {number} width
 * @param {number} height
 * @param {{dupMean?: number, jump?: number, minPixels?: number, radius?: number, margin?: number}} [options]
 * @returns {{filmed: number, analysed: number, jumpFrames: {index: number, pixels: number}[],
 *   worst: {index: number, pixels: number}[], prevIndex: Map<number, number>, nextIndex: Map<number, number>}}
 *   `index` is the position in `frames`; prevIndex / nextIndex give a jump's kept neighbours (for a strip).
 */
export function analyseJumps(frames, width, height, options = {}) {
  const { dupMean, jump, minPixels, radius, margin } = { ...JUMP_DEFAULTS, ...options };
  const kept = dedupFrames(frames, dupMean);
  const counts = [];
  const prevIndex = new Map();
  const nextIndex = new Map();
  // a sliding trio of window sets: each kept frame's windows are made once
  let prev = null;
  let mid = null;
  let next = null;
  for (let k = 0; k < kept.length; k++) {
    prev = mid;
    mid = next;
    next = frameWindows(frames[kept[k]], width, height, radius);
    if (!prev || !mid) continue;
    const pixels = countJumpPixels(prev, mid, next, width, height, jump, margin);
    counts.push({ index: kept[k - 1], pixels });
    prevIndex.set(kept[k - 1], kept[k - 2]);
    nextIndex.set(kept[k - 1], kept[k]);
  }
  const jumpFrames = counts.filter((c) => c.pixels >= minPixels);
  const worst = counts
    .filter((c) => c.pixels > 0)
    .sort((a, b) => b.pixels - a.pixels || a.index - b.index)
    .slice(0, 5);
  return { filmed: frames.length, analysed: kept.length, jumpFrames, worst, prevIndex, nextIndex };
}

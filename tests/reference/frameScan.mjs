// The atlas's frame scans in JavaScript, as buildBigAtlas ran them until the kernel took their place (E-605,
// wasm/atlasFrameScan.c): the reference tests/node/atlasFrameScan.test.js checks scanFrames against, and the bench's other
// side. The engine does not use them.

import { FRAME_HALF, FRAME_SOFT } from '../../src/render/frameBase.js';
import { hashTexels, texelWords } from '../../src/core/atlas/atlasDedup.js';

/** Whether the w × h rectangle at (x, y) of an image lies inside the pixels read of it. */
const insideRegion = (pixels, x, y, w, h) => x >= pixels.x && y >= pixels.y && x + w <= pixels.x + pixels.width && y + h <= pixels.y + pixels.height;

/**
 * H-EDGE: FRAME_SOFT and FRAME_HALF for a frame's rectangle of an image's pixels (canvas2d.js readImagePixels:
 * { data, x, y, width, height }); what lies outside the read rectangle is transparent.
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels
 * @param {number} fx
 * @param {number} fy
 * @param {number} w
 * @param {number} h
 * @returns {number}
 */
export function frameAlphaKinds(pixels, fx, fy, w, h) {
  const data = pixels.data;
  const iw = pixels.width;
  const x0 = Math.max(fx, pixels.x) - pixels.x;
  const y0 = Math.max(fy, pixels.y) - pixels.y;
  const x1 = Math.min(fx + w, pixels.x + iw) - pixels.x;
  const y1 = Math.min(fy + h, pixels.y + pixels.height) - pixels.y;
  let kinds = 0;
  for (let y = y0; y < y1 && kinds !== (FRAME_SOFT | FRAME_HALF); y++) {
    for (let at = (y * iw + x0) * 4 + 3, end = (y * iw + x1) * 4; at < end; at += 4) {
      const a = data[at];
      if (a !== 0 && a !== 255) kinds |= a < 128 ? FRAME_SOFT : FRAME_HALF;
    }
  }
  return kinds;
}

/**
 * E-448: the texels of a frame's rectangle of an image's pixels (as frameAlphaKinds reads them) whose alpha is 255: what
 * of it is solid, which the opaque pass's cover counts.
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels
 * @param {number} fx
 * @param {number} fy
 * @param {number} w
 * @param {number} h
 * @returns {number}
 */
export function frameSolidTexels(pixels, fx, fy, w, h) {
  const data = pixels.data;
  const iw = pixels.width;
  const x0 = Math.max(fx, pixels.x) - pixels.x;
  const y0 = Math.max(fy, pixels.y) - pixels.y;
  const x1 = Math.min(fx + w, pixels.x + iw) - pixels.x;
  const y1 = Math.min(fy + h, pixels.y + pixels.height) - pixels.y;
  let solid = 0;
  for (let y = y0; y < y1; y++) {
    for (let at = (y * iw + x0) * 4 + 3, end = (y * iw + x1) * 4; at < end; at += 4) {
      if (data[at] === 255) solid++;
    }
  }
  return solid;
}

/**
 * E-576: the largest rectangle of solid texels (alpha 255) in a frame's rectangle of an image's pixels (as
 * frameSolidTexels reads them; outside the read rectangle is transparent), relative to the frame: [x, y, w, h], or null
 * when no texel is solid. Where two are as large, the first found (rows top to bottom, then left to right).
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels
 * @param {number} fx
 * @param {number} fy
 * @param {number} w
 * @param {number} h
 * @returns {number[]|null}
 */
export function frameSolidRect(pixels, fx, fy, w, h) {
  const data = pixels.data;
  const iw = pixels.width;
  const ox = fx - pixels.x;
  const oy = fy - pixels.y;
  const cols = Math.max(0, w | 0);
  // Each column's run of solid texels ending at the row, and the stack of the largest-rectangle-in-a-histogram scan.
  const run = new Int32Array(cols + 1);
  const stack = new Int32Array(cols + 1);
  let best = 0;
  let bx = 0, by = 0, bw = 0, bh = 0;
  for (let y = 0; y < h; y++) {
    const iy = oy + y;
    for (let x = 0; x < cols; x++) {
      const ix = ox + x;
      const solid = iy >= 0 && iy < pixels.height && ix >= 0 && ix < iw && data[(iy * iw + ix) * 4 + 3] === 255;
      run[x] = solid ? run[x] + 1 : 0;
    }
    let top = 0;
    for (let x = 0; x <= cols; x++) {
      const r = x < cols ? run[x] : 0;
      while (top > 0 && run[stack[top - 1]] >= r) {
        const tall = run[stack[--top]];
        const left = top > 0 ? stack[top - 1] + 1 : 0;
        const area = tall * (x - left);
        if (area > best) {
          best = area;
          bx = left;
          by = y - tall + 1;
          bw = x - left;
          bh = tall;
        }
      }
      stack[top++] = x;
    }
  }
  return best > 0 ? [bx, by, bw, bh] : null;
}

/** The visible part of a frame (alpha above the threshold) in an image's pixels, from the frame's corner, or null. */
export function getTrimBoundsInPixels(pixels, fx, fy, width, height, alphaThreshold = 0) {
  const data = pixels.data;
  const iw = pixels.width;
  const ox = fx - pixels.x;
  const oy = fy - pixels.y;
  const x0 = Math.max(0, -ox);
  const y0 = Math.max(0, -oy);
  const x1 = Math.min(width, iw - ox);
  const y1 = Math.min(height, pixels.height - oy);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = y0; y < y1; y++) {
    const row = ((oy + y) * iw + ox) * 4 + 3;
    for (let x = x0; x < x1; x++) {
      if (data[row + x * 4] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** scanFrames (src/core/atlas/frameScan.js) for frames on whole pixels and a threshold of 0 or more. */
export function scanFramesReference(pixels, frames, threshold) {
  const words = texelWords(pixels);
  return frames.map((f) => {
    const trim = getTrimBoundsInPixels(pixels, f.x, f.y, f.w, f.h, threshold);
    const cut = trim !== null && (trim.width < f.w || trim.height < f.h);
    const part = cut ? [f.x + trim.x, f.y + trim.y, trim.width, trim.height] : [f.x, f.y, f.w, f.h];
    const [x, y, w, h] = part;
    return {
      trim,
      kinds: frameAlphaKinds(pixels, ...part),
      solidTexels: frameSolidTexels(pixels, ...part),
      solidRect: frameSolidRect(pixels, ...part) ?? undefined,
      hash: w > 0 && h > 0 && insideRegion(pixels, ...part) ? hashTexels(words, pixels.width, x - pixels.x, y - pixels.y, w, h) : 0,
    };
  });
}

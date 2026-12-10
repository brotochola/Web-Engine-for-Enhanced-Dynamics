// What the atlas needs to know of each frame's texels, read once from its sheet's pixels in C (wasm/atlasFrameScan.c,
// E-605): its trim, what its alphas hold, its solid texels, its largest solid rectangle and its hash.

import { atlasKernel } from './atlasKernels.js';

const FRAME_WORDS = 4;
const SCAN_WORDS = 12;
/** Where the first frame is in the kernel's memory. */
const FRAMES_BYTE = 64;
/** The kernel reads up to this many bytes past the pixels, on both sides. */
export const PIXELS_ROOM = 32;
/** The kernel's scratch for pixels this wide. */
export const scratchBytes = (width) => 8 * (width + 24);

/**
 * A frame's scan. The part packed is the trim, or the whole frame when nothing was cut.
 * @typedef {object} FrameScan
 * @property {{ x: number, y: number, width: number, height: number } | null} trim the part over the threshold, from the
 *   frame's corner; null when nothing shows
 * @property {number} kinds frameBase.js FRAME_SOFT and FRAME_HALF, of the part packed
 * @property {number} solidTexels E-448: its texels of alpha 255
 * @property {number[] | undefined} solidRect E-576: its largest solid rectangle (x, y, width, height from its corner)
 * @property {number} hash atlasDedup.js hashTexels of the part packed (0 for one past the pixels' edges)
 */

/**
 * Scans frames of one sheet. The kernels must be there (atlasKernels.js takeAtlasKernels).
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels the sheet's, as
 *   readImagePixels gives them
 * @param {Array<{ x: number, y: number, w: number, h: number }>} frames in the sheet's px. One off whole pixels (N-520) is
 *   read from the pixels it starts in
 * @param {number} threshold the alpha a texel must pass to show; -1: no trim, the hash of the whole frames alone
 * @returns {FrameScan[]}
 */
export function scanFrames(pixels, frames, threshold) {
  const kernel = atlasKernel('frameScan');
  const scansByte = FRAMES_BYTE + frames.length * FRAME_WORDS * 4;
  const scratchByte = scansByte + frames.length * SCAN_WORDS * 4;
  const pixelsByte = scratchByte + scratchBytes(pixels.width) + PIXELS_ROOM;
  const bytes = pixels.width * pixels.height * 4;
  const buffer = kernel.bufferOf(pixelsByte + bytes + PIXELS_ROOM);
  new Uint8ClampedArray(buffer, pixelsByte, bytes).set(pixels.data);
  const boxes = new Int32Array(buffer, FRAMES_BYTE, frames.length * FRAME_WORDS);
  for (let k = 0, at = 0; k < frames.length; k++) {
    const { x, y, w, h } = frames[k];
    boxes[at++] = Math.floor(x - pixels.x);
    boxes[at++] = Math.floor(y - pixels.y);
    boxes[at++] = Math.ceil(w);
    boxes[at++] = Math.ceil(h);
  }
  kernel.exports.atlas_scan_frames(pixelsByte, pixels.width, pixels.height, FRAMES_BYTE, scansByte, frames.length, threshold, scratchByte);
  const words = new Int32Array(buffer, scansByte, frames.length * SCAN_WORDS);
  return frames.map((_, k) => scanAt(words, k * SCAN_WORDS));
}

/** One frame's words (wasm/atlasFrameScan.c Scan). */
function scanAt(words, at) {
  return {
    trim: words[at + 2] > 0 ? { x: words[at], y: words[at + 1], width: words[at + 2], height: words[at + 3] } : null,
    kinds: words[at + 4],
    solidTexels: words[at + 5],
    solidRect: words[at + 8] > 0 ? [words[at + 6], words[at + 7], words[at + 8], words[at + 9]] : undefined,
    hash: words[at + 10] >>> 0,
  };
}

// WS-9: spriteMaps.js fixOutline and normalsFromHeight in C (wasm/bakeLoops.c, four pixels of a row at a time) for the
// atlas's bake (twinPage.js paintMapsPage gives them to spriteMaps.js maskTwinTexels): a frame's heights and opaque bytes
// copied into the bake kernel's memory, fixOutline's heights copied out, the normals read where the kernel wrote them.
// The bytes are the JavaScript's (tests/node/bakeLoopsKernel.test.js). The kernels must be there (atlasKernels.js
// takeAtlasKernels).

import { atlasKernel } from './atlasKernels.js';

/** Where the first array is in the kernel's memory. */
const FIRST_BYTE = 64;
const align16 = (n) => (n + 15) & ~15;

/**
 * spriteMaps.js fixOutline: `height` raised in place.
 * @param {Float32Array} height px, w·h
 * @param {Uint8Array} opaque w·h
 * @returns {number} how many pixels it raised
 */
export function fixOutlineInKernel(height, opaque, w, h, step) {
  if (w <= 0 || h <= 0) return 0;
  const kernel = atlasKernel('bake');
  const n = w * h;
  const srcByte = FIRST_BYTE + align16(n * 4);
  const opaqueByte = srcByte + align16(n * 4);
  const buffer = kernel.bufferOf(opaqueByte + n);
  new Float32Array(buffer, FIRST_BYTE, n).set(height);
  new Uint8Array(buffer, opaqueByte, n).set(opaque);
  const raised = kernel.exports.bake_fix_outline(FIRST_BYTE, srcByte, opaqueByte, w, h, step);
  height.set(new Float32Array(buffer, FIRST_BYTE, n));
  return raised;
}

/**
 * spriteMaps.js normalsFromHeight, read where the kernel wrote them: no copy, which cost as much as the kernel.
 * @param {Float32Array} height px, w·h
 * @param {Uint8Array} opaque w·h
 * @returns {Float32Array} x, y, z per pixel (0 where transparent), a view of the kernel's memory: the kernel's next call
 *   overwrites it
 */
export function normalsFromHeightInKernel(height, opaque, w, h, strength) {
  const n = w * h;
  if (w <= 0 || h <= 0) return new Float32Array(Math.max(0, n * 3));
  const kernel = atlasKernel('bake');
  const opaqueByte = FIRST_BYTE + align16(n * 4);
  const outByte = opaqueByte + align16(n);
  const buffer = kernel.bufferOf(outByte + n * 12);
  new Float32Array(buffer, FIRST_BYTE, n).set(height);
  new Uint8Array(buffer, opaqueByte, n).set(opaque);
  kernel.exports.bake_normals_from_height(FIRST_BYTE, opaqueByte, outByte, w, h, strength);
  return new Float32Array(buffer, outByte, n * 3);
}

/** maskTwinTexels' loops in C. */
export const BAKE_LOOPS_IN_KERNEL = Object.freeze({ fixOutline: fixOutlineInKernel, normalsFromHeight: normalsFromHeightInKernel });

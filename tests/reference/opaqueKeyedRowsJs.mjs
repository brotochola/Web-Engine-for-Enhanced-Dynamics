// The opaque pass's rows of a by-row keyed frame as Pixi built them in JavaScript until E-479 (gpuPack.c
// opaque_keyed_rows), and E-569's rows of a keyed frame on WebGPU (opaque_keyed_slots): the kernels write the same rows
// and the same cover.
import { OPAQUE_FRAME_MASK, OPAQUE_KEYED_ROW_FLOATS } from '../../src/render/opaquePass.js';

/**
 * The opaque rows of a keyed frame drawn by queue row, `n` draw slots: draw slot k's row word rows[k] (DX-GPUANIM phase 6:
 * row | layer << 24, a u32) and statics key slots[k] (a float, as the keyed pack writes them), its alpha and texture from the queue's columns (`alpha`, `texture`):
 * the slots whose packed alpha is 255 (gpuPack.c packed_tint's rounding) and whose frame has none of OPAQUE_FRAME_MASK,
 * nearest first, OPAQUE_KEYED_ROW_FLOATS a row into `out` (the row word's bits, the key, the slot). Returns how many, and their cover
 * in cover[0]: each one's frame's solid texels (`area`, by texture) times its scale's (`scaleX`, `scaleY`), in world px.
 * @param {Uint32Array} rows
 * @param {Float32Array} slots
 * @param {number} n
 * @param {Float32Array} alpha
 * @param {Uint16Array} texture
 * @param {Float32Array} scaleX
 * @param {Float32Array} scaleY
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {Float32Array} out
 * @param {Float64Array} cover
 * @returns {number}
 */
export function buildOpaqueKeyedRows(rows, slots, n, alpha, texture, scaleX, scaleY, texels, area, out, cover) {
  const frames = texels.length;
  const areas = area.length;
  let sum = 0;
  let m = 0;
  const outBits = new Uint32Array(out.buffer, out.byteOffset, out.length);
  for (let k = n - 1; k >= 0; k--) {
    const row = rows[k];
    // E-203: a decoration's instance (top byte 255) is no queue row: left out.
    if (row >>> 24 === 255) continue;
    const i = row & 0xffffff;
    // packed_tint: (a clamped to [0, 1]) * 255 + 0.5, truncated; 255 for a at 254.5 / 255 and up (and past 1), not NaN.
    if (!(alpha[i] * 255 + 0.5 >= 255)) continue;
    const tex = texture[i];
    if (tex >= frames || (texels[tex] & OPAQUE_FRAME_MASK) !== 0) continue;
    const to = m * OPAQUE_KEYED_ROW_FLOATS;
    outBits[to] = row;
    out[to + 1] = slots[k];
    out[to + 2] = k;
    if (tex < areas) sum += Math.abs(area[tex] * scaleX[i] * scaleY[i]);
    m++;
  }
  cover[0] = sum;
  return m;
}

/**
 * E-569: the opaque rows of a keyed frame on WebGPU (gpuPack.c opaque_keyed_slots), `n` draw slots: draw slot k's row word
 * rows[k] (row | layer << 24, a u32, as buildOpaqueKeyedRows takes it); the slots buildOpaqueKeyedRows takes, nearest
 * first, each slot as a float into `out`. Returns how many, and their cover in cover[0], as there.
 * @param {Uint32Array} rows
 * @param {number} n
 * @param {Float32Array} alpha
 * @param {Uint16Array} texture
 * @param {Float32Array} scaleX
 * @param {Float32Array} scaleY
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {Float32Array} out
 * @param {Float64Array} cover
 * @returns {number}
 */
export function buildOpaqueKeyedSlots(rows, n, alpha, texture, scaleX, scaleY, texels, area, out, cover) {
  const frames = texels.length;
  const areas = area.length;
  let sum = 0;
  let m = 0;
  for (let k = n - 1; k >= 0; k--) {
    if (rows[k] >>> 24 === 255) continue;
    const i = rows[k] & 0xffffff;
    if (!(alpha[i] * 255 + 0.5 >= 255)) continue;
    const tex = texture[i];
    if (tex >= frames || (texels[tex] & OPAQUE_FRAME_MASK) !== 0) continue;
    out[m] = k;
    if (tex < areas) sum += Math.abs(area[tex] * scaleX[i] * scaleY[i]);
    m++;
  }
  cover[0] = sum;
  return m;
}

/**
 * E-690: the opaque rows' cover by slices as gpuPack.c opaque_walk works it out, `parts.length` slices of `n` draw slots
 * (row words `rows`, the slots buildOpaqueKeyedRows takes): slice j the blocks of four slots [j * B / slices,
 * (j + 1) * B / slices) from the top (B = n >> 2), the last one also the n % 4 slots under them; each block's slots'
 * products in float32 (|area * scaleX * scaleY|, 0 for a texture past the area table) summed from the nearest in float32,
 * the blocks' sums and the last slots' products added in double, a slice's into parts[j]. Returns the cover the kernels
 * summed whole until E-690: the same sums in one double, from the top.
 * @param {Uint32Array} rows
 * @param {number} n
 * @param {Float32Array} alpha
 * @param {Uint32Array} texture
 * @param {Float32Array} scaleX
 * @param {Float32Array} scaleY
 * @param {Uint8Array} texels
 * @param {Float32Array} area
 * @param {Float64Array} parts
 * @returns {number}
 */
export function opaqueCoverSlices(rows, n, alpha, texture, scaleX, scaleY, texels, area, parts) {
  const f = Math.fround;
  const slices = parts.length;
  const blocks = n >> 2;
  const frames = texels.length;
  const areas = area.length;
  // Slot k's product, or null where the opaque pass leaves it out.
  const product = (k) => {
    if (rows[k] >>> 24 === 255) return null;
    const i = rows[k] & 0xffffff;
    if (!(alpha[i] * 255 + 0.5 >= 255)) return null;
    const tex = texture[i];
    if (tex >= frames || (texels[tex] & OPAQUE_FRAME_MASK) !== 0) return null;
    return tex < areas ? Math.abs(f(f(area[tex] * scaleX[i]) * scaleY[i])) : 0;
  };
  let whole = 0;
  let k = n;
  for (let j = 0; j < slices; j++) {
    const bottom = n - 4 * Math.floor(((j + 1) * blocks) / slices);
    let part = 0;
    for (; k > bottom; k -= 4) {
      let sum = 0;
      for (let lane = 3; lane >= 0; lane--) {
        const c = product(k - 4 + lane);
        if (c !== null) sum = f(sum + c);
      }
      part += sum;
      whole += sum;
    }
    if (j === slices - 1) {
      while (k > 0) {
        const c = product(--k);
        if (c === null) continue;
        part += c;
        whole += c;
      }
    }
    parts[j] = part;
  }
  return whole;
}

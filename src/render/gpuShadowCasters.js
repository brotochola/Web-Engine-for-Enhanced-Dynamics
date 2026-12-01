/**
 * Compact shadow casters and honor maxShadowsPerLight / maxShadowsPerEntity
 * without packing CPU shadow sprites. A caster keeps the lights closest to
 * itself. Each light still keeps the casters closest to it.
 */

import {
  CAST_CODE_PIECE, GPU_CASTER_FLOATS, GPU_CASTER_LIGHT_FLOAT, PIECE_ROW_COUNT, PIECE_ROW_FIRST,
} from './gpuQueueLayout.js';

export function compactShadowCasterIndices(shadowH, typeArr, count, outIdx) {
  let n = 0;
  const cap = outIdx.length;
  const nSrc = count | 0;
  for (let i = 0; i < nSrc && n < cap; i++) {
    if (typeArr && typeArr[i] === 3) continue;
    if (shadowH && shadowH[i] > 0) outIdx[n++] = i;
  }
  return n;
}

/** Light vec4 on a caster row: x, y, intensity, rangeSq. Same slot as aInstLight. */
export const CASTER_LIGHT_FLOAT = GPU_CASTER_LIGHT_FLOAT;

/** DX-GPUANIM phase 6: a plain array copier (expandPieceStampRows' copy where no batch copies into its arena). */
const COPY_SET = {
  copyInAt(dst, at, src, from, floats) {
    for (let i = 0; i < floats; i++) dst[at + i] = src[from + i];
  },
};

/**
 * DX-GPUANIM phase 6: a frame's full stamp rows into `out`, each with its lamp's tile + 1 in its light's z, and after a
 * character the emit expanded (its first piece's row: CAST_CODE_PIECE in its code, gpuPack.c pack_piece_casters) its other
 * pieces' sun rows (PIECE_ROW_FIRST and PIECE_ROW_COUNT name them) under the same light: the stamp counted the character
 * once (maxShadowsPerLight), and every piece casts. Whole characters up to `cap` rows (and `out`'s room).
 * @param {Float32Array} out the rows' destination
 * @param {Float32Array} stamp the stamp rows (GPU_CASTER_FLOATS each)
 * @param {number} count the stamp rows
 * @param {Float32Array} sun the sun rows the pieces are taken from
 * @param {ArrayLike<number>} tiles each stamp row's lamp tile (stampLightIdx)
 * @param {number} cap the most rows
 * @param {{ copyInAt(dst: Float32Array, at: number, src: Float32Array, from: number, floats: number): void } | null} [copy]
 *   the copier (an InstancedSpriteBatch's copyInAt: memory.copy into its arena)
 * @returns {number} the rows written
 */
export function expandPieceStampRows(out, stamp, count, sun, tiles, cap, copy = null) {
  const F = GPU_CASTER_FLOATS;
  const c = copy || COPY_SET;
  const tileAt = GPU_CASTER_LIGHT_FLOAT + 2;
  const limit = Math.min(cap | 0, (out.length / F) | 0);
  const sunRows = (sun.length / F) | 0;
  const n = count | 0;
  let w = 0;
  for (let k = 0; k < n; k++) {
    const at = k * F;
    const depth = stamp[at + 8];
    const code = depth < -0.5 ? (-depth - 0.5) | 0 : 0;
    let more = (code & CAST_CODE_PIECE) !== 0 ? stamp[at + PIECE_ROW_COUNT] | 0 : 0;
    const first = more > 0 ? stamp[at + PIECE_ROW_FIRST] | 0 : 0;
    if (more < 0 || first < 0 || first + more > sunRows) more = 0;
    if (w + 1 + more > limit) break;
    const tile = tiles[k] + 1;
    c.copyInAt(out, w * F, stamp, at, F);
    out[w * F + tileAt] = tile;
    w++;
    if (more === 0) continue;
    c.copyInAt(out, w * F, sun, first * F, more * F);
    const lx = stamp[at + GPU_CASTER_LIGHT_FLOAT];
    const ly = stamp[at + GPU_CASTER_LIGHT_FLOAT + 1];
    const lw = stamp[at + GPU_CASTER_LIGHT_FLOAT + 3];
    for (let j = 0; j < more; j++, w++) {
      const o = w * F + GPU_CASTER_LIGHT_FLOAT;
      out[o] = lx;
      out[o + 1] = ly;
      out[o + 2] = tile;
      out[o + 3] = lw;
    }
  }
  return w;
}

/** Integer RT pixels. Nominal resolution is not the framebuffer size. */
export function rtPixelSize(canvasPx, resolution) {
  const r = resolution > 0 ? +resolution : 1;
  return Math.max(1, Math.round((+canvasPx || 0) * r));
}

/** RT pixels / canvas pixels. Projection and display use this, not the nominal resolution. */
export function rtPixelScale(canvasPx, rtPx) {
  return canvasPx > 0 ? rtPx / canvasPx : 1;
}

// The stamp itself (casters against each light, the closest kept) is shadowStamp.wasm (shadowStampClient.js); the
// JS it replaced is tests/reference/shadowStamp.mjs.

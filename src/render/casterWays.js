// DX-ONEPATH item 4: Pixi's records of the keyed casters' own ways, by key.
//
// A full caster row carried a caster's own way in its own floats: DX-CASTER's code (kinds for the sun and the lamps, a
// fixed card and its axis, opacity) in its depth, ShadowCaster.baseRadius in its tile offset, N-188's frame of its own in
// its texture, scale and anchor. A keyed caster row is 7 floats and its statics are the sprite's, so those ways go by key:
// pre-render's keyed scan works out each caster's record (gpuPack.c caster_way, gpuQueueLayout.js CASTER_WAY_*) and lists
// the ones that moved since Pixi last took them (the keyed header's WAYS_DRAWN) after the GPU queue buffer's sun rows; the
// entity batch takes them into this table (a texel a key: an RGBA32UI texture on WebGL, a storage buffer on WebGPU) and
// the shadow maps' keyed programs read it (spriteIndexed.js), the keyed columns' pick on the CPU too (sunShadowMap.js
// compactKeyedColumnRows). A record changes when a game calls ShadowCaster's setters: a few a frame at most, so a frame
// sends a short list or none.

import { CASTER_WAY_LATHE, CASTER_WAY_RECORD_WORDS, CASTER_WAY_SET, GPU_CASTER_WAY_UPDATE_WORDS } from './gpuQueueLayout.js';

/** The table's texels a texture row on WebGL (a key each), and its shift. */
export const CASTER_WAYS_TEX_ROW = 1024;
export const CASTER_WAYS_TEX_SHIFT = 10;

/** The records' texture rows for `keys` keys (1 at least). */
export function casterWaysTextureRows(keys) {
  return Math.max(1, Math.ceil(Math.max(0, keys | 0) / CASTER_WAYS_TEX_ROW));
}

/** 1 when a record's first word is a lathe's for the sun or the lamps (DX-LATHE: its kind CASTER_WAY_LATHE), else 0. */
export function wayIsLathe(w0) {
  return (w0 & CASTER_WAY_SET) !== 0 && ((w0 & 7) === CASTER_WAY_LATHE || ((w0 >>> 3) & 7) === CASTER_WAY_LATHE) ? 1 : 0;
}

/**
 * The CPU copy of the table: `records` (CASTER_WAY_RECORD_WORDS u32 a key, whole texture rows; all 0: every caster
 * casts its sheet's way), the scan number whose updates it took last (`frame`, 0: none), the keys the last take
 * changed (`keyMin` to `keyMax`; keyMin > keyMax: none) and how many records are a lathe's (`lathes`, DX-LATHE: the
 * lathes' passes pick their rows only while some are).
 */
export class CasterWayTable {
  /** @param {number} keys */
  constructor(keys) {
    this.keys = Math.max(0, keys | 0);
    this.textureRows = casterWaysTextureRows(this.keys);
    this.records = new Uint32Array(this.textureRows * CASTER_WAYS_TEX_ROW * CASTER_WAY_RECORD_WORDS);
    this.frame = 0;
    this.keyMin = 1;
    this.keyMax = 0;
    this.lathes = 0;
  }

  /**
   * Scan `frame`'s `count` updates from `list` (GPU_CASTER_WAY_UPDATE_WORDS u32 each: the key, then the record), unless
   * it took that scan's already (a GPU queue buffer read again, or republished on a skipped shadow frame). A key past
   * the table is left out.
   * @param {number} frame
   * @param {Uint32Array} list
   * @param {number} count
   * @returns {boolean} whether it took them (the caller says so in WAYS_DRAWN, and uploads keyMin..keyMax)
   */
  take(frame, list, count) {
    const f = frame >>> 0;
    this.keyMin = 1;
    this.keyMax = 0;
    if (f === 0 || f === this.frame) return false;
    this.frame = f;
    const n = Math.min(count | 0, (list.length / GPU_CASTER_WAY_UPDATE_WORDS) | 0);
    const R = this.records;
    const keys = this.keys;
    let lo = keys;
    let hi = -1;
    for (let k = 0; k < n; k++) {
      const u = k * GPU_CASTER_WAY_UPDATE_WORDS;
      const s = list[u];
      if (s >= keys) continue;
      const at = s * CASTER_WAY_RECORD_WORDS;
      this.lathes += wayIsLathe(list[u + 1]) - wayIsLathe(R[at]);
      R[at] = list[u + 1];
      R[at + 1] = list[u + 2];
      R[at + 2] = list[u + 3];
      R[at + 3] = list[u + 4];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) {
      this.keyMin = lo;
      this.keyMax = hi;
    }
    return true;
  }
}

const HALF_F32 = new Float32Array(1);
const HALF_U32 = new Uint32Array(HALF_F32.buffer);

/** A half float's value from its 16 bits (GLSL's unpackHalf2x16, WGSL's unpack2x16float, for one half). */
export function halfToFloat(h) {
  const sign = (h & 0x8000) << 16;
  const e = (h >> 10) & 31;
  const m = h & 1023;
  if (e === 31) {
    HALF_U32[0] = (sign | 0x7f800000 | (m << 13)) >>> 0;
    return HALF_F32[0];
  }
  if (e === 0) {
    const v = m * 5.960464477539063e-8; // m · 2^-24
    return sign !== 0 ? -v : v;
  }
  HALF_U32[0] = (sign | ((e + 112) << 23) | (m << 13)) >>> 0;
  return HALF_F32[0];
}

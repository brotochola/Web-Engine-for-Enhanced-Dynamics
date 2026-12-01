// DX-GPUANIM phase 4 (docs/internal/GPU_ANIMATION_PLAN.md): the clip table the sprite programs read where the GPU picks
// a keyed sprite's frame from its animation record (animRecord.js, spriteIndexed.js weedAnimTex). One table a renderer:
//
//   texel 0       the queue frame's clock (x: animationClock.js clockTime), the clip count (y), the piece clips'
//                 first texel (z) and their count (w)
//   texel 1 + k   clips 2k and 2k + 1: each its first frame (a texture id) and its frame count
//   after them    DX-GPUANIM phase 6: the piece assets' sections (pieceClipTable.js: their clips, steps, LUTs and
//                 layers), when the scene has piece assets
//
// ANIM_TABLE_TEXELS texels a row. WebGL holds it as an RGBA32UI texture (the record textures' helper) and the clock as
// the uniform uAnimNowMs (a uniform group: no texture upload a frame), WebGPU as a storage buffer of vec4<u32>. The clips are the atlas's global animations (assets.js animationFrameStart and
// animationFrameCount) and the registry's piece assets; a new atlas rewrites them, and each frame writes texel 0 alone.

import { ANIM_CLIP_MAX } from './animRecord.js';
import { ANIM_TABLE_TEXELS } from './spriteIndexed.js';
import { planPieceSections, writePieceSections } from './pieceClipTable.js';

/** The u32 words of a table texel. */
const TEXEL_WORDS = 4;

/** The texels the header and `clips` sheet clips take: two clips a texel. */
const sheetTexels = (clips) => 1 + Math.ceil(Math.max(0, clips | 0) / 2);

/** The rows (of ANIM_TABLE_TEXELS texels) that `texels` texels take. */
const texelRows = (texels) => Math.max(1, Math.ceil(texels / ANIM_TABLE_TEXELS));

/**
 * The rows a table of `clips` sheet clips takes (no piece assets).
 * @param {number} clips
 * @returns {number}
 */
export function animTableRows(clips) {
  return texelRows(sheetTexels(clips));
}

/**
 * The table's words for the clips `frameStart`, `frameCount` (by global animation, at most ANIM_CLIP_MAX + 1 of them)
 * and the piece assets, into `out` when it has the size (its clock kept), else a new array.
 * @param {ArrayLike<number>} frameStart
 * @param {ArrayLike<number>} frameCount
 * @param {Uint32Array|null} [out]
 * @param {ArrayLike<object|null|undefined>|null} [pieceAssets] by asset id (AdobeAnimRegistry.assetById)
 * @returns {{ data: Uint32Array, rows: number, clips: number, pieceClips: number }}
 */
export function packAnimClips(frameStart, frameCount, out = null, pieceAssets = null) {
  const clips = Math.min(frameStart.length, frameCount.length, ANIM_CLIP_MAX + 1);
  const pieceAt = sheetTexels(clips);
  const pieces = planPieceSections(pieceAssets, pieceAt);
  const rows = texelRows(pieces.end);
  const words = rows * ANIM_TABLE_TEXELS * TEXEL_WORDS;
  const data = out && out.length === words ? out : new Uint32Array(words);
  data.fill(0, 1);
  data[1] = clips;
  if (pieces.clips > 0) {
    data[2] = pieceAt;
    data[3] = pieces.clips;
    writePieceSections(data, pieceAt, pieces);
  }
  for (let g = 0; g < clips; g++) {
    const at = TEXEL_WORDS + 2 * g;
    data[at] = frameStart[g] >>> 0;
    data[at + 1] = frameCount[g] >>> 0;
  }
  return { data, rows, clips, pieceClips: pieces.clips };
}

/**
 * The table on one renderer. `ops` makes and uploads its GPU copy:
 * - WebGL: { make(bits, width, rows, label) -> TextureSource, upload(source, bits, width, rows), clock: UniformGroup }
 *   (its uAnimNowMs, an i32, the programs' `animClock` resource);
 * - WebGPU: { makeBuffer(bits, label) -> Buffer } (Buffer.update(bytes) sends the first bytes).
 * `source` is what the programs bind as uAnimClips; a new one (the table grew) is handed to `onSource`.
 */
export class AnimClipTable {
  /**
   * @param {{ webgpu: boolean, make?: Function, upload?: Function, clock?: object, makeBuffer?: Function }} ops
   * @param {(source: object) => void} [onSource]
   */
  constructor(ops, onSource = null) {
    this.ops = ops;
    this.onSource = onSource;
    this.data = new Uint32Array(ANIM_TABLE_TEXELS * TEXEL_WORDS);
    this.rows = 1;
    this.clips = 0;
    /** DX-GPUANIM phase 6: the piece clips its piece sections hold (pieceClipTable.js), 0 for none. */
    this.pieceClips = 0;
    this.source = null;
    /** WebGL: the uniform group of the clock (the programs' `animClock`); null on WebGPU. */
    this.clock = ops.webgpu ? null : ops.clock || null;
    this._now = -1;
    this._make();
  }

  _make() {
    const old = this.source;
    if (this.ops.webgpu) {
      this.source = this.ops.makeBuffer(this.data, 'weed-anim-clips');
    } else {
      this.source = this.ops.make(this.data, ANIM_TABLE_TEXELS, this.rows, 'weed-anim-clips');
    }
    if (old !== null && this.onSource) this.onSource(this.source);
    if (old !== null && typeof old.destroy === 'function') old.destroy();
  }

  /**
   * The atlas's clips and the piece assets (a new atlas, or its animations rebuilt).
   * @param {ArrayLike<number>} frameStart
   * @param {ArrayLike<number>} frameCount
   * @param {ArrayLike<object|null|undefined>|null} [pieceAssets] by asset id
   */
  setClips(frameStart, frameCount, pieceAssets = null) {
    const packed = packAnimClips(frameStart || [], frameCount || [], this.data, pieceAssets);
    const grew = packed.data !== this.data;
    packed.data[0] = this._now >= 0 ? this._now : 0;
    this.data = packed.data;
    this.rows = packed.rows;
    this.clips = packed.clips;
    this.pieceClips = packed.pieceClips;
    if (grew) {
      this._make();
      return;
    }
    if (this.ops.webgpu) this.source.update(this.data.byteLength);
    else this.ops.upload(this.source, this.data, ANIM_TABLE_TEXELS, this.rows);
  }

  /**
   * The clock of the queue frame drawn next (pre-render's stamp of it), when it changed: texel 0 goes up (WebGPU), or the
   * uniform (WebGL).
   * @param {number} now
   */
  setNow(now) {
    const n = now >>> 0;
    if (n === this._now) return;
    this._now = n;
    this.data[0] = n;
    if (this.ops.webgpu) {
      this.source.update(TEXEL_WORDS * 4);
    } else if (this.clock !== null) {
      this.clock.uniforms.uAnimNowMs = n | 0;
      this.clock.update();
    }
  }
}

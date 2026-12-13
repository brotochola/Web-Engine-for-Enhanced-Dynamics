// E-203: the renderer's copy of the world's decorations on the GPU, a row a pool slot (decorationGpuSway.js DECO_COPY:
// where it is drawn, its base facing, its sway), written from DecorationComponent when the slot is marked
// (src/core/decorationMarks.js) and sent when written: a field of grass that holds still sends nothing.
//
// The rows sit in texture rows of DECO_COPY_TEX_SLOTS slots (two RGBA32UI texels a slot, as the statics' texture lays
// its rows out); a frame sends the texture rows it wrote, a run at a time (WebGL: texSubImage2D; WebGPU: a storage
// buffer's range). The sway's clock bases move here too: past DECO_SWAY_REBASE_MS the older base jumps to now and the
// swaying rows are written again from it, DECO_REBASE_SHARE slots a frame, while those not yet written draw from theirs.
//
// Only the decorations without a parent are drawn from it; an attached one's row holds nothing (FLAGS 0, at 0, 0).
// Copy row 0 is the frame's header (decorationGpuSway.js DECO_HEAD: the clocks and the zoom's fade); slot i is row
// i + DECO_COPY_HEAD (rowAt).

import { DecorationComponent } from '../components/decorationComponent.js';
import { decorationNoParent } from '../core/decorationPool.js';
import { DecorationMarks } from '../core/decorationMarks.js';
import { SWAY_IMPULSE, SWAY_OFF } from '../util/decorationSway.js';
import {
  DECO_COPY, DECO_COPY_HEAD, DECO_COPY_WORDS, DECO_HEAD, DECO_SWAY_BASE_BIT, DECO_SWAY_MODE_MASK, DECO_SWAY_REBASE_MS, decoSwayClocks, decoSwayPhase,
  decoSwayRate,
} from './decorationGpuSway.js';

/** Slots a texture row holds: 1 024, two texels each (2 048 texels wide). */
export const DECO_COPY_TEX_SLOTS = 1024;
/** The copy texture's width in RGBA32 texels. */
export const DECO_COPY_TEX_WIDTH = DECO_COPY_TEX_SLOTS * (DECO_COPY_WORDS / 4);
/** Slots a frame walks to move rows onto a new clock base: a million in about a second at 60 fps. */
export const DECO_REBASE_SHARE = 16384;

const ROW_WORDS = DECO_COPY_TEX_SLOTS * DECO_COPY_WORDS;

export class DecorationCopy {
  /**
   * @param {number} maxDecorations
   * @param {object|null} ops - the GPU: WebGL { make(bits, width, rows, label), upload(source, bits, width, rows, y0,
   *   count) }, WebGPU { makeBuffer(bits, label), writeRange(source, bits, byteOffset, bytes) }; null keeps the copy on
   *   the CPU (tests). `destroy` on what they make releases it.
   */
  constructor(maxDecorations, ops = null) {
    this.slots = Math.max(0, maxDecorations | 0);
    this.texRows = Math.max(1, Math.ceil((this.slots + DECO_COPY_HEAD) / DECO_COPY_TEX_SLOTS));
    /** The rows, as the GPU reads them (u32 words; `f` the same bytes as floats). */
    this.u = new Uint32Array(this.texRows * ROW_WORDS);
    this.f = new Float32Array(this.u.buffer);
    this.ops = ops;
    /** What the programs bind (a texture source, or a storage buffer), made on the first send. */
    this.source = null;
    /** The texture rows written since the last send (1 each). */
    this._dirtyRows = new Uint8Array(this.texRows);
    this._anyDirty = true;
    /** This frame's marked slots (DecorationMarks.take). */
    this.changed = new Uint32Array(this.slots);
    this.changedCount = 0;
    /** The sway's two clock bases (sim ms) and the newer one's number; -1: no frame yet. */
    this.bases = new Float64Array(2);
    this.newest = -1;
    /** The next slot the move to the newer base writes, or this.slots when none is under way. */
    this._rebaseAt = this.slots;
    /** The frame's clocks for the programs (decoSwayClocks). */
    this.clocks = new Float32Array(2);
    /** The zoom's fade the header holds (1: decorations whole). */
    this.fade = 1;
  }

  /**
   * Slot i's first word in u and f.
   * @param {number} i
   * @returns {number}
   */
  rowAt(i) {
    return (i + DECO_COPY_HEAD) * DECO_COPY_WORDS;
  }

  /**
   * The frame at sim time `now` (ms): the marked slots' rows written (their numbers in `changed`, `changedCount`), a share
   * of the move to a new clock base, and the clocks and the zoom's fade `fade` in the header. Returns how many slots were
   * marked.
   * @param {number} now
   * @param {number} [fade]
   * @returns {number}
   */
  takeMarks(now, fade = 1) {
    if (this.newest < 0) {
      this.bases[0] = Math.floor(now);
      this.bases[1] = this.bases[0];
      this.newest = 0;
    } else if (now - this.bases[this.newest] >= DECO_SWAY_REBASE_MS) {
      this.newest ^= 1;
      this.bases[this.newest] = Math.floor(now);
      this._rebaseAt = 0;
    }
    const n = DecorationMarks.take(this.changed);
    for (let k = 0; k < n; k++) this.writeRow(this.changed[k]);
    this.changedCount = n;
    if (this._rebaseAt < this.slots) this._rebaseShare();
    decoSwayClocks(now, this.bases[0], this.bases[1], this.clocks);
    this._writeHead(fade);
    return n;
  }

  /** The header's words: the clocks, the fade; texture row 0 goes up with them. */
  _writeHead(fade) {
    const f = this.f;
    f[DECO_HEAD.CLOCK0] = this.clocks[0];
    f[DECO_HEAD.CLOCK1] = this.clocks[1];
    f[DECO_HEAD.FADE] = fade;
    this.fade = fade;
    this._dirtyRows[0] = 1;
    this._anyDirty = true;
  }

  /** Every row written again (a new GPU, a scene's decorations loaded before the copy was made). */
  writeAll() {
    for (let i = 0; i < this.slots; i++) this.writeRow(i);
  }

  /** The next DECO_REBASE_SHARE slots that sway from the older base, written from the newer one. */
  _rebaseShare() {
    const end = Math.min(this.slots, this._rebaseAt + DECO_REBASE_SHARE);
    const u = this.u;
    const bit = this.newest === 1 ? DECO_SWAY_BASE_BIT : 0;
    for (let i = this._rebaseAt; i < end; i++) {
      const flags = u[(i + DECO_COPY_HEAD) * DECO_COPY_WORDS + DECO_COPY.FLAGS];
      if ((flags & DECO_SWAY_MODE_MASK) !== SWAY_OFF && (flags & DECO_SWAY_BASE_BIT) !== bit) this.writeRow(i);
    }
    this._rebaseAt = end;
  }

  /**
   * Slot `i`'s row from its columns, on the newer clock base; a slot that is not live or has a parent gets an empty row.
   * @param {number} i
   */
  writeRow(i) {
    const D = DecorationComponent;
    const at = (i + DECO_COPY_HEAD) * DECO_COPY_WORDS;
    const u = this.u;
    const f = this.f;
    const tex = ((i + DECO_COPY_HEAD) / DECO_COPY_TEX_SLOTS) | 0;
    this._dirtyRows[tex] = 1;
    this._anyDirty = true;
    if (D.active[i] === 0 || D.parentEntityIndex[i] !== decorationNoParent()) {
      for (let k = 0; k < DECO_COPY_WORDS; k++) u[at + k] = 0;
      return;
    }
    const base = this.bases[this.newest < 0 ? 0 : this.newest];
    f[at + DECO_COPY.X] = D.x[i] + D.offsetX[i];
    f[at + DECO_COPY.Y] = D.y[i] + D.offsetY[i];
    f[at + DECO_COPY.C] = D.baseRotC[i];
    f[at + DECO_COPY.S] = D.baseRotS[i];
    const mode = D.sway[i] & DECO_SWAY_MODE_MASK;
    const rate = decoSwayRate(D.swayFrequency[i]);
    f[at + DECO_COPY.AMP] = D.swayAmplitude[i];
    f[at + DECO_COPY.RATE] = rate;
    f[at + DECO_COPY.PHASE] = mode === SWAY_IMPULSE ? D.swayStart[i] - base : decoSwayPhase(i, rate, base);
    u[at + DECO_COPY.FLAGS] = mode | (this.newest === 1 ? DECO_SWAY_BASE_BIT : 0);
  }

  /** The written texture rows to the GPU (the first call makes its copy there, every row). */
  upload() {
    const ops = this.ops;
    if (ops === null || !this._anyDirty) return;
    this._anyDirty = false;
    const dirty = this._dirtyRows;
    if (this.source === null) {
      this.source = ops.makeBuffer
        ? ops.makeBuffer(this.u, 'weed-decoration-copy')
        : ops.make(this.u, DECO_COPY_TEX_WIDTH, this.texRows, 'weed-decoration-copy');
      dirty.fill(0);
      return;
    }
    for (let r = 0; r < this.texRows;) {
      if (dirty[r] === 0) {
        r++;
        continue;
      }
      let e = r;
      while (e < this.texRows && dirty[e] !== 0) dirty[e++] = 0;
      if (ops.makeBuffer) ops.writeRange(this.source, this.u, r * ROW_WORDS * 4, (e - r) * ROW_WORDS * 4);
      else ops.upload(this.source, this.u, DECO_COPY_TEX_WIDTH, this.texRows, r, e - r);
      r = e;
    }
  }

  /** The GPU copy released (a lost device, the scene's end); the next upload makes it again. */
  destroy() {
    const s = this.source;
    this.source = null;
    this._dirtyRows.fill(1);
    this._anyDirty = true;
    if (s !== null && typeof s.destroy === 'function') s.destroy();
  }
}

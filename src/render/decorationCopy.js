// E-203: the renderer's copy of the decorations on the GPU, a row a pool slot (decorationGpuSway.js DECO_COPY: where it
// is drawn, its base facing, its sway), written from DecorationComponent when the slot is marked
// (src/core/decorationMarks.js) and sent when written: a field of grass that holds still sends nothing.
//
// The rows sit in texture rows of DECO_COPY_TEX_SLOTS slots (two RGBA32UI texels a slot, as the statics' texture lays
// its rows out); a frame sends the texture rows it wrote, a run at a time (WebGL: texSubImage2D; WebGPU: a storage
// buffer's range). The sway's clock bases move here too: past DECO_SWAY_REBASE_MS the older base jumps to now and the
// swaying rows are written again from it, DECO_REBASE_SHARE slots a frame, while those not yet written draw from theirs.
//
// Copy row 0 is the frame's header (decorationGpuSway.js DECO_HEAD: the clocks, the zoom's fade, and where the two regions
// below start); slot i is row i + DECO_COPY_HEAD (rowAt).
//
// DX-GPUDECO: an attached decoration is drawn from it too. Past the slot rows, each region on a texture row of its own:
// - the attach region, a texel a slot (decorationGpuSway.js DECO_ATTACH): an attached slot's parent + 1, its offset and
//   its place in its parent's run (setRunWord); a world slot's holds zeros. Its rows go up whole with the slot rows.
// - the parents region, two texels an entity (DECO_PARENT): each parent's pose, lift, foot and scale, written by the
//   renderer from pre-render's parents list (writeParent) where a word changed; its texture rows go up as spans, from the
//   first texel written in them to the last, so a still tree sends nothing and a moving car 32 bytes.
// The slot row of an attached slot holds its local place where a world one holds where it is drawn, and its FLAGS carry
// DECO_ATTACHED and DECO_INHERIT.

import { DecorationComponent } from '../components/decorationComponent.js';
import { decorationNoParent } from '../core/decorationPool.js';
import { DecorationMarks } from '../core/decorationMarks.js';
import { SWAY_IMPULSE, SWAY_OFF } from '../util/decorationSway.js';
import {
  DECO_ATTACH, DECO_ATTACHED, DECO_COPY, DECO_COPY_HEAD, DECO_COPY_WORDS, DECO_HEAD, DECO_INHERIT, DECO_PARENT_WORDS,
  DECO_SWAY_BASE_BIT, DECO_SWAY_MODE_MASK, DECO_SWAY_REBASE_MS, decoSwayClocks, decoSwayPhase, decoSwayRate,
} from './decorationGpuSway.js';

/** Slots a texture row holds: 1 024, two texels each (2 048 texels wide). */
export const DECO_COPY_TEX_SLOTS = 1024;
/** The copy texture's width in RGBA32 texels. */
export const DECO_COPY_TEX_WIDTH = DECO_COPY_TEX_SLOTS * (DECO_COPY_WORDS / 4);
/** A texture row's bytes (a WebGPU storage buffer holds the same rows end to end). */
export const DECO_COPY_ROW_BYTES = DECO_COPY_TEX_WIDTH * 16;
/** Slots a frame walks to move rows onto a new clock base: a million in about a second at 60 fps. */
export const DECO_REBASE_SHARE = 16384;

const ROW_WORDS = DECO_COPY_TEX_SLOTS * DECO_COPY_WORDS;
const TEX_SHIFT = 11;
const TEX_MASK = DECO_COPY_TEX_WIDTH - 1;
const PARENT_TEXELS = DECO_PARENT_WORDS / 4;
if (1 << TEX_SHIFT !== DECO_COPY_TEX_WIDTH) throw new Error('WeedJS: the decorations\' copy is 2 048 texels wide');

/**
 * DX-GPUDECO: the copy's texture rows for a pool of `maxDecorations` slots and `maxEntities` entities: the header and slot
 * rows, the attach region's and the parents region's.
 * @param {number} maxDecorations
 * @param {number} maxEntities
 * @returns {number}
 */
export function decorationCopyTexRows(maxDecorations, maxEntities) {
  const slots = Math.max(0, maxDecorations | 0);
  const entities = Math.max(0, maxEntities | 0);
  return Math.max(1, Math.ceil((slots + DECO_COPY_HEAD) / DECO_COPY_TEX_SLOTS))
    + Math.ceil(slots / DECO_COPY_TEX_WIDTH) + Math.ceil((entities * PARENT_TEXELS) / DECO_COPY_TEX_WIDTH);
}

/**
 * DX-GPUDECO: the load error for a copy of `texRows` texture rows (decorationCopyTexRows) the GPU cannot hold: on WebGL a
 * texture as tall as MAX_TEXTURE_SIZE (`maxTextureSize`); on WebGPU, pass maxStorageBufferBindingSize / DECO_COPY_ROW_BYTES.
 * Thrown, as rendererBackend.js assertKeyedStaticsFit throws for the keyed statics.
 * @param {number} texRows
 * @param {number} maxTextureSize
 */
export function assertDecorationCopyFits(texRows, maxTextureSize) {
  const rows = texRows | 0;
  const max = Math.floor(maxTextureSize);
  if (rows <= max && DECO_COPY_TEX_WIDTH <= max) return;
  throw new Error(`WeedJS: the decorations' copy needs ${rows} texture rows of ${DECO_COPY_TEX_WIDTH} texels `
    + `(decoration.maxDecorations and the entity pools: a parent's pose for each entity), but the GPU holds ${max}. `
    + 'Lower decoration.maxDecorations or the entity pools.');
}

export class DecorationCopy {
  /**
   * @param {number} maxDecorations
   * @param {number} maxEntities the entities a decoration may hang from (the parents region holds one pose each)
   * @param {object|null} [ops] - the GPU: WebGL { make(bits, width, rows, label), upload(source, bits, width, rows, y0,
   *   count), uploadSpan(source, bits, width, rows, y, x0, texels) }, WebGPU { makeBuffer(bits, label), writeRange(source,
   *   bits, byteOffset, bytes) }; null keeps the copy on the CPU (tests). `destroy` on what they make releases it.
   */
  constructor(maxDecorations, maxEntities = 0, ops = null) {
    this.slots = Math.max(0, maxDecorations | 0);
    this.entities = Math.max(0, maxEntities | 0);
    /** The header and slot rows. */
    this.slotTexRows = Math.max(1, Math.ceil((this.slots + DECO_COPY_HEAD) / DECO_COPY_TEX_SLOTS));
    /** DX-GPUDECO: each region's first texel (a texture row's first), as the header holds them. */
    this.attachAt = this.slotTexRows * DECO_COPY_TEX_WIDTH;
    this.parentsAt = this.attachAt + Math.ceil(this.slots / DECO_COPY_TEX_WIDTH) * DECO_COPY_TEX_WIDTH;
    /** The parents region's first texture row. */
    this.parentsRow = this.parentsAt >>> TEX_SHIFT;
    this.texRows = decorationCopyTexRows(this.slots, this.entities);
    /** The rows, as the GPU reads them (u32 words; `f` the same bytes as floats). */
    this.u = new Uint32Array(this.texRows * ROW_WORDS);
    this.f = new Float32Array(this.u.buffer);
    this.u[DECO_HEAD.ATTACH_AT] = this.attachAt;
    this.u[DECO_HEAD.PARENTS_AT] = this.parentsAt;
    this.ops = ops;
    /** What the programs bind (a texture source, or a storage buffer), made on the first send. */
    this.source = null;
    /** The texture rows written since the last send (1 each): the header, slot and attach rows. */
    this._dirtyRows = new Uint8Array(this.texRows);
    /** DX-GPUDECO: each parents texture row's written span since the last send, texels [lo, hi); lo >= hi: none. */
    this._spanLo = new Int32Array(this.texRows).fill(DECO_COPY_TEX_WIDTH);
    this._spanHi = new Int32Array(this.texRows);
    this._anyDirty = true;
    /** writeParent's words before they are compared with the copy's (its float32 bits). */
    this._parentU = new Uint32Array(DECO_PARENT_WORDS);
    this._parentF = new Float32Array(this._parentU.buffer);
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
   * DX-GPUDECO: slot i's attach texel's first word in u and f.
   * @param {number} i
   * @returns {number}
   */
  attachWordAt(i) {
    return (this.attachAt + i) * 4;
  }

  /**
   * DX-GPUDECO: entity e's first parent word in u and f.
   * @param {number} e
   * @returns {number}
   */
  parentWordAt(e) {
    return (this.parentsAt + e * PARENT_TEXELS) * 4;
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
    this.changedCount = n;
    if (this._rebaseAt < this.slots) this._rebaseShare();
    decoSwayClocks(now, this.bases[0], this.bases[1], this.clocks);
    this._writeHead(fade);
    // Last: a scene's first frame writes every slot here, and V8 leaves the code it makes of a loop in such a call at the
    // first line after it that had not run yet, in every frame from then on (N-735).
    for (let k = 0; k < n; k++) this.writeRow(this.changed[k]);
    return n;
  }

  /** The header's words: the clocks, the fade; texture row 0 goes up with them (the regions' words never change). */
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
   * Slot `i`'s row from its columns, on the newer clock base, and its attach texel: a world slot's place is where it is
   * drawn (x, y plus its offset) and its attach texel zeros; an attached one's is its local place, its attach texel its
   * parent + 1 and its offset. A slot that is not live gets an empty row and attach texel. The attach texel's texture row
   * goes up only when a word of it changed.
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
    const a = (this.attachAt + i) * 4;
    if (D.active[i] === 0) {
      for (let k = 0; k < DECO_COPY_WORDS; k++) u[at + k] = 0;
      this._clearAttach(i, a);
      return;
    }
    const p = D.parentEntityIndex[i];
    let attached = 0;
    if (p !== decorationNoParent()) {
      attached = DECO_ATTACHED | (D.inheritParentRotation[i] !== 0 ? DECO_INHERIT : 0);
      f[at + DECO_COPY.X] = D.localX[i];
      f[at + DECO_COPY.Y] = D.localY[i];
      const ox = D.offsetX[i];
      const oy = D.offsetY[i];
      const was0 = u[a];
      const was1 = u[a + 1];
      const was2 = u[a + 2];
      u[a + DECO_ATTACH.PARENT] = p + 1;
      f[a + DECO_ATTACH.OFFSET_X] = ox;
      f[a + DECO_ATTACH.OFFSET_Y] = oy;
      // Its RUN word stays: the runs write it once they are filed (decorationGpuDraw.js _fileMarks, setRunWord).
      if (u[a] !== was0 || u[a + 1] !== was1 || u[a + 2] !== was2) this._dirtyRows[(this.attachAt + i) >>> TEX_SHIFT] = 1;
    } else {
      f[at + DECO_COPY.X] = D.x[i] + D.offsetX[i];
      f[at + DECO_COPY.Y] = D.y[i] + D.offsetY[i];
      this._clearAttach(i, a);
    }
    const base = this.bases[this.newest < 0 ? 0 : this.newest];
    f[at + DECO_COPY.C] = D.baseRotC[i];
    f[at + DECO_COPY.S] = D.baseRotS[i];
    const mode = D.sway[i] & DECO_SWAY_MODE_MASK;
    const rate = decoSwayRate(D.swayFrequency[i]);
    f[at + DECO_COPY.AMP] = D.swayAmplitude[i];
    f[at + DECO_COPY.RATE] = rate;
    f[at + DECO_COPY.PHASE] = mode === SWAY_IMPULSE ? D.swayStart[i] - base : decoSwayPhase(i, rate, base);
    u[at + DECO_COPY.FLAGS] = mode | (this.newest === 1 ? DECO_SWAY_BASE_BIT : 0) | attached;
  }

  /**
   * DX-GPUDECO: slot i's place in its parent's run (the attach texel's RUN word: decorationGpuSway.js DECO_ATTACH, written
   * by DecorationRuns.takeRanks); its texture row goes up when it changed.
   * @param {number} i
   * @param {number} word
   */
  setRunWord(i, word) {
    const a = (this.attachAt + i) * 4 + DECO_ATTACH.RUN;
    if (this.u[a] === word) return;
    this.u[a] = word;
    this._dirtyRows[(this.attachAt + i) >>> TEX_SHIFT] = 1;
    this._anyDirty = true;
  }

  /** Slot i's attach texel (first word `a`) emptied; its texture row goes up if it held anything. */
  _clearAttach(i, a) {
    const u = this.u;
    if ((u[a] | u[a + 1] | u[a + 2] | u[a + 3]) === 0) return;
    u[a] = 0;
    u[a + 1] = 0;
    u[a + 2] = 0;
    u[a + 3] = 0;
    this._dirtyRows[(this.attachAt + i) >>> TEX_SHIFT] = 1;
  }

  /**
   * DX-GPUDECO: entity e's parent texels (decorationGpuSway.js DECO_PARENT): its pose x, y, rotC, rotS, its lift, the
   * foot its decorations' depth stands on, its drawn scale (a flip its sign). Returns whether a word changed (as float32
   * bits); only then is it written and its texture row's span grown to it. e below the copy's entities.
   * @returns {boolean}
   */
  writeParent(e, x, y, c, s, lift, foot, sx, sy) {
    const nf = this._parentF;
    nf[0] = x;
    nf[1] = y;
    nf[2] = c;
    nf[3] = s;
    nf[4] = lift;
    nf[5] = foot;
    nf[6] = sx;
    nf[7] = sy;
    const nu = this._parentU;
    const u = this.u;
    const t = this.parentsAt + e * PARENT_TEXELS;
    const w = t * 4;
    if (nu[0] === u[w] && nu[1] === u[w + 1] && nu[2] === u[w + 2] && nu[3] === u[w + 3]
      && nu[4] === u[w + 4] && nu[5] === u[w + 5] && nu[6] === u[w + 6] && nu[7] === u[w + 7]) return false;
    for (let k = 0; k < DECO_PARENT_WORDS; k++) u[w + k] = nu[k];
    const row = t >>> TEX_SHIFT;
    const x0 = t & TEX_MASK;
    if (x0 < this._spanLo[row]) this._spanLo[row] = x0;
    if (x0 + PARENT_TEXELS > this._spanHi[row]) this._spanHi[row] = x0 + PARENT_TEXELS;
    this._anyDirty = true;
    return true;
  }

  /**
   * The written texture rows to the GPU (the first call makes its copy there, every row): the header, slot and attach
   * rows whole, a run of rows at a time; each parents row from the first texel written in it to the last (WebGPU: one
   * range for a run of rows with spans).
   */
  upload() {
    const ops = this.ops;
    if (ops === null || !this._anyDirty) return;
    this._anyDirty = false;
    const dirty = this._dirtyRows;
    const lo = this._spanLo;
    const hi = this._spanHi;
    if (this.source === null) {
      this.source = ops.makeBuffer
        ? ops.makeBuffer(this.u, 'weed-decoration-copy')
        : ops.make(this.u, DECO_COPY_TEX_WIDTH, this.texRows, 'weed-decoration-copy');
      dirty.fill(0);
      lo.fill(DECO_COPY_TEX_WIDTH);
      hi.fill(0);
      return;
    }
    const gpu = !!ops.makeBuffer;
    const end = this.parentsRow;
    for (let r = 0; r < end;) {
      if (dirty[r] === 0) {
        r++;
        continue;
      }
      let e = r;
      while (e < end && dirty[e] !== 0) dirty[e++] = 0;
      if (gpu) ops.writeRange(this.source, this.u, r * ROW_WORDS * 4, (e - r) * ROW_WORDS * 4);
      else ops.upload(this.source, this.u, DECO_COPY_TEX_WIDTH, this.texRows, r, e - r);
      r = e;
    }
    for (let r = end; r < this.texRows;) {
      if (lo[r] >= hi[r]) {
        r++;
        continue;
      }
      if (!gpu) {
        ops.uploadSpan(this.source, this.u, DECO_COPY_TEX_WIDTH, this.texRows, r, lo[r], hi[r] - lo[r]);
        lo[r] = DECO_COPY_TEX_WIDTH;
        hi[r] = 0;
        r++;
        continue;
      }
      const first = r * DECO_COPY_TEX_WIDTH + lo[r];
      let e = r;
      let last = first;
      while (e < this.texRows && lo[e] < hi[e]) {
        last = e * DECO_COPY_TEX_WIDTH + hi[e];
        lo[e] = DECO_COPY_TEX_WIDTH;
        hi[e] = 0;
        e++;
      }
      ops.writeRange(this.source, this.u, first * 16, (last - first) * 16);
      r = e;
    }
  }

  /** The GPU copy released (a lost device, the scene's end); the next upload makes it again. */
  destroy() {
    const s = this.source;
    this.source = null;
    this._dirtyRows.fill(1);
    this._spanLo.fill(DECO_COPY_TEX_WIDTH);
    this._spanHi.fill(0);
    this._anyDirty = true;
    if (s !== null && typeof s.destroy === 'function') s.destroy();
  }
}

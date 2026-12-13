// E-203: what the renderer keeps to draw the world's decorations from their copy on the GPU (decorationCopy.js), beside
// the copy: their chunks in painter order (decorationChunks.js), the statics rows their marks owe (decorationStatics.js)
// and each frame's gather of the decorations in view, which the entities' keyed batch merges into its instance stream
// (decorationStreamMerge.js).
//
// A decoration is drawn so when it has no parent and its layer mask sends it to the main collector alone (no bit of
// `elsewhere`: the sprite-queue layers but the entities'): decorationOnGpu. Every other one (attached, or in a custom
// layer) stays where it was: the particle worker tests and sways it, pre-render collects and emits it.

import { DecorationComponent } from '../components/decorationComponent.js';
import { decorationNoParent } from '../core/decorationPool.js';
import { DecorationChunks } from './decorationChunks.js';
import { writeDecorationStatics } from './decorationStatics.js';
import { GPU_KEYED_ROW_WORDS } from './gpuPackClient.js';

/** Statics rows written in one go (a scatter's worth). */
const STATICS_BATCH = 4096;

/**
 * Whether decoration `i` is drawn from the GPU's copy: live, no parent, and no layer bit of `elsewhere`.
 * @param {number} i
 * @param {number} elsewhere
 * @returns {boolean}
 */
export function decorationOnGpu(i, elsewhere) {
  const D = DecorationComponent;
  return D.active[i] !== 0 && D.parentEntityIndex[i] === decorationNoParent() && (D.layerMask[i] & elsewhere) === 0;
}

export class DecorationGpuDraw {
  /**
   * @param {number} maxDecorations
   * @param {number} worldWidth
   * @param {number} worldHeight
   */
  constructor(maxDecorations, worldWidth, worldHeight) {
    this.slots = Math.max(0, maxDecorations | 0);
    this.chunks = new DecorationChunks(this.slots, worldWidth, worldHeight);
    /** The layer bits that take a decoration to another collector (Layer._spriteQueueBits but the entities'). */
    this.elsewhere = 0;
    this._keep = (i) => decorationOnGpu(i, this.elsewhere);
    /** The slots whose statics are owed (each once: `_owed` marks them), and whether every slot's are. */
    this._owedList = new Uint32Array(this.slots);
    this._owed = new Uint8Array(this.slots);
    this._owedCount = 0;
    this._owedAll = true;
    this._records = new Uint32Array(STATICS_BATCH * GPU_KEYED_ROW_WORDS);
    this._recordsF = new Float32Array(this._records.buffer);
    /** The batch the owed statics went to last: another one (made again) is owed every slot's. */
    this._staticsBatch = null;
    /** Statics written whose texture was not found (the emit's warning, said once). */
    this._warnedTexture = false;
    /** This frame's gather: the slots in painter order and their float32 keys, how many. */
    this.gathered = new Uint32Array(0);
    this.gatheredKeys = new Float32Array(0);
    this.count = 0;
    /** Whether the last gather's list differs from the one before (a frame that keeps it can keep its stream). */
    this.changed = true;
    /** Moved by every gather whose list differs from the one before: a stream merged at this version holds the list. */
    this.version = 0;
    /** Moved by every frame whose copy took marks (an owner changed: a merged stream's G-buffer words may be stale). */
    this.marksVersion = 0;
    this._all = new Uint32Array(0);
  }

  /**
   * The slots the copy took this frame (`changed[0..n)`), filed again in their chunks and owed their statics.
   * @param {Uint32Array} changed
   * @param {number} n
   */
  takeChanged(changed, n) {
    if (n === 0) return;
    this.marksVersion++;
    this.chunks.update(changed, n, this._keep);
    if (this._owedAll) return;
    const owed = this._owed;
    const list = this._owedList;
    let c = this._owedCount;
    for (let k = 0; k < n; k++) {
      const i = changed[k];
      if (owed[i] === 0) {
        owed[i] = 1;
        list[c++] = i;
      }
    }
    this._owedCount = c;
  }

  /** Every slot filed again and owed its statics (the copy written whole, the layers' bits changed). */
  takeAll() {
    if (this._all.length !== this.slots) {
      this._all = new Uint32Array(this.slots);
      for (let i = 0; i < this.slots; i++) this._all[i] = i;
    }
    this.chunks.update(this._all, this.slots, this._keep);
    this._owedAll = true;
    this.marksVersion++;
  }

  /**
   * The owed statics rows into `batch` (InstancedSpriteBatch.writeDecorationStatics), with the terms they read
   * (decorationStatics.js DecoStaticsTerms). A batch other than the last one's gets every drawn slot's.
   * @param {object} batch
   * @param {import('./decorationStatics.js').DecoStaticsTerms} terms
   */
  flushStatics(batch, terms) {
    if (batch !== this._staticsBatch) {
      this._staticsBatch = batch;
      this._owedAll = true;
    }
    const all = this._owedAll;
    const n = all ? this.slots : this._owedCount;
    if (n === 0) return;
    const keep = this._keep;
    const list = this._owedList;
    const owed = this._owed;
    const u = this._records;
    const f = this._recordsF;
    let r = 0;
    let missing = false;
    for (let k = 0; k < n; k++) {
      const i = all ? k : list[k];
      owed[i] = 0;
      if (!keep(i)) continue;
      missing = !writeDecorationStatics(i, u, f, r * GPU_KEYED_ROW_WORDS, terms) || missing;
      if (++r === STATICS_BATCH) {
        batch.writeDecorationStatics(u, r);
        r = 0;
      }
    }
    if (r > 0) batch.writeDecorationStatics(u, r);
    this._owedCount = 0;
    this._owedAll = false;
    if (missing && !this._warnedTexture) {
      this._warnedTexture = true;
      console.warn('[WeedJS] A decoration\'s texture has no first frame in the atlas: it draws nothing.');
    }
  }

  /**
   * This frame's decorations: those whose position (x, y) lies in the world rectangle [minX, maxX] x [minY, maxY] (the
   * view grown as the particle worker's screen test grows it), gathered from their chunks in painter order, at most
   * `cap`.
   * @param {number} minX
   * @param {number} minY
   * @param {number} maxX
   * @param {number} maxY
   * @param {number} cap
   * @returns {number}
   */
  gather(minX, minY, maxX, maxY, cap) {
    if (this.gathered.length !== cap) {
      this.gathered = new Uint32Array(cap);
      this.gatheredKeys = new Float32Array(cap);
    }
    const n = this.chunks.gather(minX, minY, maxX, maxY, this.gathered, this.gatheredKeys);
    this.changed = this.chunks.changed;
    if (this.changed) this.version++;
    this.count = n;
    return n;
  }

  /** Nothing drawn this frame. */
  clearGather() {
    this.changed = this.count !== 0;
    if (this.changed) this.version++;
    this.count = 0;
  }
}

/**
 * Whether the scene draws its world decorations from the GPU's copy: its keyed statics have a key for every pool slot
 * (pre-render's emit lays them out past the entities for a keyed scene). Every worker reads it from the same layout.
 * @param {{ emit?: { keyedDecorations?: number } }|null|undefined} renderQueueLayout
 * @param {number} maxDecorations
 * @returns {boolean}
 */
export function decorationsOnGpu(renderQueueLayout, maxDecorations) {
  const emit = renderQueueLayout?.emit;
  return (maxDecorations | 0) > 0 && !!emit && (emit.keyedDecorations | 0) >= (maxDecorations | 0);
}

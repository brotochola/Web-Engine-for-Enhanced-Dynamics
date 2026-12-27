// DX-GPUDECO (docs/internal/GPU_DECORATIONS_PLAN.md, design 7 and 9; E-203 before it): what the renderer keeps to draw
// every decoration from its copy on the GPU (decorationCopy.js), beside the copy. Every live decoration is drawn so:
//   - a world one (no parent) from the chunks of each sprite-queue layer it is on (decorationChunks.js), in painter order;
//   - an attached one from its parent's run (decorationRuns.js), laid out each frame behind the parents pre-render listed
//     near the view (parentPoseList.js), whose poses this module writes into the copy for the frame the entities draw;
//   - the statics rows of every slot its marks owe (decorationStatics.js), written into the entities' keyed statics,
//     which every layer's batch shares.
// Each layer's frame gathers its world decorations in view and its parents' runs, merged into one list in key order that
// its keyed batch merges into its instance stream (decorationStreamMerge.js).
//
// A decoration is on the layers whose bits its mask holds among the sprite-queue layers, or on the entities' when it holds
// none of them (pre-render's collectRenderable rule). An attached one is on its parent's sprite layer (addDecoration sets
// its mask so). Whether a slot is attached, and to whom, is its copy row's (DECO_ATTACHED, its attach texel), the copy the
// GPU draws from; its layers, sortOffsetY and innerZ are read from its columns when it is marked.

import { DecorationComponent } from '../components/decorationComponent.js';
import { DecorationMarks } from '../core/decorationMarks.js';
import { DECORATION_Y_SORT_SCALE } from '../util/configDefaults.js';
import { PARENT_POSE, PARENT_POSE_FLOATS } from '../util/parentPoseList.js';
import { DecorationChunks } from './decorationChunks.js';
import { DECO_ATTACHED, DECO_COPY, DECO_COPY_HEAD, DECO_COPY_WORDS, DECO_HEAD, DECO_RUN_COUNT_SHIFT } from './decorationGpuSway.js';
import { DecorationRuns, expandRuns, mergeDecorationLists, parentSortScratch, sortParents } from './decorationRuns.js';
import { decorationTintWord, writeDecorationStatics } from './decorationStatics.js';
import { GPU_KEYED_ROW_WORDS, GPU_KEYED_TINT_WORDS } from './gpuPackClient.js';

/** Statics rows written in one go (a scatter's worth). */
const STATICS_BATCH = 4096;
const NONE = -1;
/** An attach texel's words (RGBA32UI): parent + 1, offsetX, offsetY, 0. */
const ATTACH_TEXEL_WORDS = 4;
const MAX_LAYERS = 32;
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_F32 = new Float32Array(0);

/**
 * Whether decoration `i` is drawn from the GPU's copy: every live one is.
 * @param {number} i
 * @returns {boolean}
 */
export function decorationOnGpu(i) {
  return DecorationComponent.active[i] !== 0;
}

export class DecorationGpuDraw {
  /**
   * @param {object} copy the decorations' copy (decorationCopy.js DecorationCopy: slots, u, changed, changedCount)
   * @param {number} worldWidth
   * @param {number} worldHeight
   * @param {number} maxEntities
   * @param {number} queueBits the sprite-queue layers' bits (Layer._spriteQueueBits)
   * @param {number} entitiesId the entities' layer (Layer.entitiesId)
   */
  constructor(copy, worldWidth, worldHeight, maxEntities, queueBits, entitiesId) {
    this.copy = copy;
    this.slots = Math.max(0, copy.slots | 0);
    this.worldWidth = +worldWidth || 0;
    this.worldHeight = +worldHeight || 0;
    this.queueBits = queueBits >>> 0;
    this.entitiesId = entitiesId | 0;
    this.entitiesBit = (1 << this.entitiesId) >>> 0;
    /** Each slot's sprite-queue layers, from its columns when it was marked (the entities' bit when it names none). */
    this.maskOf = new Uint32Array(this.slots);
    /** The attached slots in their parents' runs, and a version moved by every change to them (a run, a mask). */
    this.runs = new DecorationRuns(this.slots, maxEntities);
    this.attachedVersion = 0;
    /** A run's places into the copy (DecorationRuns.takeRanks' write): its attach texels' RUN words. */
    this._writeRun = (s, word) => this.copy.setRunWord(s, word);
    /** Each sprite-queue layer's decorations (DecorationLayerDraw), made when a decoration first holds its bit. */
    this.layers = new Array(MAX_LAYERS).fill(null);
    this.layers[this.entitiesId] = new DecorationLayerDraw(this, this.entitiesId);
    this._layerBits = this.entitiesBit;
    /** The entities' layer's chunks (their per-slot keys: placeMark.js entityZones reads them). */
    this.chunks = this.layers[this.entitiesId].chunks;
    /** The slots whose statics are owed (each once: `_owed` marks them), and whether every slot's are. */
    this._owedList = new Uint32Array(this.slots);
    this._owed = new Uint8Array(this.slots);
    this._owedCount = 0;
    this._owedAll = true;
    this._records = new Uint32Array(STATICS_BATCH * GPU_KEYED_ROW_WORDS);
    this._recordsF = new Float32Array(this._records.buffer);
    // The slots owed their tint word alone (an alpha or a tint set: DecorationMarks.takeTints), the marks taken there,
    // and the tint updates written for the batch.
    this._tintList = new Uint32Array(this.slots);
    this._tintOwed = new Uint8Array(this.slots);
    this._tintCount = 0;
    this._tintTaken = new Uint32Array(this.slots);
    this._tintWords = new Uint32Array(STATICS_BATCH * GPU_KEYED_TINT_WORDS);
    /** The batch the owed statics went to last: another one (made again) is owed every slot's. */
    this._staticsBatch = null;
    /** Statics written whose texture was not found (the emit's warning, said once). */
    this._warnedTexture = false;
    /** Moved by every frame whose copy took marks (an owner changed: a merged stream's G-buffer words may be stale). */
    this.marksVersion = 0;
    this._all = new Uint32Array(0);
    /**
     * This frame's parents (C2), taken with the queue frame: how many, each one's entity and pose (PARENT_POSE_FLOATS:
     * key, x, y, rotC, rotS, z, foot, scaleX, scaleY), its key apart (and its bits), and the list's indexes in key order.
     * `parentsVersion` moves when the entities or the keys differ from the frame before's.
     */
    this.parentCount = 0;
    this.parentEntity = new Int32Array(0);
    this.parentPose = new Float32Array(0);
    this.parentKey = new Float32Array(0);
    this._parentKeyBits = new Uint32Array(0);
    this.parentOrder = new Int32Array(0);
    this.parentsVersion = 0;
    this._parentSort = parentSortScratch(0);
  }

  /**
   * The slots the copy took this frame (its `changed`, `changedCount`): their layers and runs from their rows and
   * columns, filed again in every layer's chunks, and owed their statics.
   */
  takeChanged() {
    const copy = this.copy;
    const n = copy.changedCount | 0;
    if (n === 0) return;
    const changed = copy.changed;
    this.marksVersion++;
    const seen = this._fileMarks(changed, n);
    this.runs.takeRanks(this._writeRun, DECO_RUN_COUNT_SHIFT);
    if ((seen & ~this._layerBits) !== 0) this._makeLayers(seen);
    const layers = this.layers;
    for (let l = 0; l < MAX_LAYERS; l++) {
      const layer = layers[l];
      if (layer !== null) layer.chunks.update(changed, n, layer.keep);
    }
    if (this._owedAll) return;
    const owed = this._owed;
    const list = this._owedList;
    // Counted in the loop, with nothing after it: a call may go over every slot, and V8 would leave the code it makes of the
    // loop there at the first line after it that had not run yet, in every frame from then on (N-735).
    for (let k = 0; k < n; k++) {
      const i = changed[k];
      if (owed[i] === 0) {
        owed[i] = 1;
        list[this._owedCount++] = i;
      }
    }
  }

  /** The slots whose alpha or tint alone changed since the last frame (DecorationMarks.takeTints): owed their tint word. */
  takeTints() {
    const taken = this._tintTaken;
    const n = DecorationMarks.takeTints(taken);
    if (n === 0 || this._owedAll) return;
    const owed = this._tintOwed;
    const list = this._tintList;
    let c = this._tintCount;
    for (let k = 0; k < n; k++) {
      const i = taken[k];
      if (owed[i] === 0) {
        owed[i] = 1;
        list[c++] = i;
      }
    }
    this._tintCount = c;
  }

  /** Every slot filed again and owed its statics (the copy written whole, the statics' terms changed). */
  takeAll() {
    const all = this._allSlots();
    this.runs.clear();
    const seen = this._fileMarks(all, this.slots);
    this.runs.takeRanks(this._writeRun, DECO_RUN_COUNT_SHIFT);
    this.attachedVersion++;
    if ((seen & ~this._layerBits) !== 0) this._makeLayers(seen);
    for (let l = 0; l < MAX_LAYERS; l++) {
      const layer = this.layers[l];
      if (layer !== null) layer.chunks.update(all, this.slots, layer.keep);
    }
    this._owedAll = true;
    this.marksVersion++;
  }

  _allSlots() {
    if (this._all.length !== this.slots) {
      this._all = new Uint32Array(this.slots);
      for (let i = 0; i < this.slots; i++) this._all[i] = i;
    }
    return this._all;
  }

  /**
   * Slots `list[0..n)`: each one's layers from its column, and its run from its copy row (the parent its attach texel
   * names, at its rel). Returns the layer bits the live ones hold. The caller then puts the places in the runs that changed
   * into the copy (takeRanks: the RUN words pixel depth's painter step counts from): nothing follows the loop here (N-735).
   */
  _fileMarks(list, n) {
    const D = DecorationComponent;
    const u = this.copy.u;
    const attachAt = u[DECO_HEAD.ATTACH_AT] >>> 0;
    const queueBits = this.queueBits;
    const entitiesBit = this.entitiesBit;
    const maskOf = this.maskOf;
    const runs = this.runs;
    const entities = runs.entities;
    let seen = 0;
    for (let k = 0; k < n; k++) {
      const s = list[k];
      const m = D.layerMask[s] & queueBits;
      const mask = m === 0 ? entitiesBit : m;
      if (D.active[s] !== 0) seen |= mask;
      let parent = NONE;
      if ((u[(s + DECO_COPY_HEAD) * DECO_COPY_WORDS + DECO_COPY.FLAGS] & DECO_ATTACHED) !== 0) {
        parent = u[(attachAt + s) * ATTACH_TEXEL_WORDS] - 1;
        if (parent < 0 || parent >= entities) parent = NONE;
      }
      if (parent !== NONE && maskOf[s] !== mask) this.attachedVersion++;
      maskOf[s] = mask;
      if (runs.file(s, parent, D.sortOffsetY[s] * DECORATION_Y_SORT_SCALE + D.innerZ[s])) this.attachedVersion++;
    }
    return seen;
  }

  /** A layer's decorations made for each of `bits` that has none: every slot filed in its chunks. */
  _makeLayers(bits) {
    const fresh = (bits & ~this._layerBits) >>> 0;
    for (let l = 0; l < MAX_LAYERS; l++) {
      if (((fresh >>> l) & 1) === 0) continue;
      const layer = new DecorationLayerDraw(this, l);
      this.layers[l] = layer;
      layer.chunks.update(this._allSlots(), this.slots, layer.keep);
    }
    this._layerBits = (this._layerBits | fresh) >>> 0;
  }

  /**
   * Layer `layerId`'s decorations (null: no decoration has been on it).
   * @param {number} layerId
   * @returns {DecorationLayerDraw|null}
   */
  layer(layerId) {
    return layerId >= 0 && layerId < MAX_LAYERS ? this.layers[layerId] : null;
  }

  /** Whether slot `i` is attached in the copy the GPU draws from (its row's DECO_ATTACHED). */
  attachedRow(i) {
    return (this.copy.u[(i + DECO_COPY_HEAD) * DECO_COPY_WORDS + DECO_COPY.FLAGS] & DECO_ATTACHED) !== 0;
  }

  /**
   * The owed statics rows into `batch` (InstancedSpriteBatch.writeDecorationStatics), with the terms they read
   * (decorationStatics.js DecoStaticsTerms): every live slot's, world-owned or attached. A batch other than the last
   * one's gets every live slot's.
   * @param {object} batch
   * @param {import('./decorationStatics.js').DecoStaticsTerms} terms
   */
  flushStatics(batch, terms) {
    if (batch !== this._staticsBatch) {
      this._staticsBatch = batch;
      this._owedAll = true;
    }
    if (this._tintCount > 0) this._flushTints(batch, terms.keyBase);
    const all = this._owedAll;
    const n = all ? this.slots : this._owedCount;
    if (n === 0) return;
    const list = this._owedList;
    const owed = this._owed;
    const u = this._records;
    const f = this._recordsF;
    let r = 0;
    let missing = false;
    for (let k = 0; k < n; k++) {
      const i = all ? k : list[k];
      owed[i] = 0;
      if (!decorationOnGpu(i)) continue;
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
   * The owed tint words into `batch` (InstancedSpriteBatch.writeDecorationTints), before the rows: a slot owed its row
   * (or every slot, a batch other than the last one's) takes its tint with it. A batch with no tint updates' copy owes
   * the slots their rows instead.
   * @param {object} batch
   * @param {number} keyBase
   */
  _flushTints(batch, keyBase) {
    const list = this._tintList;
    const n = this._tintCount;
    const tintOwed = this._tintOwed;
    const owed = this._owed;
    const all = this._owedAll;
    const words = this._tintWords;
    this._tintCount = 0;
    let r = 0;
    for (let k = 0; k < n; k++) {
      const i = list[k];
      tintOwed[i] = 0;
      if (all || owed[i] !== 0 || !decorationOnGpu(i)) continue;
      words[r * GPU_KEYED_TINT_WORDS] = keyBase + i;
      words[r * GPU_KEYED_TINT_WORDS + 1] = decorationTintWord(i);
      if (++r === STATICS_BATCH) {
        if (!batch.writeDecorationTints(words, r)) this._oweRows(words, r, keyBase);
        r = 0;
      }
    }
    if (r > 0 && !batch.writeDecorationTints(words, r)) this._oweRows(words, r, keyBase);
  }

  /** The `r` slots of tint updates `words` owed their rows (a batch that takes no tint updates). */
  _oweRows(words, r, keyBase) {
    const owed = this._owed;
    const list = this._owedList;
    let c = this._owedCount;
    for (let k = 0; k < r; k++) {
      const i = words[k * GPU_KEYED_TINT_WORDS] - keyBase;
      if (owed[i] === 0) {
        owed[i] = 1;
        list[c++] = i;
      }
    }
    this._owedCount = c;
  }

  /**
   * This frame's parents from pre-render's list (parentPoseList.js bindParentPoseList's views), taken before its buffer
   * goes back: copied, an entity outside the runs left out, and sorted by key when the entities or the keys differ from
   * the last frame's (parentsVersion moves then).
   * @param {{ capacity: number, count: Int32Array, entity: Int32Array, pose: Float32Array }} list
   */
  takeParents(list) {
    const cap = list.capacity | 0;
    if (this.parentEntity.length < cap) this._parentRoom(cap);
    const n = Math.min(list.count[0] | 0, cap);
    const srcE = list.entity;
    const src = list.pose;
    const entity = this.parentEntity;
    const pose = this.parentPose;
    const key = this.parentKey;
    const keyBits = this._parentKeyBits;
    const entities = this.runs.entities;
    let changed = false;
    let k = 0;
    for (let j = 0; j < n; j++) {
      const e = srcE[j];
      if (e < 0 || e >= entities) continue;
      const o = j * PARENT_POSE_FLOATS;
      const d = k * PARENT_POSE_FLOATS;
      for (let f = 0; f < PARENT_POSE_FLOATS; f++) pose[d + f] = src[o + f];
      const was = keyBits[k];
      key[k] = pose[d + PARENT_POSE.KEY];
      if (entity[k] !== e || keyBits[k] !== was) changed = true;
      entity[k] = e;
      k++;
    }
    if (k !== this.parentCount) changed = true;
    this.parentCount = k;
    if (!changed) return;
    sortParents(keyBits, k, this.parentOrder, this._parentSort);
    this.parentsVersion++;
  }

  _parentRoom(cap) {
    this.parentEntity = new Int32Array(cap).fill(NONE);
    this.parentPose = new Float32Array(cap * PARENT_POSE_FLOATS);
    this.parentKey = new Float32Array(cap);
    this._parentKeyBits = new Uint32Array(this.parentKey.buffer);
    this.parentOrder = new Int32Array(cap);
    this._parentSort = parentSortScratch(cap);
    this.parentCount = 0;
    this.parentsVersion++;
  }

  /**
   * This frame's parents' rows into the copy (`copy.writeParent`: it marks only a parent whose words changed), each
   * one's z lifted by `poseLift` as the entities' batch lifts a row (Math.fround(z · poseLift): heightScaleY, or
   * FLAT_POSE_LIFT under a flat camera). Returns how many rows changed.
   * @param {{ writeParent: Function }} copy
   * @param {number} poseLift
   * @returns {number}
   */
  writeParents(copy, poseLift) {
    const n = this.parentCount;
    const entity = this.parentEntity;
    const pose = this.parentPose;
    const lift = Math.fround(poseLift);
    let written = 0;
    for (let k = 0; k < n; k++) {
      const o = k * PARENT_POSE_FLOATS;
      const changed = copy.writeParent(entity[k], pose[o + PARENT_POSE.X], pose[o + PARENT_POSE.Y],
        pose[o + PARENT_POSE.ROT_C], pose[o + PARENT_POSE.ROT_S], Math.fround(pose[o + PARENT_POSE.Z] * lift),
        pose[o + PARENT_POSE.FOOT], pose[o + PARENT_POSE.SCALE_X], pose[o + PARENT_POSE.SCALE_Y]);
      if (changed) written++;
    }
    return written;
  }
}

/**
 * One sprite-queue layer's decorations: its world ones in chunks (each slot whose layers hold its bit and whose copy row
 * is not attached) and, each frame, those in view merged with its parents' runs (the run slots that hold its bit): the
 * list its keyed batch merges into its stream (InstancedSpriteBatch.setDecorations reads `gathered`, `gatheredKeys`,
 * `count`, `version` and `marksVersion`).
 */
export class DecorationLayerDraw {
  /**
   * @param {DecorationGpuDraw} owner
   * @param {number} layerId
   */
  constructor(owner, layerId) {
    this.owner = owner;
    this.layerId = layerId | 0;
    this.bit = (1 << this.layerId) >>> 0;
    this.chunks = new DecorationChunks(owner.slots, owner.worldWidth, owner.worldHeight);
    const D = DecorationComponent;
    const maskOf = owner.maskOf;
    const bit = this.bit;
    /** The chunks' test: live, on this layer and not attached in the copy. */
    this.keep = (i) => D.active[i] !== 0 && (maskOf[i] & bit) !== 0 && !owner.attachedRow(i);
    /** This frame's list: the slots in painter order and their float32 keys, how many. */
    this.gathered = EMPTY_U32;
    this.gatheredKeys = EMPTY_F32;
    this.count = 0;
    /** Whether the last gather's list differs from the one before (a frame that keeps it can keep its stream). */
    this.changed = true;
    /** Moved by every gather whose list differs from the one before: a stream merged at this version holds the list. */
    this.version = 0;
    /** The owner's marks' version at the last gather (a merged stream's G-buffer words may be stale past it). */
    this.marksVersion = 0;
    /** The batch's room the lists were sized for (-1: none yet). */
    this._cap = -1;
    /**
     * The world decorations gathered in view (`_world`, `_worldKeys`) and, once attached ones are drawn, the list merged
     * from them (`_merged`, `_mergedKeys`): the two halves of one buffer each (mergeDecorationLists moves runs between
     * them), or `_world` alone while no attached one has been.
     */
    this._slotsBuf = EMPTY_U32;
    this._keysBuf = EMPTY_F32;
    this._world = EMPTY_U32;
    this._worldKeys = EMPTY_F32;
    this._merged = EMPTY_U32;
    this._mergedKeys = EMPTY_F32;
    /** The runs laid out for this layer, how many, and the owner's versions they were laid out at. */
    this._att = EMPTY_U32;
    this._attKeys = EMPTY_F32;
    this._attCount = 0;
    this._attParents = -1;
    this._attRuns = -1;
    /** The next gather's list differs from the last one's whatever the chunks say (sized again, or a frame cleared). */
    this._stale = true;
  }

  /** The lists sized for a batch of `cap` instances; the world's alone until an attached one is laid out. */
  _room(cap) {
    this._cap = cap;
    this._world = new Uint32Array(cap);
    this._worldKeys = new Float32Array(cap);
    this._slotsBuf = EMPTY_U32;
    this._keysBuf = EMPTY_F32;
    this._merged = EMPTY_U32;
    this._mergedKeys = EMPTY_F32;
    this._att = EMPTY_U32;
    this._attKeys = EMPTY_F32;
    this._attCount = 0;
    this._attParents = -1;
    this._stale = true;
  }

  /** Room for the attached ones: their list, and the world's beside the merged one in one buffer. */
  _attachedRoom() {
    const cap = this._cap;
    this._slotsBuf = new Uint32Array(2 * cap);
    this._keysBuf = new Float32Array(2 * cap);
    this._world = this._slotsBuf.subarray(0, cap);
    this._worldKeys = this._keysBuf.subarray(0, cap);
    this._merged = this._slotsBuf.subarray(cap);
    this._mergedKeys = this._keysBuf.subarray(cap);
    this._att = new Uint32Array(cap);
    this._attKeys = new Float32Array(cap);
    this._stale = true;
  }

  /**
   * This frame's decorations: the world ones that can show in the world rectangle [minX, maxX] x [minY, maxY] (the view
   * grown by the cull margin), gathered from their chunks in painter order, merged by key with this layer's slots of the
   * runs of the parents pre-render listed (all of each: the parents are culled, not their decorations), at most `cap`.
   * The runs are laid out again only when the parents (entities or keys) or the runs changed. Returns how many.
   * @param {number} minX
   * @param {number} minY
   * @param {number} maxX
   * @param {number} maxY
   * @param {number} cap
   * @returns {number}
   */
  gather(minX, minY, maxX, maxY, cap) {
    if (cap !== this._cap) this._room(cap);
    const owner = this.owner;
    this.marksVersion = owner.marksVersion;
    let attChanged = false;
    if (owner.parentsVersion !== this._attParents || owner.attachedVersion !== this._attRuns) {
      this._attParents = owner.parentsVersion;
      this._attRuns = owner.attachedVersion;
      let a = 0;
      if (owner.runs.count > 0 && owner.parentCount > 0) {
        if (this._att.length !== cap) this._attachedRoom();
        a = expandRuns(owner.runs, owner.maskOf, this.bit, owner.parentEntity, owner.parentKey, owner.parentOrder,
          owner.parentCount, this._att, this._attKeys, cap);
      }
      attChanged = a !== 0 || this._attCount !== 0;
      this._attCount = a;
      // The entities' layer: each drawn attached slot's key where entityZones reads a decoration's (placeMark.js).
      if (a !== 0 && this.layerId === owner.entitiesId) {
        const keyOf = this.chunks.keyOf;
        const att = this._att;
        const keys = this._attKeys;
        for (let j = 0; j < a; j++) keyOf[att[j]] = keys[j];
      }
    }
    const w = this.chunks.gather(minX, minY, maxX, maxY, this._world, this._worldKeys);
    let changed = this.chunks.changed || this._stale;
    this._stale = false;
    const a = this._attCount;
    if (a === 0) {
      if (this.gathered !== this._world) {
        this.gathered = this._world;
        this.gatheredKeys = this._worldKeys;
        changed = true;
      }
      this.count = w;
    } else if (changed || attChanged || this.gathered !== this._merged) {
      this.count = mergeDecorationLists(this._slotsBuf, this._keysBuf, cap, w, this._att, this._attKeys, a);
      this.gathered = this._merged;
      this.gatheredKeys = this._mergedKeys;
      changed = true;
    }
    this.changed = changed;
    if (changed) this.version++;
    return this.count;
  }

  /** Nothing drawn this frame (the zoom hides the decorations). */
  clearGather() {
    this.changed = this.count !== 0;
    if (this.changed) this.version++;
    this.count = 0;
    this._stale = true;
  }
}

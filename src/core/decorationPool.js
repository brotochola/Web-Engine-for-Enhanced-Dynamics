// DecorationPool.js - Static API for spawning/despawning decorations
// Used by game code to place static visual elements (grass, rocks, bushes, etc.)
// Decorations are NOT GameObjects - they use DecorationComponent directly
//
// EXTENDS SharedAtomicPool for thread-safe free list management
//
// THREAD SAFETY:
// - freeList and freeListTop are backed by SharedArrayBuffer
// - Spawn/despawn use Atomics for lock-free concurrent access
// - activeDecorationsData compact-list mutation is protected by a tiny SAB lock
// - Any worker or the main thread can safely spawn/despawn decorations

import { encodeFaceHeight, encodeFaceNormal } from '../render/faceMap.js';
import { DecorationComponent } from '../components/decorationComponent.js';
import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { SharedAtomicPool } from './sharedAtomicPool.js';
import { randomRange } from '../util/utils.js';
import { Layer } from './layer.js';
import { evictDecorationFacade, clearAllDecorationFacades } from '../util/decorationFacades.js';
import {
  DECORATION_ATTACHED_COUNT,
  DECORATION_ATTACHED_REACH,
  DECORATION_EDGE_EPOCH,
  DECORATION_LIST_EPOCH,
  DECORATION_MAX_REACH,
  DECORATION_MOVE_EPOCH,
  DECORATION_PARENTS_EPOCH,
  DecorationSpatial,
} from './decorationSpatial.js';
import {
  DECORATION_Y_SORT_SCALE,
  DECORATION_INNER_Z_MIN,
  DECORATION_INNER_Z_MAX,
  ENTITY_GLOW_SORT_BIAS,
} from '../util/configDefaults.js';
import { entityIdNone } from '../util/entityIdWidth.js';
import { PoolSlotArray } from '../util/poolSlotWidth.js';
import { skewMarkerC, SWAY_LOOP, SWAY_LOOP_SKEW } from '../util/decorationSway.js';
import { acquireWordLock, releaseWordLock } from '../util/wordLock.js';
import { onSceneReset } from '../util/sceneReset.js';
import { DecorationMarks } from './decorationMarks.js';

export {
  DECORATION_Y_SORT_SCALE,
  DECORATION_INNER_Z_MIN,
  DECORATION_INNER_Z_MAX,
  ENTITY_GLOW_SORT_BIAS,
};
/**
 * DX-BARRIOS: the word of the pool's list header (its lock's buffer, after decorationSpatial.js's) that turns 1, for good,
 * once a decoration carries a face's normal: faces are in use, and the G-buffer turns on by itself (no lighting.faces).
 */
const DECORATION_FACES_IN_USE = 5;
/**
 * E-506: the word of the list header that moves (+1) each time a decoration starts swaying after its spawn (the facade's
 * sway = true, impulseSway): the particle worker lists the swaying decorations again then. A spawn moves the list's own
 * epoch, which does the same.
 */
const DECORATION_SWAY_EPOCH = 6;

/**
 * E-650: the active list's change ring: every change of the list writes a record here, under the list's lock, before
 * it moves the list epoch: change number e (the epoch it moved from) at record e & mask. A record is three words: the
 * list's count after the change, the row it wrote and the slot id it wrote there (a spawn: the new last row and its
 * decoration; a despawn: the row it emptied and the decoration it moved there from the last row, or that row itself
 * when it emptied the last one). A count of -1 is a clear (despawnAll). A reader that copied the list at epoch e0 and
 * finds it at e1, no more than the ring's records later and no clear between, replays e0..e1 instead of copying it.
 */
export const DECORATION_RING_WORDS = 3;
const DECORATION_RING_CLEAR = -1;
/** E-650: the ring's records for a pool of `maxDecorations`: a sixteenth of the pool, at least 1 024, a power of two. */
export function decorationRingRecords(maxDecorations) {
  const want = Math.max(1024, Math.ceil(maxDecorations / 16));
  let n = 1024;
  while (n < want) n <<= 1;
  return n;
}

/** Sentinel: decoration not parented. Width 16 = 0xffff; width 32 = 0xffffffff. */
export function decorationNoParent() {
  return entityIdNone;
}

export {
  SWAY_OFF,
  SWAY_LOOP,
  SWAY_LOOP_SKEW,
  SWAY_IMPULSE,
  SWAY_ANGLE_PER_MS,
  advanceImpulsePhase,
} from '../util/decorationSway.js';

/** The spawn config keys spawnMany also takes as arrays, one value per decoration. */
const PER_DECORATION_KEYS = Object.freeze([
  'x', 'y', 'texture', 'scaleX', 'scaleY', 'rotation', 'alpha', 'tint', 'sortOffsetY', 'skewX', 'skewY',
  'faceNormalX', 'faceNormalY', 'faceNormalZ', 'faceHeight', 'innerZ', 'owner',
]);

const isValueList = (value) => Array.isArray(value) || ArrayBuffer.isView(value);

/**
 * E-650 step 3: a batch (spawnMany, despawnMany, an entity's attached decorations) goes in chunks of this many: their
 * slots popped in one go, each lock taken once a chunk (a chunk bounds how long the list's lock is held, and the ring
 * holds at least as many records).
 */
const BATCH_CHUNK = 1024;
const batchSlots = new Int32Array(BATCH_CHUNK);
const batchAttached = new Uint8Array(BATCH_CHUNK);

/** N-273: DecorationComponent.owner's value for a spawn's `owner` (a GameObject or an entity index): its index + 1, 0 none. */
function ownerSlot(owner) {
  if (owner === undefined || owner === null) return 0;
  const index = typeof owner === 'number' ? owner : owner.index;
  return Number.isInteger(index) && index >= 0 ? index + 1 : 0;
}

/** N-141: header word `word` raised to `v` (an integer) unless it holds as much already, against concurrent raises. */
function raiseHeaderWord(lock, word, v) {
  let cur = Atomics.load(lock, word);
  while (v > cur) {
    const seen = Atomics.compareExchange(lock, word, cur, v);
    if (seen === cur) break;
    cur = seen;
  }
}

/** The entity a spawn's config attaches its decoration to (config.parent, an entity index), or -1: world-owned. */
function spawnParent(config) {
  const p = config.parent;
  return typeof p === 'number' && p >= 0 && Number.isFinite(p) ? p | 0 : -1;
}

/** Whether a spawnMany config gives any key one value per decoration. */
function hasPerDecorationValues(config) {
  for (let k = 0; k < PER_DECORATION_KEYS.length; k++) if (isValueList(config[PER_DECORATION_KEYS[k]])) return true;
  return false;
}

export class DecorationPool extends SharedAtomicPool {
  // Pool name for logging (used by base class)
  static poolName = 'DecorationPool';
  // E-129: 32-bit slot ids past 65 535 decorations.
  static slotIdsFromMax = true;

  // Compact list of active decoration indices [count, idx0, idx1, ...]
  // Maintained incrementally by spawn/despawn, read by particle_worker
  // Uint16Array, or Uint32Array past 65 535 decorations (E-129), like the attachment table.
  static activeDecorationsData = null;
  static _activeListLock = null;
  /** E-650: the change ring (Int32Array, DECORATION_RING_WORDS a record), its record mask, and the epoch the last copy read. */
  static _listRing = null;
  static _listRingMask = 0;
  static _copyEpoch = -1;
  /** N-141: bigAtlas frame sizes by decoration texture id (decorationReach). */
  static _textureSizes = new Map();

  // Entity -> attached decoration indices (SAB, not ECS). Row stride = _maxAttachedPerEntity.
  static _attachedDecorationCount = null; // Uint8Array length entityCount
  static _attachedDecorationIndices = null; // Uint16Array (Uint32Array past 65 535) length entityCount * maxAttached
  static _attachmentEntityCount = 0;
  static _maxAttachedPerEntity = 0;
  /** canAttach said once that an entity could take no more attached decorations. */
  static _attachRefusedWarned = false;

  /**
   * Get count of active decorations from the compact list
   * @returns {number} Number of active decorations
   */
  static getActiveCount() {
    return this.activeDecorationsData ? this.activeDecorationsData[0] : 0;
  }

  /** The list's lock (word 0 of its header): spins briefly, then a worker sleeps on it (N-669, wordLock.js). */
  static _lockActiveList() {
    const lock = this._activeListLock;
    if (lock) acquireWordLock(lock, 0);
  }

  static _unlockActiveList() {
    const lock = this._activeListLock;
    if (lock) releaseWordLock(lock, 0);
  }

  /** DX-BARRIOS: whether any decoration has carried a face's normal (DECORATION_FACES_IN_USE); false without the word. */
  static facesInUse() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_FACES_IN_USE && Atomics.load(lock, DECORATION_FACES_IN_USE) !== 0;
  }

  /** DX-BARRIOS: a decoration carries a face's normal: faces are in use, for good (a store the first time only). */
  static _markFacesInUse() {
    const lock = this._activeListLock;
    if (lock !== null && lock.length > DECORATION_FACES_IN_USE && lock[DECORATION_FACES_IN_USE] === 0) {
      Atomics.store(lock, DECORATION_FACES_IN_USE, 1);
    }
  }

  /**
   * E-179c: one more change of the active list, under its lock (a reader that saw the old count copies it again). E-650:
   * the change's record into the ring first (`count` the list's count after it, `row` and `slot` what it wrote there).
   */
  static _countListChange(count, row, slot) {
    const lock = this._activeListLock;
    if (lock === null || lock.length <= DECORATION_LIST_EPOCH) return;
    const ring = this._listRing;
    if (ring !== null) {
      const at = (lock[DECORATION_LIST_EPOCH] & this._listRingMask) * DECORATION_RING_WORDS;
      ring[at] = count;
      ring[at + 1] = row;
      ring[at + 2] = slot;
    }
    Atomics.add(lock, DECORATION_LIST_EPOCH, 1);
  }

  /** E-650: how many records the change ring holds (0 without one). */
  static listRingRecords() {
    return this._listRing === null ? 0 : this._listRingMask + 1;
  }

  /**
   * E-650: the list's changes since epoch `from`, copied into `out` (DECORATION_RING_WORDS a record, oldest first) under
   * the list's lock. Returns the epoch they lead to; -1 when they cannot be replayed (no ring, no counters, more changes
   * than the ring holds, or a clear among them): the reader copies the whole list then.
   */
  static takeListChanges(from, out) {
    const lock = this._activeListLock;
    const ring = this._listRing;
    if (lock === null || ring === null || lock.length <= DECORATION_LIST_EPOCH || from < 0) return -1;
    const mask = this._listRingMask;
    this._lockActiveList();
    try {
      const now = lock[DECORATION_LIST_EPOCH];
      const n = (now - from) | 0;
      if (n < 0 || n > mask + 1 || n * DECORATION_RING_WORDS > out.length) return -1;
      for (let k = 0; k < n; k++) {
        const at = ((from + k) & mask) * DECORATION_RING_WORDS;
        const count = ring[at];
        if (count === DECORATION_RING_CLEAR) return -1;
        const o = k * DECORATION_RING_WORDS;
        out[o] = count;
        out[o + 1] = ring[at + 1];
        out[o + 2] = ring[at + 2];
      }
      return now;
    } finally {
      this._unlockActiveList();
    }
  }

  /** E-650: how many moves took a world-owned decoration into or out of the grid; -1 without the word. */
  static edgeEpoch() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_EDGE_EPOCH ? Atomics.load(lock, DECORATION_EDGE_EPOCH) : -1;
  }

  /** E-179c: how many times the active list has changed; -1 without the counters (a lock buffer with no room). */
  static listEpoch() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_LIST_EPOCH ? Atomics.load(lock, DECORATION_LIST_EPOCH) : -1;
  }

  /** E-506: the sway epoch (DECORATION_SWAY_EPOCH), -1 without the word (the swaying list is then made every frame). */
  static swayEpoch() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_SWAY_EPOCH ? Atomics.load(lock, DECORATION_SWAY_EPOCH) : -1;
  }

  /** E-506: a decoration started swaying after its spawn. */
  static _countSwayStart() {
    const lock = this._activeListLock;
    if (lock !== null && lock.length > DECORATION_SWAY_EPOCH) Atomics.add(lock, DECORATION_SWAY_EPOCH, 1);
  }

  /** E-334: one more (+1) or one fewer (-1) attached decoration in the active list, under its lock. */
  static _countAttached(delta) {
    const lock = this._activeListLock;
    if (lock !== null && lock.length > DECORATION_ATTACHED_COUNT) Atomics.add(lock, DECORATION_ATTACHED_COUNT, delta);
  }

  /** E-334: how many decorations of the active list have a parent; -1 without the header word. */
  static attachedCount() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_ATTACHED_COUNT ? Atomics.load(lock, DECORATION_ATTACHED_COUNT) : -1;
  }

  /**
   * N-141: slot `i`'s reach from its position to the farthest corner of its sprite: the frame scaled from its anchor
   * (as spriteCullReach does for sprites, any rotation or sway inside) plus its draw offset. -1 when the texture's size
   * is not known here.
   */
  static decorationReach(i) {
    const dims = SpriteSheetRegistry.textureSizeOf(DecorationComponent.textureId[i]);
    if (!dims) return -1;
    const ax = DecorationComponent.anchorX[i];
    const ay = DecorationComponent.anchorY[i];
    const mx = ax > 1 - ax ? ax : 1 - ax;
    const my = ay > 1 - ay ? ay : 1 - ay;
    const rx = dims.w * Math.abs(DecorationComponent.scaleX[i]) * mx;
    const ry = dims.h * Math.abs(DecorationComponent.scaleY[i]) * my;
    const ox = DecorationComponent.offsetX[i];
    const oy = DecorationComponent.offsetY[i];
    return Math.sqrt(rx * rx + ry * ry) + Math.sqrt(ox * ox + oy * oy);
  }

  /**
   * N-141: raise the pool's largest reach to slot `i`'s (after a spawn, or a change of its size, anchor or offset).
   * DX-GPUDECO: an attached one also raises the attached reach (DECORATION_ATTACHED_REACH) to its |local| plus its own
   * reach (the local's setters through noteLocal).
   */
  static noteReach(i) {
    const lock = this._activeListLock;
    if (lock === null || lock.length <= DECORATION_MAX_REACH) return;
    const r = this.decorationReach(i);
    if (r > 0) raiseHeaderWord(lock, DECORATION_MAX_REACH, Math.ceil(r));
    if (DecorationComponent.parentEntityIndex[i] === decorationNoParent() || lock.length <= DECORATION_ATTACHED_REACH) return;
    const lx = DecorationComponent.localX[i];
    const ly = DecorationComponent.localY[i];
    const a = Math.sqrt(lx * lx + ly * ly) + (r > 0 ? r : 0);
    if (a > 0) raiseHeaderWord(lock, DECORATION_ATTACHED_REACH, Math.ceil(a));
  }

  /**
   * DX-GPUDECO: slot `i`'s local changed (a car's lights, every frame): the attached reach raised as noteReach raises
   * it. Its own reach is read only when the pool's largest (no less than its own: noteReach raised it) could take its
   * |local| past the word, so a local that moves inside it reads nothing more.
   */
  static noteLocal(i) {
    const lock = this._activeListLock;
    if (lock === null || lock.length <= DECORATION_ATTACHED_REACH) return;
    if (DecorationComponent.parentEntityIndex[i] === decorationNoParent()) return;
    const lx = DecorationComponent.localX[i];
    const ly = DecorationComponent.localY[i];
    if (Math.sqrt(lx * lx + ly * ly) + Atomics.load(lock, DECORATION_MAX_REACH) <= Atomics.load(lock, DECORATION_ATTACHED_REACH)) return;
    this.noteReach(i);
  }

  /** N-141: the pool's largest reach (px), 0 without the header word. */
  static maxReach() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_MAX_REACH ? Atomics.load(lock, DECORATION_MAX_REACH) : 0;
  }

  /** DX-GPUDECO (C3): the attached decorations' largest reach from their parent (px), 0 without the header word. */
  static attachedReach() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_ATTACHED_REACH ? Atomics.load(lock, DECORATION_ATTACHED_REACH) : 0;
  }

  /** DX-GPUDECO (C3): how many times the entities with attached decorations changed; -1 without the header word. */
  static parentsEpoch() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_PARENTS_EPOCH ? Atomics.load(lock, DECORATION_PARENTS_EPOCH) : -1;
  }

  /** DX-GPUDECO (C3): an entity's attached count went from 0 to 1 or dropped to 0 (after it was written). */
  static _countParentsChange() {
    const lock = this._activeListLock;
    if (lock !== null && lock.length > DECORATION_PARENTS_EPOCH) Atomics.add(lock, DECORATION_PARENTS_EPOCH, 1);
  }

  /** E-179c: how many times a world-owned decoration has moved; -1 without the counters. */
  static moveEpoch() {
    const lock = this._activeListLock;
    return lock !== null && lock.length > DECORATION_MOVE_EPOCH ? Atomics.load(lock, DECORATION_MOVE_EPOCH) : -1;
  }

  static copyActiveSnapshot(out) {
    const data = this.activeDecorationsData;
    if (!data || !out) {
      this._copyEpoch = -1;
      return 0;
    }

    this._lockActiveList();
    const count = Math.min(data[0], out.length);
    for (let i = 0; i < count; i++) {
      out[i] = data[1 + i];
    }
    // E-650: the epoch this copy is of (a change replayed on it later starts here).
    this._copyEpoch = this.listEpoch();
    this._unlockActiveList();
    return count;
  }

  /**
   * Initialize the decoration pool with max count
   * Called by AbstractWorker during init
   * @param {number} maxDecorations - Number of decorations in pool
   */
  static initialize(maxDecorations) {
    // Call base class initialize with the count
    super.initialize(maxDecorations);
  }

  /**
   * SharedArrayBuffers for entity→decoration attachment list (engine bookkeeping, not ECS).
   * @param {SharedArrayBuffer|null} sabCount - Uint8Array, length entityCount
   * @param {SharedArrayBuffer|null} sabIndices - Uint16Array (Uint32Array past 65 535 decorations), length entityCount * maxAttached
   * @param {number} entityCount
   * @param {number} maxAttachedPerEntity - 1..255
   */
  static initializeAttachmentSlots(sabCount, sabIndices, entityCount, maxAttachedPerEntity) {
    if (!sabCount || !sabIndices || entityCount <= 0 || maxAttachedPerEntity <= 0) {
      this._attachedDecorationCount = null;
      this._attachedDecorationIndices = null;
      this._attachmentEntityCount = 0;
      this._maxAttachedPerEntity = 0;
      return;
    }
    this._attachedDecorationCount = new Uint8Array(sabCount);
    this._attachedDecorationIndices = new (PoolSlotArray(this.maxCount))(sabIndices);
    this._attachmentEntityCount = entityCount;
    this._maxAttachedPerEntity = maxAttachedPerEntity;
  }

  /**
   * How many decorations are attached to this entity (attachment table slot count).
   * @param {number} entityIdx
   * @returns {number}
   */
  static getAttachedCount(entityIdx) {
    const countArr = this._attachedDecorationCount;
    if (!countArr || entityIdx < 0 || entityIdx >= this._attachmentEntityCount) return 0;
    return countArr[entityIdx];
  }

  /**
   * Pool index of the decoration at attachment slot `slot` (0 .. getAttachedCount-1).
   * @param {number} entityIdx
   * @param {number} slot
   * @returns {number} decoration index, or -1 if invalid
   */
  static getAttachedDecorationIndex(entityIdx, slot) {
    const countArr = this._attachedDecorationCount;
    const idxArr = this._attachedDecorationIndices;
    const maxA = this._maxAttachedPerEntity;
    if (!countArr || !idxArr || maxA <= 0) return -1;
    if (entityIdx < 0 || entityIdx >= this._attachmentEntityCount) return -1;
    const c = countArr[entityIdx];
    if (slot < 0 || slot >= c) return -1;
    return idxArr[entityIdx * maxA + slot];
  }

  /**
   * Whether entity `entityIdx` can take one more attached decoration. When it cannot (its row holds
   * maxAttachedDecorationsPerEntity already, or the scene has no attachment table) it says why, once per worker.
   * @param {number} entityIdx
   * @param {string} [who] - the entity's class (or Decoration), for the message
   * @param {string} [call] - what returns -1, for the message
   * @returns {boolean}
   */
  static canAttach(entityIdx, who = 'entity', call = 'addDecoration') {
    if (this._attachRoom(entityIdx) > 0) return true;
    this._warnAttachRefused(`${who}.${call} returned -1`, entityIdx);
    return false;
  }

  /** DX-GPUDECO: how many more decorations entity `entityIdx`'s attachment row takes (0 without a row). */
  static _attachRoom(entityIdx) {
    const countArr = this._attachedDecorationCount;
    const maxA = this._maxAttachedPerEntity;
    if (!countArr || maxA <= 0 || !(entityIdx >= 0 && entityIdx < this._attachmentEntityCount)) return 0;
    return maxA - countArr[entityIdx];
  }

  /**
   * DX-GPUDECO: how many of `want` decorations spawnMany attaches to `parent`: as many as its row takes, the rest
   * refused (said once, as canAttach says it).
   */
  static _attachable(parent, want) {
    const room = this._attachRoom(parent);
    if (room >= want) return want;
    this._warnAttachRefused(`Decoration.spawnMany({ parent }) spawned ${room} of ${want}`, parent);
    return room;
  }

  /** A refused attachment, said once per worker: `what` happened, and why. */
  static _warnAttachRefused(what, entityIdx) {
    if (this._attachRefusedWarned) return;
    this._attachRefusedWarned = true;
    const why = this._attachedDecorationCount && this._maxAttachedPerEntity > 0 && entityIdx >= 0 && entityIdx < this._attachmentEntityCount
      ? `entity ${entityIdx} has ${this._maxAttachedPerEntity} attached decorations, as many as decoration.maxAttachedDecorationsPerEntity allows (raise it, up to 255)`
      : `entity ${entityIdx} has no attachment row here (decoration.maxDecorations is 0?)`;
    console.warn(`WeedJS: ${what}: ${why}.`);
  }

  static pushAttached(entityIdx, decoIdx) {
    const countArr = this._attachedDecorationCount;
    const idxArr = this._attachedDecorationIndices;
    const maxA = this._maxAttachedPerEntity;
    if (!countArr || !idxArr || maxA <= 0) return false;
    if (entityIdx < 0 || entityIdx >= this._attachmentEntityCount) return false;
    const c = countArr[entityIdx];
    if (c >= maxA) return false;
    idxArr[entityIdx * maxA + c] = decoIdx;
    countArr[entityIdx] = c + 1;
    // DX-GPUDECO: a new parent.
    if (c === 0) this._countParentsChange();
    return true;
  }

  static removeAttached(entityIdx, decoIdx) {
    const countArr = this._attachedDecorationCount;
    const idxArr = this._attachedDecorationIndices;
    const maxA = this._maxAttachedPerEntity;
    if (!countArr || !idxArr || maxA <= 0) return;
    if (entityIdx < 0 || entityIdx >= this._attachmentEntityCount) return;
    const row = entityIdx * maxA;
    let c = countArr[entityIdx];
    for (let k = 0; k < c; k++) {
      if (idxArr[row + k] === decoIdx) {
        idxArr[row + k] = idxArr[row + c - 1];
        idxArr[row + c - 1] = 0;
        countArr[entityIdx] = c - 1;
        // DX-GPUDECO: a parent no more.
        if (c === 1) this._countParentsChange();
        return;
      }
    }
  }

  /**
   * Despawn every decoration attached to this entity (after onDespawned).
   * @param {number} entityIdx
   */
  static clearAttachedAndDespawnAll(entityIdx) {
    const countArr = this._attachedDecorationCount;
    const idxArr = this._attachedDecorationIndices;
    const maxA = this._maxAttachedPerEntity;
    if (!countArr || !idxArr || maxA <= 0) return;
    if (entityIdx < 0 || entityIdx >= this._attachmentEntityCount) return;
    const row = entityIdx * maxA;
    const n = countArr[entityIdx];
    if (n === 0) return;
    countArr[entityIdx] = 0;
    // DX-GPUDECO: a parent no more.
    this._countParentsChange();
    // E-650 step 3: they leave as one batch (each lock once), in the order the one-by-one despawns took.
    let got = 0;
    for (let k = 0; k < n; k++) {
      const d = idxArr[row + k];
      idxArr[row + k] = 0;
      DecorationComponent.parentEntityIndex[d] = decorationNoParent();
      if (this._retire(d)) {
        batchSlots[got] = d;
        batchAttached[got] = 1;
        if (++got === BATCH_CHUNK) {
          this._unlistMany(batchSlots, batchAttached, got);
          got = 0;
        }
      }
    }
    if (got > 0) this._unlistMany(batchSlots, batchAttached, got);
  }

  /**
   * E-650 step 3: the first half of a despawn, outside the locks: whether slot `index` is live, and if so it is no longer
   * (inactive, off screen, its facade gone). The caller then takes it out of the grid and the list (_unlistMany).
   * @param {number} index
   * @returns {boolean}
   */
  static _retire(index) {
    if (!this.initialized || !this.freeList || !this.freeListTop) return false;
    if (index < 0 || index >= this.maxCount) return false;
    if (DecorationComponent.active[index] === 0) return false;
    evictDecorationFacade(index);
    DecorationComponent.active[index] = 0;
    DecorationComponent.isItOnScreen[index] = 0;
    DecorationMarks.mark(index);
    return true;
  }

  /**
   * E-650 step 3: the second half of `n` despawns (_retire'd slots, `attached[k]` 1 where slot k had a parent): out of the
   * grid under its lock once, out of the active list under its lock once (each one's row taken as one despawn takes it,
   * in order: the same list and ring records as one by one), then back to the free list in the same order.
   */
  static _unlistMany(slots, attached, n) {
    if (DecorationSpatial.head !== null && DecorationSpatial.cellOf !== null) {
      DecorationSpatial._lockSpatial();
      try {
        for (let k = 0; k < n; k++) DecorationSpatial._removeUnlocked(slots[k]);
      } finally {
        DecorationSpatial._unlockSpatial();
      }
    }
    if (this.activeDecorationsData) {
      this._lockActiveList();
      try {
        for (let k = 0; k < n; k++) this._unlistUnlocked(slots[k], attached[k] === 1);
      } finally {
        this._unlockActiveList();
      }
    }
    for (let k = 0; k < n; k++) this.returnToPool(slots[k]);
  }

  /**
   * Slot `index`'s row out of the active list (the last row moved into it, E-273), its ring record written. The caller
   * holds the list's lock.
   */
  static _unlistUnlocked(index, wasAttached) {
    const data = this.activeDecorationsData;
    const listPos = DecorationComponent.listPos;
    const count = data[0];
    // E-273: its row from listPos (0: not listed); the walk only if the column disagrees with the list.
    let at = listPos ? listPos[index] - 1 : -1;
    if (at < 0 || at >= count || data[1 + at] !== index) {
      at = -1;
      for (let i = 0; i < count; i++) {
        if (data[1 + i] === index) {
          at = i;
          break;
        }
      }
    }
    if (at >= 0) {
      const last = count - 1;
      const moved = data[1 + last];
      data[1 + at] = moved;
      data[1 + last] = 0;
      data[0] = last;
      if (listPos) {
        listPos[moved] = at + 1;
        listPos[index] = 0;
      }
      if (wasAttached) this._countAttached(-1);
      this._countListChange(last, at, moved);
    }
  }

  /**
   * Core despawn: inactive + compact list + free list. Does not touch attachment table.
   * @param {number} index
   * @param {boolean} [wasAttached] - it had a parent (the caller cleared it): one fewer attached in the list (E-334)
   * @returns {boolean}
   */
  static _despawnDecorationCore(index, wasAttached = false) {
    if (!this.initialized || !this.freeList || !this.freeListTop) {
      return false;
    }
    if (index < 0 || index >= this.maxCount) {
      return false;
    }
    if (DecorationComponent.active[index] === 0) {
      return false;
    }
    DecorationSpatial.remove(index);
    evictDecorationFacade(index);
    DecorationComponent.active[index] = 0;
    DecorationComponent.isItOnScreen[index] = 0;
    DecorationMarks.mark(index);

    if (this.activeDecorationsData) {
      this._lockActiveList();
      try {
        this._unlistUnlocked(index, wasAttached);
      } finally {
        this._unlockActiveList();
      }
    }
    this.returnToPool(index);
    return true;
  }

  /**
   * Spawn a decoration with the given configuration
   *
   * @param {Object} config - Decoration spawn configuration
   * @param {number|{min,max}} config.x - X position or range
   * @param {number|{min,max}} config.y - Y position or range
   * @param {string} config.texture - Texture name (from bigAtlas)
   * @param {number|{min,max}} [config.scaleX=1] - Scale X or range
   * @param {number|{min,max}} [config.scaleY=1] - Scale Y or range
   * @param {number} [config.rotation=0] - Rotation in radians
   * @param {number|{min,max}} [config.alpha=1] - Alpha (opacity) or range
   * @param {number} [config.tint=0xFFFFFF] - Color tint (0xRRGGBB)
   * @param {number} [config.anchorX=0.5] - Anchor X (0-1)
   * @param {number} [config.anchorY=1] - Anchor Y (0-1)
   * @param {number} [config.offsetX=0] - Draw offset X: the sprite draws at x + offsetX; it sorts and culls at x
   * @param {number} [config.offsetY=0] - Draw offset Y: the sprite draws at y + offsetY; it sorts and culls at y
   * @param {number} [config.faceNormalX] - With faceNormalY and faceNormalZ: this sprite is a flat face that looks that way, in the floor's space (x along the screen, y towards the camera, z up), lit as a surface: the first one turns the G-buffer on (DX-BARRIOS)
   * @param {number} [config.faceNormalY]
   * @param {number} [config.faceNormalZ]
   * @param {number} [config.faceHeight=0] - Px above the floor of the face at this decoration's position (up to 1023.875)
   * @param {number} [config.innerZ=0] - Its place among what shares its sort point (composite sort: y · 128 + innerZ); on a
   *   face, 0 the wall and 1 to 7 what is stuck on it, in stacking order: the depth's tie on a shared plane (DX-FACEDEPTH)
   * @param {number} [config.sortOffsetY=0] - World px added to the y it sorts at (its y, or its parent's sort line
   *   when attached), not to the y it draws or culls at, and not turned with the parent: a tall piece sorts at its foot
   * @param {number} [config.skewX=0] - Horizontal shear of the scaled sprite about its anchor: x += skewX·y (DX-DECOSKEW)
   * @param {number} [config.skewY=0] - Vertical shear: y += skewY·x. A sheared decoration does not turn or sway: its
   *   rotation and sway are left out, and attached it hangs at parent + local, unturned (inheritParentRotation off)
   * @param {boolean} [config.sway=false] - Enable sway animation
   * @param {boolean} [config.swaySkew=false] - Shear the sway instead of rotating it
   * @param {number} [config.swayAmplitude=0.025] - Sway rotation in radians (~1.4°)
   * @param {number} [config.swayFrequency=1.0] - Sway speed multiplier
   * @param {string|number} [config.layer] - Subscribe to one layer (same as layers: [layer])
   * @param {Array<string|number>} [config.layers] - Subscription list; omit = ENTITIES
   * @param {number} [config.parent] - The entity it hangs from (its index): it is listed in that entity's attachment row
   *   and despawns with it; at localX, localY from it, turned with it unless inheritParentRotation is false
   * @returns {number} - Index of spawned decoration, or -1 if pool is full or the parent's attachment row is (said once)
   *
   * @example
   * // Spawn grass at random position with bottom anchor
   * const index = DecorationPool.spawn({
   *   x: rng() * worldWidth,
   *   y: rng() * worldHeight,
   *   texture: "grass3",
   *   scaleX: { min: 0.8, max: 1.2 },
   *   scaleY: { min: 0.8, max: 1.2 },
   *   anchorX: 0.5,
   *   anchorY: 1.0,
   * });
   */
  static spawn(config) {
    // DX-GPUDECO: an attached one goes in its parent's attachment row; a full row refuses it before a slot is spent.
    const parent = spawnParent(config);
    if (parent >= 0 && !this.canAttach(parent, 'Decoration', 'spawn({ parent })')) return -1;
    // Acquire free index from pool (inherited from SharedAtomicPool)
    const i = this.acquireIndex();
    if (i < 0) {
      console.warn('DecorationPool: No free slots available');
      return -1;
    }

    // Resolve texture name to textureId (frame index in bigAtlas)
    let textureId = 0;
    if (config.texture) {
      textureId = SpriteSheetRegistry.getAnimationIndex('bigAtlas', config.texture) ?? 0;
    }

    const hasParent = this._writeSpawned(i, config, textureId);

    // Add to activeDecorationsData compact list (append at end - O(1), atomic count increment)
    // N-141: its reach into the pool's largest, before the list shows it to the screen test.
    this.noteReach(i);

    if (this.activeDecorationsData) {
      this._lockActiveList();
      try {
        this._listUnlocked(i, hasParent);
      } finally {
        this._unlockActiveList();
      }
    }

    // World-owned only: an attached one is placed from its parent and stays out of the hash. It is listed in its parent's
    // attachment row instead (DX-GPUDECO), which despawns it with its parent; a row another thread filled since the
    // check refuses it.
    if (!hasParent) {
      DecorationSpatial.insert(i);
    } else if (!this.pushAttached(parent, i)) {
      this.despawn(i);
      return -1;
    }

    return i;
  }

  /**
   * Spawn's columns for slot `i` from `config` (the texture resolved: `textureId`), the slot claimed last (active 1).
   * E-650 step 3: spawn and spawnMany's batches write each decoration with it, in the same order of random draws.
   * @returns {boolean} whether it has a parent (then it stays out of the grid)
   */
  static _writeSpawned(i, config, textureId) {
    // Cache array references for performance (zero allocation - just reference copying)
    const x = DecorationComponent.x;
    const y = DecorationComponent.y;
    const generation = DecorationComponent.generation;
    const offsetX = DecorationComponent.offsetX;
    const offsetY = DecorationComponent.offsetY;
    const scaleX = DecorationComponent.scaleX;
    const scaleY = DecorationComponent.scaleY;
    const rotC = DecorationComponent.rotC;
    const rotS = DecorationComponent.rotS;
    const baseRotC = DecorationComponent.baseRotC;
    const baseRotS = DecorationComponent.baseRotS;
    const alpha = DecorationComponent.alpha;
    const tint = DecorationComponent.tint;
    const anchorX = DecorationComponent.anchorX;
    const anchorY = DecorationComponent.anchorY;
    const decorationTextureId = DecorationComponent.textureId;
    const isItOnScreen = DecorationComponent.isItOnScreen;
    const sway = DecorationComponent.sway;
    const swayAmplitude = DecorationComponent.swayAmplitude;
    const swayFrequency = DecorationComponent.swayFrequency;

    const parentEntityIndex = DecorationComponent.parentEntityIndex;
    const localX = DecorationComponent.localX;
    const localY = DecorationComponent.localY;
    const inheritParentRotation = DecorationComponent.inheritParentRotation;
    const innerZArr = DecorationComponent.innerZ;

    const rawInner = config.innerZ ?? config.zIndex ?? 0;
    const z = rawInner | 0;
    const innerZClamped =
      z < DECORATION_INNER_Z_MIN
        ? DECORATION_INNER_Z_MIN
        : z > DECORATION_INNER_Z_MAX
          ? DECORATION_INNER_Z_MAX
          : z;

    const parent = spawnParent(config);
    const hasParent = parent >= 0;
    if (hasParent) {
      parentEntityIndex[i] = parent;
      localX[i] = config.localX ?? 0;
      localY[i] = config.localY ?? 0;
      inheritParentRotation[i] = config.inheritParentRotation === false ? 0 : 1;
      innerZArr[i] = innerZClamped;
      x[i] = 0;
      y[i] = 0;
    } else {
      parentEntityIndex[i] = decorationNoParent();
      localX[i] = 0;
      localY[i] = 0;
      inheritParentRotation[i] = 0;
      innerZArr[i] = innerZClamped;
      x[i] = randomRange(config.x);
      y[i] = randomRange(config.y);
    }

    // New generation invalidates stale Decoration facades held across despawn/reuse.
    generation[i] = (generation[i] + 1) >>> 0;

    // Draw offset (defaults to 0): moves the sprite, not the point it sorts or culls at
    offsetX[i] = config.offsetX ?? 0;
    offsetY[i] = config.offsetY ?? 0;
    // Sort offset (defaults to 0): moves the point it sorts at, not the sprite or the point it culls at
    DecorationComponent.sortOffsetY[i] = config.sortOffsetY ?? 0;
    // A face (DX-FACES): a slot from the pool must not keep the last one's. DX-FACEDEPTH: its innerZ (0 a wall, 1 to 7 what
    // is stuck on it) rides in its height's top bits: the depth's tie on a shared plane.
    if (config.faceNormalX === undefined) {
      DecorationComponent.faceOct[i] = 0;
    } else {
      const oct = encodeFaceNormal(config.faceNormalX, config.faceNormalY, config.faceNormalZ);
      DecorationComponent.faceOct[i] = oct;
      DecorationComponent.faceZ[i] = encodeFaceHeight(config.faceHeight ?? 0, innerZClamped);
      // DX-BARRIOS: faces in use, for good (the G-buffer turns on by itself).
      if (oct !== 0) this._markFacesInUse();
    }
    // N-273: the entity it is part of (a slot from the pool must not keep the last one's). N-275: an attached one is part
    // of its parent unless it says otherwise.
    DecorationComponent.owner[i] = config.owner !== undefined ? ownerSlot(config.owner) : hasParent ? parent + 1 : 0;

    // Visual properties
    scaleX[i] = randomRange(config.scaleX, 1);
    scaleY[i] = randomRange(config.scaleY, 1);

    {
      // H-11a. `config.rotation` is undefined for the overwhelming majority of
      // spawns, so `a` is 0 and both transcendentals are spent producing values
      // that are already exact constants.
      //
      // The guard is `Object.is(a, 0)` and NOT `a === 0` or `a !== 0`, because
      // this was wrong the first time it was written. `-0 !== 0` is false, so an
      // `a !== 0` guard sends -0 down the FAST path and returns +0 where
      // `Math.sin(-0)` is -0. `Object.is` is true for +0 only, so -0 falls
      // through to the transcendentals and keeps its sign.
      //
      // That sign is not observable in rotation composition (+0 and -0 compare
      // and multiply identically there), but the claim being made here is
      // BIT-IDENTICAL, and that claim has to survive -0 or it has to be
      // withdrawn. `rotationParity.test.js` pins the whole domain.
      const a = config.rotation ?? 0;
      const isPlusZero = Object.is(a, 0);
      const c = isPlusZero ? 1 : Math.cos(a);
      const s = isPlusZero ? 0 : Math.sin(a);
      baseRotC[i] = c;
      baseRotS[i] = s;
      rotC[i] = c;
      rotS[i] = s;
    }
    // DX-DECOSKEW: a sheared decoration's facing is its shear (skewMarkerC, skewX), not a rotation, and it hangs
    // unturned (no parent rotation, no sway), so the attachment pass and the sway leave the facing as written here.
    const kx = config.skewX ?? 0;
    const ky = config.skewY ?? 0;
    DecorationComponent.skewX[i] = kx;
    DecorationComponent.skewY[i] = ky;
    const sheared = kx !== 0 || ky !== 0;
    if (sheared) {
      const c = skewMarkerC(kx, ky);
      baseRotC[i] = c;
      baseRotS[i] = kx;
      rotC[i] = c;
      rotS[i] = kx;
      inheritParentRotation[i] = 0;
    }
    alpha[i] = randomRange(config.alpha, 1);
    tint[i] = config.tint ?? 0xffffff;
    anchorX[i] = config.anchorX ?? 0.5;
    anchorY[i] = config.anchorY ?? 1;
    decorationTextureId[i] = textureId;

    // Sway animation.
    DecorationComponent.swaySkew[i] = config.swaySkew ? 1 : 0;
    sway[i] = sheared ? 0 : config.swaySkew ? SWAY_LOOP_SKEW : config.sway ? SWAY_LOOP : 0;
    swayAmplitude[i] = config.swayAmplitude ?? 0.025;
    swayFrequency[i] = config.swayFrequency ?? 1.0;
    DecorationComponent.swayPhase[i] = 0;

    DecorationComponent.layerMask[i] = Layer.resolveSubscriptions(config);

    // Initially off-screen (will be updated by culling)
    isItOnScreen[i] = 0;

    DecorationComponent.swayStart[i] = 0;

    // Claim this slot (must be last - signals to other workers that this slot is in use)
    DecorationComponent.active[i] = 1;
    // E-203: the renderer copies it to the GPU.
    DecorationMarks.mark(i);
    return hasParent;
  }

  /** Slot `i` appended to the active list, its ring record written. The caller holds the list's lock. */
  static _listUnlocked(i, hasParent) {
    const data = this.activeDecorationsData;
    const slot = data[0];
    data[1 + slot] = i;
    data[0] = slot + 1;
    if (DecorationComponent.listPos) DecorationComponent.listPos[i] = slot + 1;
    if (hasParent) this._countAttached(1);
    this._countListChange(slot + 1, slot, i);
  }

  /**
   * Spawn multiple decorations at once (batch spawn)
   *
   * Any of x, y, texture, scaleX, scaleY, rotation, alpha, tint, sortOffsetY, skewX, skewY, faceNormalX, faceNormalY,
   * faceNormalZ, faceHeight and innerZ may be an array or a typed array instead: one
   * value per decoration, decoration i taking element i (a scene file's decorations load this way, one call per
   * class). count then defaults to the first such array's length, and `out`, when given, receives each decoration's
   * pool index (the first `spawned` of its entries).
   *
   * @param {Object} config - Same as spawn(), but spawns multiple
   * @param {number} [config.count=1] - Number of decorations to spawn
   * @param {Int32Array|Uint32Array|number[]} [config.out] - With per-decoration arrays: their pool indices, in order
   * @returns {number} - Number of decorations actually spawned (with a parent, no more than its attachment row takes)
   *
   * @example
   * // Spawn 100 grass decorations
   * DecorationPool.spawnMany({
   *   count: 100,
   *   x: { min: 0, max: worldWidth },
   *   y: { min: 0, max: worldHeight },
   *   texture: "grass1",
   *   anchorY: 1.0,
   * });
   *
   * // Three, where they were placed
   * DecorationPool.spawnMany({ x: [10, 50, 90], y: [40, 42, 40], scaleX: [1, 1.2, 0.9], texture: "rock1" });
   */
  static spawnMany(config) {
    if (hasPerDecorationValues(config)) return this._spawnManyPerDecoration(config);
    const parent = spawnParent(config);
    const count = parent >= 0 ? this._attachable(parent, config.count ?? 1) : config.count ?? 1;
    // E-650 step 3: the texture resolved once; the slots popped, and each lock taken, once a chunk (_publishSpawned).
    let textureId = 0;
    if (config.texture) textureId = SpriteSheetRegistry.getAnimationIndex('bigAtlas', config.texture) ?? 0;
    const slots = batchSlots;
    const parented = batchAttached;
    let spawned = 0;
    while (spawned < count) {
      const want = count - spawned < BATCH_CHUNK ? count - spawned : BATCH_CHUNK;
      const got = this.acquireIndices(want, slots, 0);
      for (let k = 0; k < got; k++) {
        const i = slots[k];
        parented[k] = this._writeSpawned(i, config, textureId) ? 1 : 0;
        this.noteReach(i);
      }
      spawned += this._publishSpawned(slots, parented, got);
      if (got < want) {
        console.warn('DecorationPool: No free slots available');
        break;
      }
    }
    return spawned;
  }

  /** spawnMany with per-decoration arrays: its own loop, so the plain one keeps no branch for them. */
  static _spawnManyPerDecoration(config) {
    const keys = [];
    const lists = [];
    for (let k = 0; k < PER_DECORATION_KEYS.length; k++) {
      const value = config[PER_DECORATION_KEYS[k]];
      if (isValueList(value)) {
        keys.push(PER_DECORATION_KEYS[k]);
        lists.push(value);
      }
    }
    const parent = spawnParent(config);
    const count = parent >= 0 ? this._attachable(parent, config.count ?? lists[0].length) : config.count ?? lists[0].length;
    const out = config.out;
    // One config for every decoration, its per-decoration keys written before each one's columns.
    const one = Object.assign({}, config);
    const textureEach = isValueList(config.texture);
    let textureId = 0;
    if (!textureEach && config.texture) textureId = SpriteSheetRegistry.getAnimationIndex('bigAtlas', config.texture) ?? 0;
    const slots = batchSlots;
    const parented = batchAttached;
    let spawned = 0;
    while (spawned < count) {
      const want = count - spawned < BATCH_CHUNK ? count - spawned : BATCH_CHUNK;
      const got = this.acquireIndices(want, slots, 0);
      for (let k = 0; k < got; k++) {
        const d = spawned + k;
        for (let j = 0; j < keys.length; j++) one[keys[j]] = lists[j][d];
        let tex = textureId;
        if (textureEach) tex = one.texture ? SpriteSheetRegistry.getAnimationIndex('bigAtlas', one.texture) ?? 0 : 0;
        const i = slots[k];
        parented[k] = this._writeSpawned(i, one, tex) ? 1 : 0;
        this.noteReach(i);
        if (out) out[d] = i;
      }
      spawned += this._publishSpawned(slots, parented, got);
      if (got < want) {
        console.warn('DecorationPool: No free slots available');
        break;
      }
    }
    return spawned;
  }

  /**
   * E-650 step 3: `n` decorations whose columns are written (_writeSpawned), shown: appended to the active list under its
   * lock once, in order (the same rows and ring records as one spawn after another), then the world-owned ones
   * (`parented[k]` 0) into the grid under its lock once, and (DX-GPUDECO) the attached ones into their parent's
   * attachment row, in order. Returns how many stay: one whose row another thread filled since the caller's room was
   * read is despawned.
   */
  static _publishSpawned(slots, parented, n) {
    if (n <= 0) return 0;
    if (this.activeDecorationsData) {
      this._lockActiveList();
      try {
        for (let k = 0; k < n; k++) this._listUnlocked(slots[k], parented[k] === 1);
      } finally {
        this._unlockActiveList();
      }
    }
    if (DecorationSpatial.head !== null && DecorationSpatial.cellOf !== null) {
      DecorationSpatial._lockSpatial();
      try {
        for (let k = 0; k < n; k++) if (parented[k] === 0) DecorationSpatial._insertUnlocked(slots[k]);
      } finally {
        DecorationSpatial._unlockSpatial();
      }
    }
    let stay = n;
    for (let k = 0; k < n; k++) {
      if (parented[k] === 0) continue;
      const i = slots[k];
      if (!this.pushAttached(DecorationComponent.parentEntityIndex[i], i)) {
        this.despawn(i);
        stay--;
      }
    }
    return stay;
  }

  /**
   * Despawn a decoration by index
   *
   * @param {number} index - The decoration index to despawn
   * @returns {boolean} - True if despawned, false if invalid index or already inactive
   */
  static despawn(index) {
    if (!this.initialized || !this.freeList || !this.freeListTop) {
      console.warn('DecorationPool.despawn() called before initialization');
      return false;
    }

    if (index < 0 || index >= this.maxCount) {
      console.warn(`DecorationPool.despawn(): Invalid index ${index}`);
      return false;
    }

    if (DecorationComponent.active[index] === 0) {
      return false; // Already inactive
    }

    const p = DecorationComponent.parentEntityIndex[index];
    const wasAttached = p !== decorationNoParent();
    if (wasAttached) {
      this.removeAttached(p, index);
    }
    DecorationComponent.parentEntityIndex[index] = decorationNoParent();

    return this._despawnDecorationCore(index, wasAttached);
  }

  /**
   * E-650 step 3: despawn the first `count` pool indices of `ids` (all of them by default), as many despawn() calls in
   * that order would, with each lock taken once for up to 1 024 of them: blood that dries, a wall's broken windows, a
   * cut field. An index that is not live (out of range, already despawned, or twice in `ids`) is skipped.
   * @param {ArrayLike<number>} ids
   * @param {number} [count] - default ids.length
   * @returns {number} how many were despawned
   */
  static despawnMany(ids, count = ids.length) {
    if (!this.initialized || !this.freeList || !this.freeListTop) {
      console.warn('DecorationPool.despawnMany() called before initialization');
      return 0;
    }
    const n = count < ids.length ? count | 0 : ids.length;
    const noParent = decorationNoParent();
    const parentOf = DecorationComponent.parentEntityIndex;
    const slots = batchSlots;
    const attached = batchAttached;
    let got = 0;
    let done = 0;
    for (let k = 0; k < n; k++) {
      const index = ids[k];
      if (!(index >= 0 && index < this.maxCount) || DecorationComponent.active[index] === 0) continue;
      const p = parentOf[index];
      const wasAttached = p !== noParent;
      if (wasAttached) this.removeAttached(p, index);
      parentOf[index] = noParent;
      this._retire(index);
      slots[got] = index;
      attached[got] = wasAttached ? 1 : 0;
      if (++got === BATCH_CHUNK) {
        this._unlistMany(slots, attached, got);
        done += got;
        got = 0;
      }
    }
    if (got > 0) this._unlistMany(slots, attached, got);
    return done + got;
  }

  /**
   * Despawn all decorations
   * WARNING: This is NOT thread-safe - only call from a single context when no other
   * workers are spawning/despawning decorations
   */
  static despawnAll() {
    if (!this.initialized || !this.freeList || !this.freeListTop) return;

    clearAllDecorationFacades();

    if (this._attachedDecorationCount) {
      this._attachedDecorationCount.fill(0);
      // DX-GPUDECO: no parent left.
      this._countParentsChange();
    }
    if (this._attachedDecorationIndices) {
      this._attachedDecorationIndices.fill(0);
    }

    // Mark all as inactive
    const active = DecorationComponent.active;
    const isItOnScreen = DecorationComponent.isItOnScreen;
    const parentEntityIndex = DecorationComponent.parentEntityIndex;
    for (let i = 0; i < this.maxCount; i++) {
      active[i] = 0;
      isItOnScreen[i] = 0;
      parentEntityIndex[i] = decorationNoParent();
    }
    DecorationMarks.markAll();

    // Clear activeDecorationsData compact list
    if (this.activeDecorationsData) {
      this._lockActiveList();
      try {
        this.activeDecorationsData[0] = 0;
        if (DecorationComponent.listPos) DecorationComponent.listPos.fill(0);
        // N-141: no decoration left, no reach.
        if (this._activeListLock !== null && this._activeListLock.length > DECORATION_MAX_REACH) {
          Atomics.store(this._activeListLock, DECORATION_MAX_REACH, 0);
        }
        // DX-GPUDECO: nor an attached one's.
        if (this._activeListLock !== null && this._activeListLock.length > DECORATION_ATTACHED_REACH) {
          Atomics.store(this._activeListLock, DECORATION_ATTACHED_REACH, 0);
        }
        // E-334: none attached either.
        if (this._activeListLock !== null && this._activeListLock.length > DECORATION_ATTACHED_COUNT) {
          Atomics.store(this._activeListLock, DECORATION_ATTACHED_COUNT, 0);
        }
        this._countListChange(DECORATION_RING_CLEAR, 0, 0);
      } finally {
        this._unlockActiveList();
      }
    }

    DecorationSpatial.clear();

    // Reset free list with interleaved ordering (reduces cache contention in multi-worker scenarios)
    this.resetFreeListInterleaved();
  }

  /**
   * Initialize activeDecorationsData from SharedArrayBuffer
   * Called by workers during initialization
   * @param {SharedArrayBuffer} buffer - The SAB for activeDecorationsData
   */
  static initializeActiveList(buffer, lockBuffer = null, ringBuffer = null) {
    if (buffer) {
      this.activeDecorationsData = new (PoolSlotArray(this.maxCount))(buffer);
    }
    this._activeListLock = lockBuffer ? new Int32Array(lockBuffer) : null;
    // E-650: the change ring, a whole number of records, a power of two of them.
    const records = ringBuffer ? (ringBuffer.byteLength / (4 * DECORATION_RING_WORDS)) | 0 : 0;
    const ringFits = records > 0 && (records & (records - 1)) === 0;
    this._listRing = ringFits ? new Int32Array(ringBuffer, 0, records * DECORATION_RING_WORDS) : null;
    this._listRingMask = ringFits ? records - 1 : 0;
    // E-179c: moves count in the same header, when it has room for them.
    const lock = this._activeListLock;
    DecorationSpatial._epochs = lock !== null && lock.length > DECORATION_MOVE_EPOCH ? lock : null;
  }

  /**
   * Reset all decoration pool state (extends parent reset)
   * Called when switching scenes to clear stale static state
   */
  static reset() {
    super.reset();
    this.activeDecorationsData = null;
    this._activeListLock = null;
    this._listRing = null;
    this._listRingMask = 0;
    this._copyEpoch = -1;
    this._textureSizes = new Map();
    DecorationMarks.reset();
    DecorationSpatial._epochs = null;
    clearAllDecorationFacades();
    this._attachedDecorationCount = null;
    this._attachedDecorationIndices = null;
    this._attachmentEntityCount = 0;
    this._maxAttachedPerEntity = 0;
    this._attachRefusedWarned = false;
    DecorationSpatial.reset();
  }
}

// N-666 (F5): the pool's lists, rings, attachments and the spatial grid of the scene that ends.
onSceneReset(() => DecorationPool.reset());

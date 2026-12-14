// DecorationSpatial.js - SAB spatial hash for world-owned decorations (not parented).
// Intrusive doubly-linked lists per cell; no maxPerCell. Mutate on spawn/despawn/move.
// E-129: the links are the decoration pool's slot ids, u16 up to 65 535 decorations and u32 past that, with
// their "no decoration" value (0xffff or 0xffffffff), chosen once in initialize from maxDecorations.

import { DecorationComponent } from '../components/decorationComponent.js';
import { PoolSlotArray, poolSlotNone } from '../util/poolSlotWidth.js';
import { acquireWordLock, releaseWordLock } from '../util/wordLock.js';
import { DecorationMarks } from './decorationMarks.js';

const NOT_IN_GRID = -1;

/**
 * E-179c: the words of the decoration pool's list header (its lock's buffer, a cache line) past the lock: how many times
 * the active list changed (spawns, despawns, a clear) and how many times a world-owned decoration moved, so a reader
 * can tell a frame that changed neither. Readers take -1 where the header has no room for them.
 */
export const DECORATION_LIST_EPOCH = 1;
export const DECORATION_MOVE_EPOCH = 2;
/**
 * N-141: the largest reach (px, rounded up) any decoration of the pool has had from its position to the farthest
 * corner of its sprite (its anchor, scale and draw offset), since the last despawnAll. The particle worker pads the
 * decorations' screen test with it, so a large one is kept while any part of it shows.
 */
export const DECORATION_MAX_REACH = 3;
/**
 * E-334: how many decorations the active list holds with a parent (spawned attached, not yet despawned), changed under
 * the list's lock with the list. The particle worker skips the attached pass when it reads 0.
 */
export const DECORATION_ATTACHED_COUNT = 4;
/**
 * E-650: how many times a world-owned decoration's move took it into the grid from outside it or out of it (its cell
 * went from none to one or back). The particle worker's list of the decorations outside the grid changes only then: a
 * move inside the grid leaves it as it was.
 */
export const DECORATION_EDGE_EPOCH = 7;
/**
 * DX-GPUDECO (contract C3): moves (+1) each time an entity's attached count (DecorationPool._attachedDecorationCount)
 * goes from 0 to 1 or drops to 0, after the count is written: the entities that have attached decorations changed.
 * Pre-render's list of the parents changes only then; it builds it again when it reads a new value.
 */
export const DECORATION_PARENTS_EPOCH = 8;
/**
 * DX-GPUDECO (contract C3): the largest reach (px, rounded up) an attached decoration has had from its parent's position
 * since the last despawnAll: its |local| plus its own reach (DecorationPool.decorationReach), raised as
 * DECORATION_MAX_REACH is, at spawn and whenever its local, size, anchor or offset changes. Pre-render grows a parent's
 * cull by it.
 */
export const DECORATION_ATTACHED_REACH = 9;

export class DecorationSpatial {
  static cellSize = 0;
  static invCellSize = 0;
  static gridWidth = 0;
  static gridHeight = 0;
  static totalCells = 0;
  static maxDecorations = 0;
  /** The links' "no decoration": 0xffff, or 0xffffffff past 65 535 decorations. */
  static empty = 0xffff;

  /** @type {Uint16Array|Uint32Array|null} */
  static head = null;
  /** @type {Uint16Array|Uint32Array|null} */
  static next = null;
  /** @type {Uint16Array|Uint32Array|null} */
  static prev = null;
  /** @type {Int32Array|null} */
  static cellOf = null;
  /** @type {Int32Array|null} */
  static _lock = null;
  /** @type {Int32Array|null} E-179c: the pool's list header (DECORATION_MOVE_EPOCH counts the moves), when it has room. */
  static _epochs = null;

  /**
   * @param {Object} buffers
   * @param {SharedArrayBuffer} buffers.head
   * @param {SharedArrayBuffer} buffers.next
   * @param {SharedArrayBuffer} buffers.prev
   * @param {SharedArrayBuffer} buffers.cellOf
   * @param {SharedArrayBuffer} [buffers.lock]
   * @param {Object} metadata
   * @param {number} metadata.cellSize
   * @param {number} metadata.gridWidth
   * @param {number} metadata.gridHeight
   * @param {number} metadata.maxDecorations
   * @param {boolean} [fillEmpty=true] - Main thread fills sentinels; workers only attach views
   */
  static initialize(buffers, metadata, fillEmpty = true) {
    this.cellSize = metadata.cellSize || 0;
    this.invCellSize = this.cellSize > 0 ? 1 / this.cellSize : 0;
    this.gridWidth = metadata.gridWidth | 0;
    this.gridHeight = metadata.gridHeight | 0;
    this.totalCells = this.gridWidth * this.gridHeight;
    this.maxDecorations = metadata.maxDecorations | 0;
    const Slot = PoolSlotArray(this.maxDecorations);
    this.empty = poolSlotNone(this.maxDecorations);

    this.head = buffers.head ? new Slot(buffers.head) : null;
    this.next = buffers.next ? new Slot(buffers.next) : null;
    this.prev = buffers.prev ? new Slot(buffers.prev) : null;
    this.cellOf = buffers.cellOf ? new Int32Array(buffers.cellOf) : null;
    this._lock = buffers.lock ? new Int32Array(buffers.lock) : null;

    if (fillEmpty) {
      this.clearUnlocked();
    }
  }

  static reset() {
    this.cellSize = 0;
    this.invCellSize = 0;
    this.gridWidth = 0;
    this.gridHeight = 0;
    this.totalCells = 0;
    this.maxDecorations = 0;
    this.empty = 0xffff;
    this.head = null;
    this.next = null;
    this.prev = null;
    this.cellOf = null;
    this._lock = null;
  }

  /** The grid's lock: spins briefly, then a worker sleeps on it (N-669, wordLock.js). */
  static _lockSpatial() {
    const lock = this._lock;
    if (lock) acquireWordLock(lock, 0);
  }

  static _unlockSpatial() {
    const lock = this._lock;
    if (lock) releaseWordLock(lock, 0);
  }

  /**
   * @param {number} x
   * @param {number} y
   * @returns {number} cell index or -1 if OOB / uninitialized
   */
  static getCellIndex(x, y) {
    if (!this.gridWidth || !this.invCellSize) return NOT_IN_GRID;
    const col = (x * this.invCellSize) | 0;
    const row = (y * this.invCellSize) | 0;
    if (col < 0 || col >= this.gridWidth || row < 0 || row >= this.gridHeight) {
      return NOT_IN_GRID;
    }
    return row * this.gridWidth + col;
  }

  /** Clear all lists (caller must hold lock, or use clear()). */
  static clearUnlocked() {
    const EMPTY = this.empty;
    if (this.head) this.head.fill(EMPTY);
    if (this.next) this.next.fill(EMPTY);
    if (this.prev) this.prev.fill(EMPTY);
    if (this.cellOf) this.cellOf.fill(NOT_IN_GRID);
  }

  static clear() {
    if (!this.head) return;
    this._lockSpatial();
    try {
      this.clearUnlocked();
    } finally {
      this._unlockSpatial();
    }
  }

  /**
   * Link decoration into cell for its current DecorationComponent.x/y.
   * No-op if OOB, already indexed, or spatial not initialized.
   * @param {number} decoIdx
   */
  static insert(decoIdx) {
    if (!this.head || !this.cellOf) return;
    if (decoIdx < 0 || decoIdx >= this.maxDecorations) return;

    this._lockSpatial();
    try {
      this._insertUnlocked(decoIdx);
    } finally {
      this._unlockSpatial();
    }
  }

  static _insertUnlocked(decoIdx) {
    if (this.cellOf[decoIdx] !== NOT_IN_GRID) return;

    const cell = this.getCellIndex(DecorationComponent.x[decoIdx], DecorationComponent.y[decoIdx]);
    if (cell < 0) return;

    const EMPTY = this.empty;
    const head = this.head;
    const next = this.next;
    const prev = this.prev;
    const oldHead = head[cell];
    head[cell] = decoIdx;
    next[decoIdx] = oldHead;
    prev[decoIdx] = EMPTY;
    if (oldHead !== EMPTY) {
      prev[oldHead] = decoIdx;
    }
    this.cellOf[decoIdx] = cell;
  }

  /**
   * Unlink decoration from its cell if indexed.
   * @param {number} decoIdx
   */
  static remove(decoIdx) {
    if (!this.head || !this.cellOf) return;
    if (decoIdx < 0 || decoIdx >= this.maxDecorations) return;

    this._lockSpatial();
    try {
      this._removeUnlocked(decoIdx);
    } finally {
      this._unlockSpatial();
    }
  }

  static _removeUnlocked(decoIdx) {
    const cell = this.cellOf[decoIdx];
    if (cell === NOT_IN_GRID) return;

    const EMPTY = this.empty;
    const next = this.next;
    const prev = this.prev;
    const n = next[decoIdx];
    const p = prev[decoIdx];

    if (p !== EMPTY) {
      next[p] = n;
    } else {
      this.head[cell] = n;
    }
    if (n !== EMPTY) {
      prev[n] = p;
    }

    next[decoIdx] = EMPTY;
    prev[decoIdx] = EMPTY;
    this.cellOf[decoIdx] = NOT_IN_GRID;
  }

  /** E-179c: one more move in the list header, after the position is written (a reader that saw the old count runs again). */
  static _countMove() {
    const e = this._epochs;
    if (e !== null) Atomics.add(e, DECORATION_MOVE_EPOCH, 1);
  }

  /**
   * Update world position arrays then re-index (same cell = no list surgery).
   * @param {number} decoIdx
   * @param {number} x
   * @param {number} y
   */
  static move(decoIdx, x, y) {
    if (!this.head || !this.cellOf) {
      if (DecorationComponent.x) {
        DecorationComponent.x[decoIdx] = x;
        DecorationComponent.y[decoIdx] = y;
        this._countMove();
        DecorationMarks.mark(decoIdx);
      }
      return;
    }
    if (decoIdx < 0 || decoIdx >= this.maxDecorations) return;

    this._lockSpatial();
    try {
      DecorationComponent.x[decoIdx] = x;
      DecorationComponent.y[decoIdx] = y;
      this._countMove();
      DecorationMarks.mark(decoIdx);

      const newCell = this.getCellIndex(x, y);
      const oldCell = this.cellOf[decoIdx];

      if (oldCell === newCell) return;
      // E-650: in or out of the grid, before the reader can see the cell change (it holds this lock to walk the cells).
      if ((oldCell === NOT_IN_GRID) !== (newCell < 0)) {
        const e = this._epochs;
        if (e !== null && e.length > DECORATION_EDGE_EPOCH) Atomics.add(e, DECORATION_EDGE_EPOCH, 1);
      }

      if (oldCell !== NOT_IN_GRID) {
        this._removeUnlocked(decoIdx);
      }
      if (newCell >= 0) {
        this._insertUnlocked(decoIdx);
      }
    } finally {
      this._unlockSpatial();
    }
  }

  /**
   * Broadphase cells + exact circle filter. Fills out with pool indices.
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   * @param {Uint16Array|Uint32Array} out pool indices (a Uint32Array past 65 535 decorations)
   * @returns {number} count written (capped by out.length)
   */
  static queryCircle(x, y, radius, out) {
    if (!this.head || !out || out.length === 0) return 0;
    if (!this.gridWidth || !this.invCellSize) return 0;

    const r = radius < 0 ? 0 : radius;
    const r2 = r * r;

    let minCol = ((x - r) * this.invCellSize) | 0;
    let maxCol = ((x + r) * this.invCellSize) | 0;
    let minRow = ((y - r) * this.invCellSize) | 0;
    let maxRow = ((y + r) * this.invCellSize) | 0;

    if (minCol < 0) minCol = 0;
    if (minRow < 0) minRow = 0;
    if (maxCol >= this.gridWidth) maxCol = this.gridWidth - 1;
    if (maxRow >= this.gridHeight) maxRow = this.gridHeight - 1;
    if (minCol > maxCol || minRow > maxRow) return 0;

    const EMPTY = this.empty;
    const xs = DecorationComponent.x;
    const ys = DecorationComponent.y;
    const head = this.head;
    const next = this.next;
    const gridW = this.gridWidth;
    const outLen = out.length;
    let count = 0;

    this._lockSpatial();
    try {
      for (let row = minRow; row <= maxRow; row++) {
        const rowBase = row * gridW;
        for (let col = minCol; col <= maxCol; col++) {
          let deco = head[rowBase + col];
          while (deco !== EMPTY) {
            const dx = xs[deco] - x;
            const dy = ys[deco] - y;
            if (dx * dx + dy * dy <= r2) {
              out[count++] = deco;
              if (count >= outLen) return count;
            }
            deco = next[deco];
          }
        }
      }
    } finally {
      this._unlockSpatial();
    }

    return count;
  }
}

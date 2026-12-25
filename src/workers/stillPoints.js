// E-720. The spatial grid's still points: the entities of the types that declare `static isStatic` and that only a sprite
// puts in the grid (isStillPointType). A spatial worker keeps the list of them in every cell, ascending, and looks at one
// again only when its block of ids was marked (staticScenery.js: spawned, despawned, moved by a setter, shown or hidden),
// so a birth or a death costs that entity and its cell, and the rest of them nothing. The grid's passes walk the active
// list without them (`moving`), and the cells come out as if they had walked them all: ids ascending, the first
// maxEntitiesPerCell. The ones whose ids come before every other type's stay where they are at the front of their cells;
// the others are put after (or among) the ids each pass bins.
//
// Every worker keeps the lists of the whole grid, so rows that change owner (E-586) need no new list; only the owner of a
// row writes its cells and its entities' poses.

import { Grid as GridImport } from '../core/grid.js';
import { STATIC_BLOCK_SHIFT, isInGridType, isStillPointType } from '../core/staticScenery.js';
import { Collider as ColliderImport } from '../components/collider.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { Transform as TransformImport } from '../components/transform.js';
import { LINK_COUNT } from '../components/transformLayout.js';
import { entityIdNone } from '../util/entityIdWidth.js';

const Collider = ColliderImport;
const Grid = GridImport;
const SpriteRenderer = SpriteRendererImport;
const Transform = TransformImport;

/** cellOf: not in the grid (never spawned, dead, hidden), and shown at a NaN position. */
const HIDDEN = -1;
const NO_PLACE = -2;
/** lateAt: its ids are to be written again. */
const UNPLACED = 0xffff;

/** One list of ids a cell, ascending, linked through the shared next and prev. */
class CellLists {
  constructor(cells) {
    this.head = new Int32Array(cells).fill(-1);
    this.tail = new Int32Array(cells).fill(-1);
    this.count = new Int32Array(cells);
  }
}

export class StillPoints {
  /**
   * @param {Array<[number, number]>} ranges [start, end) of ids of each still type, ascending
   * @param {number} frontEnd the still ids under it come before every other type's in the grid
   * @param {boolean} lateIsLast the others come after every other type's
   * @param {Int32Array} blocks staticScenery.js staticBlocks()
   */
  constructor(ranges, frontEnd, lateIsLast, blocks, entityCount, gridWidth, gridHeight, maxPerCell) {
    const cells = gridWidth * gridHeight;
    this.ranges = Int32Array.from(ranges.flat());
    this.frontEnd = frontEnd;
    this.lateIsLast = lateIsLast;
    this.blocks = blocks;
    this.firstBlock = ranges[0][0] >> STATIC_BLOCK_SHIFT;
    this.lastBlock = (ranges[ranges.length - 1][1] - 1) >> STATIC_BLOCK_SHIFT;
    /** Each block's count as last looked at; none is -1 at the start, so the first look takes them all. */
    this.seen = new Int32Array(blocks.length).fill(-1);
    this.width = gridWidth;
    this.height = gridHeight;
    this.maxPerCell = maxPerCell;
    this.cellOf = new Int32Array(entityCount).fill(HIDDEN);
    this.next = new Int32Array(entityCount);
    this.prev = new Int32Array(entityCount);
    this.front = new CellLists(cells);
    this.late = new CellLists(cells);
    /** Per cell, the front ids it holds: their count, capped. */
    this.held = new Uint8Array(cells);
    /** Cells with more front ids than they hold; the late ids of the whole grid. */
    this.crowded = 0;
    this.lateTotal = 0;
    /** Per cell, how many ids came before its late ones when they were last written (lateIsLast). */
    this.lateAt = new Uint16Array(cells).fill(UNPLACED);
    /** The owned cells whose list changed since they were last written, and a flag for each. */
    this.changed = new Int32Array(cells);
    this.changedCount = 0;
    this.isChanged = new Uint8Array(cells);
    /** Rows this worker took over, to write in full. */
    this.taken = new Uint8Array(gridHeight);
    this.anyTaken = false;
    /** Shown ones, in the whole scene (the no-body count). */
    this.shown = 0;
    /** One of them follows a parent: it moves unannounced, and the worker goes back to looking at every entity. */
    this.linked = false;
    /** The active list without the still ones, [count, ids...], and the list it was made from: its version, its count. */
    this.moving = new Int32Array(entityCount + 1);
    this.version = 0;
    this.listed = -1;
    this.scratch = new Int32Array(maxPerCell);
  }

  /** The active list without the still ones (`moving`), made again when the list's version or its count moved. */
  takeList(activeData, versionData) {
    // The version before the list: a change after this read moves it again.
    const version = versionData ? Atomics.load(versionData, 0) : 0;
    const total = activeData[0];
    if (versionData && version === this.version && total === this.listed) return;
    this.version = version;
    this.listed = total;
    const ranges = this.ranges;
    const out = this.moving;
    let n = 0;
    let a = 1;
    let from = 0;
    for (let r = 0; r <= ranges.length; r += 2) {
      const to = r < ranges.length ? ranges[r] : Infinity;
      const end = to === Infinity ? total + 1 : firstAtLeast(activeData, a, total + 1, to);
      // Logic may be moving the list along meanwhile: only what belongs between the two ranges is taken.
      for (; a < end; a++) {
        const id = activeData[a];
        if (id >= from && id < to) out[1 + n++] = id;
      }
      if (to === Infinity) break;
      from = ranges[r + 1];
      a = firstAtLeast(activeData, a, total + 1, from);
    }
    out[0] = n;
  }

  /**
   * Looks at the still ones of the blocks marked since the last call: their cells' lists brought up to date, and the
   * poses of the ones in this worker's rows.
   * @param {SpatialWorker} worker
   */
  look(worker) {
    const { blocks, seen, ranges, lastBlock } = this;
    for (let b = this.firstBlock; b <= lastBlock; b++) {
      const count = Atomics.load(blocks, b);
      if (count === seen[b]) continue;
      seen[b] = count;
      const from = b << STATIC_BLOCK_SHIFT;
      const to = from + (1 << STATIC_BLOCK_SHIFT);
      for (let r = 0; r < ranges.length; r += 2) {
        const start = ranges[r] > from ? ranges[r] : from;
        const end = ranges[r + 1] < to ? ranges[r + 1] : to;
        // E-136: a pose that was not the one there.
        if (start < end && this._lookAt(start, end, worker)) worker._poseChanged = true;
      }
    }
  }

  _lookAt(start, end, worker) {
    const { cellOf, width } = this;
    const { invCellSize, rowOwnership, workerId, entityPosData, _slotLife: slotLife } = worker;
    const { x, y, parent } = Transform;
    const { offsetX, offsetY } = Collider;
    const shown = SpriteRenderer.active;
    const maxCol = width - 1;
    const maxRow = this.height - 1;
    const links = Transform.links[LINK_COUNT] !== 0;
    let poseChanged = false;
    for (let e = start; e < end; e++) {
      const was = cellOf[e];
      let cell = HIDDEN;
      let row = 0;
      let posX = 0;
      let posY = 0;
      // Alive (its spawn is over: Messages.activateGeneration, before its mark) and shown.
      if ((slotLife[e] & 3) === 2 && shown[e] !== 0) {
        if (links && parent[e] < entityIdNone) this.linked = true;
        posX = x[e] + offsetX[e];
        posY = y[e] + offsetY[e];
        cell = NO_PLACE;
        if (posX === posX && posY === posY) {
          const c = (posX * invCellSize) | 0;
          const r = (posY * invCellSize) | 0;
          row = r < 0 ? 0 : r > maxRow ? maxRow : r;
          cell = row * width + (c < 0 ? 0 : c > maxCol ? maxCol : c);
        }
      }
      if (cell !== was) {
        cellOf[e] = cell;
        this.shown += (cell !== HIDDEN ? 1 : 0) - (was !== HIDDEN ? 1 : 0);
        if (was >= 0) this._leave(e, was, rowOwnership, workerId);
        if (cell >= 0) this._join(e, cell, rowOwnership, workerId);
      }
      if (cell >= 0 && rowOwnership[row] === workerId && writePose(entityPosData, e, posX, posY)) poseChanged = true;
    }
    return poseChanged;
  }

  _join(e, cell, rowOwnership, workerId) {
    const lists = e < this.frontEnd ? this.front : this.late;
    const { next, prev } = this;
    // Most join at the end: the first look takes the ids ascending.
    let before = lists.tail[cell];
    while (before > e) before = prev[before];
    const after = before < 0 ? lists.head[cell] : next[before];
    prev[e] = before;
    next[e] = after;
    if (before < 0) lists.head[cell] = e;
    else next[before] = e;
    if (after < 0) lists.tail[cell] = e;
    else prev[after] = e;
    this._recount(lists, cell, 1, rowOwnership, workerId);
  }

  _leave(e, cell, rowOwnership, workerId) {
    const lists = e < this.frontEnd ? this.front : this.late;
    const { next, prev } = this;
    if (prev[e] < 0) lists.head[cell] = next[e];
    else next[prev[e]] = next[e];
    if (next[e] < 0) lists.tail[cell] = prev[e];
    else prev[next[e]] = prev[e];
    this._recount(lists, cell, -1, rowOwnership, workerId);
  }

  _recount(lists, cell, by, rowOwnership, workerId) {
    const max = this.maxPerCell;
    const was = lists.count[cell];
    const count = was + by;
    lists.count[cell] = count;
    if (lists === this.front) {
      this.held[cell] = count < max ? count : max;
      this.crowded += (count > max ? 1 : 0) - (was > max ? 1 : 0);
    } else {
      this.lateTotal += by;
    }
    if (this.isChanged[cell] === 0 && rowOwnership[(cell / this.width) | 0] === workerId) {
      this.isChanged[cell] = 1;
      this.changed[this.changedCount++] = cell;
    }
  }

  /** A row this worker takes over (E-586): the next pass writes its cells and its entities' poses in full. */
  takeRow(row) {
    this.taken[row] = 1;
    this.anyTaken = true;
  }

  /**
   * A full pass's start: the front ids in their cells (only the cells that changed are written), and every owned cell's
   * count with them, for the pass to go on from.
   * @param {SpatialWorker} worker
   * @returns {number} front ids past a cell's cap, in the owned rows
   */
  seed(worker) {
    const { _localCellCounts: localCounts, ownedRows, ownedRowCount, rowOwnership, workerId } = worker;
    const { held, isChanged, changed, lateAt, width, maxPerCell } = this;
    const gridEntities = Grid._gridEntities;
    if (this.anyTaken && this._writeTaken(rowOwnership, workerId, gridEntities, worker.entityPosData)) worker._poseChanged = true;
    for (let k = 0; k < this.changedCount; k++) {
      const cell = changed[k];
      isChanged[cell] = 0;
      lateAt[cell] = UNPLACED;
      if (rowOwnership[(cell / width) | 0] === workerId) this._writeFront(cell, gridEntities);
    }
    this.changedCount = 0;
    for (let r = 0; r < ownedRowCount; r++) {
      const rowBase = ownedRows[r] * width;
      for (let cell = rowBase, end = rowBase + width; cell < end; cell++) localCounts[cell] = held[cell];
    }
    return this.crowded === 0 ? 0 : this._pastCap(ownedRows, ownedRowCount, maxPerCell);
  }

  _pastCap(ownedRows, ownedRowCount, maxPerCell) {
    const { width } = this;
    const { count } = this.front;
    let over = 0;
    for (let r = 0; r < ownedRowCount; r++) {
      const rowBase = ownedRows[r] * width;
      for (let cell = rowBase, end = rowBase + width; cell < end; cell++) {
        if (count[cell] > maxPerCell) over += count[cell] - maxPerCell;
      }
    }
    return over;
  }

  _writeFront(cell, gridEntities) {
    const base = cell * Grid._cellIdStride + Grid._headerIds;
    const n = this.held[cell];
    const { next } = this;
    let e = this.front.head[cell];
    for (let k = 0; k < n; k++) {
      gridEntities[base + k] = e;
      e = next[e];
    }
  }

  _writeTaken(rowOwnership, workerId, gridEntities, entityPosData) {
    const { taken, width, lateAt } = this;
    let poseChanged = false;
    for (let row = 0; row < taken.length; row++) {
      if (taken[row] === 0) continue;
      taken[row] = 0;
      if (rowOwnership[row] !== workerId) continue;
      for (let cell = row * width, end = cell + width; cell < end; cell++) {
        lateAt[cell] = UNPLACED;
        this._writeFront(cell, gridEntities);
        if (this._writePoses(this.front.head[cell], entityPosData)) poseChanged = true;
        if (this._writePoses(this.late.head[cell], entityPosData)) poseChanged = true;
      }
    }
    this.anyTaken = false;
    return poseChanged;
  }

  _writePoses(first, entityPosData) {
    let poseChanged = false;
    for (let e = first; e >= 0; e = this.next[e]) {
      if (writePose(entityPosData, e, Transform.x[e] + Collider.offsetX[e], Transform.y[e] + Collider.offsetY[e])) poseChanged = true;
    }
    return poseChanged;
  }

  /**
   * A full pass's end: the late ids after the ones it binned, or among them by id, and the counts with them. Where they
   * come last and as many ids precede them as when they were written, they are there already.
   * @param {SpatialWorker} worker
   * @returns {number} ids it left past a cell's cap
   */
  finish(worker) {
    if (this.lateTotal === 0) return 0;
    const { _localCellCounts: localCounts, ownedRows, ownedRowCount } = worker;
    const gridEntities = Grid._gridEntities;
    const { width, maxPerCell, lateAt, lateIsLast } = this;
    const { count, head } = this.late;
    const stride = Grid._cellIdStride;
    const header = Grid._headerIds;
    let over = 0;
    for (let r = 0; r < ownedRowCount; r++) {
      const rowBase = ownedRows[r] * width;
      for (let cell = rowBase, end = rowBase + width; cell < end; cell++) {
        if (count[cell] === 0) continue;
        const before = localCounts[cell];
        const total = before + count[cell];
        const n = total < maxPerCell ? total : maxPerCell;
        if (!lateIsLast) this._merge(cell * stride + header, before, head[cell], n, gridEntities);
        else if (lateAt[cell] !== before) {
          lateAt[cell] = before;
          let e = head[cell];
          for (let at = cell * stride + header + before, last = cell * stride + header + n; at < last; at++) {
            gridEntities[at] = e;
            e = this.next[e];
          }
        }
        localCounts[cell] = n;
        over += total - n;
      }
    }
    return over;
  }

  /** The first `n` of a cell's `held` ids (from `base`) and the list from `e`, by id, in the cell. */
  _merge(base, held, e, n, gridEntities) {
    const { next, scratch } = this;
    for (let k = 0; k < held; k++) scratch[k] = gridEntities[base + k];
    let h = 0;
    for (let k = 0; k < n; k++) {
      if (h < held && (e < 0 || scratch[h] < e)) gridEntities[base + k] = scratch[h++];
      else {
        gridEntities[base + k] = e;
        e = next[e];
      }
    }
  }

  /** Each owned cell's still ids into the rewrite's uncapped counts (E-126). */
  addTo(worker) {
    const { _mvTrue: trueCount, ownedRows, ownedRowCount } = worker;
    const { width } = this;
    const front = this.front.count;
    const late = this.late.count;
    for (let r = 0; r < ownedRowCount; r++) {
      const rowBase = ownedRows[r] * width;
      for (let cell = rowBase, end = rowBase + width; cell < end; cell++) trueCount[cell] += front[cell] + late[cell];
    }
  }

  /** A rewrite (E-126) moves ids along in its cells: where the late ones are is not known after it. */
  beforeRewrite() {
    if (this.lateTotal !== 0) this.lateAt.fill(UNPLACED);
  }

  /**
   * After a rewrite of the cells the moving ones changed: the cells whose still ones changed, their new list merged with
   * the other ids they hold.
   * @param {SpatialWorker} worker
   * @returns {boolean} false when a cell is over its cap, so the ids past it are not known: the caller rebuilds
   */
  rewrite(worker) {
    const { changed, isChanged, next, scratch, maxPerCell } = this;
    const { _mvTrue: trueCount, _localCellCounts: localCounts, _writtenCounts: writtenCounts } = worker;
    const gridEntities = Grid._gridEntities;
    let over = 0;
    for (; this.changedCount > 0; this.changedCount--) {
      const cell = changed[this.changedCount - 1];
      if (trueCount[cell] > maxPerCell) return false;
      const base = cell * Grid._cellIdStride + Grid._headerIds;
      let others = 0;
      for (let k = 0, n = localCounts[cell]; k < n; k++) {
        const id = gridEntities[base + k];
        if (!this.isStill(id)) scratch[others++] = id;
      }
      const total = this.front.count[cell] + others + this.late.count[cell];
      const n = total < maxPerCell ? total : maxPerCell;
      let f = this.front.head[cell];
      let l = this.late.head[cell];
      let h = 0;
      for (let k = 0; k < n; k++) {
        let id;
        if (f >= 0) {
          id = f;
          f = next[f];
        } else if (h < others && (l < 0 || scratch[h] < l)) id = scratch[h++];
        else {
          id = l;
          l = next[l];
        }
        gridEntities[base + k] = id;
      }
      Grid._gridCounts[cell * Grid.cellByteSize] = n;
      localCounts[cell] = n;
      writtenCounts[cell] = n;
      trueCount[cell] = total;
      over += total - n;
      isChanged[cell] = 0;
    }
    worker._cellOverflow += over;
    return true;
  }

  isStill(id) {
    const { ranges } = this;
    for (let r = 0; r < ranges.length; r += 2) if (id >= ranges[r] && id < ranges[r + 1]) return true;
    return false;
  }
}

/** A point's pose as the grid's passes write it. @returns {boolean} whether it was another */
function writePose(entityPosData, e, x, y) {
  const at = e * 4;
  const changed = entityPosData[at] !== Math.fround(x) || entityPosData[at + 1] !== Math.fround(y) || entityPosData[at + 2] !== 0;
  entityPosData[at] = x;
  entityPosData[at + 1] = y;
  entityPosData[at + 2] = 0;
  return changed;
}

/** The first position in list[lo, hi) whose id is at least v (ascending). */
function firstAtLeast(list, lo, hi, v) {
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (list[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/**
 * The still points of a scene for one spatial worker, or null when no type has them (or nobody marks their changes: a
 * hand-made payload), and the worker looks at every entity.
 * @param {Array<object>} registeredClasses the worker's payload
 */
export function bindStillPoints(registeredClasses, blocks, entityCount, gridWidth, gridHeight, maxPerCell) {
  const types = (registeredClasses || []).filter((r) => r.endIndex > r.startIndex).sort((a, b) => a.startIndex - b.startIndex);
  const still = types.filter(isStillPointType);
  if (still.length === 0 || blocks.length === 0) return null;
  const others = types.filter((r) => !isStillPointType(r) && isInGridType(r));
  const firstOther = others.length > 0 ? others[0].startIndex : Infinity;
  const lastOther = others.length > 0 ? others[others.length - 1].startIndex : -1;
  const front = still.filter((r) => r.startIndex < firstOther);
  const late = still.filter((r) => r.startIndex > firstOther);
  return new StillPoints(
    still.map((r) => [r.startIndex, r.endIndex]), front.length > 0 ? front[front.length - 1].endIndex : 0,
    late.length === 0 || late[0].startIndex > lastOther, blocks, entityCount, gridWidth, gridHeight, maxPerCell,
  );
}

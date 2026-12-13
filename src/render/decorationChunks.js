// E-203: the world's decorations without a parent in chunks of DECO_CHUNK_PX world px, each with the list of its slots in
// painter order (by foot: y + sortOffsetY, then innerZ, then slot), kept in order as they change (a binary search and a
// move of the list's tail) rather than sorted a frame: grass does not move. The renderer hands it the slots its copy took
// this frame (decorationCopy.js `changed`) and gathers the lists of the chunks in view, row by row from the top, each
// row's chunks from the left: what it draws, in that order.
//
// A decoration's chunk is its x and its foot, so a row of chunks holds the feet in its band and the rows go in painter
// order. Inside a row the chunks follow each other, so two decorations side by side across a chunk's side are drawn in
// chunk order: their solid pixels sort by their depth, their soft edges blend in that order.

import { DecorationComponent } from '../components/decorationComponent.js';
import { decorationNoParent } from '../core/decorationPool.js';
import { DECORATION_Y_SORT_SCALE } from '../util/configDefaults.js';

/** A chunk's side, world px: what the step 0 prototype drew in one draw a row (R-2702). */
export const DECO_CHUNK_PX = 512;
/** gather caches a row of chunks this many columns wider than the view on each side (a camera that pans stays inside). */
const ROW_SPAN_MARGIN = 1;

const NONE = -1;
/** More changes than this in a frame refile their chunks whole (_bulk) rather than one by one. */
const BULK_CHANGES = 512;

export class DecorationChunks {
  /**
   * @param {number} maxDecorations
   * @param {number} worldWidth
   * @param {number} worldHeight
   */
  constructor(maxDecorations, worldWidth, worldHeight) {
    this.cols = Math.max(1, Math.ceil(worldWidth / DECO_CHUNK_PX));
    this.rows = Math.max(1, Math.ceil(worldHeight / DECO_CHUNK_PX));
    const chunks = this.cols * this.rows;
    /** Each slot's chunk (NONE: in none) and the key it was filed under. */
    this.chunkOf = new Int32Array(Math.max(0, maxDecorations | 0)).fill(NONE);
    this.keyOf = new Float64Array(Math.max(0, maxDecorations | 0));
    /** The position each slot was filed at (gather's row caches copy it). */
    this.xOf = new Float32Array(Math.max(0, maxDecorations | 0));
    this.yOf = new Float32Array(Math.max(0, maxDecorations | 0));
    /** update's scratch: the changed slots that must be filed again. */
    this._refile = new Uint32Array(Math.max(0, maxDecorations | 0));
    /** Each chunk's slots and keys in painter order, and how many it holds. */
    this.lists = new Array(chunks);
    this.keys = new Array(chunks);
    this.counts = new Int32Array(chunks);
    for (let c = 0; c < chunks; c++) {
      this.lists[c] = new Uint32Array(0);
      this.keys[c] = new Float64Array(0);
    }
    /** How many slots the chunks hold. */
    this.filed = 0;
    /** update's many-changes path: a frame's stamp on the slots it changes and the chunks it touches, and those chunks. */
    this._stamp = 0;
    this._seen = new Uint32Array(Math.max(0, maxDecorations | 0));
    this._dirty = new Uint32Array(chunks);
    this._dirtyList = new Int32Array(chunks);
    /** The largest |sortOffsetY| filed: a row of chunks holds feet this far from where they are drawn and culled. */
    this.maxSortReach = 0;
    /** Each row of chunks' version: moved by every change to one of its chunks (gather's cache of the row is stale). */
    this.rowVersion = new Uint32Array(this.rows);
    /**
     * gather's cache, a row of chunks: the slots and keys (float32) of its chunks [c0, c1] merged, at the row's version.
     * A view that pans inside the same columns copies them as they are.
     */
    this._rowSlots = new Array(this.rows);
    this._rowKeys = new Array(this.rows);
    for (let r = 0; r < this.rows; r++) {
      this._rowSlots[r] = new Uint32Array(0);
      this._rowKeys[r] = new Float32Array(0);
    }
    /** Each cached row's positions (x, y), as gather tests them: a copy made with the cache, read in order. */
    this._rowX = new Array(this.rows);
    this._rowY = new Array(this.rows);
    for (let r = 0; r < this.rows; r++) {
      this._rowX[r] = new Float32Array(0);
      this._rowY[r] = new Float32Array(0);
    }
    this._rowCount = new Int32Array(this.rows);
    this._rowC0 = new Int32Array(this.rows).fill(NONE);
    this._rowC1 = new Int32Array(this.rows).fill(NONE);
    this._rowAt = new Uint32Array(this.rows);
    /** gather's scratch for a row of several chunks: two lists of slots and keys and their runs' ends, ping-pong. */
    this._mSlotsA = new Uint32Array(0);
    this._mSlotsB = new Uint32Array(0);
    this._mKeysA = new Float64Array(0);
    this._mKeysB = new Float64Array(0);
    this._mRuns = new Int32Array(0);
    this._mRunsB = new Int32Array(0);
    /** How many the last gather returned; changed: whether its list differs from the one before. */
    this._gn = -1;
    this._gPrev = new Uint32Array(0);
    /** The last gather's view (minX, minY, maxX, maxY) and the arrays it wrote its list into. */
    this._gView = new Float64Array(4).fill(NaN);
    this._gOut = new Uint32Array(0);
    this._gOutKeys = new Float32Array(0);
    this.changed = true;
  }

  /**
   * The slots `changed[0..count)` filed again from their columns: out of their chunk, and into the one of their foot when
   * `keep(i)` (live, without a parent, drawn by the main collector: the caller's test) holds. Up to BULK_CHANGES one by
   * one, each kept in place; more (a field planted, a pool cleared) refile their chunks whole and sort them once.
   * @param {ArrayLike<number>} changed
   * @param {number} count
   * @param {(i: number) => boolean} keep
   */
  update(changed, count, keep) {
    // A slot filed where its columns would file it again, at the position gather's cache copied (a tint, an alpha, a
    // sway changed), stays: its row's cache holds.
    const refile = this._refile;
    let n = 0;
    for (let k = 0; k < count; k++) {
      const i = changed[k];
      const filed = this.chunkOf[i] !== NONE;
      const kept = keep(i);
      if (filed ? !(kept && this._filedAsIs(i)) : kept) refile[n++] = i;
    }
    if (n > BULK_CHANGES) {
      this._bulk(refile, n, keep);
      return;
    }
    for (let k = 0; k < n; k++) {
      const i = refile[k];
      if (this.chunkOf[i] !== NONE) this._remove(i);
      if (keep(i)) this._insert(i);
    }
  }

  /** Whether filed slot `i`'s columns give the chunk, the key and the position it was filed with. */
  _filedAsIs(i) {
    const D = DecorationComponent;
    const x = D.x[i];
    const y = D.y[i];
    if (x !== this.xOf[i] || y !== this.yOf[i]) return false;
    const foot = y + D.sortOffsetY[i];
    return this.keyOf[i] === foot * DECORATION_Y_SORT_SCALE + D.innerZ[i] && this.chunkOf[i] === this._chunkAt(x, foot);
  }

  /** update's many changes: each chunk they touch rebuilt from what stays in it and what comes, then sorted. */
  _bulk(changed, count, keep) {
    const stamp = ++this._stamp;
    const seen = this._seen;
    const dirty = this._dirty;
    let dirtyCount = 0;
    for (let k = 0; k < count; k++) {
      const i = changed[k];
      seen[i] = stamp;
      const c = this.chunkOf[i];
      if (c !== NONE) {
        if (dirty[c] !== stamp) {
          dirty[c] = stamp;
          this._dirtyList[dirtyCount++] = c;
        }
        this.chunkOf[i] = NONE;
        this.filed--;
      }
    }
    // What stays in each touched chunk, in its order (the changed ones taken out).
    for (let d = 0; d < dirtyCount; d++) {
      const c = this._dirtyList[d];
      const list = this.lists[c];
      const keys = this.keys[c];
      const n = this.counts[c];
      let m = 0;
      for (let k = 0; k < n; k++) {
        if (seen[list[k]] === stamp) continue;
        list[m] = list[k];
        keys[m++] = keys[k];
      }
      this.counts[c] = m;
    }
    // What comes, appended, its chunks marked.
    for (let k = 0; k < count; k++) {
      const i = changed[k];
      if (!keep(i)) continue;
      const c = this._file(i);
      if (dirty[c] !== stamp) {
        dirty[c] = stamp;
        this._dirtyList[dirtyCount++] = c;
      }
      if (this.counts[c] === this.lists[c].length) this._grow(c);
      const at = this.counts[c]++;
      this.lists[c][at] = i;
      this.keys[c][at] = this.keyOf[i];
    }
    for (let d = 0; d < dirtyCount; d++) {
      const c = this._dirtyList[d];
      this._sortChunk(c);
      this.rowVersion[(c / this.cols) | 0]++;
    }
  }

  /** Chunk c's list sorted by (key, slot). */
  _sortChunk(c) {
    const n = this.counts[c];
    if (n < 2) return;
    const list = this.lists[c];
    const keyOf = this.keyOf;
    const order = list.subarray(0, n);
    order.sort((a, b) => keyOf[a] - keyOf[b] || a - b);
    const keys = this.keys[c];
    for (let k = 0; k < n; k++) keys[k] = keyOf[order[k]];
  }

  /** Whether slot `i` is drawn from the chunks by default: live and without a parent. */
  static worldOwned(i) {
    return DecorationComponent.active[i] !== 0 && DecorationComponent.parentEntityIndex[i] === decorationNoParent();
  }

  /** Slot i's key and chunk from its columns, kept (keyOf, chunkOf; one more filed); returns the chunk. */
  _file(i) {
    const D = DecorationComponent;
    const off = D.sortOffsetY[i];
    const foot = D.y[i] + off;
    const reach = off < 0 ? -off : off;
    if (reach > this.maxSortReach) this.maxSortReach = reach;
    const c = this._chunkAt(D.x[i], foot);
    this.keyOf[i] = foot * DECORATION_Y_SORT_SCALE + D.innerZ[i];
    this.chunkOf[i] = c;
    this.xOf[i] = D.x[i];
    this.yOf[i] = D.y[i];
    this.filed++;
    return c;
  }

  _insert(i) {
    const c = this._file(i);
    const key = this.keyOf[i];
    const n = this.counts[c];
    if (n === this.lists[c].length) this._grow(c);
    const list = this.lists[c];
    const keys = this.keys[c];
    // The first place whose (key, slot) comes after this one's.
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const km = keys[mid];
      if (km < key || (km === key && list[mid] < i)) lo = mid + 1;
      else hi = mid;
    }
    if (lo < n) {
      list.copyWithin(lo + 1, lo, n);
      keys.copyWithin(lo + 1, lo, n);
    }
    list[lo] = i;
    keys[lo] = key;
    this.counts[c] = n + 1;
    this.rowVersion[(c / this.cols) | 0]++;
  }

  _remove(i) {
    const c = this.chunkOf[i];
    const key = this.keyOf[i];
    const list = this.lists[c];
    const keys = this.keys[c];
    const n = this.counts[c];
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const km = keys[mid];
      if (km < key || (km === key && list[mid] < i)) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= n || list[lo] !== i) throw new Error(`DecorationChunks: slot ${i} is not where its key files it`);
    list.copyWithin(lo, lo + 1, n);
    keys.copyWithin(lo, lo + 1, n);
    this.counts[c] = n - 1;
    this.rowVersion[(c / this.cols) | 0]++;
    this.chunkOf[i] = NONE;
    this.filed--;
  }

  _grow(c) {
    const n = this.lists[c].length;
    const size = n < 64 ? 64 : n * 2;
    const list = new Uint32Array(size);
    const keys = new Float64Array(size);
    list.set(this.lists[c]);
    keys.set(this.keys[c]);
    this.lists[c] = list;
    this.keys[c] = keys;
  }

  /** The chunk of world point (x, foot), the world's edge chunks taking what lies past it. */
  _chunkAt(x, foot) {
    let cx = Math.floor(x / DECO_CHUNK_PX);
    let cy = Math.floor(foot / DECO_CHUNK_PX);
    cx = cx < 0 ? 0 : cx >= this.cols ? this.cols - 1 : cx;
    cy = cy < 0 ? 0 : cy >= this.rows ? this.rows - 1 : cy;
    return cy * this.cols + cx;
  }

  /**
   * The decorations whose position lies inside the world rectangle (minX, maxX) x (minY, maxY) (the view grown by the
   * pool's largest reach: the caller's), from the chunks that can hold them, into `out` in painter order, and each one's
   * sort key as the painter compares it (its float32) into `outKeys`: rows of chunks from the top, each row's chunks
   * merged by (key, slot), so two decorations side by side across a chunk's side keep the order one sorted list would
   * give them. A row's feet all lie in its band (the world's edge rows take what lies past them), so the rows follow each
   * other in key order too. The test reads each row's own copy of its positions, made with its cache. Stops when `out`
   * is full. `changed` says whether the list differs from what `out` held.
   * @param {number} minX
   * @param {number} minY
   * @param {number} maxX
   * @param {number} maxY
   * @param {Uint32Array} out
   * @param {Float32Array} outKeys
   * @returns {number} how many
   */
  gather(minX, minY, maxX, maxY, out, outKeys) {
    const r = this.maxSortReach;
    const c0 = this._clampCol(Math.floor(minX / DECO_CHUNK_PX));
    const c1 = this._clampCol(Math.floor(maxX / DECO_CHUNK_PX));
    const r0 = this._clampRow(Math.floor((minY - r) / DECO_CHUNK_PX));
    const r1 = this._clampRow(Math.floor((maxY + r) / DECO_CHUNK_PX));
    const room = Math.min(out.length, outKeys.length);
    // The view and the rows of the last gather, none of them changed since: `out` holds its list already.
    if (this._sameGather(minX, minY, maxX, maxY, r0, r1, c0, c1, out, outKeys)) {
      this.changed = false;
      return this._gn;
    }
    let changed = false;
    let n = 0;
    for (let row = r0; row <= r1 && n < room; row++) {
      // A row is cached ROW_SPAN_MARGIN chunks wider than the view each side: a pan inside that span reads it as it is.
      if (this._rowC0[row] > c0 || this._rowC1[row] < c1 || this._rowAt[row] !== this.rowVersion[row]) {
        this._cacheRow(row, this._clampCol(c0 - ROW_SPAN_MARGIN), this._clampCol(c1 + ROW_SPAN_MARGIN));
        changed = true;
      }
      const k = this._rowCount[row];
      const slots = this._rowSlots[row];
      const keys = this._rowKeys[row];
      const xs = this._rowX[row];
      const ys = this._rowY[row];
      // Every one written, the count moved by whether it is inside: no branch on positions that are random along a row
      // (one cost 1 ms a frame for 100 000 tested). Each write is at the count, inside the room.
      for (let j = 0; j < k && n < room; j++) {
        const px = xs[j];
        const py = ys[j];
        out[n] = slots[j];
        outKeys[n] = keys[j];
        n += (px > minX) & (px < maxX) & (py > minY) & (py < maxY);
      }
    }
    // The list against the last one's copy, in order.
    const prev = this._gPrev;
    if (!changed && n === this._gn) {
      for (let j = 0; j < n; j++) {
        if (prev[j] !== out[j]) {
          changed = true;
          break;
        }
      }
    } else {
      changed = true;
    }
    if (changed) {
      if (prev.length < n) this._gPrev = new Uint32Array(Math.max(n, prev.length * 2));
      this._gPrev.set(out.subarray(0, n));
    }
    this.changed = changed;
    this._gn = n;
    const g = this._gView;
    g[0] = minX;
    g[1] = minY;
    g[2] = maxX;
    g[3] = maxY;
    this._gOut = out;
    this._gOutKeys = outKeys;
    return n;
  }

  /**
   * Whether gather's view is the last one's (the same bounds, into the same arrays) and each of its rows of chunks
   * [r0, r1] is cached at its version over columns [c0, c1]: the list would be the one `out` holds.
   */
  _sameGather(minX, minY, maxX, maxY, r0, r1, c0, c1, out, outKeys) {
    const g = this._gView;
    if (this._gn < 0 || out !== this._gOut || outKeys !== this._gOutKeys
      || minX !== g[0] || minY !== g[1] || maxX !== g[2] || maxY !== g[3]) return false;
    for (let row = r0; row <= r1; row++) {
      if (this._rowC0[row] > c0 || this._rowC1[row] < c1 || this._rowAt[row] !== this.rowVersion[row]) return false;
    }
    return true;
  }

  /** gather's cache of row `row` made again for the chunks [c0, c1]: one chunk copied, more merged (_mergeRow). */
  _cacheRow(row, c0, c1) {
    let runs = 0;
    let only = NONE;
    let total = 0;
    for (let col = c0; col <= c1; col++) {
      const c = row * this.cols + col;
      const k = this.counts[c];
      if (k === 0) continue;
      if (runs === 0) only = c;
      runs++;
      total += k;
    }
    if (this._rowSlots[row].length < total) {
      const size = Math.max(total, this._rowSlots[row].length * 2, 64);
      this._rowSlots[row] = new Uint32Array(size);
      this._rowKeys[row] = new Float32Array(size);
      this._rowX[row] = new Float32Array(size);
      this._rowY[row] = new Float32Array(size);
    }
    const slots = this._rowSlots[row];
    const keys = this._rowKeys[row];
    if (runs === 1) {
      slots.set(this.lists[only].subarray(0, total));
      const from = this.keys[only];
      for (let k = 0; k < total; k++) keys[k] = from[k];
    } else if (runs > 1) {
      this._mergeRow(row, c0, c1, runs, total, slots, keys);
    }
    const xs = this._rowX[row];
    const ys = this._rowY[row];
    const x = DecorationComponent.x;
    const y = DecorationComponent.y;
    for (let k = 0; k < total; k++) {
      const i = slots[k];
      xs[k] = x[i];
      ys[k] = y[i];
    }
    this._rowCount[row] = total;
    this._rowC0[row] = c0;
    this._rowC1[row] = c1;
    this._rowAt[row] = this.rowVersion[row];
  }

  /**
   * A row of `runs` non-empty chunks (`total` slots) merged by (key, slot) into out and outKeys (the row's cache): the
   * chunks copied side by side into a scratch, then adjacent runs merged pairwise (ping-pong) until one is left.
   */
  _mergeRow(row, c0, c1, runs, total, out, outKeys) {
    if (this._mSlotsA.length < total) {
      const size = Math.max(total, this._mSlotsA.length * 2, 1024);
      this._mSlotsA = new Uint32Array(size);
      this._mSlotsB = new Uint32Array(size);
      this._mKeysA = new Float64Array(size);
      this._mKeysB = new Float64Array(size);
    }
    if (this._mRuns.length < runs + 1) {
      this._mRuns = new Int32Array(Math.max(runs + 1, this._mRuns.length * 2));
      this._mRunsB = new Int32Array(this._mRuns.length);
    }
    let aS = this._mSlotsA;
    let aK = this._mKeysA;
    let bS = this._mSlotsB;
    let bK = this._mKeysB;
    let ends = this._mRuns;
    let endsB = this._mRunsB;
    let at = 0;
    let r = 0;
    for (let col = c0; col <= c1; col++) {
      const c = row * this.cols + col;
      const k = this.counts[c];
      if (k === 0) continue;
      aS.set(this.lists[c].subarray(0, k), at);
      aK.set(this.keys[c].subarray(0, k), at);
      at += k;
      ends[r++] = at;
    }
    while (runs > 1) {
      let w = 0;
      let nr = 0;
      let from = 0;
      for (let p = 0; p < runs; p += 2) {
        const mid = ends[p];
        if (p + 1 === runs) {
          // The odd run out goes over as it is.
          bS.set(aS.subarray(from, mid), w);
          bK.set(aK.subarray(from, mid), w);
          w = mid;
          endsB[nr++] = w;
          from = mid;
          continue;
        }
        const hi = ends[p + 1];
        let i = from;
        let j = mid;
        while (i < mid && j < hi) {
          const ki = aK[i];
          const kj = aK[j];
          if (ki < kj || (ki === kj && aS[i] < aS[j])) {
            bS[w] = aS[i];
            bK[w++] = ki;
            i++;
          } else {
            bS[w] = aS[j];
            bK[w++] = kj;
            j++;
          }
        }
        while (i < mid) {
          bS[w] = aS[i];
          bK[w++] = aK[i++];
        }
        while (j < hi) {
          bS[w] = aS[j];
          bK[w++] = aK[j++];
        }
        endsB[nr++] = w;
        from = hi;
      }
      runs = nr;
      let t = aS; aS = bS; bS = t;
      const tk = aK; aK = bK; bK = tk;
      const te = ends; ends = endsB; endsB = te;
    }
    out.set(aS.subarray(0, total));
    for (let k = 0; k < total; k++) outKeys[k] = aK[k];
  }

  _clampCol(c) {
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  _clampRow(r) {
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  /** Every slot out of the chunks (a scene's end, a pool cleared before marks reach the renderer). */
  clear() {
    this._gn = -1;
    this.chunkOf.fill(NONE);
    this.counts.fill(0);
    for (let r = 0; r < this.rows; r++) this.rowVersion[r]++;
    this.filed = 0;
    this.maxSortReach = 0;
  }
}

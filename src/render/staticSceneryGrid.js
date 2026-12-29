// E-127. Pre-render's grid of static scenery: the entities of the types that declare `static isStatic = true`, binned by
// their Transform position. Each frame the collect asks it for the static entities in the cells that meet the view,
// widened by the largest half extent it binned and by how far its tallest caster's shadow lands, and walks them with the
// moving types' published entities, in entity order. The collect still tests every one as it tests any sprite, so it
// draws the set and the order the linear cull drew; the grid only leaves out static entities that no test could pass.
// E-721. When some changed (staticScenery.js: spawned, despawned, moved, resized), only the blocks of 64 ids it marked are
// looked at, so a birth or a death costs its block and not the world. A cell has the slots of the entities it had when
// the grid was built; one that joins takes a free slot or, with none, goes on the cell's list. The cells are built
// again from all of them when the count has gone far from that one, or when many are on lists: amortized, a few
// entities' work for each that changed.

import { Collider as ColliderImport } from '../components/collider.js';
import { ShadowCaster as ShadowCasterImport } from '../components/shadowCaster.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { Transform as TransformImport } from '../components/transform.js';
import { STATIC_BLOCK_SHIFT } from '../core/staticScenery.js';
import { EntityIdArray } from '../util/entityIdWidth.js';
import { spriteCullReach } from '../util/spriteCullReach.js';

const Collider = ColliderImport;
const ShadowCaster = ShadowCasterImport;
const SpriteRenderer = SpriteRendererImport;
const Transform = TransformImport;

/** About this many binned entities a cell. */
const PER_CELL = 8;
const MIN_CELL = 32;
const MAX_CELL = 4096;
/** A change of count, or of entities on lists, too small to build the cells again for. */
const REBUILD_SLACK = 256;

export class StaticSceneryGrid {
  constructor() {
    /** [start, end) of each static type's entity range, ascending, two per type. */
    this.ranges = new Int32Array(0);
    this.rangeCount = 0;
    /** The static counter's value the cells are brought up to; -1 never. */
    this.builtGen = -1;
    /** The camera's heightScaleY the half extents were taken with; NaN: not built yet. */
    this.heightScaleY = NaN;
    this.invCell = NaN;
    this.cols = 0;
    this.rows = 0;
    /** The largest half extent (world units) of the binned entities, as the collect computes it. */
    this.maxHalf = NaN;
    /**
     * What the binned ones that cast shadows reach, for the collect's shadow test: the farthest one's silhouette spans from its
     * foot (world units), the px of height the tallest one's top is at, and how deep below the floor one stands.
     */
    this.maxCast = NaN;
    this.maxTop = NaN;
    this.maxDeep = NaN;
    /** The frames' sizes by texture id (bindFrameSizes): a caster may cast a frame that is not its sprite's. */
    this.frameWidth = new Uint16Array(0);
    this.frameHeight = new Uint16Array(0);
    /** How many are binned, how many were when the cells were built, and how many are on the cells' lists. */
    this.binned = 0;
    this.builtCount = 0;
    this.linked = 0;
    /** Per cell, its first slot (cols × rows + 1); a slot holds an entity id, the free ones at a cell's end -1. */
    this.cellStart = new Int32Array(0);
    this.items = new Int32Array(0);
    /** Per cell, its slots in use and the first of its list (-1 none), which is empty while a slot is free. */
    this.held = new Int32Array(0);
    this.head = new Int32Array(0);
    /** Per entity: its cell (-1 not binned), its slot (-1 on the cell's list), its neighbours on the list. */
    this.cellOf = new Int32Array(0);
    this.slotOf = new Int32Array(0);
    this.next = new Int32Array(0);
    this.prev = new Int32Array(0);
    /** The blocks of ids the static types are in, each one's count as last looked at, and its maxima. */
    this.firstBlock = 0;
    this.lastBlock = -1;
    this.seen = new Int32Array(0);
    this.blockHalf = new Float64Array(0);
    this.blockCast = new Float64Array(0);
    this.blockTop = new Float64Array(0);
    this.blockDeep = new Float64Array(0);
    /** One bit per entity: the static entities this frame's cells hold. */
    this.bits = new Int32Array(0);
    /** The walk: the moving entities of the published list and this frame's static ones, in entity order. */
    this.list = new Uint16Array(0);
    /** _ownFrame's answer. */
    this._own = { tall: NaN, reach: NaN };
  }

  /** The static types' ranges from the registered classes ({ startIndex, endIndex, isStatic }). */
  bindTypes(registeredClasses, entityCount) {
    const ranges = [];
    for (const r of registeredClasses || []) {
      if (r.isStatic === true && r.endIndex > r.startIndex) ranges.push([r.startIndex, r.endIndex]);
    }
    ranges.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    this.ranges = Int32Array.from(ranges.flat());
    this.rangeCount = ranges.length;
    this.builtGen = -1;
    this.heightScaleY = NaN;
    const n = this.rangeCount > 0 ? entityCount | 0 : 0;
    this.firstBlock = n > 0 ? ranges[0][0] >> STATIC_BLOCK_SHIFT : 0;
    this.lastBlock = n > 0 ? (ranges[ranges.length - 1][1] - 1) >> STATIC_BLOCK_SHIFT : -1;
    this.seen = new Int32Array(this.lastBlock + 1);
    this.blockHalf = new Float64Array(this.lastBlock + 1);
    this.blockCast = new Float64Array(this.lastBlock + 1);
    this.blockTop = new Float64Array(this.lastBlock + 1);
    this.blockDeep = new Float64Array(this.lastBlock + 1);
    this.cellOf = new Int32Array(n);
    this.slotOf = new Int32Array(n);
    this.next = new Int32Array(n);
    this.prev = new Int32Array(n);
    this.bits = new Int32Array((n + 31) >> 5);
    this.list = new (EntityIdArray())(n);
  }

  /** The frames' sizes by texture id: the extents taken without them are taken again. */
  bindFrameSizes(frameWidth, frameHeight) {
    this.frameWidth = frameWidth;
    this.frameHeight = frameHeight;
    this.builtGen = -1;
    this.heightScaleY = NaN;
  }

  /** Whether the scene has static types. */
  get enabled() {
    return this.rangeCount > 0;
  }

  /**
   * The grid brought up to the static counter's value `gen`, from the columns Transform, SpriteRenderer and Collider hold
   * now: the blocks whose count moved looked at again, or all of it built (the first time, another heightScaleY, or no
   * counts).
   * @param {number} gen
   * @param {Int32Array} blocks a count per block of ids (staticScenery.js staticBlocks), read after `gen` and before the
   *   columns
   */
  update(gen, blocks, worldWidth, worldHeight, heightScaleY) {
    const { seen, lastBlock } = this;
    const whole = this.heightScaleY !== heightScaleY || blocks.length <= lastBlock;
    this.heightScaleY = heightScaleY;
    if (whole) {
      for (let b = this.firstBlock; b <= lastBlock && b < blocks.length; b++) seen[b] = Atomics.load(blocks, b);
      this._build(worldWidth, worldHeight);
    } else {
      for (let b = this.firstBlock; b <= lastBlock; b++) {
        const count = Atomics.load(blocks, b);
        if (count === seen[b]) continue;
        seen[b] = count;
        this._measureBlock(b);
        this._moveBlock(b);
      }
      const { binned, builtCount } = this;
      if (
        binned > 2 * builtCount + REBUILD_SLACK || builtCount > 4 * binned + REBUILD_SLACK ||
        2 * this.linked > binned + REBUILD_SLACK
      ) {
        this._build(worldWidth, worldHeight);
      }
    }
    this._takeMaxima();
    this.builtGen = gen;
  }

  /** Every active static entity in its cell, the cells sized for how many there are. */
  _build(worldWidth, worldHeight) {
    let count = 0;
    for (let b = this.firstBlock; b <= this.lastBlock; b++) count += this._measureBlock(b);
    const w = worldWidth > 0 ? worldWidth : 1;
    const hgt = worldHeight > 0 ? worldHeight : 1;
    let cell = Math.sqrt((w * hgt * PER_CELL) / (count > 0 ? count : 1));
    if (cell < MIN_CELL) cell = MIN_CELL;
    else if (cell > MAX_CELL) cell = MAX_CELL;
    const cols = Math.max(1, Math.ceil(w / cell));
    const rows = Math.max(1, Math.ceil(hgt / cell));
    const inv = 1 / cell;
    this.cols = cols;
    this.rows = rows;
    this.invCell = inv;
    const cells = cols * rows;
    if (this.cellStart.length < cells + 1) {
      this.cellStart = new Int32Array(cells + 1);
      this.held = new Int32Array(cells);
      this.head = new Int32Array(cells);
    } else {
      this.cellStart.fill(0, 0, cells + 1);
      this.held.fill(0, 0, cells);
    }
    this.head.fill(-1, 0, cells);
    const { ranges, cellStart, held, cellOf, slotOf } = this;
    const { active, x, y } = Transform;
    // Counting sort by cell: counts, a prefix, then each entity at its cell's next slot (in entity order).
    for (let r = 0; r < ranges.length; r += 2) {
      for (let i = ranges[r], end = ranges[r + 1]; i < end; i++) {
        const c = active[i] !== 0 ? cellIndex(x[i], y[i], inv, cols, rows) : -1;
        cellOf[i] = c;
        if (c >= 0) cellStart[c + 1]++;
      }
    }
    for (let c = 0; c < cells; c++) cellStart[c + 1] += cellStart[c];
    const total = cellStart[cells];
    if (this.items.length < total) this.items = new Int32Array(total);
    const items = this.items;
    for (let r = 0; r < ranges.length; r += 2) {
      for (let i = ranges[r], end = ranges[r + 1]; i < end; i++) {
        const c = cellOf[i];
        if (c < 0) continue;
        const k = cellStart[c] + held[c]++;
        items[k] = i;
        slotOf[i] = k;
      }
    }
    this.binned = total;
    this.builtCount = total;
    this.linked = 0;
  }

  /**
   * The maxima of block `b`'s active static entities. A half extent is the collect's: the sprite's reach from its anchor
   * (N-140), else its collider's visual range, DX-WORLD3D 1b plus its lift (|z| times `heightScaleY`: drawn that much
   * higher). What a caster reaches is its shadow test's: its sprite's reach and height, or its own frame's.
   * @returns {number} how many are active
   */
  _measureBlock(b) {
    const { ranges, heightScaleY } = this;
    const { active, z } = Transform;
    const { boundsHalfW: halfW, boundsHalfH: halfH, anchorX, anchorY } = SpriteRenderer;
    const { visualRange } = Collider;
    const { active: casts, heightMultiplier } = ShadowCaster;
    const pxTall = heightScaleY > 0 ? 1 / heightScaleY : 1;
    const own = this._own;
    const from = b << STATIC_BLOCK_SHIFT;
    const to = from + (1 << STATIC_BLOCK_SHIFT);
    let count = 0;
    let maxHalf = 0;
    let maxCast = 0;
    let maxTop = 0;
    let maxDeep = 0;
    for (let r = 0; r < ranges.length; r += 2) {
      const end = ranges[r + 1] < to ? ranges[r + 1] : to;
      for (let i = ranges[r] > from ? ranges[r] : from; i < end; i++) {
        if (active[i] === 0) continue;
        count++;
        const up = z ? z[i] : 0;
        const reach = spriteCullReach(halfW ? halfW[i] : 0, halfW && halfH ? halfH[i] : 0, anchorX ? anchorX[i] : NaN,
          anchorY ? anchorY[i] : NaN, visualRange ? visualRange[i] : 0);
        const h = reach + Math.abs(up) * heightScaleY;
        if (h > maxHalf) maxHalf = h;
        if (!casts || casts[i] === 0 || !(heightMultiplier[i] > 0)) continue;
        this._ownFrame(i, own);
        const tall = Math.max(halfW && halfH ? 2 * halfH[i] : 0, own.tall);
        const top = up + tall * heightMultiplier[i] * pxTall;
        maxCast = Math.max(maxCast, reach, own.reach);
        if (top > maxTop) maxTop = top;
        if (-up > maxDeep) maxDeep = -up;
      }
    }
    this.blockHalf[b] = maxHalf;
    this.blockCast[b] = maxCast;
    this.blockTop[b] = maxTop;
    this.blockDeep[b] = maxDeep;
    return count;
  }

  /** The height and the reach from its anchor of the frame entity `i` casts in its sprite's place, into `out`; 0 without one. */
  _ownFrame(i, out) {
    const { frameWidth, frameHeight } = this;
    const { textureId, textureScaleX, textureScaleY, textureAnchorX, textureAnchorY } = ShadowCaster;
    const { scaleX, scaleY, anchorX, anchorY } = SpriteRenderer;
    out.tall = 0;
    out.reach = 0;
    const frame = textureId[i] - 1;
    if (frame < 0 || frame >= frameHeight.length) return;
    const w = frameWidth[frame] * Math.abs(textureScaleX[i] || scaleX[i]);
    const h = frameHeight[frame] * Math.abs(textureScaleY[i] || scaleY[i]);
    const ax = textureAnchorX[i];
    const ay = textureAnchorY[i];
    out.tall = h;
    out.reach = spriteCullReach(w * 0.5, h * 0.5, ax === ax ? ax : anchorX[i], ay === ay ? ay : anchorY[i], 0);
  }

  /** Block `b`'s static entities that were born, died or changed cell, out of the one they were in and into theirs. */
  _moveBlock(b) {
    const { ranges, cellOf, invCell, cols, rows } = this;
    const { active, x, y } = Transform;
    const from = b << STATIC_BLOCK_SHIFT;
    const to = from + (1 << STATIC_BLOCK_SHIFT);
    for (let r = 0; r < ranges.length; r += 2) {
      const end = ranges[r + 1] < to ? ranges[r + 1] : to;
      for (let i = ranges[r] > from ? ranges[r] : from; i < end; i++) {
        const was = cellOf[i];
        const cell = active[i] !== 0 ? cellIndex(x[i], y[i], invCell, cols, rows) : -1;
        if (cell === was) continue;
        if (was >= 0) this._leave(i, was);
        if (cell >= 0) this._join(i, cell);
        cellOf[i] = cell;
      }
    }
  }

  _join(i, cell) {
    this.binned++;
    const k = this.cellStart[cell] + this.held[cell];
    if (k < this.cellStart[cell + 1]) {
      this.held[cell]++;
      this.items[k] = i;
      this.slotOf[i] = k;
      return;
    }
    const first = this.head[cell];
    this.slotOf[i] = -1;
    this.prev[i] = -1;
    this.next[i] = first;
    if (first >= 0) this.prev[first] = i;
    this.head[cell] = i;
    this.linked++;
  }

  _leave(i, cell) {
    this.binned--;
    const { items, slotOf } = this;
    const k = slotOf[i];
    if (k < 0) {
      this._unlink(i, cell);
      return;
    }
    // Its slot goes to one of the cell's list, else to the cell's last slot's (its own, maybe), whose slot is free.
    let heir = this.head[cell];
    if (heir >= 0) this._unlink(heir, cell);
    else {
      const last = this.cellStart[cell] + --this.held[cell];
      heir = items[last];
      items[last] = -1;
      if (last === k) return;
    }
    items[k] = heir;
    slotOf[heir] = k;
  }

  _unlink(i, cell) {
    const { next, prev } = this;
    if (prev[i] < 0) this.head[cell] = next[i];
    else next[prev[i]] = next[i];
    if (next[i] >= 0) prev[next[i]] = prev[i];
    this.linked--;
  }

  /** The scene's maxima, from the blocks'. */
  _takeMaxima() {
    const { blockHalf, blockCast, blockTop, blockDeep } = this;
    let maxHalf = 0;
    let maxCast = 0;
    let maxTop = 0;
    let maxDeep = 0;
    for (let b = this.firstBlock; b <= this.lastBlock; b++) {
      if (blockHalf[b] > maxHalf) maxHalf = blockHalf[b];
      if (blockCast[b] > maxCast) maxCast = blockCast[b];
      if (blockTop[b] > maxTop) maxTop = blockTop[b];
      if (blockDeep[b] > maxDeep) maxDeep = blockDeep[b];
    }
    this.maxHalf = maxHalf;
    this.maxCast = maxCast;
    this.maxTop = maxTop;
    this.maxDeep = maxDeep;
  }

  /**
   * This frame's walk: the published list (`published`, `count` ids, ascending) without the static types' entities,
   * and in their place the static entities in the cells that meet the world box [minX, maxX] × [minY, maxY] (already
   * widened by the maxima), ascending. Returns the walk's length; the ids are in this.list.
   */
  walk(published, count, minX, minY, maxX, maxY) {
    const bits = this.bits;
    let loWord = bits.length;
    let hiWord = -1;
    if (this.binned > 0 && maxX >= minX && maxY >= minY) {
      const inv = this.invCell;
      const cols = this.cols;
      const rows = this.rows;
      let c0 = Math.floor(minX * inv);
      let c1 = Math.floor(maxX * inv);
      let r0 = Math.floor(minY * inv);
      let r1 = Math.floor(maxY * inv);
      // Entities outside the world are binned in the edge cells: a box past an edge keeps that edge's cells.
      if (c0 < 0) c0 = 0;
      if (r0 < 0) r0 = 0;
      if (c1 > cols - 1) c1 = cols - 1;
      if (r1 > rows - 1) r1 = rows - 1;
      if (c0 > cols - 1) c0 = cols - 1;
      if (r0 > rows - 1) r0 = rows - 1;
      if (c1 < 0) c1 = 0;
      if (r1 < 0) r1 = 0;
      const start = this.cellStart;
      const items = this.items;
      const head = this.head;
      const next = this.next;
      const linked = this.linked > 0;
      for (let r = r0; r <= r1; r++) {
        const row = r * cols;
        for (let k = start[row + c0], end = start[row + c1 + 1]; k < end; k++) {
          const id = items[k];
          if (id < 0) continue; // a slot whose entity left
          const word = id >> 5;
          bits[word] |= 1 << (id & 31);
          if (word < loWord) loWord = word;
          if (word > hiWord) hiWord = word;
        }
        if (!linked) continue;
        for (let c = row + c0; c <= row + c1; c++) {
          for (let id = head[c]; id >= 0; id = next[id]) {
            const word = id >> 5;
            bits[word] |= 1 << (id & 31);
            if (word < loWord) loWord = word;
            if (word > hiWord) hiWord = word;
          }
        }
      }
    }
    const list = this.list;
    const ranges = this.ranges;
    let w = 0;
    let p = 0;
    for (let r = 0; r < this.rangeCount; r++) {
      const s = ranges[r * 2];
      const e = ranges[r * 2 + 1];
      while (p < count && published[p] < s) list[w++] = published[p++];
      p = lowerBound(published, p, count, e);
      // The static entities of [s, e) this frame's cells hold, ascending; their bits are cleared on the way. A word
      // at either end of the range can hold another static range's bits: only this range's are taken.
      const first = s >> 5;
      const last = (e - 1) >> 5;
      let from = first;
      let to = last;
      if (from < loWord) from = loWord;
      if (to > hiWord) to = hiWord;
      for (let word = from; word <= to; word++) {
        const all = bits[word];
        if (all === 0) continue;
        let mask = -1;
        if (word === first && (s & 31) !== 0) mask &= ~(0xffffffff >>> (32 - (s & 31)));
        if (word === last && (e & 31) !== 0) mask &= 0xffffffff >>> (32 - (e & 31));
        let b = all & mask;
        if (b === 0) continue;
        bits[word] = all & ~mask;
        const base = word << 5;
        while (b !== 0) {
          const t = b & -b;
          list[w++] = base + (31 - Math.clz32(t));
          b ^= t;
        }
      }
    }
    while (p < count) list[w++] = published[p++];
    return w;
  }
}

/** The first position in arr[lo, hi) whose id is at least v (arr ascending). */
function lowerBound(arr, lo, hi, v) {
  let a = lo;
  let b = hi;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (arr[m] < v) a = m + 1;
    else b = m;
  }
  return a;
}

function cellIndex(px, py, inv, cols, rows) {
  let c = Math.floor(px * inv);
  let r = Math.floor(py * inv);
  if (!(c >= 0)) c = 0;
  else if (c > cols - 1) c = cols - 1;
  if (!(r >= 0)) r = 0;
  else if (r > rows - 1) r = rows - 1;
  return r * cols + c;
}

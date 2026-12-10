// The MaxRects packer the atlas places its frames with (and the twin page its rectangles): moved out of
// spriteSheetRegistry.js (SST-5) so the atlas worker imports it without the registry's graph. SpriteSheetRegistry.MaxRectsPacker
// is this class.
//
// N-539: it looks only at the free rectangles a frame can concern. Tens of thousands of frames leave tens of thousands of
// free rectangles, and reading them all three times a frame made the time grow with the square of the frames (47 .lpc
// characters took over a minute). Every rectangle still lands where the whole scan put it.

/** A cell of `_cells`, as a power of two in px. */
const CELL_SHIFT = 9;
/** An entry of `_byWidth` and `_byHeight`: the rectangle's other side times this, plus its id. */
const ID_SPAN = 2 ** 32;

/** @param {number} count @returns {Array<number[]>} */
const emptyLists = (count) => Array.from({ length: count }, () => []);

/** The first place of a sorted list whose entry is `key` or more. */
function lowerBound(list, key) {
  let from = 0;
  let to = list.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    if (list[mid] < key) from = mid + 1;
    else to = mid;
  }
  return from;
}

/**
 * MaxRectsPacker - Rectangle packing for the texture atlas (MaxRects, best short side fit).
 *
 * The free space is the list of every largest free rectangle, none inside another; they overlap. All are whole px. A free
 * rectangle is its id: its place in `_rects`, given in the order they are made and never given again, so the older of two
 * has the smaller id. Two indexes hold the ids:
 * - by size, to find where a frame fits: `_byWidth` a list a width, sorted by height then id, and `_byHeight` the same of a
 *   height;
 * - by place, to find what a placed frame cuts: `_cells`, a list a square of the bin with every rectangle that touches it.
 *   A rectangle that is gone leaves these lists the next time each is read for a placement.
 */
export class MaxRectsPacker {
  constructor(width, height, padding = 0) {
    this.width = width;
    this.height = height;
    this.padding = padding;
    /** How many free rectangles there are. */
    this.freeCount = 0;
    /** x, y, width, height of every free rectangle there was, by id. */
    this._rects = new Int32Array(4 * 1024);
    /** By id: 1 while it is free space. */
    this._alive = new Uint8Array(1024);
    this._nextId = 0;
    this._byWidth = emptyLists(Math.floor(width) + 1);
    this._byHeight = emptyLists(Math.floor(height) + 1);
    /** Cells in a row. */
    this._columns = (width >> CELL_SHIFT) + 1;
    this._cells = emptyLists(this._columns * ((height >> CELL_SHIFT) + 1));
    /** The ids a placement cuts, those that only touch its border, and x, y, width, height of the cut ones' parts (reused). */
    this._cut = [];
    this._touching = [];
    this._parts = new Int32Array(4 * 64);
    this._addFree(0, 0, Math.floor(width), Math.floor(height));
  }

  /** The free rectangles, oldest first (the tests compare them). */
  get freeRects() {
    const out = [];
    const r = this._rects;
    for (let id = 0; id < this._nextId; id++) {
      if (this._alive[id]) out.push({ x: r[4 * id], y: r[4 * id + 1], width: r[4 * id + 2], height: r[4 * id + 3] });
    }
    return out;
  }

  insert(width, height) {
    const pad = this.padding;
    const w = Math.ceil(width + pad * 2);
    const h = Math.ceil(height + pad * 2);
    const id = this._bestFit(w, h);
    if (id < 0) return null;
    const x = this._rects[4 * id];
    const y = this._rects[4 * id + 1];
    this.placeRect({ x, y, width: w, height: h });
    return { x: x + pad, y: y + pad, width, height };
  }

  /**
   * The free rectangle with the smallest leftover on its tighter side (then on the other side, then the oldest), or -1. A
   * leftover of k is in the list of width w + k or of height h + k, so the lists are read from k = 0 up, until k is past
   * the best; in each, the first entry the other side fits in is the list's best.
   */
  _bestFit(w, h) {
    let best = -1;
    let bestShort = Infinity;
    let bestLong = Infinity;
    for (let k = 0; k <= bestShort; k++) {
      const hasWidth = w + k < this._byWidth.length;
      const hasHeight = h + k < this._byHeight.length;
      if (!hasWidth && !hasHeight) break;
      for (let side = 0; side < 2; side++) {
        if (!(side === 0 ? hasWidth : hasHeight)) continue;
        const list = side === 0 ? this._byWidth[w + k] : this._byHeight[h + k];
        if (list.length === 0) continue;
        const other = side === 0 ? h : w;
        const i = lowerBound(list, other * ID_SPAN);
        if (i === list.length) continue;
        const long = Math.floor(list[i] / ID_SPAN);
        const id = list[i] - long * ID_SPAN;
        const left = long - other;
        const a = left < k ? left : k;
        const b = left < k ? k : left;
        if (a < bestShort || (a === bestShort && (b < bestLong || (b === bestLong && id < best)))) {
          best = id;
          bestShort = a;
          bestLong = b;
        }
      }
    }
    return best;
  }

  /**
   * The free rectangles the placed one overlaps give way to their parts outside it, oldest first. The list holds no
   * rectangle inside another, so after a placement only those parts can be inside one. A part ends at the placed one's
   * border, so an untouched rectangle around it does too: each part is tested against those and the other parts.
   */
  placeRect(rect) {
    const x = Math.floor(rect.x);
    const y = Math.floor(rect.y);
    const right = Math.ceil(rect.x + rect.width);
    const bottom = Math.ceil(rect.y + rect.height);
    const cut = this._cut;
    cut.length = 0;
    this._touching.length = 0;
    const lastColumn = Math.min(this._columns - 1, right >> CELL_SHIFT);
    const lastCell = Math.min(this._cells.length - 1, (bottom >> CELL_SHIFT) * this._columns + lastColumn);
    for (let row = Math.max(0, y >> CELL_SHIFT) * this._columns; row <= lastCell; row += this._columns) {
      for (let c = Math.max(0, x >> CELL_SHIFT); c <= lastColumn; c++) this._takeOverlapped(this._cells[row + c], x, y, right, bottom);
    }
    cut.sort((a, b) => a - b);

    if (this._parts.length < cut.length * 16) this._parts = new Int32Array(cut.length * 32);
    const parts = this._parts;
    const rects = this._rects;
    let end = 0;
    for (const id of cut) {
      const fx = rects[4 * id];
      const fy = rects[4 * id + 1];
      const fw = rects[4 * id + 2];
      const fh = rects[4 * id + 3];
      this._dropSize(id, fw, fh);
      if (y > fy) end = this._part(end, fx, fy, fw, y - fy);
      if (bottom < fy + fh) end = this._part(end, fx, bottom, fw, fy + fh - bottom);
      if (x > fx) end = this._part(end, fx, fy, x - fx, fh);
      if (right < fx + fw) end = this._part(end, right, fy, fx + fw - right, fh);
    }

    // Of two parts, the one inside the other goes; of two equal, the older.
    for (let i = 0; i < end; i += 4) {
      const px = parts[i];
      const py = parts[i + 1];
      const pw = parts[i + 2];
      const ph = parts[i + 3];
      let inside = false;
      for (let j = 0; j < end && !inside; j += 4) {
        inside = j !== i && px >= parts[j] && py >= parts[j + 1]
          && px + pw <= parts[j] + parts[j + 2] && py + ph <= parts[j + 1] + parts[j + 3]
          && (j > i || pw !== parts[j + 2] || ph !== parts[j + 3]);
      }
      if (!inside) this._addFree(px, py, pw, ph);
    }
  }

  /**
   * Writes a part at `end` and answers where the next one goes: `end` again when an untouched free rectangle holds it, or
   * when it is narrower than the padding: no frame ever fits in it, nor in what is inside it.
   */
  _part(end, x, y, w, h) {
    if (w < this.padding * 2 || h < this.padding * 2 || this._insideFree(x, y, w, h)) return end;
    const parts = this._parts;
    parts[end] = x;
    parts[end + 1] = y;
    parts[end + 2] = w;
    parts[end + 3] = h;
    return end + 4;
  }

  /**
   * Moves to `_cut` the free rectangles of the list that overlap the px from (left, top) to (right, bottom), and writes
   * down in `_touching` those that only share a border with them (one in two lists, twice).
   */
  _takeOverlapped(list, left, top, right, bottom) {
    const rects = this._rects;
    const alive = this._alive;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const id = list[i];
      if (alive[id] === 0) continue;
      const fx = rects[4 * id];
      const fy = rects[4 * id + 1];
      const fr = fx + rects[4 * id + 2];
      const fb = fy + rects[4 * id + 3];
      if (left < fr && right > fx && top < fb && bottom > fy) {
        alive[id] = 0;
        this._cut.push(id);
        continue;
      }
      list[n++] = id;
      if (left <= fr && right >= fx && top <= fb && bottom >= fy) this._touching.push(id);
    }
    list.length = n;
  }

  /** Whether one of `_touching` holds this rectangle. */
  _insideFree(x, y, w, h) {
    const rects = this._rects;
    for (const id of this._touching) {
      const fx = rects[4 * id];
      const fy = rects[4 * id + 1];
      if (x >= fx && y >= fy && x + w <= fx + rects[4 * id + 2] && y + h <= fy + rects[4 * id + 3]) return true;
    }
    return false;
  }

  _addFree(x, y, w, h) {
    const id = this._nextId++;
    if (id === this._alive.length) {
      const rects = new Int32Array(8 * id);
      rects.set(this._rects);
      this._rects = rects;
      const alive = new Uint8Array(2 * id);
      alive.set(this._alive);
      this._alive = alive;
    }
    this._rects[4 * id] = x;
    this._rects[4 * id + 1] = y;
    this._rects[4 * id + 2] = w;
    this._rects[4 * id + 3] = h;
    this._alive[id] = 1;
    this.freeCount++;
    const ofWidth = this._byWidth[w];
    const ofHeight = this._byHeight[h];
    ofWidth.splice(lowerBound(ofWidth, h * ID_SPAN + id), 0, h * ID_SPAN + id);
    ofHeight.splice(lowerBound(ofHeight, w * ID_SPAN + id), 0, w * ID_SPAN + id);
    for (let row = y >> CELL_SHIFT; row <= (y + h) >> CELL_SHIFT; row++) {
      for (let c = x >> CELL_SHIFT; c <= (x + w) >> CELL_SHIFT; c++) this._cells[row * this._columns + c].push(id);
    }
  }

  /** Takes a cut rectangle out of the lists by size. */
  _dropSize(id, w, h) {
    this.freeCount--;
    const ofWidth = this._byWidth[w];
    const ofHeight = this._byHeight[h];
    ofWidth.splice(lowerBound(ofWidth, h * ID_SPAN + id), 1);
    ofHeight.splice(lowerBound(ofHeight, w * ID_SPAN + id), 1);
  }
}

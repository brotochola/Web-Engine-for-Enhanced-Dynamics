// The MaxRects packer the atlas places its frames with (and the twin page its rectangles): best short side fit, in C
// (wasm/atlasPack.c, E-604). The atlas worker imports it without the registry's graph; SpriteSheetRegistry.MaxRectsPacker is
// this class.

import { atlasKernel } from './atlasKernels.js';

// The kernel's record (wasm/atlasPack.c Packer), in 32-bit words from RECORD_BYTE: what this file writes, then what the
// kernel does (the small and the large free rectangles there are).
const RECORD_BYTE = 64;
const RECORD_WORDS = 27;
const SMALL_COUNT = 19;
const LARGE_COUNT = 20;
/** Small free rectangles are listed by exact size up to this side, and by place in squares this wide. */
const SMALL_SIDE = 64;
/** How many frames a call places: V8 goes on to its optimized code between calls, never inside one. */
const FRAMES_A_CALL = 512;
const SIZES_BYTE = RECORD_BYTE + 128;
const CORNERS_BYTE = SIZES_BYTE + FRAMES_A_CALL * 8;
const COLUMNS_BYTE = CORNERS_BYTE + FRAMES_A_CALL * 8;
/** A corner when the free rectangles need more room than there is. */
const NO_ROOM = -2;
/** The longest side the kernel's columns hold. */
const MOST_SIDE = 32768;
const LEAST_ROOM = 1024;

/**
 * What a bin takes in the kernel's memory with room for `room` (a multiple of 8) free rectangles of each kind: how many
 * squares its places are, and the bytes of each region of its record, in the record's order.
 */
export function packerRegions(width, height, room) {
  const columns = Math.floor(width / SMALL_SIDE) + 1;
  const rows = Math.floor(height / SMALL_SIDE) + 1;
  const bytes = [
    32 * (room + 1), 8 * SMALL_SIDE * SMALL_SIDE, 8 * SMALL_SIDE, 8 * SMALL_SIDE, 4 * columns * rows, // small ones and their lists
    2 * room, 2 * room, 2 * room, 2 * room, 2 * room, 2 * room, 4 * room, // large ones
    8 * room, 8 * room, 16 * room, // one placement's cut and touching rectangles, and parts
  ];
  return { columns, rows, bytes };
}

/**
 * A bin and the rectangles placed in it, each with `padding` around it. The kernel holds one bin at a time; a packer keeps
 * what it placed, and its bin is made again from that when another took its place or its free rectangles need more room. The
 * kernels must be there (atlasKernels.js takeAtlasKernels) when it places anything.
 */
export class MaxRectsPacker {
  constructor(width, height, padding = 0) {
    if (width > MOST_SIDE || height > MOST_SIDE) throw new RangeError(`A bin of ${width}x${height} px: ${MOST_SIDE} a side is the most`);
    this.width = width;
    this.height = height;
    this.padding = padding;
    /** x, y, right and bottom of everything placed, its padding in it. */
    this._taken = [];
    /** How many free rectangles of each kind its bin has room for. */
    this._room = LEAST_ROOM;
  }

  /** How many free rectangles there are. */
  get freeCount() {
    const words = new Uint32Array(this._enter().memory.buffer, RECORD_BYTE, RECORD_WORDS);
    return words[SMALL_COUNT] + words[LARGE_COUNT];
  }

  /** @returns {{ x: number, y: number, width: number, height: number } | null} null: it fits nowhere */
  insert(width, height) {
    const corner = this.insertAll([width, height]);
    return corner[0] < 0 ? null : { x: corner[0], y: corner[1], width, height };
  }

  /**
   * Places a list of rectangles, in order.
   * @param {ArrayLike<number>} sizes the width and height of each
   * @param {boolean} [stopAtMiss] leave the rest out once one does not fit
   * @returns {Int32Array} the x and y of each, -1 for one that fits nowhere (or comes after it, with `stopAtMiss`)
   */
  insertAll(sizes, stopAtMiss = false) {
    const pad = this.padding;
    const corners = new Int32Array(sizes.length).fill(-1);
    const kernel = this._enter(sizes.length >> 1);
    for (let from = 0; from < sizes.length;) {
      const count = Math.min(FRAMES_A_CALL, (sizes.length - from) >> 1);
      const buffer = kernel.memory.buffer;
      const padded = new Uint32Array(buffer, SIZES_BYTE, 2 * count);
      for (let i = 0; i < 2 * count; i++) padded[i] = Math.ceil(sizes[from + i] + pad * 2);
      const done = kernel.exports.atlas_pack(RECORD_BYTE, SIZES_BYTE, CORNERS_BYTE, count, stopAtMiss ? 1 : 0);
      const placed = new Int32Array(buffer, CORNERS_BYTE, 2 * count);
      for (let i = 0; i < 2 * done; i += 2) {
        const x = placed[i];
        const y = placed[i + 1];
        if (x < 0) continue;
        corners[from + i] = x + pad;
        corners[from + i + 1] = y + pad;
        this._taken.push(x, y, x + padded[i], y + padded[i + 1]);
      }
      from += 2 * done;
      if (done === count) continue;
      if (placed[2 * done] !== NO_ROOM) return corners;
      this._open(this._room * 2);
    }
    return corners;
  }

  /** Takes a rectangle that is already placed (its padding in it) out of the free space. */
  placeRect(rect) {
    this._enter();
    this._taken.push(Math.floor(rect.x), Math.floor(rect.y), Math.ceil(rect.x + rect.width), Math.ceil(rect.y + rect.height));
    if (!this._take(this._taken.length - 4)) this._open(this._room * 2);
  }

  /** Takes the rectangle at `i` of `_taken` out of the free space; 0 when that needs more room. */
  _take(i) {
    const t = this._taken;
    return atlasKernel('packer').exports.atlas_place(RECORD_BYTE, t[i], t[i + 1], t[i + 2], t[i + 3]);
  }

  /** The kernel with its bin in the memory, and room for a list of `coming` rectangles: they leave about a fourth as many free. */
  _enter(coming = 0) {
    const kernel = atlasKernel('packer');
    if (kernel.holds !== this || this._room < coming) this._open(Math.max(this._room, coming));
    return kernel;
  }

  /** Makes its bin in the kernel's memory from what it placed, with room for `room` free rectangles of each kind, or more. */
  _open(room) {
    const kernel = atlasKernel('packer');
    kernel.holds = this;
    for (let done = -1; done < this._taken.length; room *= 2) {
      this._room = Math.ceil(room / 8) * 8;
      this._writeRecord();
      kernel.exports.atlas_open(RECORD_BYTE, Math.floor(this.width), Math.floor(this.height));
      for (done = 0; done < this._taken.length && this._take(done); done += 4);
    }
  }

  _writeRecord() {
    const { columns, rows, bytes } = packerRegions(this.width, this.height, this._room);
    const record = [this._room, this.padding, columns, rows];
    let end = COLUMNS_BYTE;
    for (const size of bytes) {
      record.push(end);
      end += Math.ceil(size / 16) * 16;
    }
    new Uint32Array(atlasKernel('packer').bufferOf(end), RECORD_BYTE, RECORD_WORDS).set(record);
  }
}

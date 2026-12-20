import { expandGbufWordsByRoot } from '../gbufWord.js';

/**
 * W30, E-676: the copies an InstancedSpriteBatch and its parts make out of the render-queue memory into the batch's
 * private arena (sharedCopy.createPrivateArena): by the arena's memory.copy when the destination is in the arena and
 * the source in the shared memory it copies from, else TypedArray.set; and the arena's compare, by which a copy whose
 * bytes the destination holds already is not made. One a batch, shared by its parts (F2).
 */
export class ArenaCopy {
  /**
   * @param {object|null} arena the batch's arena (`copy`, `source`, `buffer`, `differs`, `expand`), or null: every
   *   copy a TypedArray.set, none compared
   */
  constructor(arena) {
    // The arena's memory.copy, the shared buffer it copies from and its own buffer (null: TypedArray.set).
    this._copy = arena ? arena.copy : null;
    this._source = arena ? arena.source : null;
    this._buffer = arena ? arena.buffer : null;
    // E-676: the arena's compare of one of its ranges with a shared one (null: none, every copy made).
    this._differs = arena ? arena.differs : null;
    // N-719 item 2: the arena's expand of a drawn root's G-buffer words to its instances (null: gbufWord.js's in JS).
    this._expand = arena && typeof arena.expand === 'function' ? arena.expand : null;
  }

  /**
   * N-719 item 2: `n` instances' G-buffer words in draw order (dst[3k..3k + 2]) from `words`, a drawn piece root's
   * after the other (pre-render's keyed pack), each instance its root's by its row word in `rows` (a root's first of
   * layer 0): by the arena's expand12 when dst and rows are in the arena and the words in the shared memory, else
   * gbufWord.js expandGbufWordsByRoot. Both write dst[0..3n) and nothing past it.
   * @param {Float32Array} dst
   * @param {Uint32Array} rows
   * @param {number} n
   * @param {Float32Array} words
   */
  expandRoots(dst, rows, n, words) {
    if (this._expand !== null && dst.buffer === this._buffer && rows.buffer === this._buffer
      && words.buffer === this._source) {
      this._expand(dst.byteOffset, rows.byteOffset, n, words.byteOffset);
    } else {
      expandGbufWordsByRoot(rows, n, words, dst);
    }
  }

  /** dst[0..floats) = src[0..floats). */
  copyIn(dst, src, floats) {
    if (this._copy !== null && dst.buffer === this._buffer && src.buffer === this._source) {
      this._copy(dst.byteOffset, src.byteOffset, floats * 4);
    } else {
      dst.set(src.subarray(0, floats));
    }
  }

  /** copyIn at float offsets: dst[at..at + floats) = src[from..from + floats). */
  copyInAt(dst, at, src, from, floats) {
    if (this._copy !== null && dst.buffer === this._buffer && src.buffer === this._source) {
      this._copy(dst.byteOffset + at * 4, src.byteOffset + from * 4, floats * 4);
    } else {
      dst.set(src.subarray(from, from + floats), at);
    }
  }

  /**
   * E-676: src[0..floats) into dst, in the arena only from the first 16 bytes that differ (none: nothing copied); else
   * all of them. Returns whether dst changed (a copy made).
   * @returns {boolean}
   */
  copyChanged(dst, src, floats) {
    if (this._differs === null || dst.buffer !== this._buffer || src.buffer !== this._source) {
      this.copyIn(dst, src, floats);
      return true;
    }
    const bytes = floats * 4;
    const at = this._differs(dst.byteOffset, src.byteOffset, bytes);
    if (at >= bytes) return false;
    this._copy(dst.byteOffset + at, src.byteOffset + at, bytes - at);
    return true;
  }
}

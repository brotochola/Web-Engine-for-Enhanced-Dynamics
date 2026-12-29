// changedWords.js: where a shared array is no longer as a copy of it: 32 bits at a time, whatever its cells are.

/** The first word of [from, to) where `live` is not what `copy` has; `to` when there is none. */
export function nextChange(live, copy, from, to) {
  let w = from;
  // Eight at a time while they are the same, which is nearly always: one branch for all of them.
  for (const last = to - 7; w < last; w += 8) {
    if (((live[w] ^ copy[w]) | (live[w + 1] ^ copy[w + 1]) | (live[w + 2] ^ copy[w + 2]) | (live[w + 3] ^ copy[w + 3]) |
      (live[w + 4] ^ copy[w + 4]) | (live[w + 5] ^ copy[w + 5]) | (live[w + 6] ^ copy[w + 6]) | (live[w + 7] ^ copy[w + 7])) !== 0) break;
  }
  for (; w < to; w++) if (live[w] !== copy[w]) return w;
  return to;
}

/**
 * Cells [first, end) of a typed array as whole words of 32 bits (of 64 for cells of 8 bytes), and views to keep copies in.
 * The words at either end may have cells of others.
 */
export class WordSpan {
  constructor(live, first = 0, end = live.length) {
    const size = live.BYTES_PER_ELEMENT;
    const align = Math.max(4, size);
    const from = live.byteOffset + first * size;
    const start = from - (from % align);
    this.live = live;
    this.first = first;
    this.end = end;
    /** Cells a word has; 1 for those of 4 bytes, and for those of 8, which have two words. */
    this.size = size;
    /** The cell that begins with the first word. */
    this.base = first - (from - start) / size;
    const bytes = Math.ceil((live.byteOffset + end * size - start) / align) * align;
    this.words = new Uint32Array(live.buffer, start, Math.floor(Math.min(bytes, live.buffer.byteLength - start) / 4));
  }

  /** A copy of the cells as they are now: { words, cells }, the same memory; cell c of `live` is cells[c - base]. */
  copy() {
    const { live, words } = this;
    const buffer = new ArrayBuffer(Math.ceil((words.length * 4) / this.size) * this.size);
    const out = { words: new Uint32Array(buffer, 0, words.length), cells: new live.constructor(buffer) };
    out.words.set(words);
    return out;
  }

  /** The first cell that word `w` has any of. */
  cellOf(w) {
    return this.base + Math.floor((w * 4) / this.size);
  }

  /** The word where cell `c` begins. */
  wordOf(c) {
    return Math.floor(((c - this.base) * this.size) / 4);
  }
}

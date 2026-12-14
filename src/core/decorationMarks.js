// E-203: which decoration slots changed since the renderer last copied them to the GPU (src/render/decorationCopy.js).
// spawn, despawn and a move mark the slot they wrote, after writing it, and so does every setter (the facade's and the
// statics by pool id) on a world-owned decoration; the renderer takes the marks once a frame and copies those slots'
// columns. An attached decoration's copy row stays empty (the particle worker and pre-render take it from its columns
// every frame), so a setter on it marks nothing (decoration.js markDrawn). F10 (owner, 2026-12-14): the setters are the
// only way a game changes a decoration, and DecorationComponent's columns are the engine's: engine code that writes a
// world-owned decoration's drawn columns marks it as the setters do.
//
// One SharedArrayBuffer of Int32 words, two levels: a bit a slot (SLOT words), and over them a bit a slot word (SUMMARY
// words, first), so a frame with few marks reads a few hundred words for a million slots. A writer sets the slot's bit
// and, when the word had none, the word's summary bit; the reader swaps a summary word for 0, then each word it names.
// A mark that lands between the two swaps leaves its summary bit for the next frame: none is lost, none taken twice.

/** The words of the marks for a pool of `maxDecorations`: the summary words, then a bit a slot. */
export function decorationMarkWords(maxDecorations) {
  const slotWords = Math.ceil(Math.max(0, maxDecorations | 0) / 32);
  return Math.ceil(slotWords / 32) + slotWords;
}

export class DecorationMarks {
  /** The marks (Int32Array over the shared buffer), or an empty one: nothing bound marks nothing. */
  static _words = new Int32Array(0);
  /** Where the slot words start (the summary words' count). */
  static _slotAt = 0;
  /** The slots the marks hold. */
  static _slots = 0;

  /**
   * The marks' shared buffer (decorationMarkWords(maxDecorations) Int32 words), on any thread that writes decorations or
   * reads their marks.
   * @param {SharedArrayBuffer|null} buffer
   * @param {number} maxDecorations
   */
  static bind(buffer, maxDecorations) {
    const words = decorationMarkWords(maxDecorations);
    if (buffer === null || buffer === undefined || buffer.byteLength < words * 4 || words === 0) {
      this.reset();
      return;
    }
    this._words = new Int32Array(buffer, 0, words);
    this._slotAt = Math.ceil(Math.ceil(maxDecorations / 32) / 32);
    this._slots = maxDecorations | 0;
  }

  static reset() {
    this._words = new Int32Array(0);
    this._slotAt = 0;
    this._slots = 0;
  }

  /** Slot `i` changed: after its columns are written. */
  static mark(i) {
    const words = this._words;
    if (words.length === 0) return;
    const w = i >>> 5;
    const old = Atomics.or(words, this._slotAt + w, 1 << (i & 31));
    if (old === 0) Atomics.or(words, w >>> 5, 1 << (w & 31));
  }

  /** Every slot changed (despawnAll, a pool cleared). */
  static markAll() {
    const words = this._words;
    if (words.length === 0) return;
    const n = this._slots;
    for (let w = 0; w << 5 < n; w++) {
      const left = n - (w << 5);
      Atomics.or(words, this._slotAt + w, left >= 32 ? -1 : (1 << left) - 1);
    }
    const slotWords = words.length - this._slotAt;
    for (let k = 0; k < this._slotAt; k++) {
      const left = slotWords - (k << 5);
      Atomics.or(words, k, left >= 32 ? -1 : (1 << left) - 1);
    }
  }

  /**
   * The marked slots into `out` (room for every slot), their marks cleared: the renderer's, once a frame.
   * @param {Uint32Array|Int32Array} out
   * @returns {number} how many
   */
  static take(out) {
    const words = this._words;
    const at = this._slotAt;
    let n = 0;
    for (let k = 0; k < at; k++) {
      if (Atomics.load(words, k) === 0) continue;
      let summary = Atomics.exchange(words, k, 0);
      while (summary !== 0) {
        const b = 31 - Math.clz32(summary & -summary);
        summary &= summary - 1;
        const w = (k << 5) | b;
        let bits = Atomics.exchange(words, at + w, 0);
        while (bits !== 0) {
          const s = 31 - Math.clz32(bits & -bits);
          bits &= bits - 1;
          out[n++] = (w << 5) | s;
        }
      }
    }
    return n;
  }
}

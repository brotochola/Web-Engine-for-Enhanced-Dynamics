// E-203: which decoration slots changed since the renderer last copied them to the GPU (src/render/decorationCopy.js).
// spawn, despawn and a move mark the slot they wrote, after writing it, and so does every setter (the facade's and the
// statics by pool id) on any decoration, world-owned or attached (decoration.js markDrawn; DX-GPUDECO: the GPU draws
// every decoration from its copy row); the renderer takes the marks once a frame and copies those slots' columns. F10
// (owner, 2026-12-14): the setters are the only way a game changes a decoration, and DecorationComponent's columns are
// the engine's: engine code that writes a decoration's drawn columns marks it as the setters do.
//
// DX-GPUDECO: an alpha or a tint set alone marks the slot in a second set (markTint), which the renderer takes as one
// word of the slot's statics (the tint word, N-521's tint update): no copy row written, no slot filed again, no statics
// row. Buenos Aires' cars fade their beacons' glows every tick: on the full marks they cost the renderer about 0.2 ms a
// frame. A slot in both sets is written whole, its tint with it.
//
// One SharedArrayBuffer of Int32 words, each set two levels: a bit a slot (SLOT words), and over them a bit a slot word
// (SUMMARY words, first), so a frame with few marks reads a few hundred words for a million slots. A writer sets the
// slot's bit and, when the word had none, the word's summary bit; the reader swaps a summary word for 0, then each word
// it names. A mark that lands between the two swaps leaves its summary bit for the next frame: none is lost, none taken
// twice.

/** One set's words for a pool of `maxDecorations`: the summary words, then a bit a slot. */
function setWords(maxDecorations) {
  const slotWords = Math.ceil(Math.max(0, maxDecorations | 0) / 32);
  return Math.ceil(slotWords / 32) + slotWords;
}

/** The words of the marks for a pool of `maxDecorations`: the full marks' set, then the tint marks'. */
export function decorationMarkWords(maxDecorations) {
  return 2 * setWords(maxDecorations);
}

/** Slot `i`'s bit set in the set whose summary starts at `base` (its slot words at `slotAt`). */
function markIn(words, base, slotAt, i) {
  const w = i >>> 5;
  const old = Atomics.or(words, slotAt + w, 1 << (i & 31));
  if (old === 0) Atomics.or(words, base + (w >>> 5), 1 << (w & 31));
}

/**
 * The slots that word `w`'s `bits` name, into `out` from `n` on; the count after them. A function for its loop, which was the inner one of
 * three in takeFrom: a load marks every slot, V8 compiled that loop there, and left the code at every marked word of the frames
 * after it (N-738).
 */
function takeBits(bits, w, out, n) {
  while (bits !== 0) {
    const s = 31 - Math.clz32(bits & -bits);
    bits &= bits - 1;
    out[n++] = (w << 5) | s;
  }
  return n;
}

/** The marked slots of the set at `base` (slot words at `slotAt`) into `out`, their marks cleared. */
function takeFrom(words, base, slotAt, out) {
  let n = 0;
  for (let k = base; k < slotAt; k++) {
    if (Atomics.load(words, k) === 0) continue;
    let summary = Atomics.exchange(words, k, 0);
    while (summary !== 0) {
      const b = 31 - Math.clz32(summary & -summary);
      summary &= summary - 1;
      const w = ((k - base) << 5) | b;
      n = takeBits(Atomics.exchange(words, slotAt + w, 0), w, out, n);
    }
  }
  return n;
}

export class DecorationMarks {
  /** The marks (Int32Array over the shared buffer), or an empty one: nothing bound marks nothing. */
  static _words = new Int32Array(0);
  /** Where the full marks' slot words start (their summary words' count). */
  static _slotAt = 0;
  /** Where the tint marks' summary words start, and their slot words. */
  static _tintAt = 0;
  static _tintSlotAt = 0;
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
    const half = words >>> 1;
    this._words = new Int32Array(buffer, 0, words);
    this._slotAt = Math.ceil(Math.ceil(maxDecorations / 32) / 32);
    this._tintAt = half;
    this._tintSlotAt = half + this._slotAt;
    this._slots = maxDecorations | 0;
  }

  static reset() {
    this._words = new Int32Array(0);
    this._slotAt = 0;
    this._tintAt = 0;
    this._tintSlotAt = 0;
    this._slots = 0;
  }

  /** Slot `i` changed: after its columns are written. */
  static mark(i) {
    const words = this._words;
    if (words.length === 0) return;
    markIn(words, 0, this._slotAt, i);
  }

  /** Slot `i`'s alpha or tint alone changed: after its columns are written. */
  static markTint(i) {
    const words = this._words;
    if (words.length === 0) return;
    markIn(words, this._tintAt, this._tintSlotAt, i);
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
    const slotWords = this._tintAt - this._slotAt;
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
    return takeFrom(this._words, 0, this._slotAt, out);
  }

  /**
   * The slots whose alpha or tint alone changed into `out` (room for every slot), their tint marks cleared.
   * @param {Uint32Array|Int32Array} out
   * @returns {number} how many
   */
  static takeTints(out) {
    return takeFrom(this._words, this._tintAt, this._tintSlotAt, out);
  }
}

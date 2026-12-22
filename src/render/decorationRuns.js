// DX-GPUDECO (docs/internal/GPU_DECORATIONS_PLAN.md, design 7): the attached decorations the renderer draws, kept from
// the copy's marks rather than walked a frame. Each parent entity has a run: its attached slots in the order of their
// rel, sortOffsetY · DECORATION_Y_SORT_SCALE + innerZ (an equal rel in slot order), linked by slot (one
// head and one tail an entity, one next and one prev a slot). A mark files its slot again: into the run of the parent its
// copy row names, or out of every run. So a slot is in a run exactly when its copy row says it is attached to that
// parent, and the stream never draws a row the copy does not hold.
//
// A frame lays the runs of the parents pre-render listed (parentPoseList.js) end to end, the parents in key order, each
// decoration's key the parent's plus its rel, as the queue's key was (pre-render's N-110 key: the parent's sprite key plus
// sortOffsetY · 128 + innerZ, in float32), then an insertion pass puts the few that reach past the next parent's key in
// place (expandRuns), and the list is merged with the world decorations gathered from their chunks
// (mergeDecorationLists).

const NONE = -1;
/** The radix sort's digit: 8 bits a pass, four passes over a float32 key's bits. */
const RADIX = 256;
/**
 * The insertion pass's moves, a decoration of the list, past which expandRuns sorts the whole list instead: where the
 * two cost the same in attachedGpuMicrobench (an insertion move about 1.7 ns, the whole sort about 20 ns a decoration
 * more than the layout, at 1 000 and 10 000 parents of 8).
 */
const MOVES_A_DECORATION = 12;
/**
 * The moves the insertion pass may spend ahead of its share (MOVES_A_DECORATION for each decoration it has passed): a
 * group of about 120 decorations on one key at the list's start sorts in place; a list past its share all along gives
 * up early. A budget counted against the whole list gave up late in a list just past it, which paid both: 10 000
 * parents of 8 on 1 080 rows, 3.4 ms by insertion alone, 5.3 ms.
 */
const MOVES_AHEAD = 4096;

export class DecorationRuns {
  /**
   * @param {number} maxDecorations
   * @param {number} maxEntities
   */
  constructor(maxDecorations, maxEntities) {
    this.slots = Math.max(0, maxDecorations | 0);
    this.entities = Math.max(0, maxEntities | 0);
    /** Each entity's first and last slot (NONE: no run). */
    this.head = new Int32Array(this.entities).fill(NONE);
    this.tail = new Int32Array(this.entities).fill(NONE);
    /** Each slot's neighbours in its run, the entity whose run holds it (NONE: none) and the rel it was filed at. */
    this.next = new Int32Array(this.slots).fill(NONE);
    this.prev = new Int32Array(this.slots).fill(NONE);
    this.parentOf = new Int32Array(this.slots).fill(NONE);
    this.rel = new Float64Array(this.slots);
    /** How many slots the runs hold. */
    this.count = 0;
    /**
     * The entities whose run changed since the last takeRanks (each once: `_rankOwed` marks them): their slots' places in
     * them are owed to the copy (the attach texels' RUN word, pixel depth's painter step).
     */
    this.rankOwed = new Int32Array(this.entities);
    this.rankOwedCount = 0;
    this._rankOwed = new Uint8Array(this.entities);
    /** expandRuns' whole-list sort (sortWhole): the list copied, its keys with -0 as 0 and their bits, the order and the
     * sort's scratch. */
    this.wholeSlots = new Uint32Array(0);
    this.wholeKeys = new Float32Array(0);
    this.wholeSortKeys = new Float32Array(0);
    this.wholeKeyBits = new Uint32Array(0);
    this.wholeOrder = new Int32Array(0);
    this.wholeScratch = parentSortScratch(0);
  }

  /**
   * Slot `s` filed again: in the run of entity `parent` at `rel` (NONE: in none). Returns whether a run changed.
   * @param {number} s
   * @param {number} parent
   * @param {number} rel
   * @returns {boolean}
   */
  file(s, parent, rel) {
    const was = this.parentOf[s];
    if (was === parent && (parent === NONE || this.rel[s] === rel)) return false;
    if (was !== NONE) this._unlink(s, was);
    if (parent !== NONE) this._link(s, parent, rel);
    return true;
  }

  /** Entity e's run changed: its places owed (once until takeRanks). */
  _oweRank(e) {
    if (this._rankOwed[e] !== 0) return;
    this._rankOwed[e] = 1;
    this.rankOwed[this.rankOwedCount++] = e;
  }

  /**
   * Each run that changed since the last call, its slots' places in it: `write(s, word)` for each of its slots, the word
   * its index | the run's length << `countShift` (the attach texel's RUN word). A run emptied has no slot to write: a slot
   * that left it had its texel cleared with its row. Returns how many runs.
   * @param {(s: number, word: number) => void} write
   * @param {number} countShift
   * @returns {number}
   */
  takeRanks(write, countShift) {
    const n = this.rankOwedCount;
    const head = this.head;
    const next = this.next;
    for (let k = 0; k < n; k++) {
      const e = this.rankOwed[k];
      this._rankOwed[e] = 0;
      let length = 0;
      for (let s = head[e]; s !== NONE; s = next[s]) length++;
      let index = 0;
      for (let s = head[e]; s !== NONE; s = next[s]) write(s, (index++ | (length << countShift)) >>> 0);
    }
    this.rankOwedCount = 0;
    return n;
  }

  _unlink(s, e) {
    this._oweRank(e);
    const p = this.prev[s];
    const n = this.next[s];
    if (p === NONE) this.head[e] = n;
    else this.next[p] = n;
    if (n === NONE) this.tail[e] = p;
    else this.prev[n] = p;
    this.prev[s] = NONE;
    this.next[s] = NONE;
    this.parentOf[s] = NONE;
    this.count--;
  }

  /** Into e's run before the first slot whose (rel, slot) is past (`rel`, s): at the tail when it goes there. */
  _link(s, e, rel) {
    this._oweRank(e);
    this.rel[s] = rel;
    this.parentOf[s] = e;
    this.count++;
    const t = this.tail[e];
    if (t === NONE) {
      this.head[e] = s;
      this.tail[e] = s;
      this.prev[s] = NONE;
      this.next[s] = NONE;
      return;
    }
    const tr = this.rel[t];
    if (tr < rel || (tr === rel && t < s)) {
      this.next[t] = s;
      this.prev[s] = t;
      this.next[s] = NONE;
      this.tail[e] = s;
      return;
    }
    let at = this.head[e];
    while (this.rel[at] < rel || (this.rel[at] === rel && at < s)) at = this.next[at];
    const p = this.prev[at];
    this.prev[s] = p;
    this.next[s] = at;
    this.prev[at] = s;
    if (p === NONE) this.head[e] = s;
    else this.next[p] = s;
  }

  /** Every run emptied (the copy written whole: each slot is filed again from its row, its run owed again then). */
  clear() {
    for (let k = 0; k < this.rankOwedCount; k++) this._rankOwed[this.rankOwed[k]] = 0;
    this.rankOwedCount = 0;
    this.head.fill(NONE);
    this.tail.fill(NONE);
    this.next.fill(NONE);
    this.prev.fill(NONE);
    this.parentOf.fill(NONE);
    this.count = 0;
  }
}

/**
 * The runs of the `count` parents (`entity`, their keys `keys`, by list index) laid end to end in the order `order`
 * gives (sortParents: by key), each decoration of layer `bit` (its slot's `mask` has the bit) with its key, the parent's
 * plus its rel as a float32, into `outSlots` and `outKeys`, at most `cap`; then an insertion pass that puts in place the
 * ones whose key reaches past the next parent's (an equal key keeps the order laid out). The pass costs what it moves:
 * many parents on one pixel row (one key) whose decorations have different rels interleave, and their group sorts in
 * its size squared. Past MOVES_A_DECORATION moves for each decoration it has passed (and MOVES_AHEAD more) it stops and
 * sorts the whole list (sortWhole), to the same order. Returns how many.
 * @param {DecorationRuns} runs
 * @param {Uint32Array} mask each slot's sprite-queue layers
 * @param {number} bit
 * @param {Int32Array} entity
 * @param {Float32Array} keys
 * @param {Int32Array} order
 * @param {number} count
 * @param {Uint32Array} outSlots
 * @param {Float32Array} outKeys
 * @param {number} cap
 * @returns {number}
 */
export function expandRuns(runs, mask, bit, entity, keys, order, count, outSlots, outKeys, cap) {
  const head = runs.head;
  const next = runs.next;
  const rel = runs.rel;
  const room = cap < outSlots.length ? cap : outSlots.length;
  let n = 0;
  for (let k = 0; k < count && n < room; k++) {
    const p = order[k];
    const key = keys[p];
    // Every one written, the count moved by whether it is on the layer: no branch on the masks.
    for (let s = head[entity[p]]; s !== NONE && n < room; s = next[s]) {
      outSlots[n] = s;
      outKeys[n] = key + rel[s];
      n += (mask[s] & bit) !== 0 ? 1 : 0;
    }
  }
  let moved = 0;
  for (let i = 1; i < n; i++) {
    const k = outKeys[i];
    if (outKeys[i - 1] <= k) continue;
    const s = outSlots[i];
    let j = i - 1;
    while (j >= 0 && outKeys[j] > k) {
      outKeys[j + 1] = outKeys[j];
      outSlots[j + 1] = outSlots[j];
      j--;
    }
    outKeys[j + 1] = k;
    outSlots[j + 1] = s;
    moved += i - 1 - j;
    if (moved > i * MOVES_A_DECORATION + MOVES_AHEAD) {
      sortWhole(runs, outSlots, outKeys, n);
      return n;
    }
  }
  return n;
}

/**
 * outSlots[0..n) and outKeys[0..n) sorted by key, an equal key keeping its order (sortParents is stable), the order the
 * insertion pass gives: its sorted prefix kept the laid-out order of its equal keys, and comes before the rest. A key of
 * -0 sorts as 0, as the pass's comparisons take it, and is written back as it was. Its scratch grows with the largest
 * list, kept by `runs`.
 * @param {DecorationRuns} runs
 * @param {Uint32Array} outSlots
 * @param {Float32Array} outKeys
 * @param {number} n
 */
function sortWhole(runs, outSlots, outKeys, n) {
  if (runs.wholeOrder.length < n) {
    const size = Math.max(n, runs.wholeOrder.length * 2);
    runs.wholeSlots = new Uint32Array(size);
    runs.wholeKeys = new Float32Array(size);
    runs.wholeSortKeys = new Float32Array(size);
    runs.wholeKeyBits = new Uint32Array(runs.wholeSortKeys.buffer);
    runs.wholeOrder = new Int32Array(size);
    runs.wholeScratch = parentSortScratch(size);
  }
  const slots = runs.wholeSlots;
  const keys = runs.wholeKeys;
  const sortKeys = runs.wholeSortKeys;
  const order = runs.wholeOrder;
  for (let i = 0; i < n; i++) {
    slots[i] = outSlots[i];
    keys[i] = outKeys[i];
    sortKeys[i] = outKeys[i] + 0;
  }
  sortParents(runs.wholeKeyBits, n, order, runs.wholeScratch);
  for (let i = 0; i < n; i++) {
    const p = order[i];
    outSlots[i] = slots[p];
    outKeys[i] = keys[p];
  }
}

/**
 * Scratch for sortParents, for lists of up to `capacity`.
 * @param {number} capacity
 */
export function parentSortScratch(capacity) {
  const n = Math.max(0, capacity | 0);
  return {
    bits: new Uint32Array(n),
    bitsB: new Uint32Array(n),
    orderB: new Int32Array(n),
    counts: new Uint32Array(RADIX),
  };
}

/**
 * order[0..n) = the list indexes 0..n-1 sorted by `keyBits` (float32 keys' bits, ascending; an equal key keeps the
 * list's order): an LSD radix sort on the bits made order-preserving, 8 bits a pass, a pass skipped where every key has
 * the same digit.
 * @param {Uint32Array} keyBits
 * @param {number} n
 * @param {Int32Array} order
 * @param {ReturnType<typeof parentSortScratch>} scratch
 */
export function sortParents(keyBits, n, order, scratch) {
  let bits = scratch.bits;
  let bitsB = scratch.bitsB;
  let from = order;
  let to = scratch.orderB;
  const counts = scratch.counts;
  for (let i = 0; i < n; i++) {
    const b = keyBits[i];
    bits[i] = (b & 0x80000000) !== 0 ? ~b >>> 0 : (b | 0x80000000) >>> 0;
    from[i] = i;
  }
  for (let shift = 0; shift < 32 && n > 1; shift += 8) {
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[(bits[i] >>> shift) & 0xff]++;
    if (counts[(bits[0] >>> shift) & 0xff] === n) continue;
    let sum = 0;
    for (let d = 0; d < RADIX; d++) {
      const c = counts[d];
      counts[d] = sum;
      sum += c;
    }
    for (let i = 0; i < n; i++) {
      const d = (bits[i] >>> shift) & 0xff;
      const at = counts[d]++;
      bitsB[at] = bits[i];
      to[at] = from[i];
    }
    const tb = bits; bits = bitsB; bitsB = tb;
    const to2 = from; from = to; to = to2;
  }
  if (from !== order) {
    for (let i = 0; i < n; i++) order[i] = from[i];
  }
}

/**
 * The world decorations gathered from their chunks (slotsBuf[0..w), keysBuf[0..w), in key order) and the attached ones
 * (att, attKeys: a, in key order) merged by key into slotsBuf[cap..cap + n) and keysBuf[cap..cap + n), an attached one first
 * at an equal key (it was a queue row, and the world ones went after the rows), at most `cap`: the world runs between two
 * attached places moved whole (copyWithin, the two lists in one buffer), each place found by galloping. Returns n.
 * @param {Uint32Array} slotsBuf 2 · cap
 * @param {Float32Array} keysBuf 2 · cap
 * @param {number} cap
 * @param {number} w
 * @param {Uint32Array} att
 * @param {Float32Array} attKeys
 * @param {number} a
 * @returns {number}
 */
export function mergeDecorationLists(slotsBuf, keysBuf, cap, w, att, attKeys, a) {
  let i = 0;
  let out = 0;
  for (let j = 0; j < a && out < cap; j++) {
    const key = attKeys[j];
    let p = i;
    if (p < w && keysBuf[p] < key) {
      let lo = p + 1;
      let step = 1;
      while (lo + step <= w && keysBuf[lo + step - 1] < key) {
        lo += step;
        step += step;
      }
      let hi = lo + step - 1 < w ? lo + step - 1 : w;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (keysBuf[mid] < key) lo = mid + 1;
        else hi = mid;
      }
      p = lo;
    }
    let take = p - i;
    if (take > cap - out) take = cap - out;
    if (take > 0) {
      slotsBuf.copyWithin(cap + out, i, i + take);
      keysBuf.copyWithin(cap + out, i, i + take);
      out += take;
      i += take;
    }
    if (out >= cap) break;
    slotsBuf[cap + out] = att[j];
    keysBuf[cap + out] = key;
    out++;
  }
  let rest = w - i;
  if (rest > cap - out) rest = cap - out;
  if (rest > 0) {
    slotsBuf.copyWithin(cap + out, i, i + rest);
    keysBuf.copyWithin(cap + out, i, i + rest);
    out += rest;
  }
  return out;
}

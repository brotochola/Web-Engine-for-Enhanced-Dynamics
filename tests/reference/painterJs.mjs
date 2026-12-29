// The painter sort's JS (src/util/sortIndexByKey.js before the close-out's group B): the stable LSD radix, E-103's
// run sort and the cold state they share (createPainterState), as painterRadix.wasm replaced them (W10), and the rule of
// what a frame keeps of the one before (orderPainterSlots, N-740). The kernel's parity tests, the painter benches and
// the tests that need a stable sort by key compare with them.

/**
 * IEEE-754 bits → uint32 that orders like the float (negatives included).
 * The trailing `>>> 0` is load-bearing: the transform flips bit 31, so every
 * POSITIVE float comes out as a value ≥ 2^31 and every NEGATIVE float as one
 * < 2^31. Compare the result as unsigned (`>>> 0` again, or as a Uint32Array
 * element). Comparing it as a signed int32 puts all positive keys ahead of all
 * negative ones, which is backwards.
 */
export function floatBitsToOrd(bits) {
  const u = bits >>> 0;
  return ((u & 0x80000000) ? ~u : (u | 0x80000000)) >>> 0;
}

/**
 * LSD radix, four 8-bit passes. Sorts idx[0..n) by keysU32[idx[i]] ascending.
 * scratch length >= n, hist length >= 256. No allocation. Result lands in idx.
 * @param {Uint32Array} idx
 * @param {number} n
 * @param {Uint32Array} keysU32
 * @param {Uint32Array} scratch
 * @param {Uint32Array} hist
 */
const radixHist4 = new Uint32Array(1024);

export function radixSortIndicesBySortKey(idx, n, keysU32, scratch, hist) {
  if ((n | 0) < 2) return;
  // All four byte histograms in one read of the keys. A pass whose byte is the
  // same for every key keeps the order (LSD radix is stable), so it is skipped:
  // round(y) * 128 keys have a constant low byte. `hist` is kept for callers.
  void hist;
  const h = radixHist4;
  h.fill(0);
  // `ord` is the floatBitsToOrd transform, inlined. It is only ever consumed
  // through `&` / `>>>`, which coerce to unsigned — that is what makes this
  // loop agree with the reinsert merge. Do not compare `ord` directly.
  for (let i = 0; i < n; i++) {
    const u = keysU32[idx[i]] >>> 0;
    const ord = (u & 0x80000000) ? ~u : (u | 0x80000000);
    h[ord & 255]++;
    h[256 + ((ord >>> 8) & 255)]++;
    h[512 + ((ord >>> 16) & 255)]++;
    h[768 + (ord >>> 24)]++;
  }
  let src = idx;
  let dst = scratch;
  for (let pass = 0; pass < 4; pass++) {
    const off = pass << 8;
    const shift = pass << 3;
    let sum = 0;
    let constant = false;
    for (let bin = 0; bin < 256; bin++) {
      const c = h[off + bin];
      if (c === n) constant = true;
      h[off + bin] = sum;
      sum += c;
    }
    if (constant) continue;
    for (let i = 0; i < n; i++) {
      const id = src[i];
      const u = keysU32[id] >>> 0;
      const ord = (u & 0x80000000) ? ~u : (u | 0x80000000);
      dst[h[off + ((ord >>> shift) & 255)]++] = id;
    }
    const swap = src;
    src = dst;
    dst = swap;
  }
  if (src !== idx) idx.set(src.subarray(0, n));
}

/**
 * Painter-sort scratch for one Y-sorted sprite queue (the main ENTITIES queue,
 * or one custom layer). Every array is sized once, reused every frame — no
 * per-frame allocation. `n` and `listed` are bookkeeping written by
 * `orderPainterSlots`; callers do not touch them directly.
 * `kernel` and `table` are the WASM sort's (W10, render/painterRadixClient.js): a state made there has
 * these fields in this order, its arrays on the render-queue memory, and its kernel here; this one has none.
 * @param {number} maxItems
 */
export function createPainterState(maxItems) {
  const n = Math.max(1, maxItems | 0);
  return {
    order: new Uint32Array(n),
    scratch: new Uint32Array(n),
    // The rows and keys `order` was made from, by place in the frame's list.
    prevKey: new Uint32Array(n),
    prevRows: new Uint32Array(n),
    // E-103: the runs' first slots, and each run's length by its first slot.
    runHeads: new Uint32Array(n),
    runLen: new Uint32Array(n),
    hist: new Uint32Array(256),
    // How many rows, and whether they came as a list (else every row, [0, n)).
    n: 0,
    listed: false,
    kernel: null,
    table: 0,
  };
}

/**
 * Are the frame's rows and their keys the ones `state.order` was made from?
 * @param {ReturnType<typeof createPainterState>} state
 * @param {Uint32Array|null} idxE the frame's list of rows (null: every row, [0, ne))
 * @param {number} ne
 * @param {Uint32Array} keysU32
 */
export function painterSameFrame(state, idxE, ne, keysU32) {
  if (state.n !== ne || state.listed !== (idxE !== null)) return false;
  for (let i = 0; i < ne; i++) {
    const slot = idxE ? idxE[i] : i;
    if (idxE && state.prevRows[i] !== slot) return false;
    if (state.prevKey[i] !== keysU32[slot]) return false;
  }
  return true;
}

/**
 * E-103. Sort `order` by key as runs: a run is consecutive slots under one key (an Adobe Animate
 * character's pieces). A stable sort of every row keeps a run together, at its first row's place among
 * equal keys, so sorting the runs' first slots with the same stable radix and expanding each run in
 * place gives the same order. Returns false, with `order` untouched, when the runs do not halve the
 * rows (checked after the first 1024 rows and at the end): the caller sorts the rows.
 * @param {Uint32Array} order
 * @param {number} ne
 * @param {Uint32Array} keysU32
 * @param {ReturnType<typeof createPainterState>} state
 * @returns {boolean}
 */
function radixSortRuns(order, ne, keysU32, state) {
  const heads = state.runHeads;
  const lens = state.runLen;
  let r = 0;
  let i = 0;
  let checked = false;
  while (i < ne) {
    const first = order[i];
    const key = keysU32[first];
    let j = i + 1;
    while (j < ne && order[j] === first + (j - i) && keysU32[order[j]] === key) j++;
    heads[r++] = first;
    lens[first] = j - i;
    i = j;
    if (!checked && i >= 1024) {
      checked = true;
      if (r * 2 > i) return false;
    }
  }
  if (r * 2 > ne) return false;
  radixSortIndicesBySortKey(heads, r, keysU32, state.scratch, state.hist);
  let w = 0;
  for (let k = 0; k < r; k++) {
    const first = heads[k];
    const end = first + lens[first];
    for (let slot = first; slot < end; slot++) order[w++] = slot;
  }
  return true;
}

/**
 * Every row of the frame sorted into `state.order`: by key, equal keys in the
 * rows' own order. `idxE === null` is every row, [0, ne) (a custom layer, a
 * frame without glow rows); a list is the main queue's rows without its glows.
 * @param {ReturnType<typeof createPainterState>} state
 * @param {Uint32Array|null} idxE
 * @param {number} ne
 * @param {Uint32Array} keysU32
 */
export function radixPainterOrder(state, idxE, ne, keysU32) {
  const order = state.order;
  if (idxE) {
    for (let i = 0; i < ne; i++) order[i] = idxE[i];
  } else {
    for (let i = 0; i < ne; i++) order[i] = i;
  }
  if (!radixSortRuns(order, ne, keysU32, state)) {
    radixSortIndicesBySortKey(order, ne, keysU32, state.scratch, state.hist);
  }
  for (let i = 0; i < ne; i++) {
    const slot = idxE ? idxE[i] : i;
    if (idxE) state.prevRows[i] = slot;
    state.prevKey[i] = keysU32[slot];
  }
  state.n = ne;
  state.listed = idxE !== null;
  return order;
}

/**
 * The painter's order of this frame's rows: last frame's when the rows and
 * their keys are last frame's, sorted again when anything differs. Shared by
 * the main ENTITIES queue and every Y-sorted custom layer.
 * @param {ReturnType<typeof createPainterState>} state
 * @param {Uint32Array|null} idxE - type-filtered slot list, or null for every row, [0, ne)
 * @param {number} ne
 * @param {Uint32Array} keysU32
 * @returns {Uint32Array|null} the draw order (state.order), or idxE unchanged when there is no row
 */
export function orderPainterSlots(state, idxE, ne, keysU32) {
  if (ne <= 0) return idxE;
  if (!painterSameFrame(state, idxE, ne, keysU32)) radixPainterOrder(state, idxE, ne, keysU32);
  return state.order;
}

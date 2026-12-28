// A GPU particle ring's calls as its renderer reads them (gpuParticleLayout.js): each frame, the list of the particles to
// draw, a word each, from the calls that have not ended and can be in view. The vertex stage costs a particle a few ns
// whether it shows or not, and the calls that ended lie all over the ring between those that have not, so the list takes
// what counts out of it. What the list had in the last frame, from its start on, is not written or sent again: a layer
// that holds its particles costs a look at each call.

import { GPU_CALL, GPU_CALL_WORDS, GPU_RECIPE, GPU_RECIPE_WORDS, GPU_RING, GPU_WORD_INDEX_BITS } from '../util/gpuParticleLayout.js';

/** `box` grown to hold the one of the call at `c`. */
function growBox(box, floats, c) {
  if (floats[c + GPU_CALL.MIN_X_F] < box[0]) box[0] = floats[c + GPU_CALL.MIN_X_F];
  if (floats[c + GPU_CALL.MIN_Y_F] < box[1]) box[1] = floats[c + GPU_CALL.MIN_Y_F];
  if (floats[c + GPU_CALL.MAX_X_F] > box[2]) box[2] = floats[c + GPU_CALL.MAX_X_F];
  if (floats[c + GPU_CALL.MAX_Y_F] > box[3]) box[3] = floats[c + GPU_CALL.MAX_Y_F];
}

/** The words of particles [from, to) of the call in `row` into `words` from `at` on; the count after them. */
function writeWords(words, at, row, from, to) {
  const high = row << GPU_WORD_INDEX_BITS;
  for (let i = from; i < to; i++) words[at++] = high | i;
  return at;
}

export class RingCalls {
  /** @param {object} ring one of GpuParticles' rings */
  constructor(ring) {
    this.ring = ring;
    /** The particles to draw, oldest first: each its call's row over its index in the call. */
    this.words = new Uint32Array(ring.capacity);
    this.count = 0;
    /** The words from here on are new in this frame's list. */
    this.changedFrom = 0;
    /** Min x, min y, max x, max y of the world the calls in view stay in; empty (min over max) with none. */
    this.box = new Float32Array([Infinity, Infinity, -Infinity, -Infinity]);
    /** Particles that should be in the list and did not fit, the oldest ones. */
    this.left = 0;
    /** Calls read so far, an absolute count. */
    this.taken = 0;
    /** The calls that have not ended, oldest first: absolute counts. */
    this._live = new Uint32Array(ring.callRows);
    this._liveCount = 0;
    /** Those of them in view this frame. */
    this._seen = new Uint32Array(ring.callRows);
    this._seenCount = 0;
    /** The calls in the list, and the first particle of each that is. */
    this._listed = new Uint32Array(ring.callRows);
    this._listedFrom = new Uint32Array(ring.callRows);
    this._listedCount = 0;
    /** DX-GPCLEAR: the ring's CLEARED mark this list last left out what was before. */
    this._cleared = 0;
  }

  /**
   * This frame's list, into `words`, `count`, `changedFrom` and `left`.
   * @param {number} calls the calls published, an absolute count
   * @param {Float64Array} clock clock[0]: sim ms
   * @param {Float32Array} view min x, min y, max x, max y of the world in view
   * @param {number} epochGen the ring's: the writer moves the epoch once all that was on it has ended
   * @param {number} [cleared] the ring's CLEARED mark (DX-GPCLEAR), read before `calls`: the calls before it are gone
   */
  list(calls, clock, view, epochGen, cleared = this._cleared) {
    if (cleared !== this._cleared) this._clear(cleared);
    const n = this._look(calls, clock, view, epochGen);
    this._list(n);
    // N-658: the count read again, and the decal reader's test (gpuDecalStamps.js): whether the writer came round to the
    // oldest call in view while the rows were read.
    if (n > 0 && ((Atomics.load(this.ring.header, GPU_RING.CALLS) - this._seen[0]) >>> 0) > this.ring.readableCalls) this._lapped();
  }

  /**
   * N-658: the writer came round to calls in view while their rows were read, so these rows may hold parts of two calls
   * (a count read twice can give two numbers, and the list more particles than `words` holds). The list again without
   * those calls, whole, until the count read after it is not past the oldest call left.
   */
  _lapped() {
    const { header, callRows, readableCalls, capacity, callBits: bits } = this.ring;
    const seen = this._seen;
    let n = this._seenCount;
    let calls = Atomics.load(header, GPU_RING.CALLS);
    while (n > 0 && ((calls - seen[0]) >>> 0) > readableCalls) {
      let k = 1;
      while (k < n && ((calls - seen[k]) >>> 0) > readableCalls) k++;
      seen.copyWithin(0, k, n);
      n -= k;
      this._seenCount = n; // here, not after the loop: V8 left the loop's code there (N-738)
      let particles = 0;
      for (let j = 0; j < n; j++) particles += bits[(seen[j] & (callRows - 1)) * GPU_CALL_WORDS + GPU_CALL.COUNT];
      this.left = Math.max(0, particles - capacity);
      this._listedCount = 0; // the first list's words were not sent: this one's are, all of them
      this._list(n);
      calls = Atomics.load(header, GPU_RING.CALLS);
    }
  }

  /** DX-GPCLEAR: the calls before `cleared` (an absolute count) leave the live ones and are not taken any more. */
  _clear(cleared) {
    this._cleared = cleared;
    const live = this._live;
    let stay = 0;
    for (let k = 0; k < this._liveCount; k++) {
      if (((live[k] - cleared) | 0) >= 0) live[stay++] = live[k];
    }
    this._liveCount = stay;
    if (((cleared - this.taken) | 0) > 0) this.taken = cleared;
  }

  /** The calls that have not ended into `_live`, those in view into `_seen`; how many these are. */
  _look(calls, clock, view, epochGen) {
    const { callRows, readableCalls, epoch, capacity, calls: floats, callBits: bits } = this.ring;
    const live = this._live;
    const seen = this._seen;
    const box = this.box;
    box[0] = Infinity;
    box[1] = Infinity;
    box[2] = -Infinity;
    box[3] = -Infinity;
    const now = clock[0] - epoch[0];
    const known = this._liveCount;
    const fresh = Math.min((calls - this.taken) >>> 0, readableCalls);
    let stay = 0;
    let n = 0;
    let particles = 0;
    for (let k = 0; k < known + fresh; k++) {
      const call = k < known ? live[k] : (calls - fresh + k - known) >>> 0;
      if (((calls - call) >>> 0) > readableCalls) continue; // written over
      const c = (call & (callRows - 1)) * GPU_CALL_WORDS;
      if (floats[c + GPU_CALL.END_F] <= now || bits[c + GPU_CALL.EPOCH_GEN] !== epochGen) continue;
      live[stay++] = call;
      if (floats[c + GPU_CALL.MIN_X_F] > view[2] || floats[c + GPU_CALL.MAX_X_F] < view[0]) continue;
      if (floats[c + GPU_CALL.MIN_Y_F] > view[3] || floats[c + GPU_CALL.MAX_Y_F] < view[1]) continue;
      seen[n++] = call;
      growBox(box, floats, c);
      particles += bits[c + GPU_CALL.COUNT];
    }
    this.taken = calls;
    this._liveCount = stay;
    this._seenCount = n;
    this.left = Math.max(0, particles - capacity);
    return n;
  }

  /** Whether a call in view has a light (an emit's lightRadius). */
  lit() {
    const { callRows, recipeBits } = this.ring;
    for (let k = 0; k < this._seenCount; k++) {
      if (recipeBits[(this._seen[k] & (callRows - 1)) * GPU_RECIPE_WORDS + GPU_RECIPE.TINT_MAX] >= 0x1000000) return true;
    }
    return false;
  }

  /** The words of the first `n` calls of `_seen`, less the `left` oldest particles. */
  _list(n) {
    this.changedFrom = -1;
    const count = this._listCalls(n);
    if (this.changedFrom < 0) this.changedFrom = count;
    this.count = count;
    const max = this.words.length;
    if (count > max) {
      // N-658: a call's count read larger than `_look` summed it (the writer came round to it in between): the words past
      // the end were not written, and the next list is written whole.
      this.count = max;
      if (this.changedFrom > max) this.changedFrom = max;
      this._listedCount = 0;
    }
  }

  /**
   * _list's calls, into `_listed` and, from the first that is not the last frame's on (`changedFrom`; left as it is when all are),
   * `words`; how many words the list has. Nothing after the loop, which V8 may compile before that has run once: it left the
   * code there in every frame the list held, until the function had code of its own (N-738).
   */
  _listCalls(n) {
    const { callRows, callBits: bits } = this.ring;
    const seen = this._seen;
    const listed = this._listed;
    const listedFrom = this._listedFrom;
    const words = this.words;
    const before = this._listedCount;
    this._listedCount = 0;
    let skip = this.left;
    let out = 0;
    let count = 0;
    let same = true;
    for (let k = 0; k < n; k++) {
      const call = seen[k];
      const row = call & (callRows - 1);
      const end = bits[row * GPU_CALL_WORDS + GPU_CALL.COUNT];
      if (skip >= end) {
        skip -= end;
        continue;
      }
      const from = skip;
      skip = 0;
      if (same && (out >= before || listed[out] !== call || listedFrom[out] !== from)) {
        same = false;
        this.changedFrom = count;
      }
      if (same) {
        count += end - from;
      } else {
        listed[out] = call;
        listedFrom[out] = from;
        count = writeWords(words, count, row, from, end);
      }
      this._listedCount = ++out;
    }
    return count;
  }
}

// A GPU particle ring's calls as its renderer reads them (gpuParticleLayout.js): each frame, the list of the particles to
// draw, a word each, from the calls that have not ended and can be in view. The vertex stage costs a particle a few ns
// whether it shows or not, and the calls that ended lie all over the ring between those that have not, so the list takes
// what counts out of it. What the list had in the last frame, from its start on, is not written or sent again: a layer
// that holds its particles costs a look at each call.

import { GPU_CALL, GPU_CALL_WORDS, GPU_WORD_INDEX_BITS } from '../util/gpuParticleLayout.js';

export class RingCalls {
  /** @param {object} ring one of GpuParticles' rings */
  constructor(ring) {
    this.ring = ring;
    /** The particles to draw, oldest first: each its call's row over its index in the call. */
    this.words = new Uint32Array(ring.capacity);
    this.count = 0;
    /** The words from here on are new in this frame's list. */
    this.changedFrom = 0;
    /** Particles that should be in the list and did not fit, the oldest ones. */
    this.left = 0;
    /** Calls read so far, an absolute count. */
    this.taken = 0;
    /** The calls that have not ended, oldest first: absolute counts. */
    this._live = new Uint32Array(ring.callRows);
    this._liveCount = 0;
    /** Those of them in view this frame. */
    this._seen = new Uint32Array(ring.callRows);
    /** The calls in the list, and the first particle of each that is. */
    this._listed = new Uint32Array(ring.callRows);
    this._listedFrom = new Uint32Array(ring.callRows);
    this._listedCount = 0;
  }

  /**
   * This frame's list, into `words`, `count`, `changedFrom` and `left`.
   * @param {number} calls the calls published, an absolute count
   * @param {Float64Array} clock clock[0]: sim ms
   * @param {Float32Array} view min x, min y, max x, max y of the world in view
   * @param {number} epochGen the ring's: the writer moves the epoch once all that was on it has ended
   */
  list(calls, clock, view, epochGen) {
    this._list(this._look(calls, clock, view, epochGen));
  }

  /** The calls that have not ended into `_live`, those in view into `_seen`; how many these are. */
  _look(calls, clock, view, epochGen) {
    const { callRows, readableCalls, epoch, capacity, calls: floats, callBits: bits } = this.ring;
    const live = this._live;
    const seen = this._seen;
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
      particles += bits[c + GPU_CALL.COUNT];
    }
    this.taken = calls;
    this._liveCount = stay;
    this.left = Math.max(0, particles - capacity);
    return n;
  }

  /** The words of the first `n` calls of `_seen`, less the `left` oldest particles. */
  _list(n) {
    const { callRows, callBits: bits } = this.ring;
    const seen = this._seen;
    const listed = this._listed;
    const listedFrom = this._listedFrom;
    const words = this.words;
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
      if (same && (out >= this._listedCount || listed[out] !== call || listedFrom[out] !== from)) {
        same = false;
        this.changedFrom = count;
      }
      if (same) {
        count += end - from;
      } else {
        listed[out] = call;
        listedFrom[out] = from;
        const high = row << GPU_WORD_INDEX_BITS;
        for (let i = from; i < end; i++) words[count++] = high | i;
      }
      out++;
    }
    if (same) this.changedFrom = count;
    this._listedCount = out;
    this.count = count;
  }
}

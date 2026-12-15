// DX-GPUDECALS step 0: what the design's landing draw would be fed in a scene, counted from the GPU particle rings as the
// scene leaves them (the layout in src/util/gpuParticleLayout.js). Nothing here runs per frame of the engine and nothing
// is added to it: a reader of rings (the main thread's GpuParticles.layers, in the page; any ring in Node), as the particle
// worker's own reader of them is (src/workers/gpuDecalStamps.js), and the same closed form for where and when a particle
// lands (gpuParticleLanding.js, which the shaders' landing agrees with). Browser and Node both load this file; the page's
// driver and the self-check are gpuDecalCounts.mjs.
//
// What it counts, a frame of sim time (GPU_FRAME_MS) at a time, the design's way (GPU_DECALS_PLAN.md design 6):
//   candidates     the particles of the live STAY calls (stayOnTheFloor, not despawn): every one of them is a vertex of the
//                  landing draw, k x k times, from the frame its call is read until its last particle has landed and a frame
//                  more (the design's END_F, in place of today's, which is that plus 16 frames of hold)
//   candidatesLandingOnward   the same with a call listed only from its first landing on: the lever of the design's risks
//                  (a lower bound on a call's first landing), here with the true first landing, the best that bound can do
//   candidatesToday           the same with today's END_F, hold and all: what the renderer lists now for these calls
//   quadrants      candidates x k x k, k being 2 for a stamp up to a tile wide and more for a bigger one (the call's largest)
//   stayCalls      live STAY calls
//   landings       particles whose landing falls in the frame (the stamps the landing draw lets through)
//   freshParticles the particles of STAY calls first read in the frame: the points of the landing table's pass
//   tiles          each call's box (its MIN/MAX in the call row, as the renderer would claim it) grown by the call's largest
//                  stamp; the tiles that boxes take, first claimed in which frame; and the tiles something really lands on
//
// A frame is a frame of the sim clock (16.67 ms), which is the screen's at 60 Hz and the time scale's otherwise.

import { GPU_LANDING, GPU_LANDING_FIELDS, gpuParticleLandings } from '../../src/util/gpuParticleLanding.js';
import {
  GPU_CALL,
  GPU_CALL_WORDS,
  GPU_FLAG,
  GPU_FLOOR,
  GPU_FRAME_MS,
  GPU_REC,
  GPU_RECIPE,
  GPU_RECIPE_WORDS,
  GPU_RECORD_FLOATS,
  GPU_RING,
} from '../../src/util/gpuParticleLayout.js';
import { GPU_RECORDS_MOST, gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import { PARTICLE_EASE_SHIFT, applyParticleEase } from '../../src/util/particleTween.js';

const PARTICLES_A_CALL = 4096;
const REC = new Float32Array(GPU_RECORDS_MOST * GPU_RECORD_FLOATS);
const REC_BITS = new Uint32Array(REC.buffer);
const LANDINGS = new Float64Array(GPU_RECORDS_MOST * GPU_LANDING_FIELDS);

/** One call's particles that land: when (sim ms), where, and the half size their stamp covers (world px). */
const LAND_AT = new Float64Array(PARTICLES_A_CALL);
const LAND_X = new Float64Array(PARTICLES_A_CALL);
const LAND_Y = new Float64Array(PARTICLES_A_CALL);
const LAND_EX = new Float64Array(PARTICLES_A_CALL);
const LAND_EY = new Float64Array(PARTICLES_A_CALL);

/** REC's number `from` to `to` by the ease, at `progress`: gpuDecalStamps.js's overLife. */
function overLife(b, from, to, ease, progress) {
  const start = REC[b + from];
  const end = REC[b + to];
  return end === start ? start : start + (end - start) * applyParticleEase(progress, ease & 15);
}

/** A growable series of numbers indexed by frame. */
class Series {
  constructor() {
    this.values = new Float64Array(1024);
  }

  /** Room for index `frame`. */
  _room(frame) {
    if (frame < this.values.length) return;
    let size = this.values.length;
    while (size <= frame) size *= 2;
    const grown = new Float64Array(size);
    grown.set(this.values);
    this.values = grown;
  }

  /** value at one frame */
  add(frame, value) {
    this._room(frame);
    this.values[frame] += value;
  }

  /** `value` for the frames from `first` to `last` (Infinity: for good), as differences that `running` sums. */
  addSpan(first, last, value) {
    this._room(first);
    this.values[first] += value;
    if (last !== Infinity) {
      this._room(last + 1);
      this.values[last + 1] -= value;
    }
  }

  /** The values of frames `from` to `to` (inclusive), the differences summed from frame 0. */
  running(from, to) {
    const out = new Float64Array(Math.max(0, to - from + 1));
    let sum = 0;
    for (let f = 0; f <= to; f++) {
      sum += f < this.values.length ? this.values[f] : 0;
      if (f >= from) out[f - from] = sum;
    }
    return out;
  }

  /** The values of frames `from` to `to` (inclusive) as they are. */
  plain(from, to) {
    const out = new Float64Array(Math.max(0, to - from + 1));
    for (let f = from; f <= to; f++) out[f - from] = f < this.values.length ? this.values[f] : 0;
    return out;
  }
}

/** mean, p50, p99 and most of a series, and how many of its frames are over 0. */
export function describe(values) {
  const n = values.length;
  if (n === 0) return { frames: 0, mean: 0, p50: 0, p99: 0, most: 0, framesOver0: 0 };
  const sorted = Float64Array.from(values).sort();
  let sum = 0;
  let over = 0;
  for (let k = 0; k < n; k++) {
    sum += values[k];
    if (values[k] > 0) over++;
  }
  return {
    frames: n,
    mean: sum / n,
    p50: sorted[Math.floor(0.5 * (n - 1))],
    p99: sorted[Math.floor(0.99 * (n - 1))],
    most: sorted[n - 1],
    framesOver0: over,
  };
}

export class DecalCounter {
  /**
   * @param {object} o
   * @param {number} o.tileSize world px a decal tile (config.particle.decalsTileSize)
   * @param {number} o.worldWidth
   * @param {number} o.worldHeight
   * @param {number} o.startMs the sim clock when counting starts: frame 0
   * @param {(id: number) => ({ w: number, h: number } | null) | null} [o.textureSize] a decal texture id's picture, texels
   *   (a world px each at scale 1); null for the fallback
   * @param {number} [o.fallbackStampPx] the size of a stamp whose texture's size is not known
   * @param {number} [o.frameMs]
   * @param {boolean} [o.keepCalls] keep a record of each call read, in `kept` (the self-check recounts from them)
   */
  constructor(o) {
    this.tileSize = o.tileSize;
    this.tilesX = Math.max(1, Math.ceil(o.worldWidth / o.tileSize));
    this.tilesY = Math.max(1, Math.ceil(o.worldHeight / o.tileSize));
    this.totalTiles = this.tilesX * this.tilesY;
    this.frameMs = o.frameMs ?? GPU_FRAME_MS;
    this.base = Math.floor(o.startMs / this.frameMs);
    this.textureSize = o.textureSize ?? null;
    this.fallbackStampPx = o.fallbackStampPx ?? 32;
    /** @type {null | object[]} */
    this.kept = o.keepCalls ? [] : null;

    this.candidates = new Series();
    this.candidatesLandingOnward = new Series();
    this.candidatesToday = new Series();
    this.quadrants = new Series();
    this.stayCalls = new Series();
    this.landings = new Series();
    this.freshParticles = new Series();
    this.freshCalls = new Series();

    /** The frame each tile was first taken by a call's box, and first landed on; MAX: never. -1: before the count started. */
    this.boxFirst = new Int32Array(this.totalTiles).fill(0x7fffffff);
    this.landedFirst = new Int32Array(this.totalTiles).fill(0x7fffffff);

    /** Per ring: the next call to read (an absolute count), or -1 before the first look. */
    this._rings = new Map();
    /** Calls and particles by what they are, as read. */
    this.calls = {
      stay: 0, particles: 0, particlesMost: 0, landing: 0, noLanding: 0, endless: 0, endedBeforeRead: 0, otherEpoch: 0,
      lapped: 0, missed: 0, texturesUnknown: 0, firstLandingDelayMs: 0, firstLandingDelayMostMs: 0, spanMs: 0,
      boxTiles: 0, boxTilesMost: 0, stampMost: 0, kSquared: 0,
    };
    /** The counter's own time a poll takes, ms. */
    this.pollMs = 0;
    this.pollMsMost = 0;
    this.polls = 0;
  }

  _frame(ms) {
    return Math.floor(ms / this.frameMs) - this.base;
  }

  /**
   * One look at the rings: every STAY call published since the last look is counted, for at most `budgetMs` of this
   * thread's time (a mega blast is 230 000 particles, 60 ms of counting in Node; the calls left wait for the next look, and the
   * ring holds them meanwhile).
   * @param {Array<null | { rings: object[] }>} layers GpuParticles.layers
   * @param {number} nowMs the sim clock
   * @param {number} [budgetMs] Infinity: all of them
   * @returns {boolean} whether none is left unread
   */
  poll(layers, nowMs, budgetMs = Infinity) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const stopAt = t0 + budgetMs;
    let done = true;
    for (let l = 0; l < layers.length && done; l++) {
      const layer = layers[l];
      if (!layer) continue;
      for (let r = 0; r < layer.rings.length && done; r++) done = this._pollRing(layer.rings[r], nowMs, stopAt);
    }
    const spent = (typeof performance !== 'undefined' ? performance.now() : 0) - t0;
    this.pollMs += spent;
    if (spent > this.pollMsMost) this.pollMsMost = spent;
    this.polls++;
    return done;
  }

  _pollRing(ring, nowMs, stopAt) {
    const { header, readableCalls } = ring;
    const calls = Atomics.load(header, GPU_RING.CALLS) >>> 0;
    let next = this._rings.get(ring);
    if (next === undefined) next = (calls - Math.min(calls, readableCalls)) >>> 0; // the rows the ring still holds
    if (((calls - next) >>> 0) > readableCalls) {
      this.calls.missed += ((calls - next) >>> 0) - readableCalls;
      next = (calls - readableCalls) >>> 0;
    }
    for (; next !== calls; next = (next + 1) >>> 0) {
      if (stopAt !== Infinity && performance.now() > stopAt) {
        this._rings.set(ring, next);
        return false;
      }
      this._read(ring, next, nowMs);
    }
    this._rings.set(ring, calls);
    return true;
  }

  /** The call `call` of `ring`, counted if it is a STAY call that is not over. */
  _read(ring, call, nowMs) {
    const { callRows, recipeBits, recipes, calls: floats, callBits: bits, epoch, header } = ring;
    const row = call & (callRows - 1);
    const b = row * GPU_RECIPE_WORDS;
    const c = row * GPU_CALL_WORDS;
    const floor = recipeBits[b + GPU_RECIPE.FLOOR];
    if ((floor & GPU_FLOOR.STAY) === 0 || (floor & GPU_FLOOR.DESPAWN) !== 0) return;
    if (bits[c + GPU_CALL.EPOCH_GEN] !== Atomics.load(header, GPU_RING.EPOCH_GEN)) {
      this.calls.otherEpoch++; // the writer moved the epoch: every call before it has ended
      return;
    }
    const at = epoch[0];
    const todayEnd = at + floats[c + GPU_CALL.END_F];
    if (todayEnd <= nowMs - this.frameMs) {
      this.calls.endedBeforeRead++;
      return;
    }
    const n = bits[c + GPU_CALL.COUNT];
    const born = at + recipes[b + GPU_RECIPE.BIRTH_F];
    const boxMinX = floats[c + GPU_CALL.MIN_X_F];
    const boxMinY = floats[c + GPU_CALL.MIN_Y_F];
    const boxMaxX = floats[c + GPU_CALL.MAX_X_F];
    const boxMaxY = floats[c + GPU_CALL.MAX_Y_F];

    // Each particle: where and when it lands, and the stamp it leaves.
    let landing = 0;
    let goneLast = -Infinity;
    let unknownTextures = 0;
    for (let from = 0; from < n; from += GPU_RECORDS_MOST) {
      const take = Math.min(GPU_RECORDS_MOST, n - from);
      gpuParticleRecords(ring, row, from, take, REC, REC_BITS, 0);
      gpuParticleLandings(REC, REC_BITS, take, LANDINGS);
      for (let k = 0; k < take; k++) {
        const o = k * GPU_RECORD_FLOATS;
        const age = LANDINGS[k * GPU_LANDING_FIELDS + GPU_LANDING.AGE];
        if (age === Infinity) {
          const life = REC[o + GPU_REC.LIFE];
          const gone = life < 65504 ? at + REC[o + GPU_REC.BIRTH] + life : Infinity; // a life past a half float is endless
          if (gone > goneLast) goneLast = gone;
          continue;
        }
        const lands = at + REC[o + GPU_REC.BIRTH] + age;
        if (lands + this.frameMs > goneLast) goneLast = lands + this.frameMs;
        // The stamp as it looks when it lands (gpuDecalStamps.js _wait): its picture, scale and turn.
        const eases = REC_BITS[o + GPU_REC.EASES_T];
        const progress = age / REC[o + GPU_REC.LIFE];
        const scaleX = overLife(o, GPU_REC.SCALE_X_FROM, GPU_REC.SCALE_X_TO, eases >>> PARTICLE_EASE_SHIFT.SCALEX, progress);
        const scaleY = overLife(o, GPU_REC.SCALE_Y_FROM, GPU_REC.SCALE_Y_TO, eases >>> PARTICLE_EASE_SHIFT.SCALEY, progress);
        const spin = overLife(o, GPU_REC.SPIN_FROM, GPU_REC.SPIN_TO, eases >>> PARTICLE_EASE_SHIFT.ANGULAR_VELOCITY, progress);
        const turn = overLife(o, GPU_REC.ROT_FROM, GPU_REC.ROT_TO, eases >>> PARTICLE_EASE_SHIFT.ROT, progress) + spin * age;
        const frames = ((eases & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT) + 1;
        const frame = frames === 1 ? 0 : Math.min(Math.floor(progress * frames), frames - 1);
        const pair = REC_BITS[o + GPU_REC.TEX01_T + (frame >> 1)];
        const id = (frame & 1) !== 0 ? pair >>> 16 : pair & 0xffff;
        const size = this.textureSize === null ? null : this.textureSize(id);
        if (size === null) unknownTextures++;
        const halfW = Math.abs((size === null ? this.fallbackStampPx : size.w) * scaleX) / 2;
        const halfH = Math.abs((size === null ? this.fallbackStampPx : size.h) * scaleY) / 2;
        const cos = Math.abs(Math.cos(turn));
        const sin = Math.abs(Math.sin(turn));
        LAND_AT[landing] = lands;
        LAND_X[landing] = LANDINGS[k * GPU_LANDING_FIELDS + GPU_LANDING.X];
        LAND_Y[landing] = LANDINGS[k * GPU_LANDING_FIELDS + GPU_LANDING.Y];
        LAND_EX[landing] = cos * halfW + sin * halfH;
        LAND_EY[landing] = sin * halfW + cos * halfH;
        landing++;
      }
    }
    // The writer came round to this row while it was read: it holds parts of two calls, and is the renderer's to skip too.
    if (((Atomics.load(header, GPU_RING.CALLS) - call) >>> 0) > ring.readableCalls) {
      this.calls.lapped++;
      return;
    }

    // What the call is, counted.
    let firstLands = Infinity;
    let lastLands = -Infinity;
    let stampMost = 0; // the widest picture the call stamps, world px
    let halfMostX = 0;
    let halfMostY = 0;
    for (let k = 0; k < landing; k++) {
      if (LAND_AT[k] < firstLands) firstLands = LAND_AT[k];
      if (LAND_AT[k] > lastLands) lastLands = LAND_AT[k];
      if (LAND_EX[k] > halfMostX) halfMostX = LAND_EX[k];
      if (LAND_EY[k] > halfMostY) halfMostY = LAND_EY[k];
    }
    stampMost = 2 * Math.max(halfMostX, halfMostY);
    const k2 = stampMost <= this.tileSize ? 4 : (Math.ceil(stampMost / this.tileSize) + 1) ** 2;
    // Listed from the frame it is read (when it was written, give or take the main frame it waits for) to the frame after
    // its last landing, or its last particle's death in the air.
    const end = Math.min(todayEnd, goneLast);
    const first = this._frame(born);
    const live = Math.max(first, 0);
    const last = end === Infinity ? Infinity : Math.max(this._frame(end), live);
    this.candidates.addSpan(live, last, n);
    this.stayCalls.addSpan(live, last, 1);
    this.quadrants.addSpan(live, last, n * k2);
    this.candidatesToday.addSpan(live, todayEnd === Infinity ? Infinity : Math.max(this._frame(todayEnd), live), n);
    if (landing > 0) this.candidatesLandingOnward.addSpan(Math.max(live, this._frame(firstLands)), last, n);
    // Read in this frame, so the landing table's pass has its particles as points; none for a call that began before the count.
    if (first >= 0) {
      this.freshParticles.add(first, n);
      this.freshCalls.add(first, 1);
    }
    // Landings, and the tiles they leave a stamp on.
    for (let k = 0; k < landing; k++) {
      const frame = this._frame(LAND_AT[k]);
      if (frame >= 0) this.landings.add(frame, 1);
      this._markLanded(LAND_X[k], LAND_Y[k], LAND_EX[k], LAND_EY[k], frame);
    }
    // The tiles the box takes, grown by the stamp.
    const taken = this._markBox(boxMinX - halfMostX, boxMinY - halfMostY, boxMaxX + halfMostX, boxMaxY + halfMostY, Math.max(first, -1));

    if (this.kept !== null) {
      this.kept.push({
        n, landing, born, todayEnd, end, firstLands, lastLands, k2, halfMostX, halfMostY, first, live, last,
        box: [boxMinX, boxMinY, boxMaxX, boxMaxY],
      });
    }
    const s = this.calls;
    s.stay++;
    s.particles += n;
    if (n > s.particlesMost) s.particlesMost = n;
    if (landing > 0) {
      s.landing++;
      const delay = firstLands - born;
      s.firstLandingDelayMs += delay;
      if (delay > s.firstLandingDelayMostMs) s.firstLandingDelayMostMs = delay;
      s.spanMs += lastLands - firstLands;
    } else {
      s.noLanding++;
    }
    if (last === Infinity) s.endless++;
    s.texturesUnknown += unknownTextures;
    s.boxTiles += taken;
    if (taken > s.boxTilesMost) s.boxTilesMost = taken;
    if (stampMost > s.stampMost) s.stampMost = stampMost;
    s.kSquared += k2;
  }

  /** Tiles of the box (world px) taken, first claimed in `frame`; how many tiles the box holds. */
  _markBox(minX, minY, maxX, maxY, frame) {
    const size = this.tileSize;
    const x0 = Math.max(0, Math.floor(minX / size));
    const y0 = Math.max(0, Math.floor(minY / size));
    const x1 = Math.min(this.tilesX - 1, Math.floor(maxX / size));
    const y1 = Math.min(this.tilesY - 1, Math.floor(maxY / size));
    let tiles = 0;
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const t = tx + ty * this.tilesX;
        if (frame < this.boxFirst[t]) this.boxFirst[t] = frame;
        tiles++;
      }
    }
    return tiles;
  }

  _markLanded(x, y, halfX, halfY, frame) {
    const size = this.tileSize;
    const x0 = Math.max(0, Math.floor((x - halfX) / size));
    const y0 = Math.max(0, Math.floor((y - halfY) / size));
    const x1 = Math.min(this.tilesX - 1, Math.floor((x + halfX) / size));
    const y1 = Math.min(this.tilesY - 1, Math.floor((y + halfY) / size));
    const at = Math.max(frame, -1);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const t = tx + ty * this.tilesX;
        if (at < this.landedFirst[t]) this.landedFirst[t] = at;
      }
    }
  }

  /** Per frame, from the first frame whose time is `fromMs` to the last before `toMs`: how many tiles were first taken. */
  _firstTaken(first, from, to) {
    const out = new Float64Array(Math.max(0, to - from + 1));
    for (let t = 0; t < this.totalTiles; t++) {
      const f = first[t];
      if (f >= from && f <= to) out[f - from]++;
    }
    return out;
  }

  _claimedBy(first, frame) {
    let n = 0;
    for (let t = 0; t < this.totalTiles; t++) if (first[t] <= frame) n++;
    return n;
  }

  /**
   * The counts over the frames from `fromMs` to `toMs` of the sim clock.
   * @param {number} fromMs
   * @param {number} toMs
   * @returns {object} plain numbers
   */
  summary(fromMs, toMs) {
    const from = Math.max(0, this._frame(fromMs));
    const to = Math.max(from, this._frame(toMs) - 1); // the last whole frame: a call read after `toMs` is not in it
    const calls = this.calls;
    const frames = to - from + 1;
    const seconds = (frames * this.frameMs) / 1000;
    const run = this.landings.plain(from, to);
    const candidates = describe(this.candidates.running(from, to));
    const landings = describe(run);
    const fresh = describe(this.freshParticles.plain(from, to));
    const stay = describe(this.stayCalls.running(from, to));
    const quadrants = describe(this.quadrants.running(from, to));
    const takenBox = describe(this._firstTaken(this.boxFirst, from, to));
    const takenLanded = describe(this._firstTaken(this.landedFirst, from, to));
    let landedNotBoxed = 0;
    let boxedNotLanded = 0;
    let boxedAtAll = 0;
    let landedAtAll = 0;
    for (let t = 0; t < this.totalTiles; t++) {
      const boxed = this.boxFirst[t] !== 0x7fffffff;
      const landed = this.landedFirst[t] !== 0x7fffffff;
      if (boxed) boxedAtAll++;
      if (landed) landedAtAll++;
      if (landed && !boxed) landedNotBoxed++;
      if (boxed && !landed) boxedNotLanded++;
    }
    // The first frame the most tiles were taken in, anywhere since the count began.
    let mostEver = 0;
    let mostEverFrame = -1;
    const taken = this._firstTaken(this.boxFirst, 0, this.boxFirst.reduce((a, v) => (v !== 0x7fffffff && v > a ? v : a), 0));
    for (let f = 0; f < taken.length; f++) {
      if (taken[f] > mostEver) {
        mostEver = taken[f];
        mostEverFrame = f;
      }
    }
    const stayCalls = calls.stay;
    return {
      window: { frames, seconds, fromFrame: from, toFrame: to },
      candidates,
      candidatesLandingOnward: describe(this.candidatesLandingOnward.running(from, to)),
      candidatesToday: describe(this.candidatesToday.running(from, to)),
      quadrants,
      stayCalls: stay,
      landings: { ...landings, perSecond: landings.mean / (this.frameMs / 1000) },
      freshParticles: fresh,
      freshCalls: describe(this.freshCalls.plain(from, to)),
      tiles: {
        world: this.totalTiles,
        tileSize: this.tileSize,
        boxTilesTakenByTheEnd: boxedAtAll,
        landedOnByTheEnd: landedAtAll,
        boxedNothingLandedOn: boxedNotLanded,
        boxedNothingLandedOnShare: boxedAtAll > 0 ? boxedNotLanded / boxedAtAll : 0,
        landedOnOutsideAnyBox: landedNotBoxed,
        boxTilesTakenBeforeTheWindow: this._claimedBy(this.boxFirst, from - 1),
        newBoxTilesAFrame: takenBox,
        newLandedTilesAFrame: takenLanded,
        mostNewBoxTilesInAFrameSinceTheStart: mostEver,
        thatFrameWasAtSeconds: mostEverFrame >= 0 ? (mostEverFrame * this.frameMs) / 1000 : 0,
        boxTilesACall: stayCalls > 0 ? calls.boxTiles / stayCalls : 0,
        boxTilesACallMost: calls.boxTilesMost,
      },
      calls: {
        stayCallsRead: stayCalls,
        particlesACall: stayCalls > 0 ? calls.particles / stayCalls : 0,
        particlesACallMost: calls.particlesMost,
        withALanding: calls.landing,
        withNoLanding: calls.noLanding,
        endless: calls.endless,
        meanKSquared: stayCalls > 0 ? calls.kSquared / stayCalls : 0,
        widestStampPx: calls.stampMost,
        firstLandingAfterMs: calls.landing > 0 ? calls.firstLandingDelayMs / calls.landing : 0,
        firstLandingAfterMostMs: calls.firstLandingDelayMostMs,
        landingSpanMs: calls.landing > 0 ? calls.spanMs / calls.landing : 0,
        endedBeforeRead: calls.endedBeforeRead,
        otherEpoch: calls.otherEpoch,
        lapped: calls.lapped,
        missed: calls.missed,
        stampsOfUnknownTexture: calls.texturesUnknown,
      },
      counter: { polls: this.polls, pollMsTotal: this.pollMs, pollMsMost: this.pollMsMost },
    };
  }
}

// The decals GPU particles leave where they land (emit's stayOnTheFloor). Nothing reads a GPU particle back: the
// renderer works it out every frame from its call's recipe and holds it still for GPU_STAMP_HOLD_FRAMES once it has
// landed. So the particle worker works out the same particle from the same recipe, once, as soon as the call is
// published: when and where it lands and how it looks by then. That waits for its time (waitingStamps.js), and the
// kernel that stamps the CPU particles that land stamps it, into the tiles that saves and Decal.getColor read.
//
// A burst publishes its calls in one tick and starts landing a fifth of a second later, so it is drawn over the next
// ticks. A particle that lands before its turn is stamped when the turn comes: late, and as it landed.

import { Time } from '../core/timeScale.js';
import { GPU_LANDING, GPU_LANDING_FIELDS, gpuParticleLandings } from '../util/gpuParticleLanding.js';
import {
  GPU_CALL,
  GPU_CALL_WORDS,
  GPU_FLAG,
  GPU_FLOOR,
  GPU_REC,
  GPU_RECIPE,
  GPU_RECIPE_WORDS,
  GPU_RECORD_FLOATS,
  GPU_RING,
} from '../util/gpuParticleLayout.js';
import { GPU_RECORDS_MOST, gpuParticleRecords } from '../util/gpuParticleRecord.js';
import { PARTICLE_EASE_SHIFT, applyParticleEase, lerpRgb } from '../util/particleTween.js';
import { STAMP_TICK_MS, WAITING, WaitingStamps } from './waitingStamps.js';

/**
 * What a tick draws: the particles that were behind, over this many ticks, between these two numbers. The most is a
 * burst's: 300 people of LPC Blast (229 000 particles) are drawn in 19 ticks, and 0.02 % of them too late for the
 * frames the shader holds them still. At 8 192 a tick, 2 % are.
 */
const DRAW_TICKS = 8;
const LEAST_DRAWN = 1024;
const MOST_DRAWN = 12288;

/** The particles drawn together, their numbers (GPU_REC) and their landings. */
const BATCH = GPU_RECORDS_MOST;
const REC = new Float32Array(BATCH * GPU_RECORD_FLOATS);
const REC_BITS = new Uint32Array(REC.buffer);
const LANDINGS = new Float64Array(BATCH * GPU_LANDING_FIELDS);

// Doubles on their way between functions: typed arrays, as TurboFan boxes one passed to a call it does not inline.
const NOW = new Float64Array(1);
const EPOCH = new Float64Array(1);
/** How far through its life the particle is as it lands, and the number overLife works out. */
const PROGRESS = new Float64Array(1);
const VALUE = new Float64Array(1);

/** The last tick a stamp can wait for: 103 days of sim time, and still a small integer to V8. */
const LAST_TICK = 2 ** 30 - 1;

/** A number that may change over the particle's life, as it lands: REC[from] to REC[to] by `ease`, into VALUE[0]. */
function overLife(from, to, ease) {
  const start = REC[from];
  const end = REC[to];
  VALUE[0] = end === start ? start : start + (end - start) * applyParticleEase(PROGRESS[0], ease & 15);
}

/** One writer's ring of one GPU layer, and how far its particles have been drawn. */
class RingReader {
  constructor(ring) {
    this.ring = ring;
    /** The call to read next (an absolute count), and the first of its particles not drawn yet. */
    this.call = 0;
    this.index = 0;
  }

  /** How many particles were published and not read. */
  behind() {
    const { header, callRows, readableCalls, callBits } = this.ring;
    const calls = Atomics.load(header, GPU_RING.CALLS) >>> 0;
    if (calls === this.call) return 0;
    if (((calls - this.call) >>> 0) > readableCalls) {
      // The writer has come round to these: the renderer has not got them any more either.
      this.call = (calls - readableCalls) >>> 0;
      this.index = 0;
    }
    const first = callBits[(this.call & (callRows - 1)) * GPU_CALL_WORDS + GPU_CALL.FIRST];
    return ((Atomics.load(header, GPU_RING.PUBLISHED) - first) >>> 0) - this.index;
  }

  /**
   * The numbers of the next particles that stay where they land, into REC, at most `most` of them and all on one epoch
   * (EPOCH[0]); how many. 0: there are no more.
   */
  draw(most) {
    const { header, epoch, callRows, readableCalls, callBits, recipeBits } = this.ring;
    const calls = Atomics.load(header, GPU_RING.CALLS) >>> 0;
    const from = this.call;
    let epochGen = 0;
    let n = 0;
    while (n < most && this.call !== calls) {
      const row = this.call & (callRows - 1);
      const c = row * GPU_CALL_WORDS;
      const floor = recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE.FLOOR];
      if ((floor & GPU_FLOOR.STAY) !== 0 && (floor & GPU_FLOOR.DESPAWN) === 0) {
        if (n > 0 && callBits[c + GPU_CALL.EPOCH_GEN] !== epochGen) break;
        epochGen = callBits[c + GPU_CALL.EPOCH_GEN];
        const count = callBits[c + GPU_CALL.COUNT];
        const taken = Math.min(count - this.index, most - n);
        gpuParticleRecords(this.ring, row, this.index, taken, REC, REC_BITS, n * GPU_RECORD_FLOATS);
        this.index += taken;
        n += taken;
        if (this.index < count) break;
      }
      this.call = (this.call + 1) >>> 0;
      this.index = 0;
    }
    // The writer came round while they were read: they may be parts of two calls.
    if (((Atomics.load(header, GPU_RING.CALLS) - from) >>> 0) > readableCalls) REC.fill(0, 0, n * GPU_RECORD_FLOATS);
    // The writer moves the epoch once all that was on it has ended: those landed, whenever it was.
    EPOCH[0] = Atomics.load(header, GPU_RING.EPOCH_GEN) >>> 0 === epochGen ? epoch[0] : -Infinity;
    return n;
  }
}

export class GpuDecalStamps {
  /** @param {object} worker the particle worker, whose decal kernel and textures the stamps take */
  constructor(worker) {
    this.worker = worker;
    this._readers = [];
    this._waiting = new WaitingStamps(0);
    /** Particles drawn a tick until none is behind. */
    this._pace = 0;
    /** The reader a tick starts with, so that no ring waits for another's burst. */
    this._turn = 0;
  }

  /** @param {Array<null | { rings: object[] }>} layers the scene's GPU layers (GpuParticles.layers) */
  bind(layers) {
    const rings = layers.filter(Boolean).flatMap((layer) => layer.rings);
    this._readers = rings.map((ring) => new RingReader(ring));
    this._waiting = new WaitingStamps(rings.reduce((sum, ring) => sum + ring.capacity, 0));
  }

  /** One tick: the new calls' particles drawn, the landed ones' stamps into the kernel's records; how many of these. */
  update() {
    if (this._readers.length === 0 || this.worker._decalWasm === null) return 0;
    Time.readSimNowInto(NOW, 0);
    const tick = Math.floor(NOW[0] / STAMP_TICK_MS) | 0;
    this._waiting.startTick(tick);
    this._drawNew();
    return this._waiting.stampDue(tick, this.worker);
  }

  _drawNew() {
    const readers = this._readers;
    let behind = 0;
    for (let r = 0; r < readers.length; r++) behind += readers[r].behind();
    if (behind === 0) {
      this._pace = 0;
      return;
    }
    this._pace = Math.min(Math.max(this._pace, Math.ceil(behind / DRAW_TICKS), LEAST_DRAWN), MOST_DRAWN);
    let left = Math.min(this._pace, this._waiting.most - this._waiting.count);
    this._turn++;
    for (let r = 0; r < readers.length; r++) {
      const reader = readers[(this._turn + r) % readers.length];
      while (left > 0) {
        const n = reader.draw(Math.min(left, BATCH));
        if (n === 0) break;
        left -= n;
        gpuParticleLandings(REC, REC_BITS, n, LANDINGS);
        this._wait(n);
      }
    }
  }

  /** The stamps of the `n` particles in REC, each as its particle looks when it lands, as the shaders work it out. */
  _wait(n) {
    const waiting = this._waiting;
    for (let k = 0; k < n; k++) {
      const l = k * GPU_LANDING_FIELDS;
      const age = LANDINGS[l + GPU_LANDING.AGE];
      if (age === Infinity) continue; // its life ends in the air
      const b = k * GPU_RECORD_FLOATS;
      const due = Math.ceil((EPOCH[0] + REC[b + GPU_REC.BIRTH] + age) / STAMP_TICK_MS);
      const at = waiting.place(due < LAST_TICK ? due | 0 : LAST_TICK);
      const floats = waiting.floats;
      const words = waiting.words;
      const eases = REC_BITS[b + GPU_REC.EASES_T];
      const progress = age / REC[b + GPU_REC.LIFE];
      PROGRESS[0] = progress;
      floats[at + WAITING.X] = LANDINGS[l + GPU_LANDING.X];
      floats[at + WAITING.Y] = LANDINGS[l + GPU_LANDING.Y];
      overLife(b + GPU_REC.SCALE_X_FROM, b + GPU_REC.SCALE_X_TO, eases >>> PARTICLE_EASE_SHIFT.SCALEX);
      floats[at + WAITING.SCALE_X] = (eases & GPU_FLAG.FLIP_X) !== 0 ? -VALUE[0] : VALUE[0];
      overLife(b + GPU_REC.SCALE_Y_FROM, b + GPU_REC.SCALE_Y_TO, eases >>> PARTICLE_EASE_SHIFT.SCALEY);
      floats[at + WAITING.SCALE_Y] = (eases & GPU_FLAG.FLIP_Y) !== 0 ? -VALUE[0] : VALUE[0];
      overLife(b + GPU_REC.ALPHA_FROM, b + GPU_REC.ALPHA_TO, eases >>> PARTICLE_EASE_SHIFT.ALPHA);
      floats[at + WAITING.ALPHA] = VALUE[0];
      overLife(b + GPU_REC.SPIN_FROM, b + GPU_REC.SPIN_TO, eases >>> PARTICLE_EASE_SHIFT.ANGULAR_VELOCITY);
      const spun = VALUE[0] * age;
      overLife(b + GPU_REC.ROT_FROM, b + GPU_REC.ROT_TO, eases >>> PARTICLE_EASE_SHIFT.ROT);
      floats[at + WAITING.ROTATION] = VALUE[0] + spun;
      const tint = REC_BITS[b + GPU_REC.TINT_FROM_T];
      const tintTo = REC_BITS[b + GPU_REC.TINT_TO_T];
      const landed = tint === tintTo ? tint : lerpRgb(tint, tintTo, applyParticleEase(progress, (eases >>> PARTICLE_EASE_SHIFT.TINT) & 15));
      words[at + WAITING.TINT] = landed | (eases & GPU_FLAG.DECAL_MULTIPLIES);
      const frames = ((eases & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT) + 1;
      const frame = frames === 1 ? 0 : Math.min(Math.floor(progress * frames), frames - 1);
      const pair = REC_BITS[b + GPU_REC.TEX01_T + (frame >> 1)];
      words[at + WAITING.TEXTURE] += (frame & 1) !== 0 ? pair >>> 16 : pair & 0xffff;
    }
  }
}

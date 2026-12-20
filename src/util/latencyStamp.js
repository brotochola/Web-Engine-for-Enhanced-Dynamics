/**
 * E-197: the input-to-screen latency stamp. Nothing measured how many frames lie between an input and the picture that
 * shows it. Main stamps each input (keys, pointer) with its time; each stage copies the newest stamp it consumed into
 * what it publishes (logic: a word of the stamp buffer, once its frame's work is out; physics: the pose slot it writes;
 * pre-render: the render-queue buffer it writes, the newer of the latched pose's and logic's of the frame it draws,
 * N-701: which the logic capture carries, logicCapture.js); Pixi records, the first time it draws a newer stamp, the
 * time since that input (LagMeter), as RENDERER_STATS.INPUT_LAG_*.
 *
 * A stamp is an Int32: tenths of a millisecond since the scene's base (a wall time every thread shares, written once
 * before the workers start), so one atomic store or load carries it. 0 is no stamp. It covers 59 hours.
 *
 * The stamp buffer (LATENCY_STAMP_BYTES): f64 the base (wall ms) at byte 0, i32 the newest input at index
 * STAMP_INPUT, i32 the newest input logic has acted on at STAMP_LOGIC; then (N-684) one f64 per logic worker, the
 * frame clock of its last frame out (logicDone).
 */
import { TIME_ORIGIN } from './frameClock.js';
import { onSceneReset } from './sceneReset.js';

const LATENCY_STAMP_BYTES = 16;
export const STAMP_INPUT = 2;
export const STAMP_LOGIC = 3;

/** Wall ms, the same clock in every thread (each realm's timeOrigin differs). */
export function wallMs() {
  return TIME_ORIGIN + performance.now();
}

/**
 * The scene's stamp buffer, its base the wall time now, and (N-684) a frame clock for each of its `logicWorkers` logic
 * workers: NaN until that worker's first frame is out.
 * @param {number} [logicWorkers]
 */
export function createLatencyStampBuffer(logicWorkers = 0) {
  const n = logicWorkers > 0 ? logicWorkers | 0 : 0;
  const sab = new SharedArrayBuffer(LATENCY_STAMP_BYTES + 8 * n);
  new Float64Array(sab, 0, 1)[0] = wallMs();
  new Float64Array(sab, LATENCY_STAMP_BYTES, n).fill(NaN);
  return sab;
}

/**
 * Views of a stamp buffer, or null. N-684, `logicDone`: logic worker w's [w] is the sim clock (Time.simNowMs) its last
 * frame ran at, written once that frame is out (its ticks have moved what they move and its followers have emitted
 * there, logicWorker.js afterUpdate). The least of them is the clock of the poses logic has finished: pre-render, which
 * reads it before its collect, draws its frame's particles at it (renderQueueLayout.js particleClock), so a particle
 * born in a later logic frame, at a later place, waits for the frame that draws its entity there.
 */
export function bindLatencyStamp(sab) {
  if (!sab || sab.byteLength < LATENCY_STAMP_BYTES) return null;
  return {
    base: new Float64Array(sab, 0, 1)[0],
    i32: new Int32Array(sab, 0, LATENCY_STAMP_BYTES >> 2),
    logicDone: new Float64Array(sab, LATENCY_STAMP_BYTES, (sab.byteLength - LATENCY_STAMP_BYTES) >> 3),
  };
}

/** Now as a stamp (tenths of a ms since the base, at least 1). */
export function stampNow(stamp) {
  const t = Math.round((wallMs() - stamp.base) * 10);
  return t > 0 ? t : 1;
}

let inputStamp = null;

// N-666: the scene ends, and its stamp buffer goes with it.
onSceneReset(() => {
  inputStamp = null;
});

/** Main thread: the scene's stamp buffer that inputs are stamped into (null: none). */
export function bindInputStamp(sab) {
  inputStamp = bindLatencyStamp(sab);
}

/** Main thread: an input arrived. */
export function stampInput() {
  if (inputStamp !== null) Atomics.store(inputStamp.i32, STAMP_INPUT, stampNow(inputStamp));
}

/**
 * Pixi's meter: the time from an input to the first frame that draws a stamp at least that new, over the last
 * LAG_SAMPLES inputs drawn; median and 95th percentile in ms.
 */
export const LAG_SAMPLES = 64;

export class LagMeter {
  constructor() {
    this.samples = new Float64Array(LAG_SAMPLES);
    this.sorted = new Float64Array(LAG_SAMPLES);
    this.count = 0;
    this.next = 0;
    this.seen = 0;
    this.median = NaN;
    this.p95 = NaN;
  }

  /** A frame drew stamp `stamp` at `now` (both in stamp units); a newer stamp than any drawn before is a sample. */
  note(stamp, now) {
    if (!(stamp > this.seen)) return false;
    this.seen = stamp;
    const ms = (now - stamp) / 10;
    if (!(ms >= 0)) return false;
    this.samples[this.next] = ms;
    this.next = (this.next + 1) % LAG_SAMPLES;
    if (this.count < LAG_SAMPLES) this.count++;
    const s = this.sorted.subarray(0, this.count);
    s.set(this.samples.subarray(0, this.count));
    s.sort();
    this.median = s[(this.count - 1) >> 1];
    this.p95 = s[Math.min(this.count - 1, Math.ceil(this.count * 0.95) - 1)];
    return true;
  }
}

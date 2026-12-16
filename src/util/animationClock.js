// DX-GPUANIM (docs/internal/GPU_ANIMATION_PLAN.md): the clock every animation's frame comes from, a sprite's and an Adobe
// Animate clip's. An animation plays from its anchor, two columns of its component (SpriteRenderer, AdobeAnimComponent):
// animationStart (the sim ms it started, 30 bits; its frozen frames when the rate is 0) and animationRate (frames a ms,
// from a sprite's animationSpeed or a clip's frame rate times its playbackRate, rounded to an f16 as the GPU record will
// hold it). Its frame at a time is the frames run since the start, wrapped when it loops, held on its last frame when it
// plays once. Nothing advances per frame: an animation nobody draws costs nothing, and one that ended while out of view
// shows its last frame when it comes back.
//
// The logic side keeps the anchor (spriteRenderer.js startAnimationAt, retimeAnimationAt; adobeAnimComponent.js): a new
// animation restarts it at frame 0 now; a rate change of 1/CLOCK_RESTEP or more re-anchors it so the frame it shows
// stays where it is; a smaller one keeps the old rate, drawn within 1/64 of the asked one; rate 0 freezes it. Pre-render's
// emit only reads it (wasm/preRenderEmit.c clock_units, sprite_frame): keeping the anchor there cost the emit 9 to 14 %.
//
// Every operation here is the kernel's, float for float: the GPU record, the C emit and this module give the same frame
// for the same anchor and time.

import { Time } from '../core/timeScale.js';

/** Clock times are sim ms in 30 bits: the elapsed time of a start wraps safely for 12 days. */
export const CLOCK_MASK = 0x3fffffff;
/**
 * A start up to this many ms ahead of its reader has run nothing. Each thread reads the clock at its own moment: pre-render
 * before the main thread moves it for the frame, a logic worker after, so a start written meanwhile is a main frame ahead.
 * Its age in 30 bits would be 12 days: an attack drew its last frame for one frame before its first.
 */
const CLOCK_AHEAD_MS = 0x10000;
/** A speed change smaller than 1 / CLOCK_RESTEP of the anchor's rate keeps the anchor (no re-anchor, no record write). */
const CLOCK_RESTEP = 64;
/**
 * The fastest clock, units a ms. DX-GPUANIM phase 5: 4, so a .lpc character (whose unit is a millisecond) plays up to 4
 * times its speed; a clock left that fast reaches the kernel's count limit (UNITS_MAX, 2^30) after 3 days of play
 * without a re-anchor (it held 12 at 1). Sprites and Adobe clips count frames, far slower.
 */
export const CLOCK_RATE_MAX = 4;
/**
 * E-673: the same cap as a module const of its own, for clockRateInto. TurboFan folds a module const but reads an exported
 * one through its export cell, a tagged value, and the cap's ternary there boxed every rate it kept (a heap number a
 * call: 13 KB a frame of littleCity's walkers).
 */
const RATE_CAP = 4;
/** animationSpeed's unit, frames per 1/60 s, in frames a ms: the f32 the rate is multiplied from. */
const SPEED_TO_RATE = Math.fround(0.06);
/** An Adobe clip's unit, frames a second, in frames a ms. */
const FPS_TO_RATE = Math.fround(0.001);
/** Past this a float count of frames does not fit a u32 (the kernel clamps the same way). */
const UNITS_MAX = 1073741824;

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
const SIM_NOW = new Float64Array(1);
/** The smallest normal half, 2^-14: a rate below it rounds through toHalf's subnormal path. */
const HALF_MIN_NORMAL = 6.103515625e-5;

/**
 * IEEE 754 half bits of v, rounded to nearest even.
 * @param {number} v
 * @returns {number}
 */
export function toHalf(v) {
  F32[0] = v;
  const x = U32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - e;
    let half = mant >>> shift;
    const rest = mant & ((1 << shift) - 1);
    const mid = 1 << (shift - 1);
    if (rest > mid || (rest === mid && half & 1)) half++;
    return sign | half;
  }
  let half = (e << 10) | (mant >>> 13);
  const rest = mant & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && half & 1)) half++;
  return sign | half;
}

/**
 * The number half bits stand for (every half is exact in a float32).
 * @param {number} h
 * @returns {number}
 */
export function fromHalf(h) {
  const exp = (h >>> 10) & 0x1f;
  if (exp !== 0 && exp !== 0x1f) {
    // N-526: a normal half is the float32 with its exponent rebased and its mantissa moved up (no 2 ** a call).
    U32[0] = ((h & 0x8000) << 16) | ((exp + 112) << 23) | ((h & 0x3ff) << 13);
    return F32[0];
  }
  const sign = h & 0x8000 ? -1 : 1;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  return mant ? NaN : sign * Infinity;
}

/** clockRateInto's answer. */
export const RATE = new Float64Array(1);

/**
 * The clock's rate for `raw` frames a ms, into RATE[0]: at most CLOCK_RATE_MAX, rounded to an f16; 0 (the frame holds)
 * for 0, a negative rate or NaN. Its answer is not returned: a game's update inlines a walker's setAnimationSpeed down to
 * here until TurboFan's budget runs out, and a double returned from the call it leaves out is a new heap number (290 KB/s
 * on each of Predator's logic workers, their largest allocation site).
 * @param {number} raw
 */
export function clockRateInto(raw) {
  const r = Math.fround(raw);
  if (!(r > 0)) {
    RATE[0] = 0;
    return;
  }
  const v = r < RATE_CAP ? r : RATE_CAP;
  if (v < HALF_MIN_NORMAL) {
    RATE[0] = fromHalf(toHalf(v));
    return;
  }
  // N-526: in the half's normal range fromHalf(toHalf(v)) is the float32's mantissa rounded to 10 bits, ties to even (a
  // carry steps the exponent, as toHalf's does), at a fifth of the cost: every walker that sets its speed each tick
  // re-anchors through here.
  F32[0] = v;
  const x = U32[0];
  const rest = x & 0x1fff;
  U32[0] = rest > 0x1000 || (rest === 0x1000 && (x & 0x2000) !== 0) ? x - rest + 0x2000 : x - rest;
  RATE[0] = F32[0];
}

/**
 * clockRateInto's rate, returned: for the paths that run once a play, not once a tick.
 * @param {number} raw
 * @returns {number}
 */
export function clockRateOf(raw) {
  clockRateInto(raw);
  return RATE[0];
}

/**
 * The clock's rate for an animationSpeed (frames per 1/60 s), as clockRateOf rounds it.
 * @param {number} speed
 * @returns {number}
 */
export function clockRate(speed) {
  return clockRateOf(Math.fround(speed) * SPEED_TO_RATE);
}

/**
 * The raw rate (frames a ms, clockRateOf's argument) of an Adobe clip of `fps` frames a second played at `playbackRate`.
 * @param {number} fps
 * @param {number} playbackRate
 * @returns {number}
 */
export function clockRawFps(fps, playbackRate) {
  return Math.fround(Math.fround(Math.fround(fps) * Math.fround(playbackRate)) * FPS_TO_RATE);
}

/**
 * A sim time in ms as the clock counts it: whole ms in 30 bits.
 * @param {number} simMs
 * @returns {number}
 */
export function clockTime(simMs) {
  return (Math.floor(simMs) & CLOCK_MASK) >>> 0;
}

/** Now on the scene's sim clock (Time.simNowMs), as clockTime counts it: the start a new animation takes. */
export function clockNow() {
  Time.readSimNowInto(SIM_NOW, 0);
  return clockTime(SIM_NOW[0]);
}

/**
 * The units (frames) an anchor has run at `now`: its frozen time when its rate is 0 (or no positive number).
 * @param {number} now clock time
 * @param {number} start the anchor's start (clock time), or its frozen units at rate 0
 * @param {number} rate frames a ms (a clockRate)
 * @returns {number}
 */
export function clockUnits(now, start, rate) {
  if (!(rate > 0)) return start;
  const ran = (now - start) & CLOCK_MASK;
  const u = Math.fround(Math.fround(ran > CLOCK_MASK - CLOCK_AHEAD_MS ? 0 : ran) * rate);
  return (u < UNITS_MAX ? Math.trunc(u) : UNITS_MAX) >>> 0;
}

/**
 * The ms `units` frames take at `rate`, rounded up: a re-anchor that far back shows the frame it showed, or the next.
 * @param {number} units
 * @param {number} rate
 * @returns {number}
 */
export function clockMsFor(units, rate) {
  const d = Math.fround(Math.fround(units) / rate);
  let ms = d < UNITS_MAX ? Math.trunc(d) >>> 0 : CLOCK_MASK;
  if (Math.fround(ms) < d) ms++;
  return ms >>> 0;
}

/**
 * The frame of an animation of `fc` frames whose clock has run `units` (the kernel's sprite_frame): wrapped when it
 * loops, held on its last frame when it plays once. Its end is the logic worker's (logicWorker.js _scanAnimationEnds).
 * @param {number} units
 * @param {boolean} loop
 * @param {number} fc
 * @returns {number}
 */
export function clockFrame(units, loop, fc) {
  if (loop) return units % fc;
  return units < fc ? units : fc - 1;
}

/**
 * The start at which a looping animation set to play once finishes the cycle it is in: the frame it shows stays (or the
 * next, clockMsFor), so it plays on to its last frame and ends there rather than standing past its end at once. `start`
 * itself while it is in its first cycle; its frozen units within one cycle while its rate is 0.
 * @param {number} start
 * @param {number} rate
 * @param {number} fc the animation's frames
 * @returns {number}
 */
export function clockCycleStart(start, rate, fc) {
  if (!(fc > 1)) return start;
  if (!(rate > 0)) return start % fc;
  const now = clockNow();
  const t = clockUnits(now, start, rate);
  if (t < fc) return start;
  return ((now - clockMsFor(t % fc, rate)) & CLOCK_MASK) >>> 0;
}

/**
 * The anchor after a sprite's speed change (spriteRenderer.js retimeAnimationAt): clockRetimeRaw at the speed's rate.
 * @param {number} start
 * @param {number} oldRate
 * @param {number} speed the new animationSpeed
 * @returns {boolean}
 */
export function clockRetime(start, oldRate, speed) {
  return clockRetimeRaw(start, oldRate, Math.fround(Math.fround(speed) * SPEED_TO_RATE));
}

/**
 * The anchor after a rate change, from the old start and rate and the new raw rate (frames a ms, clockRateOf's
 * argument; 0 pauses): RETIME[0] the start, RETIME[1] the rate. False when the anchor stands: the same rate, or one
 * within 1/CLOCK_RESTEP of it (both positive).
 * @param {number} start
 * @param {number} oldRate
 * @param {number} raw
 * @returns {boolean}
 */
export function clockRetimeRaw(start, oldRate, raw) {
  const r = Math.fround(raw);
  const target = r > 0 ? r : 0;
  if (target === oldRate) return false;
  if (oldRate > 0 && target > 0 && Math.fround(Math.abs(target - oldRate)) * CLOCK_RESTEP < oldRate) return false;
  clockRateInto(r);
  const rate = RATE[0];
  if (rate === oldRate) return false;
  const now = clockNow();
  const t = clockUnits(now, start, oldRate);
  RETIME[0] = rate === 0 ? t : ((now - clockMsFor(t, rate)) & CLOCK_MASK) >>> 0;
  RETIME[1] = rate;
  return true;
}

/** clockRetime's answer: the new start (RETIME[0]) and rate (RETIME[1]). */
export const RETIME = new Float64Array(2);

// DX-GPUANIM (docs/internal/GPU_ANIMATION_PLAN.md): the clock every sprite animation's frame comes from. An animation
// plays from a stamp (SpriteRenderer.animationStart: the sim ms its animation started) at a rate (frames a ms, from
// animationSpeed, rounded to an f16 as the GPU record will hold it); its frame at a time is the units elapsed since the
// stamp, wrapped when it loops, held on its last frame when it plays once. Nothing advances per frame: an animation
// nobody draws costs nothing, and one that ended while out of view shows its last frame when it comes back.
//
// Pre-render owns each sprite's anchor (wasm/preRenderEmit.c sprite_clock, and clockAnchor below for the JS reference):
// a new stamp restarts it at frame 0; a rate change of at least 1/CLOCK_RESTEP re-anchors it so the frame it shows stays
// where it is; a smaller one keeps the old rate, drawn within 1/64 of the asked one. A rate of 0 freezes the frame: the
// anchor's start then holds the frozen time in frames.
//
// Every operation here is the kernel's, float for float: the GPU record, the C emit and this module must give the same
// frame for the same anchor and time.

import { Time } from '../core/timeScale.js';

/** Clock times are sim ms in 30 bits: the elapsed time of a stamp wraps safely for 12 days. */
export const CLOCK_MASK = 0x3fffffff;
/** An anchor's play word holds its stamp with this bit set, so a zeroed anchor never matches a stamp. */
export const CLOCK_ANCHORED = 0x80000000;
/** A rate change smaller than 1 / CLOCK_RESTEP of the anchor's rate keeps the anchor (no re-anchor, no record write). */
export const CLOCK_RESTEP = 64;
/** The fastest clock, frames a ms (1000 fps): it keeps a frame count in 32 bits for the 30-bit elapsed time. */
export const CLOCK_RATE_MAX = 1;
/** animationSpeed's unit, frames per 1/60 s, in frames a ms: the f32 the kernel multiplies by. */
const SPEED_TO_RATE = Math.fround(0.06);
/** Past this a float count of frames does not fit a u32 (the kernel clamps the same way). */
const UNITS_MAX = 1073741824;

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
const SIM_NOW = new Float64Array(1);

/**
 * IEEE 754 half bits of v, rounded to nearest even (the kernel's to_half).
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
 * The number half bits stand for (the kernel's from_half; every half is exact in a float32).
 * @param {number} h
 * @returns {number}
 */
export function fromHalf(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 0x1f) return mant ? NaN : sign * Infinity;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

/**
 * The clock's rate for an animationSpeed (frames per 1/60 s): frames a ms, at most CLOCK_RATE_MAX, rounded to an f16;
 * 0 (the frame holds) for 0, a negative speed or NaN.
 * @param {number} speed
 * @returns {number}
 */
export function clockRate(speed) {
  const r = Math.fround(Math.fround(speed) * SPEED_TO_RATE);
  if (!(r > 0)) return 0;
  return fromHalf(toHalf(r < CLOCK_RATE_MAX ? r : CLOCK_RATE_MAX));
}

/**
 * A sim time in ms as the clock counts it: whole ms in 30 bits.
 * @param {number} simMs
 * @returns {number}
 */
export function clockTime(simMs) {
  return (Math.floor(simMs) & CLOCK_MASK) >>> 0;
}

/** Now on the scene's sim clock (Time.simNowMs), as clockTime counts it: the stamp a play takes. */
export function clockNow() {
  Time.readSimNowInto(SIM_NOW, 0);
  return clockTime(SIM_NOW[0]);
}

/**
 * The units (frames) an anchor has run at `now`: the frozen time when its rate is 0.
 * @param {number} now clock time
 * @param {number} start the anchor's start (clock time), or its frozen units at rate 0
 * @param {number} rate frames a ms (a clockRate)
 * @returns {number}
 */
export function clockUnits(now, start, rate) {
  if (rate === 0) return start;
  const u = Math.fround(Math.fround((now - start) & CLOCK_MASK) * rate);
  return (u < UNITS_MAX ? Math.trunc(u) : UNITS_MAX) >>> 0;
}

/**
 * The ms `units` frames take at `rate`, rounded up (the kernel's clock_ms_for): a re-anchor at that distance shows the
 * frame it showed, or the next one.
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
 * Sprite idx's anchor brought up to its stamp and speed at `now` (the kernel's sprite_clock): a new stamp restarts it,
 * a rate change of at least 1/CLOCK_RESTEP re-anchors it. Returns the units it has run.
 * @param {Uint32Array} anchorStart
 * @param {Float32Array} anchorRate
 * @param {Uint32Array} anchorPlay
 * @param {number} idx
 * @param {number} play SpriteRenderer.animationStart[idx]
 * @param {number} speed SpriteRenderer.animationSpeed[idx]
 * @param {number} now clock time
 * @returns {number}
 */
export function clockAnchor(anchorStart, anchorRate, anchorPlay, idx, play, speed, now) {
  const rate = clockRate(speed);
  const stamp = ((play & CLOCK_MASK) | CLOCK_ANCHORED) >>> 0;
  if (anchorPlay[idx] !== stamp) {
    anchorPlay[idx] = stamp;
    anchorStart[idx] = rate === 0 ? 0 : play & CLOCK_MASK;
    anchorRate[idx] = rate;
  } else {
    const old = anchorRate[idx];
    if (rate !== old && (old === 0 || rate === 0 || Math.fround(Math.fround(Math.abs(Math.fround(rate - old))) * CLOCK_RESTEP) >= old)) {
      const t = clockUnits(now, anchorStart[idx], old);
      anchorStart[idx] = rate === 0 ? t : ((now - clockMsFor(t, rate)) & CLOCK_MASK) >>> 0;
      anchorRate[idx] = rate;
    }
  }
  return clockUnits(now, anchorStart[idx], anchorRate[idx]);
}

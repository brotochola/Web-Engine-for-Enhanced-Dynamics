/**
 * DX-GPUANIM phase 5: piece-animation clips (Adobe Animate characters and the LPC fork's `.lpc` characters), the
 * timing side.
 *
 * A clip counts its clock in units (src/util/animationClock.js): an Adobe clip's unit is one of its frames (uniform
 * durations, the frame is the unit count); a `.lpc` clip's unit is one millisecond (a clip "at 1000 fps"), and its
 * frames last different times, so a frame comes from a lookup table by the GCD of its durations (the fork's
 * scripts/profile/gpu-crowd-pack.ts): every frame boundary is a slot boundary, one fetch, no search.
 *
 * The rule, in integers (the CPU here, preRenderEmit.c and, in phase 6, the shaders):
 *   t = units; a loop past its duration restarts at loopStart: t = loopStart + (t - loopStart) % (duration - loopStart);
 *   otherwise t = min(t, duration); frame = lut[floor(t / q)] (the table's last slot holds the last frame).
 */

/** The `.lpc` clip unit: milliseconds, as frames at 1000 fps (an Adobe clip's frame rate slot). */
export const LPC_CLIP_FPS = 1000;
/** The directions of a `.lpc` action, in the fork's order (a clip per action and direction). */
export const LPC_DIRECTIONS = Object.freeze(['up', 'left', 'down', 'right']);
/** A LUT slot's length fits a u16. */
export const CLIP_Q_MAX = 0xffff;

const gcd = (a, b) => {
  while (b) [a, b] = [b, a % b];
  return a;
};

/** A duration as the integer milliseconds the clock counts (the generator writes integers). */
export const clipMs = (t) => Math.max(0, Math.round(+t || 0));

/**
 * The fork reader's `ExtendedClip.indexAt` (tools/extended-viewer/index.html): the frame shown `ms` after the start,
 * from the frame end times; a loop restarts at `loopStart`, a one-shot holds its last frame. The tests' reference.
 * @param {ArrayLike<number>} ends each frame's end time (ms)
 * @param {boolean} loop
 * @param {number} loopStart
 * @param {number} ms
 * @returns {number}
 */
export function indexAt(ends, loop, loopStart, ms) {
  const last = ends.length - 1;
  const duration = ends[last];
  const t = loop && ms >= duration ? loopStart + ((ms - loopStart) % (duration - loopStart)) : ms;
  let i = 0;
  while (i < last && t >= ends[i]) i++;
  return i;
}

/**
 * @typedef {object} ClipTiming
 * @property {Uint32Array} ends each frame's end time (ms)
 * @property {number} duration the clip's length (ms)
 * @property {boolean} loop whether it loops (a loop whose looping part lasts 0 ms holds its last frame instead)
 * @property {number} loopStart where a loop restarts (ms: the end of frame loopFrom - 1, or 0)
 * @property {number} q the LUT slot length (ms): the GCD of the frame durations
 * @property {Uint16Array} lut the frame index shown in each slot [s·q, (s+1)·q), then the held last frame
 */

/**
 * A clip's timing from its frames' durations (gpu-crowd-pack.ts packCharacter, by frame index).
 * @param {ArrayLike<number>} durations each frame's duration (ms; rounded to integers)
 * @param {boolean} loop
 * @param {number} [loopFrom] a looping clip's restart frame (default 0); the frames before it play once
 * @returns {ClipTiming}
 */
export function clipTiming(durations, loop, loopFrom = 0) {
  const n = durations.length;
  if (n === 0) throw new Error('WeedJS: a clip needs at least one frame');
  if (n > 0xffff) throw new Error(`WeedJS: a clip of ${n} frames (at most 65535)`);
  const ends = new Uint32Array(n);
  let t = 0;
  let q = 0;
  for (let i = 0; i < n; i++) {
    const d = clipMs(durations[i]);
    t += d;
    ends[i] = t;
    if (d > 0) q = gcd(q, d);
  }
  const duration = t;
  const from = Math.min(Math.max(loopFrom | 0, 0), n - 1);
  const loopStart = loop && from > 0 ? ends[from - 1] : 0;
  const loops = !!loop && duration - loopStart > 0;
  q = q || 1;
  if (q > CLIP_Q_MAX) q = gcd(q, CLIP_Q_MAX) || 1;
  const slots = Math.ceil(duration / q);
  const lut = new Uint16Array(slots + 1);
  for (let s = 0; s < slots; s++) lut[s] = indexAt(ends, false, 0, s * q);
  lut[slots] = n - 1;
  return { ends, duration, loop: loops, loopStart: loops ? loopStart : 0, q, lut };
}

/**
 * The frame a clip shows after `units` of its clock (ms at rate 1): the rule above.
 * @param {ClipTiming} timing
 * @param {number} units a non-negative integer
 * @returns {number} the frame index
 */
export function clipFrameAt(timing, units) {
  const { duration, loopStart, q, lut } = timing;
  let t = units >>> 0;
  if (timing.loop && t >= duration) t = loopStart + ((t - loopStart) % (duration - loopStart));
  else if (t > duration) t = duration;
  return lut[Math.floor(t / q)];
}

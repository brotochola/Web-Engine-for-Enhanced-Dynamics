// A clip's frame after `units` of its clock, by the clip's timing (clipTiming in src/core/animationClips.js), in
// JavaScript: animationClips.js held it until only the tests read it. pieceClipFrame is the shipped form, over a piece
// asset's timing rows; the tests hold the two to each other.

/**
 * The frame a clip shows after `units` of its clock (ms at rate 1): the rule at the top of animationClips.js.
 * @param {import('../../src/core/animationClips.js').ClipTiming} timing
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

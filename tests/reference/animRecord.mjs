// An animation record's texture in JavaScript (animRecord.js held it until only the tests read it): the clip's first frame
// plus the frame the clock gives, from the clip table's columns. The emit tests check that every record the kernels write
// decodes to the texture the CPU picked; the GPU reads the same words in spriteIndexed.js's vertex shader.
import { ANIM_CLIP_MAX, ANIM_RECORD } from '../../src/render/animRecord.js';
import { clockFrame, clockUnits, fromHalf } from '../../src/util/animationClock.js';

/** Word 4's bit 30: the animation loops (else it holds its last frame). */
export const ANIM_LOOP = 0x40000000;
/** Word 4's low 30 bits: the clock's start. */
export const ANIM_START_MASK = 0x3fffffff;

/** Whether a statics word 6 is a record (not a texture's float bits). */
export function isAnimRecord(word6) {
  return (word6 & ANIM_RECORD) !== 0;
}

/** The clip (global animation) of a record's word 6. */
export function animRecordClip(word6) {
  return (word6 >>> 16) & ANIM_CLIP_MAX;
}

/** The rate (frames a ms) of a record's word 6. */
export function animRecordRate(word6) {
  return fromHalf(word6 & 0xffff);
}

/**
 * The texture a record shows at clock time `now`: the clip's first frame plus its frame, from the clip table's columns
 * (animationFrameStart and animationFrameCount by global animation); -1 for a clip the tables do not hold.
 * @param {number} word4
 * @param {number} word6
 * @param {number} now clock time (animationClock.js clockTime)
 * @param {ArrayLike<number>} frameStart
 * @param {ArrayLike<number>} frameCount
 * @returns {number}
 */
export function animRecordTexture(word4, word6, now, frameStart, frameCount) {
  const clip = animRecordClip(word6);
  if (clip >= frameStart.length || clip >= frameCount.length) return -1;
  const fc = frameCount[clip];
  if (!(fc > 0)) return -1;
  const units = clockUnits(now, word4 & ANIM_START_MASK, animRecordRate(word6));
  return frameStart[clip] + clockFrame(units, (word4 & ANIM_LOOP) !== 0, fc);
}

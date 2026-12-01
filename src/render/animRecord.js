// DX-GPUANIM phase 4 (docs/internal/GPU_ANIMATION_PLAN.md): a keyed sprite's animation record, the two words of its
// statics row where the GPU picks its frame (spriteIndexed.js decodes them in the vertex shader). Pre-render's emit writes
// them into the keyed queue (wasm/preRenderEmit.c, renderQueueLayout's animStart and animWord) and Pixi's keyed pack sends
// them as the row's words 4 and 6 (wasm/gpuPack.c).
//
//   word 4  bits 0-29  the clock's start (sim ms, 30 bits; its frozen frames while the rate is 0)
//           bit 30     the animation loops (else it holds its last frame)
//   word 6  bit 31     ANIM_RECORD: the row is a record (a texture word is a positive float, whose sign bit is 0)
//           bits 16-30 the clip: a global animation (bigAtlas's), the row of the clip table
//           bits 0-15  the rate in frames a ms, an f16 (0: frozen)
//
// The frame is the clock's (src/util/animationClock.js): units = the rate's frames since the start, wrapped by the
// clip's frame count when it loops, held on its last when not; the texture is the clip's first frame plus that.

import { clockFrame, clockUnits, fromHalf } from '../util/animationClock.js';

/** Word 4's bit of a piece root's record (DX-GPUANIM phase 6): word 6's clip is then a global piece clip
 * (pieceClipTable.js), whose layers the GPU expands. A sprite's start stays under 2^30. */
export const ANIM_PIECE = 0x80000000;
export const ANIM_RECORD = 0x80000000;
export const ANIM_LOOP = 0x40000000;
export const ANIM_START_MASK = 0x3fffffff;
export const ANIM_CLIP_MAX = 0x7fff;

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

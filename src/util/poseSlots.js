/**
 * E-661: the published physics pose is a ring of four slots (x, y, rotC, rotS each, a float a slot of the scene).
 *
 * Physics publishes frame f into slot (f - 1) & 3 (weedjsPost.js publishPose, which mirrors these numbers: it is a
 * classic script). With no wait between the workers, each reader holds two frames for as long as it draws them:
 * pre-render the newest it took (poseSync CONSUMED) and the one before, which it interpolates between; the renderer the
 * frame pre-render stamped into the queue frame it draws (its mesh-only bodies, the compute layers' copy) and the one
 * before (RENDERER_HELD). Physics writes the slot of frame f - 3 when it publishes f + 1, so it skips a publish while
 * pre-render has not taken the newest frame or the renderer still holds frame f - 3 or f - 2 (posePublishBlocked):
 * two slots were one too few for pre-render alone (the slot it held as the previous one was the next written) and the
 * renderer's frame went unguarded (R-2877's film).
 *
 * The other readers (the lighting worker's walls, logic's camera, the debug canvas) take the newest frame without
 * holding it: the lighting worker drops its rows when physics published POSE_SLOTS frames past the one it latched.
 */
export const POSE_SLOTS = 4;
const POSE_SLOT_MASK = POSE_SLOTS - 1;

/**
 * poseSync's Int32 words. Appended, never moved: weedjsPost.js writes them by number.
 * READY the newest frame published, CONSUMED the newest pre-render took, STAMP_0..3 each slot's E-197 input stamp,
 * HIGH_WATER one past the highest entity slot that ever held a body (E-491), RENDERER_HELD the frame the renderer draws
 * from (0: none).
 */
export const POSE_SYNC = Object.freeze({
  READY: 0,
  CONSUMED: 1,
  STAMP_0: 2,
  STAMP_1: 3,
  HIGH_WATER: 4,
  STAMP_2: 5,
  STAMP_3: 6,
  RENDERER_HELD: 7,
});
export const POSE_SYNC_BYTES = 32;

/** The slot frame `frame` (1, 2, …) was published into. */
export function poseSlotOf(frame) {
  return (frame - 1) & POSE_SLOT_MASK;
}

/** poseSync's word for a slot's input stamp. */
export function poseStampWord(slot) {
  return slot < 2 ? POSE_SYNC.STAMP_0 + slot : POSE_SYNC.STAMP_2 + slot - 2;
}

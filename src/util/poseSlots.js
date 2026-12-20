/**
 * E-661: the published physics pose is a ring of six slots (x, y, rotC, rotS each, a float a slot of the scene).
 *
 * Physics publishes frame f into slot (f - 1) % POSE_SLOTS (weedjsPost.js publishPose, which imports these numbers). With
 * no wait between the workers, each reader holds two frames for as long as it draws them:
 * pre-render the frame it took (poseSync CONSUMED) and the one before, which it interpolates between; the renderer the
 * frame pre-render stamped into the queue frame it draws (its mesh-only bodies, the compute layers' copy) and the one
 * before (RENDERER_HELD). Physics writes the slot of frame f - 5 when it publishes f + 1, so it skips a publish while
 * pre-render or the renderer still holds frame f - 5 or f - 4 (posePublishBlocked).
 *
 * N-701: pre-render takes the newest frame whose step began half a frame or more before its own frame (pickFrameByTime,
 * each slot's TIME word), not the newest published. Every worker wakes on the vsync, and in a light scene whether
 * physics's step of this vsync has ended when pre-render latches was a coin toss: a third of the frames drew the step
 * before again or skipped one (R-2970). The step of the vsync before is there every time.
 *
 * Why six: the renderer draws what pre-render latched the vsync before, which physics published the vsync before that,
 * so when physics's step ends before the renderer takes its queue frame the renderer holds frame f - 2 (and f - 3) while
 * physics publishes f + 1; six slots leave it one frame more (R-2865: up to three frames between the workers). Two slots
 * were one too few for pre-render alone and left the renderer's frame unguarded (R-2877's film); four skipped a third of
 * the platformer's publishes, whose physics ends early in the vsync (R-2882).
 *
 * The other readers (the lighting worker's walls, logic's camera, the debug canvas) take the newest frame without
 * holding it: the lighting worker drops its rows when physics published POSE_SLOTS - 1 frames past the one it latched.
 */
export const POSE_SLOTS = 6;

/**
 * poseSync's Int32 words. Appended, never moved.
 * READY the newest frame published, CONSUMED the newest pre-render took, STAMP_0..5 each slot's E-197 input stamp,
 * HIGH_WATER one past the highest entity slot that ever held a body (E-491), RENDERER_HELD the frame the renderer draws
 * from (0: none), TIME_0..5 when the step each slot holds began (poseTimeOf; 0: not stamped).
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
  STAMP_4: 8,
  STAMP_5: 9,
  TIME_0: 10,
  TIME_1: 11,
  TIME_2: 12,
  TIME_3: 13,
  TIME_4: 14,
  TIME_5: 15,
});
export const POSE_SYNC_BYTES = 64;

/** The slot frame `frame` (1, 2, …) was published into. */
export function poseSlotOf(frame) {
  return (frame - 1) % POSE_SLOTS;
}

/** poseSync's word for a slot's input stamp. */
export function poseStampWord(slot) {
  if (slot < 2) return POSE_SYNC.STAMP_0 + slot;
  return slot < 4 ? POSE_SYNC.STAMP_2 + slot - 2 : POSE_SYNC.STAMP_4 + slot - 4;
}

/**
 * N-701: a frame's start (epoch ms, TIME_ORIGIN + performance.now()) as a TIME word: sixteenths of a ms in 30 bits,
 * signed, wrapping every 18.6 hours; never 0, which reads as not stamped. 30 bits, not 32: V8 keeps such a number a Smi
 * wherever it goes (an argument, a return, a field), where a full int32 is a heap number of 16 bytes half the day.
 * Compare two by their difference's sign in 30 bits: ((a - b) << 2) < 0 when a is before b.
 */
export function poseTimeOf(epochMs) {
  return ((Math.floor(epochMs * 16) << 2) >> 2) || 1;
}

/** A 60 Hz frame (ms): "half a frame" is never more than half of it. */
const FRAME_MS_60 = 1000 / 60;

/**
 * N-701: a worker's frame gap, averaged, which its "half a frame before" is taken from (pre-render's picks of physics'
 * poses and of logic's frames, physics' limit on logic's commands): a Float64Array (doubles across a call stay in a
 * typed array), from newFrameGap. AVG the gaps' average (ms; NaN before the first), HALF half of it and at most half a
 * 60 Hz frame's (what noteFrameGap leaves), PREV the frame start noteFrameStart saw last (NaN: none).
 */
export const FRAME_GAP = Object.freeze({ AVG: 0, HALF: 1, PREV: 2 });

/** A frame gap with no frame noted: its half is a 60 Hz frame's. */
export function newFrameGap() {
  return Float64Array.of(NaN, FRAME_MS_60 * 0.5, NaN);
}

/**
 * A frame `gapMs` after the one before: into the average when it is a frame's (over 2 ms and under 100: not a second
 * wake in one vsync, a pause or a stall), and HALF from the average.
 * @param {Float64Array} g newFrameGap's
 * @param {number} gapMs
 */
export function noteFrameGap(g, gapMs) {
  if (gapMs > 2 && gapMs < 100) {
    const avg = g[0];
    g[0] = avg === avg ? avg * 0.9 + gapMs * 0.1 : gapMs;
  }
  const avg = g[0];
  g[1] = (avg < FRAME_MS_60 ? avg : FRAME_MS_60) * 0.5;
}

/**
 * A frame begun at `start` (ms): noteFrameGap with its gap from the start noted before (none the first time, nor a
 * second note of the same start).
 * @param {Float64Array} g newFrameGap's
 * @param {number} start
 */
export function noteFrameStart(g, start) {
  const gap = start - g[2];
  g[2] = start;
  noteFrameGap(g, gap);
}

/**
 * N-701: the frame a reader draws from a ring of `slots` frames (frame f in slot (f - 1) % slots, its start in the TIME
 * word `timeBase` + that slot): the newest up to `ready` that began before `limit` (a poseTimeOf time: the reader's
 * frame start less half a frame), so each frame shows the one of the vsync before, whichever worker began first.
 * Pre-render picks physics' poses with it (POSE_SYNC.TIME_0, POSE_SLOTS) and logic's captured frames (logicCapture.js
 * holdCapture). A frame with no time (0) is old enough. Never older than `last` (the frame taken before: no rewind; it is
 * taken again) nor than ready - (slots - 2), whose slot the next writes may take. Never below 1.
 * @param {Int32Array} sync the ring's words
 * @param {number} ready its newest frame, loaded first
 * @param {number} last the frame taken before (0: none)
 * @param {number} limit poseTimeOf time
 * @param {number} timeBase the word of slot 0's time
 * @param {number} slots the ring's slots
 * @returns {number}
 */
export function pickFrameByTime(sync, ready, last, limit, timeBase, slots) {
  const ring = ready - (slots - 2);
  const floor = last > ring ? last : ring;
  let f = ready;
  while (f > floor && f > 1) {
    const t = sync[timeBase + ((f - 1) % slots)];
    if (t === 0 || ((t - limit) << 2) < 0) return f;
    f--;
  }
  return f;
}

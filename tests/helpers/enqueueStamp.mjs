import * as decal from '../../src/core/decal.js';

/**
 * One stamp into Decal's bound ring by its values, a textureId in the place of a name, as Decal.stamp() queues each stamp
 * it resolves. False when the ring is full or none is bound.
 */
export function enqueueStamp(x, y, textureId, scaleX, scaleY, tint, alpha, blendMode, rotC = 1, rotS = 0) {
  const { Decal, STAMP_IN } = decal;
  // runKernelsVsRev.mjs against a src/ from before 2026-12-11, which had this function in Decal.
  if (STAMP_IN === undefined) return Decal.enqueueStamp(x, y, textureId, scaleX, scaleY, tint, alpha, blendMode, rotC, rotS);
  STAMP_IN.set([x, y, scaleX, scaleY, alpha, rotC, rotS]);
  return Decal._enqueueStampIn(textureId, tint, blendMode);
}

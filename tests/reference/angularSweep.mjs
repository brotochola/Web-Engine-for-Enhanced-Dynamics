// The JS helpers the visibility tests and references share, which angularSweep.js held until only they called them: the
// squared distance from a point to a segment, and the two writers that pack an occluder's world-space corners into the
// sweep's vertex pool (the kernels do both in C now). Nothing in src/ calls them.

/** Squared distance from a point to a segment. */
export function segmentDistSq(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const apx = px - ax;
  const apy = py - ay;
  const abLenSq = abx * abx + aby * aby;
  let t = abLenSq > 0 ? (apx * abx + apy * aby) / abLenSq : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = ax + abx * t - px;
  const dy = ay + aby * t - py;
  return dx * dx + dy * dy;
}

/**
 * Write 4 world-space corners of an oriented box into a vertex pool.
 * Pass precomputed cos/sin (Transform.rotC/rotS) — no Math.cos/sin here.
 * @returns {number} verts written (always 4)
 */
export function writeOrientedBoxVerts(
  outX, outY, start,
  entityX, entityY, width, height, c, s, offsetX, offsetY
) {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const wx = entityX + c * offsetX - s * offsetY;
  const wy = entityY + s * offsetX + c * offsetY;

  // CCW: BL, BR, TR, TL. No per-call array.
  outX[start] = wx + c * -hw - s * -hh;
  outY[start] = wy + s * -hw + c * -hh;
  outX[start + 1] = wx + c * hw - s * -hh;
  outY[start + 1] = wy + s * hw + c * -hh;
  outX[start + 2] = wx + c * hw - s * hh;
  outY[start + 2] = wy + s * hw + c * hh;
  outX[start + 3] = wx + c * -hw - s * hh;
  outY[start + 3] = wy + s * -hw + c * hh;
  return 4;
}

/**
 * Write world-transformed convex polygon verts (local poly + cos/sin + offset).
 * @returns {number} verts written
 */
export function writePolygonVerts(
  outX, outY, start,
  entityX, entityY, c, s, offsetX, offsetY,
  localX, localY, localBase, count
) {
  const wx = entityX + c * offsetX - s * offsetY;
  const wy = entityY + s * offsetX + c * offsetY;
  for (let i = 0; i < count; i++) {
    const lx = localX[localBase + i];
    const ly = localY[localBase + i];
    outX[start + i] = wx + c * lx - s * ly;
    outY[start + i] = wy + s * lx + c * ly;
  }
  return count;
}

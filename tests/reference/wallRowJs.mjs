// A lamp's row for the light pass (OL-4), written the plain way: the code src/render/visibility/lampWallRow.js had
// before OL-8, which walks the row's 256 directions and compares each against the vertices' angles. The shipped
// writeWallRow fills the same index by runs; tests/node/wallRowParity.test.js holds the two byte for byte. Here too:
// wallRowLight, the shaders' lookup of a row in JS, and the two numbers it reads that the shaders hardcode (WALL_WALK,
// WALL_UMBRA), which lampWallRow.js held until only the tests read them.
import { WALL_BINS, WALL_ROW_ARGS, WALL_VERT0, wallAngle, writeEmptyWallRow } from '../../src/render/visibility/lampWallRow.js';

/**
 * Steps the search may take from a direction's start vertex (the vertices that may share one direction's bin). N-300: 32,
 * since 16 fell short where thin walls crowd a bin (a fence of 2 px posts 4 px apart, 640 px out on a diagonal: 21 to 24
 * steps, lampWallsDenseBin.test.js); the search stops at its edge, so a pixel pays only for the vertices before it.
 */
export const WALL_WALK = 32;
/**
 * The share of a lamp's light a wall's shadow keeps where lighting.lightBehindWalls says nothing (the old pass's
 * UMBRA_FLOOR: its shadows were never black).
 */
export const WALL_UMBRA = 0.33;

/**
 * @param {Float32Array} out the rows
 * @param {number} o the row's first float
 * @param {Float32Array} xs the polygon's vertices (world px), in the sweep's order
 * @param {Float32Array} ys
 * @param {Float32Array} codes each vertex's own code (0: its ray hit nothing)
 * @param {number} n vertices
 * @returns {number} the vertices written
 */
export function writeWallRowRef(out, o, xs, ys, codes, n) {
  if (n < 3) {
    writeEmptyWallRow(out, o);
    return 0;
  }
  const lx = WALL_ROW_ARGS[0];
  const ly = WALL_ROW_ARGS[1];
  const floorInv = WALL_ROW_ARGS[2];
  const v0 = o + 4 * WALL_VERT0;
  const x0 = Math.fround(xs[0] - lx);
  const y0 = Math.fround((ys[0] - ly) * floorInv);
  const ang0 = wallAngle(x0, y0);
  let prevRaw = ang0;
  let turned = 0;
  for (let i = 0; i < n; i++) {
    const rx = Math.fround(xs[i] - lx);
    const ry = Math.fround((ys[i] - ly) * floorInv);
    if (i > 0) {
      const raw = wallAngle(rx, ry);
      let step = raw - prevRaw;
      if (step < -2) step += 4;
      else if (step > 2) step -= 4;
      if (step > 0) turned += step;
      if (turned > 4) turned = 4;
      prevRaw = raw;
    }
    const v = v0 + 4 * i;
    out[v] = rx;
    out[v + 1] = ry;
    out[v + 2] = ang0 + turned;
    const next = codes[i + 1 < n ? i + 1 : 0];
    out[v + 3] = next !== 0 ? next : codes[i];
  }
  const close = v0 + 4 * n;
  out[close] = x0;
  out[close + 1] = y0;
  out[close + 2] = ang0 + 4;
  out[close + 3] = 0;

  const bins = o + 4;
  let i = 0;
  for (let b = 0; b < WALL_BINS; b++) {
    const start = ang0 + (4 * b) / WALL_BINS;
    while (i + 1 < n && out[v0 + 4 * (i + 1) + 2] <= start) i++;
    out[bins + b] = i > 0 ? i - 1 : 0;
  }
  out[o] = n;
  out[o + 1] = ang0;
  out[o + 2] = lx;
  out[o + 3] = ly * floorInv;
  return n;
}

/**
 * The shaders' wallVisibility in JS (the tests' reference, and the formula's one place in words): the share of a lamp's
 * light that reaches floor point (px, py), from the lamp's row.
 * @param {Float32Array} rows
 * @param {number} o the row's first float
 * @param {number} px the floor point
 * @param {number} py
 * @param {number} selfId the G-buffer id of the entity whose sprite covers the pixel (0: none)
 * @param {number} [depth] lighting.wallDepth: px the light enters a wall from the edge it reaches (0: its own pixels, whole)
 * @param {number} [behind] lighting.lightBehindWalls: the share of the lamp's light a wall's shadow keeps
 * @returns {number} 0..1
 */
export function wallRowLight(rows, o, px, py, selfId, depth = 0, behind = WALL_UMBRA) {
  const n = rows[o] | 0;
  if (n < 3) return 1;
  const ang0 = rows[o + 1];
  const vx = Math.fround(px - rows[o + 2]);
  const vy = Math.fround(py - rows[o + 3]);
  let a = wallAngle(vx, vy);
  if (a < ang0) a = Math.fround(a + 4);
  let b = Math.floor((a - ang0) * (WALL_BINS / 4));
  if (b > WALL_BINS - 1) b = WALL_BINS - 1;
  if (b < 0) b = 0;
  const v0 = o + 4 * WALL_VERT0;
  let e = rows[o + 4 + b] | 0;
  for (let s = 0; s < WALL_WALK; s++) {
    if (e + 1 >= n || rows[v0 + 4 * (e + 1) + 2] > a) break;
    e++;
  }
  const at = v0 + 4 * e;
  const code = rows[at + 3];
  if (code < 0.5) return 1;
  const ax = rows[at];
  const ay = rows[at + 1];
  const ex = rows[at + 4] - ax;
  const ey = rows[at + 5] - ay;
  // The vertices turn with rising atan2 around the lamp, so the lamp's side of an edge is where this cross is positive.
  // N-409: how far inside is the distance to the edge's segment (the line's own wherever the point
  // faces it): an edge all but along a ray from the lamp has a line that passes by the lamp, and a point far along the ray
  // from the edge read a part of the light.
  const rx = vx - ax;
  const ry = vy - ay;
  const len2 = ex * ex + ey * ey;
  let along = (rx * ex + ry * ey) / (len2 > 1e-8 ? len2 : 1e-8);
  if (along < 0) along = 0;
  else if (along > 1) along = 1;
  const dx = rx - ex * along;
  const dy = ry - ey * along;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const inside = ex * ry - ey * rx >= 0 ? dist : -dist;
  let lit = inside + 0.5;
  if (lit >= 1) return 1;
  if (lit < 0) lit = 0;
  const owner = Math.floor(code / 256);
  const opacity = (code - owner * 256) / 255;
  let beyond = behind + (1 - behind) * (1 - opacity);
  if (depth > 0) {
    let into = 1 + inside / depth;
    if (into < 0) into = 0;
    else if (into > 1) into = 1;
    beyond += (1 - beyond) * into * into * (3 - 2 * into);
  } else if (selfId > 0.5 && Math.abs(owner - selfId) < 0.5) {
    beyond = 1;
  }
  return beyond + (1 - beyond) * lit;
}

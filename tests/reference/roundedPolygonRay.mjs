// A ray against a convex polygon with a skin (Box2D's polygon radius: its sides moved out, its corners rounded), in plain
// doubles, as N-679 first wrote it in src/util/utils.js: the reference Ray's own copy (src/core/ray.js
// _roundedPieceDistance, which takes no double argument) and the kernel's (wasm/rayCast.c ray_rounded_polygon) are held to,
// distance for distance (tests/node/rayShapeParity.test.js, tests/node/rayWasm.test.js through lineOfSightJs.mjs).

import { rayCircleIntersect } from '../../src/util/utils.js';

/**
 * Ray vs a rounded convex polygon: the polygon grown by `skin` all round, its corners rounded (Box2D's polygon radius).
 * The frame and arguments of rayPolygonIntersect, and the skin (> 0). The rounded shape lies inside the polygon whose sides
 * are moved out by the skin, and touches each moved side along that side's own stretch: a ray that enters the moved polygon
 * there has met the shape; one that enters it past a side's end is in a corner's spike, where it meets that corner's arc or
 * nothing. A ray that starts inside the shape meets it at 0.
 * @returns {number} Distance along ray, or -1 if miss
 */
export function rayRoundedPolygonIntersect(
  rayX, rayY, dirX, dirY,
  polyX, polyY, cos, sin,
  vx, vy, nx, ny, count, base,
  skin, maxDist
) {
  if (count < 3) return -1;
  const dx = rayX - polyX;
  const dy = rayY - polyY;
  const ox = cos * dx + sin * dy;
  const oy = -sin * dx + cos * dy;
  const rdx = cos * dirX + sin * dirY;
  const rdy = -sin * dirX + cos * dirY;

  let tEnter = 0;
  let tExit = maxDist;
  let side = -1;
  for (let i = 0; i < count; i++) {
    const nnx = nx[base + i];
    const nny = ny[base + i];
    const denom = rdx * nnx + rdy * nny;
    const numer = (ox - vx[base + i]) * nnx + (oy - vy[base + i]) * nny - skin;
    if (denom > 1e-12) {
      const t = -numer / denom;
      if (t < tExit) tExit = t;
    } else if (denom < -1e-12) {
      const t = -numer / denom;
      if (t > tEnter) {
        tEnter = t;
        side = i;
      }
    } else if (numer > 0) {
      return -1;
    }
    if (tEnter > tExit) return -1;
  }
  if (side < 0) return roundedPolygonFromInside(ox, oy, rdx, rdy, vx, vy, nx, ny, count, base, skin, maxDist);

  const i0 = base + side;
  const i1 = base + (side + 1 < count ? side + 1 : 0);
  const ex = vx[i1] - vx[i0];
  const ey = vy[i1] - vy[i0];
  const along = (ox + rdx * tEnter - vx[i0]) * ex + (oy + rdy * tEnter - vy[i0]) * ey;
  if (along >= 0 && along <= ex * ex + ey * ey) return tEnter;
  const corner = along < 0 ? i0 : i1;
  return rayCircleIntersect(ox, oy, rdx, rdy, vx[corner], vy[corner], skin, maxDist);
}

/**
 * rayRoundedPolygonIntersect for a ray that starts inside the polygon with its sides moved out (local frame): 0 when the start
 * is within the skin of the polygon, else it is in a corner's spike and meets the nearest corner arc ahead, or nothing.
 */
function roundedPolygonFromInside(ox, oy, rdx, rdy, vx, vy, nx, ny, count, base, skin, maxDist) {
  // The start's distance to the polygon: to the nearest side it is outside of (none, -1: it is in the polygon).
  let nearestSq = -1;
  for (let i = 0; i < count; i++) {
    const i0 = base + i;
    const i1 = base + (i + 1 < count ? i + 1 : 0);
    if ((ox - vx[i0]) * nx[i0] + (oy - vy[i0]) * ny[i0] <= 0) continue;
    const ex = vx[i1] - vx[i0];
    const ey = vy[i1] - vy[i0];
    const lenSq = ex * ex + ey * ey;
    let u = lenSq > 0 ? ((ox - vx[i0]) * ex + (oy - vy[i0]) * ey) / lenSq : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const px = ox - (vx[i0] + ex * u);
    const py = oy - (vy[i0] + ey * u);
    const dSq = px * px + py * py;
    if (nearestSq < 0 || dSq < nearestSq) nearestSq = dSq;
  }
  if (nearestSq <= skin * skin) return 0;
  let best = -1;
  for (let i = 0; i < count; i++) {
    const d = rayCircleIntersect(ox, oy, rdx, rdy, vx[base + i], vy[base + i], skin, maxDist);
    if (d >= 0 && (best < 0 || d < best)) best = d;
  }
  return best;
}

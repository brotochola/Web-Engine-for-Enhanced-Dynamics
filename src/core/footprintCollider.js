// DX-FOOTCOLLIDER (docs/internal/FOOTPRINT_COLLIDER_PLAN.md): a collider's outline from the footprint a picture shows (an
// isometricPrism sheet's inferred one, or the one a render's json brings). Pure functions on flat x, y arrays: the footprint
// taken to the collider's local px (footprintToLocal), then one convex polygon of at most MAX_POLYGON_VERTICES
// (convexOutline). Called at spawn by Collider.fitToFootprint, off the hot path.

import { MAX_POLYGON_VERTICES } from '../util/configDefaults.js';

/**
 * Twice the signed area of a closed outline (shoelace), positive for the winding makePolygon takes.
 * @param {ArrayLike<number>} xy x, y, x, y, ...
 * @param {number} count vertices
 * @param {number} [at] the first vertex's place in xy (floats)
 */
export function twiceSignedArea(xy, count, at = 0) {
  let a = 0;
  for (let i = 0; i < count; i++) {
    const j = i + 1 < count ? i + 1 : 0;
    a += xy[at + i * 2] * xy[at + j * 2 + 1] - xy[at + j * 2] * xy[at + i * 2 + 1];
  }
  return a;
}

/**
 * A footprint (floor px around the anchor it was read around, y towards the camera) in a collider's local px: y times the
 * floor scale of its picture's camera (Box2D works in screen px), moved by the difference between the sprite's anchor and
 * the footprint's, then the sprite's scale (a negative one mirrors it). The winding is left as it comes.
 * @param {ArrayLike<number>} points x, y floor px
 * @param {number} count
 * @param {{ floorScaleY: number, anchorX: number, anchorY: number }} read the footprint's floor and anchor (fractions of the
 *   untrimmed frame; NaN: the sprite's own)
 * @param {{ w: number, h: number, anchorX: number, anchorY: number, scaleX: number, scaleY: number }} sprite its frame's
 *   untrimmed size, its anchor and scale
 * @returns {Float64Array} x, y local px
 */
export function footprintToLocal(points, count, read, sprite) {
  const out = new Float64Array(count * 2);
  const shiftX = read.anchorX === read.anchorX ? (read.anchorX - sprite.anchorX) * sprite.w : 0;
  const shiftY = read.anchorY === read.anchorY ? (read.anchorY - sprite.anchorY) * sprite.h : 0;
  const g = read.floorScaleY;
  for (let k = 0; k < count; k++) {
    out[k * 2] = (points[k * 2] + shiftX) * sprite.scaleX;
    out[k * 2 + 1] = (points[k * 2 + 1] * g + shiftY) * sprite.scaleY;
  }
  return out;
}

/** The z of (a - o) x (b - o). */
const cross = (ox, oy, ax, ay, bx, by) => (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);

/**
 * The convex hull of an outline (Andrew's monotone chain), with positive winding (twiceSignedArea > 0) and no collinear
 * vertex; past `most` vertices, the one whose loss takes the least area goes, again and again.
 * @param {ArrayLike<number>} xy
 * @param {number} count
 * @param {number} [most] MAX_POLYGON_VERTICES, Box2D's
 * @returns {Float64Array} x, y; empty when the outline has no area
 */
export function convexOutline(xy, count, most = MAX_POLYGON_VERTICES) {
  const order = Array.from({ length: count }, (_, k) => k).sort((a, b) => xy[a * 2] - xy[b * 2] || xy[a * 2 + 1] - xy[b * 2 + 1]);
  // The chain with cross <= 0 dropped turns one way; which way is positive is checked after.
  const chain = [];
  const walk = (k) => {
    const x = xy[k * 2];
    const y = xy[k * 2 + 1];
    while (chain.length >= 2) {
      const a = chain[chain.length - 2];
      const b = chain[chain.length - 1];
      if (cross(xy[a * 2], xy[a * 2 + 1], xy[b * 2], xy[b * 2 + 1], x, y) > 1e-9) break;
      chain.pop();
    }
    chain.push(k);
  };
  for (const k of order) walk(k);
  const lowerEnd = chain.length + 1;
  for (let i = order.length - 2; i >= 0; i--) {
    const k = order[i];
    const x = xy[k * 2];
    const y = xy[k * 2 + 1];
    while (chain.length >= lowerEnd) {
      const a = chain[chain.length - 2];
      const b = chain[chain.length - 1];
      if (cross(xy[a * 2], xy[a * 2 + 1], xy[b * 2], xy[b * 2 + 1], x, y) > 1e-9) break;
      chain.pop();
    }
    chain.push(k);
  }
  chain.pop(); // the first again
  if (chain.length < 3) return new Float64Array(0);
  let hull = [];
  for (const k of chain) hull.push(xy[k * 2], xy[k * 2 + 1]);
  if (twiceSignedArea(hull, hull.length / 2) < 0) {
    const turned = [];
    for (let k = hull.length / 2 - 1; k >= 0; k--) turned.push(hull[k * 2], hull[k * 2 + 1]);
    hull = turned;
  }
  while (hull.length / 2 > most) {
    const n = hull.length / 2;
    let best = 0;
    let least = Infinity;
    for (let k = 0; k < n; k++) {
      const p = (k + n - 1) % n;
      const q = (k + 1) % n;
      const loss = cross(hull[p * 2], hull[p * 2 + 1], hull[k * 2], hull[k * 2 + 1], hull[q * 2], hull[q * 2 + 1]);
      const size = loss < 0 ? -loss : loss;
      if (size < least) {
        least = size;
        best = k;
      }
    }
    hull.splice(best * 2, 2);
  }
  return Float64Array.from(hull);
}

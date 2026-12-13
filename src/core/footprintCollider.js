// DX-FOOTCOLLIDER (docs/internal/FOOTPRINT_COLLIDER_PLAN.md): a collider's outline from the footprint a picture shows (an
// isometricPrism sheet's inferred one, or the one a render's json brings). Pure functions on flat x, y arrays: the footprint
// taken to the collider's local px (footprintToLocal), then one convex polygon of at most MAX_POLYGON_VERTICES
// (convexOutline), or N-568's convex pieces of a concave one (cleanOutline, convexPieces). Called at spawn by Collider.fitToFootprint, off the hot path.

import { MAX_POLYGON_VERTICES } from '../util/configDefaults.js';
import { triangulateSimplePolygon } from '../render/meshTriangulate.js';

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

/**
 * An outline with no repeated and no collinear vertex (within `eps` of twice a triangle's area, relative to the outline's
 * size), positive winding. Empty when nothing with an area is left.
 * @param {ArrayLike<number>} xy
 * @param {number} count
 * @returns {Float64Array}
 */
export function cleanOutline(xy, count) {
  let pts = [];
  for (let k = 0; k < count; k++) pts.push([xy[k * 2], xy[k * 2 + 1]]);
  let span = 0;
  for (const [x, y] of pts) span = Math.max(span, x < 0 ? -x : x, y < 0 ? -y : y);
  const eps = 1e-9 * (span * span + 1);
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let k = 0; k < pts.length && pts.length >= 3; k++) {
      const p = pts[(k + pts.length - 1) % pts.length];
      const c = pts[k];
      const n = pts[(k + 1) % pts.length];
      const same = (c[0] - n[0]) * (c[0] - n[0]) + (c[1] - n[1]) * (c[1] - n[1]) <= eps;
      const flat = cross(p[0], p[1], c[0], c[1], n[0], n[1]);
      if (same || (flat < 0 ? -flat : flat) <= eps * 4) {
        pts.splice(k, 1);
        changed = true;
        k--;
      }
    }
  }
  if (pts.length < 3) return new Float64Array(0);
  const flat = pts.flat();
  if (twiceSignedArea(flat, pts.length) < 0) pts = pts.reverse();
  return Float64Array.from(pts.flat());
}

/** Whether ring `ids` (indexes into xy, positive winding) is convex, within eps; its collinear vertices are dropped. */
function convexRing(xy, ids, eps) {
  const kept = [];
  const n = ids.length;
  for (let k = 0; k < n; k++) {
    const p = ids[(k + n - 1) % n];
    const c = ids[k];
    const q = ids[(k + 1) % n];
    const turn = cross(xy[p * 2], xy[p * 2 + 1], xy[c * 2], xy[c * 2 + 1], xy[q * 2], xy[q * 2 + 1]);
    if (turn < -eps) return null;
    if (turn > eps) kept.push(c);
  }
  return kept.length >= 3 ? kept : null;
}

/**
 * N-568: a concave outline as convex pieces of at most `most` vertices each: ear-clipped into triangles
 * (meshTriangulate.js), then neighbours merged while the piece stays convex and within `most` (Hertel-Mehlhorn's greedy
 * pass). Every piece positive winding; together they cover the outline exactly, without overlap.
 * @param {ArrayLike<number>} xy an outline with positive winding and no collinear vertex (cleanOutline)
 * @param {number} count
 * @param {number} [most]
 * @returns {{ xy: Float32Array, counts: Uint8Array, pieces: number, triangles: number } | null} null for an outline that
 *   crosses itself
 */
export function convexPieces(xy, count, most = MAX_POLYGON_VERTICES) {
  const tri = new Uint32Array(Math.max(0, (count - 2) * 3));
  const written = count >= 3 ? triangulateSimplePolygon(xy, count, tri, count) : -1;
  if (written < 0) return null;
  let span = 0;
  for (let k = 0; k < count * 2; k++) span = Math.max(span, xy[k] < 0 ? -xy[k] : xy[k]);
  const eps = 1e-9 * (span * span + 1);
  let pieces = [];
  for (let t = 0; t < written; t += 3) pieces.push([tri[t], tri[t + 1], tri[t + 2]]);
  const triangles = pieces.length;
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < pieces.length && !merged; i++) {
      const a = pieces[i];
      for (let j = i + 1; j < pieces.length && !merged; j++) {
        const b = pieces[j];
        // A shared edge: u -> v in a, v -> u in b.
        for (let ka = 0; ka < a.length && !merged; ka++) {
          const u = a[ka];
          const v = a[(ka + 1) % a.length];
          const kb = b.indexOf(v);
          if (kb < 0 || b[(kb + 1) % b.length] !== u) continue;
          // a from v round to u, then b from u round to v, without the ends again.
          const ring = [];
          for (let s = 0; s < a.length; s++) ring.push(a[(ka + 1 + s) % a.length]);
          for (let s = 2; s < b.length; s++) ring.push(b[(kb + s) % b.length]);
          const kept = convexRing(xy, ring, eps);
          if (kept === null || kept.length > most) continue;
          pieces[i] = kept;
          pieces.splice(j, 1);
          merged = true;
        }
      }
    }
  }
  const counts = Uint8Array.from(pieces, (p) => p.length);
  const out = new Float32Array(counts.reduce((s, c) => s + c * 2, 0));
  let at = 0;
  for (const p of pieces) for (const k of p) {
    out[at++] = xy[k * 2];
    out[at++] = xy[k * 2 + 1];
  }
  return { xy: out, counts, pieces: pieces.length, triangles };
}

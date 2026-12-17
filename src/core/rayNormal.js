// The surface normal where a ray met a collider (Ray.hitNormal, on a castWithInfo hit): Box2D's castRayClosest gives one,
// and so does Ray (DX-GRIDQUERY). Worked out when the game asks, from the hit point, the entity and the piece the walk found
// (the kernel's walk and the JavaScript's alike): not in castWithInfo, where it cost every cast 16 to 24 %: a circle's radius through the point, a box's side, a
// polygon's side or, with a skin (Collider.radius), the rounded border's normal from the nearest point of the core, a
// chain's edge on the side it is hit from. tests/node/gridQueryParity.test.js holds them to Box2D's.

import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { ColliderFixture } from './colliderFixture.js';
import { ChainPoints } from './chainPoints.js';
import { MAX_POLYGON_VERTICES, ShapeType } from '../util/configDefaults.js';

/**
 * In: the hit point (x, y), which the caller writes before surfaceNormal. Out: the unit normal (x, y), pointing out of the
 * shape. The point comes in here, not as arguments: surfaceNormal is too big to inline, and a call TurboFan does not inline
 * boxes each double argument.
 */
export const NORMAL = new Float64Array(2);
/** The hit point in the collider's frame, and the frame's turn. */
const LOCAL = new Float64Array(4);

/**
 * The normal at the point in NORMAL on entity e's collider (`fixture`: the compound body's piece, -1 for none) into
 * NORMAL; (0, 0) when the shape has none there.
 */
export function surfaceNormal(e, fixture) {
  const x = NORMAL[0];
  const y = NORMAL[1];
  const c = Transform.rotC ? Transform.rotC[e] : 1;
  const s = Transform.rotS ? Transform.rotS[e] : 0;
  const ox = Collider.offsetX[e] || 0;
  const oy = Collider.offsetY[e] || 0;
  const relX = x - (Transform.x[e] + c * ox - s * oy);
  const relY = y - (Transform.y[e] + s * ox + c * oy);
  LOCAL[0] = c * relX + s * relY;
  LOCAL[1] = -s * relX + c * relY;
  LOCAL[2] = c;
  LOCAL[3] = s;
  NORMAL[0] = 0;
  NORMAL[1] = 0;
  const shape = Collider.shapeType[e];
  if (shape === ShapeType.Circle) {
    const len = Math.sqrt(relX * relX + relY * relY);
    if (len > 0) {
      NORMAL[0] = relX / len;
      NORMAL[1] = relY / len;
    }
  } else if (shape === ShapeType.Box) {
    const lx = LOCAL[0];
    const ly = LOCAL[1];
    const hw = Collider.width[e] * 0.5;
    const hh = Collider.height[e] * 0.5;
    // The side the point is nearest, by how far past each it is.
    const byX = (lx < 0 ? -lx : lx) - hw;
    const byY = (ly < 0 ? -ly : ly) - hh;
    if (byX >= byY) setTurned(lx < 0 ? -1 : 1, 0);
    else setTurned(0, ly < 0 ? -1 : 1);
  } else if (shape === ShapeType.Polygon) {
    if (fixture >= 0 && ColliderFixture.active) {
      const count = ColliderFixture.vertCount[fixture];
      polygonNormal(ColliderFixture.vertexX, ColliderFixture.vertexY, ColliderFixture.normalX, ColliderFixture.normalY,
        count, fixture * MAX_POLYGON_VERTICES);
    } else {
      polygonNormal(Collider.polyVertexX, Collider.polyVertexY, Collider.polyNormalX, Collider.polyNormalY,
        Collider.polyCount[e], e * MAX_POLYGON_VERTICES);
    }
  } else if (shape === ShapeType.Chain) {
    chainNormal(e);
  }
}

/** NORMAL from a direction in the collider's frame. */
function setTurned(nx, ny) {
  const c = LOCAL[2];
  const s = LOCAL[3];
  NORMAL[0] = c * nx - s * ny;
  NORMAL[1] = s * nx + c * ny;
}

/**
 * A convex polygon's normal at the point in LOCAL: from the nearest point of its outline when the point is off it (the
 * skin's rounded border), else the side the point is farthest past.
 */
function polygonNormal(vx, vy, nx, ny, count, base) {
  if (!(count >= 3)) return;
  const lx = LOCAL[0];
  const ly = LOCAL[1];
  let side = 0;
  let farthest = -Infinity;
  let nearestSq = Infinity;
  let nearX = 0;
  let nearY = 0;
  for (let i = 0; i < count; i++) {
    const i0 = base + i;
    const i1 = base + (i + 1 < count ? i + 1 : 0);
    const past = (lx - vx[i0]) * nx[i0] + (ly - vy[i0]) * ny[i0];
    if (past > farthest) {
      farthest = past;
      side = i0;
    }
    const ex = vx[i1] - vx[i0];
    const ey = vy[i1] - vy[i0];
    const lenSq = ex * ex + ey * ey;
    let u = lenSq > 0 ? ((lx - vx[i0]) * ex + (ly - vy[i0]) * ey) / lenSq : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const px = vx[i0] + ex * u;
    const py = vy[i0] + ey * u;
    const dSq = (lx - px) * (lx - px) + (ly - py) * (ly - py);
    if (dSq < nearestSq) {
      nearestSq = dSq;
      nearX = px;
      nearY = py;
    }
  }
  // Off the outline by more than float noise (a skin): the rounded border's normal.
  if (farthest > 1e-3 && nearestSq > 1e-6) {
    const len = Math.sqrt(nearestSq);
    setTurned((lx - nearX) / len, (ly - nearY) / len);
  } else {
    setTurned(nx[side], ny[side]);
  }
}

/** A chain's normal at the point in LOCAL: the nearest real edge's, on its outer (right-hand) side. */
function chainNormal(e) {
  const xy = ChainPoints.xy;
  const begin = ChainPoints.begin ? ChainPoints.begin[e] | 0 : -1;
  const count = ChainPoints.count ? ChainPoints.count[e] | 0 : 0;
  const loop = ChainPoints.loop ? ChainPoints.loop[e] | 0 : 0;
  if (!xy || begin < 0 || (loop ? count < 3 : count < 4)) return;
  const lx = LOCAL[0];
  const ly = LOCAL[1];
  const start = loop ? 0 : 1;
  const edges = loop ? count : count - 3;
  let nearestSq = Infinity;
  let bestX = 0;
  let bestY = 0;
  for (let k = 0; k < edges; k++) {
    const i0 = begin + start + k;
    const i1 = begin + (start + k + 1 < count ? start + k + 1 : 0);
    const ax = xy[i0 * 2];
    const ay = xy[i0 * 2 + 1];
    const ex = xy[i1 * 2] - ax;
    const ey = xy[i1 * 2 + 1] - ay;
    const lenSq = ex * ex + ey * ey;
    if (!(lenSq > 0)) continue;
    let u = ((lx - ax) * ex + (ly - ay) * ey) / lenSq;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const dx = lx - (ax + ex * u);
    const dy = ly - (ay + ey * u);
    const dSq = dx * dx + dy * dy;
    if (dSq < nearestSq) {
      nearestSq = dSq;
      const len = Math.sqrt(lenSq);
      bestX = ey / len;
      bestY = -ex / len;
    }
  }
  if (nearestSq < Infinity) setTurned(bestX, bestY);
}

// The exact shape tests behind the Grid's queries (Grid.queryAABB, Grid.overlapCircle): does entity e's collider touch the
// query box or circle? Each shape as Box2D's overlap meets it (DX-GRIDQUERY): a circle, a turned and offset box, a convex
// polygon with its skin (Collider.radius: Box2D's rounded border), each piece of a compound body, and a chain's segments
// (an open chain's first and last points are ghosts). Touching counts. An entity with no active collider (a sprite, a boid:
// a point in the grid) is its position. tests/node/gridQueryParity.test.js holds the answers to Box2D's.
//
// The query lives in AREA, a module Float64Array, as Ray's ray in RAY: the tests take only the entity, so no double crosses
// a call TurboFan may not inline (E-85).

// The imports are read as they are: this module is in an import cycle (the components reach grid.js), where a module
// const alias would read them before they exist (tests/node/importAliases.test.js).
import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { ColliderFixture } from './colliderFixture.js';
import { ChainPoints } from './chainPoints.js';
import { MAX_POLYGON_VERTICES, ShapeType } from '../util/configDefaults.js';

const VERTS = MAX_POLYGON_VERTICES;
const SHAPE_BOX = ShapeType.Box;
const SHAPE_CIRCLE = ShapeType.Circle;
const SHAPE_POLYGON = ShapeType.Polygon;
const SHAPE_CHAIN = ShapeType.Chain;

/** The query: a box (x0, y0, x1, y1, its lower corner first) or a circle (x, y, radius). */
export const AREA = new Float64Array(4);
const AREA_X0 = 0;
const AREA_Y0 = 1;
const AREA_X1 = 2;
const AREA_Y1 = 3;
const AREA_RADIUS = 2;

/** The entity's frame: where its collider's origin is (its offset turned with it), and its turn. */
const FRAME = new Float64Array(4);
/** A piece's corners in the world, for a box query. */
const CORNERS = new Float64Array(2 * VERTS);

function setFrame(e) {
  const c = Transform.rotC ? Transform.rotC[e] : 1;
  const s = Transform.rotS ? Transform.rotS[e] : 0;
  const ox = Collider.offsetX[e] || 0;
  const oy = Collider.offsetY[e] || 0;
  FRAME[0] = Transform.x[e] + c * ox - s * oy;
  FRAME[1] = Transform.y[e] + s * ox + c * oy;
  FRAME[2] = c;
  FRAME[3] = s;
}

// ---- The circle query ----

/** Whether entity e (it passed the filters) touches the circle in AREA. */
export function touchesCircle(e) {
  if (!Collider.active[e]) return pointInCircle(Transform.x[e], Transform.y[e]);
  const shape = Collider.shapeType[e];
  setFrame(e);
  if (shape === SHAPE_CIRCLE) {
    const dx = AREA[AREA_X0] - FRAME[0];
    const dy = AREA[AREA_Y0] - FRAME[1];
    const reach = AREA[AREA_RADIUS] + Collider.radius[e];
    return dx * dx + dy * dy <= reach * reach;
  }
  // The circle's centre in the collider's frame.
  const relX = AREA[AREA_X0] - FRAME[0];
  const relY = AREA[AREA_Y0] - FRAME[1];
  const c = FRAME[2];
  const s = FRAME[3];
  const lx = c * relX + s * relY;
  const ly = -s * relX + c * relY;
  const radius = AREA[AREA_RADIUS];
  if (shape === SHAPE_BOX) {
    const hw = Collider.width[e] * 0.5;
    const hh = Collider.height[e] * 0.5;
    const dx = lx < -hw ? lx + hw : lx > hw ? lx - hw : 0;
    const dy = ly < -hh ? ly + hh : ly > hh ? ly - hh : 0;
    return dx * dx + dy * dy <= radius * radius;
  }
  if (shape === SHAPE_POLYGON) {
    const reach = radius + (Collider.radius[e] > 0 ? Collider.radius[e] : 0);
    const reachSq = reach * reach;
    if (Collider.fixtureCount[e] > 0 && ColliderFixture.active) {
      const max = ColliderFixture.maxCount | 0;
      let guard = 0;
      for (let fi = ColliderFixture.headOf(e); fi !== 0xffff && guard++ < max; fi = ColliderFixture.next[fi]) {
        if (!ColliderFixture.active[fi]) continue;
        const count = ColliderFixture.vertCount[fi];
        if (count >= 3 && polygonDistanceSq(ColliderFixture.vertexX, ColliderFixture.vertexY, ColliderFixture.normalX,
          ColliderFixture.normalY, count, fi * VERTS, lx, ly) <= reachSq) return true;
      }
      return false;
    }
    const count = Collider.polyCount[e];
    return count >= 3 && polygonDistanceSq(Collider.polyVertexX, Collider.polyVertexY, Collider.polyNormalX,
      Collider.polyNormalY, count, e * VERTS, lx, ly) <= reachSq;
  }
  if (shape === SHAPE_CHAIN) return chainNearPoint(e, lx, ly, radius);
  return false;
}

function pointInCircle(x, y) {
  const dx = x - AREA[AREA_X0];
  const dy = y - AREA[AREA_Y0];
  return dx * dx + dy * dy <= AREA[AREA_RADIUS] * AREA[AREA_RADIUS];
}

/**
 * The squared distance from (x, y) to a convex polygon (its own frame: corners, outward normals), 0 inside: to the nearest
 * side the point is outside of.
 */
function polygonDistanceSq(vx, vy, nx, ny, count, base, x, y) {
  let nearest = -1;
  for (let i = 0; i < count; i++) {
    const i0 = base + i;
    if ((x - vx[i0]) * nx[i0] + (y - vy[i0]) * ny[i0] <= 0) continue;
    const i1 = base + (i + 1 < count ? i + 1 : 0);
    const d = segmentDistanceSq(vx[i0], vy[i0], vx[i1], vy[i1], x, y);
    if (nearest < 0 || d < nearest) nearest = d;
  }
  return nearest < 0 ? 0 : nearest;
}

function segmentDistanceSq(ax, ay, bx, by, x, y) {
  const ex = bx - ax;
  const ey = by - ay;
  const lenSq = ex * ex + ey * ey;
  let u = lenSq > 0 ? ((x - ax) * ex + (y - ay) * ey) / lenSq : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  const dx = x - (ax + ex * u);
  const dy = y - (ay + ey * u);
  return dx * dx + dy * dy;
}

/** Whether a chain's segment comes within `radius` of (x, y), in the chain's frame. */
function chainNearPoint(e, x, y, radius) {
  const xy = ChainPoints.xy;
  const begin = ChainPoints.begin ? ChainPoints.begin[e] | 0 : -1;
  const count = ChainPoints.count ? ChainPoints.count[e] | 0 : 0;
  const loop = ChainPoints.loop ? ChainPoints.loop[e] | 0 : 0;
  if (!xy || begin < 0 || (loop ? count < 3 : count < 4)) return false;
  const start = loop ? 0 : 1;
  const edges = loop ? count : count - 3;
  const radiusSq = radius * radius;
  for (let k = 0; k < edges; k++) {
    const i0 = begin + start + k;
    const i1 = begin + (start + k + 1 < count ? start + k + 1 : 0);
    if (segmentDistanceSq(xy[i0 * 2], xy[i0 * 2 + 1], xy[i1 * 2], xy[i1 * 2 + 1], x, y) <= radiusSq) return true;
  }
  return false;
}

// ---- The box query ----

/** Whether entity e (it passed the filters) touches the box in AREA. */
export function touchesBox(e) {
  if (!Collider.active[e]) {
    const x = Transform.x[e];
    const y = Transform.y[e];
    return x >= AREA[AREA_X0] && x <= AREA[AREA_X1] && y >= AREA[AREA_Y0] && y <= AREA[AREA_Y1];
  }
  const shape = Collider.shapeType[e];
  setFrame(e);
  if (shape === SHAPE_CIRCLE) {
    const x = FRAME[0];
    const y = FRAME[1];
    const dx = x < AREA[AREA_X0] ? AREA[AREA_X0] - x : x > AREA[AREA_X1] ? x - AREA[AREA_X1] : 0;
    const dy = y < AREA[AREA_Y0] ? AREA[AREA_Y0] - y : y > AREA[AREA_Y1] ? y - AREA[AREA_Y1] : 0;
    const radius = Collider.radius[e];
    return dx * dx + dy * dy <= radius * radius;
  }
  if (shape === SHAPE_BOX) return turnedBoxTouchesBox(Collider.width[e] * 0.5, Collider.height[e] * 0.5);
  if (shape === SHAPE_POLYGON) {
    const skin = Collider.radius[e] > 0 ? Collider.radius[e] : 0;
    if (Collider.fixtureCount[e] > 0 && ColliderFixture.active) {
      const max = ColliderFixture.maxCount | 0;
      let guard = 0;
      for (let fi = ColliderFixture.headOf(e); fi !== 0xffff && guard++ < max; fi = ColliderFixture.next[fi]) {
        if (!ColliderFixture.active[fi]) continue;
        const count = ColliderFixture.vertCount[fi];
        if (count >= 3 && polygonTouchesBox(ColliderFixture.vertexX, ColliderFixture.vertexY, ColliderFixture.normalX,
          ColliderFixture.normalY, count, fi * VERTS, skin)) return true;
      }
      return false;
    }
    const count = Collider.polyCount[e];
    return count >= 3 && polygonTouchesBox(Collider.polyVertexX, Collider.polyVertexY, Collider.polyNormalX,
      Collider.polyNormalY, count, e * VERTS, skin);
  }
  if (shape === SHAPE_CHAIN) return chainTouchesBox(e);
  return false;
}

/** A box of half sizes (hw, hh) in FRAME against the box in AREA: the four axes of the two boxes. */
function turnedBoxTouchesBox(hw, hh) {
  const halfX = (AREA[AREA_X1] - AREA[AREA_X0]) * 0.5;
  const halfY = (AREA[AREA_Y1] - AREA[AREA_Y0]) * 0.5;
  const dx = FRAME[0] - (AREA[AREA_X0] + halfX);
  const dy = FRAME[1] - (AREA[AREA_Y0] + halfY);
  const c = FRAME[2];
  const s = FRAME[3];
  const ac = c < 0 ? -c : c;
  const as = s < 0 ? -s : s;
  if ((dx < 0 ? -dx : dx) > halfX + ac * hw + as * hh) return false;
  if ((dy < 0 ? -dy : dy) > halfY + as * hw + ac * hh) return false;
  const du = dx * c + dy * s;
  if ((du < 0 ? -du : du) > hw + halfX * ac + halfY * as) return false;
  const dv = -dx * s + dy * c;
  return (dv < 0 ? -dv : dv) <= hh + halfX * as + halfY * ac;
}

/**
 * A convex polygon (its own frame, placed by FRAME) against the box in AREA, grown by `skin`: no axis of the box's or the
 * polygon's sides parts them, or, with a skin, they are no farther apart than it (two convex shapes apart are nearest at a
 * corner of one and a side of the other).
 */
function polygonTouchesBox(vx, vy, nx, ny, count, base, skin) {
  const x0 = AREA[AREA_X0];
  const y0 = AREA[AREA_Y0];
  const x1 = AREA[AREA_X1];
  const y1 = AREA[AREA_Y1];
  const px = FRAME[0];
  const py = FRAME[1];
  const c = FRAME[2];
  const s = FRAME[3];
  const corners = CORNERS;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = px + c * vx[base + i] - s * vy[base + i];
    const y = py + s * vx[base + i] + c * vy[base + i];
    corners[2 * i] = x;
    corners[2 * i + 1] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  let apart = maxX < x0 || minX > x1 || maxY < y0 || minY > y1;
  if (!apart) {
    const halfX = (x1 - x0) * 0.5;
    const halfY = (y1 - y0) * 0.5;
    const cx = x0 + halfX;
    const cy = y0 + halfY;
    for (let i = 0; i < count; i++) {
      const wnx = c * nx[base + i] - s * ny[base + i];
      const wny = s * nx[base + i] + c * ny[base + i];
      const boxNear = cx * wnx + cy * wny - halfX * (wnx < 0 ? -wnx : wnx) - halfY * (wny < 0 ? -wny : wny);
      if (boxNear > corners[2 * i] * wnx + corners[2 * i + 1] * wny) {
        apart = true;
        break;
      }
    }
  }
  if (!apart) return true;
  if (!(skin > 0)) return false;
  const skinSq = skin * skin;
  // The polygon's corners to the box.
  for (let i = 0; i < count; i++) {
    const x = corners[2 * i];
    const y = corners[2 * i + 1];
    const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
    const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
    if (dx * dx + dy * dy <= skinSq) return true;
  }
  // The box's corners to the polygon, in its frame.
  for (let k = 0; k < 4; k++) {
    const relX = (k & 1 ? x1 : x0) - px;
    const relY = (k & 2 ? y1 : y0) - py;
    if (polygonDistanceSq(vx, vy, nx, ny, count, base, c * relX + s * relY, -s * relX + c * relY) <= skinSq) return true;
  }
  return false;
}

/** Whether a chain's segment crosses or touches the box in AREA: the box's two axes and the segment's normal. */
function chainTouchesBox(e) {
  const xy = ChainPoints.xy;
  const begin = ChainPoints.begin ? ChainPoints.begin[e] | 0 : -1;
  const count = ChainPoints.count ? ChainPoints.count[e] | 0 : 0;
  const loop = ChainPoints.loop ? ChainPoints.loop[e] | 0 : 0;
  if (!xy || begin < 0 || (loop ? count < 3 : count < 4)) return false;
  const x0 = AREA[AREA_X0];
  const y0 = AREA[AREA_Y0];
  const x1 = AREA[AREA_X1];
  const y1 = AREA[AREA_Y1];
  const halfX = (x1 - x0) * 0.5;
  const halfY = (y1 - y0) * 0.5;
  const cx = x0 + halfX;
  const cy = y0 + halfY;
  const px = FRAME[0];
  const py = FRAME[1];
  const c = FRAME[2];
  const s = FRAME[3];
  const start = loop ? 0 : 1;
  const edges = loop ? count : count - 3;
  for (let k = 0; k < edges; k++) {
    const i0 = begin + start + k;
    const i1 = begin + (start + k + 1 < count ? start + k + 1 : 0);
    const ax = px + c * xy[i0 * 2] - s * xy[i0 * 2 + 1];
    const ay = py + s * xy[i0 * 2] + c * xy[i0 * 2 + 1];
    const bx = px + c * xy[i1 * 2] - s * xy[i1 * 2 + 1];
    const by = py + s * xy[i1 * 2] + c * xy[i1 * 2 + 1];
    if ((ax > bx ? ax : bx) < x0 || (ax < bx ? ax : bx) > x1) continue;
    if ((ay > by ? ay : by) < y0 || (ay < by ? ay : by) > y1) continue;
    const nx = ay - by;
    const ny = bx - ax;
    const along = (ax - cx) * nx + (ay - cy) * ny;
    if ((along < 0 ? -along : along) <= halfX * (nx < 0 ? -nx : nx) + halfY * (ny < 0 ? -ny : ny)) return true;
  }
  return false;
}

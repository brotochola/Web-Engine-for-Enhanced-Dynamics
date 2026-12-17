// Ray.hasLineOfSight in JavaScript as it ran before E-607 (E-583's walk, which ends at the first collider hit), in plain
// doubles: what wasm/rayCast.c must answer, ray for ray (tests/node/rayWasm.test.js).
// Where these rules differ from the bullet tick's (bulletTickJs.mjs): a trigger blocks like any collider, a collider that
// holds the segment's start does not block (Box2D's closest cast passes a shape it meets at 0), and a polygon has its skin.
// Since N-683 a collider at the segment's end blocks (Box2D's cast ends inclusive): the walk ends in the end's cell, not by
// the length reaching a cell's exit, which on a line between two cells stops before the cell the collider is in.
// Since N-679 the cells are held to the grid, where the spatial workers list a body outside the world rectangle: the walk
// starts and ends in the held cells and steps where the segment crosses a line between two of the grid's cells, at most
// columns + rows steps (a segment that ends on a cells' corner goes on past it, in the kernel as in Ray's walk).

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { Grid } from '../../src/core/grid.js';
import { Ray } from '../../src/core/ray.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { rayBoxIntersect, rayCircleIntersect, rayPolygonIntersect } from '../../src/util/utils.js';
import { rayRoundedPolygonIntersect } from './roundedPolygonRay.mjs';

const VERTS = 8;

/** The offset turns with the body. */
function circleDistance(e, x, y, dirX, dirY, maxDist) {
  const ox = Collider.offsetX[e] || 0;
  const oy = Collider.offsetY[e] || 0;
  let cx = Transform.x[e];
  let cy = Transform.y[e];
  if (ox !== 0 || oy !== 0) {
    const c = Transform.rotC[e];
    const s = Transform.rotS[e];
    cx = cx + c * ox - s * oy;
    cy = cy + s * ox + c * oy;
  }
  return rayCircleIntersect(x, y, dirX, dirY, cx, cy, Collider.radius[e], maxDist);
}

/** A turned box is straight for the ray turned back about its entity. */
function boxDistance(e, x, y, dirX, dirY, maxDist) {
  const c = Transform.rotC[e];
  const ex = Transform.x[e];
  const ey = Transform.y[e];
  let [rx, ry, dx, dy] = [x, y, dirX, dirY];
  if (c !== 1) {
    const s = Transform.rotS[e];
    rx = ex + c * (x - ex) + s * (y - ey);
    ry = ey + c * (y - ey) - s * (x - ex);
    dx = c * dirX + s * dirY;
    dy = c * dirY - s * dirX;
  }
  return rayBoxIntersect(
    rx, ry, dx, dy, ex + (Collider.offsetX[e] || 0), ey + (Collider.offsetY[e] || 0), Collider.width[e], Collider.height[e], maxDist,
  );
}

/**
 * A polygon, or the nearest piece of a compound one met past the start (a piece that holds the start, 0, only when no other
 * is met), each with the skin as Box2D's ray meets it: Collider.radius less the linear slop, never under the slop.
 */
function polygonDistance(e, x, y, dirX, dirY, maxDist) {
  const ox = Collider.offsetX[e] || 0;
  const oy = Collider.offsetY[e] || 0;
  const c = Transform.rotC[e];
  const s = Transform.rotS[e];
  const px = Transform.x[e] + c * ox - s * oy;
  const py = Transform.y[e] + s * ox + c * oy;
  const radius = Collider.radius[e];
  const slop = Ray._skinSlop;
  const skin = radius > 0 ? Math.max(slop, radius - slop) : 0;
  const piece = (of, count, base) => {
    if (count < 3) return -1;
    return skin > 0
      ? rayRoundedPolygonIntersect(x, y, dirX, dirY, px, py, c, s, of[0], of[1], of[2], of[3], count, base, skin, maxDist)
      : rayPolygonIntersect(x, y, dirX, dirY, px, py, c, s, of[0], of[1], of[2], of[3], count, base, maxDist);
  };
  if (!(Collider.fixtureCount[e] > 0 && ColliderFixture.active)) {
    return piece([Collider.polyVertexX, Collider.polyVertexY, Collider.polyNormalX, Collider.polyNormalY], Collider.polyCount[e], e * VERTS);
  }
  const pieces = [ColliderFixture.vertexX, ColliderFixture.vertexY, ColliderFixture.normalX, ColliderFixture.normalY];
  let passed = -1;
  let best = -1;
  let guard = 0;
  for (let fi = ColliderFixture.headOf(e); fi !== 0xffff && guard++ < ColliderFixture.maxCount; fi = ColliderFixture.next[fi]) {
    if (!ColliderFixture.active[fi]) continue;
    const d = piece(pieces, ColliderFixture.vertCount[fi], fi * VERTS);
    if (d === 0) passed = 0;
    else if (d > 0 && (best < 0 || d < best)) best = d;
  }
  return best > 0 ? best : passed;
}

/** The distance along the ray to entity e's collider; -1 (or NaN, a ray along a box's edge) for a miss. */
function shapeDistance(e, x, y, dirX, dirY, maxDist) {
  const shape = Collider.shapeType[e];
  if (shape === ShapeType.Circle) return circleDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === ShapeType.Box) return boxDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === ShapeType.Polygon) return polygonDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === ShapeType.Chain) return ChainPoints.rayDistance(e, x, y, dirX, dirY, maxDist);
  return -1;
}

/** Whether a collider of the cell, entities a and b left out, blocks the segment. */
function cellBlocks(cell, a, b, mask, x, y, dirX, dirY, length) {
  const base = Grid.getCellBase(cell);
  for (let k = 0; k < Grid.getCellCount(cell); k++) {
    const e = Grid._gridEntities[base + k];
    if (e === a || e === b || !Transform.active[e] || !Collider.active[e]) continue;
    if (!((1 << (Collider.collisionLayer[e] & 31)) & mask)) continue;
    const distance = shapeDistance(e, x, y, dirX, dirY, length);
    if (distance > 0 && distance <= length) return true;
  }
  return false;
}

/** Whether no collider of the layers in `mask` is between entities a and b. */
export function hasLineOfSightJs(a, b, mask = 0xffffffff) {
  const { invCellSize, cellSize, gridWidth: cols, gridHeight: rows } = Grid;
  const x = Transform.x[a];
  const y = Transform.y[a];
  const xTo = Transform.x[b];
  const yTo = Transform.y[b];
  const length = Math.sqrt((xTo - x) * (xTo - x) + (yTo - y) * (yTo - y));
  if (length === 0) return true;
  const dirX = (xTo - x) / length;
  const dirY = (yTo - y) / length;
  if (!(length < Infinity)) return true;
  const held = (cell, count) => (cell > 0 ? (cell < count - 1 ? cell : count - 1) : 0);
  let cx = held(Math.floor(x * invCellSize), cols);
  let cy = held(Math.floor(y * invCellSize), rows);
  const endX = held(Math.floor(xTo * invCellSize), cols);
  const endY = held(Math.floor(yTo * invCellSize), rows);
  const stepX = dirX >= 0 ? 1 : -1;
  const stepY = dirY >= 0 ? 1 : -1;
  const lastX = stepX > 0 ? cols - 1 : 0;
  const lastY = stepY > 0 ? rows - 1 : 0;
  let tMaxX = dirX !== 0 && cx !== lastX ? Math.abs(((stepX > 0 ? cx + 1 : cx) * cellSize - x) / dirX) : Infinity;
  let tMaxY = dirY !== 0 && cy !== lastY ? Math.abs(((stepY > 0 ? cy + 1 : cy) * cellSize - y) / dirY) : Infinity;
  const tDeltaX = dirX !== 0 ? cellSize / Math.abs(dirX) : Infinity;
  const tDeltaY = dirY !== 0 ? cellSize / Math.abs(dirY) : Infinity;
  for (let steps = 0; steps < cols + rows; steps++) {
    if (cellBlocks(cy * cols + cx, a, b, mask, x, y, dirX, dirY, length)) return false;
    if ((cx === endX && cy === endY) || (tMaxX === Infinity && tMaxY === Infinity)) break;
    if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX = cx === lastX ? Infinity : tMaxX + tDeltaX;
    } else {
      cy += stepY;
      tMaxY = cy === lastY ? Infinity : tMaxY + tDeltaY;
    }
  }
  return true;
}

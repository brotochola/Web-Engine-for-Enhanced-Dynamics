// Ray.hasLineOfSight in JavaScript as it ran before E-607 (E-583's walk, which ends at the first collider hit), in plain
// doubles: what wasm/rayCast.c must answer, ray for ray (tests/node/rayWasm.test.js).
// Where these rules differ from the bullet tick's (bulletTickJs.mjs): a ray that starts inside a circle misses it, one that
// starts inside a box meets its far side, and a trigger blocks like any collider.
// Since N-683 a collider at the segment's end blocks (Box2D's cast ends inclusive): the walk ends in the end's cell, not by
// the length reaching a cell's exit, which on a line between two cells stops before the cell the collider is in.

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { Grid } from '../../src/core/grid.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { rayBoxIntersect, rayCircleIntersect } from '../../src/util/utils.js';
import { polygonDistance } from './bulletTickJs.mjs';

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

/** The distance along the ray to entity e's collider; -1 (or NaN, a ray along a box's edge) for a miss. */
function shapeDistance(e, x, y, dirX, dirY, maxDist) {
  const shape = Collider.shapeType[e];
  if (shape === ShapeType.Circle) return circleDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === ShapeType.Box) return boxDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === ShapeType.Polygon) return polygonDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === ShapeType.Chain) return ChainPoints.rayDistance(e, x, y, dirX, dirY, maxDist);
  return -1;
}

/** The cell in which a ray that starts outside the grid enters it; null when it passes it by or ends before it. */
function entryCell(x, y, dirX, dirY, length) {
  const right = Grid.gridWidth * Grid.cellSize;
  const bottom = Grid.gridHeight * Grid.cellSize;
  let near = 0;
  let far = length;
  for (const [at, dir, end] of [[x, dirX, right], [y, dirY, bottom]]) {
    if (dir !== 0) {
      near = Math.max(near, (dir > 0 ? -at : end - at) / dir);
      far = Math.min(far, (dir > 0 ? end - at : -at) / dir);
    } else if (at < 0 || at >= end) return null;
  }
  if (near > far) return null;
  const held = (at, cells) => Math.min(cells - 1, Math.max(0, Math.floor(at * Grid.invCellSize)));
  return [held(x + dirX * near, Grid.gridWidth), held(y + dirY * near, Grid.gridHeight)];
}

/** Whether a collider of the cell, entities a and b left out, blocks the segment. */
function cellBlocks(cell, a, b, mask, x, y, dirX, dirY, length) {
  const base = Grid.getCellBase(cell);
  for (let k = 0; k < Grid.getCellCount(cell); k++) {
    const e = Grid._gridEntities[base + k];
    if (e === a || e === b || !Transform.active[e] || !Collider.active[e]) continue;
    if (!((1 << (Collider.collisionLayer[e] & 31)) & mask)) continue;
    const distance = shapeDistance(e, x, y, dirX, dirY, length);
    if (distance >= 0 && distance <= length) return true;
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
  let cx = Math.floor(x * invCellSize);
  let cy = Math.floor(y * invCellSize);
  if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) [cx, cy] = entryCell(x, y, dirX, dirY, length) ?? [cx, cy];
  const endX = Math.floor(xTo * invCellSize);
  const endY = Math.floor(yTo * invCellSize);
  const stepX = dirX >= 0 ? 1 : -1;
  const stepY = dirY >= 0 ? 1 : -1;
  let tMaxX = dirX !== 0 ? Math.abs(((stepX > 0 ? cx + 1 : cx) * cellSize - x) / dirX) : Infinity;
  let tMaxY = dirY !== 0 ? Math.abs(((stepY > 0 ? cy + 1 : cy) * cellSize - y) / dirY) : Infinity;
  const tDeltaX = dirX !== 0 ? cellSize / Math.abs(dirX) : Infinity;
  const tDeltaY = dirY !== 0 ? cellSize / Math.abs(dirY) : Infinity;
  for (let steps = 0; steps < cols + rows; steps++) {
    if (cx >= 0 && cx < cols && cy >= 0 && cy < rows
      && cellBlocks(cy * cols + cx, a, b, mask, x, y, dirX, dirY, length)) return false;
    if (cx === endX && cy === endY) break;
    if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }
  }
  return true;
}

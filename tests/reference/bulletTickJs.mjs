// The bullet tick in JS: what wasm/bulletTick.c must leave, bit for bit (bullets, active list, impacts, returned slots).
// BulletPool.tick ran it, through Ray, for the bullets the kernel handed back and for a scene without a spatial grid,
// until the kernel took compound polygons, chains and no grid. Same arguments and same result as BulletPool.tick, on the
// components the test bound. It casts with the functions a game's rays use where a bullet's cast does the same
// (rayPolygonIntersect, ChainPoints.rayDistance); a circle or a box that holds the start is a bullet's own case.
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { Grid } from '../../src/core/grid.js';
import { entityIdNone } from '../../src/util/entityIdWidth.js';
import { rayPolygonIntersect } from '../../src/util/utils.js';

const SHAPE_BOX = 0;
const SHAPE_CIRCLE = 1;
const SHAPE_POLYGON = 2;
const SHAPE_CHAIN = 3;
const VERTS = 8;

/** The distance along the ray to a circle: 0 from inside it, -1 for a miss. */
function circleDistance(e, x, y, dirX, dirY, maxDist) {
  const ox = Collider.offsetX[e] || 0;
  const oy = Collider.offsetY[e] || 0;
  let cx = Transform.x[e] + ox;
  let cy = Transform.y[e] + oy;
  if (ox !== 0 || oy !== 0) {
    const c = Transform.rotC[e];
    const s = Transform.rotS[e];
    cx = Transform.x[e] + c * ox - s * oy;
    cy = Transform.y[e] + s * ox + c * oy;
  }
  const radius = Collider.radius[e];
  const toX = cx - x;
  const toY = cy - y;
  const toSq = toX * toX + toY * toY;
  if (toSq > (maxDist + radius) * (maxDist + radius)) return -1;
  const radiusSq = radius * radius;
  const projection = toX * dirX + toY * dirY;
  if (projection < 0) return toSq < radiusSq ? 0 : -1;
  const offX = cx - (x + dirX * projection);
  const offY = cy - (y + dirY * projection);
  const offSq = offX * offX + offY * offY;
  if (offSq > radiusSq) return -1;
  const distance = projection - Math.sqrt(radiusSq - offSq);
  if (distance > maxDist) return -1;
  return distance < 0 ? 0 : distance;
}

/** The distance along the ray to a box, turned with its entity: 0 from inside it, -1 for a miss, NaN along an edge. */
function boxDistance(e, x, y, dirX, dirY, maxDist) {
  const c = Transform.rotC[e];
  if (c !== 1) {
    const s = Transform.rotS[e];
    const relX = x - Transform.x[e];
    const relY = y - Transform.y[e];
    x = Transform.x[e] + c * relX + s * relY;
    y = Transform.y[e] + c * relY - s * relX;
    [dirX, dirY] = [c * dirX + s * dirY, c * dirY - s * dirX];
  }
  const boxX = Transform.x[e] + (Collider.offsetX[e] || 0);
  const boxY = Transform.y[e] + (Collider.offsetY[e] || 0);
  const halfW = Collider.width[e] * 0.5;
  const halfH = Collider.height[e] * 0.5;
  const invX = dirX !== 0 ? 1 / dirX : Infinity;
  const invY = dirY !== 0 ? 1 / dirY : Infinity;
  const t1 = (boxX - halfW - x) * invX;
  const t2 = (boxX + halfW - x) * invX;
  const t3 = (boxY - halfH - y) * invY;
  const t4 = (boxY + halfH - y) * invY;
  const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4));
  const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4));
  if (tmax < 0 || tmin > tmax) return -1;
  if (tmin < 0) return 0;
  return tmin > maxDist ? -1 : tmin;
}

/** The distance along the ray to a polygon, or to the nearest fixture of a compound one; -1 for a miss. */
export function polygonDistance(e, x, y, dirX, dirY, maxDist) {
  const ox = Collider.offsetX[e] || 0;
  const oy = Collider.offsetY[e] || 0;
  const c = Transform.rotC[e];
  const s = Transform.rotS[e];
  const px = Transform.x[e] + c * ox - s * oy;
  const py = Transform.y[e] + s * ox + c * oy;
  const piece = (of, count, base) => (count < 3 ? -1 : rayPolygonIntersect(
    x, y, dirX, dirY, px, py, c, s, of[0], of[1], of[2], of[3], count, base, maxDist,
  ));
  if (!(Collider.fixtureCount[e] > 0 && ColliderFixture.active)) {
    const own = [Collider.polyVertexX, Collider.polyVertexY, Collider.polyNormalX, Collider.polyNormalY];
    return piece(own, Collider.polyCount[e], e * VERTS);
  }
  const pieces = [ColliderFixture.vertexX, ColliderFixture.vertexY, ColliderFixture.normalX, ColliderFixture.normalY];
  let best = -1;
  let guard = 0;
  for (let fi = ColliderFixture.headOf(e); fi !== 0xffff && guard++ < ColliderFixture.maxCount; fi = ColliderFixture.next[fi]) {
    if (!ColliderFixture.active[fi]) continue;
    const d = piece(pieces, ColliderFixture.vertCount[fi], fi * VERTS);
    if (d >= 0 && (best < 0 || d < best)) best = d;
  }
  return best;
}

function shapeDistance(e, x, y, dirX, dirY, maxDist) {
  const shape = Collider.shapeType[e];
  if (shape === SHAPE_CIRCLE) return circleDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === SHAPE_BOX) return boxDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === SHAPE_POLYGON) return polygonDistance(e, x, y, dirX, dirY, maxDist);
  if (shape === SHAPE_CHAIN) return ChainPoints.rayDistance(e, x, y, dirX, dirY, maxDist);
  return -1;
}

/**
 * The first collider on a bullet's step, of the layers in `hits`, cell by cell: { entity (-1: none), distance }. One that
 * `leftOut(entity, distance)` tells is passed by.
 */
function castStep(x, y, dirX, dirY, length, shooter, shooterLife, hits, leftOut = () => false) {
  const { invCellSize, cellSize, gridWidth: cols, gridHeight: rows } = Grid;
  const endX = Math.floor((x + dirX * length) * invCellSize);
  const endY = Math.floor((y + dirY * length) * invCellSize);
  const stepX = dirX >= 0 ? 1 : -1;
  const stepY = dirY >= 0 ? 1 : -1;
  let cx = Math.floor(x * invCellSize);
  let cy = Math.floor(y * invCellSize);
  let tMaxX = dirX !== 0 ? Math.abs(((stepX > 0 ? cx + 1 : cx) * cellSize - x) / dirX) : Infinity;
  let tMaxY = dirY !== 0 ? Math.abs(((stepY > 0 ? cy + 1 : cy) * cellSize - y) / dirY) : Infinity;
  const tDeltaX = dirX !== 0 ? cellSize / Math.abs(dirX) : Infinity;
  const tDeltaY = dirY !== 0 ? cellSize / Math.abs(dirY) : Infinity;
  let entity = -1;
  let distance = length;
  for (let steps = 0; steps < cols + rows; steps++) {
    if (cx >= 0 && cx < cols && cy >= 0 && cy < rows) {
      const cell = cy * cols + cx;
      const count = Grid._gridCounts[cell * Grid.cellByteSize];
      const base = cell * Grid._cellIdStride + Grid._headerIds;
      for (let k = 0; k < count; k++) {
        const e = Grid._gridEntities[base + k];
        // The shooter, unless it died since: its slot may be another entity's by now.
        if (e === shooter && (Transform.life[e] & 0xffff) === shooterLife) continue;
        if (Transform.active[e] !== 1 || !Collider.active[e]) continue; // nor one whose despawn is running
        if ((hits & (1 << Collider.collisionLayer[e])) === 0) continue;
        const d = shapeDistance(e, x, y, dirX, dirY, distance);
        // A trigger blocks nothing: the bullet flies through it.
        if (d >= 0 && d < distance && !Collider.isTrigger[e] && !leftOut(e, d)) {
          distance = d;
          entity = e;
        }
      }
    }
    if (distance <= Math.min(tMaxX, tMaxY)) break;
    if (cx === endX && cy === endY) break;
    if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }
  }
  return { entity, distance };
}

/** Whether a step stays in one cell with nobody in it, or outside the grid: it casts nothing (wasm/bulletTick.c quiet_step). */
function quietStep(x, y, dirX, dirY, length) {
  const { invCellSize, gridWidth: cols, gridHeight: rows } = Grid;
  const cx = Math.floor(x * invCellSize);
  const cy = Math.floor(y * invCellSize);
  if (cx !== Math.floor((x + dirX * length) * invCellSize) || cy !== Math.floor((y + dirY * length) * invCellSize)) return false;
  return !(cx >= 0 && cx < cols && cy >= 0 && cy < rows) || Grid._gridCounts[(cy * cols + cx) * Grid.cellByteSize] === 0;
}

/** What `pierce` holds: how many are left, whether it has gone through somebody, whether it waits for the room of an impact. */
const PIERCE_LEFT = 0xff;
const PIERCED = 0x100;
const WAITS = 0x200;

/** Whom a bullet remembers: an entity in one of its lives (the id's 20 bits, the life's low 12). */
const lifeOf = (e) => (e | (Transform.life[e] << 20)) >>> 0;
const NOBODY = 0xffffffff;
/** How far ahead of a step's start its bits count, px: a bullet waits where a float32 can hold it. */
const A_HAIR = 1 / 16;

/** What a bullet never goes through: a chain, and what the physics holds still. */
function isWall(e) {
  if (Collider.shapeType[e] === SHAPE_CHAIN) return true;
  return Boolean(RigidBody.static) && (RigidBody.static[e] !== 0 || RigidBody.active[e] === 0);
}

/**
 * The step of a bullet that goes through what it hits: `tell(entity, x, y)` for each on its way, nearest first and none
 * twice, while `hasRoom()`; with none left it waits there. Leaves the bullet where the step ended, and tells whether it is
 * still in flight.
 */
function pierceStep(i, px, py, dx, dy, length, hasRoom, tell) {
  const bc = BulletComponent;
  const memory = bc.through.subarray(i * 8, i * 8 + 8); // the last seven it went through, then a bit for those before
  bc.pierce[i] &= ~WAITS;
  let left = bc.pierce[i] & PIERCE_LEFT;
  if ((bc.pierce[i] & PIERCED) === 0) memory.fill(NOBODY).fill(0, 7);
  const now = new Set();
  const before = memory.slice(); // as the step began: every cast of it is from there
  let met = 0; // the bits of those who hold the bullet there
  let held = -1; // those of them that stay: all, until a cast has seen everybody
  let older = 0; // the bits of those who leave the last seven in this step
  const wentThrough = (e, d) => {
    if (now.has(e) || before.subarray(0, 7).includes(lifeOf(e))) return true;
    const bit = d <= A_HAIR ? before[7] & (1 << (lifeOf(e) & 31)) : 0;
    met |= bit;
    return bit !== 0;
  };
  let flying = true;
  let [toX, toY] = [px, py]; // its last hit of the step, where it waits when there is no room for the next one
  for (;;) {
    const { entity, distance } = castStep(px, py, bc.bulletRotC[i], bc.bulletRotS[i], length, bc.ownerId[i], bc.ownerLife[i],
      bc.hits[i], wentThrough);
    if (entity < 0) {
      [toX, toY] = [px + dx, py + dy];
      held = met;
    } else if (!hasRoom()) {
      bc.pierce[i] |= WAITS;
    }
    if (entity < 0 || !hasRoom()) break;
    const t = Math.min(distance / length, 1);
    [toX, toY] = [px + dx * t, py + dy * t];
    tell(entity, toX, toY);
    now.add(entity);
    if (left === 0 || isWall(entity)) {
      flying = false;
      break;
    }
    left--;
    if (memory[6] !== NOBODY) older |= 1 << (memory[6] & 31);
    memory.copyWithin(1, 0, 6);
    memory[0] = lifeOf(entity);
    bc.pierce[i] = left | PIERCED;
  }
  memory[7] = (before[7] & held) | older;
  bc.x[i] = toX;
  bc.y[i] = toY;
  return flying;
}

/** The last tick's impacts, as the kernel keeps its own. */
let impactData = new Float32Array(0);

/** BulletPool.tick in JS. */
export function bulletTickJs(dtRatio, activeData, maxImpacts) {
  const bc = BulletComponent;
  const dt = dtRatio * (1 / 60);
  const cap = maxImpacts;
  if (impactData.length < cap * 6) impactData = new Float32Array(cap * 6);
  let live = 0;
  let impacts = 0;
  const writeImpact = (i, entity, x, y) => {
    const owner = bc.ownerId[i];
    // Nobody's bullet, or somebody's who died since the shot.
    const none = owner === entityIdNone || (Transform.life[owner] & 0xffff) !== bc.ownerLife[i];
    const typeAndLife = bc.shooterEntityType[i] + (Transform.life[entity] & 0xffff) * 256;
    impactData.set([entity, bc.damage[i], x, y, none ? -1 : owner, typeAndLife], impacts * 6);
    impacts++;
  };
  for (let i = 0; i < BulletPool.maxCount; i++) {
    if (!bc.active[i]) continue;
    const px = bc.x[i];
    const py = bc.y[i];
    const dx = bc.vx[i] * dt;
    const dy = bc.vy[i] * dt;
    const length = bc.speed[i] * dt;
    const waits = (bc.pierce[i] & WAITS) !== 0 && bc.prevX[i] === px && bc.prevY[i] === py;
    bc.prevX[i] = px;
    bc.prevY[i] = py;
    const tell = (entity, x, y) => writeImpact(i, entity, x, y);
    // The frame's impacts are full: who hits waits where it is, and one that waited already is not cast again while
    // somebody is near its step, whoever that is by now.
    if (cap > 0 && impacts === cap) {
      if (length <= 1e-6 || quietStep(px, py, bc.bulletRotC[i], bc.bulletRotS[i], length)) {
        bc.x[i] = px + dx;
        bc.y[i] = py + dy;
      } else if (!waits) {
        pierceStep(i, px, py, dx, dy, length, () => false, tell);
      }
      activeData[++live] = i;
      continue;
    }
    const hit = length > 1e-6
      ? castStep(px, py, bc.bulletRotC[i], bc.bulletRotS[i], length, bc.ownerId[i], bc.ownerLife[i], bc.hits[i])
      : null;
    if (hit === null || hit.entity < 0) {
      bc.x[i] = px + dx;
      bc.y[i] = py + dy;
      activeData[++live] = i;
      continue;
    }
    // A cap of 0 tells nobody of a hit, and nothing is gone through.
    if (cap > 0 && (bc.pierce[i] & (PIERCE_LEFT | PIERCED)) !== 0) {
      if (pierceStep(i, px, py, dx, dy, length, () => impacts < cap, tell)) {
        activeData[++live] = i;
        continue;
      }
    } else {
      const t = Math.min(hit.distance / length, 1);
      bc.x[i] = px + dx * t;
      bc.y[i] = py + dy * t;
      if (cap > 0) writeImpact(i, hit.entity, px + dx * t, py + dy * t);
    }
    bc.active[i] = 0;
    BulletPool.returnToPool(i);
  }
  activeData[0] = live;
  return { activeCount: live, impactWrite: impacts, impacts: impactData };
}

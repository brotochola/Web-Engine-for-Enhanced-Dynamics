/**
 * The bullet tick kernel (E-76 W19, wasm/bulletTick.c), shared by its test and its bench.
 *
 * `bulletWorld` lays every column BulletPool.tick reads and writes in one shared WebAssembly.Memory, as the engine block
 * holds them: the bullets, Transform, Collider with `fixtures` pieces and `chainPoints` points (none by default), the
 * spatial grid (16-bit ids, or 32-bit with `idBytes` 4, the owners too), and the kernel's own regions (the active list at
 * the pool's slot width, u32 past 65 535 bullets, and impacts it writes, the returned list, its stamps, results and
 * table). It binds them where the shipped code reads them, so the JS tick (tests/reference/bulletTickJs.mjs) runs on the
 * same bytes the kernel reads; `bind` points them back at this world.
 */
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { Grid } from '../../src/core/grid.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { BULLET_TICK_SLOTS, bindBulletTick } from '../../src/core/bulletTickClient.js';

const MAX_POLYGON_VERTICES = 8;
const NO_FIXTURE = 0xffff;

/**
 * @param {{ bullets: number, entities: number, cols: number, rows: number, cellSize: number, perCell: number,
 *   impacts: number, idBytes?: number, fixtures?: number, chainPoints?: number }} size
 */
export function bulletWorld({
  bullets, entities, cols, rows, cellSize, perCell, impacts, idBytes = 2, fixtures = 0, chainPoints = 0,
}) {
  const Ids = idBytes === 4 ? Uint32Array : Uint16Array;
  const Slots = bullets > 65535 ? Uint32Array : Uint16Array;
  const cellByteSize = 4 + perCell * idBytes;
  const parts = [
    ['bActive', Uint8Array, bullets], ['bX', Float32Array, bullets], ['bY', Float32Array, bullets],
    ['bPrevX', Float32Array, bullets], ['bPrevY', Float32Array, bullets], ['bVx', Float32Array, bullets],
    ['bVy', Float32Array, bullets], ['bSpeed', Float32Array, bullets], ['bRotC', Float32Array, bullets],
    ['bRotS', Float32Array, bullets], ['bDamage', Float32Array, bullets], ['bOwner', Ids, bullets],
    ['bShooter', Uint8Array, bullets], ['bOwnerLife', Uint16Array, bullets],
    ['tActive', Uint8Array, entities], ['tX', Float32Array, entities], ['tY', Float32Array, entities],
    ['tRotC', Float32Array, entities], ['tRotS', Float32Array, entities], ['tLife', Int32Array, entities],
    ['cActive', Uint8Array, entities], ['cShape', Uint8Array, entities], ['cLayer', Uint8Array, entities],
    ['cOffX', Float32Array, entities], ['cOffY', Float32Array, entities], ['cRadius', Float32Array, entities],
    ['cWidth', Float32Array, entities], ['cHeight', Float32Array, entities], ['cPolyCount', Uint8Array, entities],
    ['cFixtureCount', Uint16Array, entities],
    ['cPvx', Float32Array, entities * MAX_POLYGON_VERTICES], ['cPvy', Float32Array, entities * MAX_POLYGON_VERTICES],
    ['cPnx', Float32Array, entities * MAX_POLYGON_VERTICES], ['cPny', Float32Array, entities * MAX_POLYGON_VERTICES],
    ['cTrigger', Uint8Array, entities],
    ['fActive', Uint8Array, fixtures], ['fNext', Uint16Array, fixtures], ['fVertCount', Uint8Array, fixtures],
    ['fVx', Float32Array, fixtures * MAX_POLYGON_VERTICES], ['fVy', Float32Array, fixtures * MAX_POLYGON_VERTICES],
    ['fNx', Float32Array, fixtures * MAX_POLYGON_VERTICES], ['fNy', Float32Array, fixtures * MAX_POLYGON_VERTICES],
    ['fHead', Uint16Array, entities],
    ['pXY', Float32Array, chainPoints * 2], ['pBegin', Int32Array, entities], ['pCount', Uint16Array, entities],
    ['pLoop', Uint8Array, entities],
    ['grid', Uint8Array, cols * rows * cellByteSize],
    ['activeOut', Slots, bullets + 1], ['impacts', Float32Array, impacts * 6],
    ['returned', Uint32Array, bullets], ['stamp', Uint32Array, entities],
    ['results', Int32Array, 4], ['table', Uint32Array, BULLET_TICK_SLOTS.length],
  ];
  let top = 64;
  const offsets = {};
  for (const [name, Ctor, len] of parts) {
    top = (top + 63) & ~63;
    offsets[name] = top;
    top += len * Ctor.BYTES_PER_ELEMENT;
  }
  const pages = Math.ceil(top / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const v = {};
  for (const [name, Ctor, len] of parts) v[name] = new Ctor(memory.buffer, offsets[name], len);
  v.fHead.fill(NO_FIXTURE);
  v.pBegin.fill(-1);

  /** Point the components, the grid and the pool at this world (several worlds can share a page). */
  const bind = () => {
    const bc = BulletComponent;
    bc.active = v.bActive;
    bc.x = v.bX;
    bc.y = v.bY;
    bc.prevX = v.bPrevX;
    bc.prevY = v.bPrevY;
    bc.vx = v.bVx;
    bc.vy = v.bVy;
    bc.speed = v.bSpeed;
    bc.bulletRotC = v.bRotC;
    bc.bulletRotS = v.bRotS;
    bc.damage = v.bDamage;
    bc.ownerId = v.bOwner;
    bc.shooterEntityType = v.bShooter;
    bc.ownerLife = v.bOwnerLife;
    Transform.active = v.tActive;
    Transform.x = v.tX;
    Transform.y = v.tY;
    Transform.rotC = v.tRotC;
    Transform.rotS = v.tRotS;
    Transform.life = v.tLife;
    Collider.active = v.cActive;
    Collider.shapeType = v.cShape;
    Collider.collisionLayer = v.cLayer;
    Collider.offsetX = v.cOffX;
    Collider.offsetY = v.cOffY;
    Collider.radius = v.cRadius;
    Collider.width = v.cWidth;
    Collider.height = v.cHeight;
    Collider.polyCount = v.cPolyCount;
    Collider.fixtureCount = v.cFixtureCount;
    Collider.polyVertexX = v.cPvx;
    Collider.polyVertexY = v.cPvy;
    Collider.polyNormalX = v.cPnx;
    Collider.polyNormalY = v.cPny;
    Collider.isTrigger = v.cTrigger;
    // A scene without a pool has none of its columns.
    const fx = fixtures > 0 ? v : {};
    ColliderFixture.active = fx.fActive ?? null;
    ColliderFixture.next = fx.fNext ?? null;
    ColliderFixture.vertCount = fx.fVertCount ?? null;
    ColliderFixture.vertexX = fx.fVx ?? null;
    ColliderFixture.vertexY = fx.fVy ?? null;
    ColliderFixture.normalX = fx.fNx ?? null;
    ColliderFixture.normalY = fx.fNy ?? null;
    ColliderFixture.head = fx.fHead ?? null;
    ColliderFixture.maxCount = fixtures;
    ColliderFixture._entityCount = entities;
    const ch = chainPoints > 0 ? v : {};
    ChainPoints.xy = ch.pXY ?? null;
    ChainPoints.begin = ch.pBegin ?? null;
    ChainPoints.count = ch.pCount ?? null;
    ChainPoints.loop = ch.pLoop ?? null;
    Grid.cellSize = cellSize;
    Grid.invCellSize = 1 / cellSize;
    Grid.gridWidth = cols;
    Grid.gridHeight = rows;
    Grid.totalCells = cols * rows;
    Grid.maxEntitiesPerCell = perCell;
    Grid.cellByteSize = cellByteSize;
    Grid._cellIdStride = cellByteSize / idBytes;
    Grid._headerIds = 4 / idBytes;
    Grid._gridCounts = v.grid;
    Grid._gridEntities = new Ids(memory.buffer, offsets.grid, (cols * rows * cellByteSize) / idBytes);
    BulletPool.maxCount = bullets;
  };
  bind();

  /** Insert entity e into every cell its box (centre, half extents) overlaps, as the spatial workers do. */
  const insert = (e, cx, cy, half, halfY = half) => {
    const c0 = Math.max(0, Math.floor((cx - half) / cellSize));
    const c1 = Math.min(cols - 1, Math.floor((cx + half) / cellSize));
    const r0 = Math.max(0, Math.floor((cy - halfY) / cellSize));
    const r1 = Math.min(rows - 1, Math.floor((cy + halfY) / cellSize));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * cols + c;
        const n = v.grid[cell * cellByteSize];
        if (n >= perCell) continue;
        Grid._gridEntities[cell * (cellByteSize / idBytes) + 4 / idBytes + n] = e;
        v.grid[cell * cellByteSize] = n + 1;
      }
    }
  };
  let usedFixtures = 0;
  let usedPoints = 0;
  /** Entity e as a compound polygon of these convex pieces, each [[x, y], ...] with its inside on the left. */
  const compound = (e, pieces) => {
    v.cShape[e] = 2;
    v.cFixtureCount[e] = pieces.length;
    for (const points of pieces) {
      const fi = usedFixtures++;
      v.fActive[fi] = 1;
      v.fNext[fi] = v.fHead[e];
      v.fHead[e] = fi;
      v.fVertCount[fi] = points.length;
      points.forEach(([x, y], k) => {
        const [x1, y1] = points[(k + 1) % points.length];
        const length = Math.sqrt((x1 - x) ** 2 + (y1 - y) ** 2);
        const at = fi * MAX_POLYGON_VERTICES + k;
        v.fVx[at] = x;
        v.fVy[at] = y;
        v.fNx[at] = (y1 - y) / length;
        v.fNy[at] = (x - x1) / length;
      });
    }
  };
  /** Entity e as a chain through these points, [[x, y], ...], solid on the right of its way. */
  const chain = (e, points, loop) => {
    v.cShape[e] = 3;
    v.pBegin[e] = usedPoints;
    v.pCount[e] = points.length;
    v.pLoop[e] = loop ? 1 : 0;
    v.pXY.set(points.flat(), usedPoints * 2);
    usedPoints += points.length;
  };
  return {
    memory, views: v, offsets, insert, bind, compound, chain,
    layout: {
      tableByte: offsets.table, resultsByte: offsets.results, returnedByte: offsets.returned,
      stampByte: offsets.stamp, activeByte: offsets.activeOut, impactsByte: offsets.impacts,
      bullets, entities, impacts,
    },
  };
}

/** The bullet tick's variants (one walk, the same bytes): the engine ships bullet_tick_lean, the others are the test
 * module's (N-303 CR-11). */
export const BULLET_TICK_VARIANTS = ['bullet_tick', 'bullet_tick_hoist', 'bullet_tick_nostamp', 'bullet_tick_lean'];
const VARIANTS_URL = new URL('../fixtures/wasm/bulletTick.wasm', import.meta.url);

/** The kernel on that world, as the particle worker binds it: the engine's tick, or a variant from the test module. */
export function bindBullets(w, variant) {
  if (variant === undefined || variant === 'bullet_tick_lean') return bindBulletTick(w.memory, w.layout, variant);
  if (!BULLET_TICK_VARIANTS.includes(variant)) throw new Error(`bulletTick: no variant ${variant}`);
  return bindBulletTick(w.memory, w.layout, variant, VARIANTS_URL);
}

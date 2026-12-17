/**
 * One world, two engines: WeedJS's columns and spatial grid (what Ray and Grid read) and a Box2D world in the shipped
 * WASM, built from the same list of shapes (gridQueryParity.test.js).
 *
 * The WeedJS side is filled through the engine's own setters where the shape needs geometry (Collider.makePolygon,
 * Collider.replacePolygons, Collider.setChain: their hulls, normals, centroids and bounds), and binned into the grid
 * as the spatial workers bin it: each entity in every cell its getColliderBounds box overlaps (spatialBoxBounds.test.js
 * holds the spatial passes equal to getColliderBounds), with the passes' truncation and clamping.
 *
 * The Box2D side is made as the physics worker makes each body (weedjsPost.js createBodyForEntity): static bodies, the
 * category 1 << collisionLayer, the mask collisionMask, a polygon's skin its Collider.radius, a compound body shapeless
 * with one polygon a fixture and the entity's filter set after, a chain from its points plus the offset. Each body gets
 * the float32 position and rotation the WeedJS columns hold (body_set_transform), as the engine turns a body; px are
 * Box2D's length units (lengthUnitsPerMeter 100, the engine's default).
 */
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { Grid } from '../../src/core/grid.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { getColliderBounds } from '../../src/util/colliderUtils.js';
import { MAX_POLYGON_VERTICES, ShapeType } from '../../src/util/configDefaults.js';
import { instantiateBox2dWasm } from './box2dWasmInstance.mjs';

const BOX2D_EXPORTS = [
  'create_world', 'bind_game_buffers', 'create_body', 'create_body_box', 'create_body_circle', 'create_body_polygon',
  'body_add_shape_polygon', 'body_set_chain', 'body_set_filter', 'body_set_transform', 'malloc',
  'cast_ray_closest', 'cast_ray_all', 'overlap_circle', 'overlap_aabb', 'overlap_box',
  'get_query_slots_byte_offset', 'get_query_hits_byte_offset', 'get_query_capacity', 'get_ray_hit_capacity',
  'get_query_hit_float_stride',
];
const STATIC_BODY = 0;
const MAX_FIXTURES = 64;
const MAX_CHAIN_POINTS = 1024;
const NO_FIXTURE = 0xffff;

/**
 * @typedef {object} ShapeSpec
 * @property {'circle'|'box'|'polygon'|'compound'|'chain'} kind
 * @property {number} x
 * @property {number} y
 * @property {number} [angle] radians
 * @property {number} [ox] the collider's offset, in the body's frame
 * @property {number} [oy]
 * @property {number} [r] circle radius
 * @property {number} [w] box width
 * @property {number} [h] box height
 * @property {number[]} [points] polygon (counter-clockwise, as makePolygon takes it) or chain points, flat x, y
 * @property {number[][]} [polys] a compound body's convex pieces, flat x, y each
 * @property {boolean} [loop] chain: a loop, or open with ghost end points
 * @property {number} [skin] polygon skin (Collider.radius on a polygon)
 * @property {number} [layer] collisionLayer 0..31
 * @property {number} [mask] collisionMask (default every layer)
 * @property {number} [group] collisionGroupIndex
 * @property {boolean} [sensor] isTrigger
 */

/** Ray, Grid and the components hold this world; one Box2D world holds the same bodies. */
export function buildTwinWorlds(specs, { worldW = 1536, worldH = 1024, cellSize = 128, perCell = 48 } = {}) {
  const n = specs.length;
  bindWeedColumns(n);
  for (let i = 0; i < n; i++) placeWeedEntity(i, specs[i]);
  binIntoGrid(n, worldW, worldH, cellSize, perCell);
  const box2d = buildBox2dWorld(specs);
  return { n, specs, box2d };
}

/** The component columns Ray, the Grid and the setters read, for n entities (no scene, no workers). */
export function bindWeedColumns(n) {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(n)), n);
  // The pose columns are bound apart from the component block in a scene (bindPoseColumns); here plain arrays.
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Transform.rotC = new Float32Array(n).fill(1);
  Transform.rotS = new Float32Array(n);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(n)), n);
  ColliderFixture.initializeArrays(
    new SharedArrayBuffer(ColliderFixture.getBufferSize(MAX_FIXTURES, n)), MAX_FIXTURES, n,
  );
  const freeList = new Uint16Array(new SharedArrayBuffer(MAX_FIXTURES * 2));
  const freeListTop = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(freeListTop, freeList, MAX_FIXTURES, 1);
  ColliderFixture.initialize(MAX_FIXTURES);
  ColliderFixture.initializeFreeList(freeList.buffer, freeListTop.buffer);
  ChainPoints.initializeArrays(
    new SharedArrayBuffer(ChainPoints.getBufferSize(MAX_CHAIN_POINTS, n)), MAX_CHAIN_POINTS, n,
  );
  ChainPoints.lengthUnitsPerMeter = 100;
}

function placeWeedEntity(i, s) {
  const angle = s.angle ?? 0;
  Transform.active[i] = 1;
  Transform.x[i] = s.x;
  Transform.y[i] = s.y;
  Transform.rotC[i] = Math.cos(angle);
  Transform.rotS[i] = Math.sin(angle);
  Collider.active[i] = 1;
  Collider.offsetX[i] = s.ox ?? 0;
  Collider.offsetY[i] = s.oy ?? 0;
  Collider.collisionLayer[i] = s.layer ?? 0;
  Collider.collisionMask[i] = s.mask ?? 0xffffffff;
  Collider.collisionGroupIndex[i] = s.group ?? 0;
  Collider.isTrigger[i] = s.sensor ? 1 : 0;
  if (s.kind === 'circle') {
    Collider.shapeType[i] = ShapeType.Circle;
    Collider.radius[i] = s.r;
  } else if (s.kind === 'box') {
    Collider.shapeType[i] = ShapeType.Box;
    Collider.width[i] = s.w;
    Collider.height[i] = s.h;
  } else if (s.kind === 'polygon') {
    assert.ok(Collider.makePolygon(i, s.points), `entity ${i}: makePolygon refused ${s.points}`);
    Collider.radius[i] = s.skin ?? 0; // after makePolygon, which clears a radius left from another shape
  } else if (s.kind === 'compound') {
    assert.ok(Collider.replacePolygons(i, s.polys), `entity ${i}: replacePolygons ${ColliderFixture.lastReplaceError.code}`);
    Collider.radius[i] = s.skin ?? 0;
  } else if (s.kind === 'chain') {
    const xy = Float32Array.from(s.points);
    assert.ok(Collider.setChain(i, xy, xy.length / 2, s.loop), `entity ${i}: setChain ${ChainPoints.lastError.code}`);
  } else {
    throw new Error(`unknown shape kind ${s.kind}`);
  }
}

/** The spatial passes' binning (spatialWorker.js, the full rebuild): every cell of the collider's bounds box. */
function binIntoGrid(n, worldW, worldH, cellSize, perCell) {
  const cols = Math.ceil(worldW / cellSize);
  const rows = Math.ceil(worldH / cellSize);
  Grid.cellSize = cellSize;
  Grid.invCellSize = 1 / cellSize;
  Grid.gridWidth = cols;
  Grid.gridHeight = rows;
  Grid.totalCells = cols * rows;
  Grid.maxEntitiesPerCell = perCell;
  Grid.cellByteSize = 4 + perCell * 2;
  Grid._cellIdStride = Grid.cellByteSize / 2;
  Grid._headerIds = 2;
  const cells = new ArrayBuffer(Grid.totalCells * Grid.cellByteSize);
  Grid._gridCounts = new Uint8Array(cells);
  Grid._gridEntities = new Uint16Array(cells);
  const inv = Grid.invCellSize;
  const bounds = { posX: 0, posY: 0, halfW: 0, halfH: 0 };
  const clamp = (v, max) => (v < 0 ? 0 : v > max ? max : v);
  for (let i = 0; i < n; i++) {
    getColliderBounds(i, bounds);
    const c0 = clamp(((bounds.posX - bounds.halfW) * inv) | 0, cols - 1);
    const c1 = clamp(((bounds.posX + bounds.halfW) * inv) | 0, cols - 1);
    const r0 = clamp(((bounds.posY - bounds.halfH) * inv) | 0, rows - 1);
    const r1 = clamp(((bounds.posY + bounds.halfH) * inv) | 0, rows - 1);
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        assert.ok(Grid.addEntityToCell(row * cols + col, i), `cell ${col}, ${row} is full`);
      }
    }
  }
}

function buildBox2dWorld(specs) {
  const { fn, memory } = instantiateBox2dWasm(BOX2D_EXPORTS, { pages: 1024 });
  // Gravity 0, 100 px a metre (the engine's lengthUnitsPerMeter), one worker.
  const world = fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(world, 'create_world failed');
  assert.ok(fn('bind_game_buffers')(specs.length + 8, 0), 'bind_game_buffers failed');
  const scratch = fn('malloc')(MAX_CHAIN_POINTS * 8);
  const heap = () => new Float32Array(memory.buffer);
  const material = [1, 0.3, 0, 0, 0, 1, 0, 0, 0]; // density, friction, restitution, damping x2, gravity, velocity x3

  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const layer = Collider.collisionLayer[i];
    const category = layer <= 31 ? 1 << layer : 1; // weedjsPost.js categoryBitsFor
    const mask = Collider.collisionMask[i] | 0;
    const group = Collider.collisionGroupIndex[i] | 0;
    const sensor = Collider.isTrigger[i];
    const x = Transform.x[i];
    const y = Transform.y[i];
    const ox = Collider.offsetX[i];
    const oy = Collider.offsetY[i];
    const filter = [category, mask, group, 0, i]; // category, mask, group, fixedRotation, entity
    let slot;
    if (s.kind === 'circle') {
      slot = fn('create_body_circle')(world, STATIC_BODY, x, y, 0, Collider.radius[i], ox, oy, ...material, sensor, 0, ...filter);
    } else if (s.kind === 'box') {
      slot = fn('create_body_box')(
        world, STATIC_BODY, x, y, 0, Collider.width[i] * 0.5, Collider.height[i] * 0.5, ox, oy, ...material, sensor, 0, ...filter,
      );
    } else if (s.kind === 'polygon') {
      const count = Collider.polyCount[i];
      const f32 = heap();
      for (let v = 0; v < count; v++) {
        f32[(scratch >> 2) + v * 2] = Collider.polyVertexX[i * MAX_POLYGON_VERTICES + v];
        f32[(scratch >> 2) + v * 2 + 1] = Collider.polyVertexY[i * MAX_POLYGON_VERTICES + v];
      }
      slot = fn('create_body_polygon')(
        world, STATIC_BODY, x, y, 0, scratch, count, ox, oy, ...material, sensor, 0, ...filter, Collider.radius[i],
      );
    } else {
      slot = fn('create_body')(world, STATIC_BODY, x, y, 0, 0, 0, 1, 0, 0, 0, 0, i);
      if (s.kind === 'compound') {
        for (let f = ColliderFixture.headOf(i); f !== NO_FIXTURE; f = ColliderFixture.next[f]) {
          const count = ColliderFixture.vertCount[f];
          const f32 = heap();
          for (let v = 0; v < count; v++) {
            f32[(scratch >> 2) + v * 2] = ColliderFixture.vertexX[f * MAX_POLYGON_VERTICES + v];
            f32[(scratch >> 2) + v * 2 + 1] = ColliderFixture.vertexY[f * MAX_POLYGON_VERTICES + v];
          }
          fn('body_add_shape_polygon')(slot, scratch, count, ox, oy, Collider.radius[i]);
        }
        // body_add_shape_polygon makes each piece with Box2D's default filter; the entity's comes with a FILTER sync.
        fn('body_set_filter')(slot, category, mask, group);
      } else {
        const begin = ChainPoints.begin[i];
        const count = ChainPoints.count[i];
        const f32 = heap();
        for (let v = 0; v < count; v++) {
          f32[(scratch >> 2) + v * 2] = ChainPoints.xy[(begin + v) * 2] + ox;
          f32[(scratch >> 2) + v * 2 + 1] = ChainPoints.xy[(begin + v) * 2 + 1] + oy;
        }
        fn('body_set_chain')(slot, scratch, count, ChainPoints.loop[i], 0.3, 0, category, mask, group);
      }
    }
    assert.equal(slot, i, `Box2D body for entity ${i} (${s.kind})`);
    fn('body_set_transform')(slot, x, y, Transform.rotC[i], Transform.rotS[i]);
  }

  const hitsByte = fn('get_query_hits_byte_offset')();
  const slotsByte = fn('get_query_slots_byte_offset')();
  const stride = fn('get_query_hit_float_stride')();
  const slotList = (count) => Array.from(new Int32Array(memory.buffer, slotsByte, count));
  const rayLength = (dx, dy) => {
    const fx = Math.fround(dx);
    const fy = Math.fround(dy);
    return Math.sqrt(fx * fx + fy * fy);
  };
  return {
    rayCapacity: fn('get_ray_hit_capacity')(),
    queryCapacity: fn('get_query_capacity')(),
    /** castRayClosest from (ox, oy) to (ex, ey): { entity, fraction, distance, x, y, nx, ny } or null. */
    closest(ox, oy, ex, ey, category = 1, mask = 0xffffffff) {
      const dx = ex - ox;
      const dy = ey - oy;
      if (fn('cast_ray_closest')(world, ox, oy, dx, dy, category, mask) === 0) return null;
      const h = new Float32Array(memory.buffer, hitsByte, stride);
      return { entity: h[0] | 0, fraction: h[1], distance: h[1] * rayLength(dx, dy), x: h[2], y: h[3], nx: h[4], ny: h[5] };
    },
    /** castRayAll: one hit per shape crossed, in the order Box2D reports them. */
    all(ox, oy, ex, ey, category = 1, mask = 0xffffffff) {
      const dx = ex - ox;
      const dy = ey - oy;
      const count = fn('cast_ray_all')(world, ox, oy, dx, dy, category, mask);
      const h = new Float32Array(memory.buffer, hitsByte, count * stride);
      const len = rayLength(dx, dy);
      const out = [];
      for (let k = 0; k < count; k++) {
        out.push({ entity: h[k * stride] | 0, fraction: h[k * stride + 1], distance: h[k * stride + 1] * len });
      }
      return out;
    },
    overlapCircle(cx, cy, radius, category = 1, mask = 0xffffffff) {
      return slotList(fn('overlap_circle')(world, cx, cy, radius, category, mask));
    },
    overlapAabb(x0, y0, x1, y1, category = 1, mask = 0xffffffff) {
      return slotList(fn('overlap_aabb')(world, x0, y0, x1, y1, category, mask));
    },
    overlapBox(cx, cy, hx, hy, angle, category = 1, mask = 0xffffffff) {
      return slotList(fn('overlap_box')(world, cx, cy, hx, hy, angle, category, mask));
    },
  };
}

/** Points on a convex outline: `count` corners at radius `radius`, counter-clockwise from `start`. */
export function convexPoints(count, radius, start = 0) {
  const out = [];
  for (let k = 0; k < count; k++) {
    const a = start + (k * 2 * Math.PI) / count;
    out.push(radius * Math.cos(a), radius * Math.sin(a));
  }
  return out;
}

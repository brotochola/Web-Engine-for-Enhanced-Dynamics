import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { Ray } from '../../src/core/ray.js';
import { _boundsResult, getColliderBounds, pointInCollider } from '../../src/util/colliderUtils.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

// A collider's offset is in its body's frame: Box2D makes the shape at that local point, so it goes round with the body.
// The rays, the point test, the bounds and the spatial grid must find each shape where the physics has it.

const X = 320;
const Y = 320;
const OFFSET_X = 60;
const OFFSET_Y = 10;
const SHAPES = { circle: ShapeType.Circle, box: ShapeType.Box, polygon: ShapeType.Polygon };
const TRIANGLE = [-12, -8, 14, -8, 0, 16];

/** One entity of `shape`, turned by `angle`, in every cell of a small grid. */
function place(shape, angle) {
  const one = (v) => Float32Array.of(v);
  const columns = {
    active: Uint8Array.of(1), shapeType: Uint8Array.of(shape), collisionLayer: new Uint8Array(1), collisionMask: Uint32Array.of(0xffffffff),
    offsetX: one(OFFSET_X), offsetY: one(OFFSET_Y), radius: one(shape === ShapeType.Circle ? 14 : 0), width: one(40), height: one(12),
    polyCount: Uint8Array.of(3), polyVertexX: new Float32Array(8), polyVertexY: new Float32Array(8),
    polyNormalX: new Float32Array(8), polyNormalY: new Float32Array(8), fixtureCount: new Uint16Array(1),
    polyCentroidX: one(0), polyCentroidY: one(0),
  };
  for (let v = 0; v < 3; v++) {
    const [x0, y0] = [TRIANGLE[v * 2], TRIANGLE[v * 2 + 1]];
    const [x1, y1] = [TRIANGLE[(v * 2 + 2) % 6], TRIANGLE[(v * 2 + 3) % 6]];
    const length = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
    columns.polyVertexX[v] = x0;
    columns.polyVertexY[v] = y0;
    columns.polyNormalX[v] = (y1 - y0) / length;
    columns.polyNormalY[v] = (x0 - x1) / length;
  }
  Object.assign(Collider, columns);
  Object.assign(Transform, { active: Uint8Array.of(1), x: one(X), y: one(Y), rotC: one(Math.cos(angle)), rotS: one(Math.sin(angle)) });
  Object.assign(Grid, {
    cellSize: 128, invCellSize: 1 / 128, gridWidth: 5, gridHeight: 5, totalCells: 25, maxEntitiesPerCell: 2,
    cellByteSize: 8, _cellIdStride: 4, _headerIds: 2,
  });
  const cells = new ArrayBuffer(25 * 8);
  Grid._gridCounts = new Uint8Array(cells);
  Grid._gridEntities = new Uint16Array(cells);
  for (let cell = 0; cell < 25; cell++) Grid.addEntityToCell(cell, 0);
}

/** The same body in Box2D: how far a ray goes before it hits it, or -1. */
function box2dRays(shape, angle) {
  const { fn, memory } = instantiateBox2dWasm(['cast_ray_closest'], { pages: 1024 });
  const world = fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(fn('bind_game_buffers')(64));
  const rest = [OFFSET_X, OFFSET_Y, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, 0];
  const pose = [world, 0, X, Y, 0];
  let slot;
  if (shape === ShapeType.Circle) slot = fn('create_body_circle')(...pose, 14, ...rest);
  else if (shape === ShapeType.Box) slot = fn('create_body_box')(...pose, 20, 6, ...rest);
  else {
    const vertices = fn('malloc')(24);
    new Float32Array(memory.buffer, vertices, 6).set(TRIANGLE);
    slot = fn('create_body_polygon')(...pose, vertices, 3, ...rest, 0);
  }
  assert.ok(slot >= 0);
  fn('body_set_transform')(slot, X, Y, Math.cos(angle), Math.sin(angle)); // as the engine turns a body
  const hits = fn('get_query_hits_byte_offset')();
  return (x0, y0, x1, y1) => {
    if (fn('cast_ray_closest')(world, x0, y0, x1 - x0, y1 - y0, 1, 0xffffffff) === 0) return -1;
    return new Float32Array(memory.buffer, hits, 2)[1] * Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  };
}

for (const [name, shape] of Object.entries(SHAPES)) {
  test(`${name}: rays, the point test and the bounds find it where Box2D has it, however its body is turned`, () => {
    let hits = 0;
    for (const angle of [0, Math.PI / 2, Math.PI, 2.3, -0.7]) {
      place(shape, angle);
      const physics = box2dRays(shape, angle);
      const centreX = X + Math.cos(angle) * OFFSET_X - Math.sin(angle) * OFFSET_Y;
      const centreY = Y + Math.sin(angle) * OFFSET_X + Math.cos(angle) * OFFSET_Y;
      assert.equal(pointInCollider(0, centreX, centreY), true, `the point test at ${angle}`);
      getColliderBounds(0, _boundsResult);
      const { posX, posY, halfW, halfH } = _boundsResult;
      assert.ok(Math.abs(posX - centreX) <= halfW && Math.abs(posY - centreY) <= halfH, `the bounds at ${angle}: ${posX}, ${posY}`);
      for (let at = 203; at < 440; at += 9) {
        for (const ray of [[at, 200, at, 440], [200, at, 440, at]]) {
          const want = physics(...ray);
          const got = Ray.castWithInfo(...ray);
          assert.equal(got.hit, want >= 0, `the ray ${ray} at ${angle}: Box2D ${want}`);
          if (want < 0) continue;
          hits++;
          assert.ok(Math.abs(got.distance - want) < 0.02, `the ray ${ray} at ${angle}: ${got.distance}, Box2D ${want}`);
        }
      }
    }
    assert.ok(hits > 20, `only ${hits} hits`);
  });
}

test('the spatial grid lists a turned circle around its offset, on the full rebuild and on the rewrite', async () => {
  const FULL = 1;
  const REWRITE = 2;
  for (const mode of [FULL, REWRITE]) {
    const k = await setupSpatialKernel({ n: 8, workers: 1, still: true, noPhysics: true });
    const worker = k.workers[0];
    worker._gridMoversMode = mode;
    Collider.offsetX[0] = 200;
    Transform.x[0] = 1000;
    Transform.y[0] = 1000;
    const seen = [];
    for (const [c, s] of [[1, 0], [0, 1], [-1, 0]]) {
      Transform.rotC[0] = c;
      Transform.rotS[0] = s;
      k.frame();
      if (mode === REWRITE && seen.length > 0) assert.equal(worker._gridMoversThisFrame, 1, 'the grid was rewritten, not rebuilt');
      seen.push(Array.from(worker.entityPosData.subarray(0, 2)));
    }
    assert.deepEqual(seen, [[1200, 1000], [1000, 1200], [800, 1000]], mode === FULL ? 'full' : 'rewrite');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { runSceneResets } from '../../src/util/sceneReset.js';

// Grid.queryAABB and Grid.overlapCircle (DX-GRIDQUERY) beyond the shapes, which gridQueryParity.test.js holds to Box2D's
// answers: entities without a collider, an entity listed in many cells, a full `out`, the layer mask, and the stamps a
// scene reset lets go.

const CELL = 100;
const COLS = 10;

/** `things`: [x, y, size, layer] each: a box collider of that size, or a point (size 0: no collider). */
function world(things) {
  const n = things.length;
  Grid.cellSize = CELL;
  Grid.invCellSize = 1 / CELL;
  Grid.gridWidth = COLS;
  Grid.gridHeight = COLS;
  Grid.totalCells = COLS * COLS;
  Grid.maxEntitiesPerCell = 64;
  Grid.cellByteSize = 4 + 64 * 2;
  Grid._cellIdStride = Grid.cellByteSize / 2;
  Grid._headerIds = 2;
  const buf = new ArrayBuffer(Grid.totalCells * Grid.cellByteSize);
  Grid._gridCounts = new Uint8Array(buf);
  Grid._gridEntities = new Uint16Array(buf);
  Transform.active = new Uint8Array(n).fill(1);
  Transform.x = Float32Array.from(things, (t) => t[0]);
  Transform.y = Float32Array.from(things, (t) => t[1]);
  Collider.active = Uint8Array.from(things, (t) => (t[2] > 0 ? 1 : 0));
  Collider.shapeType = new Uint8Array(n).fill(ShapeType.Box);
  Collider.collisionLayer = Uint8Array.from(things, (t) => t[3] ?? 0);
  Collider.collisionMask = new Uint32Array(n).fill(0xffffffff);
  Collider.offsetX = new Float32Array(n);
  Collider.offsetY = new Float32Array(n);
  Collider.radius = new Float32Array(n);
  Collider.width = Float32Array.from(things, (t) => t[2]);
  Collider.height = Float32Array.from(things, (t) => t[2]);
  const held = (v) => (v < 0 ? 0 : v > COLS - 1 ? COLS - 1 : v);
  things.forEach(([x, y, size], i) => {
    const h = size / 2;
    for (let r = held(Math.floor((y - h) / CELL)); r <= held(Math.floor((y + h) / CELL)); r++) {
      for (let c = held(Math.floor((x - h) / CELL)); c <= held(Math.floor((x + h) / CELL)); c++) {
        assert.ok(Grid.addEntityToCell(r * COLS + c, i));
      }
    }
  });
}

const sorted = (out, count) => [...out.subarray(0, Math.min(count, out.length))].sort((a, b) => a - b);

test('an entity without a collider is its position; a big collider in many cells is listed once', () => {
  world([[150, 150, 0], [450, 450, 380], [151, 260, 0]]);
  const out = new Int32Array(8);
  assert.deepEqual(sorted(out, Grid.queryAABB(100, 100, 200, 200, out)), [0]);
  assert.deepEqual(sorted(out, Grid.queryAABB(100, 100, 260, 260, out)), [0, 1, 2], 'the box reaches 260: entity 1 starts at 260');
  assert.deepEqual(sorted(out, Grid.overlapCircle(150, 200, 50, out)), [0]);
  assert.deepEqual(sorted(out, Grid.overlapCircle(150.5, 205, 56, out)), [0, 2]);
  assert.deepEqual(sorted(out, Grid.queryAABB(0, 0, 999, 999, out)), [0, 1, 2], 'entity 1 is in 16 cells, listed once');
  assert.equal(Grid.overlapCircle(450, 450, 1, out), 1);
  assert.equal(out[0], 1);
});

test('a full out: the count is every entity that touches, the first out.length are written', () => {
  world(Array.from({ length: 30 }, (_, i) => [50 + i * 20, 500, 10]));
  const small = new Int32Array(4).fill(-1);
  assert.equal(Grid.queryAABB(0, 490, 999, 510, small), 30);
  assert.ok(small.every((e) => e >= 0 && e < 30));
  assert.equal(new Set(small).size, 4);
  assert.equal(Grid.overlapCircle(0, 0, 10, new Int32Array(0)), 0);
  assert.equal(Grid.overlapCircle(500, 500, 100, new Int32Array(0)), 10, 'the boxes from 410 to 590');
});

test('the layer mask: bit collisionLayer, as Ray\'s; 0 sees none', () => {
  world([[200, 200, 20, 0], [220, 200, 20, 1], [240, 200, 20, 5], [260, 200, 0, 0]]);
  const out = new Int32Array(8);
  const box = (mask) => sorted(out, Grid.queryAABB(150, 150, 300, 250, out, mask));
  assert.deepEqual(box(undefined), [0, 1, 2, 3]);
  assert.deepEqual(box(0b1), [0, 3], 'an entity without a collider is on layer 0');
  assert.deepEqual(box(0b100010), [1, 2]);
  assert.deepEqual(box(0), []);
  assert.deepEqual(sorted(out, Grid.overlapCircle(230, 200, 40, out, 1 << 5)), [2]);
  assert.equal(Grid.overlapCircle(230, 200, 40, out, 0), 0);
});

test('a query outside the world reads the border cells; corners in either order', () => {
  world([[-40, 500, 20], [1040, 500, 20], [500, -60, 0]]);
  const out = new Int32Array(8);
  assert.deepEqual(sorted(out, Grid.queryAABB(-100, 400, -20, 600, out)), [0]);
  assert.deepEqual(sorted(out, Grid.queryAABB(-20, 600, -100, 400, out)), [0]);
  assert.deepEqual(sorted(out, Grid.queryAABB(1100, 600, 900, 400, out)), [1]);
  assert.deepEqual(sorted(out, Grid.overlapCircle(500, -100, 45, out)), [2]);
  assert.equal(Grid.overlapCircle(-200, 500, 100, out), 0);
});

test('a scene reset lets go of the query stamps, and the next scene\'s queries make them again', () => {
  world([[150, 150, 20], [450, 450, 20]]);
  const out = new Int32Array(8);
  Grid.queryAABB(0, 0, 999, 999, out);
  assert.ok(Grid._queryStamp.length >= 2);
  assert.ok(Grid._queryGen > 0);
  runSceneResets();
  assert.equal(Grid._queryStamp.length, 0);
  assert.equal(Grid._queryGen, 0);
  world([[150, 150, 20], [450, 450, 20], [460, 450, 20]]);
  assert.equal(Grid.queryAABB(0, 0, 999, 999, out), 3);
  assert.ok(Grid._queryStamp.length >= 3);
});

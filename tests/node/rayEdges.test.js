import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { Ray } from '../../src/core/ray.js';
import { ShapeType } from '../../src/util/configDefaults.js';

// The rays of a game whose walls and spawns sit on round numbers: one that starts exactly on a cell's edge, one along a
// wall's side, one through a turned wall, and maxDist as the guide gives it (cast and castAll stop the ray there,
// castWithInfo refuses a longer one).

const CELL = 128;
const COLS = 8;

/** `boxes`: [centreX, centreY, width, height] each, in every cell its bounds overlap. */
function world(boxes) {
  const n = boxes.length;
  Grid.cellSize = CELL;
  Grid.invCellSize = 1 / CELL;
  Grid.gridWidth = COLS;
  Grid.gridHeight = COLS;
  Grid.totalCells = COLS * COLS;
  Grid.maxEntitiesPerCell = 16;
  Grid.cellByteSize = 4 + 16 * 2;
  Grid._cellIdStride = Grid.cellByteSize / 2;
  Grid._headerIds = 2;
  const buf = new ArrayBuffer(Grid.totalCells * Grid.cellByteSize);
  Grid._gridCounts = new Uint8Array(buf);
  Grid._gridEntities = new Uint16Array(buf);
  Transform.active = new Uint8Array(n).fill(1);
  Transform.x = Float32Array.from(boxes, (b) => b[0]);
  Transform.y = Float32Array.from(boxes, (b) => b[1]);
  Collider.active = new Uint8Array(n).fill(1);
  Collider.shapeType = new Uint8Array(n).fill(ShapeType.Box);
  Collider.collisionLayer = new Uint8Array(n);
  Collider.collisionMask = new Uint32Array(n).fill(0xffffffff);
  Collider.offsetX = new Float32Array(n);
  Collider.offsetY = new Float32Array(n);
  Collider.radius = new Float32Array(n);
  Collider.width = Float32Array.from(boxes, (b) => b[2]);
  Collider.height = Float32Array.from(boxes, (b) => b[3]);
  boxes.forEach(([x, y, w, h], i) => {
    for (let r = Math.floor((y - h / 2) / CELL); r <= Math.floor((y + h / 2) / CELL); r++) {
      for (let c = Math.floor((x - w / 2) / CELL); c <= Math.floor((x + w / 2) / CELL); c++) {
        assert.ok(Grid.addEntityToCell(r * COLS + c, i));
      }
    }
  });
}

test('a ray that starts on a cell\'s edge and goes left or up crosses the cells it crosses', () => {
  // From (512, 400) down and left: the first cell is the one at its left, where the box is. The walk took it for the
  // last it would leave, and went down a row beside it.
  world([[480, 440, 20, 20]]);
  const left = [512, 400, 412, 525];
  assert.equal(Ray.castWithInfo(...left).entityIndex, 0);
  assert.equal(Ray.cast(...left), 0);
  assert.equal(Ray.linecast(...left).blocked, true);
  assert.equal(Ray.castAll(...left).length, 1);
  // The same turned: from the edge of a row, up and right.
  world([[440, 480, 20, 20]]);
  const up = [400, 512, 525, 412];
  assert.equal(Ray.cast(...up), 0);
  assert.equal(Ray.castAll(...up).length, 1);
  // A line of sight between two entities, the first of them on the edge.
  world([[480, 440, 20, 20], [512, 400, 4, 4], [412, 525, 4, 4]]);
  assert.equal(Ray.hasLineOfSight(1, 2), false);
});

test('a turned box is hit where it stands, its offset turned with it', () => {
  // A 100 x 10 wall, its centre 20 px off the entity, turned a quarter: 10 wide and 100 tall at (320, 340).
  world([[320, 320, 100, 100]]);
  Collider.height[0] = 10;
  Collider.offsetX[0] = 20;
  Transform.rotC = Float32Array.of(0);
  Transform.rotS = Float32Array.of(1);
  try {
    const through = Ray.castWithInfo(260, 380, 380, 380);
    assert.equal(through.hit, true);
    assert.equal(through.distance, 55);
    assert.equal(Ray.cast(345, 260, 345, 380), -1, 'beside it, where it would be unturned');
    // An eighth about its own centre: hit at its upper left end, and not in the corner of its bounds under that end.
    Collider.offsetX[0] = 0;
    Transform.rotC[0] = Transform.rotS[0] = Math.SQRT1_2;
    assert.equal(Ray.cast(290, 260, 290, 380), 0);
    assert.equal(Ray.cast(290, 310, 290, 380), -1);
  } finally {
    Transform.rotC = Transform.rotS = undefined;
  }
});

test('castAll: a ray along a wall\'s side gives no hit with a NaN distance', () => {
  world([[200, 300, 40, 40], [200, 420, 60, 40]]);
  const hits = Ray.castAll(180, 100, 180, 500);
  assert.deepEqual(hits.map((h) => [h.entityIndex, h.distance]), [[1, 300]]);
});

test('maxDist: cast and castAll look as far as it, castWithInfo refuses a longer ray', () => {
  world([[200, 64, 20, 20], [600, 64, 20, 20]]);
  const far = [10, 64, 900, 64];
  assert.equal(Ray.cast(...far, 300), 0, 'the box 180 px away, on a ray to a point 890 px away');
  assert.equal(Ray.cast(...far, 100), -1, 'nothing within 100 px');
  assert.deepEqual(Ray.castAll(...far, 300).map((h) => h.entityIndex), [0], 'not the one past it');
  assert.deepEqual(Ray.castAll(...far, 1000).map((h) => h.entityIndex), [0, 1]);
  assert.equal(Ray.castWithInfo(...far, 300).hit, false);
  assert.equal(Ray.castWithInfo(...far, 900).entityIndex, 0);
});

test('Grid.getCellIndex: a point outside the world has no cell, on every side', () => {
  world([]);
  const size = COLS * CELL;
  assert.equal(Grid.getCellIndex(10, 10), 0);
  assert.equal(Grid.getCellIndex(size - 1, size - 1), COLS * COLS - 1);
  for (const [x, y] of [[-5, 10], [10, -5], [-500, 10], [size, 10], [10, size], [NaN, 10]]) {
    assert.equal(Grid.getCellIndex(x, y), -1, `(${x}, ${y})`);
  }
});

test('Grid.overlapCircle and queryAABB find an entity outside the world, in the border cell that lists it', () => {
  world([[300, 300, 20, 20]]);
  Transform.x[0] = -400;
  const row = 2;
  assert.ok(Grid.addEntityToCell(row * COLS, 0));
  const out = new Int32Array(4);
  assert.equal(Grid.overlapCircle(-420, 300, 50, out), 1);
  assert.equal(out[0], 0);
  assert.equal(Grid.overlapCircle(-300, 300, 50, out), 0);
  assert.equal(Grid.queryAABB(-500, 250, -395, 350, out), 1);
  assert.equal(Grid.queryAABB(-389, 250, -300, 350, out), 0);
});

test('a ray from outside the world reaches what is in it, however far off it starts', () => {
  // 8 x 8 cells: the walk had 16 steps, and a ray 2048 px from the world spent them all before its first cell.
  world([[480, 440, 20, 20]]);
  for (const far of [100, 1000, 2100, 5000, 1e6]) {
    const rays = {
      left: [-far, 440, 600, 440],
      right: [1024 + far, 440, 400, 440],
      above: [480, -far, 480, 600],
      below: [480, 1024 + far, 480, 400],
      corner: [480 - far, 440 - far, 490, 450],
      slanted: [480 + far, 440 - far * 0.5, 480, 440],
    };
    for (const [name, r] of Object.entries(rays)) {
      const label = `${name}, ${far} px off`;
      assert.equal(Ray.cast(...r), 0, label);
      assert.equal(Ray.linecast(...r).blocked, true, label);
      assert.equal(Ray.castAll(...r).length, 1, label);
    }
    const hit = Ray.castWithInfo(-far, 440, 600, 440);
    assert.equal(hit.entityIndex, 0);
    assert.ok(Math.abs(hit.distance - (far + 470)) < 1e-6, `${hit.distance}`);
    // One that ends before the world, one that passes it by, one that goes away from it, one cut short by maxDist.
    assert.equal(Ray.cast(-far, 440, -far / 2, 440), -1);
    assert.equal(Ray.cast(-far, -50, 600, -50), -1);
    assert.equal(Ray.cast(-far, 440, -far * 2, 440), -1);
    assert.equal(Ray.cast(-far, 440, 600, 440, far / 2), -1);
  }
  // A line of sight from an entity that stands far outside.
  world([[480, 440, 20, 20], [100, 440, 4, 4], [700, 440, 4, 4]]);
  Transform.x[1] = -5000;
  assert.equal(Ray.hasLineOfSight(1, 2), false);
});

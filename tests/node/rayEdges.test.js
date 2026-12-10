import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { Ray } from '../../src/core/ray.js';
import { ShapeType } from '../../src/util/configDefaults.js';

// The rays of a game whose walls and spawns sit on round numbers: one that starts exactly on a cell's edge, one along a
// wall's side, and maxDist as the guide gives it (cast and castAll stop the ray there, castWithInfo refuses a longer one).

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

import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { Grid } from '../../src/core/grid.js';
import { Ray } from '../../src/core/ray.js';
import { ShapeType } from '../../src/util/configDefaults.js';

// E-583: Ray.hasLineOfSight stops at the first blocker instead of finding the closest one (linecastBetweenEntities).
// Its answer must stay !linecastBetweenEntities(a, b, mask).blocked for every pair: in a sparse world, in a packed
// crowd (the case it was written for), with masks, inactive entities and colliders, and with detailed stats on.

const CELL = 128;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** N circles and boxes in a world of `size` px, `packed` of them in a disk at its centre; each in every cell it overlaps. */
function setupWorld(rng, n, size, packed) {
  const cols = size / CELL;
  Grid.cellSize = CELL;
  Grid.invCellSize = 1 / CELL;
  Grid.gridWidth = cols;
  Grid.gridHeight = cols;
  Grid.totalCells = cols * cols;
  Grid.maxEntitiesPerCell = 128;
  Grid.cellByteSize = 4 + 128 * 2;
  Grid._cellIdStride = Grid.cellByteSize / 2;
  Grid._headerIds = 2;
  const buf = new ArrayBuffer(Grid.totalCells * Grid.cellByteSize);
  Grid._gridCounts = new Uint8Array(buf);
  Grid._gridEntities = new Uint16Array(buf);

  Transform.active = new Uint8Array(n).fill(1);
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Collider.active = new Uint8Array(n).fill(1);
  Collider.shapeType = new Uint8Array(n);
  Collider.collisionLayer = new Uint8Array(n);
  Collider.offsetX = new Float32Array(n);
  Collider.offsetY = new Float32Array(n);
  Collider.radius = new Float32Array(n);
  Collider.width = new Float32Array(n);
  Collider.height = new Float32Array(n);
  const diskRadius = Math.sqrt(packed) * 11;
  for (let i = 0; i < n; i++) {
    if (i < packed) {
      const a = rng() * 2 * Math.PI;
      const r = Math.sqrt(rng()) * diskRadius;
      Transform.x[i] = size / 2 + r * Math.cos(a);
      Transform.y[i] = size / 2 + r * Math.sin(a);
    } else {
      Transform.x[i] = 30 + rng() * (size - 60);
      Transform.y[i] = 30 + rng() * (size - 60);
    }
    const circle = rng() < 0.75;
    Collider.shapeType[i] = circle ? ShapeType.Circle : ShapeType.Box;
    Collider.radius[i] = 6 + rng() * 8;
    Collider.width[i] = 10 + rng() * 30;
    Collider.height[i] = 10 + rng() * 30;
    Collider.collisionLayer[i] = (rng() * 6) | 0;
    if (rng() < 0.2) {
      Collider.offsetX[i] = (rng() - 0.5) * 10;
      Collider.offsetY[i] = (rng() - 0.5) * 10;
    }
    if (rng() < 0.03) Transform.active[i] = 0;
    if (rng() < 0.03) Collider.active[i] = 0;
    const cx = Transform.x[i] + Collider.offsetX[i];
    const cy = Transform.y[i] + Collider.offsetY[i];
    const hw = circle ? Collider.radius[i] : Collider.width[i] * 0.5;
    const hh = circle ? Collider.radius[i] : Collider.height[i] * 0.5;
    for (let r = Math.max(0, Math.floor((cy - hh) / CELL)); r <= Math.min(cols - 1, Math.floor((cy + hh) / CELL)); r++) {
      for (let c = Math.max(0, Math.floor((cx - hw) / CELL)); c <= Math.min(cols - 1, Math.floor((cx + hw) / CELL)); c++) {
        assert.ok(Grid.addEntityToCell(r * cols + c, i));
      }
    }
  }
}

function checkPairs(rng, n, pairs, masks) {
  let blocked = 0;
  let clear = 0;
  for (let k = 0; k < pairs; k++) {
    const a = (rng() * n) | 0;
    const b = rng() < 0.5 ? (rng() * n) | 0 : Math.min(n - 1, a + 1 + ((rng() * 20) | 0));
    const mask = masks[k % masks.length];
    const want = !Ray.linecastBetweenEntities(a, b, mask).blocked;
    const got = Ray.hasLineOfSight(a, b, mask);
    assert.equal(got, want, `pair ${a} -> ${b}, mask ${mask.toString(16)}`);
    if (got) clear++;
    else blocked++;
  }
  return { blocked, clear };
}

test('hasLineOfSight equals !linecastBetweenEntities().blocked in a sparse world and in a packed crowd', () => {
  for (const [seed, n, size, packed] of [[1, 400, 1024, 0], [2, 2500, 2048, 1800], [3, 1200, 1024, 900]]) {
    const rng = mulberry32(seed);
    setupWorld(rng, n, size, packed);
    const { blocked, clear } = checkPairs(rng, n, 6000, [0xffffffff, 0x0f, 0x01, 0]);
    // Both answers occur, so the comparison is not trivially one-sided.
    assert.ok(blocked > 100 && clear > 100, `seed ${seed}: ${blocked} blocked, ${clear} clear`);
  }
});

test('hasLineOfSight keeps its answer with detailed stats on, and counts one ray a call', () => {
  const rng = mulberry32(7);
  setupWorld(rng, 1500, 1024, 1000);
  Ray.collectDetailedStats = true;
  try {
    Ray.beginFrame();
    checkPairs(rng, 1500, 500, [0xffffffff]);
    const stats = Ray.consumeStats();
    // linecastBetweenEntities and hasLineOfSight each count once a call: two a pair.
    assert.equal(stats.count, 1000);
  } finally {
    Ray.collectDetailedStats = false;
  }
});

test('hasLineOfSight between an entity and itself, or two at one point, is clear', () => {
  const rng = mulberry32(11);
  setupWorld(rng, 300, 1024, 200);
  assert.equal(Ray.hasLineOfSight(5, 5), true);
  Transform.x[6] = Transform.x[5];
  Transform.y[6] = Transform.y[5];
  assert.equal(Ray.hasLineOfSight(5, 6), true);
  assert.equal(Ray.linecastBetweenEntities(5, 6).blocked, false);
});

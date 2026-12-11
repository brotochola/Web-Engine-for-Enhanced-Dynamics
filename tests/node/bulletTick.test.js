import test from 'node:test';
import assert from 'node:assert/strict';

import { BulletComponent } from '../../src/components/bulletComponent.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { Layer } from '../../src/core/layer.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { Grid } from '../../src/core/grid.js';
import { Transform } from '../../src/components/transform.js';
import { bindBullets, bulletWorld } from '../bench/bulletTickKernel.mjs';

const BUILT_IN_LAYERS = {
  decals: {},
  castedShadows: {},
  entities: {},
  lighting: {},
};

function assertApprox(actual, expected, epsilon = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be close to ${expected}`
  );
}

function setupPool(count) {
  const previous = {};
  for (const key of Object.keys(BulletComponent.ARRAY_SCHEMA)) {
    previous[key] = BulletComponent[key];
  }
  previous.bulletCount = BulletComponent.bulletCount;

  Layer.reset();
  Layer.initializeFromConfig({}, BUILT_IN_LAYERS, true);

  const buffer = new SharedArrayBuffer(BulletComponent.getBufferSize(count));
  BulletComponent.initializeArrays(buffer, count);
  BulletComponent.bulletCount = count;

  const freeListBuffer = new SharedArrayBuffer(count * Uint16Array.BYTES_PER_ELEMENT);
  const freeList = new Uint16Array(freeListBuffer);
  const freeListTopBuffer = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  resetFreeList(new Int32Array(freeListTopBuffer), freeList, count, 1);

  BulletPool.reset();
  BulletPool.initialize(count);
  BulletPool.initializeFreeList(freeListBuffer, freeListTopBuffer);

  return () => {
    BulletPool.reset();
    Layer.reset();
    for (const [key, value] of Object.entries(previous)) {
      BulletComponent[key] = value;
    }
  };
}

test('BulletPool.spawn writes speed = hypot(vx,vy) and a unit rot', () => {
  const restore = setupPool(8);
  try {
    const vx = 1200;
    const vy = 900;
    const i = BulletPool.spawn({
      x: 10,
      y: 20,
      vx,
      vy,
      damage: 1,
      ownerId: 0,
    });
    assert.ok(i >= 0);
    const expected = Math.hypot(vx, vy);
    assertApprox(BulletComponent.speed[i], expected);
    const n =
      BulletComponent.bulletRotC[i] * BulletComponent.bulletRotC[i] +
      BulletComponent.bulletRotS[i] * BulletComponent.bulletRotS[i];
    assertApprox(n, 1);
  } finally {
    restore();
  }
});

// BulletPool.tick's own contract, on a small world (bulletTickWasm.test.js holds the kernel to the JS).

const SIZE = { bullets: 16, entities: 4, cols: 4, rows: 4, cellSize: 128, perCell: 8, impacts: 4 };

/** Bullet i at (x, y) flying right at 600 px/s: 10 px a step at 60 a second. */
function bullet(v, i, x, y = 64) {
  v.bActive[i] = 1;
  v.bX[i] = x;
  v.bY[i] = y;
  v.bRotC[i] = 1;
  v.bVx[i] = v.bSpeed[i] = 600;
  v.bDamage[i] = 3;
  v.bOwner[i] = 0;
}

/** One tick of that world; returns the active list and the impacts' count, and leaves the pool unbound. */
async function tick(w, { bound = true, change = () => {} } = {}) {
  const realReturn = BulletPool.returnToPool;
  BulletPool.returnToPool = () => {};
  BulletPool._wasm = bound ? await bindBullets(w) : null;
  change();
  const active = new Uint16Array(SIZE.bullets + 1);
  const header = new Int32Array(2);
  try {
    BulletPool.tick(1, active, header, new Float32Array(SIZE.impacts * 6), SIZE.impacts);
  } finally {
    BulletPool.returnToPool = realReturn;
    BulletPool._wasm = null;
  }
  return { active: Array.from(active.subarray(0, active[0] + 1)), impacts: header[0] };
}

test('BulletPool.tick moves the live bullets a step and skips the holes of the pool', async () => {
  const w = bulletWorld(SIZE);
  const v = w.views;
  bullet(v, 2, 10);
  bullet(v, 3, 20);
  bullet(v, 9, 30);
  v.bActive[3] = 0;
  assert.deepEqual(await tick(w), { active: [2, 2, 9], impacts: 0 });
  assert.deepEqual([v.bX[2], v.bX[3], v.bX[9]], [20, 20, 40]);
  assert.deepEqual([v.bPrevX[2], v.bPrevX[9]], [10, 30]);
});

test('in a scene without spatial workers there is no grid: bullets fly and hit nothing', async () => {
  const w = bulletWorld(SIZE);
  const v = w.views;
  bullet(v, 0, 95);
  v.tActive[1] = v.cActive[1] = 1;
  v.tX[1] = 110;
  v.tY[1] = 64;
  v.tRotC[1] = 1;
  v.cShape[1] = 1;
  v.cRadius[1] = 8;
  w.insert(1, 110, 64, 8);
  // The grid as a worker finds it there (Grid.initialize did not run), or in a buffer of its own.
  for (const grid of [null, new Uint8Array(new SharedArrayBuffer(16 * Grid.cellByteSize))]) {
    v.bX[0] = 95;
    const { active, impacts } = await tick(w, { change: () => { Grid._gridCounts = grid; } });
    assert.deepEqual([active, impacts, v.bX[0]], [[1, 0], 0, 105]);
    w.bind();
  }
  v.bX[0] = 95;
  assert.equal((await tick(w)).impacts, 1, 'with the grid it hits');
});

test('a tick without its kernel, or with a column out of its memory, says so', async () => {
  const w = bulletWorld(SIZE);
  bullet(w.views, 0, 10);
  await assert.rejects(tick(w, { bound: false }), /must be in the engine block/);
  await assert.rejects(tick(w, { change: () => { Transform.x = new Float32Array(SIZE.entities); } }), /must be in the engine block/);
  assert.equal(w.views.bX[0], 10, 'nothing moved');
});

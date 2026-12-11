import test from 'node:test';
import assert from 'node:assert/strict';

import { bulletWorld, fillColliders } from '../bench/bulletTickKernel.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { hasLineOfSightJs } from '../reference/lineOfSightJs.mjs';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { connectLineOfSight, loadLineOfSight } from '../../src/core/lineOfSightClient.js';
import { Ray } from '../../src/core/ray.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';

// E-607, Ray.hasLineOfSight in C (wasm/lineOfSight.c). Ray for ray it must answer what the JavaScript before it did
// (tests/reference/lineOfSightJs.mjs), which is also what Ray's linecast answers where the kernel is not connected.

const SIZE = {
  bullets: 1, impacts: 1, entities: 1500, cols: 24, rows: 16, cellSize: 128, perCell: 96, fixtures: 6000, chainPoints: 12000,
};
const MASKS = [0xffffffff, 0x0f, 0x10, 0xff & ~4, 0];
const SHAPE_NAMES = ['box', 'circle', 'polygon', 'chain'];

/** A world of mixed colliders with the kernel connected to it. */
async function connected(size, fill) {
  const w = bulletWorld(size);
  fill(w);
  await loadLineOfSight(w.memory, w.layout);
  assert.ok(Ray._sight !== null, 'the kernel is connected');
  return w;
}

/** The three answers over `rays` pairs; returns how many were clear and what blocked the others, by shape. */
function compare(rays, pair, label) {
  const seen = { clear: 0, box: 0, circle: 0, polygon: 0, compound: 0, chain: 0 };
  for (let k = 0; k < rays; k++) {
    const [a, b] = pair(k);
    const mask = MASKS[k % MASKS.length];
    const got = Ray.hasLineOfSight(a, b, mask);
    const { blocked, entityIndex: by } = Ray.linecastBetweenEntities(a, b, mask);
    const say = `${label}: ${a} -> ${b}, mask ${mask}`;
    assert.equal(got, hasLineOfSightJs(a, b, mask), `${say}: the JavaScript before it`);
    assert.equal(got, !blocked, `${say}: the linecast`);
    if (got) seen.clear++;
    else seen[Collider.fixtureCount[by] > 0 ? 'compound' : SHAPE_NAMES[Collider.shapeType[by]]]++;
  }
  return seen;
}

/** Pairs of entities at any distance. */
function anyPair(rng, n) {
  return () => [(rng() * n) | 0, (rng() * n) | 0];
}

test('the kernel answers as the JavaScript did, whatever the shapes, the turns and the layers', async () => {
  for (const seed of [1, 2, 3]) {
    const rng = mulberry32(seed);
    await connected(SIZE, (w) => fillColliders(w, rng, SIZE));
    // Long rays are nearly all blocked: the second half go to a neighbour, up to two cells away.
    const n = SIZE.entities;
    const near = (a) => {
      for (let tries = 0; tries < 400; tries++) {
        const b = (rng() * n) | 0;
        if (Math.abs(Transform.x[b] - Transform.x[a]) < 200 && Math.abs(Transform.y[b] - Transform.y[a]) < 200) return b;
      }
      return (rng() * n) | 0;
    };
    const any = anyPair(rng, n);
    const seen = compare(6000, (k) => (k < 3000 ? any() : ((a) => [a, near(a)])((rng() * n) | 0)), `seed ${seed}`);
    for (const [what, count] of Object.entries(seen)) assert.ok(count > 40, `${what} occurs (${JSON.stringify(seen)})`);
  }
});

test('rays from outside the grid, and along an axis, are answered as the JavaScript did', async () => {
  const rng = mulberry32(7);
  const W = SIZE.cols * SIZE.cellSize;
  const H = SIZE.rows * SIZE.cellSize;
  await connected(SIZE, (w) => {
    fillColliders(w, rng, SIZE);
    for (let e = 0; e < 300; e++) {
      w.views.tX[e] = rng() < 0.5 ? -rng() * 900 : W + rng() * 900;
      w.views.tY[e] = rng() * (H + 1200) - 600;
    }
    // In rows and columns, some on the cells' edges; their boxes straight, so a ray runs along their sides.
    for (let e = 300; e < 900; e++) {
      w.views.tX[e] = ((rng() * 48) | 0) * 64;
      w.views.tY[e] = ((rng() * 32) | 0) * 64;
      w.views.tRotC[e] = 1;
      w.views.tRotS[e] = 0;
      w.views.cOffX[e] = w.views.cOffY[e] = 0;
      w.views.cWidth[e] = w.views.cHeight[e] = 64;
    }
  });
  const outside = compare(4000, () => [(rng() * 300) | 0, (rng() * SIZE.entities) | 0], 'outside');
  assert.ok(outside.clear > 100 && 4000 - outside.clear > 400, JSON.stringify(outside));
  const rows = new Map();
  for (let e = 300; e < 900; e++) {
    for (const key of [`x${Transform.x[e]}`, `y${Transform.y[e]}`]) rows.set(key, [...(rows.get(key) ?? []), e]);
  }
  const lines = [...rows.values()].filter((list) => list.length > 3);
  const straight = compare(4000, () => {
    const list = lines[(rng() * lines.length) | 0];
    return [list[(rng() * list.length) | 0], list[(rng() * list.length) | 0]];
  }, 'straight');
  assert.ok(straight.clear > 100 && 4000 - straight.clear > 400, JSON.stringify(straight));
});

// The screen drops a shape before its exact test. Shapes that the ray barely meets, or barely misses, at the ends and at
// the side, in worlds where a float32 coordinate is coarse: it may never drop one that the exact test takes.
test('the screen never drops a collider that the ray barely meets, in a world of any size', async () => {
  for (const [cellSize, reach] of [[128, 30], [2048, 700], [65536, 9000], [1048576, 200000]]) {
    const size = { ...SIZE, cellSize, perCell: 200, entities: 1600, fixtures: 0, chainPoints: 0 };
    const rng = mulberry32(cellSize);
    // Groups of 16: a ray's two ends, and fourteen colliders at its edge, all in the cells it crosses.
    const w = await connected(size, (world) => {
      const v = world.views;
      for (let e = 0; e < size.entities; e += 16) {
        const angle = rng() * 6.3;
        const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
        const length = (0.05 + rng()) * cellSize;
        const x = (3 + rng() * (size.cols - 6)) * cellSize;
        const y = (3 + rng() * (size.rows - 6)) * cellSize;
        for (let k = 0; k < 16; k++) {
          const i = e + k;
          const r = (0.1 + rng()) * reach;
          const turn = rng() * 6.3;
          const hair = (rng() - 0.5) * r * 2 ** -(8 + rng() * 16); // in or out by a share of its size
          const along = rng();
          // At the side of the ray, or past one of its ends.
          const t = along < 0.7 ? rng() * length : along < 0.85 ? length + r + hair : -r - hair;
          const side = along < 0.7 ? (r + hair) * (rng() < 0.5 ? 1 : -1) : 0;
          v.tActive[i] = 1;
          v.cActive[i] = k < 2 ? 0 : 1;
          v.cShape[i] = rng() < 0.6 ? 1 : 0;
          v.cRadius[i] = r;
          v.cWidth[i] = v.cHeight[i] = r * 2;
          v.tX[i] = k === 0 ? x : k === 1 ? x + dx * length : x + dx * t - dy * side;
          v.tY[i] = k === 0 ? y : k === 1 ? y + dy * length : y + dy * t + dx * side;
          // A box squares up to the ray, or shows it a corner.
          v.tRotC[i] = v.cShape[i] === 0 && rng() < 0.7 ? dx : Math.cos(turn);
          v.tRotS[i] = v.tRotC[i] === Math.fround(dx) ? dy : Math.sin(turn);
          if (k > 1) world.insert(i, v.tX[i], v.tY[i], r * 1.5);
        }
      }
    });
    // One collider at a time (its group's others off) decides the ray, in every lane of a group of four.
    let met = 0;
    let missed = 0;
    for (let e = 0; e < size.entities; e += 16) {
      w.views.cLayer.fill(1, e, e + 16);
      for (let k = 2; k < 16; k++) {
        w.views.cLayer[e + k] = 0;
        const got = Ray.hasLineOfSight(e, e + 1, 1);
        assert.equal(got, hasLineOfSightJs(e, e + 1, 1), `cells of ${cellSize}: ${e}, collider ${k}`);
        if (got) missed++;
        else met++;
        w.views.cLayer[e + k] = 1;
      }
    }
    assert.ok(met > 200 && missed > 200, `cells of ${cellSize}: ${met} met, ${missed} missed`);
  }
});

test('32-bit entity ids are read by the kernel\'s 32-bit form', async () => {
  const size = { ...SIZE, entities: 70000, cols: 96, rows: 64, idBytes: 4, fixtures: 0, chainPoints: 0 };
  const rng = mulberry32(5);
  bindEntityIdWidth(32);
  try {
    await connected(size, (w) => fillColliders(w, rng, size));
    const high = () => 65536 + ((rng() * (size.entities - 65536)) | 0);
    const seen = compare(1500, () => [high(), high()], 'ids past 65 535');
    assert.ok(1500 - seen.clear > 300, JSON.stringify(seen));
    const a = Transform.x.findIndex((x) => x > 2000);
    assert.equal(Ray.hasLineOfSight(a, a), true);
  } finally {
    bindEntityIdWidth(16);
  }
});

test('an entity sees itself, one at its place, and nothing blocks a ray that has no place', async () => {
  const rng = mulberry32(11);
  const w = await connected(SIZE, (world) => fillColliders(world, rng, SIZE));
  w.views.tX[6] = w.views.tX[5];
  w.views.tY[6] = w.views.tY[5];
  w.views.tX[8] = NaN;
  for (const [a, b] of [[5, 5], [5, 6], [8, 9], [9, 8], [-1, 5], [5, SIZE.entities]]) {
    assert.equal(Ray.hasLineOfSight(a, b), true, `${a} -> ${b}`);
  }
});

test('Ray takes its linecast until the pose is bound, and where the columns are not in the kernel\'s memory', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const rng = mulberry32(13);
  const w = bulletWorld(SIZE);
  fillColliders(w, rng, SIZE);
  const { x } = Transform;

  await loadLineOfSight(null, null);
  assert.equal(Ray._sight, null, 'no engine block');

  Transform.x = null;
  await loadLineOfSight(w.memory, w.layout);
  assert.equal(Ray._sight, null, 'no pose yet');
  assert.ok(w.views.sightTable.every((v) => v === 0), 'and no table half written');
  Transform.x = x;
  connectLineOfSight();
  assert.ok(Ray._sight !== null, 'box2dReady bound it');
  assert.equal(warn.mock.callCount(), 0);

  Transform.x = x.slice();
  await loadLineOfSight(w.memory, w.layout);
  assert.equal(Ray._sight, null, 'a column elsewhere');
  assert.equal(warn.mock.callCount(), 1);
  const borrowed = Ray.linecastBetweenEntities(5, 900);
  const kept = { ...borrowed };
  compare(500, anyPair(rng, SIZE.entities), 'linecast');
  Object.assign(borrowed, kept);
  Ray.hasLineOfSight(3, 700);
  assert.deepEqual(borrowed, kept, 'the result a game borrowed from a linecast is not written');
});

test('detailed stats count one ray a call, and the answer is the same', async () => {
  const rng = mulberry32(17);
  await connected(SIZE, (w) => fillColliders(w, rng, SIZE));
  const pairs = Array.from({ length: 200 }, anyPair(rng, SIZE.entities));
  const plain = pairs.map(([a, b]) => Ray.hasLineOfSight(a, b));
  Ray.collectDetailedStats = true;
  try {
    Ray.beginFrame();
    assert.deepEqual(pairs.map(([a, b]) => Ray.hasLineOfSight(a, b)), plain);
    assert.equal(Ray.consumeStats().count, pairs.length);
  } finally {
    Ray.collectDetailedStats = false;
  }
});

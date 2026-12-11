import test from 'node:test';
import assert from 'node:assert/strict';

import { bulletWorld, fillColliders } from '../bench/bulletTickKernel.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { hasLineOfSightJs } from '../reference/lineOfSightJs.mjs';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { RAY_TABLE_COLUMNS, connectRayKernel, loadRayKernel } from '../../src/core/rayClient.js';
import { Ray } from '../../src/core/ray.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';

// Ray's casts in C (wasm/rayCast.c). Ray for ray, hasLineOfSight (E-607) must answer what the JavaScript before it did
// (tests/reference/lineOfSightJs.mjs), which is also what Ray's linecast answers where the kernels are not connected; and
// the other casts (E-614) what Ray's own walk answers there: the same entity, at the same distance to the last bit.

const SIZE = {
  bullets: 1, impacts: 1, entities: 1500, cols: 24, rows: 16, cellSize: 128, perCell: 96, fixtures: 6000, chainPoints: 12000,
};
const MASKS = [0xffffffff, 0x0f, 0x10, 0xff & ~4, 0];
const SHAPE_NAMES = ['box', 'circle', 'polygon', 'chain'];

/** A world of mixed colliders with the kernel connected to it. */
async function connected(size, fill) {
  const w = bulletWorld(size);
  fill(w);
  await loadRayKernel(w.memory, w.layout);
  assert.ok(Ray._sightKernel !== null, 'the kernel is connected');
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

// The screen drops a shape before its exact test. Shapes that a ray barely meets, or barely misses, at the ends and at
// the side, in worlds where a float32 coordinate is coarse: it may never drop one that the exact test takes.
// The cells' size, the largest shape and the longest ray, in cells: the last are small shapes far from the origin.
const WORLDS = [[128, 30, 1], [2048, 700, 1], [65536, 9000, 1], [1048576, 200000, 1], [1048576, 30, 0.0002]];
const GROUP = 16;
const BARELY = { ...SIZE, perCell: 200, entities: 1600, fixtures: 0, chainPoints: 0 };

/**
 * Groups of 16: a ray's two ends, and fourteen colliders in the cells it crosses, at the edge of it. With `level`, all
 * with their near side at one distance along it instead, give or take a hair. Returns the rays, as they were before their
 * ends were rounded to float32: [x, y, dx, dy, length].
 */
function barelyMet(world, rng, size, reach, span, level = false) {
  const v = world.views;
  const { cellSize } = size;
  const rays = [];
  for (let e = 0; e < size.entities; e += GROUP) {
    const angle = rng() * 6.3;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const length = (0.05 + rng()) * cellSize * span;
    const x = (3 + rng() * (size.cols - 6)) * cellSize;
    const y = (3 + rng() * (size.rows - 6)) * cellSize;
    rays.push([x, y, dx, dy, length]);
    for (let k = 0; k < GROUP; k++) {
      const i = e + k;
      const r = (0.1 + rng()) * reach;
      const turn = rng() * 6.3;
      const hair = (rng() - 0.5) * r * 2 ** -(8 + rng() * 16); // in or out by a share of its size
      const place = rng();
      // At the side of the ray, or past one of its ends.
      const t = level ? length / 2 + r + hair : place < 0.7 ? rng() * length : place < 0.85 ? length + r + hair : -r - hair;
      const side = !level && place < 0.7 ? (r + hair) * (rng() < 0.5 ? 1 : -1) : 0;
      v.tActive[i] = 1;
      v.cActive[i] = k < 2 ? 0 : 1;
      v.cShape[i] = rng() < 0.6 ? 1 : 0;
      v.cRadius[i] = r;
      v.cWidth[i] = v.cHeight[i] = r * 2;
      v.tX[i] = k === 0 ? x : k === 1 ? x + dx * length : x + dx * t - dy * side;
      v.tY[i] = k === 0 ? y : k === 1 ? y + dy * length : y + dy * t + dx * side;
      // A box squares up to the ray, or shows it a corner.
      const square = v.cShape[i] === 0 && (level || rng() < 0.7);
      v.tRotC[i] = square ? dx : Math.cos(turn);
      v.tRotS[i] = square ? dy : Math.sin(turn);
      if (k > 1) world.insert(i, v.tX[i], v.tY[i], r * 1.5);
    }
  }
  return rays;
}

/** One collider of each group at a time (the others on another layer) decides its ray: ask(group, collider) for each. */
function oneByOne(w, ask) {
  const layers = w.views.cLayer.fill(1);
  for (let e = 0; e < BARELY.entities; e += GROUP) {
    for (let k = 2; k < GROUP; k++) {
      layers[e + k] = 0;
      ask(e, k);
      layers[e + k] = 1;
    }
  }
}

test('the screen never drops a collider that the ray barely meets, in a world of any size', async () => {
  for (const [cellSize, reach, span] of WORLDS) {
    const rng = mulberry32(cellSize);
    const size = { ...BARELY, cellSize };
    const w = await connected(size, (world) => barelyMet(world, rng, size, reach, span));
    let met = 0;
    let missed = 0;
    oneByOne(w, (e, k) => {
      const got = Ray.hasLineOfSight(e, e + 1, 1);
      assert.equal(got, hasLineOfSightJs(e, e + 1, 1), `cells of ${cellSize}: ${e}, collider ${k}`);
      if (got) missed++;
      else met++;
    });
    assert.ok(met > 200 && missed > 200, `cells of ${cellSize}: ${met} met, ${missed} missed`);
  }
});

/** What `cast` returns from the kernel, after checking that Ray's JavaScript returns the same. */
function sameCast(cast, label) {
  const kernel = Ray._castKernel;
  assert.ok(kernel !== null, 'the kernel is connected');
  const copy = (r) => (typeof r === 'object' ? { ...r } : r);
  const got = copy(cast());
  Ray._castKernel = null;
  const want = copy(cast());
  Ray._castKernel = kernel;
  assert.deepStrictEqual(got, want, label);
  return got;
}

test('every cast but castAll hits what the JavaScript hits, at the same distance', async () => {
  const W = SIZE.cols * SIZE.cellSize;
  const H = SIZE.rows * SIZE.cellSize;
  for (const seed of [21, 22, 23]) {
    const rng = mulberry32(seed);
    await connected(SIZE, (w) => fillColliders(w, rng, SIZE));
    const seen = { hits: 0, misses: 0, pieces: 0, inside: 0 };
    for (let k = 0; k < 3000; k++) {
      // From anywhere, the world's outside too; half of them short, one in eight along an axis.
      const x = rng() * (W + 800) - 400;
      const y = rng() * (H + 800) - 400;
      const turn = k % 8 === 0 ? ((rng() * 4) | 0) * (Math.PI / 2) : rng() * 6.3;
      const [dx, dy] = k % 8 === 0 ? [Math.round(Math.cos(turn)), Math.round(Math.sin(turn))] : [Math.cos(turn), Math.sin(turn)];
      const length = rng() * (k % 2 ? 250 : 3000);
      const [toX, toY] = [x + dx * length, y + dy * length];
      const far = k % 3 === 0 ? Infinity : length * (0.5 + rng());
      const mask = MASKS[k % 3];
      const one = (rng() * SIZE.entities) | 0;
      const other = (rng() * SIZE.entities) | 0;
      const say = `seed ${seed}, ray ${k}`;
      sameCast(() => Ray.cast(x, y, toX, toY, far, mask), `${say}: cast`);
      sameCast(() => Ray.castDir(x, y, dx, dy, length, mask), `${say}: castDir`);
      sameCast(() => Ray.castDir(x, y, Math.fround(dx), Math.fround(dy), length, mask), `${say}: a float32 direction`);
      sameCast(() => Ray.castDir(x, y, dx * 1.2, dy * 1.2, length, mask), `${say}: a direction that is no unit`);
      const info = sameCast(() => Ray.castWithInfo(x, y, toX, toY, far, mask), `${say}: castWithInfo`);
      sameCast(() => Ray.castWithInfo(x, y, toX, toY, Infinity, mask, null, info.entityIndex), `${say}: past the first`);
      sameCast(() => Ray.linecast(x, y, toX, toY, null, mask), `${say}: linecast`);
      sameCast(() => Ray.linecast(x, y, toX, toY, [info.entityIndex, one], mask), `${say}: without a list`);
      sameCast(() => Ray.linecastDir(x, y, dx, dy, length, info.entityIndex, mask), `${say}: linecastDir`);
      sameCast(() => Ray.linecastDir(x, y, 1, 0, Infinity, null, mask), `${say}: without an end`);
      sameCast(() => Ray.linecastBetweenEntities(one, other, mask), `${say}: between entities`);
      if (info.hit) seen.hits++;
      else seen.misses++;
      if (info.fixtureIndex >= 0) seen.pieces++;
      if (info.distance === 0) seen.inside++;
    }
    for (const [what, count] of Object.entries(seen)) assert.ok(count > 5, `${what} occur (${JSON.stringify(seen)})`);
  }
});

test('the closest of colliders that the ray barely meets, or meets almost together, is the JavaScript\'s', async () => {
  for (const [cellSize, reach, span] of WORLDS) {
    const size = { ...BARELY, cellSize };
    for (const level of [false, true]) {
      const rng = mulberry32(cellSize + level);
      let rays;
      const w = await connected(size, (world) => {
        rays = barelyMet(world, rng, size, reach, span, level);
      });
      let hits = 0;
      const ask = (e, label) => {
        const [x, y, dx, dy, length] = rays[e / GROUP];
        sameCast(() => Ray.castDir(x, y, dx, dy, length, 1), label);
        const { hit } = sameCast(() => Ray.castWithInfo(x, y, x + dx * length, y + dy * length, Infinity, 1), label);
        if (hit) hits++;
      };
      oneByOne(w, (e, k) => ask(e, `cells of ${cellSize}: ${e}, collider ${k}`));
      assert.ok(hits > 100, `cells of ${cellSize}: ${hits} hits`);
      w.views.cLayer.fill(0);
      for (let e = 0; e < size.entities; e += GROUP) ask(e, `cells of ${cellSize}: ${e}, all`);
    }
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
    let past = 0;
    for (let k = 0; k < 500; k++) {
      const [from, to] = [high(), high()];
      if (sameCast(() => Ray.linecastBetweenEntities(from, to), `${from} -> ${to}`).entityIndex > 65535) past++;
    }
    assert.ok(past > 10, `${past} hits past 65 535`);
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

  await loadRayKernel(null, null);
  assert.equal(Ray._sightKernel, null, 'no engine block');

  Transform.x = null;
  await loadRayKernel(w.memory, w.layout);
  assert.equal(Ray._sightKernel, null, 'no pose yet');
  assert.ok(w.views.rayTable.subarray(0, RAY_TABLE_COLUMNS.length).every((v) => v === 0), 'and no table half written');
  Transform.x = x;
  connectRayKernel();
  assert.ok(Ray._sightKernel !== null, 'box2dReady bound it');
  assert.equal(warn.mock.callCount(), 0);

  Transform.x = x.slice();
  await loadRayKernel(w.memory, w.layout);
  assert.equal(Ray._sightKernel, null, 'a column elsewhere');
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

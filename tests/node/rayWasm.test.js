import test from 'node:test';
import assert from 'node:assert/strict';

import { BARELY_GROUP as GROUP, BARELY_WORLDS, barelyMet, bulletWorld, fillColliders } from '../bench/bulletTickKernel.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { hasLineOfSightJs } from '../reference/lineOfSightJs.mjs';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { Grid } from '../../src/core/grid.js';
import { connectRayKernel, loadRayKernel } from '../../src/core/rayClient.js';
import { Ray } from '../../src/core/ray.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { RAY_TABLE_COLUMNS } from '../../src/wasm/kernelTables.js';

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
const BARELY = { ...SIZE, perCell: 200, entities: 1600, fixtures: 0, chainPoints: 0 };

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
  for (const [cellSize, reach, span] of BARELY_WORLDS) {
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
      if (Ray.castAll(x, y, toX, toY, far, 1, mask)[0]?.distance === 0) seen.inside++; // castAll has no kernel
    }
    for (const [what, count] of Object.entries(seen)) assert.ok(count > 5, `${what} occur (${JSON.stringify(seen)})`);
  }
});

test('a target whose collisionMask leaves out the query\'s category is passed over, by the kernel as by the JavaScript (N-689)', async () => {
  const W = SIZE.cols * SIZE.cellSize;
  const H = SIZE.rows * SIZE.cellSize;
  const TARGET_MASKS = [0xfffffffe, 0x2, 0, 0x5];
  const CATEGORIES = [1, 2, 0xffffffff, 4, 0];
  for (const seed of [31, 32]) {
    const rng = mulberry32(seed);
    await connected(SIZE, (w) => {
      fillColliders(w, rng, SIZE);
      for (let e = 0; e < SIZE.entities; e += 3) Collider.collisionMask[e] = TARGET_MASKS[(e / 3) % TARGET_MASKS.length];
    });
    let passedOver = 0;
    for (let k = 0; k < 3000; k++) {
      const x = rng() * W;
      const y = rng() * H;
      const turn = rng() * 6.3;
      const length = rng() * 2000;
      const [toX, toY] = [x + Math.cos(turn) * length, y + Math.sin(turn) * length];
      const category = CATEGORIES[k % CATEGORIES.length];
      const one = (rng() * SIZE.entities) | 0;
      const other = (rng() * SIZE.entities) | 0;
      const say = `seed ${seed}, ray ${k}, category ${category}`;
      const hit = sameCast(() => Ray.cast(x, y, toX, toY, Infinity, 0xffffffff, category), `${say}: cast`);
      sameCast(() => Ray.castWithInfo(x, y, toX, toY, Infinity, 0xffffffff, null, -1, category), `${say}: castWithInfo`);
      sameCast(() => Ray.linecast(x, y, toX, toY, null, 0xffffffff, null, category), `${say}: linecast`);
      const line = sameCast(() => Ray.linecastBetweenEntities(one, other, 0xffffffff, null, category), `${say}: between entities`);
      assert.equal(Ray.hasLineOfSight(one, other, 0xffffffff, category), !line.blocked, `${say}: hasLineOfSight`);
      if (hit >= 0) assert.ok((Collider.collisionMask[hit] & category) !== 0, `${say}: ${hit} takes the category`);
      if (hit !== Ray.cast(x, y, toX, toY, Infinity, 0xffffffff, 0xffffffff)) passedOver++;
    }
    assert.ok(passedOver > 100, `the category changed ${passedOver} answers`);
  }
});

test('polygons with a skin, and rays that start inside a shape: every cast hits what the JavaScript hits', async () => {
  // N-679: a polygon's skin (Collider.radius) is Box2D's rounded border, held in Box2D's linear slop (Ray._skinSlop, the
  // kernel's G_SKIN_SLOP); a shape that holds the ray's start is passed over by the closest casts.
  for (const seed of [31, 32]) {
    const rng = mulberry32(seed);
    let skinned = 0;
    await connected(SIZE, (w) => {
      fillColliders(w, rng, SIZE);
      const v = w.views;
      for (let e = 0; e < SIZE.entities; e++) {
        if (v.cShape[e] === 2 && rng() < 0.8) {
          v.cRadius[e] = [0.2, 0.5, 0.9, 3, 12][(rng() * 5) | 0];
          skinned++;
        }
      }
    });
    assert.ok(skinned > 100, `${skinned} skinned polygons`);
    let inside = 0;
    for (let k = 0; k < 3000; k++) {
      // Half from an entity's place (inside its shape, mostly), half from near one.
      const at = (rng() * SIZE.entities) | 0;
      const near = k % 2 ? 0 : 40;
      const x = Transform.x[at] + (rng() - 0.5) * near;
      const y = Transform.y[at] + (rng() - 0.5) * near;
      const turn = rng() * 6.3;
      const length = 20 + rng() * 600;
      const [toX, toY] = [x + Math.cos(turn) * length, y + Math.sin(turn) * length];
      const mask = MASKS[k % 3];
      const say = `seed ${seed}, ray ${k}`;
      sameCast(() => Ray.cast(x, y, toX, toY, Infinity, mask), `${say}: cast`);
      sameCast(() => Ray.castWithInfo(x, y, toX, toY, Infinity, mask), `${say}: castWithInfo`);
      sameCast(() => Ray.linecast(x, y, toX, toY, null, mask), `${say}: linecast`);
      sameCast(() => Ray.castDir(x, y, Math.cos(turn), Math.sin(turn), length, mask), `${say}: castDir`);
      if (Ray.castAll(x, y, toX, toY, Infinity, 1, mask)[0]?.distance === 0) inside++;
    }
    for (let k = 0; k < 1500; k++) {
      const a = (rng() * SIZE.entities) | 0;
      const b = k % 2 ? (rng() * SIZE.entities) | 0 : (a + 1 + ((rng() * 8) | 0)) % SIZE.entities;
      const mask = MASKS[k % MASKS.length];
      assert.equal(Ray.hasLineOfSight(a, b, mask), hasLineOfSightJs(a, b, mask), `seed ${seed}, ${a} -> ${b}: line of sight`);
    }
    assert.ok(inside > 300, `${inside} rays start inside a shape`);
  }
});

test('by a body outside the world rectangle, every cast gives one answer, the kernel\'s the JavaScript\'s', async (t) => {
  // Before N-679's fix castWithInfo entered the grid by its maxDist (Infinity by default), in the kernel as in the
  // JavaScript: it hit the body on the 2 rays that end before the world, which the other casts miss.
  const H = SIZE.rows * SIZE.cellSize;
  await connected({ ...SIZE, entities: 2, fixtures: 0, chainPoints: 0 }, (w) => {
    const v = w.views;
    v.tActive.fill(1);
    v.cActive.fill(1);
    v.tRotC.fill(1);
    // A 40 px box left of the world and a circle of 30 below it, each listed in the border cells its box clamps to, as
    // the spatial workers list a body outside.
    [v.tX[0], v.tY[0], v.cShape[0], v.cWidth[0], v.cHeight[0]] = [-80, 300, 0, 40, 40];
    [v.tX[1], v.tY[1], v.cShape[1], v.cRadius[1]] = [800, H + 60, 1, 30];
    const cell = (at, count) => Math.min(count - 1, Math.max(0, Math.floor(at / SIZE.cellSize)));
    for (const [e, half] of [[0, 20], [1, 30]]) {
      for (let row = cell(v.tY[e] - half, SIZE.rows); row <= cell(v.tY[e] + half, SIZE.rows); row++) {
        for (let col = cell(v.tX[e] - half, SIZE.cols); col <= cell(v.tX[e] + half, SIZE.cols); col++) {
          assert.ok(Grid.addEntityToCell(row * SIZE.cols + col, e));
        }
      }
    }
  });
  const rays = {
    'left, toward the world, ending before it': [-300, 300, -10, 300],
    'left, along the world\'s edge': [-80, 100, -80, 500],
    'left, away from the world': [-10, 300, -300, 300],
    'below, toward the world, ending before it': [800, H + 300, 800, H + 5],
    'below, along the world\'s edge': [600, H + 60, 1000, H + 60],
    'left, into the world past the box': [-300, 300, 200, 300],
  };
  const differ = [];
  for (const [name, ray] of Object.entries(rays)) {
    const answers = {
      castWithInfo: sameCast(() => Ray.castWithInfo(...ray), `${name}: castWithInfo`).entityIndex,
      cast: sameCast(() => Ray.cast(...ray), `${name}: cast`),
      linecast: sameCast(() => Ray.linecast(...ray), `${name}: linecast`).entityIndex,
      castAll: Ray.castAll(...ray).map((h) => h.entityIndex)[0] ?? -1, // no kernel
    };
    t.diagnostic(`${name}: ${JSON.stringify(answers)}`);
    if (Object.values(answers).some((e) => e !== answers.cast)) differ.push(name);
  }
  assert.deepEqual(differ, []);
});

/**
 * Boxes and circles, each with a ray along an axis that ends exactly on its surface (every number is exact in float32 and in
 * float64): inside a cell, and on the line between two cells (the cells are 128 px: 512, 256 and 1024 are lines), where the
 * walk's end cell is not the cell the shape is in. Entity e is the shape of ray e; its ray's start and end are entities
 * 6 + 2e and 7 + 2e, which hold a place and no collider, for the casts between entities.
 */
const END_SHAPES = [
  { shape: 'a box side, inside a cell', box: [500, 300, 60, 60], ray: [100, 300, 470, 300] },
  { shape: 'a box side on a cell line, from the left', box: [540, 600, 56, 60], ray: [100, 600, 512, 600] },
  { shape: 'a box side on a cell line, from the right', box: [484, 800, 56, 60], ray: [900, 800, 512, 800] },
  { shape: 'a box top on a cell line, going down', box: [500, 1054, 60, 60], ray: [500, 900, 500, 1024] },
  { shape: 'a circle\'s edge, inside a cell', circle: [500, 1300, 30], ray: [100, 1300, 470, 1300] },
  { shape: 'a circle\'s edge on a cell line', circle: [540, 1500, 28], ray: [100, 1500, 512, 1500] },
];

/** A world of END_SHAPES, the shapes listed in every cell their box covers. */
async function endWorld() {
  return connected({ ...SIZE, entities: 24, fixtures: 0, chainPoints: 0 }, (w) => {
    const v = w.views;
    v.tActive.fill(1);
    v.cActive.fill(1);
    v.tRotC.fill(1);
    const cell = (at, count) => Math.min(count - 1, Math.max(0, Math.floor(at / SIZE.cellSize)));
    END_SHAPES.forEach((s, e) => {
      const [x, y, size, height] = s.box ?? s.circle;
      [v.tX[e], v.tY[e]] = [x, y];
      if (s.box) [v.cShape[e], v.cWidth[e], v.cHeight[e]] = [0, size, height];
      else [v.cShape[e], v.cRadius[e]] = [1, size];
      const [halfX, halfY] = s.box ? [size / 2, height / 2] : [size, size];
      for (let row = cell(y - halfY, SIZE.rows); row <= cell(y + halfY, SIZE.rows); row++) {
        for (let col = cell(x - halfX, SIZE.cols); col <= cell(x + halfX, SIZE.cols); col++) {
          assert.ok(Grid.addEntityToCell(row * SIZE.cols + col, e));
        }
      }
      [v.tX[6 + 2 * e], v.tY[6 + 2 * e]] = [s.ray[0], s.ray[1]];
      v.cActive[6 + 2 * e] = v.cActive[7 + 2 * e] = 0;
    });
  });
}

/** Every cast on shape e's ray, moved `by` px at its end (negative: short of it): the entity each hits, -1 for none. */
function endAnswers(w, e, by) {
  const [x0, y0, x1, y1] = END_SHAPES[e].ray;
  const length = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
  const [dx, dy] = [(x1 - x0) / length, (y1 - y0) / length];
  const ray = [x0, y0, x1 + dx * by, y1 + dy * by];
  [w.views.tX[7 + 2 * e], w.views.tY[7 + 2 * e]] = [ray[2], ray[3]];
  const [from, to] = [6 + 2 * e, 7 + 2 * e];
  const blocked = Ray.hasLineOfSight(from, to) ? -1 : e;
  assert.equal(blocked !== -1, !hasLineOfSightJs(from, to), `${END_SHAPES[e].shape}, ${by} px: the JavaScript before it`);
  return {
    cast: sameCast(() => Ray.cast(...ray), 'cast'),
    castWithInfo: sameCast(() => Ray.castWithInfo(...ray), 'castWithInfo').entityIndex,
    linecast: sameCast(() => Ray.linecast(...ray), 'linecast').entityIndex,
    castDir: sameCast(() => Ray.castDir(x0, y0, dx, dy, length + by), 'castDir'),
    linecastDir: sameCast(() => Ray.linecastDir(x0, y0, dx, dy, length + by), 'linecastDir').entityIndex,
    'cast with maxDist': sameCast(() => Ray.cast(x0, y0, ray[2] + dx * length, ray[3] + dy * length, length + by), 'cast, maxDist'),
    'castWithInfo with maxDist': sameCast(() => Ray.castWithInfo(...ray, length + by), 'castWithInfo, maxDist').entityIndex,
    linecastBetweenEntities: sameCast(() => Ray.linecastBetweenEntities(from, to), 'between entities').entityIndex,
    hasLineOfSight: blocked,
  };
}

test('a ray that ends exactly on a shape\'s surface hits it in every cast, the kernel\'s and the JavaScript\'s', async (t) => {
  // Before N-683's fix cast, castDir, linecast, linecastDir, linecastBetweenEntities and hasLineOfSight asked a hit to be
  // nearer than the ray's length, and the walk stopped at a cell's exit that the length reached: the kernel as the
  // JavaScript missed every case below; castWithInfo hit them (but not with a maxDist that is the ray's length).
  const w = await endWorld();
  const differ = [];
  for (let e = 0; e < END_SHAPES.length; e++) {
    const answers = endAnswers(w, e, 0);
    t.diagnostic(`${END_SHAPES[e].shape}: ${JSON.stringify(answers)}`);
    const missed = Object.entries(answers).filter(([, hit]) => hit !== e).map(([cast]) => cast);
    if (missed.length) differ.push(`${END_SHAPES[e].shape}: ${missed.join(', ')}`);
  }
  assert.deepEqual(differ, []);
});

test('a ray 1 px short of a shape misses it and one 1 px past it hits it, the kernel\'s and the JavaScript\'s', async () => {
  const w = await endWorld();
  for (let e = 0; e < END_SHAPES.length; e++) {
    for (const [by, hit] of [[-1, -1], [1, e]]) {
      const answers = endAnswers(w, e, by);
      assert.deepEqual(Object.entries(answers).filter(([, got]) => got !== hit), [], `${END_SHAPES[e].shape}, ${by} px`);
    }
  }
});

test('the closest of colliders that the ray barely meets, or meets almost together, is the JavaScript\'s', async () => {
  for (const [cellSize, reach, span] of BARELY_WORLDS) {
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

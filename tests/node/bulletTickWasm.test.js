import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import {
  BARELY_GROUP, BARELY_WORLDS, BULLET_TICK_VARIANTS, barelyMet, bindBullets, bulletWorld, fillColliders,
} from '../bench/bulletTickKernel.mjs';
import { BulletPool } from '../../src/core/bulletPool.js';
import { Grid } from '../../src/core/grid.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';
import { readyBulletStamps } from '../reference/bulletTickStamps.mjs';
import { ACTIVE_DESPAWNING } from '../../src/components/transform.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';

// E-76 W19, the bullet tick (wasm/bulletTick.c through BulletPool.tick). On the same bytes it must leave the bullets, the
// active list, the impact records and their count, and the order of the returned slots exactly as the tick in JS leaves
// them (tests/reference/bulletTickJs.mjs), whatever the shapes it meets: circles, boxes, polygons, compounds, chains.

const SIZE = { bullets: 4000, entities: 1500, cols: 24, rows: 16, cellSize: 128, perCell: 96, impacts: 256 };
const SIZE_16 = SIZE;
/** The same, its entities a mix of every shape: some polygons compound, some chains (open and closed). */
const SIZE_PIECES = { ...SIZE, fixtures: SIZE.entities * 4, chainPoints: SIZE.entities * 8 };

function fill(w, seed, SIZE = SIZE_16) {
  const rng = mulberry32(seed);
  const v = w.views;
  const W = SIZE.cols * SIZE.cellSize;
  const H = SIZE.rows * SIZE.cellSize;
  fillColliders(w, rng, SIZE);
  // Of a scene with physics: most have a body, some of them static. The despawn of one in fifty is running.
  for (let e = 0; e < v.rActive.length; e++) {
    v.rActive[e] = rng() < 0.9 ? 1 : 0;
    v.rStatic[e] = v.rActive[e] === 1 && rng() < 0.15 ? 1 : 0;
    if (rng() < 0.02) v.tActive[e] = ACTIVE_DESPAWNING;
  }
  for (let i = 0; i < SIZE.bullets; i++) {
    const a = rng() * 6.3;
    const speed = 200 + rng() * 2400;
    v.bActive[i] = rng() < 0.85 ? 1 : 0;
    v.bX[i] = rng() * W;
    v.bY[i] = rng() * H;
    // Some fly along an axis (the box test's 0 * Infinity), the rest anywhere.
    const axis = rng() < 0.05;
    v.bRotC[i] = axis ? 1 : Math.cos(a);
    v.bRotS[i] = axis ? 0 : Math.sin(a);
    v.bSpeed[i] = rng() < 0.01 ? 0 : speed;
    v.bVx[i] = v.bRotC[i] * speed;
    v.bVy[i] = v.bRotS[i] * speed;
    v.bDamage[i] = 1 + rng() * 20;
    v.bOwner[i] = (rng() * SIZE.entities) | 0;
    v.bShooter[i] = (rng() * 6) | 0;
    // One shooter in four died since the shot.
    v.bOwnerLife[i] = v.tLife[v.bOwner[i]] + (rng() < 0.25 ? 1 : 0);
    // Half hit every layer, the rest some of the colliders' eight.
    v.bHits[i] = rng() < 0.5 ? 0xffffffff : (rng() * 256) | 0;
    // A third go through some of what they hit.
    v.bPierce[i] = rng() < 0.33 ? 1 + ((rng() * 5) | 0) : 0;
  }
}

/** The bullets' bytes, so a run can start from the same state. */
function save(w) {
  const v = w.views;
  return ['bActive', 'bX', 'bY', 'bPrevX', 'bPrevY', 'bPierce', 'bThrough'].map((k) => [k, v[k].slice()]);
}
function restore(w, saved) {
  for (const [k, a] of saved) w.views[k].set(a);
}

/** One tick of the world, by `tick` (BulletPool.tick's arguments), and what it left. */
function run(w, size, dtRatio, tick, maxImpacts = size.impacts) {
  const returned = [];
  const { returnToPool, returnAllToPool } = BulletPool;
  BulletPool.returnToPool = (i) => returned.push(i);
  BulletPool.returnAllToPool = (slots, count) => returned.push(...slots.subarray(0, count));
  try {
    const active = new (size.bullets > 65535 ? Uint32Array : Uint16Array)(size.bullets + 1);
    const { activeCount, impactWrite, impacts } = tick(dtRatio, active, maxImpacts);
    const v = w.views;
    const bits = (a) => Array.from(new Uint32Array(a.slice().buffer));
    return {
      result: { activeCount, impactWrite },
      bullets: [Array.from(v.bActive), ...[v.bX, v.bY, v.bPrevX, v.bPrevY].map(bits), Array.from(v.bPierce), Array.from(v.bThrough)],
      list: Array.from(active.subarray(0, active[0] + 1)),
      impacts: bits(impacts.subarray(0, impactWrite * 6)),
      returned,
    };
  } finally {
    BulletPool.returnToPool = returnToPool;
    BulletPool.returnAllToPool = returnAllToPool;
  }
}

/** The same tick by the JS and by the kernel, from the same bytes: a world filled from `seed`. */
function compare(seed, { size = SIZE, ...options } = {}) {
  const w = bulletWorld(size);
  fill(w, seed, size);
  return bothTicks(w, size, options);
}

async function bothTicks(w, size, { dtRatio = 1, variant, maxImpacts, kernelOnly = false } = {}) {
  const start = save(w);
  const js = kernelOnly ? null : run(w, size, dtRatio, bulletTickJs, maxImpacts);
  restore(w, start);
  const b = await bindBullets(w, variant);
  readyBulletStamps(b, size.bullets);
  BulletPool._wasm = b;
  try {
    return { js, wasm: run(w, size, dtRatio, (...a) => BulletPool.tick(...a), maxImpacts), b, w };
  } finally {
    BulletPool._wasm = null;
  }
}

/**
 * `ticks` frames in a row by the JS, and by the kernel from the same bytes: what every frame of each left. `between(k)`
 * runs before frame k, for both: what the world does while the bullets fly (it leaves the colliders as it finds them at
 * frame 0).
 */
async function bothFlights(w, size, ticks, { dtRatio = 1, maxImpacts, between = () => {} } = {}) {
  const start = save(w);
  const flight = (tick) => Array.from({ length: ticks }, (_, k) => {
    between(k);
    return run(w, size, dtRatio, tick, maxImpacts);
  });
  const js = flight(bulletTickJs);
  restore(w, start);
  BulletPool._wasm = await bindBullets(w);
  try {
    return { js, wasm: flight((...a) => BulletPool.tick(...a)) };
  } finally {
    BulletPool._wasm = null;
  }
}

/** The entities a flight's frames told of, and where each was hit: [[entity, x], ...] a frame. */
function toldBy(frames) {
  return frames.map((frame) => {
    const told = new Float32Array(new Uint32Array(frame.impacts).buffer);
    return Array.from({ length: told.length / 6 }, (_, k) => [told[k * 6], told[k * 6 + 2]]);
  });
}

/** A frame's impacts as texts, one an impact. */
function impactsOf(frame) {
  return Array.from({ length: frame.impacts.length / 6 }, (_, k) => frame.impacts.slice(k * 6, k * 6 + 6).join(' '));
}

test('the kernel leaves the bullets, the active list, the impacts and the returned slots as the JS does', async () => {
  for (const [seed, dtRatio, variant] of [[11, 1], [12, 0.37], [13, 2.5], ...BULLET_TICK_VARIANTS.map((v, k) => [30 + k, 1, v])]) {
    const { js, wasm } = await compare(seed, { dtRatio, variant });
    assert.ok(js.returned.length > 50, `the case hits (${js.returned.length})`);
    assert.ok(js.result.impactWrite > 10, 'impacts were written');
    assert.deepEqual(wasm, js);
  }
});

test('compound polygons and chains, turned and off their entities, are hit as the JS hits them', async () => {
  for (const [seed, dtRatio] of [[51, 1], [52, 0.4], [53, 3]]) {
    const { js, wasm, w } = await compare(seed, { dtRatio, size: SIZE_PIECES });
    const hits = new Float32Array(new Uint32Array(js.impacts).buffer).filter((_, k) => k % 6 === 0);
    const compounds = hits.filter((e) => w.views.cFixtureCount[e] > 0).length;
    const chains = hits.filter((e) => w.views.cShape[e] === 3).length;
    assert.ok(compounds > 10 && chains > 10, `both are hit (${compounds} compounds, ${chains} chains of ${hits.length})`);
    assert.deepEqual(wasm, js);
  }
});

// The float32 screen before the exact tests (E-611, wasm/rayScreen.h) may never drop a collider that the bullet meets.
test('a bullet hits the colliders it barely meets as the JS hits them, in a world of any size', async () => {
  const size = { ...SIZE, entities: 1600, bullets: 1600 / BARELY_GROUP, perCell: 200 };
  for (const [cellSize, reach, span] of BARELY_WORLDS) {
    for (const level of [false, true]) {
      const rng = mulberry32(cellSize + level);
      const w = bulletWorld({ ...size, cellSize });
      const v = w.views;
      const rays = barelyMet(w, rng, { ...size, cellSize }, reach, span, level);
      rays.forEach(([x, y, dx, dy, length], i) => {
        v.bX[i] = x;
        v.bY[i] = y;
        v.bRotC[i] = dx;
        v.bRotS[i] = dy;
        v.bSpeed[i] = length * 60; // one frame of 1/60 s
        v.bVx[i] = dx * v.bSpeed[i];
        v.bVy[i] = dy * v.bSpeed[i];
        v.bOwner[i] = i * BARELY_GROUP; // the first of its group, which is no collider
      });
      let hits = 0;
      // One collider of each group alone, then all together.
      for (let k = 2; k <= BARELY_GROUP; k++) {
        v.bActive.fill(1);
        rays.forEach(([x, y], i) => { v.bX[i] = x; v.bY[i] = y; });
        for (let e = 0; e < size.entities; e++) {
          const one = e % BARELY_GROUP;
          v.cActive[e] = one === k || (k === BARELY_GROUP && one > 1) ? 1 : 0;
        }
        const { js, wasm } = await bothTicks(w, size);
        assert.deepEqual(wasm, js, `cells of ${cellSize}, ${k === BARELY_GROUP ? 'all' : `collider ${k}`}`);
        hits += js.returned.length;
      }
      // With `level` every collider is on its bullet's way.
      assert.ok(level ? hits === 1500 : hits > 200 && hits < 1300, `cells of ${cellSize}: ${hits} hits of 1500`);
    }
  }
});

/** Circles in a row from x = 100 along y = 64, one for each layer given: entity k is the k-th. */
function rowOf(w, layers, { gap = 30, radius = 10 } = {}) {
  const v = w.views;
  layers.forEach((layer, e) => {
    v.tActive[e] = v.cActive[e] = 1;
    v.tX[e] = 100 + e * gap;
    v.tY[e] = 64;
    v.tRotC[e] = 1;
    v.cShape[e] = 1;
    v.cRadius[e] = radius;
    v.cLayer[e] = layer;
    w.insert(e, v.tX[e], v.tY[e], radius);
  });
}

/** Bullet i on that row, at x = 20, of nobody's, `step` px a frame along it. */
function bulletAt(w, i, step) {
  const v = w.views;
  v.bActive[i] = 1;
  v.bX[i] = 20;
  v.bY[i] = 64;
  v.bRotC[i] = 1;
  v.bRotS[i] = 0;
  v.bSpeed[i] = v.bVx[i] = step * 60;
  v.bVy[i] = 0;
  v.bDamage[i] = 1;
  v.bOwner[i] = 0xffff;
}

// E-725: a bullet hits the layers of its preset's `hits`, and flies through the rest.
test('a bullet flies through the colliders of the layers it does not hit, to the first of one it does', async () => {
  const mask = (...layers) => layers.reduce((bits, layer) => bits | (1 << layer), 0) >>> 0;
  const size = { bullets: 5, entities: 8, cols: 4, rows: 1, cellSize: 128, perCell: 16, impacts: 8 };
  // Three in a row (a cell's plain loop), then six (its float32 screen): layers 2, 2 and 31, and again.
  for (const layers of [[2, 2, 31], [2, 2, 31, 2, 2, 31]]) {
    const w = bulletWorld(size);
    rowOf(w, layers);
    const hits = [0xffffffff, mask(2), mask(31), mask(5), 0];
    hits.forEach((bits, i) => {
      bulletAt(w, i, 200);
      w.views.bHits[i] = bits;
    });
    const { js, wasm } = await bothTicks(w, size);
    assert.deepEqual(wasm, js);
    const landed = new Float32Array(new Uint32Array(wasm.impacts).buffer);
    assert.deepEqual([0, 1, 2].map((k) => [landed[k * 6], landed[k * 6 + 2]]), [[0, 90], [0, 90], [2, 150]], 'who, and where');
    assert.deepEqual(wasm.list, [2, 3, 4], 'the two that hit none of these layers fly on');
    assert.deepEqual([w.views.bX[3], w.views.bX[4]], [220, 220], 'their whole step');
  }
});

test('impacts stop at the cap a caller passes, and at the kernel\'s own room', async () => {
  const few = await compare(61, { maxImpacts: 5 });
  assert.equal(few.js.result.impactWrite, 5);
  assert.deepEqual(few.wasm, few.js);
  // The memory holds SIZE_16.impacts records; the caller may ask for more.
  const small = { ...SIZE, impacts: 20 };
  const { wasm } = await compare(61, { size: small, maxImpacts: 20 });
  const asked = await compare(61, { size: small, maxImpacts: 9999, kernelOnly: true });
  assert.equal(wasm.result.impactWrite, 20);
  assert.deepEqual(asked.wasm, wasm);
});

// N-734: a bullet that hits with no room for its impact waits where it was, and hits a frame later.
test('past the cap the hits of a frame land in the frames after it, all of them and each once', async () => {
  const size = { ...SIZE, impacts: SIZE.bullets };
  const w = bulletWorld(size);
  fill(w, 62, size);
  w.views.bPierce.fill(0); // a hit a bullet
  const start = save(w);
  const all = impactsOf(run(w, size, 1, bulletTickJs));
  assert.ok(all.length > 800, `the frame hits (${all.length})`);
  restore(w, start);
  const cap = Math.ceil(all.length / 4);
  const { js, wasm } = await bothFlights(w, size, 12, { maxImpacts: cap });
  assert.deepEqual(wasm, js);
  assert.deepEqual(js.slice(0, 3).map((frame) => frame.result.impactWrite), [cap, cap, cap]);
  assert.ok(js.at(-1).result.impactWrite < cap, 'the last frames have caught up');
  const landed = new Set(js.flatMap(impactsOf));
  assert.deepEqual(all.filter((impact) => !landed.has(impact)), [], 'no hit is lost, and each is where it was');
  const ended = js.flatMap((frame) => frame.returned);
  assert.equal(new Set(ended).size, ended.length, 'no bullet hits twice');
});

// N-734: a pool that waits for room does not pay its casts in every frame of the wait.
test('on a full frame a bullet that waited already stays while somebody is near its step, and flies on once nobody is', async () => {
  for (const [somebody, places] of [[1, [20, 20, 95]], [0, [20, 95, 170]]]) {
    const size = { ...ROW, bullets: 3 };
    const w = bulletWorld(size);
    const v = w.views;
    rowOf(w, [0, 0], { gap: 300 });
    for (const i of [0, 1]) {
      bulletAt(w, i, 75); // at the second target: each of the two takes a frame's only impact
      v.bX[i] = 320;
    }
    bulletAt(w, 2, 75); // at the first, which steps out of its way after the first frame
    const between = (k) => {
      v.tY[0] = k === 0 ? 64 : 100;
      Grid._gridCounts[0] = k === 0 ? 1 : somebody;
    };
    const { js, wasm } = await bothFlights(w, size, 3, { maxImpacts: 1, between });
    assert.deepEqual(wasm, js);
    assert.deepEqual(toldBy(wasm), [[[1, 390]], [[1, 390]], []]);
    assert.deepEqual(wasm.map((frame) => new Float32Array(new Uint32Array(frame.bullets[1]).buffer)[2]), places);
  }
});

// E-725: a bullet with `pierce` goes through as many as that before the one that stops it, each once.
const ROW = { bullets: 1, entities: 8, cols: 6, rows: 1, cellSize: 128, perCell: 16, impacts: 64 };

test('pierce 2 goes through two targets in a row and stops at the third, whatever a step crosses', async () => {
  // A step that ends inside targets, one that lands between them, the whole row in one.
  for (const step of [7, 30, 400]) {
    const w = bulletWorld(ROW);
    rowOf(w, [0, 0, 0, 0]);
    bulletAt(w, 0, step);
    w.views.bPierce[0] = 2;
    const { js, wasm } = await bothFlights(w, ROW, Math.ceil(140 / step) + 2);
    assert.deepEqual(wasm, js, `${step} px a frame`);
    assert.deepEqual(toldBy(wasm).flat(), [[0, 90], [1, 120], [2, 150]], `${step} px a frame: one hit each, at its near side`);
    assert.deepEqual(wasm.flatMap((frame) => frame.returned), [0], 'it ends once');
    assert.equal(w.views.bX[0], 150, 'where it was stopped');
  }
});

test('a piercing bullet with nobody left on its way flies on to the end of its step', async () => {
  const w = bulletWorld(ROW);
  rowOf(w, [0, 0]);
  bulletAt(w, 0, 200);
  w.views.bPierce[0] = 2;
  const { js, wasm } = await bothFlights(w, ROW, 1);
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm), [[[0, 90], [1, 120]]]);
  assert.deepEqual([w.views.bActive[0], w.views.bX[0], w.views.bPierce[0] & 0xff], [1, 220, 0], 'one more would stop it');
  assert.deepEqual(wasm[0].list, [1, 0]);
});

test('what a piercing bullet flies through anyway is not counted: triggers, other layers, its shooter', async () => {
  const w = bulletWorld(ROW);
  const v = w.views;
  rowOf(w, [0, 0, 5, 0, 0, 0]);
  bulletAt(w, 0, 300);
  v.cTrigger[0] = 1;
  v.bOwner[0] = 1; // the second: its shooter, alive
  v.bHits[0] = 1; // layer 0
  v.bPierce[0] = 1;
  const { js, wasm } = await bothFlights(w, ROW, 1);
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm), [[[3, 180], [4, 210]]]);
});

test('with no room for an impact in the middle of its step a piercing bullet waits there, and goes on a frame later', async () => {
  const w = bulletWorld(ROW);
  rowOf(w, [0, 0, 0, 0, 0]);
  bulletAt(w, 0, 300);
  w.views.bPierce[0] = 4;
  const { js, wasm } = await bothFlights(w, ROW, 3, { maxImpacts: 2 });
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm), [[[0, 90], [1, 120]], [[2, 150], [3, 180]], [[4, 210]]]);
  assert.deepEqual(wasm.map((frame) => new Float32Array(new Uint32Array(frame.bullets[1]).buffer)[0]), [120, 180, 210]);
});

test('several targets at one distance are hit one after the other, in the cell\'s order, each once', async () => {
  for (const count of [3, 6]) {
    const w = bulletWorld(ROW);
    rowOf(w, Array(count).fill(0), { gap: 0 });
    bulletAt(w, 0, 100);
    w.views.bPierce[0] = 1;
    const { js, wasm } = await bothFlights(w, ROW, 1);
    assert.deepEqual(wasm, js);
    assert.deepEqual(toldBy(wasm), [[[0, 90], [1, 90]]], `${count} in one place`);
  }
});

const HEAP = { ...ROW, entities: 32, perCell: 32 };
const firstOnes = (n) => Array.from({ length: n }, (_, e) => e);

test('a bullet inside many targets at once, for many frames, hits each of them once', async () => {
  const w = bulletWorld(HEAP);
  // Their near sides at x = 60, 62, 64...: the bullet, 3 px a frame, is inside all of them for a while.
  rowOf(w, Array(16).fill(0), { gap: 2, radius: 40 });
  bulletAt(w, 0, 3);
  w.views.bPierce[0] = 255;
  const { js, wasm } = await bothFlights(w, HEAP, 60);
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm).flat().map(([entity]) => entity), firstOnes(16));
});

test('a big target is hit once, however many small ones a bullet goes through on its way across it', async () => {
  const w = bulletWorld(HEAP);
  const v = w.views;
  // Small ones 12 px apart from x = 112 on, all of them inside the last one, whose near side is at 80.
  rowOf(w, Array(17).fill(0), { gap: 12 });
  v.tX[16] = 200;
  v.cRadius[16] = 120;
  w.insert(16, 200, 64, 120);
  bulletAt(w, 0, 20);
  v.bPierce[0] = 255;
  const { js, wasm } = await bothFlights(w, HEAP, 16);
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm).flat().map(([entity]) => entity), [16, ...firstOnes(16)]);
});

test('a bullet that waits among many targets of one place hits each once, wherever a float32 puts it', async () => {
  // The place of its last hit, rounded, is a hair ahead of their near side, or behind it: both, off the row's axis.
  let ahead = 0;
  for (let off = 0; off < 9; off += 0.7) {
    const w = bulletWorld(HEAP);
    rowOf(w, Array(16).fill(0), { gap: 0 });
    bulletAt(w, 0, 100);
    w.views.bY[0] = 64 + off;
    w.views.bPierce[0] = 255;
    const { js, wasm } = await bothFlights(w, HEAP, 20, { maxImpacts: 1 });
    assert.deepEqual(wasm, js, `${off} px off`);
    const told = toldBy(wasm).flat();
    assert.deepEqual(told.map(([entity]) => entity), firstOnes(16), `${off} px off, one a frame`);
    if (told[0][1] < 100 - Math.sqrt(100 - Math.fround(off) ** 2)) ahead++;
  }
  assert.ok(ahead > 2 && ahead < 11, `it waits a hair before them in ${ahead} of 13`);
});

test('a target that comes over a piercing bullet between two frames is hit; one it went through is not hit again', async () => {
  const w = bulletWorld(ROW);
  const v = w.views;
  rowOf(w, [0, 0, 0]);
  bulletAt(w, 0, 75); // from 20 to 95, inside the first
  v.bPierce[0] = 2;
  const between = (k) => {
    v.tX[0] = k === 0 ? 100 : 110; // the first runs on, and is ahead of the bullet again
    v.tX[1] = k === 0 ? 130 : 97; // the second comes back over it
    v.tX[2] = 300;
  };
  const { js, wasm } = await bothFlights(w, ROW, 2, { between });
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm), [[[0, 90]], [[1, 95]]]);
});

test('a bullet that goes through many in a step does not forget who it had just gone through, a pixel ahead of it by then', async () => {
  const w = bulletWorld(HEAP);
  const v = w.views;
  rowOf(w, Array(12).fill(0), { gap: 6 });
  bulletAt(w, 0, 71); // from 20 to 91, just inside the first
  v.bPierce[0] = 255;
  const between = (k) => {
    v.tX[0] = k === 0 ? 100 : 102; // then its near side is at 92
  };
  const { js, wasm } = await bothFlights(w, HEAP, 2, { between });
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm).map((frame) => frame.map(([entity]) => entity)), [[0], firstOnes(12).slice(1)]);
});

test('who a bullet left behind does not hide another that comes over it, whatever the two ids are', async () => {
  // Entity 32 has the last five bits of 0's id. After four it is told apart at once; after nine, once a step that hits
  // somebody has seen that 0 holds the bullet no more.
  for (const [row, frames, told] of [[4, 2, []], [9, 3, [[9, 410]]]]) {
    const size = { ...HEAP, entities: 40 };
    const w = bulletWorld(size);
    const v = w.views;
    rowOf(w, Array(row).fill(0), { gap: 12 }); // the first ones, all in a step of 200 px
    for (const e of [9, 32]) {
      v.tActive[e] = v.cActive[e] = v.tRotC[e] = v.cShape[e] = 1;
      v.cRadius[e] = 10;
      v.tY[e] = 64;
    }
    v.tX[9] = row === 9 ? 420 : 700;
    w.insert(9, 420, 64, 10);
    const at = 20 + 200 * (frames - 1); // where the bullet is as the last frame begins
    w.insert(32, at + 5, 64, 10);
    bulletAt(w, 0, 200);
    v.bPierce[0] = 20;
    const between = (k) => {
      v.tX[32] = k < frames - 1 ? 700 : at + 5; // then over it
    };
    const { js, wasm } = await bothFlights(w, size, frames, { between });
    assert.deepEqual(wasm, js, `after ${row}`);
    assert.deepEqual(toldBy(wasm).slice(1).flat(), [...told, [32, at]], `after ${row}`);
  }
});

test('a slot used again is another target: who lives there now is hit though the last one was gone through', async () => {
  const w = bulletWorld(ROW);
  const v = w.views;
  rowOf(w, [0]);
  bulletAt(w, 0, 75);
  v.bPierce[0] = 2;
  const between = (k) => {
    v.tLife[0] = 7 + k;
  };
  const { js, wasm } = await bothFlights(w, ROW, 2, { between });
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm), [[[0, 90]], [[0, 95]]]);
});

// A logic worker's despawn takes the state away first, then runs onDespawned, then moves the life: all that time the target
// is still in the grid, where it was.
test('a target whose despawn is running is hit no more, by the bullet that went through it or by another', async () => {
  const size = { ...ROW, bullets: 2 };
  const w = bulletWorld(size);
  const v = w.views;
  rowOf(w, [0, 0]);
  bulletAt(w, 0, 75); // it goes through the first, and is inside it when the next step starts
  v.bPierce[0] = 1;
  bulletAt(w, 1, 75);
  v.bX[1] = -30; // at the first target a frame later
  const between = (k) => {
    v.tActive[0] = k === 0 ? 1 : ACTIVE_DESPAWNING;
    v.tLife[0] = 7 + k;
  };
  const { js, wasm } = await bothFlights(w, size, 3, { between });
  assert.deepEqual(wasm, js);
  assert.deepEqual(toldBy(wasm), [[[0, 90]], [[1, 120]], [[1, 120]]]);
});

test('a wall stops a piercing bullet: a chain, a static body, a collider with no body where there is physics', async () => {
  const walls = {
    'a static body': (w) => { w.views.rStatic[1] = 1; },
    'no body': (w) => { w.views.rActive[1] = 0; },
    'a chain': (w) => w.chain(1, [[-10, -40], [-10, 40], [10, 40], [10, -40]].reverse(), true),
  };
  for (const [what, make] of Object.entries(walls)) {
    const size = { ...ROW, bodies: true, chainPoints: 4 };
    const w = bulletWorld(size);
    rowOf(w, [0, 0, 0]);
    w.views.rActive.fill(1);
    make(w);
    bulletAt(w, 0, 300);
    w.views.bPierce[0] = 5;
    const { js, wasm } = await bothFlights(w, size, 1);
    assert.deepEqual(wasm, js, what);
    assert.deepEqual(toldBy(wasm), [[[0, 90], [1, 120]]], `${what} is hit, and the bullet ends there`);
    assert.deepEqual(wasm[0].returned, [0], what);
  }
  // Without physics nothing tells who stands still: a collider is somebody to go through.
  const w = bulletWorld(ROW);
  rowOf(w, [0, 0, 0]);
  bulletAt(w, 0, 300);
  w.views.bPierce[0] = 5;
  assert.equal(toldBy((await bothFlights(w, ROW, 1)).wasm)[0].length, 3);
});

test('a cap of 0 tells nobody: a piercing bullet ends at its first hit', async () => {
  const w = bulletWorld(ROW);
  rowOf(w, [0, 0]);
  bulletAt(w, 0, 300);
  w.views.bPierce[0] = 5;
  const { js, wasm } = await bothFlights(w, ROW, 1, { maxImpacts: 0 });
  assert.deepEqual(wasm, js);
  assert.deepEqual([wasm[0].returned, w.views.bX[0]], [[0], 90]);
});

test('piercing bullets among every shape, for many frames, in a crowd that moves and dies, leave what the JS leaves', async () => {
  const worlds = [
    [71, { ...SIZE_PIECES, bodies: true }, 256],
    [72, { ...SIZE, impacts: SIZE.bullets }, SIZE.bullets],
    [73, { ...SIZE, entities: 4000, cols: 8, rows: 6, perCell: 200, bodies: true }, 90],
  ];
  for (const [seed, size, maxImpacts] of worlds) {
    const w = bulletWorld(size);
    fill(w, seed, size);
    const v = w.views;
    for (let i = 0; i < size.bullets; i++) if (i % 2 === 0) v.bPierce[i] = i % 8 === 0 ? 255 : 1 + (i % 9);
    const [homeX, homeY, lives] = [v.tX.slice(), v.tY.slice(), v.tLife.slice()];
    const between = (k) => {
      const rng = mulberry32(seed * 100 + k);
      for (let e = 0; e < size.entities; e++) {
        v.tX[e] = homeX[e] + (rng() - 0.5) * 12;
        v.tY[e] = homeY[e] + (rng() - 0.5) * 12;
        // One slot in a hundred has somebody else each frame.
        v.tLife[e] = k === 0 ? lives[e] : v.tLife[e] + (rng() < 0.01 ? 1 : 0);
      }
    };
    const { js, wasm } = await bothFlights(w, size, 12, { maxImpacts, dtRatio: 0.7, between });
    assert.deepEqual(wasm, js, `seed ${seed}`);
    const through = v.bPierce.reduce((n, state) => n + (state >= 0x100 ? 1 : 0), 0);
    assert.ok(through > 200, `the case pierces (${through})`);
  }
});

// Close-out group B: the lean tick's 32-bit forms. Entity ids past 65 535 (32-bit grid ids and owners), a pool
// past 65 535 bullets (a 32-bit active list), and both: the same bytes as the JS.
test('the 32-bit forms of bullet_tick_lean leave what the JS leaves', async () => {
  const cases = [
    ['ids32', { ...SIZE, entities: 70000, cols: 96, rows: 64, idBytes: 4 }],
    ['slots32', { ...SIZE, bullets: 70000 }],
    ['u32', { ...SIZE, entities: 70000, bullets: 70000, cols: 96, rows: 64, idBytes: 4 }],
  ];
  try {
    for (const [label, size] of cases) {
      bindEntityIdWidth(size.idBytes === 4 ? 32 : 16);
      const { js, wasm, b } = await compare(41, { size, variant: 'bullet_tick_lean' });
      assert.equal(b.wideIds, size.idBytes === 4, `${label}: the 32-bit ids`);
      assert.equal(b.activeOut.BYTES_PER_ELEMENT, size.bullets > 65535 ? 4 : 2, `${label}: the active list's width`);
      assert.ok(js.returned.length > 50, `${label}: the case hits (${js.returned.length})`);
      assert.ok(js.result.impactWrite > 10, `${label}: impacts were written`);
      if (size.idBytes === 4) {
        const owners = Array.from(js.impacts.length ? new Float32Array(new Uint32Array(js.impacts).buffer) : []);
        assert.ok(owners.some((v, k) => k % 6 === 0 && v > 65535), `${label}: an entity past 65 535 was hit`);
      }
      assert.deepEqual(wasm, js, label);
    }
  } finally {
    bindEntityIdWidth(16);
  }
});

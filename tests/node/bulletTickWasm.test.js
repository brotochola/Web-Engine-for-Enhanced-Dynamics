import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import {
  BARELY_GROUP, BARELY_WORLDS, BULLET_TICK_VARIANTS, barelyMet, bindBullets, bulletWorld, fillColliders,
} from '../bench/bulletTickKernel.mjs';
import { BulletPool } from '../../src/core/bulletPool.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';
import { readyBulletStamps } from '../reference/bulletTickStamps.mjs';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';

// E-76 W19, the bullet tick (wasm/bulletTick.c through BulletPool.tick). On the same bytes it must leave the bullets, the
// active list, the impact records and their header, and the order of the returned slots exactly as the tick in JS leaves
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
  }
}

/** The bullets' bytes, so a run can start from the same state. */
function save(w) {
  const v = w.views;
  return ['bActive', 'bX', 'bY', 'bPrevX', 'bPrevY'].map((k) => [k, v[k].slice()]);
}
function restore(w, saved) {
  for (const [k, a] of saved) w.views[k].set(a);
}

/** One tick of the world, by `tick` (BulletPool.tick's arguments), and what it left. */
function run(w, size, dtRatio, tick, maxImpacts = size.impacts) {
  const returned = [];
  const realReturn = BulletPool.returnToPool;
  BulletPool.returnToPool = (i) => returned.push(i);
  try {
    const active = new (size.bullets > 65535 ? Uint32Array : Uint16Array)(size.bullets + 1);
    const header = new Int32Array(2);
    const impacts = new Float32Array(size.impacts * 6);
    const result = { ...tick(dtRatio, active, header, impacts, maxImpacts) };
    const v = w.views;
    const bits = (a) => Array.from(new Uint32Array(a.slice().buffer));
    return {
      result,
      bullets: [Array.from(v.bActive), ...[v.bX, v.bY, v.bPrevX, v.bPrevY].map(bits)],
      list: Array.from(active.subarray(0, active[0] + 1)),
      header: Array.from(header),
      impacts: bits(impacts.subarray(0, header[0] * 6)),
      returned,
    };
  } finally {
    BulletPool.returnToPool = realReturn;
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

/** `ticks` frames in a row by the JS, and by the kernel from the same bytes: what every frame of each left. */
async function bothFlights(w, size, ticks, { dtRatio = 1, maxImpacts } = {}) {
  const start = save(w);
  const js = Array.from({ length: ticks }, () => run(w, size, dtRatio, bulletTickJs, maxImpacts));
  restore(w, start);
  BulletPool._wasm = await bindBullets(w);
  try {
    return { js, wasm: Array.from({ length: ticks }, () => run(w, size, dtRatio, (...a) => BulletPool.tick(...a), maxImpacts)) };
  } finally {
    BulletPool._wasm = null;
  }
}

/** A frame's impacts as texts, one an impact. */
function impactsOf(frame) {
  return Array.from({ length: frame.impacts.length / 6 }, (_, k) => frame.impacts.slice(k * 6, k * 6 + 6).join(' '));
}

test('the kernel leaves the bullets, the active list, the impacts and the returned slots as the JS does', async () => {
  for (const [seed, dtRatio, variant] of [[11, 1], [12, 0.37], [13, 2.5], ...BULLET_TICK_VARIANTS.map((v, k) => [30 + k, 1, v])]) {
    const { js, wasm } = await compare(seed, { dtRatio, variant });
    assert.ok(js.returned.length > 50, `the case hits (${js.returned.length})`);
    assert.ok(js.header[0] > 10, 'impacts were written');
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
  assert.equal(few.js.header[0], 5);
  assert.deepEqual(few.wasm, few.js);
  // The memory holds SIZE_16.impacts records; the caller may ask for more.
  const small = { ...SIZE, impacts: 20 };
  const { wasm } = await compare(61, { size: small, maxImpacts: 20 });
  const asked = await compare(61, { size: small, maxImpacts: 9999, kernelOnly: true });
  assert.equal(wasm.header[0], 20);
  assert.deepEqual(asked.wasm, wasm);
});

// N-734: a bullet that hits with no room for its impact waits where it was, and hits a frame later.
test('past the cap the hits of a frame land in the frames after it, all of them and each once', async () => {
  const size = { ...SIZE, impacts: SIZE.bullets };
  const w = bulletWorld(size);
  fill(w, 62, size);
  const start = save(w);
  const all = impactsOf(run(w, size, 1, bulletTickJs));
  assert.ok(all.length > 800, `the frame hits (${all.length})`);
  restore(w, start);
  const cap = Math.ceil(all.length / 4);
  const { js, wasm } = await bothFlights(w, size, 12, { maxImpacts: cap });
  assert.deepEqual(wasm, js);
  assert.deepEqual(js.slice(0, 3).map((frame) => frame.header[0]), [cap, cap, cap]);
  assert.ok(js.at(-1).header[0] < cap, 'the last frames have caught up');
  const landed = new Set(js.flatMap(impactsOf));
  assert.deepEqual(all.filter((impact) => !landed.has(impact)), [], 'no hit is lost, and each is where it was');
  const ended = js.flatMap((frame) => frame.returned);
  assert.equal(new Set(ended).size, ended.length, 'no bullet hits twice');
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
      assert.ok(js.header[0] > 10, `${label}: impacts were written`);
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

import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { BULLET_TICK_VARIANTS, bindBullets, bulletWorld } from '../bench/bulletTickKernel.mjs';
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
const SHAPES = { box: 0, circle: 1, polygon: 2 };

/** A convex polygon of n sides about (cx, cy), as points. */
function ring(n, r, cx = 0, cy = 0) {
  return Array.from({ length: n }, (_, k) => {
    const a = (k / n) * Math.PI * 2;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
}

function fill(w, seed, SIZE = SIZE_16) {
  const rng = mulberry32(seed);
  const v = w.views;
  const W = SIZE.cols * SIZE.cellSize;
  const H = SIZE.rows * SIZE.cellSize;
  for (let e = 0; e < SIZE.entities; e++) {
    const x = rng() * W;
    const y = rng() * H;
    const a = rng() * 6.3;
    v.tActive[e] = rng() < 0.95 ? 1 : 0;
    v.tX[e] = x;
    v.tY[e] = y;
    v.tRotC[e] = Math.cos(a);
    v.tRotS[e] = Math.sin(a);
    v.tLife[e] = (rng() * 200000) | 0;
    v.cActive[e] = rng() < 0.97 ? 1 : 0;
    v.cLayer[e] = (rng() * 8) | 0;
    v.cOffX[e] = rng() < 0.2 ? [0, -0, NaN][(rng() * 3) | 0] : (rng() - 0.5) * 6;
    v.cOffY[e] = rng() < 0.2 ? [0, -0, NaN][(rng() * 3) | 0] : (rng() - 0.5) * 6;
    v.cTrigger[e] = rng() < 0.1 ? 1 : 0;
    const pieces = SIZE.fixtures > 0 ? rng() : 1;
    const kind = rng();
    let half;
    if (pieces < 0.25) {
      const r = 5 + rng() * 14;
      const n = 1 + ((rng() * 4) | 0);
      w.compound(e, Array.from({ length: n }, (_, k) => ring(3 + ((rng() * 6) | 0), r, (k - 1) * r * 1.8, rng() * 8)));
      half = r * 5 + 10;
    } else if (pieces < 0.5) {
      const r = 8 + rng() * 40;
      const n = 2 + ((rng() * 7) | 0); // two points are no chain, three only a closed one
      const points = ring(n, r);
      w.chain(e, rng() < 0.5 ? points : points.reverse(), rng() < 0.5);
      half = r + 6;
    } else if (kind < 0.4) {
      v.cShape[e] = SHAPES.circle;
      v.cRadius[e] = 4 + rng() * 30;
      half = v.cRadius[e] + 6;
    } else if (kind < 0.75) {
      v.cShape[e] = SHAPES.box;
      v.cWidth[e] = 6 + rng() * 60;
      v.cHeight[e] = 6 + rng() * 60;
      half = Math.max(v.cWidth[e], v.cHeight[e]) * 0.5 + 6;
    } else {
      v.cShape[e] = SHAPES.polygon;
      const n = 3 + ((rng() * 6) | 0);
      const r = 6 + rng() * 30;
      v.cPolyCount[e] = n;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2;
        const a1 = ((k + 1) / n) * Math.PI * 2;
        const x0 = Math.cos(a0) * r;
        const y0 = Math.sin(a0) * r;
        const ex = Math.cos(a1) * r - x0;
        const ey = Math.sin(a1) * r - y0;
        const l = Math.sqrt(ex * ex + ey * ey);
        v.cPvx[e * 8 + k] = x0;
        v.cPvy[e * 8 + k] = y0;
        v.cPnx[e * 8 + k] = ey / l;
        v.cPny[e * 8 + k] = -ex / l;
      }
      half = r + 6;
    }
    w.insert(e, x, y, half);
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

/** The same tick by the JS and by the kernel, from the same bytes. */
async function compare(seed, { dtRatio = 1, variant, size = SIZE, maxImpacts, kernelOnly = false } = {}) {
  const w = bulletWorld(size);
  fill(w, seed, size);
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

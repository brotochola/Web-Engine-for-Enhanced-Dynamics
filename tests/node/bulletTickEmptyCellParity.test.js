import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32 } from '../bench/benchMath.js';
import { bindBullets, bulletWorld } from '../bench/bulletTickKernel.mjs';
import { BulletPool } from '../../src/core/bulletPool.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';

// WS-3 (E-708): the bullet tick's steps that stay in one empty cell, or in one cell outside the grid, cannot hit; the
// kernel may move them without casting, four at a time. On worlds made of the cases that sit at that test's edges, it
// must leave the bullets, the active list, the impacts and the returned slots exactly as the tick in JS
// (tests/reference/bulletTickJs.mjs) leaves them: steps that end exactly on a cell's border or a float32 step short of
// it, bullets outside the grid and stepping into it, zero and tiny speeds, NaN and infinite positions, bullets that start
// inside a collider (their cell is not empty: they hit at distance 0), and an inactive slot in each lane of a block.

const CELL = 128;
const BASE = { bullets: 4003, entities: 48, cols: 24, rows: 16, cellSize: CELL, perCell: 96, impacts: 512 };
const W = BASE.cols * CELL;
const H = BASE.rows * CELL;

/** A few circles and boxes (`size.colliders`, else every entity): most cells stay empty. */
function plantColliders(w, rng, size) {
  const v = w.views;
  for (let e = 0; e < (size.colliders ?? size.entities); e++) {
    const x = 40 + rng() * (W - 80);
    const y = 40 + rng() * (H - 80);
    v.tActive[e] = 1;
    v.tX[e] = x;
    v.tY[e] = y;
    v.tRotC[e] = 1;
    v.tRotS[e] = 0;
    v.cActive[e] = 1;
    if (rng() < 0.5) {
      v.cShape[e] = 1;
      v.cRadius[e] = 6 + rng() * 30;
      w.insert(e, x, y, v.cRadius[e]);
    } else {
      v.cShape[e] = 0;
      v.cWidth[e] = 10 + rng() * 60;
      v.cHeight[e] = 10 + rng() * 60;
      w.insert(e, x, y, v.cWidth[e] * 0.5, v.cHeight[e] * 0.5);
    }
  }
}

/** Bullet i at (x, y), flying at `speed` along `angle` (or along an axis). */
function aim(v, i, x, y, speed, angle) {
  v.bX[i] = x;
  v.bY[i] = y;
  v.bRotC[i] = Math.cos(angle);
  v.bRotS[i] = Math.sin(angle);
  v.bSpeed[i] = speed;
  v.bVx[i] = v.bRotC[i] * speed;
  v.bVy[i] = v.bRotS[i] * speed;
}

/** The bullets, from `kind` cases picked per slot; with `dtRatio`, a step's length is speed · dtRatio / 60. */
function plantBullets(w, rng, size, dtRatio) {
  const v = w.views;
  const dt = dtRatio * (1 / 60);
  const kinds = { border: 0, edgeShort: 0, outside: 0, still: 0, nan: 0, inside: 0, inactive: 0, plain: 0 };
  for (let i = 0; i < size.bullets; i++) {
    const r = rng();
    v.bActive[i] = 1;
    v.bDamage[i] = 1 + rng() * 9;
    v.bOwner[i] = -1; // nobody's
    v.bShooter[i] = (rng() * 4) | 0;
    const a = rng() * Math.PI * 2;
    if (r < 0.1) {
      // A step that ends exactly on a vertical or horizontal border, from either side.
      kinds.border++;
      const length = 1 + rng() * 40;
      const forward = rng() < 0.5;
      if (rng() < 0.5) {
        const border = (1 + ((rng() * (size.cols - 2)) | 0)) * CELL;
        aim(v, i, forward ? border - length : border + length, 64 + rng() * (H - 128), length / dt, forward ? 0 : Math.PI);
        v.bRotS[i] = 0;
      } else {
        const border = (1 + ((rng() * (size.rows - 2)) | 0)) * CELL;
        aim(v, i, 64 + rng() * (W - 128), forward ? border - length : border + length, length / dt, forward ? Math.PI / 2 : -Math.PI / 2);
        v.bRotC[i] = 0;
      }
    } else if (r < 0.2) {
      // A step that ends a float32 step short of a border, or one past it.
      kinds.edgeShort++;
      const k = 1 + ((rng() * (size.cols - 2)) | 0);
      const length = 4 + rng() * 20;
      const end = k * CELL + (rng() < 0.5 ? -1 : 1) * 2 ** -10;
      aim(v, i, end - length, 64 + rng() * (H - 128), length / dt, 0);
    } else if (r < 0.32) {
      // Outside the grid: far off, just off an edge, or stepping into it.
      kinds.outside++;
      const off = rng();
      const x = off < 0.25 ? -1 - rng() * 300 : off < 0.5 ? W + rng() * 300 : rng() * W;
      const y = off < 0.5 ? rng() * H : off < 0.75 ? -0.5 - rng() * 300 : H + rng() * 300;
      aim(v, i, x, y, rng() * 3000, a);
    } else if (r < 0.4) {
      // Zero speed, a length under the kernel's 1e-6, and one just over it.
      kinds.still++;
      const pick = rng();
      aim(v, i, rng() * W, rng() * H, pick < 0.4 ? 0 : pick < 0.7 ? (0.5e-6 / dt) : (2e-6 / dt), a);
    } else if (r < 0.45) {
      // A NaN or infinite coordinate, or a NaN direction.
      kinds.nan++;
      const pick = (rng() * 5) | 0;
      aim(v, i, rng() * W, rng() * H, 900, a);
      if (pick === 0) v.bX[i] = NaN;
      else if (pick === 1) v.bY[i] = NaN;
      else if (pick === 2) v.bX[i] = Infinity;
      else if (pick === 3) v.bY[i] = -Infinity;
      else v.bRotC[i] = NaN;
    } else if (r < 0.52) {
      // Inside a collider, its step in the same cell: a hit at distance 0.
      kinds.inside++;
      const e = (rng() * (size.colliders ?? size.entities)) | 0;
      aim(v, i, v.tX[e] + (rng() - 0.5), v.tY[e] + (rng() - 0.5), rng() * 30, a);
    } else {
      kinds.plain++;
      aim(v, i, rng() * W, rng() * H, rng() * 2400, a);
    }
  }
  // An inactive slot in each lane of a block, the blocks after the first 64 slots; and the last slots of a pool that
  // is no multiple of four.
  for (let b = 64; b + 4 <= size.bullets; b += 4 * 9) {
    v.bActive[b + ((b >> 2) & 3)] = 0;
    kinds.inactive++;
  }
  return kinds;
}

function save(w) {
  return ['bActive', 'bX', 'bY', 'bPrevX', 'bPrevY'].map((k) => [k, w.views[k].slice()]);
}
function restore(w, saved) {
  for (const [k, a] of saved) w.views[k].set(a);
}

/** One tick by `tick` (BulletPool.tick's arguments) and every byte it left. */
function run(w, size, dtRatio, tick) {
  const returned = [];
  const { returnToPool, returnAllToPool } = BulletPool;
  BulletPool.returnToPool = (i) => returned.push(i);
  BulletPool.returnAllToPool = (slots, count) => returned.push(...slots.subarray(0, count));
  try {
    const active = new (size.bullets > 65535 ? Uint32Array : Uint16Array)(size.bullets + 1);
    const { impactWrite, impacts } = tick(dtRatio, active, size.impacts);
    const v = w.views;
    const bits = (a) => Array.from(new Uint32Array(a.slice().buffer));
    return {
      bullets: [Array.from(v.bActive), ...[v.bX, v.bY, v.bPrevX, v.bPrevY].map(bits)],
      list: Array.from(active.subarray(0, active[0] + 1)),
      impacts: bits(impacts.subarray(0, impactWrite * 6)),
      returned,
    };
  } finally {
    BulletPool.returnToPool = returnToPool;
    BulletPool.returnAllToPool = returnAllToPool;
  }
}

/** The steps the kernel may move without a cast: in one cell, empty or outside the grid (or no step at all). */
function quietSteps(w, size, dtRatio) {
  const v = w.views;
  const dt = dtRatio * (1 / 60);
  const inv = 1 / size.cellSize;
  let n = 0;
  for (let i = 0; i < size.bullets; i++) {
    if (!v.bActive[i]) continue;
    const len = v.bSpeed[i] * dt;
    if (len <= 1e-6) {
      n++;
      continue;
    }
    const fx = Math.floor(v.bX[i] * inv);
    const fy = Math.floor(v.bY[i] * inv);
    if (fx !== Math.floor((v.bX[i] + v.bRotC[i] * len) * inv) || fy !== Math.floor((v.bY[i] + v.bRotS[i] * len) * inv)) continue;
    const inside = fx >= 0 && fx < size.cols && fy >= 0 && fy < size.rows;
    if (!inside || v.grid[(fy * size.cols + fx) * (4 + size.perCell * (size.idBytes || 2))] === 0) n++;
  }
  return n;
}

async function compare(seed, size, dtRatio) {
  const w = bulletWorld(size);
  const rng = mulberry32(seed);
  plantColliders(w, rng, size);
  const kinds = plantBullets(w, rng, size, dtRatio);
  const start = save(w);
  const js = run(w, size, dtRatio, bulletTickJs);
  restore(w, start);
  const b = await bindBullets(w, 'bullet_tick_lean');
  BulletPool._wasm = b;
  try {
    const wasm = run(w, size, dtRatio, (...a) => BulletPool.tick(...a));
    return { js, wasm, kinds, quiet: quietSteps(w, size, dtRatio), b };
  } finally {
    BulletPool._wasm = null;
  }
}

test('steps in one empty cell, or outside the grid, move as the JS moves them, and the rest hit as it hits', async () => {
  for (const [seed, dtRatio] of [[71, 1], [72, 0.37], [73, 2.5], [74, 1]]) {
    const { js, wasm, kinds, quiet } = await compare(seed, BASE, dtRatio);
    for (const [kind, n] of Object.entries(kinds)) assert.ok(n > 20, `seed ${seed}: ${n} bullets of kind ${kind}`);
    assert.ok(quiet > BASE.bullets * 0.3, `seed ${seed}: ${quiet} quiet steps`);
    assert.ok(js.returned.length > 150, `seed ${seed}: the case hits (${js.returned.length})`);
    assert.deepEqual(wasm, js, `seed ${seed}`);
  }
});

test('the 32-bit forms move and hit the same bullets as the JS', async () => {
  const cases = [
    ['ids32', { ...BASE, entities: 70000, idBytes: 4 }],
    ['slots32', { ...BASE, bullets: 70001 }],
    ['u32', { ...BASE, entities: 70000, bullets: 70002, idBytes: 4 }],
  ];
  try {
    for (const [label, size] of cases) {
      bindEntityIdWidth(size.idBytes === 4 ? 32 : 16);
      // 70 000 entities would fill every cell: only the first BASE.entities are colliders, the rest stay inactive.
      const { js, wasm, quiet, b } = await compare(81, { ...size, colliders: BASE.entities }, 1);
      assert.equal(b.wideIds, size.idBytes === 4, `${label}: the 32-bit ids`);
      assert.ok(quiet > size.bullets * 0.3, `${label}: ${quiet} quiet steps`);
      assert.deepEqual(wasm, js, label);
    }
  } finally {
    bindEntityIdWidth(16);
  }
});

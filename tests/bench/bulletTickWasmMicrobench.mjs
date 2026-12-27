#!/usr/bin/env node
/**
 * Kernel (E-76 W19): BulletPool.tick, whose loop is wasm/bulletTick.c (by default the variant the engine ships,
 * wasm_lean), against the same tick in JS (tests/reference/bulletTickJs.mjs), on bulletStressScene's world: 4000 × 3000 px,
 * cells of 128, 240 colliders inside four walls, every column in one shared memory (bulletTickKernel.mjs). Each run starts
 * the pool from the same bytes.
 *
 *   storm    40 000 live bullets at 1500 px/s, one frame (the scene's pool, full), against circles and boxes
 *   sparse   4 000 live bullets in the same pool of 40 000 (the walk over idle slots)
 *   pieces   40 000 live bullets against compound polygons of three pieces and chains
 *   crowd    40 000 live bullets against 8 000 circles and boxes, a crowd: many of them in each cell
 *   storm64  40 000 live bullets against bulletStormScene's 64 props: two thirds of the steps stay in one empty cell
 *   layers   crowd's, one collider in two in a layer the bullets fly through (E-725's `hits`)
 *   volley   40 000 live bullets at the foot of 957 rows of nine circles, a step as long as a row: each hits the first
 *   through1, through2, through8   volley's bullets, through that many of their row before the one that stops them, all in
 *            the step (E-725's `pierce`)
 *
 * An engine before E-725 knows neither key: layers is crowd's work there, and the three last are volley's.
 *
 *   js            the tick in JS
 *   wasm          bullet_tick
 *   wasm_hoist    the same with the box test's reciprocals once per ray
 *   wasm_nostamp  without the stamps that skip an entity a ray already tested
 *   wasm_lean     both
 *
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/bulletTickWasmMicrobench.mjs --variants js,wasm,wasm_hoist,wasm_nostamp,wasm_lean --rounds 5
 *   node tests/bench/bulletTickWasmMicrobench.mjs --variant wasm [--pool 40000] [--output path]
 *   node tests/bench/chromeKernel.mjs --module /tests/bench/bulletTickWasmMicrobench.mjs [--args '{"variants":["js","wasm","wasm_lean"]}']
 */
import { mulberry32 } from './benchMath.js';
import { bindBullets, bulletWorld } from './bulletTickKernel.mjs';
import { BulletPool } from '../../src/core/bulletPool.js';
import { bulletTickJs } from '../reference/bulletTickJs.mjs';
import { readyBulletStamps } from '../reference/bulletTickStamps.mjs';

/** Bench variant name → the kernel's export. */
const KERNELS = {
  wasm: 'bullet_tick',
  wasm_hoist: 'bullet_tick_hoist',
  wasm_nostamp: 'bullet_tick_nostamp',
  wasm_lean: 'bullet_tick_lean',
};
const SIDES = ['js', ...Object.keys(KERNELS)];

/**
 * The pool's slots: bulletStressScene's 40 000. `--pool N` (Chrome: `args.pool`) sets another, every case's live
 * bullets with it (sparse a tenth): a multiple of 1 024 (Predator's 2 048, bulletStormScene's 8 192) puts the bullet
 * columns a multiple of 4 KB apart.
 */
let POOL = 40000;
const WORLD_W = 4000;
const WORLD_H = 3000;
const WALL = 48;
const INTERIOR = 240;
const SPEED = 1500;
const SEED = 0xb011e7;
/** volley's rows, along x: `circles` of them `pitch` apart both ways, after a `gap` where the row's bullets start. */
const ROW = { circles: 9, pitch: 32, radius: 10, gap: 40 };
const ROW_SPAN = ROW.gap + ROW.circles * ROW.pitch;
const ROWS_ACROSS = Math.floor((WORLD_W - 4 * WALL) / ROW_SPAN);
const ROWS = ROWS_ACROSS * Math.floor((WORLD_H - 4 * WALL) / ROW.pitch);

const CASES = {
  storm: { live: POOL },
  sparse: { live: 4000 },
  pieces: { live: POOL, pieces: true },
  crowd: { live: POOL, props: 8000 },
  storm64: { live: POOL, props: 64 },
  layers: { live: POOL, props: 8000, layers: true },
  volley: { live: POOL, rows: true },
  through1: { live: POOL, rows: true, pierce: 1 },
  through2: { live: POOL, rows: true, pierce: 2 },
  through8: { live: POOL, rows: true, pierce: 8 },
};

/** `--pool`: the pool's slots and each case's live bullets. */
function usePool(slots) {
  if (!(slots > 0 && slots <= 65535)) throw new Error(`--pool ${slots}: 1 to 65 535 slots`);
  POOL = slots;
  for (const c of Object.values(CASES)) c.live = slots;
  CASES.sparse.live = Math.round(slots / 10);
}

export async function setupBulletKernel(caseName, seed = SEED, kernel = 'bullet_tick') {
  const c = CASES[caseName];
  const props = c.rows ? ROWS * ROW.circles : (c.props ?? INTERIOR);
  // Room for every hit of the frame: what a tick does with a hit past its cap (a bullet that waits, or one that is gone)
  // is no part of what two revisions are timed on.
  const room = POOL * (1 + (c.pierce ?? 0));
  const size = {
    bullets: POOL, entities: props + 4, cols: 32, rows: 24, cellSize: 128, perCell: 96, impacts: room,
    ...(c.pieces ? { fixtures: props * 3, chainPoints: props * 5 } : null),
  };
  const w = bulletWorld(size);
  const v = w.views;
  const rng = mulberry32(seed);
  const box = (e, x, y, wd, ht) => {
    v.tActive[e] = 1;
    v.tX[e] = x;
    v.tY[e] = y;
    v.tRotC[e] = 1;
    v.tRotS[e] = 0;
    v.cActive[e] = 1;
    v.cShape[e] = 0;
    v.cWidth[e] = wd;
    v.cHeight[e] = ht;
    w.insert(e, x, y, wd * 0.5, ht * 0.5);
  };
  // The walls' boxes span the world: inserted in every cell along each edge, as their AABBs are.
  box(0, WORLD_W * 0.5, WALL * 0.5, WORLD_W, WALL);
  box(1, WORLD_W * 0.5, WORLD_H - WALL * 0.5, WORLD_W, WALL);
  box(2, WALL * 0.5, WORLD_H * 0.5, WALL, WORLD_H);
  box(3, WORLD_W - WALL * 0.5, WORLD_H * 0.5, WALL, WORLD_H);
  const circle = (e, x, y, radius) => {
    v.tActive[e] = 1;
    v.tX[e] = x;
    v.tY[e] = y;
    v.tRotC[e] = 1;
    v.tRotS[e] = 0;
    v.cActive[e] = 1;
    v.cShape[e] = 1;
    v.cRadius[e] = radius;
    w.insert(e, x, y, radius);
  };
  const inner = WALL * 2;
  /** Where row r begins: its gap's left end, and the line its circles are on. */
  const rowAt = (r) => [inner + (r % ROWS_ACROSS) * ROW_SPAN, inner + (Math.floor(r / ROWS_ACROSS) + 0.5) * ROW.pitch];
  for (let k = 0; k < props; k++) {
    const e = 4 + k;
    if (c.rows) {
      const [x, y] = rowAt(Math.floor(k / ROW.circles));
      circle(e, x + ROW.gap + ((k % ROW.circles) + 0.5) * ROW.pitch, y, ROW.radius);
      continue;
    }
    const x = inner + rng() * (WORLD_W - 2 * inner);
    const y = inner + rng() * (WORLD_H - 2 * inner);
    if (c.pieces) {
      v.tActive[e] = v.cActive[e] = 1;
      v.tX[e] = x;
      v.tY[e] = y;
      const turn = rng() * Math.PI * 2;
      v.tRotC[e] = Math.cos(turn);
      v.tRotS[e] = Math.sin(turn);
      const r = 8 + rng() * 16;
      const square = (cx) => [[cx + r, r], [cx - r, r], [cx - r, -r], [cx + r, -r]].reverse();
      if (k % 2 === 0) w.compound(e, [square(-2 * r), square(0), square(2 * r)]);
      else w.chain(e, [[-3 * r, -r], [3 * r, -r], [4 * r, 0], [3 * r, r], [-3 * r, r]], true);
      w.insert(e, x, y, r * 4.2);
    } else if (rng() >= 0.7) {
      box(e, x, y, 12 + rng() * 28, 8 + rng() * 28);
    } else {
      circle(e, x, y, 6 + rng() * 18);
    }
  }
  for (let i = 0; i < POOL; i++) {
    const a = rng() * Math.PI * 2;
    v.bActive[i] = i < c.live ? 1 : 0;
    v.bX[i] = inner + rng() * (WORLD_W - 2 * inner);
    v.bY[i] = inner + rng() * (WORLD_H - 2 * inner);
    v.bRotC[i] = Math.cos(a);
    v.bRotS[i] = Math.sin(a);
    v.bVx[i] = v.bRotC[i] * SPEED;
    v.bVy[i] = v.bRotS[i] * SPEED;
    v.bSpeed[i] = SPEED;
    v.bDamage[i] = 1;
    v.bOwner[i] = 4 + (i % 8);
    if (c.rows) {
      const [x, y] = rowAt(i % ROWS);
      v.bX[i] = x + rng() * ROW.gap;
      v.bY[i] = y + (rng() * 2 - 1) * 0.6 * ROW.radius;
      v.bRotC[i] = 1;
      v.bRotS[i] = 0;
      v.bVx[i] = v.bSpeed[i] = ROW_SPAN * 60;
      v.bVy[i] = 0;
      v.bOwner[i] = 0;
    }
  }
  if (c.layers) {
    for (let k = 1; k < props; k += 2) v.cLayer[4 + k] = 1;
    v.bHits.fill(1); // layer 0 alone
  }
  if (c.pierce) v.bPierce.fill(c.pierce);
  const changed = ['bActive', 'bX', 'bY', 'bPrevX', 'bPrevY', ...(c.pierce ? ['bPierce'] : [])];
  const start = changed.map((k) => [v[k], v[k].slice()]);
  const restore = () => {
    for (const [a, s] of start) a.set(s);
  };
  let returnedCount = 0;
  const countReturn = () => {
    returnedCount++;
  };
  const countReturns = (slots, count) => {
    returnedCount += count;
  };
  const active = new Uint16Array(POOL + 1);
  let last = { impactWrite: 0, impacts: new Float32Array(0) };
  const k = await bindBullets(w, kernel);

  // Several worlds share the components' statics (Chrome runs every variant in one page): each run binds its own.
  /** One tick of the first `bullets` slots from the starting bytes; returns the bullets left. */
  const run = (tick, bullets) => {
    w.bind();
    BulletPool.returnToPool = countReturn;
    BulletPool.returnAllToPool = countReturns;
    restore();
    BulletPool.maxCount = bullets;
    tick(bullets);
    BulletPool.maxCount = POOL;
    return active[0];
  };
  const jsTick = () => {
    last = bulletTickJs(1, active, room);
  };
  const wasmTick = (bullets) => {
    BulletPool._wasm = k;
    readyBulletStamps(k, bullets);
    last = BulletPool.tick(1, active, room);
  };
  const js = (bullets = POOL) => run(jsTick, bullets);
  const wasm = (bullets = POOL) => run(wasmTick, bullets);
  /** What a frame leaves for others to read: the bullets that fly on (their columns, in the list's order) and the impacts. */
  const hash = () => {
    let x = 2166136261;
    const list = active.subarray(0, active[0] + 1);
    const flying = [v.bX, v.bY, v.bPrevX, v.bPrevY].map((column) => Float32Array.from(list.subarray(1), (i) => column[i]));
    for (const a of [v.bActive, list, ...flying, last.impacts.subarray(0, last.impactWrite * 6)]) {
      const bytes = new Uint8Array(a.buffer, a.byteOffset, a.length * a.BYTES_PER_ELEMENT);
      for (let i = 0; i < bytes.length; i++) x = Math.imul(x ^ bytes[i], 16777619) >>> 0;
    }
    return Math.imul(x ^ returnedCount, 16777619) >>> 0;
  };
  return { k, js, wasm, hash, resetReturned: () => { returnedCount = 0; } };
}

// ---- Chrome: every variant in one page, alternating ----

function timeOps(op, iterations) {
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) op();
  return (iterations / (performance.now() - t0)) * 1000;
}

function calibrate(op, minMs) {
  let n = 1;
  for (;;) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) op();
    const ms = performance.now() - t0;
    if (ms >= minMs) return n;
    n = Math.max(n + 1, Math.ceil((n * minMs * 1.2) / Math.max(ms, 0.01)));
  }
}

function medianOf(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** chromeKernel.mjs entry. */
export async function run(args = {}) {
  if (args.pool !== undefined) usePool(Number(args.pool));
  const cases = args.cases || Object.keys(CASES);
  const sides = args.variants || SIDES;
  const rounds = Number(args.rounds ?? 7);
  const minMs = Number(args.minMs ?? 40);
  const all = {};
  const checksums = {};
  for (const s of sides) {
    all[s] = {};
    checksums[s] = 2166136261;
    for (const c of cases) {
      const b = await setupBulletKernel(c, SEED, KERNELS[s]);
      const op = s === 'js' ? b.js : b.wasm;
      b.resetReturned();
      op();
      checksums[s] = Math.imul(checksums[s] ^ b.hash(), 16777619) >>> 0;
      // Normal compiles, not OSR: short calls over the first 64 slots.
      for (let i = 0; i < 3000; i++) op(64);
      all[s][c] = op;
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  const iterations = {};
  for (const s of sides) {
    iterations[s] = {};
    for (const c of cases) iterations[s][c] = calibrate(() => all[s][c](), minMs);
  }
  const samples = Object.fromEntries(cases.map((c) => [c, Object.fromEntries(sides.map((s) => [s, []]))]));
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? sides : [...sides].reverse();
    for (const s of order) for (const c of cases) samples[c][s].push(timeOps(() => all[s][c](), iterations[s][c]));
  }
  const base = sides[0];
  const result = {};
  for (const c of cases) {
    result[c] = {};
    const baseMed = medianOf(samples[c][base]);
    for (const s of sides) {
      const med = medianOf(samples[c][s]);
      let wins = 0;
      for (let r = 0; r < rounds; r++) if (samples[c][s][r] > samples[c][base][r]) wins++;
      result[c][s] = {
        opsPerSec: med,
        deltaPct: ((med - baseMed) / baseMed) * 100,
        pairedWins: s === base ? null : wins,
        samples: samples[c][s],
      };
    }
  }
  return {
    feature: 'bullet-tick-wasm',
    seed: SEED,
    rounds,
    minMs,
    checksums,
    checksumsOk: sides.every((s) => checksums[s] === checksums[base]),
    cases: result,
  };
}

// ---- Node: one variant per process ----

if (typeof process !== 'undefined' && process.versions?.node) {
  const { isCli, parseArgs, timeIt, warmNormalCompile, writeReport } = await import('./microbenchHelpers.mjs');
  if (isCli(import.meta.url)) {
    const { machineState, warmWasm } = await import('./wasmKernelHelpers.mjs');
    const args = parseArgs();
    const variant = String(args.variant || 'wasm_lean');
    if (variant !== 'js' && !KERNELS[variant]) throw new Error(`unknown variant ${variant}`);
    if (args.pool !== undefined) usePool(Number(args.pool));
    const cases = {};
    let checksum = 2166136261;
    let tier = null;
    for (const name of Object.keys(CASES)) {
      const s = await setupBulletKernel(name, SEED, KERNELS[variant]);
      const op = variant === 'js' ? s.js : s.wasm;
      s.resetReturned();
      const left = op();
      const work = s.hash();
      checksum = Math.imul(checksum ^ work, 16777619) >>> 0;
      // Normal compiles, not OSR: short calls over the first 64 slots.
      if (variant !== 'js') tier = await warmWasm(s.k.tick, () => op(64));
      else warmNormalCompile(() => op(64));
      cases[name] = timeIt(`bullet tick ${variant} ${name} (${CASES[name].live} live, ${left} left)`, () => op(), { iterations: 10, warmup: 3 });
      cases[name].left = left;
      cases[name].checksum = work;
    }
    const report = {
      feature: 'bullet-tick-wasm',
      variant,
      functions: ['BulletPool.tick', `bulletTick.${KERNELS[variant] || 'bullet_tick'}`],
      pool: POOL,
      seed: SEED,
      checksum,
      wasmTier: tier,
      machine: machineState(),
      cases,
    };
    if (args.output) writeReport(String(args.output), report);
    else {
      console.log(`checksum ${checksum}${tier ? ` tier ${tier}` : ''}`);
      for (const [name, c] of Object.entries(cases)) console.log(`  ${name}: ${c.opsPerSec.toFixed(1)} ops/s (${c.left} left, checksum ${c.checksum})`);
    }
  }
}

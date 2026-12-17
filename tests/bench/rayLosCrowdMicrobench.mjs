#!/usr/bin/env node
/**
 * E-583: Ray.hasLineOfSight in Predator's fight, in Node (no workers): a squad of soldiers packed at Predator's density
 * (containerRadius(n, 10), radius 9 to 11 px each), civilians spread over the world around and inside it as Predator
 * spawns them, every collider in each 128 px cell its bounds overlap. The rays are the ones a soldier's scan casts
 * (soldierBehaviorFsm.js findACivilianToShoot): from a soldier to each of its 4 nearest civilians within 250 px. Inside
 * the squad most of them are blocked by the soldiers in between.
 *
 * Cases (each reports ops/s, one op one ray, and a checksum, the clear rays):
 *   losCrowd       Ray.hasLineOfSight over the soldiers' rays, the call the scan makes: the kernel (wasm/rayCast.c) on
 *                  the crowd's columns in a shared memory, as in a logic worker.
 *   linecastCrowd  Ray.linecastBetweenEntities over the same rays (the closest blocker, for reference).
 * Before timing, every ray's hasLineOfSight is checked against !linecastBetweenEntities(...).blocked, against the
 * JavaScript before the kernel (tests/reference/lineOfSightJs.mjs, written to be read: it is not timed) and against a
 * brute force over every collider; a mismatch fails the run.
 *
 *   node tests/bench/rayLosCrowdMicrobench.mjs [--soldiers 6000] [--civilians 3000] [--seed 583] [--output path]
 *     [--check-only]   (the checks alone, no timing)
 */
import { Ray } from '../../src/core/ray.js';
import { Grid } from '../../src/core/grid.js';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { containerRadius, rayCircleIntersect } from '../../src/util/utils.js';
import { hasLineOfSightJs } from '../reference/lineOfSightJs.mjs';
import { connectRays } from './rayKernelWorld.mjs';
import { isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

const CELL = 128;
// Uniform random packing clumps more than Box2D's pushed-apart squad: 96 a cell keeps every collider in the grid (so the
// brute force can check every ray), where Predator holds its squad in 64.
const MAX_PER_CELL = 96;
const SIGHT = 250;
const K = 4;

/** The world, the grid and the soldiers' rays (pairs of entity indices). */
export function buildCrowd({ soldiers = 6000, civilians = 3000, seed = 583 } = {}) {
  const rng = mulberry32(seed);
  const n = soldiers + civilians;
  const squadRadius = containerRadius(soldiers, 10);
  const worldW = Math.ceil((2 * squadRadius + 1200) / CELL) * CELL;
  const worldH = worldW;
  const cols = worldW / CELL;
  const rows = worldH / CELL;
  Grid.cellSize = CELL;
  Grid.invCellSize = 1 / CELL;
  Grid.gridWidth = cols;
  Grid.gridHeight = rows;
  Grid.totalCells = cols * rows;
  Grid.maxEntitiesPerCell = MAX_PER_CELL;
  Grid.cellByteSize = 4 + MAX_PER_CELL * 2;
  Grid._cellIdStride = Grid.cellByteSize / 2;
  Grid._headerIds = 2;
  const buf = new ArrayBuffer(Grid.totalCells * Grid.cellByteSize);
  Grid._gridBuffer = buf;
  Grid._gridCounts = new Uint8Array(buf);
  Grid._gridEntities = new Uint16Array(buf);

  Transform.active = new Uint8Array(n).fill(1);
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Collider.active = new Uint8Array(n).fill(1);
  Collider.shapeType = new Uint8Array(n).fill(ShapeType.Circle);
  Collider.collisionLayer = new Uint8Array(n);
  Collider.collisionMask = new Uint32Array(n).fill(0xffffffff);
  Collider.offsetX = new Float32Array(n);
  Collider.offsetY = new Float32Array(n);
  Collider.radius = new Float32Array(n);
  Collider.width = new Float32Array(n);
  Collider.height = new Float32Array(n);

  const cx = worldW / 2;
  const cy = worldH / 2;
  for (let i = 0; i < n; i++) {
    if (i < soldiers) {
      const a = rng() * 2 * Math.PI;
      const r = Math.sqrt(rng()) * squadRadius;
      Transform.x[i] = cx + r * Math.cos(a);
      Transform.y[i] = cy + r * Math.sin(a);
    } else {
      Transform.x[i] = 20 + rng() * (worldW - 40);
      Transform.y[i] = 20 + rng() * (worldH - 40);
    }
    Collider.radius[i] = 10 * (0.9 + rng() * 0.2);
  }
  let dropped = 0;
  for (let i = 0; i < n; i++) {
    const r = Collider.radius[i];
    const c0 = Math.max(0, Math.floor((Transform.x[i] - r) / CELL));
    const c1 = Math.min(cols - 1, Math.floor((Transform.x[i] + r) / CELL));
    const r0 = Math.max(0, Math.floor((Transform.y[i] - r) / CELL));
    const r1 = Math.min(rows - 1, Math.floor((Transform.y[i] + r) / CELL));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) if (!Grid.addEntityToCell(row * cols + col, i)) dropped++;
    }
  }

  // Each soldier's 4 nearest civilians within its sight: the rays its scan casts (closest first).
  const pairs = [];
  const near = [];
  for (let s = 0; s < soldiers; s++) {
    near.length = 0;
    for (let c = soldiers; c < n; c++) {
      const dx = Transform.x[c] - Transform.x[s];
      const dy = Transform.y[c] - Transform.y[s];
      const d = dx * dx + dy * dy;
      if (d <= SIGHT * SIGHT) near.push([d, c]);
    }
    near.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    for (let k = 0; k < near.length && k < K; k++) pairs.push(s, near[k][1]);
  }
  return { n, soldiers, civilians, worldW, worldH, squadRadius, dropped, pairs: Int32Array.from(pairs) };
}

/** Whether any collider other than a and b crosses the segment a→b within its length (every collider tested). */
function bruteForceBlocked(a, b, n) {
  const x1 = Transform.x[a];
  const y1 = Transform.y[a];
  const dx = Transform.x[b] - x1;
  const dy = Transform.y[b] - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len === 0) return false;
  for (let i = 0; i < n; i++) {
    if (i === a || i === b) continue;
    const d = rayCircleIntersect(x1, y1, dx / len, dy / len, Transform.x[i], Transform.y[i], Collider.radius[i], len);
    if (d >= 0 && d < len) return true;
  }
  return false;
}

async function main() {
  const args = parseArgs();
  const soldiers = Number(args.soldiers ?? 6000);
  const civilians = Number(args.civilians ?? 3000);
  const seed = Number(args.seed ?? 583);
  const world = buildCrowd({ soldiers, civilians, seed });
  await connectRays();
  const { pairs, n } = world;
  const rays = pairs.length >> 1;
  console.log(`crowd: ${soldiers} soldiers (squad radius ${world.squadRadius.toFixed(0)} px), ${civilians} civilians, ` +
    `world ${world.worldW} px, ${world.dropped} cell entries past ${MAX_PER_CELL}; ${rays} rays`);

  let clear = 0;
  let mismatches = 0;
  for (let r = 0; r < rays; r++) {
    const a = pairs[2 * r];
    const b = pairs[2 * r + 1];
    const los = Ray.hasLineOfSight(a, b);
    const linecastBlocked = Ray.linecastBetweenEntities(a, b).blocked;
    // The brute force sees every collider; the grid only those it holds (a full cell drops some): check where none did.
    const brute = world.dropped === 0 ? bruteForceBlocked(a, b, n) : linecastBlocked;
    const js = hasLineOfSightJs(a, b);
    if (los === linecastBlocked || brute !== linecastBlocked || js !== los) {
      if (++mismatches <= 5) console.error(`MISMATCH ray ${a}->${b}: hasLineOfSight ${los}, in JavaScript ${js}, linecast blocked ${linecastBlocked}, brute ${brute}`);
    }
    if (los) clear++;
  }
  if (mismatches > 0) {
    console.error(`CORRECTNESS: FAILED (${mismatches}/${rays})`);
    process.exit(1);
  }
  console.log(`CORRECTNESS: OK (${rays} rays; ${clear} clear, ${rays - clear} blocked; ` +
    `${world.dropped === 0 ? 'brute force checked' : 'brute force skipped: full cells dropped entries'})`);
  if (args['check-only']) return;

  let sink = 0;
  const losAll = () => {
    let c = 0;
    for (let r = 0; r < rays; r++) if (Ray.hasLineOfSight(pairs[2 * r], pairs[2 * r + 1])) c++;
    return c;
  };
  const linecastAll = () => {
    let c = 0;
    for (let r = 0; r < rays; r++) if (!Ray.linecastBetweenEntities(pairs[2 * r], pairs[2 * r + 1]).blocked) c++;
    return c;
  };
  // A normal compile, not OSR: short calls first.
  warmNormalCompile(() => Ray.hasLineOfSight(pairs[0], pairs[1]));
  warmNormalCompile(() => Ray.linecastBetweenEntities(pairs[0], pairs[1]));
  const cases = {};
  const losRes = timeIt('losCrowd (hasLineOfSight, the scan\'s rays)', () => { sink += losAll(); }, { iterations: 1 });
  const lineRes = timeIt('linecastCrowd (linecastBetweenEntities, the same rays)', () => { sink += linecastAll(); }, { iterations: 1 });
  cases.losCrowd = { ms: losRes.ms, opsPerSec: (rays * losRes.iterations) / (losRes.ms / 1000), n: rays, seed, checksum: losAll() };
  cases.linecastCrowd = { ms: lineRes.ms, opsPerSec: (rays * lineRes.iterations) / (lineRes.ms / 1000), n: rays, seed, checksum: linecastAll() };
  for (const [k, c] of Object.entries(cases)) {
    console.log(`${k}: ${(c.opsPerSec / 1e6).toFixed(3)} M rays/s (${((c.ms / (rays * (k === 'losCrowd' ? losRes.iterations : lineRes.iterations))) * 1e6).toFixed(0)} ns a ray), checksum ${c.checksum}`);
  }
  console.log(`(sink=${sink})`);
  if (args.output) writeReport(String(args.output), { feature: 'rayLosCrowd', soldiers, civilians, seed, rays, cases });
}

if (isCli(import.meta.url)) main();

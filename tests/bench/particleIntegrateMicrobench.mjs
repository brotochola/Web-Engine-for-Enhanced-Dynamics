// Microbenchmark + correctness check for src/util/particleIntegrate.js (L1 isolated).
//
// Exercises the exact functions particle_worker.js calls (updateParticlePhysicsBuffers,
// buildActiveListBuffers, buildActiveAndVisibleListBuffers) against a real
// ParticleComponent SoA + ParticleEmitter free list, with no workers/camera involved.
//
// Usage:
//   node tests/bench/particleIntegrateMicrobench.mjs
//   node tests/bench/particleIntegrateMicrobench.mjs --particles 8192 --steps 3000 --output tests/results/particle-integrate-micro.json

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import {
  updateParticlePhysicsBuffers,
  buildActiveListBuffers,
  buildActiveAndVisibleListBuffers,
} from '../reference/particleIntegrate.mjs';
import { PARTICLE_TWEEN } from '../../src/util/particleTween.js';
import { PerformanceObserver } from 'node:perf_hooks';
import { mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const MAX_PARTICLES = Number(args.particles ?? 8192);
const STEPS = Number(args.steps ?? 3000);
const SEED = Number(args.seed ?? 0xc0ffee);
const OUTPUT = args.output ? String(args.output) : null;

const DT = 1000 / 60; // ms, fixed-step frame
const DT_RATIO = 1;
const _camBounds = {
  zoom: 1,
  cameraOffsetX: 0,
  cameraOffsetY: 0,
  minX: -1e6,
  maxX: 1e6,
  minY: -1e6,
  maxY: 1e6,
};

function physics(activeIndices, count, decalsEnabled = false, particlesToStamp = null) {
  return updateParticlePhysicsBuffers(
    ParticleComponent,
    activeIndices,
    count,
    DT,
    DT_RATIO,
    decalsEnabled,
    particlesToStamp,
  );
}

function buildList(maxP, active, localIndices, activeData, expectedActive) {
  return buildActiveListBuffers(maxP, active, localIndices, activeData, expectedActive);
}

// ============================================================================
// SETUP
// ============================================================================
const bufferSize = ParticleComponent.getBufferSize(MAX_PARTICLES);
ParticleComponent.initializeArrays(new SharedArrayBuffer(bufferSize), MAX_PARTICLES);

ParticleEmitter.initialize(MAX_PARTICLES);
ParticleEmitter.initializeFreeList(new SharedArrayBuffer(MAX_PARTICLES * 2), new SharedArrayBuffer(8));
ParticleEmitter.resetFreeListInterleaved();

const rng = mulberry32(SEED);

const components = {
  active: ParticleComponent.active,
  x: ParticleComponent.x,
  y: ParticleComponent.y,
  z: ParticleComponent.z,
  vx: ParticleComponent.vx,
  vy: ParticleComponent.vy,
  vz: ParticleComponent.vz,
  lifespan: ParticleComponent.lifespan,
  currentLife: ParticleComponent.currentLife,
  gravity: ParticleComponent.gravity,
  alpha: ParticleComponent.alpha,
  fadeOnTheFloor: ParticleComponent.fadeOnTheFloor,
  timeOnFloor: ParticleComponent.timeOnFloor,
  initialAlpha: ParticleComponent.initialAlpha,
  stayOnTheFloor: ParticleComponent.stayOnTheFloor,
  despawnOnGroundContact: ParticleComponent.despawnOnGroundContact,
  flat: ParticleComponent.flat,
};

/**
 * Spawn `n` particles directly into the SoA via the real free list (bypasses
 * ParticleEmitter._spawn — this L1 bench isolates integrate, not emit).
 */
function spawnDirect(n, { flat, x0, y0, vx0, vy0, z0 = 0, vz0 = 0, gravity = 0, lifespan = 65535, despawnOnGroundContact = 0, stayOnTheFloor = 0, fadeOnTheFloor = 0 }) {
  const indices = [];
  for (let k = 0; k < n; k++) {
    const i = ParticleEmitter.acquireIndex();
    if (i < 0) break;
    components.active[i] = 1;
    components.x[i] = x0;
    components.y[i] = y0;
    components.z[i] = flat ? 0 : z0;
    components.vx[i] = vx0;
    components.vy[i] = vy0;
    components.vz[i] = flat ? 0 : vz0;
    components.gravity[i] = gravity;
    components.lifespan[i] = lifespan;
    components.currentLife[i] = 0;
    components.alpha[i] = 1;
    components.fadeOnTheFloor[i] = fadeOnTheFloor;
    components.timeOnFloor[i] = 0;
    components.initialAlpha[i] = 0;
    components.stayOnTheFloor[i] = stayOnTheFloor ? 1 : 0;
    components.despawnOnGroundContact[i] = despawnOnGroundContact ? 1 : 0;
    components.flat[i] = flat ? 1 : 0;
    ParticleComponent.tweenMask[i] = 0;
    ParticleComponent.hasAngularVel[i] = 0;
    ParticleComponent.animMode[i] = 0;
    indices.push(i);
  }
  return indices;
}

function despawnIndices(indices) {
  for (const i of indices) {
    if (components.active[i]) {
      components.active[i] = 0;
      ParticleEmitter.returnToPool(i);
    }
  }
}

// ============================================================================
// CORRECTNESS — mixed categories run through the real per-frame sequence
// (buildActiveListBuffers -> updateParticlePhysicsBuffers) for N steps.
// ============================================================================
let mismatches = 0;
function check(cond, msg) {
  if (!cond) {
    mismatches++;
    console.error(`CORRECTNESS: ${msg}`);
  }
}

{
  const CNT = 50;
  const CORRECTNESS_STEPS = 300;

  // A: flat survivor — never despawns, exact-integer checksum (Float32 exact for small ints).
  const catA = spawnDirect(CNT, { flat: true, x0: 0, y0: 0, vx0: 3, vy0: 5, lifespan: 65535 });
  // B: heighted, despawns on ground contact.
  const catB = spawnDirect(CNT, { flat: false, x0: 0, y0: 0, vx0: 0, vy0: 0, z0: 50, vz0: 0, gravity: 2, despawnOnGroundContact: 1, lifespan: 65535 });
  // C: heighted, stamps once on ground contact then despawns (stayOnTheFloor).
  const catC = spawnDirect(CNT, { flat: false, x0: 0, y0: 0, vx0: 0, vy0: 0, z0: 50, vz0: 0, gravity: 2, stayOnTheFloor: 1, lifespan: 65535 });
  // D: heighted, fades out on the floor then despawns.
  const catD = spawnDirect(CNT, { flat: false, x0: 0, y0: 0, vx0: 0, vy0: 0, z0: 50, vz0: 0, gravity: 2, fadeOnTheFloor: 200, lifespan: 65535 });
  // E: short lifespan — despawns by lifetime almost immediately, independent of z/flat.
  const catE = spawnDirect(CNT, { flat: true, x0: 0, y0: 0, vx0: 0, vy0: 0, lifespan: 50 });

  check(catA.length === CNT && catB.length === CNT && catC.length === CNT && catD.length === CNT && catE.length === CNT, 'setup: not all correctness particles were spawned (pool too small?)');

  const activeIndices = new Uint16Array(MAX_PARTICLES);
  const stampScratch = new Uint16Array(MAX_PARTICLES);
  let totalStamped = 0;

  for (let step = 0; step < CORRECTNESS_STEPS; step++) {
    const expectedActive = ParticleEmitter.getActiveCount();
    const count = buildList(MAX_PARTICLES, components.active, activeIndices, null, expectedActive);
    const { stampedCount } = physics(activeIndices, count, true, stampScratch);
    totalStamped += stampedCount;
    for (let s = 0; s < stampedCount; s++) {
      ParticleEmitter.returnToPool(stampScratch[s]);
    }
  }

  for (const i of catA) {
    check(components.active[i] === 1, `catA[${i}] flat survivor should still be active`);
  }
  let sumX = 0;
  let sumY = 0;
  for (const i of catA) {
    sumX += components.x[i];
    sumY += components.y[i];
  }
  check(sumX === CNT * 3 * CORRECTNESS_STEPS, `catA sumX ${sumX} !== ${CNT * 3 * CORRECTNESS_STEPS} (exact flat-integrate checksum)`);
  check(sumY === CNT * 5 * CORRECTNESS_STEPS, `catA sumY ${sumY} !== ${CNT * 5 * CORRECTNESS_STEPS} (exact flat-integrate checksum)`);

  for (const i of catB) check(components.active[i] === 0, `catB[${i}] should have despawned on ground contact`);
  for (const i of catC) check(components.active[i] === 0, `catC[${i}] should have despawned after stamping`);
  for (const i of catD) check(components.active[i] === 0, `catD[${i}] should have despawned after fade-out`);
  for (const i of catE) check(components.active[i] === 0, `catE[${i}] should have despawned by lifetime`);

  check(totalStamped === CNT, `totalStamped ${totalStamped} !== ${CNT} (each stayOnTheFloor particle stamps exactly once)`);

  despawnIndices([...catA, ...catB, ...catC, ...catD, ...catE]);
  check(ParticleEmitter.getFreeCount() === MAX_PARTICLES, 'pool should be fully free after correctness recycle');
}

if (mismatches > 0) {
  console.error(`CORRECTNESS: FAILED (${mismatches} issues)`);
  process.exit(1);
}
console.log(`CORRECTNESS: OK (flat checksum + ground/stamp/fade/lifetime despawn round-trip, ${MAX_PARTICLES} particles)`);
console.log(`config: maxParticles=${MAX_PARTICLES} steps=${STEPS} seed=${SEED}`);

// ============================================================================
// TIMING
// ============================================================================
const PARTICLES_PER_CASE = Math.min(2048, MAX_PARTICLES);
const cases = {};
let occupancyMeta = null;

function resetLife(indices) {
  for (const i of indices) components.currentLife[i] = 0;
}

// --- flat_N: pure XY integration, no ground/floor branches ever taken ---
{
  const N = PARTICLES_PER_CASE;
  const indices = spawnDirect(N, {
    flat: true,
    x0: 0,
    y0: 0,
    vx0: 0, // overwritten per-particle below for variety
    vy0: 0,
    lifespan: 65535,
  });
  for (const i of indices) {
    components.vx[i] = (rng() - 0.5) * 80;
    components.vy[i] = (rng() - 0.5) * 80;
  }
  const activeIndices = new Uint16Array(indices);

  cases.flat_N = timeIt(
    `flat_N physics (${N} particles/step)`,
    (steps) => {
      resetLife(indices);
      for (let s = 0; s < steps; s++) {
        physics(activeIndices, N);
      }
    },
    { iterations: STEPS }
  );

  despawnIndices(indices);
}

// --- heighted_N: airborne the whole run (deep z start) — falling branch dominated ---
{
  const N = PARTICLES_PER_CASE;
  const indices = spawnDirect(N, {
    flat: false,
    x0: 0,
    y0: 0,
    vx0: 0,
    vy0: 0,
    z0: 0,
    vz0: 0,
    gravity: 0,
    lifespan: 65535,
  });
  for (const i of indices) {
    components.x[i] = (rng() - 0.5) * 800;
    components.y[i] = (rng() - 0.5) * 600;
    components.z[i] = 500 + rng() * 1500;
    components.vx[i] = (rng() - 0.5) * 40;
    components.vy[i] = (rng() - 0.5) * 40;
    components.vz[i] = (0.5 - rng()) * 10;
    components.gravity[i] = 0.1 + rng() * 0.2;
  }
  const activeIndices = new Uint16Array(indices);

  cases.heighted_N = timeIt(
    `heighted_N physics (${N} particles/step, airborne)`,
    (steps) => {
      resetLife(indices);
      for (let s = 0; s < steps; s++) {
        physics(activeIndices, N);
      }
    },
    { iterations: STEPS }
  );

  despawnIndices(indices);
}

// --- mixed: 50/50 flat + heighted in one activeIndices batch ---
{
  const N = PARTICLES_PER_CASE;
  const half = N >> 1;
  const flatIndices = spawnDirect(half, { flat: true, x0: 0, y0: 0, vx0: 0, vy0: 0, lifespan: 65535 });
  const heightedIndices = spawnDirect(N - half, {
    flat: false,
    x0: 0,
    y0: 0,
    vx0: 0,
    vy0: 0,
    z0: 0,
    vz0: 0,
    gravity: 0,
    lifespan: 65535,
  });
  for (const i of flatIndices) {
    components.vx[i] = (rng() - 0.5) * 80;
    components.vy[i] = (rng() - 0.5) * 80;
  }
  for (const i of heightedIndices) {
    components.x[i] = (rng() - 0.5) * 800;
    components.y[i] = (rng() - 0.5) * 600;
    components.z[i] = 500 + rng() * 1500;
    components.vx[i] = (rng() - 0.5) * 40;
    components.vy[i] = (rng() - 0.5) * 40;
    components.vz[i] = (0.5 - rng()) * 10;
    components.gravity[i] = 0.1 + rng() * 0.2;
  }
  const allIndices = [...flatIndices, ...heightedIndices];
  const activeIndices = new Uint16Array(allIndices);
  const totalN = allIndices.length;

  cases.mixed = timeIt(
    `mixed physics (${totalN} particles/step, 50% flat)`,
    (steps) => {
      resetLife(allIndices);
      for (let s = 0; s < steps; s++) {
        physics(activeIndices, totalN);
      }
    },
    { iterations: STEPS }
  );

  despawnIndices(allIndices);
}

// --- rot_tween_N: rotation from/to in radians (same storage spawn writes) ---
{
  const N = PARTICLES_PER_CASE;
  const indices = spawnDirect(N, { flat: true, x0: 0, y0: 0, vx0: 0, vy0: 0, lifespan: 65535 });
  const toRad = Math.PI;
  for (const i of indices) {
    ParticleComponent.tweenMask[i] = PARTICLE_TWEEN.ROT;
    ParticleComponent.rotFrom[i] = 0;
    ParticleComponent.rotTo[i] = toRad;
    ParticleComponent.easeId[i] = 0;
  }
  const activeIndices = new Uint16Array(indices);

  cases.rot_tween_N = timeIt(
    `rot_tween_N physics (${N} particles/step, rotation from→to)`,
    (steps) => {
      resetLife(indices);
      for (let s = 0; s < steps; s++) {
        physics(activeIndices, N);
      }
    },
    { iterations: STEPS }
  );

  despawnIndices(indices);
}

// --- fade_tween_*: alpha + scale from/to on every particle (E-59) ---
// Every particle takes the tween path, so applyParticleEase runs once per
// particle per step: LERP, one polynomial curve, and all 14 ids mixed. The
// checksum is the alpha/scale bits after a fixed 600-step replay, so the ease
// rewrite must give the same floats. minorGcPer1000 counts minor GCs over 1000
// steps (a non-inlined ease boxes its double argument and result).
for (const [key, easeOf] of [
  ['fade_tween_lerp_N', () => 0],
  ['fade_tween_quad_out_N', () => 2],
  ['fade_tween_mixed_N', (i) => i % 14],
]) {
  const N = PARTICLES_PER_CASE;
  const indices = spawnDirect(N, { flat: true, x0: 0, y0: 0, vx0: 0, vy0: 0, lifespan: 65535 });
  for (const i of indices) {
    ParticleComponent.tweenMask[i] = PARTICLE_TWEEN.ALPHA | PARTICLE_TWEEN.SCALEX | PARTICLE_TWEEN.SCALEY;
    ParticleComponent.alphaFrom[i] = 1;
    ParticleComponent.alphaTo[i] = 0;
    ParticleComponent.scaleXFrom[i] = 0.5;
    ParticleComponent.scaleXTo[i] = 2;
    ParticleComponent.scaleYFrom[i] = 2;
    ParticleComponent.scaleYTo[i] = 0.25;
    ParticleComponent.easeId[i] = easeOf(i);
  }
  const activeIndices = new Uint16Array(indices);

  cases[key] = timeIt(
    `${key} physics (${N} particles/step, alpha+scale tween)`,
    (steps) => {
      resetLife(indices);
      for (let s = 0; s < steps; s++) {
        physics(activeIndices, N);
      }
    },
    { iterations: STEPS }
  );

  let minor = 0;
  const obs = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.detail?.kind === 1) minor++;
  });
  obs.observe({ entryTypes: ['gc'] });
  resetLife(indices);
  for (let s = 0; s < 1000; s++) physics(activeIndices, N);
  await new Promise((r) => setTimeout(r, 50));
  obs.disconnect();
  cases[key].minorGcPer1000 = minor;

  resetLife(indices);
  for (let s = 0; s < 600; s++) physics(activeIndices, N);
  const bits = new Uint32Array(1);
  const f32 = new Float32Array(bits.buffer);
  let h = 0x811c9dc5;
  for (const i of indices) {
    for (const v of [ParticleComponent.alpha[i], ParticleComponent.scaleX[i], ParticleComponent.scaleY[i]]) {
      f32[0] = v;
      h = Math.imul(h ^ bits[0], 16777619) >>> 0;
    }
  }
  cases[key].checksum = h;
  console.log(`  ${key}: ${cases[key].minorGcPer1000} minor GCs per 1000 steps, checksum ${h}`);

  despawnIndices(indices);
}

// --- build_lists_N: active-list scan cost alone (no physics), ~30% of the pool active ---
{
  const localIndices = new Uint16Array(MAX_PARTICLES);
  const activeArr = components.active;
  activeArr.fill(0);
  let targetActive = 0;
  for (let i = 0; i < MAX_PARTICLES; i++) {
    if (rng() < 0.3) {
      activeArr[i] = 1;
      targetActive++;
    }
  }

  cases.build_lists_N = timeIt(
    `buildActiveListBuffers (${MAX_PARTICLES} maxParticles, ~${targetActive} active)`,
    (iters) => {
      for (let n = 0; n < iters; n++) {
        buildList(MAX_PARTICLES, activeArr, localIndices, null, targetActive);
      }
    },
    { iterations: STEPS }
  );

  // Also exercise the camera-fused variant once so it's known to run cleanly (not separately timed).
  buildActiveAndVisibleListBuffers(
    ParticleComponent,
    MAX_PARTICLES,
    localIndices,
    null,
    null,
    targetActive,
    _camBounds,
    1,
  );

  activeArr.fill(0);
}

// Occupancy: flag scan + physics at 10/50/95% of the pool.
{
  const STEPS_OCC = Number(args['steps-occ'] ?? Math.min(STEPS, 800));
  const occupancy = {};
  const localIndices = new Uint16Array(MAX_PARTICLES);
  const componentsOcc = {
    active: ParticleComponent.active,
    x: ParticleComponent.x,
    y: ParticleComponent.y,
    z: ParticleComponent.z,
    vx: ParticleComponent.vx,
    vy: ParticleComponent.vy,
    vz: ParticleComponent.vz,
    lifespan: ParticleComponent.lifespan,
    currentLife: ParticleComponent.currentLife,
    gravity: ParticleComponent.gravity,
    alpha: ParticleComponent.alpha,
    fadeOnTheFloor: ParticleComponent.fadeOnTheFloor,
    timeOnFloor: ParticleComponent.timeOnFloor,
    initialAlpha: ParticleComponent.initialAlpha,
    stayOnTheFloor: ParticleComponent.stayOnTheFloor,
    despawnOnGroundContact: ParticleComponent.despawnOnGroundContact,
    flat: ParticleComponent.flat,
  };

  function resetPool() {
    ParticleComponent.active.fill(0);
    ParticleEmitter.resetFreeListInterleaved();
  }

  for (const occ of [10, 50, 95]) {
    resetPool();
    const liveCount = Math.max(1, Math.round((MAX_PARTICLES * occ) / 100));
    const indices = spawnDirect(liveCount, {
      flat: true,
      x0: 0,
      y0: 0,
      vx0: 12,
      vy0: 0,
      lifespan: 65535,
    });
    const key = `occ${occ}`;
    cases[`${key}_build`] = timeIt(
      `occ ${occ}% buildActiveListBuffers (${liveCount}/${MAX_PARTICLES})`,
      (iters) => {
        for (let n = 0; n < iters; n++) {
          buildList(MAX_PARTICLES, ParticleComponent.active, localIndices, null, liveCount);
        }
      },
      { iterations: STEPS_OCC }
    );
    cases[`${key}_integrate`] = timeIt(
      `occ ${occ}% build+physics (${liveCount}/${MAX_PARTICLES})`,
      (iters) => {
        for (let n = 0; n < iters; n++) {
          const count = buildList(MAX_PARTICLES, ParticleComponent.active, localIndices, null, liveCount);
          physics(localIndices, count);
          for (const i of indices) {
            ParticleComponent.currentLife[i] = 0;
            ParticleComponent.x[i] = 0;
          }
        }
      },
      { iterations: STEPS_OCC }
    );
    occupancy[key] = {
      liveCount,
      pool: MAX_PARTICLES,
      occPct: occ,
      buildOps: cases[`${key}_build`].opsPerSec,
      integrateOps: cases[`${key}_integrate`].opsPerSec,
    };
    despawnIndices(indices);
  }
  occupancyMeta = occupancy;
}

if (OUTPUT) {
  const caseSummary = {};
  for (const [key, result] of Object.entries(cases)) {
    caseSummary[key] = {
      ms: result.ms,
      opsPerSec: result.opsPerSec, // steps/sec (each step processes the case's whole particle set)
      iterations: result.iterations,
      ...(result.minorGcPer1000 !== undefined ? { minorGcPer1000: result.minorGcPer1000, checksum: result.checksum } : {}),
    };
  }
  writeReport(OUTPUT, {
    feature: 'particle-integrate',
    layer: 'L1',
    seed: SEED,
    maxParticles: MAX_PARTICLES,
    particlesPerCase: PARTICLES_PER_CASE,
    steps: STEPS,
    occupancy: occupancyMeta,
    cases: caseSummary,
  });
}

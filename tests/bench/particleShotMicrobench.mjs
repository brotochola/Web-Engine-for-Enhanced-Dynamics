#!/usr/bin/env node
/**
 * E-538: the particle emits of Predator's firefight, the way its game objects call them, through the shipped
 * ParticleEmitter (src/). Node, no browser: the structure of the cost and of the garbage, not Chrome's numbers.
 *
 *   node tests/bench/particleShotMicrobench.mjs [--case shot|chips|blood|all] [--form literal|preset] [--ops N] [--check]
 *     [--output path]
 *   node tests/bench/heapSampleNode.mjs -- tests/bench/particleShotMicrobench.mjs --case shot --check
 *
 * shot:  Person.shoot's emits: two muzzle sprites (a random texture of three, random scale and alpha, facing the shot)
 *        and Person.shootingSparks (10 to 19 sparks along the shot).
 * chips: House.onGotShot's chips (3 to 10 squares off a wall).
 * blood: Person.recieveDamage's blood (4 to 13 drops that stay on the floor).
 * One op is one call of the game's code (the shot's three emits, or one emit), in two forms:
 * literal: the config literal the game built before E-538, with its own random draws (the muzzle's texture, scale and
 *          alpha, the sparks' count);
 * preset:  the same emits from presets defined once (ParticleEmitter.define), as the game calls them since E-538: the
 *          texture list and the ranges drawn in the engine, the per-shot values as emitPreset's arguments.
 * Both forms write the same rows from the same seed, but for the draws the literal makes in the game's code.
 *
 * Reports ops/s, the bytes V8 allocated per op over --ops ops (its heap counters with GC observed: no count when a GC
 * ran in between) and a checksum of the rows 64 ops from the seed wrote. The sim clock goes a frame on every op, so an
 * old call is over by the time the ring comes round to it. Warm-up: the same op many times (a normal compile, not OSR).
 * --check: the checksum and the bytes per op, no timing.
 */
import v8 from 'node:v8';
import { PerformanceObserver } from 'node:perf_hooks';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { Layer } from '../../src/core/layer.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GPU_CALL_WORDS, GPU_RECIPE_WORDS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { seededRandom, rng } from '../../src/util/utils.js';
import { checksumInts, isCli, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

const MAX_PARTICLES = 4096;
const FRAME_MS = 1000 / 60;
const SEED = 0x5eed538;

function setup() {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  GpuParticles.initializeFromConfig({ layers: {}, particle: { maxParticlesPerThread: MAX_PARTICLES }, renderer: { ySort: true } });
  GpuParticles.writerSlot = 0;
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  globalThis.rng = seededRandom(SEED, 'particleShot');
  // Predator's particle textures, at the indices a bigAtlas gives them (getTextureId's lookups as in the game).
  installAtlas({ animations: { _whiteCircle: 1, blood: 1, muzzle1: 1, muzzle2: 1, muzzle3: 1, square: 1 } });
}

// ---------------------------------------------------------------------------------------------------------------------
// The game's calls, literal form (demos/predatorScene/gameObjects/person.js and house.js before E-538).
// ---------------------------------------------------------------------------------------------------------------------

function literalShot(muzzleX, muzzleY, shotDirX, shotDirY, muzzleHeightPx) {
  let n = ParticleEmitter.emit({
    count: 1,
    x: muzzleX,
    y: muzzleY + 1,
    texture: 'muzzle' + Math.floor(rng() * 3 + 1),
    scaleX: rng() * 0.5 + 0.5,
    scaleY: rng() * 0.5 + 0.5,
    rotC: shotDirX,
    rotS: shotDirY,
    alpha: rng() * 0.5 + 0.5,
    z: muzzleHeightPx,
    gravity: 0,
    lifespan: 50,
    speed: 0,
  });
  n += ParticleEmitter.emit({
    count: 1,
    x: muzzleX,
    y: muzzleY + 1,
    texture: 'muzzle' + Math.floor(rng() * 3 + 1),
    scaleX: rng() * 0.5 + 0.5,
    scaleY: rng() * 0.5 + 0.5,
    rotC: shotDirX,
    rotS: shotDirY,
    alpha: rng() * 0.5 + 0.5,
    z: muzzleHeightPx,
    gravity: 0,
    lifespan: 50,
    speed: 0,
  });
  n += ParticleEmitter.emit({
    count: Math.floor(rng() * 10) + 10,
    x: muzzleX,
    y: muzzleY + 1,
    z: muzzleHeightPx,
    dirX: shotDirX,
    dirY: shotDirY,
    spread: (10 * Math.PI) / 180,
    speed: { min: 6, max: 600 },
    rotation: { min: 0, max: Math.PI * 2 },
    vz: { min: -300, max: 60 },
    gravity: 1440,
    lifespan: { min: 33, max: 100 },
    scale: { min: 0.15, max: 0.5 },
    texture: '_whiteCircle',
    tint: { min: 0xffff00, max: 0xffffff },
    alpha: { min: 0.5, max: 0.8 },
    despawnOnGroundContact: true,
  });
  return n;
}

function literalChips(hitX, hitY, damage) {
  const count = Math.floor(damage * 8) + 3;
  return ParticleEmitter.emit({
    count,
    texture: 'square',
    x: hitX,
    y: hitY,
    z: 20,
    angleXY: { min: 0, max: Math.PI * 2 },
    speed: { min: 90, max: 240 },
    vz: { min: -360, max: -120 },
    lifespan: { min: 400, max: 800 },
    gravity: 1260,
    scale: { min: 0.15, max: 0.4 },
    alpha: { min: 0.7, max: 1 },
    tint: { min: 0xffff00, max: 0xffffff },
    rotation: { min: 0, max: Math.PI * 2 },
    stayOnTheFloor: false,
    despawnOnGroundContact: true,
  });
}

function literalBlood(x, y, damage) {
  return ParticleEmitter.emit({
    count: Math.floor(damage * (rng() * 10 + 4)),
    texture: 'blood',
    x,
    y,
    z: 30,
    angleXY: { min: 0, max: Math.PI * 2 },
    speed: { min: 42, max: 100 },
    vz: { min: 0, max: 240 },
    lifespan: 2000,
    gravity: 792,
    scale: { min: 0.12, max: 0.3 },
    alpha: { min: 0.66, max: 0.95 },
    tint: { min: 0xaaaaaa, max: 0xffffff },
    stayOnTheFloor: true,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The same calls from presets (demos/predatorScene/effectPresets.js since E-538): defined once, at module level.
// ---------------------------------------------------------------------------------------------------------------------

const MUZZLE_SPRITE = ParticleEmitter.define({
  count: 1,
  texture: ['muzzle1', 'muzzle2', 'muzzle3'],
  scaleX: { min: 0.5, max: 1 },
  scaleY: { min: 0.5, max: 1 },
  alpha: { min: 0.5, max: 1 },
  faceDirection: true,
  gravity: 0,
  lifespan: 50,
});
const SHOT_SPARKS = ParticleEmitter.define({
  spread: (10 * Math.PI) / 180,
  speed: { min: 6, max: 600 },
  rotation: { min: 0, max: Math.PI * 2 },
  vz: { min: -300, max: 60 },
  gravity: 1440,
  lifespan: { min: 33, max: 100 },
  scale: { min: 0.15, max: 0.5 },
  texture: '_whiteCircle',
  tint: { min: 0xffff00, max: 0xffffff },
  alpha: { min: 0.5, max: 0.8 },
  despawnOnGroundContact: true,
});
const WALL_CHIPS = ParticleEmitter.define({
  texture: 'square',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 90, max: 240 },
  vz: { min: -360, max: -120 },
  lifespan: { min: 400, max: 800 },
  gravity: 1260,
  scale: { min: 0.15, max: 0.4 },
  alpha: { min: 0.7, max: 1 },
  tint: { min: 0xffff00, max: 0xffffff },
  rotation: { min: 0, max: Math.PI * 2 },
  stayOnTheFloor: false,
  despawnOnGroundContact: true,
});
const WOUND_BLOOD = ParticleEmitter.define({
  texture: 'blood',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 42, max: 100 },
  vz: { min: 0, max: 240 },
  lifespan: 2000,
  gravity: 792,
  scale: { min: 0.12, max: 0.3 },
  alpha: { min: 0.66, max: 0.95 },
  tint: { min: 0xaaaaaa, max: 0xffffff },
  stayOnTheFloor: true,
});

function presetShot(muzzleX, muzzleY, shotDirX, shotDirY, muzzleHeightPx) {
  let n = ParticleEmitter.emitPreset(MUZZLE_SPRITE, muzzleX, muzzleY + 1, muzzleHeightPx, 1, shotDirX, shotDirY);
  n += ParticleEmitter.emitPreset(MUZZLE_SPRITE, muzzleX, muzzleY + 1, muzzleHeightPx, 1, shotDirX, shotDirY);
  n += ParticleEmitter.emitPreset(SHOT_SPARKS, muzzleX, muzzleY + 1, muzzleHeightPx, Math.floor(rng() * 10) + 10, shotDirX, shotDirY);
  return n;
}

function presetChips(hitX, hitY, damage) {
  return ParticleEmitter.emitPreset(WALL_CHIPS, hitX, hitY, 20, Math.floor(damage * 8) + 3);
}

function presetBlood(x, y, damage) {
  return ParticleEmitter.emitPreset(WOUND_BLOOD, x, y, 30, Math.floor(damage * (rng() * 10 + 4)));
}

/** The forms each case can run: literal (the game's code before E-538) and preset (since). */
export const FORMS = {
  literal: { shot: literalShot, chips: literalChips, blood: literalBlood },
  preset: { shot: presetShot, chips: presetChips, blood: presetBlood },
};

// ---------------------------------------------------------------------------------------------------------------------
// The driver: 256 cycling positions and shot directions, one op per call.
// ---------------------------------------------------------------------------------------------------------------------

const SLOTS = 256;
const PX = new Float64Array(SLOTS);
const PY = new Float64Array(SLOTS);
const DX = new Float64Array(SLOTS);
const DY = new Float64Array(SLOTS);
{
  const r = seededRandom(91, 'shotSlots');
  for (let s = 0; s < SLOTS; s++) {
    PX[s] = 100 + r() * 3000;
    PY[s] = 100 + r() * 2000;
    const a = r() * Math.PI * 2;
    DX[s] = Math.cos(a);
    DY[s] = Math.sin(a);
  }
}

function makeOp(caseName, form) {
  const calls = FORMS[form];
  if (!calls) throw new Error(`unknown form ${form} (${Object.keys(FORMS).join(', ')})`);
  let slot = 0;
  let sink = 0;
  const op =
    caseName === 'shot'
      ? () => {
          const s = slot++ & (SLOTS - 1);
          sink += calls.shot(PX[s], PY[s], DX[s], DY[s], 34);
          Time._advanceSimNow(FRAME_MS);
        }
      : caseName === 'chips'
        ? () => {
            const s = slot++ & (SLOTS - 1);
            sink += calls.chips(PX[s], PY[s], 0.15 + (s & 7) * 0.1);
            Time._advanceSimNow(FRAME_MS);
          }
        : caseName === 'blood'
          ? () => {
              const s = slot++ & (SLOTS - 1);
              sink += calls.blood(PX[s], PY[s], 0.4 + (s & 3) * 0.2);
              Time._advanceSimNow(FRAME_MS);
            }
          : null;
  if (!op) throw new Error(`unknown --case ${caseName} (shot, chips, blood)`);
  return { op, sink: () => sink };
}

/** A checksum of the rows 64 ops from the seed wrote: their recipes and their calls. */
function checksumOf(caseName, form) {
  setup();
  const { op } = makeOp(caseName, form);
  for (let k = 0; k < 64; k++) op();
  const ring = GpuParticles.layerOf().rings[0];
  const rows = ring.header[GPU_RING.CALLS];
  const recipes = checksumInts(ring.recipeBits.subarray(0, rows * GPU_RECIPE_WORDS));
  return (Math.imul(recipes, 31) + checksumInts(ring.callBits.subarray(0, rows * GPU_CALL_WORDS))) >>> 0;
}

/** Bytes V8 allocated per op over `ops` ops, from its heap counters; null when a GC ran in between. */
function bytesPerOp(op, ops) {
  let gcs = 0;
  const obs = new PerformanceObserver((list) => {
    gcs += list.getEntries().length;
  });
  obs.observe({ entryTypes: ['gc'] });
  const before = v8.getHeapStatistics().used_heap_size;
  for (let k = 0; k < ops; k++) op();
  const after = v8.getHeapStatistics().used_heap_size;
  obs.disconnect();
  if (gcs > 0 || after < before) return null;
  return (after - before) / ops;
}

export function runParticleShotMicrobench({ caseName = 'shot', form = 'literal', ops = 500, check = false } = {}) {
  const checksum = checksumOf(caseName, form);
  setup();
  const { op, sink } = makeOp(caseName, form);
  warmNormalCompile(op, 5000);
  const perOp = bytesPerOp(op, ops);
  const label = `${caseName} (${form})`;
  console.log(`${label}: checksum ${checksum}, ${perOp === null ? 'a GC ran: no count' : `${perOp.toFixed(1)} bytes allocated per op`}`);
  if (check) return { caseName, form, checksum, bytesPerOp: perOp, cases: {} };
  const cases = { op: timeIt(`particle ${label}`, op, { iterations: 2000, warmup: 500 }) };
  if (sink() === -1) console.log('');
  return { caseName, form, checksum, bytesPerOp: perOp, cases };
}

if (isCli(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const names = !args.case || args.case === 'all' ? ['shot', 'chips', 'blood'] : [String(args.case)];
  const forms = args.form ? [String(args.form)] : Object.keys(FORMS);
  const results = [];
  for (const caseName of names) {
    for (const form of forms) {
      results.push(runParticleShotMicrobench({
        caseName,
        form,
        ops: args.ops === undefined ? 500 : Number(args.ops),
        check: Boolean(args.check),
      }));
    }
  }
  if (args.output) writeReport(String(args.output), { results });
}

// E-589: the emit's sines and cosines (a spread's, an angleXY's, a rotation's) are its own, written out in writeBatch,
// not Math.sin and Math.cos. Held here against the emit before it (tests/helpers/legacyParticleEmitter.mjs, which wrote
// the same columns bit for bit as main 67212c6e did: particleEmitPresetParity.test.js), many particles a config from the
// same seeded generator: every value of the four columns they reach (vx, vy, rotC, rotS) within one float32 ulp, and
// few of them apart at all; every other column bit for bit.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { Layer } from '../../src/core/layer.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { seededRandom } from '../../src/util/utils.js';
import { LegacyParticleEmitter } from '../helpers/legacyParticleEmitter.mjs';

const POOL = 4096;
const COLUMNS = Object.keys(ParticleComponent.ARRAY_SCHEMA);
const TRIG_COLUMNS = new Set(['vx', 'vy', 'rotC', 'rotS']);

function setup() {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} }, true);
  ParticleComponent.initializeArrays(new SharedArrayBuffer(ParticleComponent.getBufferSize(POOL)), POOL);
  ParticleComponent.particleCount = POOL;
  for (const P of [ParticleEmitter, LegacyParticleEmitter]) {
    P.reset();
    P.initialize(POOL);
    P.initializeFreeList(new SharedArrayBuffer(POOL * 2), new SharedArrayBuffer(8));
  }
  SpriteSheetRegistry.clearForSceneUnload();
  SpriteSheetRegistry.register('bigAtlas', { animations: { spark: ['spark'] } });
}

/** The columns one emit of `cfg` in `mode` writes on fresh columns, from `seed`. */
function columnsOf(Emitter, mode, cfg, seed) {
  for (const key of COLUMNS) ParticleComponent[key].fill(0);
  Emitter.resetFreeListInterleaved(1);
  globalThis.rng = seededRandom(seed, 'trig');
  const spawned = Emitter[mode](cfg);
  const columns = {};
  for (const key of COLUMNS) columns[key] = ParticleComponent[key].slice();
  return { spawned, columns };
}

/** A float32 ulp at the larger of |a|, |b| and 1. */
function ulp32(a, b) {
  const m = Math.max(Math.abs(a), Math.abs(b), 1);
  return 2 ** (Math.floor(Math.log2(m)) - 23);
}

/**
 * N-479: the tween columns hold meaning only for a tweened or spinning particle (tweenMask or hasAngularVel): the emit
 * leaves an untweened one's as they were, where the old emit wrote them.
 */
const TWEEN_COLUMNS = new Set(['easeId', 'alphaFrom', 'alphaTo', 'scaleXFrom', 'scaleXTo', 'scaleYFrom', 'scaleYTo', 'tintFrom',
  'tintTo', 'rotFrom', 'rotTo', 'angularVelFrom', 'angularVelTo', 'easeIds']);
const untweened = (columns, i) => columns.tweenMask[i] === 0 && columns.hasAngularVel[i] === 0;

/** Compare the two runs: the trig columns' values apart, and the most ulps any is apart; the rest must be equal. */
function compare(old, now, label) {
  assert.equal(now.spawned, old.spawned, `${label}: spawned`);
  let values = 0;
  let apart = 0;
  let maxUlps = 0;
  for (const key of COLUMNS) {
    const x = old.columns[key];
    const y = now.columns[key];
    const trig = TRIG_COLUMNS.has(key);
    const tween = TWEEN_COLUMNS.has(key);
    for (let i = 0; i < old.spawned; i++) {
      if (trig) values++;
      if (Object.is(x[i], y[i])) continue;
      if (tween && untweened(old.columns, i)) continue;
      if (!trig) assert.fail(`${label}: ${key}[${i}] ${y[i]} where the old emit wrote ${x[i]}`);
      apart++;
      maxUlps = Math.max(maxUlps, Math.abs(x[i] - y[i]) / ulp32(x[i], y[i]));
    }
  }
  return { values, apart, maxUlps };
}

const CASES = [
  // A full turn and more, either way: every quarter of the reduction, angles up to 4 pi.
  ['angleXY over two turns either way', 'emitFlat', { angleXY: { min: -720, max: 720 }, speed: 1 }],
  ['a rotation over -2 to +3 turns', 'emitFlat', { rotation: { min: -720, max: 1080 } }],
  ['a rotation tween', 'emit', { rotation: { from: { min: 0, max: 360 }, to: 90 }, z: -5 }],
  // A spread past pi/4 (the reduction's first step), sampled, around a direction off the axes.
  ['a sampled spread of 3 radians', 'emit', { dirX: 0.6, dirY: 0.8, speed: { min: 0.5, max: 12 }, spread: { min: -3, max: 3 }, z: -5 }],
  ['a spread of 2 radians', 'emitFlat', { dirX: -0.28, dirY: 0.96, speed: 20, spread: 2 }],
  // Predator's shot sparks: a spread of 10 degrees and a rotation drawn per spark.
  ['Predator\'s shot sparks', 'emit', {
    x: 300, y: 401, z: -34, dirX: 0.8, dirY: -0.6, spread: (10 * Math.PI) / 180, speed: { min: 0.1, max: 10 },
    rotation: { min: 0, max: 360 }, vz: { min: -1, max: 5 }, gravity: 0.4, lifespan: { min: 33, max: 100 },
    scale: { min: 0.15, max: 0.5 }, texture: 'spark', tint: { min: 0xffff00, max: 0xffffff }, alpha: { min: 0.5, max: 0.8 },
    despawnOnGroundContact: true,
  }],
  // Predator's blood: an angleXY all around.
  ['Predator\'s blood', 'emit', {
    x: 50, y: 60, z: -30, texture: 'spark', angleXY: { min: 0, max: 360 }, speed: { min: 0.7, max: 1.66 },
    vz: { min: -4, max: 0 }, lifespan: 2000, gravity: 0.22, scale: { min: 0.12, max: 0.3 }, stayOnTheFloor: true,
  }],
  // Large angles: 10 million degrees (about 1.7e5 radians), where the reduction still holds.
  ['angleXY within 1e7 degrees', 'emitFlat', { angleXY: { min: -1e7, max: 1e7 }, speed: 3 }],
  // A range of one value (kind 1, no width): every particle at a quarter turn exactly.
  ['a rotation of exactly 90 degrees, drawn', 'emitFlat', { rotation: { min: 90, max: 90 } }],
];

test('the emit\'s own sines and cosines: within one float32 ulp of Math.sin and Math.cos, and rarely apart at all', () => {
  setup();
  let values = 0;
  let apart = 0;
  for (const [k, [label, mode, cfg]] of CASES.entries()) {
    for (let round = 0; round < 3; round++) {
      const full = { count: POOL, x: 0, y: 0, ...cfg };
      const seed = 589 + k * 31 + round;
      const old = columnsOf(LegacyParticleEmitter, mode, full, seed);
      const now = columnsOf(ParticleEmitter, mode, full, seed);
      assert.equal(now.spawned, POOL, `${label}: the whole pool`);
      const c = compare(old, now, `${label} (round ${round})`);
      assert.ok(c.maxUlps <= 1, `${label} (round ${round}): a value ${c.maxUlps} float32 ulps from the old emit's`);
      values += c.values;
      apart += c.apart;
    }
  }
  // About 0.03 % of the float32 values a sine or a cosine lands on differ by an ulp (the kernels are within 5.4e-11).
  assert.ok(apart / values < 0.002, `${apart} of ${values} values apart`);
});

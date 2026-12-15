// emit: a call is one row of its ring, and its particles are drawn from that row (src/util/gpuParticleRecord.js, the
// same draws the vertex shaders make). So these tests read the row (GPU_CALL), draw a particle and read its numbers
// (GPU_REC), and walk it with the reference evaluator (tests/reference/gpuParticleEval.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND, PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { rngFill, seededRandom } from '../../src/util/utils.js';
import { PARTICLE_EASE_SHIFT } from '../../src/util/particleTween.js';
import { gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import {
  GPU_CALL,
  GPU_CALL_PARTICLES,
  GPU_CALL_WORDS,
  GPU_FLAG,
  GPU_FLOOR,
  GPU_FRAME_MS,
  GPU_REC,
  GPU_RECIPE,
  GPU_RECIPE_HAS,
  GPU_RECIPE_WORDS,
  GPU_RECORD_FLOATS,
  GPU_RING,
  gpuCallRows,
  gpuLayerLayout,
  gpuRingCapacity,
  gpuWriterCount,
} from '../../src/util/gpuParticleLayout.js';
import { evaluateGpuParticle, gpuLanding, gpuTravel } from '../reference/gpuParticleEval.mjs';
import { SteppedParticles } from '../reference/steppedParticles.mjs';
import { DEG, DEG_MS, PX_S, PX_S2 } from '../helpers/particleUnits.mjs';

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
/** A layer of particles, as many as `maxParticles` in each thread's ring (maxParticlesPerThread). */
const layerOf = (maxParticles) => ({ kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: maxParticles });

/** A scene with one GPU layer, the clock bound and this realm writing ring `slot`, its camera's heightScaleY given. */
function setup(layer = { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 4096 }, { slot = 0, logic = 1, heightScaleY = 1 } = {}) {
  const layers = { smoke: layer };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers, camera: { heightScaleY } }, logic);
  GpuParticles.writerSlot = slot;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(1234, 'gpu');
  return () => {
    GpuParticles.reset();
    Layer.reset();
    Time.unbind();
  };
}

const ring = (slot = 0) => GpuParticles.layerOf('smoke').rings[slot];
const emit = (cfg) => ParticleEmitter.emit({ layer: 'smoke', flat: true, ...cfg });

/** The messages console.warn got while `run` ran. */
function warnings(run) {
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  try {
    run();
  } finally {
    console.warn = warn;
  }
  return warned;
}

/** Particle `index` of the call in row `row`, drawn from its recipe as the shaders draw it: GPU_REC's numbers, float32. */
function drawn(row = 0, index = 0, r = ring()) {
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  gpuParticleRecords(r, row, index, 1, rec, new Uint32Array(rec.buffer), 0);
  return rec;
}

/** The first `count` particles of the call in row `row`. */
function drawnFrom(row, count) {
  return Array.from({ length: count }, (_, index) => drawn(row, index));
}

/** A `_T` field of a drawn particle: uint32 bits kept in a float. */
const bitsOf = (rec, field) => new Uint32Array(rec.buffer, rec.byteOffset, GPU_RECORD_FLOATS)[field];
const easeOf = (rec, shift) => (bitsOf(rec, GPU_REC.EASES_T) >>> shift) & 15;

/** The CPU's row of call `row` of a ring: its particles, when the last is gone, and the box they can be drawn in. */
function callRow(row = 0, r = ring()) {
  const c = row * GPU_CALL_WORDS;
  return {
    first: r.callBits[c + GPU_CALL.FIRST],
    count: r.callBits[c + GPU_CALL.COUNT],
    end: r.calls[c + GPU_CALL.END_F],
    epochGen: r.callBits[c + GPU_CALL.EPOCH_GEN],
    minX: r.calls[c + GPU_CALL.MIN_X_F],
    minY: r.calls[c + GPU_CALL.MIN_Y_F],
    maxX: r.calls[c + GPU_CALL.MAX_X_F],
    maxY: r.calls[c + GPU_CALL.MAX_Y_F],
  };
}

const callsOf = (r = ring()) => Atomics.load(r.header, GPU_RING.CALLS) >>> 0;
const publishedOf = (r = ring()) => Atomics.load(r.header, GPU_RING.PUBLISHED) >>> 0;
const overflowsOf = (r = ring()) => Atomics.load(r.header, GPU_RING.OVERFLOW) >>> 0;

/**
 * The values lie in [min, max] (a recipe keeps its ranges as half floats: a tenth of a percent of slack) and, being many,
 * come near both ends.
 */
function checkRange(name, values, min, max) {
  const slack = (Math.abs(min) + Math.abs(max)) * 2 ** -10 + 1e-6;
  const least = Math.min(...values);
  const most = Math.max(...values);
  assert.ok(least >= min - slack && most <= max + slack, `${name}: ${least}..${most} is outside ${min}..${max}`);
  const reach = (max - min) * 0.15;
  assert.ok(least <= min + reach + slack && most >= max - reach - slack, `${name}: ${least}..${most} does not cover ${min}..${max}`);
}

/** How many numbers of globalThis.rng `run` drew: the stream is a seeded one, so the next number says where it stands. */
function drawsOf(run) {
  globalThis.rng = seededRandom(77, 'draws');
  run();
  const next = globalThis.rng();
  const same = seededRandom(77, 'draws');
  for (let k = 0; k < 8; k++) if (same() === next) return k;
  return -1;
}

test('seededRandom fills a batch with the numbers as many calls return, and rngFill draws from rng', () => {
  const calls = seededRandom(99, 'fill');
  const batch = seededRandom(99, 'fill');
  const out = new Float64Array(1000);
  batch.fill(out, 0, 500);
  batch.fill(out, 500, 500);
  for (let i = 0; i < 1000; i++) assert.equal(out[i], calls(), `number ${i}`);
  assert.equal(batch(), calls(), 'both left at the same place');
  const previous = globalThis.rng;
  try {
    globalThis.rng = seededRandom(5, 'fill');
    const expected = seededRandom(5, 'fill');
    rngFill(out, 3, 4);
    for (let i = 3; i < 7; i++) assert.equal(out[i], expected());
    globalThis.rng = () => 0.5;
    assert.throws(() => rngFill(out, 0, 1), /seededRandom/);
  } finally {
    globalThis.rng = previous;
  }
});

test('a call draws one number for its seed, however many particles it has; its particles are drawn from the seed', { concurrency: false }, () => {
  const restore = setup(layerOf(1 << 16));
  try {
    assert.equal(drawsOf(() => emit({ count: 1, x: 0, y: 0 })), 1, 'a call, a seed');
    assert.equal(drawsOf(() => emit({ count: 4000, x: { min: 0, max: 99 }, y: 0, speed: 1 * PX_S, angleXY: { min: 0, max: 360 * DEG } })), 1);
    assert.equal(drawsOf(() => emit({ count: { min: 5, max: 9 }, x: 0, y: 0 })), 2, 'its count is drawn first');
    assert.equal(drawsOf(() => emit({ count: 5000, x: 0, y: 0 })), 2, 'a call of two rows has two seeds');

    // The seed is the draw, as a uint32; the same seed draws the same particles, another seed other ones.
    globalThis.rng = seededRandom(31337, 'seed');
    const first = seededRandom(31337, 'seed')();
    const cfg = { count: 64, x: { min: -40, max: 40 }, y: { min: 0, max: 99 }, vx: { min: -2 * PX_S, max: 2 * PX_S }, vy: -1 * PX_S, lifespan: { min: 400, max: 900 } };
    emit(cfg);
    const row = callsOf() - 1;
    assert.equal(ring().recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE.SEED], (first * 4294967296) >>> 0);
    const again = drawn(row, 7);
    globalThis.rng = seededRandom(31337, 'seed');
    emit(cfg);
    assert.deepEqual(drawn(row + 1, 7), again, 'the same seed, the same particle');
    emit(cfg);
    assert.notDeepEqual(drawn(row + 2, 7), again, 'the next call has its own seed');
    assert.notDeepEqual(drawn(row, 8), again, 'and the next particle its own draws');
  } finally {
    restore();
  }
});

test('every number of a call is drawn inside the range the config gave', { concurrency: false }, () => {
  const restore = setup();
  try {
    assert.equal(emit({
      count: 200,
      x: { min: -40, max: 40 },
      y: { min: 100, max: 164 },
      angleXY: { min: 0, max: 90 * DEG },
      speed: { min: 1 * PX_S, max: 3 * PX_S },
      lifespan: { min: 400, max: 912 },
      drag: { min: 0.5, max: 3 },
      delay: { min: 0, max: 160 },
      gravity: 0.05 * PX_S2,
    }), 200);
    const all = drawnFrom(0, 200);
    const field = (index) => all.map((rec) => rec[index]);
    checkRange('x', field(GPU_REC.X0), -40, 40);
    checkRange('y', field(GPU_REC.Y0), 100, 164);
    checkRange('angle', all.map((rec) => Math.atan2(rec[GPU_REC.VY], rec[GPU_REC.VX])), 0, Math.PI / 2);
    checkRange('speed', all.map((rec) => Math.sqrt(rec[GPU_REC.VX] ** 2 + rec[GPU_REC.VY] ** 2)), 1, 3);
    checkRange('life', field(GPU_REC.LIFE), 400, 912);
    checkRange('drag, per frame', field(GPU_REC.DRAG), (0.5 * GPU_FRAME_MS) / 1000, (3 * GPU_FRAME_MS) / 1000);
    checkRange('birth, after the delay', field(GPU_REC.BIRTH), 0, 160);
    assert.ok(all.every((rec) => Math.abs(rec[GPU_REC.GRAVITY] - 0.05) < 1e-7), 'gravity is the call\'s');
  } finally {
    restore();
  }
});

test('a config in px/s, px/s², radians and rad/s is the particle that steps in frames: converted once, at the emit', { concurrency: false }, () => {
  const restore = setup();
  try {
    const frameS = GPU_FRAME_MS / 1000;
    emit({ count: 8, x: 0, y: 0, angleXY: Math.PI / 2, speed: 240, gravity: 540, drag: 3, rotation: Math.PI, angularVelocity: 2 * Math.PI });
    emit({ count: 8, x: 0, y: 0, flat: false, z: 10, vz: 120, vx: -60 });
    const near = (what, value, expected, within) => assert.ok(Math.abs(value - expected) <= within, `${what}: ${value}, not ${expected}`);
    for (const rec of drawnFrom(0, 8)) {
      near('straight down at 240 px/s: 4 px a frame', rec[GPU_REC.VY], 240 * frameS, 4e-3);
      near('no sideways speed (the angle is a half float)', rec[GPU_REC.VX], 0, 5e-3);
      near('540 px/s²: 0.15 px a frame²', rec[GPU_REC.GRAVITY], 540 * frameS * frameS, 1e-7);
      near('3/s of drag a frame', rec[GPU_REC.DRAG], 3 * frameS, 1e-3);
      near('half a turn', rec[GPU_REC.ROT_FROM], Math.PI, 2e-3);
      near('a turn a second, in rad/ms', rec[GPU_REC.SPIN_FROM], (2 * Math.PI) / 1000, 1e-5);
    }
    for (const rec of drawnFrom(1, 8)) {
      near('vz 120 px/s', rec[GPU_REC.VZ], 120 * frameS, 2e-3);
      near('vx -60 px/s', rec[GPU_REC.VX], -60 * frameS, 1e-3);
      near('the default gravity of one with height, 540 px/s²', rec[GPU_REC.GRAVITY], 540 * frameS * frameS, 1e-7);
    }
  } finally {
    restore();
  }
});

test('a heading and a spread: the speed goes along dirX, dirY turned by up to the spread either way', { concurrency: false }, () => {
  const restore = setup();
  try {
    emit({ count: 200, x: 0, y: 0, dirX: 0, dirY: -1, speed: { min: 1 * PX_S, max: 3 * PX_S }, spread: 0.3 });
    emit({ count: 200, x: 0, y: 0, dirX: 1, dirY: 0, speed: 2 * PX_S, spread: { min: 0.5, max: 0.9 } });
    const up = drawnFrom(0, 200);
    checkRange('speed', up.map((rec) => Math.sqrt(rec[GPU_REC.VX] ** 2 + rec[GPU_REC.VY] ** 2)), 1, 3);
    checkRange('turn from straight up', up.map((rec) => Math.atan2(rec[GPU_REC.VX], -rec[GPU_REC.VY])), -0.3, 0.3);
    const across = drawnFrom(1, 200);
    checkRange('a spread that is a range is the angle itself', across.map((rec) => Math.atan2(rec[GPU_REC.VY], rec[GPU_REC.VX])), 0.5, 0.9);
  } finally {
    restore();
  }
});

test('scale, alpha, tint, rotation and spin tween between their ends, over their ease; a range is drawn once', { concurrency: false }, () => {
  const restore = setup();
  try {
    const { QUAD_OUT, QUAD_IN, CUBIC_IN, LERP } = PARTICLE_EASE;
    emit({
      count: 200, x: 0, y: 0, lifespan: 1000,
      scale: { from: { min: 0.25, max: 0.75 }, to: { min: 1.5, max: 2.5 }, ease: QUAD_OUT },
      alpha: { from: 1, to: 0, ease: QUAD_IN },
      tint: { from: { min: 0x102030, max: 0xf0e0d0 }, to: { min: 0, max: 0x808080 }, ease: CUBIC_IN },
      rotation: { from: 0, to: { min: -90 * DEG, max: 90 * DEG } },
      angularVelocity: { from: { min: 0.1 * DEG_MS, max: 0.3 * DEG_MS }, to: 0 },
    });
    emit({ count: 200, x: 0, y: 0, lifespan: 1000, scaleX: { from: 1, to: 2, ease: CUBIC_IN }, scaleY: 3, alpha: { min: 0.3, max: 1 }, flipX: true });
    emit({ count: 3, x: 0, y: 0, lifespan: 1000, scale: 2, flipY: true });
    const tweened = drawnFrom(0, 200);
    const field = (recs, index) => recs.map((rec) => rec[index]);
    checkRange('scale from', field(tweened, GPU_REC.SCALE_X_FROM), 0.25, 0.75);
    checkRange('scale to', field(tweened, GPU_REC.SCALE_X_TO), 1.5, 2.5);
    assert.deepEqual(field(tweened, GPU_REC.SCALE_Y_FROM), field(tweened, GPU_REC.SCALE_X_FROM), 'scale is both axes, drawn once');
    assert.deepEqual(field(tweened, GPU_REC.SCALE_Y_TO), field(tweened, GPU_REC.SCALE_X_TO));
    assert.ok(tweened.every((rec) => rec[GPU_REC.ALPHA_FROM] === 1 && rec[GPU_REC.ALPHA_TO] === 0));
    checkRange('rotation to', field(tweened, GPU_REC.ROT_TO), (-90 * Math.PI) / 180, (90 * Math.PI) / 180);
    checkRange('spin from', field(tweened, GPU_REC.SPIN_FROM), (0.1 * Math.PI) / 180, (0.3 * Math.PI) / 180);
    assert.ok(tweened.every((rec) => rec[GPU_REC.ROT_FROM] === 0 && rec[GPU_REC.SPIN_TO] === 0));
    // A tint's ends are channels, each between the ends of its own.
    const channel = (recs, at, shift) => recs.map((rec) => (bitsOf(rec, at) >>> shift) & 255);
    for (const [shift, from, to] of [[16, 0x10, 0xf0], [8, 0x20, 0xe0], [0, 0x30, 0xd0]]) {
      checkRange(`tint from, channel at ${shift}`, channel(tweened, GPU_REC.TINT_FROM_T, shift), from, to);
      checkRange(`tint to, channel at ${shift}`, channel(tweened, GPU_REC.TINT_TO_T, shift), 0, 0x80);
    }
    const rec = tweened[0];
    assert.equal(easeOf(rec, PARTICLE_EASE_SHIFT.SCALEX), QUAD_OUT);
    assert.equal(easeOf(rec, PARTICLE_EASE_SHIFT.SCALEY), QUAD_OUT, 'scale\'s ease is both axes\'');
    assert.equal(easeOf(rec, PARTICLE_EASE_SHIFT.ALPHA), QUAD_IN);
    assert.equal(easeOf(rec, PARTICLE_EASE_SHIFT.TINT), CUBIC_IN);
    assert.equal(easeOf(rec, PARTICLE_EASE_SHIFT.ROT), LERP, 'no ease given: linear');
    assert.equal(bitsOf(rec, GPU_REC.EASES_T) & (GPU_FLAG.FLIP_X | GPU_FLAG.FLIP_Y), 0);

    const axes = drawnFrom(1, 200);
    assert.ok(axes.every((r) => r[GPU_REC.SCALE_X_FROM] === 1 && r[GPU_REC.SCALE_X_TO] === 2), 'scaleX tweens');
    assert.ok(axes.every((r) => r[GPU_REC.SCALE_Y_FROM] === 3 && r[GPU_REC.SCALE_Y_TO] === 3), 'scaleY stays');
    assert.equal(easeOf(axes[0], PARTICLE_EASE_SHIFT.SCALEX), CUBIC_IN);
    assert.equal(easeOf(axes[0], PARTICLE_EASE_SHIFT.SCALEY), LERP);
    checkRange('a plain range of alpha', field(axes, GPU_REC.ALPHA_FROM), 0.3, 1);
    assert.deepEqual(field(axes, GPU_REC.ALPHA_TO), field(axes, GPU_REC.ALPHA_FROM), 'is the same at the end');
    assert.equal(bitsOf(axes[0], GPU_REC.EASES_T) & GPU_FLAG.FLIP_X, GPU_FLAG.FLIP_X);
    const flat = drawn(2, 0);
    assert.equal(flat[GPU_REC.SCALE_X_FROM], 2);
    assert.equal(flat[GPU_REC.SCALE_Y_TO], 2);
    assert.equal(bitsOf(flat, GPU_REC.EASES_T) & (GPU_FLAG.FLIP_X | GPU_FLAG.FLIP_Y), GPU_FLAG.FLIP_Y);
  } finally {
    restore();
  }
});

test('scaleX alone or scaleY alone is the size of both axes, so the picture keeps its aspect; scale wins over both', { concurrency: false }, () => {
  const restore = setup();
  try {
    const { QUAD_OUT } = PARTICLE_EASE;
    const bothAxes = (rec) => [rec[GPU_REC.SCALE_X_FROM], rec[GPU_REC.SCALE_X_TO], rec[GPU_REC.SCALE_Y_FROM], rec[GPU_REC.SCALE_Y_TO]];
    const first = (cfg) => {
      const row = callsOf();
      emit({ count: 3, x: 0, y: 0, ...cfg });
      return drawn(row, 0);
    };
    for (const axis of ['scaleX', 'scaleY']) {
      assert.deepEqual(bothAxes(first({ [axis]: 3 })), [3, 3, 3, 3], `${axis} alone, a number`);
      const tween = first({ [axis]: { from: 1, to: 2, ease: QUAD_OUT } });
      assert.deepEqual(bothAxes(tween), [1, 2, 1, 2], `${axis} alone, over a life`);
      assert.equal(easeOf(tween, PARTICLE_EASE_SHIFT.SCALEX), QUAD_OUT);
      assert.equal(easeOf(tween, PARTICLE_EASE_SHIFT.SCALEY), QUAD_OUT, `${axis} alone: its ease is both axes'`);
      // A range is drawn once for the particle: the other axis takes the same draw.
      const row = callsOf();
      emit({ count: 100, x: 0, y: 0, [axis]: { min: 0.5, max: 2 } });
      const ranged = drawnFrom(row, 100);
      assert.ok(ranged.every((rec) => rec[GPU_REC.SCALE_X_FROM] === rec[GPU_REC.SCALE_Y_FROM]), `${axis} alone, a range`);
      assert.ok(new Set(ranged.map((rec) => rec[GPU_REC.SCALE_X_FROM])).size > 50, 'drawn for each particle');
    }
    assert.deepEqual(bothAxes(first({ scale: 2, scaleX: 5, scaleY: 7 })), [2, 2, 2, 2], 'scale, not the stretched picture');
    assert.deepEqual(bothAxes(first({ scaleX: 5, scaleY: 7 })), [5, 5, 7, 7], 'with both and no scale the picture is stretched');
  } finally {
    restore();
  }
});

test('the floor\'s keys reach the particle: bounces, their share and friction, fading, staying, despawning', { concurrency: false }, () => {
  const restore = setup();
  try {
    const floorOf = (rec) => bitsOf(rec, GPU_REC.FLOOR_T);
    const bouncesOf = (rec) => (floorOf(rec) >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES;
    const shareOf = (rec, shift) => (floorOf(rec) >>> shift) & GPU_FLOOR.SHARE_MASK;
    const flight = { flat: false, count: 200, x: 0, y: 300, z: { min: 20, max: 40 }, vz: { min: 0, max: 2 * PX_S }, gravity: 0.1 * PX_S2, lifespan: 20000 };
    const bouncing = { bounces: { min: 0, max: 2 }, bounciness: { min: 0.45, max: 0.5 }, bounceFriction: 0.6 };
    emit({ ...flight, ...bouncing, fadeOnTheFloor: 800, stayOnTheFloor: true });
    emit({ ...flight, despawnOnGroundContact: true, bounces: 2 });
    warnings(() => emit({ ...flight, flat: true, bounces: 2, stayOnTheFloor: true }));
    emit({ ...flight });
    emit({ ...flight, ...bouncing });

    const keys = drawnFrom(0, 200);
    assert.deepEqual([...new Set(keys.map(bouncesOf))].sort(), [0, 1, 2], 'each particle draws its bounces');
    checkRange('bounciness, in hundredths', keys.map((rec) => shareOf(rec, GPU_FLOOR.BOUNCINESS_SHIFT)), 45, 50);
    assert.ok(keys.every((rec) => shareOf(rec, GPU_FLOOR.FRICTION_SHIFT) === 60), 'friction is the call\'s');
    assert.ok(keys.every((rec) => (floorOf(rec) & GPU_FLOOR.FADE_MASK) * GPU_FLOOR.FADE_MS === 800), 'fading, in units of 16 ms');
    assert.ok(keys.every((rec) => (floorOf(rec) & GPU_FLOOR.STAY) !== 0 && floorOf(rec) >>> 31 === 0));

    const despawning = drawnFrom(1, 20);
    assert.ok(despawning.every((rec) => floorOf(rec) >>> 31 === 1 && (floorOf(rec) & GPU_FLOOR.STAY) === 0 && bouncesOf(rec) === 2));
    const has = (row) => ring().recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE.FRAME_0_HAS] >>> 16;
    assert.equal(has(1) & GPU_RECIPE_HAS.BOUNCE_SPANS, 0, 'bounces that are one number need no draw');
    assert.equal(has(0) & GPU_RECIPE_HAS.BOUNCE_SPANS, GPU_RECIPE_HAS.BOUNCE_SPANS);

    assert.equal(floorOf(drawn(2, 0)), 0, 'a flat particle has no floor');
    assert.equal(floorOf(drawn(3, 0)), 0, 'a heighted one with none of the keys rests where it lands');
    assert.equal(bitsOf(drawn(2, 0), GPU_REC.EASES_T) & GPU_FLAG.HEIGHTED, 0);
    assert.equal(bitsOf(drawn(3, 0), GPU_REC.EASES_T) & GPU_FLAG.HEIGHTED, GPU_FLAG.HEIGHTED);

    // Walked to the end of its life, each has bounced as often as it drew, and rests: the keys are the particle's rule.
    const out = {};
    for (const rec of drawnFrom(4, 200)) {
      evaluateGpuParticle(rec, 0, 15000, out);
      assert.ok(out.alive);
      assert.equal(out.bounced, bouncesOf(rec));
      assert.equal(out.z, 0);
    }
  } finally {
    restore();
  }
});

test('frames: a list cycles over life, anim random keeps one per particle, a name is its frame', { concurrency: false }, () => {
  const restore = setup();
  try {
    installAtlas({
      animations: { _empty: ['boom_0'], boom: ['boom_0', 'boom_1', 'boom_2'] },
      frames: { boom_0: { w: 40, h: 40 }, boom_1: { w: 300, h: 200 }, boom_2: { w: 8, h: 8 } },
    });
    const [id0, id1, id2] = ['boom_0', 'boom_1', 'boom_2'].map((name) => SpriteSheetRegistry.getTextureId(name));
    assert.equal(new Set([id0, id1, id2]).size, 3);
    const sheet = { spritesheet: 'bigAtlas', animation: 'boom' };
    emit({ ...sheet, count: 3, x: 0, y: 0, lifespan: 1000, frame: [0, 1, 2] });
    emit({ ...sheet, count: 200, x: 0, y: 0, lifespan: 1000, frame: [0, 1, 2], anim: 'random' });
    emit({ count: 3, x: 0, y: 0, lifespan: 1000, texture: 'boom_2' });
    emit({ ...sheet, count: 3, x: 0, y: 0, lifespan: 1000, frame: 1 });

    const cycling = drawn(0, 0);
    assert.equal((bitsOf(cycling, GPU_REC.EASES_T) & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT, 2, 'three frames');
    assert.equal(bitsOf(cycling, GPU_REC.TEX01_T), id0 | (id1 << 16));
    assert.equal(bitsOf(cycling, GPU_REC.TEX23_T) & 0xffff, id2);
    const out = {};
    for (const [age, frame, textureId] of [[100, 0, id0], [500, 1, id1], [900, 2, id2]]) {
      evaluateGpuParticle(cycling, 0, age, out);
      assert.deepEqual([out.frame, out.textureId], [frame, textureId], `at ${age} ms`);
    }

    const picked = drawnFrom(1, 200);
    assert.ok(picked.every((rec) => (bitsOf(rec, GPU_REC.EASES_T) & GPU_FLAG.FRAMES_MASK) === 0), 'one frame each, kept for life');
    const seen = new Set(picked.map((rec) => bitsOf(rec, GPU_REC.TEX01_T) & 0xffff));
    assert.deepEqual([...seen].sort(), [id0, id1, id2].sort(), 'and every frame is somebody\'s');

    assert.equal(bitsOf(drawn(2, 0), GPU_REC.TEX01_T) & 0xffff, id2, 'a texture name');
    assert.equal(bitsOf(drawn(3, 0), GPU_REC.TEX01_T) & 0xffff, id1, 'a frame of a sheet\'s animation');
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
    restore();
  }
});

test('a ring holds all of maxParticlesPerThread, up to the next power of two; a call row is 144 + 32 bytes', () => {
  assert.equal(gpuWriterCount(3), 4, 'main and three logic workers');
  assert.deepEqual([1, 64, 65, 4096, 100000, 2 ** 22].map(gpuRingCapacity), [64, 64, 128, 4096, 131072, 2 ** 22]);

  assert.equal(GPU_RECIPE_WORDS * 4, 144, 'a recipe: nine vec4 of 32 bits');
  assert.equal(GPU_CALL_WORDS * 4, 32);
  // A ring has a call row for every particle up to 8 192 (so calls of one particle fit), and one every two after that.
  assert.deepEqual([64, 4096, 8192, 16384, 1 << 16].map(gpuCallRows), [64, 4096, 8192, 8192, 1 << 15]);
  assert.equal(gpuCallRows(2 ** 30), 1 << 17, 'at most 2^17: 23 MB a ring');
  const layout = gpuLayerLayout([64, 128]);
  assert.deepEqual(layout.rings.map((r) => r.callRows), [64, 128]);
  assert.equal(layout.rings[1].headerByte % 64, 0);
  assert.ok(layout.rings[1].recipesByte >= layout.rings[0].callsByte + 64 * 32);
  assert.equal(layout.bytes, 64 + 64 * (144 + 32) + 64 + 128 * (144 + 32), 'a header, then a recipe and a call row for each');
});

test('a layer holds 1 to 16 777 216 particles in each ring; any other maxParticlesPerThread is refused, and none is 100 000', { concurrency: false }, () => {
  try {
    for (const maxParticles of [0, -1, 1.5, NaN, Infinity, 3e9, (1 << 24) + 1]) {
      assert.throws(() => setup(layerOf(maxParticles)), { name: 'RangeError', message: /layer's maxParticlesPerThread must be/ }, `maxParticles ${maxParticles}`);
    }
    for (const [maxParticles, capacity] of [[1, 64], [1000, 1024], [1048575, 1 << 20], [undefined, 131072]]) {
      const restore = setup(layerOf(maxParticles));
      try {
        assert.equal(ring().capacity, capacity, `maxParticles ${maxParticles}`);
        assert.equal(emit({ count: 3, x: 0, y: 0 }), 3);
      } finally {
        restore();
      }
    }
  } finally {
    GpuParticles.reset();
    Layer.reset();
    Time.unbind();
  }
});

test('the layer kind has no render queue and takes no CPU subscriptions', { concurrency: false }, () => {
  const restore = setup();
  try {
    const layer = Layer.get('smoke');
    assert.equal(layer.kind ?? layer._kind, LAYER_KIND.PARTICLES);
    assert.equal(Layer._hasRenderQueue[layer.id], 0);
    const meta = Layer.getSerializableData().layers?.[layer.id] ?? Layer._metadata.layers[layer.id];
    assert.equal(meta.kind, LAYER_KIND.PARTICLES);
    assert.deepEqual(meta.gpuParticles, { sortWithEntities: false, pixelSnap: false });
  } finally {
    restore();
  }
});

test('emit writes one call row, then publishes the counts', { concurrency: false }, () => {
  const restore = setup();
  try {
    Time._advanceSimNow(5000);
    const n = emit({
      count: 10, x: 100, y: { min: 200, max: 220 }, vx: 1 * PX_S, vy: -2 * PX_S, lifespan: 800,
      scale: { from: 1, to: 2, ease: PARTICLE_EASE.QUAD_OUT }, alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN }, tint: 0x336699,
    });
    assert.equal(n, 10);
    const r = ring(0);
    assert.equal(publishedOf(r), 10);
    assert.equal(callsOf(r), 1, 'ten particles, one row');
    assert.equal(r.epoch[0], 5000, 'the first emit puts the epoch at now');
    const row = callRow(0);
    assert.deepEqual([row.first, row.count], [0, 10]);
    assert.ok(Math.abs(row.end - 801) < 0.01, `it ends with its last death, a millisecond after: ${row.end}`);
    // Up 2 px a frame for 48 frames: the box reaches 96 px above the highest start.
    assert.ok(row.minX <= 100 && row.maxX >= 100 && row.minY <= 200 - 95 && row.maxY >= 220, 'and its box has them');
    for (let k = 0; k < 10; k++) {
      const rec = drawn(0, k);
      assert.equal(rec[GPU_REC.X0], 100);
      assert.ok(rec[GPU_REC.Y0] >= 200 && rec[GPU_REC.Y0] <= 220);
      assert.equal(rec[GPU_REC.LIFE], 800);
      assert.equal(rec[GPU_REC.BIRTH], 0, 'born as the call is written');
      assert.equal(bitsOf(rec, GPU_REC.TINT_FROM_T), 0x336699);
    }
    assert.equal(publishedOf(ring(1)), 0, 'other writers\' rings stay empty');
    assert.deepEqual(GpuParticles.stats('smoke')[0], { capacity: r.capacity, published: 10, calls: 1, overflows: 0 });
  } finally {
    restore();
  }
});

test('ParticleEmitter.stats: the calling thread\'s ring, every thread\'s, and null for a layer without particles', { concurrency: false }, () => {
  const restore = setup({ kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 1000 }, { slot: 1, logic: 2 });
  try {
    emit({ count: 7, x: 0, y: 0 });
    emit({ count: 5, x: 0, y: 0 });
    const empty = { capacity: 1024, emitted: 0, emits: 0, overflows: 0 };
    const mine = { capacity: 1024, emitted: 12, emits: 2, overflows: 0 };
    assert.deepEqual(ParticleEmitter.stats('smoke'), { ...mine, threads: [empty, mine, empty] }, 'the page, then the two logic workers');
    assert.deepEqual(ParticleEmitter.stats(Layer.get('smoke').id), ParticleEmitter.stats('smoke'), 'by id as by name');
    GpuParticles.writerSlot = -1;
    assert.deepEqual(ParticleEmitter.stats('smoke'), { capacity: 0, emitted: 0, emits: 0, overflows: 0, threads: [empty, mine, empty] },
      'a thread that cannot emit has no ring of its own');
    assert.equal(ParticleEmitter.stats('nowhere'), null);
    assert.equal(ParticleEmitter.stats(), null, 'no particles among the entities');
  } finally {
    restore();
  }
});

test('a call is one publish: its rows and its particles are whole before the count that makes them visible, stored once', { concurrency: false }, () => {
  const restore = setup(layerOf(1 << 14));
  const store = Atomics.store;
  try {
    const r = ring(0);
    const stored = [];
    Atomics.store = (array, index, value) => {
      if (array === r.header) {
        // What a reader that sees this count may read: the rows it counts.
        const rows = [0, 1].map((row) => [r.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT], r.recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE.SEED] !== 0]);
        stored.push([index === GPU_RING.CALLS ? 'calls' : index, value, publishedOf(r), rows]);
      }
      return store(array, index, value);
    };
    emit({ count: 5000, x: 0, y: 0 });
    Atomics.store = store;
    assert.deepEqual(stored, [['calls', 2, 5000, [[4096, true], [904, true]]]]);
  } finally {
    Atomics.store = store;
    restore();
  }
});

test('a call over 4096 particles is several rows, each with a seed of its own; a call costs its rows, not its particles', { concurrency: false }, () => {
  const restore = setup(layerOf(1 << 16));
  try {
    const r = ring(0);
    const cfg = { x: { min: 0, max: 100 }, y: 300, vx: { min: -2 * PX_S, max: 2 * PX_S }, vy: -1 * PX_S, lifespan: 1000 };
    for (const [count, rows] of [[1, 1], [8, 1], [4000, 1], [4096, 1], [4097, 2], [8192, 2], [8193, 3]]) {
      const before = callsOf();
      assert.equal(emit({ ...cfg, count }), count);
      assert.equal(callsOf() - before, rows, `${count} particles are ${rows} row${rows > 1 ? 's' : ''}`);
    }
    const first = callsOf();
    emit({ ...cfg, count: 10000 });
    assert.equal(callsOf() - first, 3);
    const rows = [0, 1, 2].map((k) => callRow(first + k));
    assert.deepEqual(rows.map((row) => row.count), [GPU_CALL_PARTICLES, GPU_CALL_PARTICLES, 10000 - 2 * GPU_CALL_PARTICLES]);
    assert.deepEqual(rows.map((row) => row.first), [publishedOf() - 10000, publishedOf() - 10000 + 4096, publishedOf() - 10000 + 8192]);
    // The rows are one call: the same end, box and epoch; only the seed is another.
    for (const row of rows) {
      assert.deepEqual([row.end, row.minX, row.minY, row.maxX, row.maxY, row.epochGen], [rows[0].end, rows[0].minX, rows[0].minY, rows[0].maxX, rows[0].maxY, rows[0].epochGen]);
    }
    const words = (k) => Array.from(r.recipeBits.subarray((first + k) * GPU_RECIPE_WORDS, (first + k + 1) * GPU_RECIPE_WORDS));
    assert.equal(new Set([0, 1, 2].map((k) => words(k)[GPU_RECIPE.SEED])).size, 3, 'a seed each');
    const base = words(0);
    base[GPU_RECIPE.SEED] = 0;
    for (const k of [1, 2]) {
      const same = words(k);
      same[GPU_RECIPE.SEED] = 0;
      assert.deepEqual(same, base, `row ${k} has the recipe of row 0`);
    }
    assert.notDeepEqual(drawn(first, 5), drawn(first + 1, 5), 'the same index of two rows is two particles');
  } finally {
    restore();
  }
});

test('emit throws on an ease that is not a PARTICLE_EASE value, before it publishes', { concurrency: false }, () => {
  const restore = setup();
  try {
    Time._advanceSimNow(5000);
    assert.throws(() => emit({ count: 4, alpha: { from: 1, to: 0, ease: 'quad.in' } }), TypeError);
    assert.throws(() => emit({ count: 4, tint: { from: 0xff0000, to: 0, ease: 'quad.in' } }), TypeError);
    const r = ring(0);
    assert.equal(publishedOf(r), 0);
    assert.equal(callsOf(r), 0);
    assert.equal(emit({ count: 4, alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN } }), 4);
  } finally {
    restore();
  }
});

test('a count that is a range is drawn, a count of nothing writes nothing', { concurrency: false }, () => {
  const restore = setup();
  try {
    const counts = Array.from({ length: 100 }, () => emit({ count: { min: 3, max: 9 }, x: 0, y: 0 }));
    assert.ok(counts.every((n) => Number.isInteger(n) && n >= 3 && n <= 9));
    assert.ok(new Set(counts).size >= 5, `the counts vary: ${[...new Set(counts)].sort()}`);
    const calls = callsOf();
    assert.equal(emit({ count: 0, x: 0, y: 0 }), 0);
    assert.equal(emit({ count: -3, x: 0, y: 0 }), 0);
    assert.equal(emit({ count: 0.2, x: 0, y: 0 }), 0, 'rounded: a fifth of a particle is none');
    assert.equal(emit({ count: 2.6, x: 0, y: 0 }), 3);
    assert.equal(callsOf(), calls + 1, 'only the call of three wrote a row');
    assert.equal(emit({ x: 0, y: 0 }), 1, 'a call with no count is one particle');
  } finally {
    restore();
  }
});

test('a flat particle is where the steps put it, frame after frame', { concurrency: false }, () => {
  const restore = setup();
  try {
    emit({
      count: 1, x: 10, y: 20, vx: 2.5 * PX_S, vy: -6 * PX_S, gravity: 0.2 * PX_S2, lifespan: 2000,
      scale: { from: 0.5, to: 2, ease: PARTICLE_EASE.CUBIC_OUT }, alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN },
    });
    const rec = drawn(0, 0);
    const stepped = new SteppedParticles(rec, 1);
    const out = {};
    for (let f = 1; f <= 90; f++) {
      stepped.step(GPU_FRAME_MS);
      evaluateGpuParticle(rec, 0, f * GPU_FRAME_MS, out);
      assert.ok(out.alive);
      for (const [name, value] of [['x', out.x], ['y', out.y], ['scaleX', out.scaleX], ['alpha', out.alpha]]) {
        assert.ok(Math.abs(value - stepped[name][0]) < 1e-3, `${name} at frame ${f}: ${value} vs ${stepped[name][0]}`);
      }
    }
  } finally {
    restore();
  }
});

test('a heighted GPU particle rises like a CPU one, lands, and rests where it landed', { concurrency: false }, () => {
  const restore = setup();
  try {
    emit({ flat: false, x: 0, y: 300, z: 2, vz: 1.5 * PX_S, gravity: 0.01 * PX_S2, lifespan: 60000 });
    const rec = drawn();
    const out = {};
    // z is px of height, positive up (Transform.z's): vz -= g; z += vz each frame: z(t) = z0 + vz·t - g·(t² + t)/2
    evaluateGpuParticle(rec, 0, 60 * GPU_FRAME_MS, out);
    assert.ok(Math.abs(out.z - (2 + 1.5 * 60 - (0.01 * (3600 + 60)) / 2)) < 1e-4);
    assert.ok(out.z > 0, 'in the air');
    assert.equal(out.rest, -1, 'not on the floor yet');
    assert.equal(out.groundY, 300, 'the ground point does not move');
    assert.equal(out.y, 300 - out.z, 'drawn z higher on a camera with heightScaleY 1');
    evaluateGpuParticle(rec, 0, 60 * GPU_FRAME_MS, out, 0.5);
    assert.equal(out.y, 300 - out.z * 0.5, 'and z x heightScaleY higher on a tilted camera');
    evaluateGpuParticle(rec, 0, 2000 * GPU_FRAME_MS, out);
    assert.ok(out.alive, 'it rests, and its life goes on');
    assert.equal(out.z, 0, 'it has landed');
    assert.ok(out.rest >= 0, 'and rests');
    assert.equal(out.y, 300, 'on the floor it is drawn at its ground point');

    // A particle born under the floor is born on it.
    emit({ flat: false, count: 100, x: 0, y: 0, z: { min: -10, max: 10 }, lifespan: 1000 });
    const heights = drawnFrom(1, 100).map((r) => r[GPU_REC.Z0]);
    assert.ok(Math.min(...heights) === 0 && Math.max(...heights) > 5);
  } finally {
    restore();
  }
});

test('a heighted particle that despawns at the floor is drawn until it lands; one that stays, until a frame stamps its landing', { concurrency: false }, () => {
  const restore = setup();
  try {
    const fall = { flat: false, x: 0, y: 300, z: 20, vz: 0, gravity: 0.2 * PX_S2, lifespan: 10000 };
    emit({ ...fall, stayOnTheFloor: true });
    emit({ ...fall, despawnOnGroundContact: true });
    emit({ ...fall, fadeOnTheFloor: 400 });
    const out = {};
    // The first frame it is on the floor: sqrt(2 · 20 / 0.2) = 14 frames.
    let landing = -1;
    for (let f = 1; f < 40 && landing < 0; f++) {
      evaluateGpuParticle(drawn(0, 0), 0, f * GPU_FRAME_MS, out);
      if (out.alive && out.rest >= 0) landing = f;
    }
    assert.ok(landing >= 13 && landing <= 15, `it lands after ${landing} frames`);
    const stay = drawn(0, 0);
    // DX-GPUDECALS: it lands the frame after it came to rest (gpuLanding: the landing pass's numbers), and the frame whose
    // window holds that stamps it: it is drawn as it landed in that frame, and gone from the next one on.
    const { at } = gpuLanding(stay, 0);
    assert.ok(Math.abs(at - stay[GPU_REC.BIRTH] - (landing + 1) * GPU_FRAME_MS) < 1e-3, `it lands at ${at} ms`);
    evaluateGpuParticle(stay, 0, at, out);
    assert.ok(out.alive && out.rest >= 0, 'drawn as it landed in the frame that stamps it');
    evaluateGpuParticle(stay, 0, at + GPU_FRAME_MS, out);
    assert.equal(out.alive, false, 'then gone');
    evaluateGpuParticle(stay, 0, at + 100 * GPU_FRAME_MS, out, 1, undefined, -Infinity);
    assert.ok(out.alive, 'drawn as long as no frame stamps it');
    evaluateGpuParticle(stay, 0, (landing + 1) * GPU_FRAME_MS, out, 1, undefined, null);
    assert.equal(out.alive, false, 'with particle.decals off, gone as one that despawns');
    evaluateGpuParticle(drawn(1, 0), 0, (landing + 1) * GPU_FRAME_MS, out);
    assert.equal(out.alive, false, 'a despawning one is gone as it lands');
    const fading = drawn(2, 0);
    evaluateGpuParticle(fading, 0, (landing + 12) * GPU_FRAME_MS, out);
    assert.ok(out.alive && out.alpha > 0 && out.alpha < 1, `fading on the floor: ${out.alpha}`);
    evaluateGpuParticle(fading, 0, (landing + 40) * GPU_FRAME_MS, out);
    assert.equal(out.alive, false, 'and gone after the 400 ms');
  } finally {
    restore();
  }
});

test('drag is the exact solution of dv/dt = a - d·v', () => {
  const d = 0.05;
  const a = 0.3;
  let p = 5;
  let v = 4;
  const steps = 20000;
  const dt = 60 / steps;
  for (let s = 0; s < steps; s++) {
    v += (a - d * v) * dt;
    p += v * dt;
  }
  assert.ok(Math.abs(gpuTravel(5, 4, a, d, 60) - p) < 1e-2);
});

test('delay: a particle is unborn until its delay has passed', { concurrency: false }, () => {
  const restore = setup();
  try {
    emit({ x: 0, y: 0, lifespan: 500, delay: 300 });
    const rec = drawn();
    assert.equal(evaluateGpuParticle(rec, 0, 299, {}).alive, false);
    assert.equal(evaluateGpuParticle(rec, 0, 301, {}).alive, true);
    assert.equal(evaluateGpuParticle(rec, 0, 801, {}).alive, false);
    assert.ok(Math.abs(callRow(0).end - 801) < 0.01, 'the call ends with its last death');
  } finally {
    restore();
  }
});

test('a lifespan of 0, under 0 or NaN is over at once: the call ends at its birth and no particle is ever alive', { concurrency: false }, () => {
  const restore = setup();
  try {
    const labelOf = (lifespan) => (typeof lifespan === 'object' ? JSON.stringify(lifespan) : String(lifespan));
    for (const lifespan of [0, -5, NaN, -Infinity, { min: -50, max: -10 }]) {
      const row = callsOf();
      assert.equal(emit({ count: 20, x: 0, y: 0, lifespan }), 20, `${labelOf(lifespan)}: the particles are emitted`);
      const first = drawn(row, 0);
      assert.ok(callRow(row).end - first[GPU_REC.BIRTH] <= 1.01, `${labelOf(lifespan)}: the call ends at its birth, not at ${callRow(row).end}`);
      for (let index = 0; index < 20; index++) {
        const rec = drawn(row, index);
        assert.ok(rec[GPU_REC.LIFE] <= 0, `${labelOf(lifespan)}: a life of ${rec[GPU_REC.LIFE]} ms`);
        for (const after of [0, 1, 500, 1e6]) {
          assert.equal(evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + after, {}).alive, false, `${labelOf(lifespan)}: alive ${after} ms after its birth`);
        }
      }
    }
  } finally {
    restore();
  }
});

test('a lifespan range that starts under 0 draws the lives it says; the ones under 0 are never alive', { concurrency: false }, () => {
  const restore = setup();
  try {
    assert.equal(emit({ count: 500, x: 0, y: 0, lifespan: { min: -100, max: 200 } }), 500);
    const all = drawnFrom(0, 500);
    const lives = all.map((rec) => rec[GPU_REC.LIFE]);
    checkRange('life', lives, -100, 200);
    const under = all.filter((rec) => rec[GPU_REC.LIFE] < 0);
    const over = all.filter((rec) => rec[GPU_REC.LIFE] > 2);
    assert.ok(under.length > 100 && over.length > 200, `${under.length} lives under 0 and ${over.length} over 2 ms`);
    for (const rec of under) {
      for (const after of [0, 1, 100]) assert.equal(evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + after, {}).alive, false, `a life of ${rec[GPU_REC.LIFE]} ms, ${after} ms on`);
    }
    for (const rec of over) {
      assert.equal(evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + 1, {}).alive, true, `a life of ${rec[GPU_REC.LIFE]} ms is alive at 1 ms`);
      assert.equal(evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + rec[GPU_REC.LIFE] + 1, {}).alive, false, `and gone at its end`);
    }
    assert.ok(Math.abs(callRow(0).end - all[0][GPU_REC.BIRTH] - 201) < 0.01, 'the call ends with the longest life that can be drawn');
  } finally {
    restore();
  }
});

test('a lifespan of 70 000 ms lives 70 s, and Infinity or one past 17 minutes never ends', { concurrency: false }, () => {
  const restore = setup();
  try {
    const alive = (rec, ms) => evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + ms, {}).alive;
    // A life is kept in steps of 16 ms and three digits: a minute and more is kept to within a step or two.
    for (const [lifespan, tolerance] of [[70000, 32], [1000000, 600]]) {
      const row = callsOf();
      emit({ count: 5, x: 0, y: 0, lifespan });
      const rec = drawn(row, 0);
      assert.ok(Math.abs(rec[GPU_REC.LIFE] - lifespan) <= tolerance, `${lifespan} ms is a life of ${rec[GPU_REC.LIFE]}`);
      const end = callRow(row).end - rec[GPU_REC.BIRTH];
      assert.ok(Math.abs(end - lifespan) <= tolerance + 1, `${lifespan} ms: the call ends at ${end} ms`);
      assert.equal(alive(rec, lifespan - 2 * tolerance), true, `${lifespan} ms: alive a little before it ends`);
      assert.equal(alive(rec, lifespan + 2 * tolerance), false, `${lifespan} ms: gone a little after it`);
    }
    for (const lifespan of [Infinity, 2e6, 1e12]) {
      const row = callsOf();
      emit({ count: 5, x: 0, y: 0, lifespan });
      assert.equal(callRow(row).end, Infinity, `${lifespan} ms: the call has no end`);
      const rec = drawn(row, 0);
      assert.equal(rec[GPU_REC.LIFE], Infinity);
      assert.equal(alive(rec, 1e9), true, `${lifespan} ms: alive a million seconds on`);
    }
  } finally {
    restore();
  }
});

/**
 * Every particle of the call `cfg` makes, walked over its life: where it was outside the call's box, and when it was alive
 * after the call's end. `extent` is how far the sprite reaches from its centre at scale 1, along each of its axes.
 */
function walkCall(cfg, { heightScaleY = 1, layer = layerOf(1 << 15), step = 40, horizon = 12000, extent = 0 } = {}) {
  const restore = setup(layer, { heightScaleY });
  try {
    assert.ok(emit(cfg) > 0);
    const r = ring(0);
    const out = {};
    const outside = [];
    const late = [];
    const found = { particles: 0, lastAlive: 0, top: Infinity, call: callRow(0) };
    for (let row = 0; row < callsOf(r); row++) {
      const call = callRow(row);
      for (let index = 0; index < call.count; index++) {
        const rec = drawn(row, index);
        found.particles++;
        const born = rec[GPU_REC.BIRTH];
        for (let ms = born; ms < Math.min(born + rec[GPU_REC.LIFE], horizon); ms += step) {
          evaluateGpuParticle(rec, 0, ms, out, heightScaleY);
          if (!out.alive) break;
          found.lastAlive = Math.max(found.lastAlive, ms);
          found.top = Math.min(found.top, out.y);
          const c = Math.abs(Math.cos(out.rotation));
          const s = Math.abs(Math.sin(out.rotation));
          const w = extent * (c * Math.abs(out.scaleX) + s * Math.abs(out.scaleY));
          const h = extent * (s * Math.abs(out.scaleX) + c * Math.abs(out.scaleY));
          if (out.x - w < call.minX - 1e-3 || out.x + w > call.maxX + 1e-3 || out.y - h < call.minY - 1e-3 || out.y + h > call.maxY + 1e-3) {
            outside.push(`${row}:${index} at ${ms} ms: ${out.x.toFixed(2)}, ${out.y.toFixed(2)} (reach ${w.toFixed(1)}, ${h.toFixed(1)}) in x ${call.minX}..${call.maxX}, y ${call.minY}..${call.maxY}`);
          }
        }
        if (call.end !== Infinity) {
          for (const after of [0, 17, 700]) {
            if (evaluateGpuParticle(rec, 0, call.end + after, out, heightScaleY).alive) late.push(`${row}:${index} alive ${after} ms after the end ${call.end}`);
          }
        }
      }
    }
    return { ...found, outside: outside.slice(0, 3), late: late.slice(0, 3) };
  } finally {
    restore();
  }
}

/** Calls of every kind of motion: the box and the end of each must hold its particles. Lives are whole 16 ms (a half float). */
const WALKED = {
  'a heighted burst that stays on the floor (LPC Blast\'s gore)': {
    flat: false, count: 150, x: { min: 100, max: 300 }, y: 50, z: { min: 10, max: 30 }, dirX: 1, dirY: 0, spread: 0.45,
    speed: { min: 1 * PX_S, max: 4 * PX_S }, vz: { min: 1 * PX_S, max: 4 * PX_S }, gravity: 0.26 * PX_S2, lifespan: 10000, scale: { min: 0.2, max: 0.6 },
    stayOnTheFloor: true, bounces: { min: 0, max: 2 }, bounciness: { min: 0.3, max: 0.5 }, bounceFriction: 0.5,
  },
  'heighted puffs that despawn on the ground': {
    flat: false, despawnOnGroundContact: true, count: 150, x: 0, y: 0, z: { min: 0, max: 20 }, vz: { min: -2 * PX_S, max: 6 * PX_S },
    gravity: 0.3 * PX_S2, lifespan: 6000, angleXY: { min: 0, max: 360 * DEG }, speed: { min: 0, max: 3 * PX_S },
  },
  'heighted, dragged, bouncing and fading on the floor': {
    flat: false, fadeOnTheFloor: 400, drag: { min: 0.5, max: 1.5 }, bounces: 3, gravity: 0.2 * PX_S2, z: 40, vz: 3 * PX_S, count: 150,
    x: { min: -50, max: 50 }, y: 200, vx: { min: -3 * PX_S, max: 3 * PX_S }, vy: { min: -3 * PX_S, max: 3 * PX_S }, lifespan: 4000,
  },
  'heighted, thrown down, bouncing high': {
    flat: false, bounces: 4, bounciness: 0.9, gravity: 0.3 * PX_S2, z: 50, vz: { min: -5 * PX_S, max: -1 * PX_S }, count: 100,
    x: 0, y: 100, vx: { min: -2 * PX_S, max: 2 * PX_S }, vy: 1 * PX_S, lifespan: 5000,
  },
  'heighted puffs that rise (negative gravity)': {
    flat: false, gravity: -0.05 * PX_S2, z: { min: 0, max: 10 }, vz: { min: 0, max: 0.5 * PX_S }, count: 100, x: 0, y: 300,
    vx: { min: -1 * PX_S, max: 1 * PX_S }, vy: { min: -1 * PX_S, max: 1 * PX_S }, lifespan: 3008, scale: { from: 0.5, to: 2 },
  },
  'a flat burst with drag, gravity, a delay, tweens, a turn and a spin': {
    count: 150, x: 5, y: 6, vx: { min: -2 * PX_S, max: 3 * PX_S }, vy: -4 * PX_S, gravity: 0.2 * PX_S2, drag: 0.4, lifespan: { min: 304, max: 896 },
    delay: { min: 0, max: 96 }, scale: { from: { min: 1, max: 2 }, to: 0 }, alpha: { from: 1, to: 0 },
    rotation: { min: 0, max: 360 * DEG }, angularVelocity: { min: -1 * DEG_MS, max: 1 * DEG_MS },
  },
  'a flat burst that falls': { count: 150, x: { min: 0, max: 200 }, y: 100, vx: { min: -1 * PX_S, max: 1 * PX_S }, vy: -3 * PX_S, gravity: 0.15 * PX_S2, lifespan: 2000 },
  'a flat burst that rises (negative gravity)': {
    count: 150, x: 0, y: 500, vx: { min: -1 * PX_S, max: 1 * PX_S }, vy: { min: -1 * PX_S, max: 1 * PX_S }, gravity: -0.1 * PX_S2, lifespan: 2000,
  },
  'a flat ring of endless particles': { count: 40, x: 0, y: 0, angleXY: { min: 0, max: 360 * DEG }, speed: 3 * PX_S, lifespan: Infinity },
  'a flat burst of more than one row': {
    count: 4200, x: { min: 0, max: 400 }, y: 300, vx: { min: -2 * PX_S, max: 2 * PX_S }, vy: { min: -2 * PX_S, max: 2 * PX_S }, lifespan: 512,
  },
};

test('the call\'s box and end hold every particle over its whole life, for every kind of motion', { concurrency: false }, () => {
  for (const [name, cfg] of Object.entries(WALKED)) {
    const found = walkCall(cfg);
    assert.equal(found.particles, cfg.count, name);
    assert.deepEqual(found.outside, [], `${name}: drawn outside its box`);
    assert.deepEqual(found.late, [], `${name}: alive past its end`);
    if (cfg.lifespan !== Infinity && !cfg.stayOnTheFloor && !cfg.despawnOnGroundContact) {
      // The end is the longest life (and the longest delay), a millisecond over.
      const longest = (cfg.lifespan.max ?? cfg.lifespan) + (cfg.delay?.max ?? 0);
      assert.ok(found.call.end <= longest + 2, `${name}: ends at ${found.call.end}, its longest life is ${longest}`);
    }
  }
  assert.equal(walkCall(WALKED['a flat ring of endless particles']).call.end, Infinity, 'an endless call has no end');
});

test('a call whose particles stay or despawn at the floor ends with its last flight, whatever its life', { concurrency: false }, () => {
  const gore = WALKED['a heighted burst that stays on the floor (LPC Blast\'s gore)'];
  const stays = walkCall(gore);
  assert.ok(stays.call.end < 3000, `a life of ${gore.lifespan} ms ends the call at ${stays.call.end} ms`);
  assert.ok(stays.lastAlive > 300 && stays.lastAlive <= stays.call.end, `the last is alive at ${stays.lastAlive} ms`);
  assert.equal(walkCall({ ...gore, lifespan: 60000 }).call.end, stays.call.end, 'a longer life costs nothing');
  assert.ok(walkCall({ ...gore, stayOnTheFloor: false }).call.end > 10000, 'it is the floor rule that ends it');
  // A drag makes a flight end later by a rule the call does not work out: it keeps its life.
  assert.ok(walkCall({ ...gore, drag: 0.5 }).call.end > 10000, 'with drag, the life');
});

test('the box holds the whole sprite: turned, spinning, and with a BACK ease taking its scale past its end', { concurrency: false }, () => {
  installAtlas({
    animations: { _empty: ['boom_0'], boom: ['boom_0', 'boom_1'] },
    frames: { boom_0: { w: 40, h: 40 }, boom_1: { w: 300, h: 200 } },
  });
  try {
    const { BACK_IN, BACK_OUT, BACK_INOUT } = PARTICLE_EASE;
    const still = { x: 100, y: 50, lifespan: 1008, texture: 'boom_0' };
    const cases = {
      turned: { ...still, rotation: 45 * DEG, scale: 4 },
      spinning: { ...still, angularVelocity: 0.36 * DEG_MS, scale: 4 },
      'grows with BACK_OUT': { ...still, scale: { from: 0, to: 5, ease: BACK_OUT } },
      'shrinks and flips with BACK_INOUT': { ...still, scaleX: { from: 3, to: -3, ease: BACK_INOUT }, scaleY: 1 },
      'grows with BACK_IN on y alone': { ...still, scaleX: 1, scaleY: { from: 5, to: 0, ease: BACK_IN }, rotation: { from: 0, to: 90 * DEG } },
    };
    for (const [name, cfg] of Object.entries(cases)) {
      assert.deepEqual(walkCall(cfg, { step: 8, extent: 20 }).outside, [], `${name}: a corner of its 40 px frame left the box`);
    }
    const big = walkCall({ x: 1000, y: 500, lifespan: 1008, spritesheet: 'bigAtlas', animation: 'boom', frame: 1 });
    assert.ok(big.call.maxX - big.call.minX >= 300, `a frame 300 px wide: the box is ${big.call.maxX - big.call.minX} px`);
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
});

test('on a tilted camera the box holds every heighted particle where the shader draws it', { concurrency: false }, () => {
  const heightScaleY = 0.5;
  const found = walkCall({
    flat: false, count: 200, x: 0, y: 500, z: { min: 0, max: 40 }, vz: { min: 0, max: 6 * PX_S }, gravity: 0.05 * PX_S2, lifespan: 3008,
  }, { heightScaleY, step: 25 });
  assert.deepEqual(found.outside, []);
  assert.ok(found.top < 500 - 40 * heightScaleY, 'they rose above where they were born');
  assert.ok(found.call.minY > 500 - 2 * (500 - found.top), 'the box grows by the drawn height, not the full height');
});

test('a writer that writes over calls still alive counts an overflow; a count past the ring is cut; each warns once', { concurrency: false }, () => {
  const restore = setup({ kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 64 });
  try {
    const r = ring(0);
    assert.equal(r.capacity, 64);
    assert.equal(r.callRows, 64);
    assert.equal(r.readableCalls, 63, 'the rows less the largest call\'s (one row here): the ones a reader may read');
    // The writer counts calls, not particles: the ring draws what it can of the particles alive in view, and says so
    // itself. Three calls of 50 are 150 particles in a ring of 64, and are not an overflow here.
    const warned = warnings(() => {
      assert.equal(emit({ count: 50, x: 0, y: 0, lifespan: 10000 }), 50);
      emit({ count: 50, x: 0, y: 0, lifespan: 10000 });
      emit({ count: 50, x: 0, y: 0, lifespan: 10000 });
    });
    assert.equal(overflowsOf(r), 0);
    assert.deepEqual(warned, []);
    // The rows are what it can lose: 63 live calls fit (the three above are among them), one more is past them.
    const lapped = warnings(() => {
      for (let k = 3; k < r.readableCalls; k++) emit({ x: 0, y: 0, lifespan: 10000 });
      assert.equal(overflowsOf(r), 0, 'the last row that may be read is the 63rd call');
      emit({ x: 0, y: 0, lifespan: 10000 });
      assert.equal(overflowsOf(r), 1, 'the next call wrote over a call that was still alive');
      emit({ x: 0, y: 0, lifespan: 10000 });
      assert.equal(overflowsOf(r), 2);
    });
    assert.equal(lapped.length, 1, 'one warning for both overflows');
    assert.match(lapped[0], /wrote over emits whose particles were still alive.* holds 64 emits.*more particles a call/);
    const cut = warnings(() => {
      assert.equal(emit({ count: 500, x: 0, y: 0, lifespan: 10 }), 64, 'cut to the ring');
      assert.equal(emit({ count: 500, x: 0, y: 0, lifespan: 10 }), 64);
    });
    assert.equal(cut.filter((m) => /500 particles is more than/.test(m)).length, 1, 'one warning for both cuts');
  } finally {
    restore();
  }
});

test('small calls every tick for long lives do not lap a ring that has rows for them', { concurrency: false }, () => {
  // A call per entity per tick: 2048 calls of two particles over 33 s, each alive for a minute. The ring has rows for all
  // of them.
  let restore = setup(layerOf(4096));
  try {
    const warned = warnings(() => {
      for (let tick = 0; tick < 2048; tick++) {
        Time._advanceSimNow(16);
        emit({ count: 2, x: tick, y: 0, vx: 1 * PX_S, lifespan: 60000 });
      }
    });
    assert.deepEqual(GpuParticles.stats('smoke')[0], { capacity: 4096, published: 4096, calls: 2048, overflows: 0 });
    assert.deepEqual(warned, []);
    // More particles than the ring has is not the writer's to count: it counts rows (the renderer says what it left out).
    assert.deepEqual(warnings(() => emit({ count: 2, x: 0, y: 0, lifespan: 60000 })), []);
    assert.equal(overflowsOf(), 0);
  } finally {
    restore();
  }
  // Calls of one particle are a row each: a ring up to 8 192 particles has a row for every one, less the last ones the
  // writer may be on while a reader reads (the rows of the largest call).
  restore = setup(layerOf(4096));
  try {
    assert.equal(ring().callRows, 4096);
    assert.equal(ring().readableCalls, 4095);
    assert.deepEqual(warnings(() => { for (let tick = 0; tick < 4095; tick++) emit({ x: tick, y: 0, lifespan: 60000 }); }), []);
    assert.equal(overflowsOf(), 0);
    warnings(() => emit({ x: 0, y: 0, lifespan: 60000 }));
    assert.equal(overflowsOf(), 1);
  } finally {
    restore();
  }
  // A larger ring has a row every two particles: its calls of one particle run out of rows before it runs out of room.
  restore = setup(layerOf(16384));
  try {
    assert.equal(ring().callRows, 8192);
    assert.equal(ring().readableCalls, 8188, 'a call of the whole ring is four rows');
    assert.deepEqual(warnings(() => { for (let tick = 0; tick < 8188; tick++) emit({ x: tick, y: 0, lifespan: 60000 }); }), []);
    assert.equal(overflowsOf(), 0, 'every row that may be read used, none lapped');
    const warned = warnings(() => emit({ x: 0, y: 0, lifespan: 60000 }));
    assert.equal(overflowsOf(), 1, 'the next call is past the rows');
    assert.equal(warned.length, 1);
    assert.match(warned[0], /wrote over emits whose particles were still alive.* holds 8192 emits.*more particles a call/);
  } finally {
    restore();
  }
  // Calls of two particles fill the ring and the rows together.
  restore = setup(layerOf(16384));
  try {
    for (let tick = 0; tick < 8188; tick++) emit({ count: 2, x: tick, y: 0, lifespan: 60000 });
    assert.equal(overflowsOf(), 0);
    assert.equal(publishedOf(), 16376);
  } finally {
    restore();
  }
});

test('a burst of short calls does not cut a long smoke short: the writer counts rows, not the span of particles', { concurrency: false }, () => {
  const restore = setup(layerOf(4096));
  try {
    const warned = warnings(() => {
      emit({ count: 3000, x: 0, y: 0, lifespan: 60000 }); // the smoke: most of the ring's particles, alive for a minute
      for (let tick = 0; tick < 200; tick++) {
        Time._advanceSimNow(16);
        emit({ count: 100, x: tick, y: 0, lifespan: 200 }); // sparks: 20 000 particles over 3 s, each gone in 200 ms
      }
    });
    assert.deepEqual(warned, []);
    assert.deepEqual(GpuParticles.stats('smoke')[0], { capacity: 4096, published: 23000, calls: 201, overflows: 0 });
    // The smoke's row is still its own: nothing was written over it.
    assert.equal(callRow(0).count, 3000);
    assert.ok(callRow(0).end > Time.simNowMs + 50000, 'it has most of its minute to go');
  } finally {
    restore();
  }
});

test('a quiet ring moves its epoch to now, so float32 births stay precise', { concurrency: false }, () => {
  const restore = setup();
  try {
    const r = ring(0);
    emit({ x: 0, y: 0, lifespan: 1000 });
    const gen = Atomics.load(r.header, GPU_RING.EPOCH_GEN);
    Time._advanceSimNow(30000);
    emit({ x: 0, y: 0, lifespan: 1000 });
    assert.equal(Atomics.load(r.header, GPU_RING.EPOCH_GEN), gen, 'not before a minute');
    assert.equal(drawn(1, 0)[GPU_REC.BIRTH], 30000, 'a birth is on the epoch');
    Time._advanceSimNow(40000);
    emit({ x: 0, y: 0, lifespan: 1000 });
    assert.equal(Atomics.load(r.header, GPU_RING.EPOCH_GEN), gen + 1);
    assert.equal(r.epoch[0], 70000);
    assert.equal(drawn(2, 0)[GPU_REC.BIRTH], 0);
    assert.equal(callRow(2).epochGen, gen + 1, 'and the call says which epoch it is on');
    assert.equal(callRow(1).epochGen, gen);
  } finally {
    restore();
  }
});

test('a ring that moves its epoch does not warn of an overflow that did not happen', { concurrency: false }, () => {
  const restore = setup({ kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 64 });
  try {
    const r = ring(0);
    assert.equal(r.capacity, 64);
    Time._advanceSimNow(1000);
    const warned = warnings(() => {
      emit({ count: 50, x: 0, y: 0, lifespan: 1000 });
      // A minute and more later every call before has ended. The epoch moves with the next call, and the old ends, which
      // are on the old epoch, would read as times to come on the new one.
      Time._advanceSimNow(70000);
      emit({ count: 50, x: 0, y: 0, lifespan: 1000 });
    });
    assert.equal(r.epoch[0], 71000, 'the epoch moved');
    assert.equal(overflowsOf(r), 0, 'the first 50 had died long ago');
    assert.deepEqual(warned, []);
    // The 50 are alive, and are one call of 63 a ring of 64 rows may hold: 62 more calls are no overflow either.
    assert.deepEqual(warnings(() => { for (let k = 0; k < 62; k++) emit({ x: 0, y: 0, lifespan: 1000 }); }), []);
    assert.equal(overflowsOf(r), 0);
    // An overflow that does happen is still counted on the new epoch.
    assert.equal(warnings(() => emit({ x: 0, y: 0, lifespan: 1000 })).length, 1);
    assert.equal(overflowsOf(r), 1);
  } finally {
    restore();
  }
});

test('where a particle is now: GpuParticles.evaluate draws it from its call', { concurrency: false }, () => {
  const restore = setup();
  try {
    Time._advanceSimNow(1000);
    emit({ count: 3, x: { min: 0, max: 90 }, y: 7, lifespan: 4000 });
    Time._advanceSimNow(250);
    emit({ count: 2, x: 500, y: 8, lifespan: 4000 });
    const seen = (slot) => GpuParticles.evaluate('smoke', 0, slot, (rec, base, now, out, heightScaleY) => ({ rec: Float32Array.from(rec), now, heightScaleY }));
    assert.deepEqual(seen(1).rec, drawn(0, 1));
    assert.deepEqual(seen(4).rec, drawn(1, 1));
    assert.equal(seen(4).now, 250, 'the time on the ring\'s epoch');
    assert.equal(seen(4).heightScaleY, 1);
    assert.equal(seen(5), null, 'a slot nothing was written in');
    assert.equal(GpuParticles.evaluate('smoke', 1, 0, () => 'x'), null, 'another writer\'s empty ring');
  } finally {
    restore();
  }
});

test('emit refuses a thread without a ring and a layer without particles, and says so once', { concurrency: false }, () => {
  const restore = setup(undefined, { slot: -1 });
  try {
    const warned = warnings(() => {
      assert.equal(emit({ x: 0, y: 0 }), 0);
      GpuParticles.writerSlot = 0;
      for (let k = 0; k < 2; k++) assert.equal(ParticleEmitter.emit({ layer: 'lighting', x: 0, y: 0 }), 0);
      for (let k = 0; k < 2; k++) assert.equal(ParticleEmitter.emit({ x: 0, y: 0 }), 0);
    });
    assert.equal(warned.length, 3, warned.join('\n'));
    assert.match(warned[0], /main thread or a logic worker/);
    assert.match(warned[1], /"lighting" is not a layer of particles/);
    assert.match(warned[2], /particle\.maxParticlesPerThread/);
  } finally {
    restore();
  }
});

test('an emit with no layer goes among the entities, in a scene that holds particles there', { concurrency: false }, () => {
  Layer.reset();
  Layer.initializeFromConfig({}, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers: {}, particle: { maxParticlesPerThread: 1000 }, renderer: { ySort: true } });
  GpuParticles.writerSlot = 0;
  globalThis.rng = seededRandom(1, 'entities');
  try {
    assert.equal(ParticleEmitter.emit({ count: 3, x: 5, y: 6, z: 10 }), 3);
    const info = GpuParticles.layerOf();
    assert.equal(info, GpuParticles.layerOf('entities'));
    assert.equal(info.id, Layer.entitiesId);
    assert.equal(info.sortWithEntities, true, 'they stand among the sprites where those sort by y');
    assert.equal(info.rings[0].capacity, 1024);
    assert.equal(GpuParticles.stats()[0].published, 3);
  } finally {
    GpuParticles.reset();
    Layer.reset();
  }
});

test('workers bind the main thread\'s memories', { concurrency: false }, () => {
  const restore = setup(undefined, { logic: 2 });
  try {
    const data = GpuParticles.getSerializableData();
    assert.equal(data.writers, 3);
    emit({ x: 0, y: 0 });
    GpuParticles.initializeFromBuffers(structuredClone(data));
    const r = GpuParticles.layerOf('smoke').rings[0];
    assert.equal(publishedOf(r), 1, 'the same memory');
    assert.equal(callsOf(r), 1);
    assert.deepEqual(drawn(0, 0, r), drawn(0, 0, ring(0)), 'and a worker draws the same particle');
  } finally {
    restore();
  }
});

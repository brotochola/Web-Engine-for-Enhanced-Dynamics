// ParticleEmitter.defineGpu: a preset of GPU particles is emitGpu's config compiled once. The measure of every test here is
// the literal emit: a preset's emit writes the row (recipe, end, box) that emitGpu writes for the config it amounts to, from
// the same seed. What a row means is gpuParticles.test.js's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import WEED from '../../src/index.js';
import { Transform } from '../../src/components/transform.js';
import { GpuParticles, UNSUPPORTED_KEYS } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND, PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { GPU_CALL, GPU_CALL_WORDS, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_WORDS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { installAtlas } from '../helpers/atlas.mjs';

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** A scene with the GPU layers `names`, of which this thread writes the main ring. */
function startScene(names = ['smoke'], animations = { puff: 1, spark: 1, flame: 3 }) {
  const layers = Object.fromEntries(names.map((name) => [name, { kind: LAYER_KIND.GPU_PARTICLES, maxParticles: 4096 }]));
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig(layers, 1, 0.75);
  GpuParticles.writerSlot = 0;
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._advanceSimNow(5000);
  installAtlas({ animations });
}

function endScene() {
  GpuParticles.reset();
  Layer.reset();
  Time.unbind();
}

const ring = (layer = 'smoke') => GpuParticles.layerOf(layer).rings[0];
const callsOf = (r) => r.header[GPU_RING.CALLS] >>> 0;

/**
 * The words `emit` wrote as one row, from a fixed seed: the recipe, with what its HAS bits say no particle reads taken out
 * (a row keeps what an older call left there), and the call's. The particles it took before are not part of it.
 */
function rowOf(emit, layer = 'smoke') {
  const r = ring(layer);
  const row = callsOf(r);
  globalThis.rng = seededRandom(9, 'presets');
  const count = emit();
  assert.equal(callsOf(r), row + 1, 'one emit, one row');
  const recipe = Array.from(r.recipeBits.subarray(row * GPU_RECIPE_WORDS, (row + 1) * GPU_RECIPE_WORDS));
  const has = recipe[GPU_RECIPE.FRAME_0_HAS] >>> 16;
  const unread = (bit, ...words) => {
    if ((has & GPU_RECIPE_HAS[bit]) === 0) for (const word of words) recipe[GPU_RECIPE[word]] = 0;
  };
  unread('SCALE_X_TO', 'SCALE_X_TO');
  unread('SCALE_Y', 'SCALE_Y');
  unread('SCALE_Y_TO', 'SCALE_Y_TO');
  unread('ALPHA_TO', 'ALPHA_TO');
  unread('TINT_TO', 'TINT_TO', 'TINT_TO_MAX');
  unread('BOUNCE_SPANS', 'BOUNCE_SPANS');
  unread('TURNS', 'ROT', 'SPIN');
  unread('ROT_TO', 'ROT_TO');
  unread('SPIN_TO', 'SPIN_TO');
  unread('FRAMES', 'FRAME_1', 'FRAMES_23', 'FRAMES_45', 'FRAMES_67');
  const call = Array.from(r.callBits.subarray(row * GPU_CALL_WORDS, (row + 1) * GPU_CALL_WORDS));
  call[GPU_CALL.FIRST] = 0; // the particles before it
  return { count, recipe, call };
}

/** A preset's emit and the literal one it amounts to write the same row. */
function checkSame(what, emitted, literal) {
  const emitLiteral = () => ParticleEmitter.emitGpu({ layer: 'smoke', ...literal });
  // A row nobody wrote reads as zeros, and one written before as what was there: both the literal and the preset are read
  // over the same leavings.
  assert.deepEqual(rowOf(emitted), rowOf(emitLiteral), what);
}

const FLAT = { texture: 'puff', vx: { min: -1, max: 2 }, vy: -1, gravity: 0.05, lifespan: { min: 300, max: 900 } };
const SMOKE = {
  heighted: true, texture: 'puff', speed: { min: 1, max: 2 }, spread: 0.5, vz: { min: 1, max: 3 }, lifespan: 800, drag: 2,
  scale: { from: { min: 0.5, max: 1 }, to: 3, ease: PARTICLE_EASE.QUAD_OUT }, alpha: { from: 1, to: 0 }, tint: { from: 0xffffff, to: 0x333333 },
};
const DROPS = {
  heighted: true, texture: 'spark', speed: { min: 1, max: 4 }, spread: 1, vz: 2, gravity: 0.25, lifespan: 10000, stayOnTheFloor: true,
  bounces: { min: 0, max: 2 }, bounciness: 0.4, rotation: { min: 0, max: 360 }, angularVelocity: { min: -0.5, max: 0.5 },
};
const FLAMES = { heighted: true, spritesheet: 'fire', animation: 'burn', frame: [0, 1, 2], scaleX: { min: 1, max: 2 }, scaleY: 1, angleXY: { min: 0, max: 90 }, speed: 2 };

test('an emit of a preset writes the row of the literal emit it amounts to, its x, y and z counted from the place', () => {
  startScene();
  try {
    for (const [name, config] of Object.entries({ FLAT, SMOKE, DROPS, FLAMES })) {
      const preset = ParticleEmitter.defineGpu({ layer: 'smoke', ...config });
      assert.ok(preset < 0, 'a GPU preset is told from a CPU one by its sign');
      const heading = config.speed !== undefined && config.angleXY === undefined ? [0.6, -0.8] : [];
      const aimed = heading.length ? { dirX: 0.6, dirY: -0.8 } : {};
      const z = config.heighted ? { z: 20 } : {};
      checkSame(name, () => ParticleEmitter.emitPreset(preset, 100, 200, z.z, 7, ...heading), { ...config, x: 100, y: 200, ...z, count: 7, ...aimed });
    }
    const around = { ...DROPS, x: { min: -5, max: 3 }, y: 2, z: { min: 8, max: 32 }, count: 4 };
    const preset = ParticleEmitter.defineGpu({ layer: 'smoke', ...around });
    checkSame('around the place', () => ParticleEmitter.emitPreset(preset, 100, 200, 40),
      { ...around, x: { min: 95, max: 103 }, y: 202, z: { min: 48, max: 72 } });
    checkSame('nothing given: the config as it is', () => ParticleEmitter.emitPreset(preset), around);
  } finally {
    endScene();
  }
});

test('a heading given to a preset that has an angle of its own takes its place; one without a speed has no heading', () => {
  startScene();
  try {
    const turned = { ...FLAMES, spread: 0.3 };
    const preset = ParticleEmitter.defineGpu({ layer: 'smoke', ...turned });
    const { angleXY, ...free } = turned;
    checkSame('over an angleXY', () => ParticleEmitter.emitPreset(preset, 10, 20, 5, 3, 0, 1), { ...free, x: 10, y: 20, z: 5, count: 3, dirX: 0, dirY: 1 });
    checkSame('and the next emit has its angle again', () => ParticleEmitter.emitPreset(preset, 10, 20, 5, 3), { ...turned, x: 10, y: 20, z: 5, count: 3 });
    const still = ParticleEmitter.defineGpu({ layer: 'smoke', ...FLAT });
    checkSame('vx and vy', () => ParticleEmitter.emitPreset(still, 10, 20, undefined, 3, 0, 1), { ...FLAT, x: 10, y: 20, count: 3 });
  } finally {
    endScene();
  }
});

test('the with* overrides act on the next emit of a preset and of emitGpu alike, and on no other', () => {
  startScene();
  try {
    const place = { x: 100, y: 200, z: 20, count: 5, dirX: 1, dirY: 0 };
    const preset = ParticleEmitter.defineGpu({ layer: 'smoke', ...SMOKE });
    const overrides = [
      ['withVz', (e) => e.withVz(6), { vz: 6 }],
      ['withFlip', (e) => e.withFlip(true, true), { flipX: true, flipY: true }],
      ['withScaleFactor', (e) => e.withScaleFactor(2), { scale: { from: { min: 1, max: 2 }, to: 6, ease: PARTICLE_EASE.QUAD_OUT } }],
      ['withAlphaFactor', (e) => e.withAlphaFactor(0.5), { alpha: { from: 0.5, to: 0 } }],
      ['withSpeedFactor', (e) => e.withSpeedFactor(3), { speed: { min: 3, max: 6 } }],
    ];
    for (const [name, withIt, changed] of overrides) {
      const literal = { ...SMOKE, ...place, ...changed };
      checkSame(name, () => withIt(ParticleEmitter).emitPreset(preset, 100, 200, 20, 5, 1, 0), literal);
      checkSame(`${name}, emitGpu`, () => withIt(ParticleEmitter).emitGpu({ layer: 'smoke', ...SMOKE, ...place }), literal);
      checkSame(`${name} is spent`, () => ParticleEmitter.emitPreset(preset, 100, 200, 20, 5, 1, 0), { ...SMOKE, ...place });
    }
    const own = { ...FLAMES, flipX: true };
    const flames = ParticleEmitter.defineGpu({ layer: 'smoke', ...own });
    checkSame('two scales, a flip taken off', () => ParticleEmitter.withScaleFactor(0.5).withFlip(false, true).emitPreset(flames, 1, 2, 3, 4),
      { ...own, x: 1, y: 2, z: 3, count: 4, scaleX: { min: 0.5, max: 1 }, scaleY: 0.5, flipX: false, flipY: true });
  } finally {
    endScene();
  }
});

test('the count is the emit\'s, or the preset\'s own: a number, a range drawn each emit, or one', () => {
  startScene();
  try {
    const of = (count) => ParticleEmitter.defineGpu({ layer: 'smoke', ...FLAT, ...(count === undefined ? {} : { count }) });
    assert.equal(ParticleEmitter.emitPreset(of(undefined), 0, 0), 1);
    assert.equal(ParticleEmitter.emitPreset(of(12), 0, 0), 12);
    assert.equal(ParticleEmitter.emitPreset(of(12), 0, 0, 0, 3.4), 3);
    globalThis.rng = seededRandom(5, 'counts');
    const ranged = of({ min: 2, max: 9 });
    const counts = new Set(Array.from({ length: 200 }, () => ParticleEmitter.emitPreset(ranged, 0, 0)));
    assert.deepEqual([...counts].sort(), [2, 3, 4, 5, 6, 7, 8, 9]);
    const before = callsOf(ring());
    assert.equal(ParticleEmitter.withVz(9).emitPreset(ranged, 0, 0, 0, 0), 0);
    assert.equal(callsOf(ring()), before, 'none: no row');
    checkSame('and its overrides are spent', () => ParticleEmitter.emitPreset(ranged, 1, 2, 0, 3), { ...FLAT, x: 1, y: 2, count: 3 });
  } finally {
    endScene();
  }
});

test('a preset outlives its scene: the next one\'s layer, camera and atlas are the ones its emits use', () => {
  // Defined before any scene, as a module does it.
  const preset = ParticleEmitter.defineGpu({ layer: 'fog', ...SMOKE });
  const literal = { ...SMOKE, layer: 'fog', x: 5, y: 6, z: 7, count: 2, dirX: 1, dirY: 0 };
  const scenes = [[['fog'], { puff: 1 }], [['other', 'fog'], { flame: 4, spark: 1, puff: 1 }]];
  const textures = [];
  for (const [layers, animations] of scenes) {
    startScene(layers, animations);
    try {
      const written = rowOf(() => ParticleEmitter.emitPreset(preset, 5, 6, 7, 2, 1, 0), 'fog');
      assert.deepEqual(written, rowOf(() => ParticleEmitter.emitGpu(literal), 'fog'));
      textures.push(written.recipe[GPU_RECIPE.FRAME_0_HAS] & 0xffff);
    } finally {
      endScene();
    }
  }
  assert.notEqual(textures[0], textures[1], 'the texture\'s number is another in the second atlas');
});

test('a scene without the preset\'s layer says so once and emits nothing', () => {
  const preset = ParticleEmitter.defineGpu({ layer: 'fog', ...SMOKE });
  startScene(['smoke']);
  const warn = console.warn;
  const said = [];
  console.warn = (message) => said.push(message);
  try {
    assert.equal(ParticleEmitter.emitPreset(preset, 0, 0), 0);
    assert.equal(ParticleEmitter.withVz(3).emitPreset(preset, 0, 0), 0);
    assert.equal(said.length, 1);
    assert.match(said[0], /"fog" is not a GPU_PARTICLES layer/);
    checkSame('no override is left over', () => ParticleEmitter.emitGpu({ layer: 'smoke', ...SMOKE, x: 1, y: 1 }), { ...SMOKE, x: 1, y: 1 });
  } finally {
    console.warn = warn;
    endScene();
  }
});

test('defineGpu keeps a copy of its config, and throws on a key emitGpu does not read', () => {
  startScene();
  try {
    const config = { layer: 'smoke', ...SMOKE, vz: { min: 1, max: 3 } };
    const preset = ParticleEmitter.defineGpu(config);
    config.vz.max = 50;
    GpuParticles.writerSlot = 0;
    installAtlas({ animations: { puff: 1 } }); // another atlas: it compiles again
    checkSame('as it was defined', () => ParticleEmitter.emitPreset(preset, 1, 2, 3, 4, 1, 0), { ...SMOKE, x: 1, y: 2, z: 3, count: 4, dirX: 1, dirY: 0 });

    for (const bad of [undefined, null, 3, []]) assert.throws(() => ParticleEmitter.defineGpu(bad), /config must be an object/);
    assert.throws(() => ParticleEmitter.defineGpu({ layer: 'smoke', sped: 3 }), /"sped" is not an emitGpu key/);
    for (const key of UNSUPPORTED_KEYS) assert.throws(() => ParticleEmitter.defineGpu({ layer: 'smoke', [key]: 1 }), TypeError, key);
    assert.throws(() => ParticleEmitter.emitPreset(-1e6, 0, 0), /not a preset/);

    // Every key emitGpu reads can be in a preset.
    const read = new Set();
    for (const literal of [FLAT, SMOKE, DROPS, FLAMES, { scale: 1, spritesheet: 'fire', animation: 'burn', anim: 'random', heighted: true, bounces: 1 }]) {
      const seen = new Proxy({ layer: 'smoke', ...literal }, { get: (of, key) => (read.add(key), of[key]) });
      ParticleEmitter.emitGpu(seen);
    }
    for (const key of read) if (!UNSUPPORTED_KEYS.includes(key)) ParticleEmitter.defineGpu({ layer: 'smoke', [key]: undefined });
    assert.ok(read.size > 35, `${read.size} keys read`);
  } finally {
    endScene();
  }
});

test('the preset of the guide runs as it is written', () => {
  const guide = readFileSync(new URL('../../docs/guide/GPU_PARTICLES.md', import.meta.url), 'utf8');
  const [, code] = guide.slice(guide.indexOf('\n## Presets')).match(/```javascript\n([\s\S]*?)```/);
  const Victim = new Function('WEED', `${code}\nreturn Victim;`)(WEED);
  startScene(['blood'], { _whiteCircle: 1 });
  const { x, y, z } = Transform;
  try {
    Object.assign(Transform, { x: Float32Array.of(0, 50), y: Float32Array.of(0, 60), z: Float32Array.of(0, 0) });
    const { count, recipe } = rowOf(() => {
      Victim.bleed(1, 1, 0, 2);
      return ring('blood').callBits[GPU_CALL.COUNT];
    }, 'blood');
    assert.equal(count, 80);
    assert.deepEqual(Array.from(new Float32Array(Uint32Array.from(recipe).buffer)).slice(GPU_RECIPE.X_F, GPU_RECIPE.Y_F + 1), [46, 60]);
  } finally {
    Object.assign(Transform, { x, y, z });
    endScene();
  }
});

test('an emit of a GPU preset, with every override, allocates nothing once optimized', () => {
  const driver = fileURLToPath(new URL('../helpers/particlePresetDriver.mjs', import.meta.url));
  // The flags: particlePresetAlloc.test.js says why. The warm-up takes the ring round some seven times: the writer looks
  // over its old rows once a lap, and that code is optimized last.
  const flags = ['--no-concurrent-recompilation', '--no-maglev', '--max-inlined-bytecode-size-small=75'];
  const run = spawnSync(process.execPath, [...flags, driver, '--alloc', '--form', 'gpu', '--warm', '20000', '--ops', '10000'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.ok(result.bytesPerOp < 1, `${result.bytesPerOp.toFixed(2)} bytes a shot: ${JSON.stringify(result.top)}`);
});

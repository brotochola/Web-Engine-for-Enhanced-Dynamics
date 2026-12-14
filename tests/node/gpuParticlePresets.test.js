// ParticleEmitter.define: a preset is emit's config compiled once. The measure of every test here is the literal emit: a
// preset's emit writes the row (recipe, end, box) that emit writes for the config it amounts to, from the same seed. What a row means is
// gpuParticles.test.js's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import WEED from '../../src/index.js';
import { Transform } from '../../src/components/transform.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { devChecksOn, setDevChecks } from '../../src/core/debug/devChecks.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND, PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { GPU_CALL, GPU_CALL_WORDS, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_WORDS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';
import { seededRandom } from '../../src/util/utils.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { DEG, DEG_MS, PX_S, PX_S2 } from '../helpers/particleUnits.mjs';

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** A scene with the GPU layers `names`, of which this thread writes the main ring. */
function startScene(names = ['smoke'], animations = { puff: 1, spark: 1, flame: 3 }) {
  const layers = Object.fromEntries(names.map((name) => [name, { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 4096 }]));
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers, camera: { heightScaleY: 0.75 } });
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
  const emitLiteral = () => ParticleEmitter.emit({ layer: 'smoke', ...literal });
  // A row nobody wrote reads as zeros, and one written before as what was there: both the literal and the preset are read
  // over the same leavings.
  assert.deepEqual(rowOf(emitted), rowOf(emitLiteral), what);
}

const FLAT = { flat: true, texture: 'puff', vx: { min: -1 * PX_S, max: 2 * PX_S }, vy: -1 * PX_S, gravity: 0.05 * PX_S2, lifespan: { min: 300, max: 900 } };
const SMOKE = {
  texture: 'puff', speed: { min: 1 * PX_S, max: 2 * PX_S }, spread: 0.5, vz: { min: 1 * PX_S, max: 3 * PX_S }, lifespan: 800, drag: 2,
  scale: { from: { min: 0.5, max: 1 }, to: 3, ease: PARTICLE_EASE.QUAD_OUT }, alpha: { from: 1, to: 0 }, tint: { from: 0xffffff, to: 0x333333 },
};
const DROPS = {
  texture: 'spark', speed: { min: 1 * PX_S, max: 4 * PX_S }, spread: 1, vz: 2 * PX_S, gravity: 0.25 * PX_S2, lifespan: 10000, stayOnTheFloor: true,
  bounces: { min: 0, max: 2 }, bounciness: 0.4, rotation: { min: 0, max: 360 * DEG }, angularVelocity: { min: -0.5 * DEG_MS, max: 0.5 * DEG_MS },
};
const FLAMES = { spritesheet: 'fire', animation: 'burn', frame: [0, 1, 2], scaleX: { min: 1, max: 2 }, scaleY: 1, angleXY: { min: 0, max: 90 * DEG }, speed: 2 * PX_S };

test('an emit of a preset writes the row of the literal emit it amounts to, its x, y and z counted from the place', () => {
  startScene();
  try {
    for (const [name, config] of Object.entries({ FLAT, SMOKE, DROPS, FLAMES })) {
      const preset = ParticleEmitter.define({ layer: 'smoke', ...config });
      const heading = config.speed !== undefined && config.angleXY === undefined ? [0.6, -0.8] : [];
      const aimed = heading.length ? { dirX: 0.6, dirY: -0.8 } : {};
      const z = config.flat ? {} : { z: 20 };
      checkSame(name, () => ParticleEmitter.emitPreset(preset, 100, 200, z.z, 7, ...heading), { ...config, x: 100, y: 200, ...z, count: 7, ...aimed });
    }
    const around = { ...DROPS, x: { min: -5, max: 3 }, y: 2, z: { min: 8, max: 32 }, count: 4 };
    const preset = ParticleEmitter.define({ layer: 'smoke', ...around });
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
    const preset = ParticleEmitter.define({ layer: 'smoke', ...turned });
    const { angleXY, ...free } = turned;
    checkSame('over an angleXY', () => ParticleEmitter.emitPreset(preset, 10, 20, 5, 3, 0, 1), { ...free, x: 10, y: 20, z: 5, count: 3, dirX: 0, dirY: 1 });
    checkSame('and the next emit has its angle again', () => ParticleEmitter.emitPreset(preset, 10, 20, 5, 3), { ...turned, x: 10, y: 20, z: 5, count: 3 });
    const still = ParticleEmitter.define({ layer: 'smoke', ...FLAT });
    checkSame('vx and vy', () => ParticleEmitter.emitPreset(still, 10, 20, undefined, 3, 0, 1), { ...FLAT, x: 10, y: 20, count: 3 });
  } finally {
    endScene();
  }
});

test('the with* overrides act on the next emit of a preset and of emit alike, and on no other', () => {
  startScene();
  try {
    const place = { x: 100, y: 200, z: 20, count: 5, dirX: 1, dirY: 0 };
    const preset = ParticleEmitter.define({ layer: 'smoke', ...SMOKE });
    const overrides = [
      ['withVz', (e) => e.withVz(6 * PX_S), { vz: 6 * PX_S }],
      ['withFlip', (e) => e.withFlip(true, true), { flipX: true, flipY: true }],
      ['withScaleFactor', (e) => e.withScaleFactor(2), { scale: { from: { min: 1, max: 2 }, to: 6, ease: PARTICLE_EASE.QUAD_OUT } }],
      ['withAlphaFactor', (e) => e.withAlphaFactor(0.5), { alpha: { from: 0.5, to: 0 } }],
      ['withSpeedFactor', (e) => e.withSpeedFactor(3), { speed: { min: 3 * PX_S, max: 6 * PX_S } }],
    ];
    for (const [name, withIt, changed] of overrides) {
      const literal = { ...SMOKE, ...place, ...changed };
      checkSame(name, () => withIt(ParticleEmitter).emitPreset(preset, 100, 200, 20, 5, 1, 0), literal);
      checkSame(`${name}, emit`, () => withIt(ParticleEmitter).emit({ layer: 'smoke', ...SMOKE, ...place }), literal);
      checkSame(`${name} is spent`, () => ParticleEmitter.emitPreset(preset, 100, 200, 20, 5, 1, 0), { ...SMOKE, ...place });
    }
    const own = { ...FLAMES, flipX: true };
    const flames = ParticleEmitter.define({ layer: 'smoke', ...own });
    checkSame('two scales, a flip taken off', () => ParticleEmitter.withScaleFactor(0.5).withFlip(false, true).emitPreset(flames, 1, 2, 3, 4),
      { ...own, x: 1, y: 2, z: 3, count: 4, scaleX: { min: 0.5, max: 1 }, scaleY: 0.5, flipX: false, flipY: true });
  } finally {
    endScene();
  }
});

test('a literal emit is as strict as define: a key it does not know throws, with the one it may have meant', () => {
  startScene();
  try {
    const before = callsOf(ring());
    assert.throws(() => ParticleEmitter.emit({ layer: 'smoke', ...SMOKE, sped: 3 }), (error) =>
      error instanceof TypeError && /^ParticleEmitter\.emit: "sped" is not an emit key; did you mean "speed"\?/.test(error.message));
    assert.throws(() => ParticleEmitter.emit({ layer: 'smoke', lifeSpan: 300 }), /did you mean "lifespan"\?/);
    assert.throws(() => ParticleEmitter.emit({ layer: 'smoke', maxParticles: 3 }), /"maxParticles" is not an emit key \(layer,/);
    for (const bad of [undefined, null, 3, []]) assert.throws(() => ParticleEmitter.emit(bad), /emit\(config\): config must be an object/);
    // A chain's emit that throws so has spent the chain, and wrote nothing.
    assert.throws(() => ParticleEmitter.withVz(9).emit({ layer: 'smoke', sped: 3 }), TypeError);
    assert.equal(callsOf(ring()), before, 'none of them wrote a row');
    const place = { x: 1, y: 2, z: 3, count: 4, dirX: 1, dirY: 0 };
    checkSame('nothing left over', () => ParticleEmitter.emit({ layer: 'smoke', ...SMOKE, ...place }), { ...SMOKE, ...place });
    // Every key it knows is one define takes, and the reverse: the next test.
    assert.equal(ParticleEmitter.emit({ layer: 'smoke', ...SMOKE, ...place }), 4);
  } finally {
    endScene();
  }
});

test('a with* chain whose emit a branch skipped leaks into no other emit: a direct one, nor the next chain', () => {
  startScene();
  try {
    const place = { x: 100, y: 200, z: 20, count: 5, dirX: 1, dirY: 0 };
    const preset = ParticleEmitter.define({ layer: 'smoke', ...SMOKE });
    const skipped = () => ParticleEmitter.withVz(6 * PX_S).withFlip(true, true).withScaleFactor(2).withAlphaFactor(0.5).withSpeedFactor(3);
    skipped();
    checkSame('a direct emitPreset', () => ParticleEmitter.emitPreset(preset, 100, 200, 20, 5, 1, 0), { ...SMOKE, ...place });
    skipped();
    checkSame('a direct emit', () => ParticleEmitter.emit({ layer: 'smoke', ...SMOKE, ...place }), { ...SMOKE, ...place });
    skipped();
    checkSame('the next chain has only its own', () => ParticleEmitter.withVz(4 * PX_S).emitPreset(preset, 100, 200, 20, 5, 1, 0),
      { ...SMOKE, ...place, vz: 4 * PX_S });
    skipped();
    checkSame('a chain begun by another with*', () => ParticleEmitter.withSpeedFactor(2).emit({ layer: 'smoke', ...SMOKE, ...place }),
      { ...SMOKE, ...place, speed: { min: 2 * PX_S, max: 4 * PX_S } });
    // The chain is spent by its emit: kept and emitted from again, it has nothing left.
    const chain = ParticleEmitter.withVz(6);
    chain.emitPreset(preset, 100, 200, 20, 5, 1, 0);
    checkSame('a spent chain', () => chain.emitPreset(preset, 100, 200, 20, 5, 1, 0), { ...SMOKE, ...place });
    // One chain a thread: the same object each time, nothing allocated.
    assert.equal(ParticleEmitter.withVz(1), ParticleEmitter.withFlip(true, false));
    checkSame('a with* the chain goes on with adds to it, the last of a kind kept',
      () => ParticleEmitter.withAlphaFactor(0.5).withVz(1 * PX_S).withVz(2 * PX_S).emitPreset(preset, 100, 200, 20, 5, 1, 0),
      { ...SMOKE, ...place, vz: 2 * PX_S, alpha: { from: 0.5, to: 0 } });
  } finally {
    endScene();
  }
});

test('the count is the emit\'s, or the preset\'s own: a number, a range drawn each emit, or one', () => {
  startScene();
  try {
    const of = (count) => ParticleEmitter.define({ layer: 'smoke', ...FLAT, ...(count === undefined ? {} : { count }) });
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
  const preset = ParticleEmitter.define({ layer: 'fog', ...SMOKE });
  const literal = { ...SMOKE, layer: 'fog', x: 5, y: 6, z: 7, count: 2, dirX: 1, dirY: 0 };
  const scenes = [[['fog'], { puff: 1 }], [['other', 'fog'], { flame: 4, spark: 1, puff: 1 }]];
  const textures = [];
  for (const [layers, animations] of scenes) {
    startScene(layers, animations);
    try {
      const written = rowOf(() => ParticleEmitter.emitPreset(preset, 5, 6, 7, 2, 1, 0), 'fog');
      assert.deepEqual(written, rowOf(() => ParticleEmitter.emit(literal), 'fog'));
      textures.push(written.recipe[GPU_RECIPE.FRAME_0_HAS] & 0xffff);
    } finally {
      endScene();
    }
  }
  assert.notEqual(textures[0], textures[1], 'the texture\'s number is another in the second atlas');
});

test('a scene without the preset\'s layer says so once and emits nothing', () => {
  const preset = ParticleEmitter.define({ layer: 'fog', ...SMOKE });
  startScene(['smoke']);
  const warn = console.warn;
  const said = [];
  console.warn = (message) => said.push(message);
  try {
    assert.equal(ParticleEmitter.emitPreset(preset, 0, 0), 0);
    assert.equal(ParticleEmitter.withVz(3).emitPreset(preset, 0, 0), 0);
    assert.equal(said.length, 1);
    assert.match(said[0], /"fog" is not a layer of particles/);
    checkSame('no override is left over', () => ParticleEmitter.emit({ layer: 'smoke', ...SMOKE, x: 1, y: 1 }), { ...SMOKE, x: 1, y: 1 });
  } finally {
    console.warn = warn;
    endScene();
  }
});

test('define keeps a copy of its config, and throws on a key emit does not read', () => {
  startScene();
  try {
    const config = { layer: 'smoke', ...SMOKE, vz: { min: 1 * PX_S, max: 3 * PX_S } };
    const preset = ParticleEmitter.define(config);
    config.vz.max = 50;
    GpuParticles.writerSlot = 0;
    installAtlas({ animations: { puff: 1 } }); // another atlas: it compiles again
    checkSame('as it was defined', () => ParticleEmitter.emitPreset(preset, 1, 2, 3, 4, 1, 0), { ...SMOKE, x: 1, y: 2, z: 3, count: 4, dirX: 1, dirY: 0 });

    for (const bad of [undefined, null, 3, []]) assert.throws(() => ParticleEmitter.define(bad), /config must be an object/);
    assert.throws(() => ParticleEmitter.define({ layer: 'smoke', sped: 3 }), /define: "sped" is not an emit key; did you mean "speed"\?/);
    assert.throws(() => ParticleEmitter.define({ layer: 'smoke', puff: 3 }), /"puff" is not an emit key \(layer, flat,/, 'no key near it: the list');
    for (const none of [1e6, 0]) assert.throws(() => ParticleEmitter.emitPreset(none, 0, 0), /not a preset/);

    // Every key emit reads can be in a preset.
    const read = new Set();
    for (const literal of [FLAT, SMOKE, DROPS, FLAMES, { scale: 1, spritesheet: 'fire', animation: 'burn', anim: 'random', bounces: 1 }]) {
      const seen = new Proxy({ layer: 'smoke', ...literal }, { get: (of, key) => (read.add(key), of[key]) });
      ParticleEmitter.emit(seen);
    }
    for (const key of read) ParticleEmitter.define({ layer: 'smoke', [key]: undefined });
    assert.ok(read.size > 35, `${read.size} keys read`);
  } finally {
    endScene();
  }
});

test('every key emit reads is one define takes, and every key define lists is read by some emit', () => {
  startScene();
  try {
    installAtlas({ animations: { puff: 1, spark: 1 }, sheets: { fire: { animations: { burn: 3 } } } });
    // The list is in the TypeError of a key that is not one: EMIT_KEYS is not exported.
    const listed = (() => {
      try {
        ParticleEmitter.define({ nope: 1 });
      } catch (error) {
        assert.ok(error instanceof TypeError);
        return error.message.match(/\(([^()]*)\)$/)[1].split(', ');
      }
      return [];
    })();
    assert.ok(listed.length > 30 && listed.includes('layer') && listed.includes('rotS'), `${listed.length} keys listed`);

    // Configs that between them take every branch of the compile: flat and heighted, a line, a heading and an angle, a facing
    // from dirX and dirY or from rotC and rotS, a sheet's frames, one scale and two, a list of textures.
    const configs = [
      {
        flat: true, count: { min: 2, max: 3 }, x: { min: 0, max: 5 }, y: 1, vx: 1 * PX_S, vy: -1 * PX_S, gravity: 0.1 * PX_S2, drag: 1, lifespan: 500, delay: 10,
        scale: { from: 1, to: 2 }, alpha: 0.5, tint: 0xff0000, lightRadius: 20, rotation: 10 * DEG, angularVelocity: 1 * DEG_MS, flipX: true, flipY: true,
        blendMode: 1, texture: 'puff',
      },
      { z: 10, vz: 1 * PX_S, stayOnTheFloor: true, despawnOnGroundContact: true, fadeOnTheFloor: 100, bounces: 2, bounciness: 0.4, bounceFriction: 0.5, texture: 'spark' },
      { dirX: 1, dirY: 0, speed: 2 * PX_S, spread: 0.2, faceDirection: true },
      { angleXY: 30 * DEG, speed: 1 * PX_S },
      { x: 0, y: 0, toX: 100, toY: 50, count: 4 },
      { speed: 1 * PX_S, rotC: 1, rotS: 0 },
      { dirX: 0, dirY: 1, faceDirection: true },
      { rotC: 0, rotS: 1 },
      { spritesheet: 'fire', animation: 'burn', frame: [0, 1, 2], anim: 'random' },
      { scaleX: 2, scaleY: 1 },
      { scale: 2 },
      { texture: ['puff', 'spark'] },
    ];
    const read = new Set();
    for (const config of configs) {
      const seen = new Proxy({ layer: 'smoke', ...config }, {
        get: (target, key) => {
          if (typeof key === 'string') read.add(key);
          return target[key];
        },
      });
      ParticleEmitter.emit(seen);
    }
    assert.deepEqual([...read].filter((key) => !listed.includes(key)), [], 'read by an emit, and a preset refuses it');
    assert.deepEqual(listed.filter((key) => !read.has(key)), [], 'listed, and no emit reads it');
    for (const key of listed) assert.doesNotThrow(() => ParticleEmitter.define({ layer: 'smoke', [key]: undefined }), key);
  } finally {
    endScene();
  }
});

test('a preset is checked at its first emit, with the z and the vz that emit gives it: on the floor is said once', () => {
  startScene();
  const warn = console.warn;
  const said = [];
  console.warn = (message) => said.push(String(message));
  const checking = devChecksOn();
  setDevChecks(true);
  try {
    // A speed along a heading, and no height of its own: it would stop on its first frame, on the floor.
    const config = { layer: 'smoke', texture: 'puff', angleXY: { min: 0, max: 360 * DEG }, speed: 3 * PX_S };
    const saidBy = (emit) => {
      resetWarnOnce();
      said.length = 0;
      emit(ParticleEmitter.define(config));
      return [...said];
    };
    assert.deepEqual(saidBy((preset) => ParticleEmitter.emitPreset(preset, 10, 10, 20, 2)), [], 'a z given by emitPreset');
    assert.deepEqual(saidBy((preset) => ParticleEmitter.withVz(2 * PX_S).emitPreset(preset, 10, 10, undefined, 2)), [], 'a vz given by withVz');
    const floor = saidBy((preset) => ParticleEmitter.withVz(0).emitPreset(preset, 10, 10, 0, 2));
    assert.equal(floor.length, 1, 'a z of 0 and a vz of 0 are the floor');
    const neither = saidBy((preset) => {
      ParticleEmitter.emitPreset(preset, 10, 10, undefined, 2);
      ParticleEmitter.emitPreset(preset, 10, 10, undefined, 2);
    });
    assert.equal(neither.length, 1, 'neither a z nor a vz: said once for two emits');
    assert.match(neither[0], /an emit of puff has z unset \(0\) and no vz: its particles are on the floor/);
  } finally {
    console.warn = warn;
    setDevChecks(checking);
    resetWarnOnce();
    endScene();
  }
});

test('the preset of the guide runs as it is written', () => {
  const guide = readFileSync(new URL('../../docs/guide/PARTICLES.md', import.meta.url), 'utf8');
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

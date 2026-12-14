// The emit's keys about where particles stand and face: toX and toY, faceDirection, rotC and rotS, a list of textures; and the
// ones that ask something of others: blendMode (the decal a particle leaves), lightRadius, and the height of a view from
// straight above. Each is read in the numbers a particle is drawn with (gpuParticleRecord.js makes the shaders' draws).
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { DECAL_STAMPS_BLEND_MODE, ParticleEmitter } from '../../src/core/particleEmitter.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import {
  GPU_CALL, GPU_CALL_PARTICLES, GPU_CALL_WORDS, GPU_FLAG, GPU_FRAME_MS, GPU_REC, GPU_RECIPE, GPU_RECIPE_WORDS, GPU_RECORD_FLOATS,
  GPU_LIGHT_MOST_PX, GPU_RING, gpuLightBits,
} from '../../src/util/gpuParticleLayout.js';
import { GPU_RECORDS_MOST, gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import { seededRandom } from '../../src/util/utils.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { evaluateGpuParticle } from '../reference/gpuParticleEval.mjs';
import { DEG, DEG_MS, PX_S } from '../helpers/particleUnits.mjs';

/** A scene that holds particles among its entities, seen by `camera`. */
function startScene(config = {}) {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers: {}, renderer: { ySort: true }, ...config, particle: { maxParticlesPerThread: 16384, ...config.particle } });
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  installAtlas({ animations: { puff: 1, spark: 1, ember: 1 } });
  globalThis.rng = seededRandom(21, 'keys');
}

function endScene() {
  GpuParticles.reset();
  Layer.reset();
  Time.unbind();
}

const ring = () => GpuParticles.layerOf().rings[0];

/** What `emit` wrote: its particles as they are drawn, and its rows' boxes. */
function particlesOf(emit) {
  const r = ring();
  const row = r.header[GPU_RING.CALLS] >>> 0;
  const count = emit();
  const rows = (r.header[GPU_RING.CALLS] >>> 0) - row;
  const recs = new Float32Array(count * GPU_RECORD_FLOATS);
  const bits = new Uint32Array(recs.buffer);
  const boxes = [];
  let at = 0;
  for (let k = row; k < row + rows; k++) {
    const c = k * GPU_CALL_WORDS;
    const n = r.callBits[c + GPU_CALL.COUNT];
    for (let from = 0; from < n; from += GPU_RECORDS_MOST) {
      gpuParticleRecords(r, k, from, Math.min(GPU_RECORDS_MOST, n - from), recs, bits, (at + from) * GPU_RECORD_FLOATS);
    }
    at += n;
    boxes.push(Array.from(r.calls.subarray(c + GPU_CALL.MIN_X_F, c + GPU_CALL.MAX_Y_F + 1)));
  }
  assert.equal(at, count);
  const of = (k, field) => recs[k * GPU_RECORD_FLOATS + GPU_REC[field]];
  return { count, rows, recs, bits, boxes, row, of, all: (field) => Array.from({ length: count }, (_, k) => of(k, field)) };
}

const recipeBit = (row, word) => ring().recipeBits[row * GPU_RECIPE_WORDS + GPU_RECIPE[word]];
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not ${b}`);

/** The facing of particle `k` when it is born, rad. */
function facing(p, k = 0) {
  return evaluateGpuParticle(p.recs, k * GPU_RECORD_FLOATS, p.of(k, 'BIRTH'), {}).rotation;
}

function sameAngle(a, b, what, by = 2e-3) {
  near(Math.cos(a), Math.cos(b), by, `${what} (cos)`);
  near(Math.sin(a), Math.sin(b), by, `${what} (sin)`);
}

test('toX and toY: the particles stand evenly along the line, both ends left out, whichever way it goes', { concurrency: false }, () => {
  startScene();
  try {
    for (const [x, y, toX, toY, count] of [[100, 50, 400, 250, 9], [400, 250, 100, 50, 9], [0, 0, -30, 0, 1], [5, 5, 5, 605, 59]]) {
      const p = particlesOf(() => ParticleEmitter.emit({ x, y, toX, toY, count }));
      assert.equal(p.count, count);
      for (let k = 0; k < count; k++) {
        const t = (k + 1) / (count + 1);
        near(p.of(k, 'X0'), x + (toX - x) * t, 0.05, `x of ${k}`);
        near(p.of(k, 'Y0'), y + (toY - y) * t, 0.05, `y of ${k}`);
      }
      const [minX, minY, maxX, maxY] = p.boxes[0];
      assert.ok(minX <= Math.min(x, toX) && maxX >= Math.max(x, toX) && minY <= Math.min(y, toY) && maxY >= Math.max(y, toY), 'the box holds the line');
    }
    const only = particlesOf(() => ParticleEmitter.emit({ x: 10, y: 20, toX: 110, count: 3 }));
    assert.deepEqual(only.all('Y0'), [20, 20, 20], 'one of the two alone: the other coordinate stays');
  } finally {
    endScene();
  }
});

test('a line of more particles than a row holds goes on from row to row', { concurrency: false }, () => {
  startScene();
  try {
    const count = GPU_CALL_PARTICLES * 2 + 100;
    const p = particlesOf(() => ParticleEmitter.emit({ x: 0, y: 1000, toX: 9000, toY: -500, count }));
    assert.equal(p.rows, 3);
    for (let k = 0; k < count; k += 97) {
      near(p.of(k, 'X0'), (9000 * (k + 1)) / (count + 1), 1.5, `x of ${k}`);
      near(p.of(k, 'Y0'), 1000 - (1500 * (k + 1)) / (count + 1), 1.5, `y of ${k}`);
    }
    for (let k = 1; k < count; k++) assert.ok(p.of(k, 'X0') > p.of(k - 1, 'X0'), `particle ${k} is past ${k - 1}`);
  } finally {
    endScene();
  }
});

test('a preset\'s line is counted from the place of each emit', { concurrency: false }, () => {
  startScene();
  try {
    const trail = ParticleEmitter.define({ x: -50, toX: 50, y: 5, count: 4 });
    const p = particlesOf(() => ParticleEmitter.emitPreset(trail, 1000, 2000));
    for (let k = 0; k < 4; k++) {
      near(p.of(k, 'X0'), 950 + 20 * (k + 1), 0.05, `x of ${k}`);
      assert.equal(p.of(k, 'Y0'), 2005);
    }
  } finally {
    endScene();
  }
});

test('faceDirection: a particle faces the way it is launched, each its own', { concurrency: false }, () => {
  startScene();
  try {
    const launched = (p, k) => Math.atan2(p.of(k, 'VY'), p.of(k, 'VX'));
    const cases = {
      'a direction with a spread': { dirX: 0.6, dirY: -0.8, spread: 0.7, speed: { min: 1 * PX_S, max: 4 * PX_S } },
      'an angle drawn between two': { angleXY: { min: 100 * DEG, max: 200 * DEG }, speed: 2 * PX_S },
      'its own vx and vy': { vx: { min: -3 * PX_S, max: 3 * PX_S }, vy: { min: 1 * PX_S, max: 2 * PX_S } },
    };
    for (const [what, config] of Object.entries(cases)) {
      const p = particlesOf(() => ParticleEmitter.emit({ ...config, faceDirection: true, count: 40 }));
      for (let k = 0; k < p.count; k++) sameAngle(facing(p, k), launched(p, k), `${what}, particle ${k}`);
      assert.ok(new Set(p.all('VX')).size > 20, `${what}: they go different ways`);
    }
    const still = particlesOf(() => ParticleEmitter.emit({ dirX: -0.5, dirY: 0.5, faceDirection: true, count: 2 }));
    sameAngle(facing(still), 135 * DEG, 'with no speed it faces dirX, dirY');
    assert.deepEqual(still.all('VX'), [0, 0], 'and stays where it is');
    const plain = particlesOf(() => ParticleEmitter.emit({ dirX: 0, dirY: 1, speed: 2 * PX_S }));
    sameAngle(facing(plain), 0, 'without faceDirection it is not turned');
  } finally {
    endScene();
  }
});

test('faceDirection follows the heading an emit gives its preset, with a speed and without', { concurrency: false }, () => {
  startScene();
  try {
    const muzzle = ParticleEmitter.define({ faceDirection: true, dirX: 1, dirY: 0 });
    const sparks = ParticleEmitter.define({ faceDirection: true, speed: 3 * PX_S });
    for (const preset of [muzzle, sparks]) {
      for (const angle of [0.3, 2, -2.5]) {
        const p = particlesOf(() => ParticleEmitter.emitPreset(preset, 0, 0, 0, 1, Math.cos(angle), Math.sin(angle)));
        sameAngle(facing(p), angle, `turned ${angle}`);
      }
    }
    sameAngle(facing(particlesOf(() => ParticleEmitter.emitPreset(muzzle, 0, 0))), 0, 'and its own where the emit gives none');
  } finally {
    endScene();
  }
});

test('rotC and rotS are the facing as it is, before faceDirection and whatever it is launched along', { concurrency: false }, () => {
  startScene();
  try {
    const own = { rotC: Math.cos(0.9), rotS: Math.sin(0.9) };
    for (const [what, config] of Object.entries({
      'standing still': {}, 'with a heading': { dirX: -1, dirY: 0 }, 'with a speed': { dirX: -1, dirY: 0, speed: 3 * PX_S },
      'with an angle': { angleXY: 200 * DEG, speed: 3 * PX_S }, 'with vx': { vx: 2 * PX_S }, 'over faceDirection': { faceDirection: true, dirX: -1, dirY: 0, speed: 2 * PX_S },
    })) {
      sameAngle(facing(particlesOf(() => ParticleEmitter.emit({ ...own, ...config }))), 0.9, what);
    }
  } finally {
    endScene();
  }
});

test('rotation and the spin are counted from the facing', { concurrency: false }, () => {
  startScene();
  try {
    const turn = { rotation: 30 * DEG, angularVelocity: 0.12 * DEG_MS }; // 30 degrees, and 0.12 degrees a ms: 2 degrees a frame
    for (const [what, facingKeys] of Object.entries({
      'faceDirection': { faceDirection: true, dirX: 0, dirY: 1, speed: 1 * PX_S },
      'rotC and rotS': { rotC: 0, rotS: 1 },
      'rotC and rotS of one with a speed': { rotC: 0, rotS: 1, dirX: 1, dirY: 0, speed: 1 * PX_S },
    })) {
      const p = particlesOf(() => ParticleEmitter.emit({ ...facingKeys, ...turn, lifespan: 1000 }));
      sameAngle(facing(p), 120 * DEG, `${what}: at birth`);
      const later = evaluateGpuParticle(p.recs, 0, p.of(0, 'BIRTH') + 10 * GPU_FRAME_MS, {});
      sameAngle(later.rotation, 140 * DEG, `${what}: ten frames later`);
    }
    const swept = particlesOf(() => ParticleEmitter.emit({ rotC: 0, rotS: 1, speed: 1 * PX_S, angleXY: 0, rotation: { from: 0, to: 90 * DEG }, lifespan: 1000 }));
    sameAngle(facing(swept), 90 * DEG, 'a rotation over its life, at birth');
    const half = evaluateGpuParticle(swept.recs, 0, swept.of(0, 'BIRTH') + 500, {});
    sameAngle(half.rotation, 135 * DEG, 'a rotation over its life, half way');
  } finally {
    endScene();
  }
});

test('a list of textures: each particle has one of them, for good', { concurrency: false }, () => {
  startScene();
  try {
    const names = ['puff', 'spark', 'ember'];
    const p = particlesOf(() => ParticleEmitter.emit({ texture: names, count: 300, lifespan: 1000 }));
    const seen = new Map();
    for (let k = 0; k < p.count; k++) {
      const at = (ms) => evaluateGpuParticle(p.recs, k * GPU_RECORD_FLOATS, p.of(k, 'BIRTH') + ms, {}).textureId;
      const id = at(0);
      assert.equal(at(900), id, 'the same all its life');
      seen.set(id, (seen.get(id) || 0) + 1);
    }
    assert.deepEqual([...seen.keys()].sort(), names.map((name) => SpriteSheetRegistry.getTextureId(name)).sort());
    for (const [id, n] of seen) assert.ok(n > 60, `texture ${id}: ${n} of 300`);
    const one = particlesOf(() => ParticleEmitter.emit({ texture: ['spark'] }));
    assert.equal(evaluateGpuParticle(one.recs, 0, one.of(0, 'BIRTH'), {}).textureId, SpriteSheetRegistry.getTextureId('spark'));
  } finally {
    endScene();
  }
});

test('blendMode is in the row, for the decal its particles leave', { concurrency: false }, () => {
  startScene();
  try {
    const multiplies = (config) => {
      const { row } = particlesOf(() => ParticleEmitter.emit({ stayOnTheFloor: true, ...config }));
      return (recipeBit(row, 'EASES') & GPU_FLAG.DECAL_MULTIPLIES) !== 0;
    };
    assert.equal(multiplies({}), false);
    assert.equal(multiplies({ blendMode: DECAL_STAMPS_BLEND_MODE.normal }), false);
    assert.equal(multiplies({ blendMode: DECAL_STAMPS_BLEND_MODE.multiply }), true);
  } finally {
    endScene();
  }
});

test('lightRadius: its two ends beside the tint, and the box holds the light where the particles light the scene', { concurrency: false }, () => {
  startScene({ lighting: { enabled: true, particleLights: true } });
  try {
    const lights = (lightRadius) => {
      const p = particlesOf(() => ParticleEmitter.emit({ x: 100, y: 100, tint: 0x112233, lightRadius }));
      assert.equal(recipeBit(p.row, 'TINT') & 0xffffff, 0x112233, 'the tint is what it was');
      return { low: recipeBit(p.row, 'TINT') >>> 24, high: recipeBit(p.row, 'TINT_MAX') >>> 24, box: p.boxes[0] };
    };
    assert.deepEqual([lights().low, lights().high], [0, 0], 'none');
    const one = lights(120);
    assert.equal(one.low, one.high);
    assert.equal(one.low, gpuLightBits(120));
    near(GPU_LIGHT_MOST_PX * (one.low / 255) ** 2, 120, 2, 'as many px as it can say');
    assert.ok(one.box[0] <= -20 && one.box[2] >= 220, `the box goes as far as the light: ${one.box}`);
    const two = lights({ min: 40, max: 400 });
    assert.deepEqual([two.low, two.high], [gpuLightBits(40), gpuLightBits(400)]);
    assert.equal(lights(5000).high, 255, 'the largest, at the most');
    assert.equal(lights(0.01).high, 1, 'a light however small is a light');
    startScene();
    const unlit = lights(120);
    assert.ok(unlit.box[0] > 50 && unlit.box[2] < 150, `no light is drawn, so none widens the box: ${unlit.box}`);
  } finally {
    endScene();
  }
});

test('seen from straight above, a height makes a particle larger and fainter, and moves it nowhere', { concurrency: false }, () => {
  startScene({ camera: { pitch: Math.PI / 2 }, particle: { zenithalScaleFactor: 2, zenithalAlphaFade: 0.5, zenithalMaxHeight: 200 } });
  try {
    const info = GpuParticles.layerOf();
    assert.equal(info.heightScaleY, 0);
    near(info.growth, 2 / 200, 1e-9, 'growth a px');
    near(info.fade, 0.5 / 200, 1e-9, 'fade a px');
    const p = particlesOf(() => ParticleEmitter.emit({ x: 10, y: 20, z: 100, gravity: 0, scale: 0.5, alpha: 0.8 }));
    const at = evaluateGpuParticle(p.recs, 0, p.of(0, 'BIRTH'), {}, info.heightScaleY, info);
    near(at.scaleX, 0.5 * 2, 1e-3, 'scale');
    near(at.alpha, 0.8 * 0.75, 1e-3, 'alpha');
    near(at.y, 20, 1e-3, 'y');
    const high = particlesOf(() => ParticleEmitter.emit({ z: 5000, gravity: 0, alpha: 1 }));
    assert.equal(evaluateGpuParticle(high.recs, 0, high.of(0, 'BIRTH'), {}, 0, info).alpha, 0, 'never under nothing');
  } finally {
    endScene();
  }
  startScene({ camera: { pitch: Math.PI / 4 } });
  try {
    assert.deepEqual([GpuParticles.layerOf().growth, GpuParticles.layerOf().fade], [0, 0], 'seen aslant, a height is up the picture');
  } finally {
    endScene();
  }
});

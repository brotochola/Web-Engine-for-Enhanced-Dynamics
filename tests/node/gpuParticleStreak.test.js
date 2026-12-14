// DX-GPUBULLETS: a particle's streak (streakMs) and its unshaded flag, as emit writes them and as both vertex shaders
// (their own text, run as JS: tests/helpers/gpuParticleShaderRun.mjs) place the streak's two ends.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import {
  GPU_CALL, GPU_CALL_WORDS, GPU_FLAG, GPU_FRAME_MS, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_WORDS, GPU_RING, GPU_STREAK,
} from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { particleShader } from '../helpers/gpuParticleShaderRun.mjs';
import { DEG, DEG_MS, PX_S, PX_S2 } from '../helpers/particleUnits.mjs';

const SHADERS = { GLSL: particleShader('gpuParticle.vert.glsl'), WGSL: particleShader('gpuParticle.wgsl') };

function setup() {
  const layers = { sparks: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 256 } };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(5, 'streak');
  return () => {
    GpuParticles.reset();
    Layer.reset();
    Time.unbind();
  };
}

const ring = () => GpuParticles.layerOf('sparks').rings[0];
/** The last call's row, its birth and its words (one particle each, in slot `row` of a word list). */
function lastCall() {
  const r = ring();
  const row = (r.header[GPU_RING.CALLS] - 1) & (r.callRows - 1);
  const b = row * GPU_RECIPE_WORDS;
  const words = new Uint32Array(1 << 12);
  words[0] = (row << 12) >>> 0;
  return { r, row, b, words, birth: r.recipes[b + GPU_RECIPE.BIRTH_F], has: r.recipeBits[b + GPU_RECIPE.FRAME_0_HAS] >>> 16 };
}
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a}, not ${b}`);

test('streakMs and unshaded are emit keys: the streak\'s words, and a streak turns with its flight alone', { concurrency: false }, () => {
  const restore = setup();
  try {
    ParticleEmitter.emit({ layer: 'sparks', x: 0, y: 0, vx: 3 * PX_S, vy: 0, streakMs: 80, rotation: 1 * DEG, angularVelocity: 2 * DEG_MS, unshaded: true, flat: true });
    const { r, b, has } = lastCall();
    assert.ok(has & GPU_RECIPE_HAS.STREAK, 'STREAK');
    assert.equal(has & (GPU_RECIPE_HAS.TURNS | GPU_RECIPE_HAS.FACE), 0, 'no turns: a streak faces its flight');
    assert.equal(r.recipes[b + GPU_STREAK.STREAK_F], 80);
    assert.ok(r.recipeBits[b + GPU_RECIPE.EASES] & GPU_FLAG.UNSHADED, 'UNSHADED');
    ParticleEmitter.emit({ layer: 'sparks', x: 0, y: 0, vx: 3 * PX_S, streakMs: 0 });
    const plain = lastCall();
    assert.equal(plain.has & GPU_RECIPE_HAS.STREAK, 0, 'streakMs 0: no streak');
    assert.equal(plain.r.recipeBits[plain.b + GPU_RECIPE.EASES] & GPU_FLAG.UNSHADED, 0);
    assert.throws(() => ParticleEmitter.define({ streak: 1 }), /not an emit key/);
    ParticleEmitter.define({ layer: 'sparks', streakMs: 50, unshaded: true });
  } finally {
    restore();
  }
});

for (const [language, shader] of Object.entries(SHADERS)) {
  test(`${language}: a streak's tail is where it was streakMs ago, from its birth place on`, { concurrency: false }, () => {
    const restore = setup();
    try {
      ParticleEmitter.emit({ layer: 'sparks', x: 100, y: 50, vx: 6 * PX_S, vy: -2 * PX_S, streakMs: 100, flat: true, gravity: 0, lifespan: 2000 });
      const { r, words, birth } = lastCall();
      for (const age of [0, 40, 100, 160, 900]) {
        const at = shader.run(r, words, 0, birth + age);
        assert.ok(at !== null, `drawn at ${age}`);
        assert.equal(at.streak, 100);
        const head = age / GPU_FRAME_MS;
        const tail = Math.max(age - 100, 0) / GPU_FRAME_MS;
        near(at.x, 100 + 6 * head, 1e-3, `head x at ${age}`);
        near(at.y, 50 - 2 * head, 1e-3, `head y at ${age}`);
        near(at.tailX, 100 + 6 * tail, 1e-3, `tail x at ${age}`);
        near(at.tailY, 50 - 2 * tail, 1e-3, `tail y at ${age}`);
      }
    } finally {
      restore();
    }
  });

  test(`${language}: a heighted streak's tail follows the flight down to the floor and along it`, { concurrency: false }, () => {
    const restore = setup();
    try {
      ParticleEmitter.emit({ layer: 'sparks', x: 0, y: 0, vx: 4 * PX_S, z: 30, vz: 2 * PX_S, gravity: 0.5 * PX_S2, streakMs: 120, bounces: 2, bounciness: 0.5, lifespan: 5000 });
      const { r, words, birth } = lastCall();
      for (const age of [50, 200, 400, 800]) {
        const at = shader.run(r, words, 0, birth + age);
        const then = shader.run(r, words, 0, birth + Math.max(age - 120, 0));
        assert.ok(at !== null && then !== null, `drawn at ${age}`);
        near(at.tailX, then.x, 1e-3, `tail x at ${age}: where the head was`);
        near(at.tailZ, then.z, 1e-3, `tail z at ${age}`);
        assert.ok(at.tailZ >= 0, 'never under the floor');
      }
    } finally {
      restore();
    }
  });

  test(`${language}: a particle with no streak reads no streak words`, { concurrency: false }, () => {
    const restore = setup();
    try {
      ParticleEmitter.emit({ layer: 'sparks', x: 0, y: 0, vx: 4 * PX_S, flat: true });
      const { r, words, birth } = lastCall();
      const at = shader.run(r, words, 0, birth + 10);
      assert.equal(at.streak, 0);
      assert.ok(!shader.reads.has(7), 'the eighth vec4 is not read');
    } finally {
      restore();
    }
  });
}

test('the call\'s box holds the streak: it lies along the flight it is drawn from', { concurrency: false }, () => {
  const restore = setup();
  try {
    ParticleEmitter.emit({ layer: 'sparks', x: 0, y: 0, vx: 5 * PX_S, streakMs: 100, flat: true, lifespan: 1000 });
    const { r, row } = lastCall();
    const c = row * GPU_CALL_WORDS;
    assert.ok(r.calls[c + GPU_CALL.MIN_X_F] <= 0 && r.calls[c + GPU_CALL.MAX_X_F] >= 5 * (1000 / GPU_FRAME_MS));
  } finally {
    restore();
  }
});

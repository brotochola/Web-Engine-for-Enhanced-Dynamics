// DX-GPUBULLETS: a bullet from BulletPool.spawnPreset is a GPU particle whose head both vertex shaders (their own text,
// run as JS: tests/helpers/gpuParticleShaderRun.mjs) stop where the CPU's tick ended it, told only through the table of
// ends: the streak keeps its length in flight, drains into the point it ended at, and is gone streakMs later. A slot
// shot again hides the particle of its last bullet.
import test from 'node:test';
import assert from 'node:assert/strict';

import { BulletComponent } from '../../src/components/bulletComponent.js';
import { BulletPool } from '../../src/core/bulletPool.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { bindBulletEnds } from '../../src/util/bulletEnds.js';
import {
  GPU_FLAG, GPU_FRAME_MS, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_WORDS, GPU_RING, GPU_STREAK,
} from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { particleShader } from '../helpers/gpuParticleShaderRun.mjs';

const SHADERS = { GLSL: particleShader('gpuParticle.vert.glsl'), WGSL: particleShader('gpuParticle.wgsl') };
const MAX = 8;

function setup() {
  Layer.reset();
  Layer.initializeFromConfig({}, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  installAtlas({ animations: { _empty: 1, _tracer: 1 } });
  GpuParticles.initializeFromConfig({ layers: {}, bullet: { maxBullets: MAX } });
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(7, 'bullets');
  BulletComponent.initializeArrays(new SharedArrayBuffer(BulletComponent.getBufferSize(MAX)), MAX);
  BulletComponent.bulletCount = MAX;
  const freeList = new Uint16Array(new SharedArrayBuffer(MAX * 2));
  const top = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(top, freeList, MAX, 1);
  BulletPool.reset();
  BulletPool.initialize(MAX);
  BulletPool.initializeFreeList(freeList.buffer, top.buffer);
  // The particle worker's: it writes the ends.
  BulletPool._ends = bindBulletEnds(GpuParticles.bulletEnds);
  return () => {
    BulletPool.reset();
    GpuParticles.reset();
    Layer.reset();
    Time.unbind();
  };
}

/** The last call's row in the entities' ring, its birth and a word list naming its one particle. */
function lastCall() {
  const r = GpuParticles.layerOf(undefined).rings[0];
  const row = (r.header[GPU_RING.CALLS] - 1) & (r.callRows - 1);
  const b = row * GPU_RECIPE_WORDS;
  const words = new Uint32Array(1 << 12);
  words[0] = (row << 12) >>> 0;
  return { r, b, words, birth: r.recipes[b + GPU_RECIPE.BIRTH_F], has: r.recipeBits[b + GPU_RECIPE.FRAME_0_HAS] >>> 16 };
}
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a}, not ${b}`);

test('a preset shot is one particle: a streak with ends, unshaded, its slot, generation and float velocity', { concurrency: false }, () => {
  const restore = setup();
  try {
    const i = BulletPool.spawnPreset(BulletPool.DEFAULT, 100, 50, 10, 600, -300, -1);
    const { r, b, has } = lastCall();
    assert.ok(has & GPU_RECIPE_HAS.STREAK && has & GPU_RECIPE_HAS.ENDS);
    assert.ok(r.recipeBits[b + GPU_RECIPE.EASES] & GPU_FLAG.UNSHADED, 'unshaded by default');
    assert.equal(r.recipes[b + GPU_STREAK.STREAK_F], 100);
    assert.equal(r.recipeBits[b + GPU_STREAK.SLOT], i);
    assert.equal(r.recipeBits[b + GPU_STREAK.GENERATION], BulletComponent.generation[i]);
    near(r.recipes[b + GPU_STREAK.VX_F], 600 * GPU_FRAME_MS / 1000, 1e-4, 'vx a frame');
    near(r.recipes[b + GPU_STREAK.VY_F], -300 * GPU_FRAME_MS / 1000, 1e-4, 'vy a frame');
    const lit = BulletPool.define({ unshaded: false, streakMs: 0 });
    BulletPool.spawnPreset(lit, 0, 0, 0, 100, 0, -1);
    const plain = lastCall();
    assert.equal(plain.r.recipeBits[plain.b + GPU_RECIPE.EASES] & GPU_FLAG.UNSHADED, 0);
    assert.equal(plain.has & GPU_RECIPE_HAS.STREAK, 0, 'streakMs 0: the picture, no streak');
    assert.ok(plain.has & GPU_RECIPE_HAS.FACE, 'facing its flight');
  } finally {
    restore();
  }
});

for (const [language, shader] of Object.entries(SHADERS)) {
  test(`${language}: the head stops where the CPU ended the bullet, the streak drains there and is gone`, { concurrency: false }, () => {
    const restore = setup();
    try {
      const i = BulletPool.spawnPreset(BulletPool.DEFAULT, 100, 50, 10, 600, 0, -1);
      const { r, words, birth } = lastCall();
      const table = BulletPool._ends.table;
      // In flight: no end told yet.
      for (const age of [0, 50, 200]) {
        const at = shader.run(r, words, 0, birth + age, undefined, table);
        assert.ok(at !== null, `drawn at ${age}`);
        near(at.x, 100 + 0.6 * age, 0.5, `head at ${age}`);
        assert.deepEqual([at.y, at.z, at.tailZ], [50, 10, 10], 'at the muzzle\'s height all along');
        near(at.tailX, 100 + 0.6 * Math.max(age - 100, 0), 0.5, `tail at ${age}`);
      }
      // The tick: a hit at x 247.3, 245.5 ms in.
      BulletComponent.x[i] = 247.3;
      BulletPool.despawn(i);
      BulletPool.publishEnds();
      for (const age of [100, 245, 260, 300, 340]) {
        const at = shader.run(r, words, 0, birth + age, undefined, table);
        assert.ok(at !== null, `drawn at ${age}`);
        near(at.x, Math.min(100 + 0.6 * age, 247.3), 0.5, `head at ${age}`);
        near(at.tailX, Math.min(100 + 0.6 * Math.max(age - 100, 0), 247.3), 0.5, `tail at ${age}`);
      }
      assert.equal(shader.run(r, words, 0, birth + 346, undefined, table), null, 'gone once the tail reaches the end');
    } finally {
      restore();
    }
  });

  test(`${language}: a slot shot again hides its last bullet's particle; the new one flies on`, { concurrency: false }, () => {
    const restore = setup();
    try {
      const i = BulletPool.spawnPreset(BulletPool.DEFAULT, 0, 0, 0, 600, 0, -1);
      const first = lastCall();
      // Its end lost (the table lapped): the slot is taken again before the GPU saw it.
      BulletComponent.active[i] = 0;
      BulletPool.returnToPool(i);
      assert.equal(BulletPool.spawnPreset(BulletPool.DEFAULT, 0, 100, 0, 600, 0, -1), i);
      const second = lastCall();
      BulletComponent.x[i] = 30;
      BulletPool.despawn(i);
      const table = BulletPool._ends.table;
      assert.equal(shader.run(first.r, first.words, 0, first.birth + 20, undefined, table), null, 'a newer generation: hidden');
      const at = shader.run(second.r, second.words, 0, second.birth + 20, undefined, table);
      assert.ok(at !== null);
      near(at.x, 12, 0.5, 'the new one, not ended yet at 20 ms');
    } finally {
      restore();
    }
  });
}

test('a ring of as many calls as bullets does not lap: a call whose bullet ended is over, whatever its lifespan said', { concurrency: false }, () => {
  const restore = setup();
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  try {
    const r = GpuParticles.layerOf(undefined).rings[0];
    const overflows = () => Atomics.load(r.header, GPU_RING.OVERFLOW) >>> 0;
    // Shots that hit at the muzzle (the clock stands still here: a streak of 0 drains at once).
    const id = BulletPool.define({ streakMs: 0, lifespan: 10000 });
    for (let k = 0; k < r.callRows * 4; k++) {
      const i = BulletPool.spawnPreset(id, 0, 0, 0, 500, 0, -1);
      BulletPool.despawn(i);
    }
    assert.equal(overflows(), 0);
    assert.deepEqual(warned, []);
    // Bullets still in flight are alive: past the ring, the warning.
    for (let k = 0; k < r.callRows; k++) {
      const i = BulletPool.spawnPreset(id, 0, 0, 0, 500, 0, -1);
      // Its slot handed out again with no end told (flying still, as far as the table knows).
      if (i >= 0) BulletPool.returnToPool(i);
    }
    assert.ok(overflows() > 0, 'calls of bullets not ended are alive');
    assert.equal(warned.length, 1);
  } finally {
    console.warn = warn;
    restore();
  }
});

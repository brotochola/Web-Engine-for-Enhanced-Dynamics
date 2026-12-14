// DX-GPFOLLOW on real code: ParticleEmitter.follow(entity, preset, options) emits a preset from an entity every frame of
// its thread (GpuParticleFollow.tick, which the page's frame and each logic worker's update run), at the rate asked, at
// the entity's place and turn, and ends once the entity's life moves. Where the particles start is read back from the
// ring (GpuParticles.evaluate, the shader's math in JS); a frame of followers allocates nothing
// (tests/helpers/particleFollowDriver.mjs, V8's sampling heap profiler).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Transform } from '../../src/components/transform.js';
import { GpuParticleFollow } from '../../src/core/gpuParticleFollow.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { GPU_RECIPE, GPU_RECIPE_WORDS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { evaluateGpuParticle } from '../reference/gpuParticleEval.mjs';

const N = 8;
const FRAME = 1000 / 60;
const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

function setup() {
  const layers = { trail: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 4096 } };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers }, 1);
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  Time._setSimNow(1000);
  globalThis.rng = seededRandom(9, 'follow');
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  for (let i = 0; i < N; i++) Transform.active[i] = 1;
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  return {
    warned,
    published: (ring = 0) => GpuParticles.stats('trail')[ring].published,
    /** `n` frames of this thread: the clock a frame on, then its followers' tick. */
    frames(n) {
      for (let k = 0; k < n; k++) {
        Time._advanceSimNow(FRAME);
        GpuParticleFollow.tick();
      }
    },
    /** Where particle `slot` of ring 0 is as it is born. */
    bornAt(slot) {
      return GpuParticles.evaluate('trail', 0, slot, (rec, base, now, out, heightScaleY) =>
        evaluateGpuParticle(rec, base, rec[base] + 1e-3, out, heightScaleY));
    },
    restore() {
      console.warn = warn;
      GpuParticleFollow.reset();
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
      Transform.clearArrays();
    },
  };
}

// No speed, no gravity, no spread: a particle stays where it is born, so where it is is where it was emitted.
const still = () => ParticleEmitter.define({ layer: 'trail', lifespan: 5000, gravity: 0, flat: true });

test('follow: the rate a second of sim time, with nothing called after it; a pause emits nothing', { concurrency: false }, () => {
  const s = setup();
  try {
    const P = still();
    const handle = ParticleEmitter.follow(2, P, { rate: 90 });
    assert.ok(handle > 0);
    s.frames(1); // the first frame starts the clock
    s.frames(120); // two seconds
    assert.equal(s.published(), 180);
    for (let k = 0; k < 30; k++) GpuParticleFollow.tick(); // paused: the clock does not move
    assert.equal(s.published(), 180);
    Time._advanceSimNow(5000); // one frame after a long stall emits for at most 250 ms
    GpuParticleFollow.tick();
    assert.equal(s.published(), 180 + 22);
    assert.equal(s.published(1), 0, 'the logic worker\'s ring is not touched');
  } finally {
    s.restore();
  }
});

test('follow: at the entity\'s place each frame, the offset turned with it; turn: false keeps it in the world\'s frame', { concurrency: false }, () => {
  const s = setup();
  try {
    const P = still();
    Transform.x[3] = 100;
    Transform.y[3] = 50;
    Transform.rotC[3] = 0; // facing +y
    Transform.rotS[3] = 1;
    ParticleEmitter.follow(3, P, { rate: 60, offsetX: 10, offsetY: 2 });
    s.frames(2);
    let p = s.bornAt(0);
    assert.ok(Math.abs(p.x - 98) < 1e-3 && Math.abs(p.y - 60) < 1e-3, `turned offset: ${p.x}, ${p.y}`);
    Transform.x[3] = 300; // it moved: the next ones start there
    s.frames(1);
    p = s.bornAt(1);
    assert.ok(Math.abs(p.x - 298) < 1e-3, `${p.x}`);
    GpuParticleFollow.reset();
    const before = s.published();
    ParticleEmitter.follow(3, P, { rate: 60, offsetX: 10, offsetY: 2, turn: false });
    s.frames(2);
    p = s.bornAt(before);
    assert.ok(Math.abs(p.x - 310) < 1e-3 && Math.abs(p.y - 52) < 1e-3, `world offset: ${p.x}, ${p.y}`);
  } finally {
    s.restore();
  }
});

test('follow: a with* chain the game left without its emit does not reach a follower\'s emits', { concurrency: false }, () => {
  const s = setup();
  try {
    ParticleEmitter.follow(4, still(), { rate: 60 });
    s.frames(2);
    const ring = GpuParticles.layerOf('trail').rings[0];
    const last = () => ((ring.header[GPU_RING.CALLS] >>> 0) - 1) & (ring.callRows - 1);
    const look = () => [GPU_RECIPE.SCALE_X, GPU_RECIPE.ALPHA, GPU_RECIPE.EASES].map((w) => ring.recipeBits[last() * GPU_RECIPE_WORDS + w]);
    const plain = look();
    ParticleEmitter.withScaleFactor(3).withAlphaFactor(0.5).withFlip(true, true);
    s.frames(1);
    assert.deepEqual(look(), plain);
  } finally {
    s.restore();
  }
});

test('follow: ends by itself when the entity despawns, and waits while it is not live', { concurrency: false }, () => {
  const s = setup();
  try {
    const P = still();
    Transform.active[4] = 0; // spawning: follow is called from onSpawned, before the entity is live
    const handle = ParticleEmitter.follow(4, P, { rate: 60 });
    s.frames(10);
    assert.equal(s.published(), 0, 'nothing before it is live');
    Transform.active[4] = 1;
    s.frames(10);
    assert.equal(s.published(), 10);
    Transform.endLife(4); // the despawn; the slot may be live again at once, for another entity
    s.frames(10);
    assert.equal(s.published(), 10, 'the next entity in the slot gets no trail');
    assert.equal(GpuParticleFollow.count, 0);
    assert.equal(ParticleEmitter.unfollow(handle), false);
  } finally {
    s.restore();
  }
});

test('unfollow and setFollowRate; a thread that cannot emit is told once; a new scene has no followers', { concurrency: false }, () => {
  const s = setup();
  try {
    const P = still();
    const a = ParticleEmitter.follow(1, P, { rate: 60 });
    const b = ParticleEmitter.follow(5, P, { rate: 60 });
    s.frames(11);
    assert.equal(s.published(), 20);
    assert.equal(ParticleEmitter.setFollowRate(a, 0), true);
    s.frames(10);
    assert.equal(s.published(), 30, 'only b');
    assert.equal(ParticleEmitter.unfollow(b), true);
    assert.equal(ParticleEmitter.unfollow(b), false);
    s.frames(10);
    assert.equal(s.published(), 30);
    assert.equal(ParticleEmitter.setFollowRate(a, 120), true);
    s.frames(10);
    assert.equal(s.published(), 50);
    assert.throws(() => ParticleEmitter.follow(1, 9999), /preset/);
    assert.throws(() => ParticleEmitter.follow(N + 3, P), /not an entity/);
    assert.throws(() => ParticleEmitter.follow(1, P, { rate: -1 }), RangeError);
    assert.throws(() => ParticleEmitter.setFollowRate(a, NaN), RangeError);
    GpuParticles.writerSlot = -1; // the physics worker, say
    assert.equal(ParticleEmitter.follow(1, P), -1);
    assert.equal(ParticleEmitter.follow(1, P), -1);
    assert.equal(s.warned.filter((m) => m.includes('follow')).length, 1);
    GpuParticles.writerSlot = 0;
    // The next scene: other layers, so the followers of the last one are gone.
    const layers = { trail: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 4096 } };
    GpuParticles.initializeFromConfig({ layers }, 1);
    GpuParticles.writerSlot = 0;
    s.frames(10);
    assert.equal(GpuParticleFollow.count, 0);
    assert.equal(s.published(), 0);
  } finally {
    s.restore();
  }
});

test('a frame of 32 followers allocates nothing once optimized', () => {
  const driver = fileURLToPath(new URL('../helpers/particleFollowDriver.mjs', import.meta.url));
  const flags = ['--no-concurrent-recompilation', '--no-maglev'];
  const r = spawnSync(process.execPath, [...flags, driver, '--settle', '20000'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(result.followers, 32);
  assert.ok(result.emitted > 90000, `${result.emitted} particles`);
  const engine = result.top.filter((t) => t.site.includes(' src/'));
  assert.deepEqual(engine, [], `the engine's frames allocate: ${JSON.stringify(engine)}`);
});

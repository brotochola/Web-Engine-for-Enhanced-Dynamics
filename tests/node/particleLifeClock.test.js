// A particle's life in the particle worker, frame by frame, at the dt a screen or a time scale gives: lives are whole
// ms in a Uint16 column, and nothing a game sees may depend on how the frames cut the time.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { createIntegrateRig } from '../bench/particleIntegrateWasmMicrobench.mjs';
import { loadWorker } from '../bench/workerHarness.mjs';

const POOL = 64;

async function setup() {
  const previous = {};
  for (const key of Object.keys(ParticleComponent.ARRAY_SCHEMA)) previous[key] = ParticleComponent[key];
  previous.particleCount = ParticleComponent.particleCount;
  ParticleEmitter.reset();
  const rig = await createIntegrateRig(POOL);
  ParticleComponent.particleCount = POOL;
  const worker = await loadWorker('particleWorker.js', 'particleWorker');
  worker.maxParticles = POOL;
  worker.decalsEnabled = false;
  worker._wasmIntegrate = { ...rig.binding, integrate: rig.kernels['wasm-f32x4'] };
  const active = () => {
    const list = [];
    for (let i = 0; i < POOL; i++) if (ParticleComponent.active[i]) list.push(i);
    return list;
  };
  return {
    worker,
    active,
    /** One worker frame's particle step. */
    step(dt) {
      const list = active();
      rig.binding.indices.set(list);
      worker.activeParticleCount = list.length;
      worker.activeParticleCount = worker.updateParticlePhysics(dt, dt / 16.67);
    },
    restore() {
      ParticleEmitter.reset();
      for (const [key, value] of Object.entries(previous)) ParticleComponent[key] = value;
    },
  };
}

test('a particle lives its lifespan at any frame rate and time scale', { concurrency: false }, async () => {
  const s = await setup();
  try {
    // 60 Hz, 144 Hz, 240 Hz, an uncapped worker, and 60 Hz slowed to a twentieth (Time.scale 0.05).
    for (const dt of [1000 / 60, 1000 / 144, 1000 / 240, 0.4, 1000 / 60 / 20]) {
      ParticleEmitter.emitFlat({ count: 1, x: 0, y: 0, lifespan: 500 });
      let time = 0;
      while (s.active().length > 0 && time < 2000) {
        s.step(dt);
        time += dt;
      }
      assert.ok(Math.abs(time - 500) <= dt + 1, `frames of ${dt.toFixed(2)} ms: it lived ${time.toFixed(1)} of 500 ms`);
    }
  } finally {
    s.restore();
  }
});

test('a hitstop (dt 0) leaves a particle as it was: one touching the floor still bounces after it', { concurrency: false }, async () => {
  const s = await setup();
  try {
    const fly = (hold) => {
      ParticleEmitter.emit({ count: 1, x: 0, y: 0, z: 40, vx: 2, gravity: 0.5, lifespan: 60000, bounces: 2, bounciness: 0.5 });
      const [i] = s.active();
      while (ParticleComponent.z[i] > 0) s.step(16.67);
      for (let f = 0; f < hold; f++) s.step(0);
      for (let f = 0; f < 5; f++) s.step(16.67);
      const seen = { x: ParticleComponent.x[i], z: ParticleComponent.z[i], vz: ParticleComponent.vz[i] };
      ParticleComponent.active[i] = 0;
      ParticleEmitter.returnToPool(i);
      return seen;
    };
    const plain = fly(0);
    assert.ok(plain.z > 0 && plain.x > 0, 'it bounced');
    assert.deepEqual(fly(6), plain);
  } finally {
    s.restore();
  }
});

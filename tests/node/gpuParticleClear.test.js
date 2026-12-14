// DX-GPCLEAR on real code: ParticleEmitter.clear(layer) takes every particle of a layer off every thread's ring, from any
// thread, and leaves what is emitted after it and the other layers alone. What the renderer draws (GpuParticleLayerBatch,
// without a GPU), what the writer counts as alive, and the decals still in the air (GpuDecalStamps).
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GpuParticleLayerBatch } from '../../src/render/gpuParticleBatch.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { GPU_FRAME_MS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { DECAL_MAX_STAMPS } from '../../src/util/wasmMemoryMap.js';
import { GpuDecalStamps } from '../../src/workers/gpuDecalStamps.js';
import { Texture } from '../../src/vendor/pixi.min.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { PX_S2 } from '../helpers/particleUnits.mjs';

globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const SHADERS = {
  gpuParticle: readEngineShader('gpuParticle.wgsl'),
  gpuParticleVert: readEngineShader('gpuParticle.vert.glsl'),
  gpuParticleFrag: readEngineShader('gpuParticle.frag.glsl'),
  gpuParticleFragAdd: readEngineShader('gpuParticle.frag.glsl'),
};
const EVERYWHERE = new Float32Array([-1e9, -1e9, 1e9, 1e9]);
const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** A decal kernel that only counts what it is given. */
function countingWorker() {
  const f64 = new Float64Array(DECAL_MAX_STAMPS * 9);
  const b = { f64, u32: new Uint32Array(f64.buffer), f32: new Float32Array(f64.buffer), maxStamps: DECAL_MAX_STAMPS, count: 0 };
  const decalTextures = { 0: { width: 4, height: 4, wasmByte: 0 } };
  return { _decalWasm: b, decalTextures, stamped: 0, _decalTextureNotInMemory() {}, flushDecalStamps() { this.stamped += b.count; b.count = 0; } };
}

/**
 * Two layers of particles, smoke and gore, each with a ring for the main thread and one for a logic worker; a renderer's
 * batch of each, and the particle worker's stamps.
 */
function setup() {
  const layers = {
    smoke: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 1024 },
    gore: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 1024 },
  };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers }, 1);
  assert.equal(GpuParticles.writers, 2, 'main and one logic worker');
  GpuParticles.writerSlot = 0;
  const shared = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(shared, 0, 1)[0] = 1;
  Time.bind(shared);
  Time._setSimNow(5000);
  globalThis.rng = seededRandom(11, 'gp-clear');
  const batchOf = (name) => new GpuParticleLayerBatch({
    info: GpuParticles.layerOf(name), textures: null, shaders: SHADERS, atlasSource: Texture.WHITE.source,
    lutSource: Texture.WHITE.source, animStartSource: Texture.WHITE.source, blendMode: 'normal',
  });
  const batches = { smoke: batchOf('smoke'), gore: batchOf('gore') };
  const worker = countingWorker();
  const stamps = new GpuDecalStamps(worker);
  stamps.bind(GpuParticles.layers);
  const clock = new Float64Array(1);
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  return {
    batches,
    stamps,
    worker,
    warned,
    /** The particles each ring of `name` draws this frame. */
    drawn(name) {
      Time.readSimNowInto(clock, 0);
      batches[name].update(clock, EVERYWHERE);
      return batches[name].rings.map((draw) => (draw.meshes[0].visible ? draw.geometry.instanceCount : 0));
    },
    /** One particle worker tick `ms` later; what it stamped. */
    tick(ms = GPU_FRAME_MS) {
      Time._advanceSimNow(ms);
      stamps.update();
      const before = worker.stamped;
      worker.flushDecalStamps();
      return worker.stamped - before;
    },
    /** Emit as the thread of ring `slot` does. */
    as(slot, run) {
      const was = GpuParticles.writerSlot;
      GpuParticles.writerSlot = slot;
      try {
        return run();
      } finally {
        GpuParticles.writerSlot = was;
      }
    },
    restore() {
      console.warn = warn;
      batches.smoke.destroy();
      batches.gore.destroy();
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

const smoke = (count, extra = {}) => ParticleEmitter.emit({ layer: 'smoke', count, x: 0, y: 0, lifespan: 60000, ...extra });

test('clear: every thread\'s particles of the layer are gone, asked from a thread that writes no ring', { concurrency: false }, () => {
  const s = setup();
  try {
    s.as(0, () => smoke(30));
    s.as(1, () => { smoke(20); smoke(5); });
    ParticleEmitter.emit({ layer: 'gore', count: 7, x: 0, y: 0, lifespan: 60000 });
    assert.deepEqual(s.drawn('smoke'), [30, 25]);
    assert.deepEqual(s.drawn('gore'), [7, 0]);
    // The physics worker, say: it binds the layers and has no ring.
    assert.equal(s.as(-1, () => ParticleEmitter.clear('smoke')), true);
    assert.deepEqual(s.drawn('smoke'), [0, 0], 'none of either thread\'s');
    assert.deepEqual(s.drawn('gore'), [7, 0], 'another layer keeps its own');
    const ring = GpuParticles.layerOf('smoke').rings[1];
    assert.equal(Atomics.load(ring.header, GPU_RING.CLEARED), 2, 'the mark: the calls that ring had');
  } finally {
    s.restore();
  }
});

test('clear: an emit after it is drawn, the same frame, on the thread that cleared and on another', { concurrency: false }, () => {
  const s = setup();
  try {
    s.as(0, () => smoke(30));
    s.as(1, () => smoke(20));
    s.drawn('smoke');
    s.as(1, () => ParticleEmitter.clear('smoke'));
    s.as(1, () => smoke(4));
    s.as(0, () => smoke(6));
    assert.deepEqual(s.drawn('smoke'), [6, 4]);
    Time._advanceSimNow(1000);
    assert.deepEqual(s.drawn('smoke'), [6, 4], 'and the frames after');
    // A renderer that missed the frames between: it never draws what was cleared.
    ParticleEmitter.clear('smoke');
    smoke(3);
    assert.deepEqual(s.drawn('smoke'), [3, 0]);
  } finally {
    s.restore();
  }
});

test('clear: twice, or with nothing emitted, changes nothing more; a layer with no particles warns once', { concurrency: false }, () => {
  const s = setup();
  try {
    ParticleEmitter.clear('smoke');
    smoke(10);
    assert.deepEqual(s.drawn('smoke'), [10, 0], 'a clear before anything was emitted takes nothing after it');
    ParticleEmitter.clear('smoke');
    ParticleEmitter.clear('smoke');
    assert.deepEqual(s.drawn('smoke'), [0, 0]);
    assert.equal(ParticleEmitter.clear('fog'), false);
    assert.equal(ParticleEmitter.clear('fog'), false);
    assert.equal(ParticleEmitter.clear(), false, 'no particle.maxParticlesPerThread: the entities hold none');
    assert.equal(s.warned.length, 2, 'once for each');
    assert.match(s.warned[0], /"fog" is not a layer of particles/);
  } finally {
    s.restore();
  }
});

test('clear: the writer counts what was cleared as gone, so a ring filled again after it does not say it lost live particles', { concurrency: false }, () => {
  const s = setup();
  try {
    const ring = GpuParticles.layerOf('smoke').rings[0];
    smoke(1, { lifespan: 600000 });
    s.as(1, () => ParticleEmitter.clear('smoke')); // another thread's clear: the writer learns it at its next look
    // Short ones, each gone before the next: only the long one, cleared, could be written over alive.
    for (let k = 0; k < ring.readableCalls + 8; k++) {
      smoke(1, { lifespan: 100 });
      Time._advanceSimNow(200);
    }
    assert.equal(Atomics.load(ring.header, GPU_RING.OVERFLOW), 0);
    assert.deepEqual(s.warned, []);
  } finally {
    s.restore();
  }
});

test('clear: the decals of particles still in the air are not stamped; those emitted after are', { concurrency: false }, () => {
  const s = setup();
  try {
    const gore = (count) => ParticleEmitter.emit({ layer: 'gore', stayOnTheFloor: true, count, x: 0, y: 0, z: 40, gravity: 0.25 * PX_S2, lifespan: 8000 });
    gore(50);
    s.tick(); // the particle worker has read them: their stamps wait for their landing
    assert.equal(s.stamps._waitings[1].count, 50);
    gore(8); // and these it has not read yet
    s.as(1, () => ParticleEmitter.clear('gore'));
    let stamped = 0;
    for (let k = 0; k < 120; k++) stamped += s.tick();
    assert.equal(stamped, 0, 'nothing of the cleared particles lands');
    gore(12);
    for (let k = 0; k < 120; k++) stamped += s.tick();
    assert.equal(stamped, 12);
  } finally {
    s.restore();
  }
});

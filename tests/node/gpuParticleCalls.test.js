import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { Layer } from '../../src/core/layer.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { RingCalls } from '../../src/render/gpuParticleCalls.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { GPU_CALL_PARTICLES, GPU_RING, GPU_WORD_INDEX_BITS } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { PX_S } from '../helpers/particleUnits.mjs';

// The renderer's list of a ring's particles to draw: which calls are in it, in what order, and what of it is sent.

const EVERYWHERE = new Float32Array([-1e9, -1e9, 1e9, 1e9]);
const NEAR_ZERO = new Float32Array([-100, -100, 100, 100]);

/** A call's life is a half float of 16 ms units: this much of a 20 s one is its last digit. */
const END_STEP_MS = 16;

const callOf = (word) => word >>> GPU_WORD_INDEX_BITS;
const indexOf = (word) => word & (GPU_CALL_PARTICLES - 1);

function setup(maxParticles) {
  const layers = { smoke: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: maxParticles } };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(7, 'gpu-calls');
  const ring = GpuParticles.layerOf('smoke').rings[0];
  const reader = new RingCalls(ring);
  const now = new Float64Array(1);
  const sent = new Uint32Array(ring.capacity); // the list as the GPU has it: only what changed is copied
  return {
    ring,
    reader,
    emit: (count, at = {}) => ParticleEmitter.emit({ layer: 'smoke', count, x: 0, y: 0, lifespan: 5000, ...at }),
    /** This frame's list, as [call row, its particles in the list]. */
    frame(view = EVERYWHERE) {
      Time.readSimNowInto(now, 0);
      reader.list(Atomics.load(ring.header, GPU_RING.CALLS) >>> 0, now, view, Atomics.load(ring.header, GPU_RING.EPOCH_GEN) >>> 0);
      const { words, count, changedFrom } = reader;
      assert.ok(changedFrom <= count);
      sent.set(words.subarray(changedFrom, count), changedFrom);
      assert.deepEqual(sent.subarray(0, count), words.subarray(0, count), 'what was not sent again is as it was');
      const runs = [];
      for (let i = 0; i < count; i++) {
        const last = runs.at(-1);
        if (last !== undefined && last[0] === callOf(words[i])) {
          assert.equal(indexOf(words[i]), indexOf(words[i - 1]) + 1, 'a call\'s particles one after the other');
          last[1]++;
        } else {
          runs.push([callOf(words[i]), 1]);
        }
      }
      return runs;
    },
    restore() {
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

test('each particle of a call gets its word: the call\'s row and its index in it', { concurrency: false }, () => {
  const { reader, emit, frame, restore } = setup(1 << 14);
  try {
    emit(3);
    emit(GPU_CALL_PARTICLES + 2); // two rows
    emit(1);
    assert.deepEqual(frame(), [[0, 3], [1, GPU_CALL_PARTICLES], [2, 2], [3, 1]]);
    assert.deepEqual(Array.from(reader.words.subarray(0, 4), indexOf), [0, 1, 2, 0]);
  } finally {
    restore();
  }
});

test('the calls that ended and those out of view are not in the list, wherever they are in the ring', { concurrency: false }, () => {
  const { emit, frame, restore } = setup(1 << 14);
  try {
    assert.deepEqual(frame(), [], 'nothing published');
    emit(100);
    emit(10, { lifespan: 100 });
    emit(20, { x: 5000 });
    emit(30);
    assert.deepEqual(frame(), [[0, 100], [1, 10], [2, 20], [3, 30]]);
    Time._advanceSimNow(200);
    assert.deepEqual(frame(), [[0, 100], [2, 20], [3, 30]], 'one ended between two that live');
    assert.deepEqual(frame(NEAR_ZERO), [[0, 100], [3, 30]], 'the far one is out of view');
    assert.deepEqual(frame(), [[0, 100], [2, 20], [3, 30]], 'and back in it');
    assert.deepEqual(frame(new Float32Array([1000, 1000, 1100, 1100])), []);
    Time._advanceSimNow(5000);
    assert.deepEqual(frame(), []);
  } finally {
    restore();
  }
});

test('a particle moving into view is drawn from its call\'s birth on: the box holds its whole path', { concurrency: false }, () => {
  const { emit, frame, restore } = setup(1 << 14);
  try {
    emit(100, { flat: true, x: -1000, y: 0, vx: 10 * PX_S, vy: 0 }); // 5 s at 10 px a frame: some 3 000 px
    assert.equal(frame(new Float32Array([1500, -50, 1600, 50])).length, 1);
    assert.equal(frame(new Float32Array([2500, -50, 2600, 50])).length, 0);
  } finally {
    restore();
  }
});

test('only what changed in the list is sent: new calls at its end, nothing while it holds', { concurrency: false }, () => {
  const { reader, emit, frame, restore } = setup(1 << 14);
  const sent = () => [reader.changedFrom, reader.count - reader.changedFrom];
  try {
    emit(1000, { lifespan: Infinity });
    emit(50, { lifespan: 100 });
    emit(70);
    frame();
    assert.deepEqual(sent(), [0, 1120]);
    frame();
    assert.deepEqual(sent(), [1120, 0], 'the same list');
    emit(5);
    frame();
    assert.deepEqual(sent(), [1120, 5]);
    Time._advanceSimNow(200);
    frame();
    assert.deepEqual(sent(), [1000, 75], 'from the call that ended on');
  } finally {
    restore();
  }
});

test('more alive in view than the ring holds: the oldest are left out, and counted', { concurrency: false }, () => {
  const { ring, reader, emit, frame, restore } = setup(1 << 10);
  try {
    for (let k = 0; k < 11; k++) emit(100);
    assert.equal(ring.capacity, 1024);
    assert.deepEqual(frame(), [[0, 24], ...Array.from({ length: 10 }, (_, k) => [k + 1, 100])], '76 of the oldest call');
    assert.equal(reader.left, 76);
    assert.equal(indexOf(reader.words[0]), 76);
    emit(100, { x: 5000 });
    frame(NEAR_ZERO);
    assert.equal(reader.left, 76, 'what is out of view takes no room');
  } finally {
    restore();
  }
});

test('calls written over before they were read are left out, and so is an epoch gone by', { concurrency: false }, (t) => {
  t.mock.method(console, 'warn', () => {});
  const { ring, emit, frame, restore } = setup(1 << 10);
  try {
    for (let k = 0; k < 3 * ring.callRows; k++) emit(1);
    const runs = frame();
    assert.equal(runs.length, ring.readableCalls, 'the last calls the writer cannot be on');
    assert.deepEqual(new Set(runs.map(([row]) => row)).size, runs.length);
    Time._advanceSimNow(70000); // past every life and the epoch's minute: the next emit moves it
    emit(5);
    assert.deepEqual(frame().map(([, count]) => count), [5]);
  } finally {
    restore();
  }
});

test('N-658: the writer comes round to calls in view while the list reads them: they are left out, and the count never passes the words', { concurrency: false }, (t) => {
  t.mock.method(console, 'warn', () => {});
  const { ring, reader, emit, frame, restore } = setup(1 << 10);
  try {
    const alive = ring.readableCalls; // as many calls of one particle as the writer is never on
    for (let k = 0; k < alive; k++) emit(1);
    assert.equal(frame().length, alive);
    // Between the two reads of each call's count (_look's, then _list's), the writer goes to the ring's end and on: 100
    // particles on row 0, which the list read as call 0 of one particle.
    const firstList = reader._list;
    reader._list = function (n) {
      delete reader._list;
      while ((Atomics.load(ring.header, GPU_RING.CALLS) >>> 0) < ring.callRows) emit(1);
      emit(100);
      firstList.call(this, n);
      assert.ok(this.count <= this.words.length, `the list counted ${this.count} particles; its words hold ${this.words.length}`);
    };
    const runs = frame();
    // The writer may be on the rows of the calls more than readableCalls behind its count: those are left out.
    const oldest = (Atomics.load(ring.header, GPU_RING.CALLS) >>> 0) - ring.readableCalls;
    assert.ok(oldest > 0);
    assert.deepEqual(runs, Array.from({ length: alive - oldest }, (_, k) => [oldest + k, 1]));
    assert.equal(reader.changedFrom, 0, 'and the list is sent whole');
    const next = frame();
    assert.equal(reader.count, reader.words.length);
    assert.deepEqual(next.at(-1), [0, 100], 'the next frame has the call on row 0');
  } finally {
    restore();
  }
});

test('any run of calls, ends, views and frames gives the list that reading every call gives', { concurrency: false }, (t) => {
  t.mock.method(console, 'warn', () => {});
  const { ring, emit, frame, restore } = setup(1 << 12);
  const random = seededRandom(11, 'gpu-calls-fuzz');
  const calls = []; // what was emitted: row, count, when it ends, where
  try {
    for (let f = 0; f < 2000; f++) {
      for (let k = Math.floor(random() * 4); k > 0; k--) {
        const count = 1 + Math.floor(random() * 12);
        const lifespan = random() < 0.02 ? 20000 : 50 + random() * 900;
        const x = random() < 0.5 ? 0 : 5000;
        emit(count, { lifespan, x });
        calls.push({ row: (calls.length) & (ring.callRows - 1), count, end: Time.simNowMs + lifespan, x });
      }
      if (random() < 0.7) Time._advanceSimNow(random() * 40);
      if (random() < 0.3) continue; // a frame the renderer misses
      const near = random() < 0.5;
      const runs = frame(near ? NEAR_ZERO : EVERYWHERE);
      const expected = calls.filter((call) => call.end > Time.simNowMs + END_STEP_MS && (!near || call.x === 0));
      const soon = calls.filter((call) => Math.abs(call.end - Time.simNowMs) <= END_STEP_MS && (!near || call.x === 0));
      const rows = new Set(soon.map((call) => call.row)); // within a step of their end: either is right
      assert.deepEqual(runs.filter(([row]) => !rows.has(row)), expected.map((call) => [call.row, call.count]), `frame ${f}`);
    }
  } finally {
    restore();
  }
});

test('a call with no life is not in the list once its millisecond is over; one that never ends stays in it', { concurrency: false }, () => {
  const { emit, frame, restore } = setup(1 << 14);
  try {
    for (const lifespan of [0, -5, NaN]) emit(10, { lifespan });
    emit(3, { lifespan: 70000 }); // row 3
    emit(2, { lifespan: Infinity }); // row 4
    Time._advanceSimNow(2);
    assert.deepEqual(frame(), [[3, 3], [4, 2]], 'only the calls with a life');
    Time._advanceSimNow(69000);
    assert.deepEqual(frame(), [[3, 3], [4, 2]], 'a life of 70 000 ms is listed at 69 s');
    Time._advanceSimNow(2000);
    assert.deepEqual(frame(), [[4, 2]], 'and over by 71 s');
    Time._advanceSimNow(1e9);
    assert.deepEqual(frame(), [[4, 2]], 'an endless one is listed for good');
  } finally {
    restore();
  }
});

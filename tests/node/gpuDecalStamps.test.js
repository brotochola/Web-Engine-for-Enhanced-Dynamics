// The decals GPU particles with stayOnTheFloor leave (src/workers/gpuDecalStamps.js, src/workers/waitingStamps.js): each
// stamped once, as its particle looks when it lands (tests/reference/gpuParticleEval.mjs, what the shaders draw), on
// the frame it lands, the sooner landing first; what a burst, a pause, a ring written over and a clock set back do to
// them; and the particle worker's own tiles.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND, PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { createDecalMemory } from '../../src/util/decalMemory.js';
import {
  GPU_CALL, GPU_CALL_WORDS, GPU_FLAG, GPU_FRAME_MS, GPU_REC, GPU_RECIPE, GPU_RECIPE_HAS, GPU_RECIPE_WORDS, GPU_RECORD_FLOATS, GPU_RING,
  GPU_STAMP_HOLD_FRAMES,
} from '../../src/util/gpuParticleLayout.js';
import { gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import { seededRandom } from '../../src/util/utils.js';
import { DECAL_MAX_STAMPS } from '../../src/util/wasmMemoryMap.js';
import { GpuDecalStamps } from '../../src/workers/gpuDecalStamps.js';
import { STAMP_TICK_MS } from '../../src/workers/waitingStamps.js';
import { bloodTexture } from '../bench/decalStampWasmMicrobench.mjs';
import { initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { evaluateGpuParticle, floorWalk } from '../reference/gpuParticleEval.mjs';
import { DEG, DEG_MS, PX_S, PX_S2 } from '../helpers/particleUnits.mjs';

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
const TEXTURES = 64;

/** The particle worker as the stamps use it: a decal kernel that keeps its records, and TEXTURES textures, `id` px wide. */
function recordingWorker() {
  const f64 = new Float64Array(DECAL_MAX_STAMPS * 9);
  const b = { f64, u32: new Uint32Array(f64.buffer), f32: new Float32Array(f64.buffer), maxStamps: DECAL_MAX_STAMPS, count: 0 };
  const decalTextures = {};
  for (let id = 0; id < TEXTURES; id++) decalTextures[id] = { width: id, height: 8, wasmByte: id * 1024 };
  return {
    _decalWasm: b,
    decalTextures,
    stamps: [],
    missing: [],
    _decalTextureNotInMemory(id) { this.missing.push(id); },
    flushDecalStamps() {
      for (let k = 0; k < b.count; k++) {
        const [x, y, scaleX, scaleY, alpha] = f64.subarray(k * 9, k * 9 + 5);
        const [tint, multiply, byte, textureId] = b.u32.subarray(k * 18 + 10, k * 18 + 14);
        assert.equal(byte, textureId * 1024);
        this.stamps.push({ x, y, scaleX, scaleY, alpha, tint, multiply, textureId, rotC: b.f32[k * 18 + 15], rotS: b.f32[k * 18 + 16] });
      }
      b.count = 0;
    },
  };
}

/** A scene whose main thread ring holds `capacity` particles, its clock at `now`, and the stamps of a worker over it. */
function setup({ capacity = 4096, now = 5000 } = {}) {
  const layers = { gore: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: capacity } };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig({ layers });
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  Time._setSimNow(now);
  globalThis.rng = seededRandom(4, 'stamps');
  const worker = recordingWorker();
  const stamps = new GpuDecalStamps(worker);
  stamps.bind(GpuParticles.layers);
  return {
    worker,
    stamps,
    ring: GpuParticles.layerOf('gore').rings[0],
    /** One tick of the particle worker `ms` of sim time later; what it stamped. */
    tick(ms = GPU_FRAME_MS) {
      Time._advanceSimNow(ms);
      const from = worker.stamps.length;
      const n = stamps.update();
      worker.flushDecalStamps();
      assert.equal(worker.stamps.length - from, n, 'what it says it stamped');
      return worker.stamps.slice(from);
    },
    restore() {
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

/** Run `body` on a scene of its own, put back as it was after. */
const scene = (options, body) => {
  const s = setup(options);
  const warn = console.warn;
  console.warn = () => {}; // rings written over and textures no atlas names: the cases' own
  try {
    body(s);
  } finally {
    console.warn = warn;
    s.restore();
  }
};

const between = (a, b) => a + (b - a) * rng();
const whole = (a, b) => Math.floor(between(a, b + 1));
const emit = (cfg) => ParticleEmitter.emit({ layer: 'gore', stayOnTheFloor: true, x: 0, y: 0, z: 20, gravity: 0.25 * PX_S2, lifespan: 8000, ...cfg });

/** The last call's particles cycle through these texture ids (there is no atlas here to name them). */
function setFrames(ring, ids) {
  const b = ((ring.header[GPU_RING.CALLS] - 1) & (ring.callRows - 1)) * GPU_RECIPE_WORDS;
  const bits = ring.recipeBits;
  const id = (f) => ids[f] ?? 0;
  bits[b + GPU_RECIPE.FRAME_0_HAS] = ((bits[b + GPU_RECIPE.FRAME_0_HAS] >>> 16) | (ids.length > 1 ? GPU_RECIPE_HAS.FRAMES : 0)) << 16 | id(0);
  bits[b + GPU_RECIPE.EASES] = (bits[b + GPU_RECIPE.EASES] & ~GPU_FLAG.FRAMES_MASK) | ((ids.length - 1) << GPU_FLAG.FRAMES_SHIFT);
  bits[b + GPU_RECIPE.FRAME_1] = id(1);
  bits[b + GPU_RECIPE.FRAMES_23] = id(2) | (id(3) << 16);
  bits[b + GPU_RECIPE.FRAMES_45] = id(4) | (id(5) << 16);
  bits[b + GPU_RECIPE.FRAMES_67] = id(6) | (id(7) << 16);
}

/**
 * The stamps every particle in the ring should leave, in the order they should come: by the half frame they land on,
 * those of one in the order they were emitted. `due` is when each lands, sim ms.
 */
function expectedStamps(ring) {
  const all = [];
  const rec = new Float32Array(GPU_RECORD_FLOATS);
  const bits = new Uint32Array(rec.buffer);
  const calls = ring.header[GPU_RING.CALLS];
  for (let call = Math.max(0, calls - ring.callRows); call < calls; call++) {
    const row = call & (ring.callRows - 1);
    for (let i = 0; i < ring.callBits[row * GPU_CALL_WORDS + GPU_CALL.COUNT]; i++) {
      gpuParticleRecords(ring, row, i, 1, rec, bits, 0);
      const walk = floorWalk(1e7, rec[GPU_REC.Z0], rec[GPU_REC.VZ], rec[GPU_REC.GRAVITY], rec[GPU_REC.DRAG], bits[GPU_REC.FLOOR_T]);
      const age = (1e7 - walk.rest + 1) * GPU_FRAME_MS;
      const at = evaluateGpuParticle(rec, 0, rec[GPU_REC.BIRTH] + age + 1e-3, {});
      if (!at.alive) continue;
      const eases = bits[GPU_REC.EASES_T];
      all.push({
        due: ring.epoch[0] + rec[GPU_REC.BIRTH] + age,
        x: at.x, y: at.groundY,
        scaleX: eases & GPU_FLAG.FLIP_X ? -at.scaleX : at.scaleX, scaleY: eases & GPU_FLAG.FLIP_Y ? -at.scaleY : at.scaleY,
        alpha: Math.min(at.alpha, 1), tint: at.tint, textureId: at.textureId, rotC: Math.cos(at.rotation), rotS: Math.sin(at.rotation),
      });
    }
  }
  return all.sort((a, b) => Math.ceil(a.due / STAMP_TICK_MS) - Math.ceil(b.due / STAMP_TICK_MS));
}

const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a}, not ${b}`);

function assertStamp(stamp, expected, what) {
  for (const key of ['x', 'y']) near(stamp[key], expected[key], 1e-3, `${what}: ${key}`);
  for (const key of ['scaleX', 'scaleY', 'alpha']) near(stamp[key], expected[key], 1e-6, `${what}: ${key}`);
  for (const key of ['rotC', 'rotS']) near(stamp[key], expected[key], 1e-4, `${what}: ${key}`);
  assert.equal(stamp.tint, expected.tint, `${what}: tint`);
  assert.equal(stamp.textureId, expected.textureId, `${what}: texture`);
  assert.equal(stamp.multiply, 0);
}

test('every particle that stays leaves one stamp, as it looks when it lands, on its frame; the sooner landing first', { concurrency: false }, () => {
  scene({}, ({ ring, tick, worker }) => {
    const ease = () => whole(0, PARTICLE_EASE.BOUNCE_OUT);
    const over = (a, b) => ({ from: { min: a, max: b }, to: { min: a, max: b }, ease: ease() });
    const came = [];
    const run = (ms) => {
      const before = Time.simNowMs;
      for (const stamp of tick(ms)) came.push({ stamp, before, now: Time.simNowMs });
    };
    for (let k = 0; k < 150; k++) {
      if (k % 3 === 0) run(between(6, 27));
      emit({
        count: whole(1, 12),
        x: { min: 2000, max: 2900 }, y: { min: 100, max: 900 }, vx: { min: -5 * PX_S, max: 5 * PX_S }, vy: { min: -5 * PX_S, max: 5 * PX_S },
        z: { min: 1, max: 60 }, vz: { min: -2 * PX_S, max: 6 * PX_S }, gravity: between(0.15, 0.6) * PX_S2, drag: k % 3 === 0 ? { min: 0, max: 3 } : 0,
        lifespan: { min: 1000, max: 6000 }, delay: k % 4 === 0 ? { min: 0, max: 300 } : 0,
        bounces: { min: 0, max: 3 }, bounciness: { min: 0.1, max: 0.7 }, bounceFriction: 0.6,
        scaleX: over(0.2, 2), scaleY: k % 2 ? over(0.2, 2) : { min: 0.5, max: 1 }, alpha: k % 2 ? over(0.2, 1.2) : 1,
        tint: k % 3 ? { from: { min: 0xff2010, max: 0x802010 }, to: 0x102030, ease: ease() } : { min: 0xff0000, max: 0x400000 },
        rotation: k % 2 ? { min: 0, max: 360 * DEG } : undefined, angularVelocity: k % 2 ? over(-0.5 * DEG_MS, 0.5 * DEG_MS) : undefined,
        flipX: k % 5 === 0, flipY: k % 7 === 0,
      });
      setFrames(ring, Array.from({ length: whole(1, 8) }, () => whole(1, TEXTURES - 1)));
    }
    // Those that leave none, at x 0: gone at the floor, resting or fading there, flat, or dead in the air.
    for (const cfg of [{ despawnOnGroundContact: true }, { stayOnTheFloor: false }, { stayOnTheFloor: false, fadeOnTheFloor: 300 }, { flat: true, vy: 1 * PX_S }, { z: 300, lifespan: 300 }]) {
      emit({ count: 20, ...cfg });
    }
    for (let frame = 0; frame < 420; frame++) run(between(6, 27));
    const expected = expectedStamps(ring).filter((s) => s.x > 1000);
    assert.equal(came.length, expected.length, 'all of them, once');
    assert.ok(came.length > 700);
    const kinds = { upright: 0, flipped: 0, seethrough: 0 };
    came.forEach(({ stamp, before, now }, k) => {
      assertStamp(stamp, expected[k], `stamp ${k}`);
      const { due } = expected[k];
      assert.ok(now >= due - 1e-6, `stamp ${k} ${due - now} ms before it lands`);
      assert.ok(before < due + STAMP_TICK_MS, `stamp ${k} came a frame late`);
      if (stamp.rotC === 1 && stamp.rotS === 0) kinds.upright++;
      if (stamp.scaleX < 0 || stamp.scaleY < 0) kinds.flipped++;
      if (stamp.alpha < 0.9) kinds.seethrough++;
    });
    for (const [kind, n] of Object.entries(kinds)) assert.ok(n > 100, `${kind}: only ${n}`);
    assert.deepEqual(worker.missing, []);
  });
});

test('a burst is drawn over the next ticks, ahead of its landings, and none is lost; one that lands at once is stamped at its turn', { concurrency: false }, () => {
  scene({ capacity: 65536 }, ({ ring, tick, stamps }) => {
    const PEOPLE = 1000;
    for (let p = 0; p < PEOPLE; p++) emit({ count: 40, x: 1000 + p, z: { min: 20, max: 60 }, vz: { min: 0, max: 4 * PX_S } });
    const expected = expectedStamps(ring);
    assert.equal(expected.length, PEOPLE * 40);
    let drawn = 0;
    let ticks = 0;
    while (stamps._waitings[0].count > drawn || ticks === 0) {
      drawn = stamps._waitings[0].count;
      assert.equal(tick().length, 0, 'none lands while they are drawn');
      ticks++;
      assert.ok(stamps._waitings[0].count - drawn <= 5000, 'an eighth of them a tick');
    }
    assert.equal(drawn, expected.length);
    assert.equal(ticks - 1, 8);
    let k = 0;
    for (let frame = 0; frame < 120; frame++) for (const stamp of tick()) assertStamp(stamp, expected[k], `stamp ${k++}`);
    assert.equal(k, expected.length);
    assert.equal(stamps._waitings[0].count, 0);

    // On the floor at birth: those of a tick's turn all come with it.
    emit({ count: 4000, z: 0, gravity: 1 * PX_S2, x: 7 });
    emit({ count: 4000, z: 0, gravity: 1 * PX_S2, x: 8 });
    const came = [];
    for (let frame = 0; frame < 12; frame++) came.push(tick().length);
    assert.equal(came.reduce((a, b) => a + b), 8000);
    assert.ok(Math.max(...came) <= 2048);
  });
});

test('landings follow the sim clock: none while it stands still, at its pace when it is slow', { concurrency: false }, () => {
  scene({}, ({ tick }) => {
    emit({ count: 10, z: 20, gravity: 0.4 * PX_S2 }); // ten frames down and one more
    let frames = 0;
    for (; frames < 5; frames++) assert.equal(tick().length, 0);
    for (let k = 0; k < 100; k++) assert.equal(tick(0).length, 0, 'paused');
    let slow = 0;
    while (tick(GPU_FRAME_MS / 4).length === 0) slow++;
    near(frames + slow / 4, 11, 1, 'frames of sim time to land');
  });
});

test('a landing past the wheel\'s turn waits for its time, with the ones that are near', { concurrency: false }, () => {
  scene({}, ({ ring, tick, stamps }) => {
    emit({ count: 600, x: 3, z: { min: 40, max: 70 }, vz: -0.05 * PX_S, gravity: 0, lifespan: 60000 }); // 13 to 24 s down
    emit({ count: 5, x: 5, z: 30 });
    const expected = expectedStamps(ring);
    assert.equal(expected.length, 605);
    assert.ok(expected[604].due - 5000 > 20000);
    let k = 0;
    for (let frame = 0; frame < 2000; frame++) {
      for (const stamp of tick()) {
        assertStamp(stamp, expected[k], `stamp ${k}`);
        near(Time.simNowMs - GPU_FRAME_MS, expected[k].due, GPU_FRAME_MS, `stamp ${k} on time`);
        k++;
      }
    }
    assert.equal(k, 605);
    assert.equal(stamps._waitings[0].count, 0);
  });
});

test('a worker that comes back after everything landed stamps it all at once, on an epoch that moved too', { concurrency: false }, () => {
  scene({}, ({ ring, tick }) => {
    emit({ count: 300, x: { min: 1, max: 300 }, lifespan: 2000 });
    const expected = expectedStamps(ring);
    Time._advanceSimNow(120000);
    emit({ count: 1, x: 500 }); // the ring was quiet for a minute: its epoch moves to now
    assert.equal(ring.epoch[0], 125000);
    const stamped = tick(0);
    assert.equal(stamped.length, 300);
    stamped.sort((a, b) => a.x - b.x);
    expected.sort((a, b) => a.x - b.x).forEach((s, k) => assertStamp(stamped[k], s, `stamp ${k}`));
    let last = 0;
    for (let frame = 0; frame < 60; frame++) last += tick().length;
    assert.equal(last, 1);
  });
});

test('what the writer wrote over before it was read is left out, and the rest is whole', { concurrency: false }, () => {
  scene({ capacity: 256 }, ({ ring, tick }) => {
    tick();
    for (let k = 0; k < 1000; k++) emit({ count: 1, x: 1 + k, z: 20 });
    const stamped = [];
    for (let frame = 0; frame < 60; frame++) stamped.push(...tick());
    assert.ok(stamped.length >= 250 && stamped.length <= ring.callRows, `${stamped.length} of the ring's 256`);
    stamped.forEach((s, k) => assert.equal(s.x, 1000 - stamped.length + 1 + k));
  });
});

test('a clock set back drops what waited: its particles are not on the screen any more', { concurrency: false }, () => {
  scene({ now: 50000 }, ({ tick, stamps }) => {
    emit({ count: 700, z: 60, gravity: 0.1 * PX_S2 });
    for (let frame = 0; frame < 3; frame++) tick();
    assert.equal(stamps._waitings[0].count, 700);
    Time._setSimNow(2000);
    tick();
    assert.equal(stamps._waitings[0].count, 0);
    emit({ count: 3, x: 4, z: 20, gravity: 0.4 * PX_S2 });
    let after = 0;
    for (let frame = 0; frame < 30; frame++) after += tick().length;
    assert.equal(after, 3, 'and it goes on from there');
  });
});

test('several bursts use the pages of the first', { concurrency: false }, () => {
  scene({ capacity: 32768 }, ({ tick, stamps }) => {
    const pages = [];
    for (let burst = 0; burst < 4; burst++) {
      for (let k = 0; k < 300; k++) emit({ count: 50, z: { min: 20, max: 60 }, vz: { min: 0, max: 4 * PX_S } });
      let stamped = 0;
      for (let frame = 0; frame < 120; frame++) stamped += tick().length;
      assert.equal(stamped, 15000);
      pages.push(stamps._waitings[0]._pageFloats.length);
    }
    assert.ok(pages[3] <= pages[0] + 8, `pages after each: ${pages}`);
  });
});

test('a texture without pixels is skipped, named to the worker; one that is no decal, silently', { concurrency: false }, () => {
  scene({}, ({ ring, tick, worker }) => {
    worker.decalTextures[9].wasmByte = -1;
    for (const id of [9, TEXTURES + 5, 3]) {
      emit({ count: 1, z: 5 });
      setFrames(ring, [id]);
    }
    const stamped = [];
    for (let frame = 0; frame < 30; frame++) stamped.push(...tick());
    assert.deepEqual(stamped.map((s) => s.textureId), [3]);
    assert.deepEqual(worker.missing, [9]);
  });
});

test('the particle worker\'s tick stamps them into the tiles, exactly as the same stamps of its own', { concurrency: false }, async () => {
  const TILE = 256;
  const textures = { 0: bloodTexture() };
  const tiles = async () => {
    const m = createDecalMemory({ totalTiles: 16, tilePixelSize: TILE, textures });
    const worker = await loadWorker('particleWorker.js', 'particleWorker');
    const clockData = new SharedArrayBuffer(CLOCK_BYTES);
    new Float32Array(clockData, 0, 1)[0] = 1;
    await initWorker(worker, {
      config: { worldWidth: 1024, worldHeight: 1024, particle: { decals: true, decalsTileSize: TILE, decalsResolution: 1, decalsTilePixelSize: TILE } },
      globalEntityCount: 16,
      buffers: { decalsTilesRGBA: m.buffer, clockData },
      extra: {
        gpuParticles: GpuParticles.getSerializableData(),
        decals: {
          enabled: true, tileSize: TILE, tilePixelSize: TILE, resolution: 1, tilesX: 4, tilesY: 4, totalTiles: 16, tilesRGBA: m.buffer,
          tilesDirty: new SharedArrayBuffer(16), tilesRect: new SharedArrayBuffer(64), stampRing: null, textures, memory: m.memory, memoryLayout: m.layout,
        },
      },
    });
    return { worker, pixels: new Uint8Array(m.buffer, 0, m.layout.tileBytes) };
  };
  const { restore } = setup();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const gpu = await tiles();
    GpuParticles.writerSlot = 0;
    Time._setSimNow(1000);
    const ring = GpuParticles.layerOf('gore').rings[0];
    emit({
      count: 300, x: { min: 100, max: 900 }, y: { min: 100, max: 900 }, vx: { min: -2 * PX_S, max: 2 * PX_S }, scale: { min: 0.4, max: 1.5 },
      alpha: { min: 0.4, max: 1.1 }, tint: { min: 0xff0000, max: 0x300000 }, rotation: { min: 0, max: 360 * DEG }, flipX: true,
    });
    const expected = expectedStamps(ring);
    let stamped = 0;
    for (let frame = 0; frame < 40; frame++) {
      Time._advanceSimNow(GPU_FRAME_MS);
      gpu.worker.update(GPU_FRAME_MS, 1);
      stamped += gpu.worker.particlesStampedThisFrame;
    }
    assert.equal(stamped, 300);
    assert.ok(gpu.worker.decalsTilesDirty.includes(1));
    const own = await tiles();
    const f = Math.fround;
    for (const s of expected) {
      own.worker.stampParticleToTile(f(s.x), f(s.y), s.tint, f(s.scaleX), f(s.scaleY), 0, f(s.alpha), 0, s.rotC, s.rotS);
    }
    own.worker.flushDecalStamps();
    assert.ok(own.pixels.some((v) => v !== 0));
    assert.ok(Buffer.from(own.pixels).equals(Buffer.from(gpu.pixels)), 'the same tiles, to the byte');
  } finally {
    console.warn = warn;
    restore();
  }
});

test('with particle.decals off nothing is stamped and nothing throws, and a particle that stays still ends at its landing', { concurrency: false }, async () => {
  const { restore, ring } = setup();
  const warn = console.warn;
  console.warn = () => {};
  try {
    // A worker of its own: the one loadWorker gives is the one the tests above bound to a decal kernel.
    const loaded = await loadWorker('particleWorker.js', 'particleWorker');
    const worker = new loaded.constructor(globalThis.self);
    const clockData = new SharedArrayBuffer(CLOCK_BYTES);
    new Float32Array(clockData, 0, 1)[0] = 1;
    await initWorker(worker, {
      config: { worldWidth: 1024, worldHeight: 1024, particle: { decals: false } },
      globalEntityCount: 16,
      buffers: { clockData },
      extra: { gpuParticles: GpuParticles.getSerializableData() },
    });
    GpuParticles.writerSlot = 0;
    Time._setSimNow(1000);
    // They fall 40 px in some 22 frames and stay where they land, in a scene that keeps no floor to stamp them into.
    emit({ count: 50, x: { min: 100, max: 900 }, y: 300, z: 40, gravity: 0.2 * PX_S2, lifespan: 60000 });
    const landing = (1e7 - floorWalk(1e7, 40, 0, 0.2, 0, ring.recipeBits[GPU_RECIPE.FLOOR]).rest + 1) * GPU_FRAME_MS;
    let stamped = 0;
    for (let frame = 0; frame < 90; frame++) {
      Time._advanceSimNow(GPU_FRAME_MS);
      worker.update(GPU_FRAME_MS, 1);
      stamped += worker.particlesStampedThisFrame;
    }
    assert.equal(stamped, 0, 'no stamps');
    assert.equal(worker._gpuDecalStamps.update(), 0);
    assert.ok(worker._gpuDecalStamps._waitings.every((w) => w.count === 0), 'and none waiting for its landing');

    // The particle still ends where it lands: drawn still for the frames the stamp would take, then gone.
    const rec = new Float32Array(GPU_RECORD_FLOATS);
    gpuParticleRecords(ring, 0, 0, 1, rec, new Uint32Array(rec.buffer), 0);
    const born = rec[GPU_REC.BIRTH];
    assert.equal(evaluateGpuParticle(rec, 0, born + landing + (GPU_STAMP_HOLD_FRAMES - 1) * GPU_FRAME_MS, {}).alive, true, 'drawn as it landed');
    assert.equal(evaluateGpuParticle(rec, 0, born + landing + (GPU_STAMP_HOLD_FRAMES + 1) * GPU_FRAME_MS, {}).alive, false, 'then gone');
    const end = ring.calls[GPU_CALL.END_F] - born;
    assert.ok(end >= landing && end < landing + 2000, `the call ends at ${end} ms, its particles land at ${landing} ms, not at their life of 60 000 ms`);
  } finally {
    console.warn = warn;
    restore();
  }
});

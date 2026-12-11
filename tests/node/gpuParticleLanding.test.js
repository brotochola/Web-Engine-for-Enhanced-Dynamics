// The floor of heighted GPU particles (emitGpu's bounces, bounciness, bounceFriction, stayOnTheFloor,
// despawnOnGroundContact, fadeOnTheFloor). The CPU steps a particle to its landing (wasm/particleIntegrate.c); the vertex
// shaders find it in closed form from its numbers. Held together here, each against the next: the CPU's kernel, the JS
// reference (tests/reference/gpuParticleEval.mjs), the two shaders' own functions (tests/helpers/gpuParticleShaderRun.mjs;
// their whole main is gpuParticleRecord.test.js's), and the landings the decals are stamped by
// (src/util/gpuParticleLanding.js).
import test from 'node:test';
import assert from 'node:assert/strict';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND, PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { GPU_LANDING, GPU_LANDING_FIELDS, gpuParticleLandings } from '../../src/util/gpuParticleLanding.js';
import {
  GPU_CALL, GPU_CALL_WORDS, GPU_FLIGHT, GPU_FLOOR, GPU_FRAME_MS, GPU_REC, GPU_RECORD_FLOATS, GPU_RING, GPU_STAMP_HOLD_FRAMES,
} from '../../src/util/gpuParticleLayout.js';
import { gpuParticleRecords } from '../../src/util/gpuParticleRecord.js';
import { seededRandom } from '../../src/util/utils.js';
import { integrateParticlesWasm } from '../../src/workers/particleIntegrateClient.js';
import { createIntegrateRig } from '../bench/particleIntegrateWasmMicrobench.mjs';
import { particleShader } from '../helpers/gpuParticleShaderRun.mjs';
import { evaluateGpuParticle, floorWalk, flightFrames, gpuTravel } from '../reference/gpuParticleEval.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };

/** A scene with one GPU layer whose main thread ring holds `capacity` particles, the clock bound. */
function setup(capacity = 4096) {
  const layers = { gore: { kind: LAYER_KIND.GPU_PARTICLES, maxParticles: capacity, gpuRings: { main: 1, logic: 0, particle: 0 } } };
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_INS);
  GpuParticles.initializeFromConfig(layers, 1);
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(2612, 'landing');
  return () => {
    GpuParticles.reset();
    Layer.reset();
    Time.unbind();
  };
}

const ring = () => GpuParticles.layerOf('gore').rings[0];
/** The numbers of every particle emitted so far (GPU_REC), in their order. */
function drawnRecords() {
  const r = ring();
  const records = new Float32Array(r.header[GPU_RING.PUBLISHED] * GPU_RECORD_FLOATS);
  const recordBits = new Uint32Array(records.buffer);
  for (let call = 0; call < r.header[GPU_RING.CALLS]; call++) {
    const first = r.callBits[call * GPU_CALL_WORDS + GPU_CALL.FIRST];
    const count = r.callBits[call * GPU_CALL_WORDS + GPU_CALL.COUNT];
    for (let i = 0; i < count; i++) gpuParticleRecords(r, call, i, 1, records, recordBits, (first + i) * GPU_RECORD_FLOATS);
  }
  return { records, recordBits };
}
/** The same, of the last one alone. */
const lastRecord = () => drawnRecords().records.slice(-GPU_RECORD_FLOATS);
const emit = (cfg) => ParticleEmitter.emitGpu({ layer: 'gore', heighted: true, x: 0, y: 0, lifespan: 60000, ...cfg });
const between = (a, b) => a + (b - a) * rng();
const whole = (a, b) => Math.floor(between(a, b + 1));
/** A floor word, its shares in hundredths. */
const floorWord = ({ bounces = 0, up = 0, along = 0, fade = 0, stay = false, despawn = false }) =>
  (fade | (bounces << GPU_FLOOR.BOUNCES_SHIFT) | (along << GPU_FLOOR.FRICTION_SHIFT) | (up << GPU_FLOOR.BOUNCINESS_SHIFT) |
    (stay ? GPU_FLOOR.STAY : 0) | (despawn ? GPU_FLOOR.DESPAWN : 0)) >>> 0;

// --------------------------------------------------------------------------------------------------------------------
// The word
// --------------------------------------------------------------------------------------------------------------------

test('emitGpu packs the floor\'s keys into a word, and each particle has them', { concurrency: false }, () => {
  const restore = setup();
  const word = (cfg) => {
    emit({ count: 1, z: 10, ...cfg });
    return new Uint32Array(lastRecord().buffer)[GPU_REC.FLOOR_T];
  };
  try {
    assert.equal(word({}), 0, 'none of them: it rests, and the word is 0');
    for (const cfg of [
      { bounces: 1, bounciness: 0.3, bounceFriction: 0.45 },
      { bounces: 15, bounciness: 1, bounceFriction: 1 },
      { bounces: 3, bounciness: 0, bounceFriction: 0, stayOnTheFloor: true },
      { bounces: 2, bounciness: 0.07, bounceFriction: 0.99, despawnOnGroundContact: true },
      { fadeOnTheFloor: 16 }, { fadeOnTheFloor: 304 }, { fadeOnTheFloor: 65520, stayOnTheFloor: true, despawnOnGroundContact: true },
    ]) {
      const bits = word(cfg);
      assert.equal(bits, floorWord({
        bounces: cfg.bounces,
        up: Math.round((cfg.bounciness ?? 0) * 100),
        along: Math.round((cfg.bounceFriction ?? 0) * 100),
        fade: (cfg.fadeOnTheFloor ?? 0) / GPU_FLOOR.FADE_MS,
        stay: cfg.stayOnTheFloor,
        despawn: cfg.despawnOnGroundContact,
      }), JSON.stringify(cfg));
    }
    assert.equal(word({ bounces: 2 }), floorWord({ bounces: 2, up: 50, along: 70 }), "emit's defaults");
    assert.equal(word({ bounces: 300, bounciness: 4, bounceFriction: -1 }), floorWord({ bounces: 15, up: 100, along: 0 }), 'cut to its range');
    assert.equal(word({ bounces: -2 }), 0);
    assert.equal(word({ bounciness: 0.9 }), 0, 'bounciness without bounces is nothing');
    assert.equal(word({ fadeOnTheFloor: 3 }), 1, 'a fade shorter than a step is one');
    assert.equal(word({ fadeOnTheFloor: 1e6 }), 4095, 'and the longest, 65.5 s, as the column of emit');
    // Ranges are drawn per particle, as emit draws them.
    const first = ring().header[GPU_RING.PUBLISHED];
    emit({ count: 200, z: 10, bounces: { min: 1, max: 3 }, bounciness: { min: 0.2, max: 0.4 }, bounceFriction: { min: 0.5, max: 0.6 } });
    const { recordBits } = drawnRecords();
    const seen = new Set();
    for (let k = 0; k < 200; k++) {
      const bits = recordBits[(first + k) * GPU_RECORD_FLOATS + GPU_REC.FLOOR_T];
      const up = (bits >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK;
      const along = (bits >>> GPU_FLOOR.FRICTION_SHIFT) & GPU_FLOOR.SHARE_MASK;
      assert.ok(up >= 20 && up <= 40 && along >= 50 && along <= 60);
      seen.add((bits >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES);
      assert.notEqual((bits >>> 23) & 0xff, 0xff, 'never a NaN as a float');
    }
    assert.deepEqual([...seen].sort(), [1, 2, 3]);
  } finally {
    restore();
  }
});

test('the floor\'s fields are apart from each other in 32 bits, and a full one is no NaN', () => {
  const fields = [
    GPU_FLOOR.FADE_MASK, GPU_FLOOR.MAX_BOUNCES << GPU_FLOOR.BOUNCES_SHIFT, GPU_FLOOR.SHARE_MASK << GPU_FLOOR.FRICTION_SHIFT,
    GPU_FLOOR.STAY, GPU_FLOOR.SHARE_MASK << GPU_FLOOR.BOUNCINESS_SHIFT, GPU_FLOOR.DESPAWN,
  ];
  let all = 0;
  for (const f of fields) {
    assert.equal(all & f, 0);
    all |= f;
  }
  assert.equal(all >>> 0, 0xffffffff, 'every bit is used');
  const full = floorWord({ bounces: 15, up: 100, along: 100, fade: 4095, stay: true, despawn: true });
  assert.ok(!Number.isNaN(new Float32Array(new Uint32Array([full]).buffer)[0]));
});

test('the floor\'s keys on a flat particle are ignored, with one warning', { concurrency: false }, () => {
  const restore = setup();
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(String(m));
  try {
    for (const key of ['bounces', 'stayOnTheFloor', 'despawnOnGroundContact', 'fadeOnTheFloor']) emit({ heighted: false, [key]: 2 });
    const { recordBits } = drawnRecords();
    for (let k = 0; k < 4; k++) assert.equal(recordBits[k * GPU_RECORD_FLOATS + GPU_REC.FLOOR_T], 0);
    assert.equal(warned.length, 1, warned.join('\n'));
    assert.match(warned[0], /heighted: true/);
  } finally {
    console.warn = warn;
    restore();
  }
});

// --------------------------------------------------------------------------------------------------------------------
// The shaders' own text
// --------------------------------------------------------------------------------------------------------------------

const SHADERS = { GLSL: particleShader('gpuParticle.vert.glsl'), WGSL: particleShader('gpuParticle.wgsl') };

/** A random birth: mostly thrown and falling, some lifted by gravity, some on the floor, half with drag. */
function randomBirth() {
  const pull = between(0, 1);
  return {
    z0: rng() < 0.1 ? 0 : between(0, 120),
    vz: rng() < 0.1 ? 0 : between(-8, 10),
    g: pull < 0.1 ? 0 : pull < 0.25 ? -between(0, 0.3) : between(0.02, 1),
    d: rng() < 0.5 ? 0 : between(0.05, 6) * (GPU_FRAME_MS / 1000),
  };
}

const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a}, not ${b}`);

for (const [language, shader] of Object.entries(SHADERS)) {
  test(`${language}: its flights and its walk on the floor are the reference's`, { concurrency: false }, () => {
    globalThis.rng = seededRandom(77, 'shader');
    const kinds = { bounce: 0, rest: 0 };
    for (let k = 0; k < 20000; k++) {
      const { z0, vz, g, d } = randomBirth();
      const word = floorWord({ bounces: whole(0, 15), up: whole(0, 100), along: whole(0, 100) });
      assert.equal(shader.flightFrames(z0, vz, g, d), flightFrames(z0, vz, g, d), `flight of ${[z0, vz, g, d]}`);
      // Any age, and half of the time one about its landing.
      const rest = rng() < 0.5 ? 0 : 1e6 - floorWalk(1e6, z0, vz, g, d, word).rest;
      const t = Math.max(0, rest > 0 && rest < 4000 ? rest + between(-2, 8) : between(0, 400));
      const walk = floorWalk(t, z0, vz, g, d, word);
      const walked = shader.floorWalk(t, z0, vz, g, d, word);
      near(walked.x, walk.run, 1e-9 * (1 + Math.abs(walk.run)), 'ground travel');
      near(walked.y, walk.z, 1e-9 * (1 + walk.z), 'height');
      near(walked.z, walk.rest, 1e-9 * (1 + walk.rest), 'rest');
      kinds[walk.rest < 0 ? 'bounce' : 'rest']++;
    }
    for (const [kind, n] of Object.entries(kinds)) assert.ok(n > 1000, `${kind}: only ${n} of the sample`);
  });
}

test('both shaders hold the layout\'s numbers', () => {
  for (const name of ['gpuParticle.vert.glsl', 'gpuParticle.wgsl']) {
    const source = readEngineShader(name);
    const has = (text) => assert.ok(source.includes(text), `${name}: ${text}`);
    has(`ceil(n - ${GPU_FLIGHT.SLACK})`);
    has(`max(${GPU_FLIGHT.MIN_REBOUND_FRAMES} * g, ${GPU_FLIGHT.MIN_REBOUND})`);
    has(`k < ${GPU_FLIGHT.DRAG_STEPS}; k++`);
    has(`(floorBits & 0x${(GPU_FLOOR.DESPAWN >>> 0).toString(16)}u) != 0u`);
    has(`(floorBits & 0x${GPU_FLOOR.STAY.toString(16)}u) != 0u`);
    has(`(floorBits & ${GPU_FLOOR.FADE_MASK}u) * ${GPU_FLOOR.FADE_MS}.0 / ${GPU_FRAME_MS}`);
    has(`drawn = ${1 + GPU_STAMP_HOLD_FRAMES}.0;`);
    has(`still for ${GPU_STAMP_HOLD_FRAMES} frames`);
  }
});

// --------------------------------------------------------------------------------------------------------------------
// The CPU's rule
// --------------------------------------------------------------------------------------------------------------------

/**
 * How near a particle's walk comes to a float's rounding deciding it, px or px/frame: the height at its flights' last two
 * frames (the CPU's sum is at the floor or not), and its rebounds against the weakest.
 */
function closeCall(z0, vz, g, bounces, bounciness) {
  let margin = Infinity;
  for (let k = 0; k <= bounces; k++) {
    const n = flightFrames(z0, vz, g, 0);
    margin = Math.min(margin, Math.abs(gpuTravel(z0, vz, -g, 0, n)), n > 1 ? Math.abs(gpuTravel(z0, vz, -g, 0, n - 1)) : Infinity);
    const rebound = (g * (n + 1) - vz) * bounciness;
    if (k < bounces) margin = Math.min(margin, Math.abs(rebound - Math.max(2 * g, 0.05)));
    if (rebound <= Math.max(2 * g, 0.05)) break;
    z0 = 0;
    vz = rebound + g;
  }
  return margin;
}

/** The particle pool's memory, the shipped integrate bound to it; put back as it was by `restore`. */
async function cpuSide(count) {
  const previous = { particleCount: ParticleComponent.particleCount };
  for (const key of Object.keys(ParticleComponent.ARRAY_SCHEMA)) previous[key] = ParticleComponent[key];
  ParticleEmitter.reset();
  const rig = await createIntegrateRig(count);
  ParticleComponent.particleCount = count;
  const binding = { ...rig.binding, integrate: rig.kernels['wasm-f32x4'] };
  for (let i = 0; i < count; i++) binding.indices[i] = i;
  return {
    /** The particles of records 0..count-1, each in the slot of its record, with what the record holds. */
    born(cfg) {
      assert.equal(ParticleEmitter.emit({ count, x: 0, y: 0, z: 1, lifespan: 60000, ...cfg }), count);
      const pc = ParticleComponent;
      const { records, recordBits } = drawnRecords();
      const copied = { x: 'X0', y: 'Y0', z: 'Z0', vx: 'VX', vy: 'VY', vz: 'VZ', gravity: 'GRAVITY', lifespan: 'LIFE' };
      for (let i = 0; i < count; i++) {
        const b = i * GPU_RECORD_FLOATS;
        for (const [column, field] of Object.entries(copied)) pc[column][i] = records[b + GPU_REC[field]];
        const word = recordBits[b + GPU_REC.FLOOR_T];
        pc.bounces[i] = (word >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES;
        pc.bounciness[i] = ((word >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
        pc.bounceFriction[i] = ((word >>> GPU_FLOOR.FRICTION_SHIFT) & GPU_FLOOR.SHARE_MASK) / GPU_FLOOR.SHARE_ONE;
      }
    },
    step: (ms) => integrateParticlesWasm(binding, ParticleComponent, count, ms, 1, false),
    restore() {
      ParticleEmitter.reset();
      for (const [key, value] of Object.entries(previous)) ParticleComponent[key] = value;
    },
  };
}

const CPU_MIXES = {
  // LPC Blast's burst: drops that stay where they fall, parts that bounce once.
  burst: () => ({ z: between(1, 45), vz: between(0, 8), gravity: 0.266, bounces: whole(0, 1), bounciness: 0.3, bounceFriction: 0.45 }),
  any: () => ({
    z: between(0.1, 150), vz: between(-6, 10), gravity: between(0.05, 1), bounces: whole(0, 8),
    bounciness: between(0, 0.8), bounceFriction: between(0, 1),
  }),
};

for (const [mix, birth] of Object.entries(CPU_MIXES)) {
  test(`${mix}: the closed form lands on the frame, at the place and after the bounces of the CPU's kernel`, { concurrency: false }, async (t) => {
    const N = 8192;
    const FRAMES = 1500;
    const restore = setup(N);
    const cpu = await cpuSide(N);
    try {
      for (let i = 0; i < N; i++) emit({ count: 1, x: between(0, 2000), y: between(0, 2000), vx: between(-8, 8), vy: between(-8, 8), ...birth() });
      cpu.born();
      const { records, recordBits } = drawnRecords();
      const pc = ParticleComponent;
      const frame = new Int32Array(N); // the frame its floor rule ran on
      const hits = new Int32Array(N);
      const left = new Uint8Array(N);
      for (let f = 1; f <= FRAMES; f++) {
        left.set(pc.bounces.subarray(0, N));
        cpu.step(1);
        for (let i = 0; i < N; i++) {
          if (frame[i] !== 0) continue;
          if (pc.z[i] === 0 && pc.vz[i] === 0) frame[i] = f;
          else if (pc.bounces[i] < left[i]) hits[i]++;
        }
      }
      const out = {};
      let close = 0;
      let worst = 0;
      let other = 0;
      for (let i = 0; i < N; i++) {
        const b = i * GPU_RECORD_FLOATS;
        assert.ok(frame[i] > 0, 'the CPU landed it');
        const word = recordBits[b + GPU_REC.FLOOR_T];
        const [z0, vz, g] = [records[b + GPU_REC.Z0], records[b + GPU_REC.VZ], records[b + GPU_REC.GRAVITY]];
        evaluateGpuParticle(records, b, (FRAMES + 1) * GPU_FRAME_MS, out);
        const landed = Math.round(FRAMES + 1 - out.rest) + 1;
        const same = landed === frame[i] && out.bounced === hits[i];
        if (!same) other++;
        // A sum of the CPU's a few float steps either side of the floor lands a frame sooner or later: not a difference of
        // rule, and its own frame rate moves it further.
        if (closeCall(z0, vz, g, (word >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES, pc.bounciness[i]) < 0.02) {
          close++;
          if (!same) continue;
        }
        assert.ok(same, `particle ${i}: lands on ${landed} after ${out.bounced}, the CPU on ${frame[i]} after ${hits[i]}`);
        const off = Math.max(Math.abs(out.x - pc.x[i]), Math.abs(out.groundY - pc.y[i]));
        if (off > worst) worst = off;
      }
      t.diagnostic(`${mix}: ${other} of ${N} land on another frame, all of them close calls (${close}); place within ${worst.toExponential(2)} px`);
      assert.ok(other <= N * 0.005, `${other} of ${N} land elsewhere`);
      // The CPU adds its step to a float32 every frame, at 2 048 to 4 096 px rounded by up to 1.2e-4 px, and the same way
      // while it flies on: a tenth of a pixel in 800 frames. The closed form rounds once.
      assert.ok(worst < 0.1, `place off by ${worst} px`);
    } finally {
      cpu.restore();
      restore();
    }
  });
}

test('frame after frame it is where the CPU has it, through its bounces and at rest', { concurrency: false }, async () => {
  const N = 256;
  const restore = setup(N);
  const cpu = await cpuSide(N);
  try {
    for (let i = 0; i < N; i++) emit({ count: 1, x: between(0, 500), y: between(0, 500), vx: between(-4, 4), vy: between(-4, 4), ...CPU_MIXES.burst(), bounces: 3, bounciness: 0.6 });
    cpu.born();
    const { records } = drawnRecords();
    const pc = ParticleComponent;
    const out = {};
    const skipped = new Set();
    for (let i = 0; i < N; i++) {
      const b = i * GPU_RECORD_FLOATS;
      if (closeCall(records[b + GPU_REC.Z0], records[b + GPU_REC.VZ], records[b + GPU_REC.GRAVITY], 3, 0.6) < 0.02) skipped.add(i);
    }
    assert.ok(skipped.size < N / 4);
    for (let f = 1; f <= 300; f++) {
      cpu.step(1);
      for (let i = 0; i < N; i++) {
        if (skipped.has(i)) continue;
        evaluateGpuParticle(records, i * GPU_RECORD_FLOATS, f * GPU_FRAME_MS, out);
        // On the frame it reaches the floor the CPU leaves it a little under it; drawn on it here.
        for (const [a, b, axis] of [[out.x, pc.x[i], 'x'], [out.groundY, pc.y[i], 'y'], [out.z, Math.max(0, pc.z[i]), 'z']]) {
          assert.ok(Math.abs(a - b) < 0.01, `${axis} of ${i} at frame ${f}: ${a}, the CPU ${b}`);
        }
      }
    }
  } finally {
    cpu.restore();
    restore();
  }
});

test('despawn, stay and fade end it when the CPU does; a fade starts from the alpha it landed with', { concurrency: false }, async () => {
  const N = 128;
  const alpha = { from: 1, to: 0.2, ease: PARTICLE_EASE.LERP };
  const cases = {
    despawn: { despawnOnGroundContact: true },
    stay: { stayOnTheFloor: true },
    both: { despawnOnGroundContact: true, stayOnTheFloor: true, fadeOnTheFloor: 320 },
    fade: { fadeOnTheFloor: 320 },
  };
  for (const [name, flags] of Object.entries(cases)) {
    const restore = setup(N);
    const cpu = await cpuSide(N);
    try {
      const held = name === 'stay' ? GPU_STAMP_HOLD_FRAMES : 0;
      for (let i = 0; i < N; i++) emit({ count: 1, ...CPU_MIXES.burst(), vx: 1, lifespan: 5000, alpha, ...flags });
      cpu.born({ alpha, ...flags });
      const { records } = drawnRecords();
      const pc = ParticleComponent;
      const out = {};
      let carry = 0;
      let ended = 0;
      const gone = new Int32Array(N);
      const goneGpu = new Int32Array(N);
      for (let f = 1; f <= 200; f++) {
        // Whole ms with the fraction carried, as the particle worker ages them.
        const ms = Math.floor(carry + GPU_FRAME_MS);
        carry += GPU_FRAME_MS - ms;
        // A particle freed keeps its slot's columns here: nothing is emitted over it.
        for (let i = 0; i < N; i++) if (gone[i] === 0 && !pc.active[i]) gone[i] = f - 1;
        cpu.step(ms);
        for (let i = 0; i < N; i++) {
          evaluateGpuParticle(records, i * GPU_RECORD_FLOATS, (f + 1e-6) * GPU_FRAME_MS, out);
          if (!out.alive) {
            if (goneGpu[i] === 0) goneGpu[i] = f;
          } else if (gone[i] === 0 && pc.active[i] && out.rest !== 0) {
            // The CPU's ms and the steps of 16 the recipe keeps: within one ms of each, of 5 000 and of 320.
            near(out.alpha, pc.alpha[i], 0.006, `${name}: alpha of ${i} at frame ${f}`);
          }
        }
      }
      for (let i = 0; i < N; i++) {
        assert.ok(gone[i] > 0, `${name}: the CPU's ended`);
        near(goneGpu[i], gone[i] + held, 1, `${name}: particle ${i} is gone`);
        if (goneGpu[i] === gone[i] + held) ended++;
      }
      assert.ok(ended >= N * 0.9, `${name}: ${ended} of ${N} on the same frame`);
    } finally {
      cpu.restore();
      restore();
    }
  }
});

// --------------------------------------------------------------------------------------------------------------------
// What the CPU has no rule for
// --------------------------------------------------------------------------------------------------------------------

test('without the floor\'s keys it lies where it landed until its life ends', { concurrency: false }, () => {
  const restore = setup();
  try {
    emit({ count: 1, x: 100, y: 50, vx: 2, vy: 1, z: 20, gravity: 0.2, lifespan: 4000, angularVelocity: 0.1 });
    const records = lastRecord();
    const at = (ms) => ({ ...evaluateGpuParticle(records, 0, ms, {}) });
    const n = flightFrames(20, 0, records[GPU_REC.GRAVITY], 0);
    const before = at((n - 2) * GPU_FRAME_MS);
    assert.ok(before.z > 0 && before.rest === -1);
    for (const ms of [(n + 0.5) * GPU_FRAME_MS, 2000, 3999]) {
      const now = at(ms);
      assert.ok(now.alive);
      assert.equal(now.z, 0);
      assert.equal(now.x, 100 + 2 * n, 'it does not slide');
      assert.equal(now.y, 50 + n);
      assert.equal(now.alpha, 1);
      near(now.rotation, ((0.1 * Math.PI) / 180) * ms, 4e-3, 'it spins on, as on the CPU');
    }
    assert.equal(at(4000).alive, false);
  } finally {
    restore();
  }
});

test('what never comes down flies on, and one thrown up from the floor takes off', { concurrency: false }, () => {
  const restore = setup();
  try {
    const far = (cfg) => {
      emit({ count: 1, x: 10, vx: 1, ...cfg });
      return { ...evaluateGpuParticle(lastRecord(), 0, 300 * GPU_FRAME_MS, {}) };
    };
    const smoke = far({ z: 4, vz: 1, gravity: -0.004 });
    assert.ok(smoke.z > 300 && smoke.rest === -1);
    near(smoke.x, 310, 1e-3, 'smoke');
    near(far({ z: 5, vz: 0, gravity: 0 }).x, 310, 1e-3, 'hovering');
    const dust = far({ z: 5, vz: -0.02, gravity: 0, drag: 1 });
    assert.ok(dust.z > 0 && dust.rest === -1, 'drag stops it in the air');
    assert.equal(far({ z: 0, vz: 0, gravity: 0 }).x, 10, 'still on the floor, it lies there');
    assert.equal(far({ z: -3, vz: 0 }).x, 10, 'and one born under it');
    assert.equal(far({ z: 4, vz: -1, gravity: -0.001 }).rest > 0, true, 'thrown down, it lands though gravity lifts it');
    emit({ count: 1, z: 0, vz: 3, gravity: 0.2 });
    const up = evaluateGpuParticle(lastRecord(), 0, 10 * GPU_FRAME_MS, {});
    near(up.z, 3 * 10 - 0.2 * 55, 1e-5, 'thrown up from 0');
  } finally {
    restore();
  }
});

test('with drag it lands when and where the motion\'s equation does, bounces and all', { concurrency: false }, (t) => {
  globalThis.rng = seededRandom(5, 'drag');
  let worstPlace = 0;
  let sameFrame = 0;
  for (let k = 0; k < 300; k++) {
    let z = between(0.5, 120);
    let vz = between(-4, 8);
    const g = between(0.05, 0.8);
    const d = between(0.1, 4) * (GPU_FRAME_MS / 1000);
    const [bounces, up, along] = [whole(0, 2), whole(20, 70), whole(20, 100)];
    const walk = floorWalk(1e7, z, vz, g, d, floorWord({ bounces, up, along }));
    // dv/dt = -g - d·v, stepped finely; each flight to the whole frame it is at the floor on.
    const step = 1 / 256;
    let run = 0;
    let ground = 1;
    let frames = 0;
    let hits = 0;
    for (;;) {
      let n = 0;
      do {
        for (let s = 0; s < 256; s++) {
          const dragged = Math.exp((-d * step) / 2);
          vz = vz * dragged - g * step;
          z += vz * step;
          vz *= dragged;
          run += ground * step * dragged;
          ground *= dragged * dragged;
        }
        n++;
      } while (z > 0);
      frames += n;
      const rebound = -vz * (up / 100);
      if (hits === bounces || rebound <= Math.max(2 * g, 0.05)) break;
      hits++;
      ground *= along / 100;
      z = 0;
      vz = rebound;
    }
    near(1e7 - walk.rest, frames, 1, `flight ${k}: frames to rest`);
    if (Math.round(1e7 - walk.rest) === frames) {
      sameFrame++;
      assert.equal(walk.bounced, hits);
      worstPlace = Math.max(worstPlace, Math.abs(walk.run - run) / run);
    }
  }
  t.diagnostic(`${sameFrame} of 300 on the same frame, their ground travel within ${worstPlace.toExponential(1)} of the stepped equation's`);
  assert.ok(sameFrame > 290 && worstPlace < 1e-4);
});

// --------------------------------------------------------------------------------------------------------------------
// The landings the decals are stamped by
// --------------------------------------------------------------------------------------------------------------------

test('gpuParticleLandings gives each particle\'s landing as it is drawn', { concurrency: false }, () => {
  const COUNT = 512;
  const restore = setup(COUNT);
  try {
    for (let k = 0; k < COUNT; k++) {
      const { z0, vz, g, d } = randomBirth();
      emit({
        count: 1, z: z0, vz, gravity: g, drag: d / (GPU_FRAME_MS / 1000), x: between(0, 900), y: between(0, 900), vx: between(-5, 5), vy: between(-5, 5),
        lifespan: k % 7 === 0 ? Infinity : between(200, 6000), bounces: whole(0, 3), bounciness: between(0, 0.8),
        heighted: k % 10 !== 0, // a flat one has no floor
      });
    }
    const { records, recordBits } = drawnRecords();
    const out = new Float64Array(COUNT * GPU_LANDING_FIELDS);
    gpuParticleLandings(records, recordBits, COUNT, out);
    const seen = {};
    let landed = 0;
    let endless = 0;
    for (let k = 0; k < COUNT; k++) {
      const b = k * GPU_RECORD_FLOATS;
      const age = out[k * GPU_LANDING_FIELDS + GPU_LANDING.AGE];
      const life = records[b + GPU_REC.LIFE];
      if (age === Infinity) {
        evaluateGpuParticle(records, b, Math.min(life, 1e8) - 1e-3, seen);
        assert.ok(!(seen.rest >= 1), `particle ${k} is not at rest when its life ends`);
        continue;
      }
      landed++;
      if (life === Infinity) endless++;
      assert.ok(age < life);
      evaluateGpuParticle(records, b, age + 1e-3, seen);
      near(seen.rest, 1, 1e-3, `particle ${k} came to rest a frame ago`);
      near(out[k * GPU_LANDING_FIELDS + GPU_LANDING.X], seen.x, 1e-9, 'x');
      near(out[k * GPU_LANDING_FIELDS + GPU_LANDING.Y], seen.groundY, 1e-9, 'y');
    }
    assert.ok(landed > 200 && landed < COUNT - 50, `${landed} landed`);
    assert.ok(endless > 20, `${endless} of them of an endless life`);
  } finally {
    restore();
  }
});

#!/usr/bin/env node
/**
 * E-172: ParticleEmitter.emitGpu called the way games call it per entity per tick: many small calls (one or two
 * particles) from four emit sites, each with its own config shape, on one GPU_PARTICLES layer's ring (no renderer).
 * Times the shipped call: run it before and after a change to `_emit` (one process each, alternated).
 *
 *   node tests/bench/emitGpuCallMicrobench.mjs [--calls 4096] [--running] [--output path]
 *   node tests/bench/chromeKernel.mjs --module /tests/bench/emitGpuCallMicrobench.mjs [--args '{"running":true}']
 *
 * A round is a frame's worth of calls; between rounds the sim clock moves 16.67 ms (lockstep), so calls end as in a
 * game and the ring does not lap live ones (it has a call row and a particle for every one alive at the default
 * `calls`: `setup`). `running` starts the sim clock instead (Time._startSimClock), as a running scene has it, and each
 * round notes a frame's wall time as a worker's frame loop does (FRAME_WALL, E-174, where the tree has it).
 * Reports the median ms of 50 rounds of `calls` calls, ns a call, a checksum (the particles the calls wrote) and a hash
 * of the rows the first round wrote (their recipes and call rows, bit for bit).
 * Browser-safe (chromeKernel.mjs runs `run`); the Node helpers load only from the command line.
 */
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, FRAME_WALL, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND, PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { GPU_CALL_WORDS, GPU_RECIPE_WORDS, GPU_RING } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';

const LAYER = 'sparks';

/**
 * The calls one round makes live for up to 90 frames: 215 000 call rows and 240 000 particles (the four sites), or in the
 * galaxy case 300 frames of 256 particles a call. The main thread's ring holds them, so no call laps a live one.
 */
const RING_PARTICLES = 1 << 19;
const GALAXY_RING_PARTICLES = 1 << 21;

function setup(running, galaxy) {
  const maxParticles = galaxy ? GALAXY_RING_PARTICLES : RING_PARTICLES;
  const layers = { [LAYER]: { kind: LAYER_KIND.GPU_PARTICLES, maxParticles, gpuRings: { main: 1, logic: 0, particle: 0 } } };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig(layers, 1);
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(7, 'emitGpuCall');
  Time._advanceSimNow(1000);
  if (running) Time._startSimClock();
}

/** Four emit sites, each with a config object of its own shape, reused call after call as games do. */
const trail = { layer: LAYER, count: 1, x: 0, y: 0, vx: 0, vy: -1, lifespan: 900, scale: { from: 1, to: 0.2 } };
const spark = {
  layer: LAYER, count: 2, x: 0, y: 0, angleXY: { min: 0, max: 360 }, speed: { min: 1, max: 3 }, lifespan: 400,
  alpha: { from: 1, to: 0 }, tint: { from: 0xffffff, to: 0xff8800 },
};
const smoke = { layer: LAYER, count: 1, x: 0, y: 0, speed: 0.5, angleXY: 270, drag: 0.3, lifespan: 1500, delay: { min: 0, max: 16 } };
const dust = { layer: LAYER, count: 1, heighted: true, x: 0, y: 0, vx: { min: -1, max: 1 }, vy: 0, z: 0, vz: 2, gravity: 0.2, lifespan: 700 };
const SITES = [trail, spark, smoke, dust];

/**
 * E-486: gpuGalaxyScene's arm call (its `dots` config: a random angle over the swept arc, speed, drag, delay over the
 * frame, scale, alpha and tint tweens), `--count` particles a call. With `--galaxy` every call is this one.
 */
const galaxy = {
  layer: LAYER, count: 256, x: 0, y: 0, angleXY: { min: 0, max: 0 }, speed: { min: 2.3, max: 2.8 }, drag: 0.32,
  delay: { min: 0, max: 16.67 }, lifespan: 5000, scale: { from: 0.3, to: 0.16 }, alpha: { from: 0.1, to: 0, ease: PARTICLE_EASE.QUAD_IN },
  tint: { from: 0x000000, to: 0x66ccff, ease: PARTICLE_EASE.QUAD_OUT },
};
let galaxyMode = false;
let galaxyAngle = 0;

function emitRound(calls) {
  let written = 0;
  for (let i = 0; i < calls; i++) {
    if (galaxyMode) {
      galaxy.x = (i * 37) % 1920;
      galaxy.y = (i * 53) % 1080;
      galaxy.angleXY.min = galaxyAngle - 8;
      galaxyAngle += 0.9;
      galaxy.angleXY.max = galaxyAngle + 8;
      written += ParticleEmitter.emitGpu(galaxy);
      continue;
    }
    const cfg = SITES[i & 3];
    cfg.x = (i * 37) % 1920;
    cfg.y = (i * 53) % 1080;
    written += ParticleEmitter.emitGpu(cfg);
  }
  return written;
}

/** FNV-1a over the rows the first round wrote (the bits of their recipes and call rows), so variants can be told apart. */
function rowsHash() {
  const ring = GpuParticles.layerOf(LAYER).rings[0];
  const rows = Math.min(ring.callRows, Atomics.load(ring.header, GPU_RING.CALLS) >>> 0);
  let h = 0x811c9dc5;
  for (let i = 0; i < rows * GPU_RECIPE_WORDS; i++) h = Math.imul(h ^ ring.recipeBits[i], 0x01000193) >>> 0;
  for (let i = 0; i < rows * GPU_CALL_WORDS; i++) h = Math.imul(h ^ ring.callBits[i], 0x01000193) >>> 0;
  return h;
}

/** Short calls first, so the timed loop is a normal TurboFan compile, not OSR (microbenchHelpers' warmNormalCompile). */
function warm(short, calls = 3000) {
  for (let i = 0; i < calls; i++) short();
}

export function run({ calls = 4096, running = false, rounds = 50, reps = 7, galaxy: galaxyCase = false, count = 256 } = {}) {
  galaxyMode = !!galaxyCase;
  galaxyAngle = 0;
  galaxy.count = count;
  setup(running, galaxyMode);
  const frame = () => {
    if (!running) Time._advanceSimNow(16.67);
    else FRAME_WALL[0] = performance.timeOrigin + performance.now();
  };
  try {
    const checksum = emitRound(calls);
    const hash = rowsHash();
    frame();
    warm(() => {
      emitRound(64);
      frame();
    });
    const times = [];
    for (let r = 0; r < reps; r++) {
      const t0 = performance.now();
      for (let k = 0; k < rounds; k++) {
        emitRound(calls);
        frame();
      }
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const ms = times[(times.length / 2) | 0];
    const overflow = Atomics.load(GpuParticles.layerOf(LAYER).rings[0].header, GPU_RING.OVERFLOW);
    const particles = galaxyMode ? calls * count : calls;
    return {
      feature: galaxyMode ? 'emit-gpu-galaxy' : 'emit-gpu-call', calls, running, checksum, hash, ms, rounds,
      nsPerCall: (ms / rounds / calls) * 1e6, nsPerParticle: (ms / rounds / particles) * 1e6, overflow,
    };
  } finally {
    GpuParticles.reset();
    Layer.reset();
    Time.unbind();
  }
}

const fromCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (fromCli) {
  const { parseArgs, writeReport } = await import('./microbenchHelpers.mjs');
  const args = parseArgs();
  const galaxyCli = !!args.galaxy;
  const report = run({ calls: Number(args.calls ?? (galaxyCli ? 16 : 4096)), running: !!args.running, galaxy: galaxyCli, count: Number(args.count ?? 256) });
  console.log(`~${report.nsPerCall.toFixed(1)} ns an emitGpu call (${report.calls} calls a round, clock ${report.running ? 'running' : 'stepped'})`);
  console.log(`checksum ${report.checksum} rows hash ${report.hash}` +(report.feature === 'emit-gpu-galaxy' ? ` | ~${report.nsPerParticle.toFixed(2)} ns a particle (${report.calls} calls of ${report.checksum / report.calls} a round)` : ''));
  if (args.output) writeReport(String(args.output), report);
}

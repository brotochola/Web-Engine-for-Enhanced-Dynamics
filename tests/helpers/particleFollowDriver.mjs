// DX-GPFOLLOW: a frame of particle emitters that follow entities, for particleFollowAlloc.test.js: 32 followers on 32
// entities that move and turn, one tick a frame, then the bytes 2 000 more frames allocate (V8's sampling heap profiler,
// as particlePresetDriver.mjs counts a shot). It prints one JSON line.
//
//   node tests/helpers/particleFollowDriver.mjs [--warm N] [--settle N] [--ops N]
import inspector from 'node:inspector/promises';

import { Transform } from '../../src/components/transform.js';
import { GpuParticleFollow } from '../../src/core/gpuParticleFollow.js';
import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { seededRandom } from '../../src/util/utils.js';
import { PX_S } from './particleUnits.mjs';

const N = 32;

function argOf(name, fallback) {
  const k = process.argv.indexOf(`--${name}`);
  return k >= 0 ? Number(process.argv[k + 1]) : fallback;
}

const layers = { trail: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 1 << 16 } };
Layer.reset();
Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
GpuParticles.initializeFromConfig({ layers });
GpuParticles.writerSlot = 0;
const clock = new SharedArrayBuffer(CLOCK_BYTES);
new Float32Array(clock, 0, 1)[0] = 1;
Time.bind(clock);
const simNow = new Float64Array(clock, 8, 1);
const simSeq = new Int32Array(clock, 4, 1);
simNow[0] = 1000;
/** The sim clock a frame on, as its thread writes it (Time._advanceSimNow reads the wall too, which boxes a double). */
function nextFrame() {
  simNow[0] += 1000 / 60;
  simSeq[0] += 2;
}
globalThis.rng = seededRandom(646, 'followDriver');
Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
// The pose, as a worker binds it (Box2D's memory, or the scene's SAB).
Transform.x = new Float32Array(N);
Transform.y = new Float32Array(N);
Transform.rotC = new Float32Array(N).fill(1);
Transform.rotS = new Float32Array(N);

const SMOKE = ParticleEmitter.define({ layer: 'trail', lifespan: 400, speed: 1 * PX_S, spread: 20, scale: { from: 1, to: 2 } });
for (let i = 0; i < N; i++) {
  Transform.active[i] = 1;
  Transform.x[i] = i * 10;
  Transform.y[i] = 100;
  Transform.rotC[i] = 1;
  ParticleEmitter.follow(i, SMOKE, { rate: 30 + i * 4, offsetX: -12, offsetZ: 6, dirX: -1, dirY: 0 });
}
const STEP = new Float64Array(1);

function step() {
  STEP[0] += 0.01;
  const c = Math.cos(STEP[0]);
  const s = Math.sin(STEP[0]);
  for (let i = 0; i < N; i++) {
    Transform.x[i] += c;
    Transform.y[i] += s;
    Transform.rotC[i] = c;
    Transform.rotS[i] = s;
  }
  nextFrame();
  GpuParticleFollow.tick();
}

async function bytesBySite(session, ops) {
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 32,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let k = 0; k < ops; k++) step();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  const sites = new Map();
  const walk = (node) => {
    const f = node.callFrame;
    if (node.selfSize > 0 && /\/(src|tests)\//.test(f.url)) {
      const site = `${f.functionName || '(anonymous)'} ${f.url.replace(/^.*\/(src|tests)\//, '$1/')}:${f.lineNumber + 1}`;
      sites.set(site, (sites.get(site) || 0) + node.selfSize);
    }
    for (const child of node.children || []) walk(child);
  };
  walk(profile.head);
  return sites;
}

const warm = argOf('warm', 3000);
for (let k = 0; k < warm; k++) step();
const ops = argOf('ops', 2000);
const settle = argOf('settle', 0);
const session = new inspector.Session();
session.connect();
await session.post('HeapProfiler.enable');
let settled = 0;
let clean = 0;
while (settled < settle && clean < 3) {
  const sites = await bytesBySite(session, 500);
  settled += 500;
  clean = [...sites.keys()].some((site) => site.includes(' src/')) ? 0 : clean + 1;
}
const before = GpuParticles.stats('trail')[0].published;
const sites = await bytesBySite(session, ops);
session.disconnect();
let bytes = 0;
for (const b of sites.values()) bytes += b;
const top = [...sites].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([site, b]) => ({ site, bytesPerOp: b / ops }));
const emitted = GpuParticles.stats('trail')[0].published - before;
console.log(JSON.stringify({ warmed: warm + settled, ops, followers: GpuParticleFollow.count, emitted, bytes, bytesPerOp: bytes / ops, top }));

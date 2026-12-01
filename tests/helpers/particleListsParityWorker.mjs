// Thread for tests/node/particleListsWasm.test.js (E-80). Boots a real particle worker on the particle memory with
// its lists built in WASM, or with the JS list build it replaced put in its place (`lists` false), and likewise its
// integrate (`integrate` false: tests/reference/particleWorkerJs.mjs),
// drives the stress scene's seeded emits under a camera that changes every few frames (none yet,
// plain, turned, zoomed out), runs the worker's own list build and integrate each frame and posts
// every frame's checksum of both published lists, every isItOnScreen byte and the particle state
// (`sums`), and of the active list and the particle state alone (`activeSums`). `f32` false binds the double
// build (build_lists) in the float32 one's place; left out, the worker's own (float32) stays. Each thread has
// its own component statics.
import { parentPort, workerData } from 'node:worker_threads';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { Camera } from '../../src/core/camera.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { bindParticleIntegrate } from '../../src/workers/particleIntegrateClient.js';
import { bindParticleLists } from '../../src/workers/particleListsClient.js';
import { createParticleMemory } from '../../src/util/particleMemory.js';
import { poolFreeListTopBytes, poolSlotBytes } from '../../src/util/poolSlotWidth.js';
import { seededRandom } from '../../src/util/utils.js';
import { checksum, emitConfig, PARTICLE_EASES } from '../bench/particleIntegrateWasmMicrobench.mjs';
import { initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { installParticleJs } from '../reference/particleWorkerJs.mjs';

const { lists, integrate, f32, n, frames, burst, perFrame } = workerData;
const W = 1280;
const H = 720;
// [zoom, x, y, rotation] for each run of five frames; null: the camera is not ready yet.
const CAMERAS = [null, [1, 1400, 1100, 0], [0.6, 900, 700, 0.785], [0.3, 0, 0, 0], [1.6, 2000, 1500, -2.2], [1, 1400, 1100, 0]];

const worker = await loadWorker('particleWorker.js', 'particleWorker');
const componentBytes = ParticleComponent.getBufferSize(n);
const mem = createParticleMemory(n, componentBytes);
const listBuffers = {
  activeParticlesData: mem.buffer,
  visibleParticlesData: mem.buffer,
  activeParticlesByte: mem.layout.activeListByte,
  visibleParticlesByte: mem.layout.visibleListByte,
};
await initWorker(worker, {
  config: {
    particle: { maxParticles: n },
  },
  globalEntityCount: 16,
  buffers: { componentData: { ParticleComponent: mem.buffer } },
  extra: {
    maxParticles: n,
    // E-129: FL4 buffers past 65 535 particles.
    particleFreeList: new SharedArrayBuffer(n * poolSlotBytes(n)),
    particleFreeListTop: new SharedArrayBuffer(poolFreeListTopBytes(n)),
    particleMemory: mem.memory,
    particleLayout: mem.layout,
    ...listBuffers,
  },
});
// The double integrate: its state is the JS integrate's bit for bit, so the lists alone decide the sums.
worker._wasmIntegrate = await bindParticleIntegrate(mem.memory, mem.layout, ParticleComponent, n, { f32: false });
worker.particlesToStamp = worker._wasmIntegrate.stamp;
if (f32 === false) worker._wasmLists = await bindParticleLists(mem.memory, mem.layout, ParticleComponent, { f32: false });
if (!lists || !integrate) installParticleJs(worker, { integrate: !integrate, lists: !lists });

function camera(spec) {
  if (!spec) return null;
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  Camera.initialize(data, W, H);
  data[0] = spec[0];
  data[1] = spec[1];
  data[2] = spec[2];
  data[5] = spec[0];
  data[9] = spec[3];
  return data;
}

worker.canvasWidth = W;
worker.canvasHeight = H;
worker.cullingRatio = 0.1;
ParticleEmitter.resetFreeListInterleaved();
globalThis.rng = seededRandom(0xc0de1234, 'parity');
const rnd = seededRandom(0x5eed, 'driver');
const sums = [];
const activeSums = [];
let visibleSeen = 0;
let maxIndex = -1;
for (let f = 0; f < frames; f++) {
  if (f % 5 === 0) worker.cameraData = camera(CAMERAS[(f / 5) % CAMERAS.length]);
  if (f === 0) {
    for (const ease of PARTICLE_EASES) ParticleEmitter.emit(emitConfig('tween', Math.floor(burst / PARTICLE_EASES.length), ease, { x: { min: 64, max: 3936 }, y: { min: 64, max: 2936 } }));
  }
  const cx = 64 + rnd() * 3872;
  const cy = 64 + rnd() * 2872;
  ParticleEmitter.emit(emitConfig('tween', perFrame, PARTICLE_EASES[f % PARTICLE_EASES.length], { x: { min: cx - 200, max: cx + 200 }, y: { min: cy - 200, max: cy + 200 } }));
  worker._frameCamValid = false;
  worker.buildActiveAndVisibleParticleLists();
  // N-113, N-136: the copies of the published lists the worker wrote this frame.
  const activeData = worker.activeParticlesData;
  const visibleData = worker.visibleParticlesData;
  let h = 2166136261;
  const mix = (v) => {
    h = Math.imul(h ^ (v >>> 0), 16777619) >>> 0;
  };
  for (let k = 0, m = 1 + activeData[0]; k < m; k++) mix(activeData[k]);
  let a = h;
  for (let k = 0, m = 1 + visibleData[0]; k < m; k++) mix(visibleData[k]);
  for (let i = 0; i < n; i++) mix(ParticleComponent.isItOnScreen[i]);
  visibleSeen += visibleData[0];
  for (let k = 1, m = 1 + activeData[0]; k < m; k++) if (activeData[k] > maxIndex) maxIndex = activeData[k];
  worker.activeParticleCount = worker.updateParticlePhysics(1000 / 60, 1);
  const state = checksum(worker.activeParticleIndices, worker.activeParticleCount);
  mix(state);
  sums.push(h);
  a = Math.imul(a ^ state, 16777619) >>> 0;
  activeSums.push(a);
}
parentPort.postMessage({
  sums,
  activeSums,
  lists: lists && Boolean(worker._wasmLists),
  listsF32: worker._wasmLists ? worker._wasmLists.f32 : null,
  listsSlotBytes: worker._wasmLists ? worker._wasmLists.slotBytes : null,
  listClass: worker.activeParticlesData.constructor.name,
  maxIndex,
  integrate: integrate && Boolean(worker._wasmIntegrate),
  active: worker.activeParticleCount,
  visibleSeen,
});

// Thread for tests/node/particleIntegrateWasm.test.js (E-79). Boots a real particle worker on the particle memory
// with its integrate in WASM, or with the JS integrate it replaced put in its place (`wasm` false:
// tests/reference/particleWorkerJs.mjs), drives
// the stress scene's seeded emits, runs the worker's own updateParticlePhysics each frame and posts
// every frame's checksum of the particle state (`sums`) and its active count and free-list hash (`counts`).
// `f32` false binds the double integrate (integrate_batch) in the float32 one's place; left out, the worker's own
// (float32) stays. Each thread has its own component statics.
import { parentPort, workerData } from 'node:worker_threads';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { buildActiveListBuffers } from '../reference/particleIntegrate.mjs';
import { bindParticleIntegrate } from '../../src/workers/particleIntegrateClient.js';
import { createParticleMemory } from '../../src/util/particleMemory.js';
import { poolFreeListTopBytes, poolSlotBytes } from '../../src/util/poolSlotWidth.js';
import { seededRandom } from '../../src/util/utils.js';
import { checksum, emitConfig, PARTICLE_EASES } from '../bench/particleIntegrateWasmMicrobench.mjs';
import { initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { installParticleJs } from '../reference/particleWorkerJs.mjs';

const { wasm, f32, n, frames, mix, burst, perFrame } = workerData;
const worker = await loadWorker('particleWorker.js', 'particleWorker');
const componentBytes = ParticleComponent.getBufferSize(n);
const mem = createParticleMemory(n, componentBytes);
await initWorker(worker, {
  config: { particle: { maxParticles: n } },
  globalEntityCount: 16,
  buffers: { componentData: { ParticleComponent: mem.buffer } },
  extra: {
    maxParticles: n,
    // E-129: FL4 buffers past 65 535 particles.
    particleFreeList: new SharedArrayBuffer(n * poolSlotBytes(n)),
    particleFreeListTop: new SharedArrayBuffer(poolFreeListTopBytes(n)),
    particleMemory: mem.memory,
    particleLayout: mem.layout,
  },
});
if (wasm && f32 === false) {
  worker._wasmIntegrate = await bindParticleIntegrate(mem.memory, mem.layout, ParticleComponent, n, { f32: false });
  worker.particlesToStamp = worker._wasmIntegrate.stamp;
}
if (!wasm) installParticleJs(worker, { integrate: true, lists: false });
ParticleEmitter.resetFreeListInterleaved();
globalThis.rng = seededRandom(0xc0de1234, 'parity');
const rnd = seededRandom(0x5eed, 'driver');
const sums = [];
const counts = [];
for (let f = 0; f < frames; f++) {
  if (f === 0) {
    for (const ease of PARTICLE_EASES) ParticleEmitter.emit(emitConfig(mix, Math.floor(burst / PARTICLE_EASES.length), ease, { x: { min: 64, max: 3936 }, y: { min: 64, max: 2936 } }));
  }
  const cx = 64 + rnd() * 3872;
  const cy = 64 + rnd() * 2872;
  ParticleEmitter.emit(emitConfig(mix, perFrame, PARTICLE_EASES[f % PARTICLE_EASES.length], { x: { min: cx - 200, max: cx + 200 }, y: { min: cy - 200, max: cy + 200 } }));
  worker.activeParticleCount = buildActiveListBuffers(n, ParticleComponent.active, worker.activeParticleIndices, null, n);
  worker.activeParticleCount = worker.updateParticlePhysics(1000 / 60, 1);
  sums.push(checksum(worker.activeParticleIndices, worker.activeParticleCount));
  let h = worker.activeParticleCount;
  for (let k = 0; k < n; k++) h = Math.imul(h ^ ParticleEmitter.freeList[k], 16777619) >>> 0;
  counts.push(h ^ ParticleEmitter.freeListTop[0]);
}
parentPort.postMessage({
  sums,
  counts,
  bound: wasm && Boolean(worker._wasmIntegrate),
  f32: worker._wasmIntegrate ? worker._wasmIntegrate.f32 : null,
  slotBytes: worker._wasmIntegrate ? worker._wasmIntegrate.slotBytes : null,
  maxIndex: worker.activeParticleIndices.subarray(0, worker.activeParticleCount).reduce((m, i) => (i > m ? i : m), -1),
  active: worker.activeParticleCount,
});

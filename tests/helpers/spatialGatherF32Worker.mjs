// Thread for tests/node/spatialGatherF32.test.js and spatialGatherRangeBand.test.js: real spatial workers in WASM
// mode (spatialWorkerMicrobench's Predator mix), a gather in lock step with a reference
// (tests/bench/spatialGatherTolerance.mjs). Posts every frame's checksum of the neighbour rows and counters, and the
// lock step's tally. Each thread has its own Grid statics.
//
// workerData: spatial, n, workers, frames; idWidth: 16 or 32 (entity ids of 32 bits: the gathers' _u32 exports, not
// for the f32 test kernels, which have none);
// alone: the gather the workers run outside a lock step, 'shipped' (wasm/spatialGather.c, float32 since WS-10c) or
//   'double' (the double gather it replaced, wasm/test/spatialGatherDouble.c);
// variant: null (no lock step), 'shipped', 'f32' or 'f32x4' (wasm/test/spatialGatherF32.c);
// reference: 'double', 'shipped' or 'f32' (against the scalar float32 test kernel, strict); keep: whose rows stay;
// edge: put candidates on their range edge first (frames then run without drift); mutant: the variant's
// search range 2^-12 wider.
import { parentPort, workerData } from 'node:worker_threads';

import { Grid } from '../../src/core/grid.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { lockstepGather, loadGatherDouble, loadGatherF32, newGatherStats } from '../bench/spatialGatherTolerance.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';

const {
  spatial, n, workers, frames, idWidth = 16, alone = 'shipped', variant = null, reference = 'double', keep = 'reference',
  edge = false, mutant = false,
} = workerData;
const k = await setupSpatialKernel({ n, workers, spatial, idWidth, wasm: { spatialGather: true }, publishMemory: 'product' });
const stats = newGatherStats();
const shipped = k.workers[0]._wasmGather.gather;
const doubles = await loadGatherDouble(k.mem.memory);
const double = idWidth === 32 ? doubles.gather_batch_double_u32 : doubles.gather_batch_double;
const f32 = await loadGatherF32(k.mem.memory);
if (alone === 'double') for (const w of k.workers) w._wasmGather.gather = double;
if (variant) {
  const fn = variant === 'shipped' ? shipped : f32[`gather_batch_${variant}`];
  const v = mutant ? (...a) => fn(...a.map((x, q) => (q === 13 ? x + 2 ** -13 : x))) : fn;
  const ref = { double, shipped, f32: f32.gather_batch_f32 }[reference];
  for (const w of k.workers) lockstepGather(w, { reference: ref, variant: v, keep, stats, strict: reference === 'f32' });
}

/**
 * Edge pairs: for a third of the entities with a range, another entity moved onto its range edge (the search
 * range plus that entity's half extent, as the gather has it), then one float32 step in or out or none.
 */
function placeOnEdges() {
  const pos = k.workers[0].entityPosData;
  const r = mulberry32(0xed6e);
  const used = new Uint8Array(k.n);
  const f = Math.fround;
  let placed = 0;
  for (let a = 0; a < k.n; a++) {
    if (used[a] || r() > 0.33) continue;
    const range = Collider.visualRange[a];
    if (!(range > 0)) continue;
    const b = (r() * k.n) | 0;
    if (b === a || used[b]) continue;
    const skinFrac = k.workers[0]._neighborReuseSkin;
    const er = range + 2 * (range * skinFrac) + pos[b * 4 + 2];
    const ang = r() * Math.PI * 2;
    let x = f(pos[a * 4] + er * Math.cos(ang));
    const y = f(pos[a * 4 + 1] + er * Math.sin(ang));
    const step = Math.max(Math.abs(x) * 2 ** -23, 2 ** -126);
    const nudge = r();
    x = f(x + (nudge < 0.33 ? step : nudge < 0.66 ? -step : 0));
    if (!(x > 1 && y > 1 && x < k.cfg.worldWidth - 1 && y < k.cfg.worldHeight - 1)) continue;
    Transform.x[b] = x;
    Transform.y[b] = y;
    used[a] = 1;
    used[b] = 1;
    placed++;
  }
  return placed;
}

const sums = [];
let placed = 0;
if (edge) {
  k.frame(); // poses, ranges and half extents in the memory
  placed = placeOnEdges();
  stats.calls = 0;
  for (const key of Object.keys(stats)) if (typeof stats[key] === 'number') stats[key] = 0;
  stats.problems.length = 0;
  for (let f = 0; f < frames; f++) {
    for (const w of k.workers) w.update(16.67, 1, false);
    sums.push(k.checksum());
  }
} else {
  for (let f = 0; f < frames; f++) {
    k.frame();
    sums.push(k.checksum());
  }
}
let published = 0;
for (let i = 0; i < k.n; i++) published += Grid.neighborData[i * Grid._stride];
parentPort.postMessage({ sums, stats, published, placed, bound: k.workers.map((w) => Boolean(w._wasmGather)) });

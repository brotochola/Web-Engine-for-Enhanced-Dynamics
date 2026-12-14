#!/usr/bin/env node
/**
 * Kernel (E-650): what one decoration change costs the particle worker the frame after, with many still ones. The
 * engine's own pool, grid and list header on a scene's shared buffers (buildPoolScene), a real particle worker booted
 * on them (workerHarness), one thread. `--live` decorations (default 336 000, Buenos Aires') placed at random over a
 * world of Buenos Aires' size (18 540 x 8 550), 4 % swaying, none attached; a 1920 x 1080 view at zoom 1 mid-world
 * that moves a pixel every frame, so the screen test runs every frame in every case.
 *
 * The worker's frame: refreshActiveDecorationSnapshot, resolveAttachedDecorations, updateDecorationScreen and
 * _swayKernelCount, timed alone (the changes are made between frames, untimed), the median of `--frames` (default
 * 101). Cases:
 *   camera   nothing changes but the view
 *   one      one despawn and one spawn, random victims
 *   move     one setPosition (DecorationSpatial.move) of a random decoration, inside the world
 *   c100     100 despawns and 100 spawns
 *   c3000    3 000 despawns and 3 000 spawns
 * Each case's frames fold the visible list and the snapshot into a checksum: a revision must print the same. Each case
 * also counts the snapshot's whole copies and its replays a frame (E-650: a change replayed instead of copying the list).
 *
 * `--gpu` runs the worker as a scene that draws its world decorations from the GPU's copy (E-203: _decoOnGpu), where
 * the screen test and the sway lists hold only the decorations the CPU draws (none here); N-672 measures the list's
 * replay there.
 *
 * The logic side (E-650 step 3), timed alone, ns a decoration, the median of `--rounds` (default 41) rounds of 3 000
 * random victims despawned and 3 000 spawned (no worker frame between them):
 *   despawnMany  the victims, through DecorationPool.despawnMany where the tree has it, else despawn one by one
 *   spawnMany    spawnMany({ count: 3000, x and y ranges, 4 % sway... }) (one config for all)
 *   spawnArrays  spawnMany with per-decoration x and y arrays (a scene file's load)
 * Their checksum folds the list after each round.
 *
 *   node tests/bench/decorationChangeMicrobench.mjs [--live N] [--frames N] [--rounds N] [--gpu]
 *     [--only camera,one,...,despawnMany,spawnMany,spawnArrays] [--output path]
 */
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { calculateCameraScreenBounds } from '../../src/util/utils.js';
import { checksumInts, mulberry32, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { initWorker, loadWorker } from './workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
const LIVE = Number(args.live ?? 336000);
const FRAMES = Number(args.frames ?? 101);
const ROUNDS = Number(args.rounds ?? 41);
const ONLY = args.only ? String(args.only).split(',') : null;
const GPU = args.gpu === true || args.gpu === 1 || args.gpu === 'true';
const WORLD_W = 18540;
const WORLD_H = 8550;
const VIEW_W = 1920;
const VIEW_H = 1080;

const scene = buildPoolScene({ decorations: LIVE + 8192, world: [WORLD_W, WORLD_H] });
const rnd = mulberry32(0x650);
const spawnOne = () =>
  DecorationPool.spawn({ x: rnd() * WORLD_W, y: rnd() * WORLD_H, sway: rnd() < 0.04, swayAmplitude: 0.03 });
for (let k = 0; k < LIVE; k++) spawnOne();

const b = scene.buffers;
const worker = await loadWorker('particleWorker.js', 'particleWorker');
await initWorker(worker, {
  config: { ...scene.config, canvasWidth: VIEW_W, canvasHeight: VIEW_H },
  globalEntityCount: scene.totalEntityCount,
  buffers: {
    componentData: { DecorationComponent: b.componentData.DecorationComponent },
    componentDataByte: { DecorationComponent: b.componentDataByte.DecorationComponent },
  },
  extra: {
    maxDecorations: scene.config.decoration.maxDecorations,
    maxAttachedDecorationsPerEntity: 0,
    decorationFreeList: b.decorationFreeList,
    decorationFreeListTop: b.decorationFreeListTop,
    activeDecorationsData: b.activeDecorationsData,
    activeDecorationsLock: b.activeDecorationsLock,
    activeDecorationsRing: b.activeDecorationsRing,
    visibleDecorationsData: b.visibleDecorationsData,
    renderQueueMemory: scene.renderQueueMemory.memory,
    renderQueueLayout: scene.renderQueueMemory.layout,
  },
});
if (!worker.cameraData) worker.cameraData = new Float32Array(16);
// E-203: the world's decorations drawn from the GPU's copy (what a keyed scene's layout gives the worker at init).
if (GPU) worker._decoOnGpu = true;
if (DecorationSpatial.head === null) throw new Error('the scene has no decoration grid');

let camX = (WORLD_W - VIEW_W) / 2;
const camY = (WORLD_H - VIEW_H) / 2;
let pan = 1;
function frame() {
  camX += pan;
  if (camX > WORLD_W / 2 + 200 || camX < WORLD_W / 2 - 1200) pan = -pan;
  calculateCameraScreenBounds(1, camX, camY, VIEW_W, VIEW_H, 0, worker._cameraBounds, 0);
  worker._frameCamValid = true;
  const t0 = performance.now();
  worker.refreshActiveDecorationSnapshot();
  worker.resolveAttachedDecorations(0);
  worker.updateDecorationScreen();
  worker._swayKernelCount();
  return performance.now() - t0;
}

/** The live decorations, to pick victims from (kept in step with the changes). */
const live = Array.from(DecorationPool.activeDecorationsData.subarray(1, 1 + LIVE));
function churn(n) {
  for (let k = 0; k < n; k++) {
    const at = (rnd() * live.length) | 0;
    const victim = live[at];
    live[at] = live[live.length - 1];
    live.pop();
    DecorationPool.despawn(victim);
  }
  for (let k = 0; k < n; k++) {
    const i = spawnOne();
    if (i >= 0) live.push(i);
  }
}
const CASES = {
  camera: () => {},
  one: () => churn(1),
  move: () => {
    const i = live[(rnd() * live.length) | 0];
    DecorationSpatial.move(i, rnd() * WORLD_W, rnd() * WORLD_H);
  },
  c100: () => churn(100),
  c3000: () => churn(3000),
};

function fold(sum) {
  const visible = worker.visibleDecorationsData;
  const snap = worker._activeDecorationSnapshot;
  return (Math.imul(sum, 31) + (checksumInts(visible, visible[0] + 1) ^ checksumInts(snap, worker._activeDecorationSnapshotCount))) >>> 0;
}

for (let k = 0; k < 20; k++) frame();
const cases = {};
for (const [name, change] of Object.entries(CASES)) {
  if (ONLY && !ONLY.includes(name)) continue;
  for (let k = 0; k < 5; k++) {
    change();
    frame();
  }
  const times = [];
  let sum = 0;
  const copies0 = worker._decoSnapshotCopies;
  const replays0 = worker._decoReplays;
  for (let f = 0; f < FRAMES; f++) {
    change();
    times.push(frame());
    sum = fold(sum);
  }
  times.sort((a, c) => a - c);
  const ms = times[times.length >> 1];
  // The whole copies a frame: the snapshot's copy count moves on a copy and on a replay, so the replays come off it.
  const replays = (worker._decoReplays - replays0) / FRAMES;
  const copies = (worker._decoSnapshotCopies - copies0) / FRAMES - replays;
  cases[name] = {
    ms, p10: times[(times.length * 0.1) | 0], p90: times[(times.length * 0.9) | 0], checksum: sum, opsPerSec: 1000 / ms, copies, replays,
  };
  console.log(`${name.padEnd(7)} ${ms.toFixed(3)} ms a frame (p10 ${cases[name].p10.toFixed(3)}, p90 ${cases[name].p90.toFixed(3)}), `
    + `${copies.toFixed(2)} copies and ${replays.toFixed(2)} replays a frame, checksum ${sum}`);
}
// The logic side (E-650 step 3): the operations themselves, no worker frame.
const OPS_N = 3000;
const victims = new Int32Array(OPS_N);
const xs = new Float32Array(OPS_N);
const ys = new Float32Array(OPS_N);
const placed = new Int32Array(OPS_N);
function pickVictims() {
  for (let k = 0; k < OPS_N; k++) {
    const at = (rnd() * live.length) | 0;
    victims[k] = live[at];
    live[at] = live[live.length - 1];
    live.pop();
  }
}
function despawnVictims() {
  if (typeof DecorationPool.despawnMany === 'function') return DecorationPool.despawnMany(victims, OPS_N);
  let n = 0;
  for (let k = 0; k < OPS_N; k++) if (DecorationPool.despawn(victims[k])) n++;
  return n;
}
function relist() {
  live.length = 0;
  const data = DecorationPool.activeDecorationsData;
  for (let k = 0; k < data[0]; k++) live.push(data[1 + k]);
}
const OPS = {
  despawnMany: { timed: () => despawnVictims(), after: () => DecorationPool.spawnMany({ count: OPS_N, x: { min: 0, max: WORLD_W }, y: { min: 0, max: WORLD_H } }) },
  spawnMany: {
    before: () => despawnVictims(),
    timed: () => DecorationPool.spawnMany({ count: OPS_N, x: { min: 0, max: WORLD_W }, y: { min: 0, max: WORLD_H }, sway: true, swayAmplitude: 0.03 }),
  },
  spawnArrays: {
    before: () => {
      despawnVictims();
      for (let k = 0; k < OPS_N; k++) {
        xs[k] = rnd() * WORLD_W;
        ys[k] = rnd() * WORLD_H;
      }
    },
    timed: () => DecorationPool.spawnMany({ x: xs, y: ys, out: placed }),
  },
};
for (const [name, op] of Object.entries(OPS)) {
  if (ONLY && !ONLY.includes(name)) continue;
  const times = [];
  let sum = 0;
  for (let r = 0; r < ROUNDS + 3; r++) {
    pickVictims();
    if (op.before) op.before();
    const t0 = performance.now();
    const n = op.timed();
    const ns = ((performance.now() - t0) * 1e6) / OPS_N;
    if (n !== OPS_N) throw new Error(`${name}: ${n} of ${OPS_N}`);
    if (op.after) op.after();
    relist();
    const data = DecorationPool.activeDecorationsData;
    sum = (Math.imul(sum, 31) + checksumInts(data, data[0] + 1)) >>> 0;
    if (r >= 3) times.push(ns);
  }
  times.sort((a, c) => a - c);
  const ns = times[times.length >> 1];
  cases[name] = { nsPerDecoration: ns, p10: times[(times.length * 0.1) | 0], p90: times[(times.length * 0.9) | 0], checksum: sum };
  console.log(`${name.padEnd(11)} ${ns.toFixed(1)} ns a decoration (p10 ${cases[name].p10.toFixed(1)}, p90 ${cases[name].p90.toFixed(1)}), checksum ${sum}`);
}

const report = { kernel: 'decorationChange', live: LIVE, frames: FRAMES, gpu: GPU, onScreen: worker.visibleDecorationsData[0], cases };
console.log(`live ${LIVE}${GPU ? ' (world decorations on the GPU)' : ''}, on screen ${report.onScreen}, copies ${worker._decoSnapshotCopies}`);
if (OUTPUT) writeReport(OUTPUT, report);

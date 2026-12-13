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
 * Each case's frames fold the visible list and the snapshot into a checksum: a revision must print the same.
 *
 *   node tests/bench/decorationChangeMicrobench.mjs [--live N] [--frames N] [--only camera,one,...] [--output path]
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
const ONLY = args.only ? String(args.only).split(',') : null;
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
  for (let f = 0; f < FRAMES; f++) {
    change();
    times.push(frame());
    sum = fold(sum);
  }
  times.sort((a, c) => a - c);
  const ms = times[times.length >> 1];
  cases[name] = { ms, p10: times[(times.length * 0.1) | 0], p90: times[(times.length * 0.9) | 0], checksum: sum, opsPerSec: 1000 / ms };
  console.log(`${name.padEnd(7)} ${ms.toFixed(3)} ms a frame (p10 ${cases[name].p10.toFixed(3)}, p90 ${cases[name].p90.toFixed(3)}), checksum ${sum}`);
}
const report = { kernel: 'decorationChange', live: LIVE, frames: FRAMES, onScreen: worker.visibleDecorationsData[0], cases };
console.log(`live ${LIVE}, on screen ${report.onScreen}, copies ${worker._decoSnapshotCopies}`);
if (OUTPUT) writeReport(OUTPUT, report);

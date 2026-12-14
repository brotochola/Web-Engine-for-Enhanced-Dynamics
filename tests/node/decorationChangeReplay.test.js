// E-650: the particle worker replays the active list's changes from the pool's ring instead of copying the list. Two
// runs of the same long random game on a scene's shared buffers and a real particle worker: one with the ring, one
// without (every change copies the list and rebuilds what comes of it, as before E-650). Spawns (some swaying, some
// attached, some off the world), despawns of random victims, slots used again in the same frame, moves inside the
// grid and across its edge, parents that go away (their decorations despawn in the attached pass), bursts past the
// ring's records and despawnAll. Every frame both runs must hold the same snapshot in the same order, the same
// visible list in the same order, the same flags and placed positions, the same members in the outside and swaying
// lists and the same attached list in the same order.
// N-672: where the GPU draws the world's decorations (E-203) the changes are replayed too (the grid's test, whose index
// the replay once waited for, does not run there): the replay leaves what copying leaves, and it runs.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Transform } from '../../src/components/transform.js';
import { DecorationPool, decorationNoParent, decorationRingRecords } from '../../src/core/decorationPool.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { Layer } from '../../src/core/layer.js';
import { decorationOnGpu } from '../../src/render/decorationGpuDraw.js';
import { SWAY_OFF } from '../../src/util/decorationSway.js';
import { calculateCameraScreenBounds } from '../../src/util/utils.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { initWorker, loadWorker } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const WORLD_W = 8000;
const WORLD_H = 6000;
const VIEW_W = 1920;
const VIEW_H = 1080;
const PARENTS = 16;
/** E-203: a layer drawn by a collector of its own (the GPU copy leaves its decorations to the CPU). */
const ELSEWHERE = 1 << 6;

async function boot(n, ring, gpu = false) {
  const scene = buildPoolScene({ decorations: n, maxAttached: 8, entities: PARENTS, world: [WORLD_W, WORLD_H] });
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
      maxDecorations: n,
      maxAttachedDecorationsPerEntity: 8,
      decorationFreeList: b.decorationFreeList,
      decorationFreeListTop: b.decorationFreeListTop,
      activeDecorationsData: b.activeDecorationsData,
      activeDecorationsLock: b.activeDecorationsLock,
      activeDecorationsRing: ring ? b.activeDecorationsRing : null,
      visibleDecorationsData: b.visibleDecorationsData,
      attachedDecorationCount: b.attachedDecorationCount,
      attachedDecorationIndices: b.attachedDecorationIndices,
      renderQueueMemory: scene.renderQueueMemory.memory,
      renderQueueLayout: scene.renderQueueMemory.layout,
    },
  });
  if (!worker.cameraData) worker.cameraData = new Float32Array(16);
  worker._decoOnGpu = gpu;
  worker._decoSnapshotEpoch = -1;
  worker._decoPrevKnown = false;
  // loadWorker hands out one instance: each game counts its own replays.
  worker._decoReplays = 0;
  for (const [key, Ctor] of [['active', Uint8Array], ['x', Float32Array], ['y', Float32Array], ['rotC', Float32Array], ['rotS', Float32Array]]) {
    Transform[key] = new Ctor(PARENTS);
  }
  for (let p = 0; p < PARENTS; p++) {
    Transform.active[p] = 1;
    Transform.x[p] = 1000 + p * 300;
    Transform.y[p] = 2500 + (p % 4) * 100;
    Transform.rotC[p] = 1;
    Transform.rotS[p] = 0;
  }
  return worker;
}

/** One game, frame by frame; `onFrame(f, worker)` reads the worker after each. */
async function play(n, ring, seed, frames, onFrame, { gpu = false, layered = false } = {}) {
  const worker = await boot(n, ring, gpu);
  // E-203: the layer drawn elsewhere, past the worker's start (which reads the scene's layers).
  if (layered) Layer._spriteQueueBits = (Layer._spriteQueueBits | ELSEWHERE) >>> 0;
  const rnd = mulberry32(seed);
  const live = [];
  const spawn = (cfg) => {
    const i = DecorationPool.spawn(cfg);
    if (i >= 0) live.push(i);
    return i;
  };
  const spawnRandom = () => {
    const r = rnd();
    if (r < 0.08) {
      const p = (rnd() * PARENTS) | 0;
      if (Transform.active[p] && DecorationPool.getAttachedCount(p) < 8) {
        const i = spawn({ parent: p, localX: rnd() * 60 - 30, localY: -rnd() * 40, sway: rnd() < 0.5 });
        if (i >= 0) DecorationPool.pushAttached(p, i);
      }
      return;
    }
    const off = r < 0.12; // off the world: outside the grid
    const i = spawn({
      x: off ? WORLD_W + 50 + rnd() * 400 : rnd() * WORLD_W,
      y: off ? rnd() * WORLD_H : rnd() * WORLD_H,
      sway: rnd() < 0.2,
      swayAmplitude: 0.03,
    });
    // E-203: some on a layer drawn elsewhere (set before the worker reads the list).
    if (layered && i >= 0 && rnd() < 0.3) D.layerMask[i] |= ELSEWHERE;
  };
  const despawnRandom = () => {
    for (let tries = 0; tries < 4 && live.length > 0; tries++) {
      const at = (rnd() * live.length) | 0;
      const i = live[at];
      live[at] = live[live.length - 1];
      live.pop();
      if (D.active[i]) {
        DecorationPool.despawn(i);
        return;
      }
    }
  };
  quietWarnings(() => {
    for (let k = 0; k < n * 0.6; k++) spawnRandom();
  });
  let camX = (WORLD_W - VIEW_W) / 2;
  let camY = (WORLD_H - VIEW_H) / 2;
  for (let f = 0; f < frames; f++) {
    quietWarnings(() => {
      const r = rnd();
      if (f === frames >> 1) {
        DecorationPool.despawnAll();
        live.length = 0;
        for (let k = 0; k < n * 0.3; k++) spawnRandom();
      } else if (r < 0.04) {
        // A burst past the ring.
        const burst = decorationRingRecords(n) + 50;
        for (let k = 0; k < burst / 2; k++) despawnRandom();
        for (let k = 0; k < burst / 2; k++) spawnRandom();
      } else {
        const changes = (rnd() * 12) | 0;
        for (let k = 0; k < changes; k++) {
          const c = rnd();
          if (c < 0.4) despawnRandom();
          else if (c < 0.75) spawnRandom();
          else if (c < 0.85) {
            // The slot used again in the same frame.
            const before = live.length;
            despawnRandom();
            if (live.length < before) spawnRandom();
          } else if (live.length > 0) {
            const i = live[(rnd() * live.length) | 0];
            if (!D.active[i] || D.parentEntityIndex[i] !== decorationNoParent()) continue;
            // Moves: most inside the grid, some across its edge, either way.
            const out = rnd() < 0.15;
            DecorationSpatial.move(i, out ? -200 - rnd() * 300 : rnd() * WORLD_W, rnd() * WORLD_H);
          }
        }
      }
      // A parent goes now and then (its decorations despawn in the attached pass), and comes back.
      if (rnd() < 0.05) {
        const p = (rnd() * PARENTS) | 0;
        Transform.active[p] = Transform.active[p] ? 0 : 1;
      }
    });
    camX += (rnd() - 0.5) * 300;
    camY += (rnd() - 0.5) * 200;
    calculateCameraScreenBounds(1, camX, camY, VIEW_W, VIEW_H, 0, worker._cameraBounds, 0);
    worker._frameCamValid = true;
    quietWarnings(() => {
      worker.refreshActiveDecorationSnapshot();
      worker.resolveAttachedDecorations(1000 / 60);
      worker._frameCamValid = true;
      worker.updateDecorationScreen();
      worker._swayKernelCount();
    });
    onFrame(f, worker);
  }
  return worker;
}

function quietWarnings(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    fn();
  } finally {
    console.warn = warn;
  }
}

const sorted = (list, count) => Array.from(list.subarray(0, count)).sort((a, b) => a - b);

/** What a frame leaves, as plain arrays. */
function capture(worker, n) {
  const snapCount = worker._activeDecorationSnapshotCount;
  const visible = worker.visibleDecorationsData;
  const snap = Array.from(worker._activeDecorationSnapshot.subarray(0, snapCount));
  const indexed = worker._decoIndexedCopy === worker._decoSnapshotCopies;
  const swaying = worker._swayingCopy === worker._decoSnapshotCopies && worker._swayingDecorations !== null;
  return {
    snap,
    visible: Array.from(visible.subarray(1, 1 + visible[0])),
    flags: Array.from(D.isItOnScreen.subarray(0, n)),
    x: Array.from(D.x.subarray(0, n)),
    y: Array.from(D.y.subarray(0, n)),
    rotC: Array.from(D.rotC.subarray(0, n)),
    attached: Array.from(worker._attachedDecorationSnapshot.subarray(0, worker._attachedDecorationSnapshotCount)),
    // The outside list where the index is the snapshot's; its members against the snapshot's outside ones.
    outside: indexed ? sorted(worker._decoOutside, worker._decoOutsideCount) : null,
    swaying: swaying ? sorted(worker._swayingDecorations, worker._swayingCount).filter((i) => D.sway[i] !== SWAY_OFF) : null,
    snapPosOk: indexed ? snap.every((i, k) => worker._decoSnapPos[i] === k) : true,
  };
}

for (const [n, label] of [[3000, '16-bit slots'], [70000, '32-bit slots']]) {
  test(`E-650: replaying the list's changes leaves what copying it leaves, frame after frame (${label})`, async () => {
    const frames = n > 65535 ? 120 : 400;
    const copied = [];
    await play(n, false, 0x650 + n, frames, (f, w) => copied.push(capture(w, n)));
    let replays = 0;
    const worker = await play(n, true, 0x650 + n, frames, (f, w) => {
      const got = capture(w, n);
      const want = copied[f];
      const where = `frame ${f}`;
      assert.deepEqual(got.snap, want.snap, `${where}: the snapshot`);
      assert.deepEqual(got.visible, want.visible, `${where}: the visible list`);
      assert.deepEqual(got.flags, want.flags, `${where}: the flags`);
      assert.deepEqual(got.x, want.x, `${where}: x`);
      assert.deepEqual(got.y, want.y, `${where}: y`);
      assert.deepEqual(got.rotC, want.rotC, `${where}: rotC`);
      assert.deepEqual(got.attached, want.attached, `${where}: the attached list`);
      assert.ok(got.snapPosOk, `${where}: each decoration's row`);
      // The outside list's members: the snapshot's decorations outside the grid (more is allowed only for one that
      // spawned between the list and the grid, none here: one thread).
      if (got.outside !== null) {
        const expected = got.snap.filter((i) => DecorationSpatial.cellOf[i] < 0).sort((a, b) => a - b);
        assert.deepEqual(got.outside, expected, `${where}: the outside list`);
      }
      if (got.swaying !== null) {
        const expected = got.snap.filter((i) => D.sway[i] !== SWAY_OFF).sort((a, b) => a - b);
        assert.deepEqual(got.swaying, expected, `${where}: the swaying list`);
      }
      replays = w._decoReplays;
    });
    assert.ok(replays > frames / 3, `the changes were replayed (${replays} of ${frames} frames)`);
    assert.ok(worker._decoSnapshotCopies > replays, 'and the list copied after a burst or a clear');
  });
}

test('E-203: with the GPU copy, the screen test and the sway list hold the decorations the CPU draws alone; N-672: the changes are replayed', async () => {
  const n = 3000;
  const frames = 200;
  const bits = Layer._spriteQueueBits;
  const elsewhere = ELSEWHERE;
  try {
    const all = [];
    await play(n, true, 0x203e, frames, (f, w) => all.push(capture(w, n)), { layered: true });
    // N-672: the same game on the GPU path without the ring: every change copies the list.
    const copied = [];
    await play(n, false, 0x203e, frames, (f, w) => copied.push(capture(w, n)), { gpu: true, layered: true });
    let tested = 0;
    let replays = 0;
    let copiesAtStart = 0;
    const worker = await play(n, true, 0x203e, frames, (f, w) => {
      // The first frame copies the list (nothing to replay on yet): the copies are counted from there.
      if (f === 0) copiesAtStart = w._decoSnapshotCopies;
      const got = capture(w, n);
      const want = all[f];
      const where = `frame ${f}`;
      assert.deepEqual(got.snap, want.snap, `${where}: the snapshot`);
      const cpu = (i) => !decorationOnGpu(i, elsewhere);
      assert.deepEqual(got.visible, want.visible.filter(cpu), `${where}: the visible list, the CPU's alone`);
      assert.deepEqual(got.attached, want.snap.filter(cpu), `${where}: the CPU's list, in the snapshot's order`);
      if (got.swaying !== null) {
        const expected = got.snap.filter((i) => D.sway[i] !== SWAY_OFF && cpu(i)).sort((a, b) => a - b);
        assert.deepEqual(got.swaying, expected, `${where}: the swaying list`);
      }
      // N-672: what the copies left, frame for frame.
      const copy = copied[f];
      assert.deepEqual(got.visible, copy.visible, `${where}: the visible list, as copying leaves it`);
      assert.deepEqual(got.flags, copy.flags, `${where}: the flags, as copying leaves them`);
      assert.deepEqual(got.x, copy.x, `${where}: x, as copying leaves it`);
      assert.deepEqual(got.y, copy.y, `${where}: y, as copying leaves it`);
      assert.deepEqual(got.rotC, copy.rotC, `${where}: rotC, as copying leaves it`);
      assert.deepEqual(got.attached, copy.attached, `${where}: the CPU's list, as copying leaves it`);
      tested += got.visible.length;
      replays = w._decoReplays;
    }, { gpu: true, layered: true });
    assert.ok(tested > frames, 'decorations drawn elsewhere were in view');
    assert.ok(replays > frames / 3, `the changes were replayed on the GPU path (${replays} of ${frames} frames)`);
    const copies = worker._decoSnapshotCopies - copiesAtStart - replays;
    assert.ok(copies > 0 && copies < frames / 4, `and the list copied whole after a burst or a clear (${copies} times)`);
  } finally {
    Layer._spriteQueueBits = bits;
  }
});

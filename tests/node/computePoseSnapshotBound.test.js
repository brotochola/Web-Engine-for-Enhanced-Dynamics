import test from 'node:test';
import assert from 'node:assert/strict';

import { PixiCustomLayers } from '../../src/render/pixi/customLayers.js';
import { POSE_SLOTS, POSE_SYNC, POSE_SYNC_BYTES, poseSlotOf } from '../../src/util/poseSlots.js';

// E-491: the compute layers' pose snapshot copies only the slots below physics' body high-water (the pose sync's word
// 4) and still holds, every frame, what a copy of every slot held: the slots past the high-water were never published.

function makeWorld(n) {
  // The pose ring's slots (src/util/poseSlots.js).
  const sab = new SharedArrayBuffer(POSE_SLOTS * n * 16);
  const poseBuffers = Array.from({ length: POSE_SLOTS }, (_, b) => {
    const at = b * n * 16;
    return {
      x: new Float32Array(sab, at, n),
      y: new Float32Array(sab, at + n * 4, n),
      rotC: new Float32Array(sab, at + n * 8, n),
      rotS: new Float32Array(sab, at + n * 12, n),
    };
  });
  const worker = {
    poseCapacity: n,
    poseBuffers,
    poseSync: new Int32Array(new SharedArrayBuffer(POSE_SYNC_BYTES)),
    _poseX: null, _poseY: null, _poseRotC: null, _poseRotS: null,
    _prevPoseX: null, _prevPoseY: null, _prevPoseRotC: null, _prevPoseRotS: null,
  };
  return worker;
}

/** What physics' publish of `frame` does: every body slot's pose into the frame's buffer, then the frame number. */
function publish(worker, frame, bodies, seed) {
  const buf = worker.poseBuffers[poseSlotOf(frame)];
  let s = seed;
  for (const i of bodies) {
    s = (s * 1103515245 + 12345) >>> 0;
    buf.x[i] = s / 65536;
    buf.y[i] = (s >>> 7) / 3;
    buf.rotC[i] = ((s >>> 3) & 1023) / 1023;
    buf.rotS[i] = -((s >>> 5) & 1023) / 1023;
  }
  worker.poseSync[0] = frame;
}

/** AbstractWorker._latchPose for a ready frame. */
function latch(worker, ready) {
  const cur = worker.poseBuffers[poseSlotOf(ready)];
  worker._poseX = cur.x; worker._poseY = cur.y; worker._poseRotC = cur.rotC; worker._poseRotS = cur.rotS;
  const prev = ready >= 2 ? worker.poseBuffers[poseSlotOf(ready - 1)] : null;
  worker._prevPoseX = prev ? prev.x : null;
  worker._prevPoseY = prev ? prev.y : null;
  worker._prevPoseRotC = prev ? prev.rotC : null;
  worker._prevPoseRotS = prev ? prev.rotS : null;
}

const KEYS = [
  ['poseX', '_poseX'], ['poseY', '_poseY'], ['poseRotC', '_poseRotC'], ['poseRotS', '_poseRotS'],
  ['prevPoseX', '_prevPoseX'], ['prevPoseY', '_prevPoseY'], ['prevPoseRotC', '_prevPoseRotC'], ['prevPoseRotS', '_prevPoseRotS'],
];

/** The snapshot is a private copy equal, bit for bit, to the latched buffers (what the copy of every slot gave). */
function assertWholeCopy(layers, worker, where) {
  const pose = layers.computePose;
  for (const [key, live] of KEYS) {
    if (worker[live] === null) {
      assert.equal(pose[key], null, `${where}: ${key}`);
      continue;
    }
    assert.notEqual(pose[key], worker[live], `${where}: ${key} is a copy`);
    assert.deepEqual(new Uint32Array(pose[key].buffer), new Uint32Array(worker[live].slice().buffer), `${where}: ${key}`);
  }
}

test('the snapshot below the body high-water equals a copy of every slot, frame after frame, as bodies come', () => {
  const N = 300;
  const worker = makeWorld(N);
  const layers = new PixiCustomLayers(worker);
  layers.list = [{ compute: {} }];
  const bodies = [];
  let copied = 0;
  for (let frame = 1; frame <= 40; frame++) {
    // Bodies made in bursts, in pool order with gaps; the high-water goes up before the publish that holds them.
    if (frame % 7 === 1) {
      const from = bodies.length ? bodies[bodies.length - 1] + 3 : 0;
      for (let i = from; i < from + 25 && i < N; i += 2) bodies.push(i);
      Atomics.store(worker.poseSync, 4, bodies[bodies.length - 1] + 1);
    }
    // A spawn without a body past the high-water drops its slot's rotation in both buffers (invalidatePoseSlot).
    const loose = N - 1 - (frame % 13);
    for (const buf of worker.poseBuffers) {
      buf.rotC[loose] = 0;
      buf.rotS[loose] = 0;
    }
    publish(worker, frame, bodies, frame * 977);
    latch(worker, frame);
    layers.snapshotComputePose();
    if (layers._poseCopyBound < N && !layers._poseCopyFresh) copied++;
    assertWholeCopy(layers, worker, `frame ${frame}`);
  }
  assert.ok(layers._poseCopyBound < N, 'the bound is the high-water, not the capacity');
  assert.ok(copied > 0);
});

test('a new scene on new buffers, its high-water back to 0: the snapshot forgets the last scene', () => {
  const N = 64;
  const first = makeWorld(N);
  const layers = new PixiCustomLayers(first);
  layers.list = [{ compute: {} }];
  const all = Array.from({ length: N }, (_, i) => i);
  Atomics.store(first.poseSync, 4, N);
  for (let f = 1; f <= 3; f++) {
    publish(first, f, all, f);
    latch(first, f);
    layers.snapshotComputePose();
  }
  const second = makeWorld(N);
  Object.assign(first, { poseBuffers: second.poseBuffers, poseSync: second.poseSync });
  for (let f = 1; f <= 4; f++) {
    if (f === 3) Atomics.store(first.poseSync, 4, 5);
    publish(first, f, f >= 3 ? [0, 2, 4] : [], 50 + f);
    latch(first, f);
    layers.snapshotComputePose();
    assertWholeCopy(layers, first, `second scene, frame ${f}`);
  }
});

test('without the high-water word (a sync buffer of four words) every slot is copied', () => {
  const N = 32;
  const worker = makeWorld(N);
  worker.poseSync = new Int32Array(new SharedArrayBuffer(16));
  const layers = new PixiCustomLayers(worker);
  layers.list = [{ compute: {} }];
  const all = Array.from({ length: N }, (_, i) => i);
  for (let f = 1; f <= 3; f++) {
    publish(worker, f, all, f);
    latch(worker, f);
    layers.snapshotComputePose();
    assertWholeCopy(layers, worker, `frame ${f}`);
  }
  assert.equal(layers._poseCopyBound, N);
});

test("physics' addDenseBody publishes one past the highest slot that ever held a body, and never lowers it", async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
  const from = src.indexOf('  function addDenseBody(');
  const to = src.indexOf('\n  }\n', from) + 4;
  assert.ok(from > 0 && to > from);
  const poseSync = new Int32Array(new SharedArrayBuffer(20));
  // POSE_SYNC: weedjsPost.js imports it (poseSlots.js).
  const make = new Function('poseSync', 'POSE_SYNC', `
    let bodySlotHighWater = 0, denseCount = 0;
    const densePositions = new Int32Array(64).fill(-1), denseList = new Int32Array(64);
    ${src.slice(from, to)}
    return addDenseBody;`);
  const add = make(poseSync, POSE_SYNC);
  add(3);
  assert.equal(poseSync[4], 4);
  add(40);
  assert.equal(poseSync[4], 41);
  add(7);
  assert.equal(poseSync[4], 41);
});

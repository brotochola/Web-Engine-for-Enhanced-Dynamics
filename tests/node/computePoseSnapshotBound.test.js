import test from 'node:test';
import assert from 'node:assert/strict';

import { PixiCustomLayers } from '../../src/render/pixi/customLayers.js';
import { bumpBodyGeneration } from '../../src/box2d/box2dBodySync.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { POSE_SLOTS, POSE_SYNC, POSE_SYNC_BYTES, poseSlotOf } from '../../src/util/poseSlots.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

// E-491: the compute layers' pose snapshot copies only the slots below physics' body high-water (the pose sync's word
// 4) and still holds, every frame, what a copy of every slot held: the slots past the high-water were never published.
// The snapshot tests play physics' publish; the last test runs the physics worker whole for the high-water it writes.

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

test("physics publishes one past the highest slot that ever held a body, and never lowers it", () => {
  // The physics worker booted whole on the shipped WASM (physicsWorkerBodies.mjs), the scene's pose ring in Box2D's
  // memory as a scene places it: a body made writes the pose sync's high-water before any publish holds it.
  const n = 48;
  const options = { physics: { gravity: { x: 0, y: 0 } } };
  const w = bootPhysicsBodies(n, options, (worker) => {
    const malloc = worker.fn('malloc');
    options.posePublish = {
      data: Array.from({ length: POSE_SLOTS }, () => worker.memory.buffer),
      dataByte: Array.from({ length: POSE_SLOTS }, () => malloc(n * 16)),
      sync: new SharedArrayBuffer(POSE_SYNC_BYTES),
      capacity: n,
    };
    // What a scene before this one left: the boot starts the count again.
    new Int32Array(options.posePublish.sync)[POSE_SYNC.HIGH_WATER] = 99;
  });
  try {
    const poseSync = new Int32Array(options.posePublish.sync);
    const highWater = () => Atomics.load(poseSync, POSE_SYNC.HIGH_WATER);
    assert.equal(highWater(), 0);
    const box = (e) => {
      Transform.x[e] = 20 * e;
      Collider.active[e] = 1;
      Collider.shapeType[e] = ShapeType.Box;
      Collider.width[e] = 4;
      Collider.height[e] = 4;
    };
    w.spawn(3, box);
    w.step();
    assert.equal(highWater(), 4);
    w.spawn(40, box);
    w.step();
    assert.equal(highWater(), 41);
    w.spawn(7, box);
    w.step();
    assert.equal(highWater(), 41);
    // Slot 40's body ends (a despawn), and the slot's next life makes another.
    Transform.active[40] = 0;
    Collider.active[40] = 0;
    bumpBodyGeneration(40);
    w.step();
    assert.equal(highWater(), 41);
    w.spawn(40, box);
    w.step();
    assert.equal(highWater(), 41);
  } finally {
    w.release();
  }
});

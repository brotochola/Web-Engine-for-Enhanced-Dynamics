/**
 * Pose backpressure: while a reader still holds the frame the next publish would overwrite (src/util/poseSlots.js),
 * physics keeps stepping with the frame's whole dt and skips only the publish, counted (POSE_SKIP_TOTAL of
 * POSE_PUBLISH_TOTAL); the next free frame publishes the newest pose. Driven on the physics worker as shipped
 * (physicsWorkerBodies.mjs: physicsHost.js and weedjsPost.js on the Box2D WASM), with the scene's pose ring in Box2D's
 * memory and one falling body; pre-render's CONSUMED word held back plays a reader that stays on one frame. N-701:
 * pre-render takes the frame of the vsync before, so physics publishes ahead of the frame it took, up to the slot of the
 * one before it (its previous). When the guard blocks for each reader's word is posePublish.wasm.test.js's.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { PHYSICS_STATS as PS } from '../../src/util/workersUtils.js';
import { POSE_SLOTS, POSE_SYNC, POSE_SYNC_BYTES, poseSlotOf } from '../../src/util/poseSlots.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

const N = 4;
const BALL = 1;

/**
 * A worker with the scene's pose ring (x, y, rotC, rotS a column each, every slot in Box2D's memory) and stats buffer,
 * gravity down, and one ball falling from (100, 100).
 */
function fallingBall(collectDetailedStats) {
  const stats = new Float32Array(new SharedArrayBuffer(PS.STRIDE_FLOATS * 4));
  const options = {
    config: {
      worldWidth: 2048,
      worldHeight: 2048,
      physics: { numberOfPhysicsWorkers: 1, gravity: { x: 0, y: 600 } },
      debug: { collectDetailedStats },
    },
    buffers: { physicsStats: stats.buffer },
  };
  let ring = null;
  const w = bootPhysicsBodies(N, options, (worker) => {
    const malloc = worker.fn('malloc');
    const dataByte = Array.from({ length: POSE_SLOTS }, () => malloc(N * 16));
    ring = { sync: new SharedArrayBuffer(POSE_SYNC_BYTES), data: dataByte.map(() => worker.memory.buffer), dataByte, capacity: N };
    options.posePublish = ring;
  });
  w.spawn(BALL, (e) => {
    RigidBody.active[e] = 1;
    RigidBody.static[e] = 0;
    Collider.active[e] = 1;
    Collider.setShapeType(e, ShapeType.Circle);
    Collider.radius[e] = 10;
    Transform.x[e] = 100;
    Transform.y[e] = 100;
  });
  const sync = new Int32Array(ring.sync);
  return {
    ...w,
    sync,
    stats,
    /** The ball's y in the slot frame `frame` was published into. */
    publishedY: (frame) => new Float32Array(w.memory.buffer, ring.dataByte[poseSlotOf(frame)] + N * 4, N)[BALL],
    counts: () => [stats[PS.POSE_SKIP_TOTAL], stats[PS.POSE_PUBLISH_TOTAL]],
  };
}

/** The frames of the held run: the ring filled up to pre-render's previous, two blocked, one published again. */
const FRAMES = POSE_SLOTS + 2;

test('physics keeps stepping; a blocked pose publish is skipped and counted, and dt is not zeroed', () => {
  for (const collectDetailedStats of [false, true]) {
    const label = `detailed stats ${collectDetailedStats}`;
    // Where the ball is after each of FRAMES frames when pre-render takes every frame (no publish is ever blocked).
    const free = fallingBall(collectDetailedStats);
    const ys = [];
    try {
      for (let f = 0; f < FRAMES; f++) {
        free.step();
        assert.equal(free.sync[POSE_SYNC.READY], f + 1, `${label}: nothing held, every frame is published`);
        Atomics.store(free.sync, POSE_SYNC.CONSUMED, f + 1);
        ys.push(Transform.y[BALL]);
      }
      assert.deepEqual(free.counts(), [0, FRAMES], label);
      assert.ok(ys[0] > 100 && ys.every((y, f) => f === 0 || y > ys[f - 1]), `${label}: the ball falls (${ys})`);
    } finally {
      free.release();
    }

    const held = fallingBall(collectDetailedStats);
    try {
      held.step();
      assert.equal(held.sync[POSE_SYNC.READY], 1, `${label}: the first frame is published`);
      // Pre-render takes frame 1 and stays on it: physics publishes ahead, up to the slot before frame 1's.
      Atomics.store(held.sync, POSE_SYNC.CONSUMED, 1);
      const last = POSE_SLOTS - 1;
      for (let f = 2; f <= last; f++) {
        held.step();
        assert.equal(held.sync[POSE_SYNC.READY], f, `${label}: frame ${f} is published ahead of the one taken`);
      }
      // The next would go into the slot of pre-render's previous: the next two frames step the world and publish nothing.
      for (let f = last + 1; f <= last + 2; f++) {
        held.step();
        assert.equal(held.sync[POSE_SYNC.READY], last, `${label}: frame ${f} is not published`);
        assert.equal(Transform.y[BALL], ys[f - 1], `${label}: frame ${f} stepped the world with the frame's whole dt`);
      }
      assert.equal(held.publishedY(1), ys[0], `${label}: frame 1's pose is what readers hold`);
      assert.deepEqual(held.counts(), [2, last + 2], `${label}: 2 skipped of ${last + 2}`);
      // Pre-render takes frame 2: the next frame publishes the newest pose.
      Atomics.store(held.sync, POSE_SYNC.CONSUMED, 2);
      held.step();
      assert.equal(held.sync[POSE_SYNC.READY], last + 1, `${label}: the next free frame publishes`);
      assert.equal(held.publishedY(last + 1), ys[FRAMES - 1], `${label}: the published pose is the newest`);
      assert.deepEqual(held.counts(), [2, FRAMES], label);
    } finally {
      held.release();
    }
  }
});

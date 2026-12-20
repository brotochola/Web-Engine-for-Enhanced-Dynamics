import test from 'node:test';
import assert from 'node:assert/strict';
import { bootPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { PHYSICS_STATS, ShapeType } from '../../src/box2d/box2dConstants.js';
import { enqueueFrameMark, enqueueMoveKinematic, enqueueSetTransform } from '../../src/box2d/box2dCommandRing.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';
import { TIME_ORIGIN } from '../../src/util/frameClock.js';
import { box2dQueryAABBAsync } from '../../src/box2d/box2dQueryAabb.js';
import { bindMovedBodies, getMovedBodiesViews } from '../../src/box2d/box2dMovedBodies.js';

// N-81. A frame at a time scale of 0 (a game's hitstop, the editor's held world) steps nothing, and the physics host
// skipped it whole: what logic spawned, despawned, teleported or joined in it reached Box2D only at the next step, so
// Box2D's ray, AABB and overlap queries missed it, and the spatial grid's movers path missed its teleports. The host now
// runs weedjsPost.js's weedjsSyncPaused on such a frame: what a step does around stepping, with no step. These run the
// physics worker whole on the shipped WASM (physicsWorkerVm.mjs, physicsWorkerBodies.mjs) at the time scale the scene's
// clock word gives it: its frame loop and manual step, its paused sync, the queries a logic worker asks, the moved list
// and the pose it publishes.

test("the host's frame loop and its manual step sync the paused world when the scaled dt is 0, and step a running one", () => {
  // The physics worker booted whole at a time scale; 'start' runs one frame of its loop, 'step' one manual step.
  const frame = (clockScale, message) => {
    const { context, send, posted } = bootPhysicsWorker({ clockScale });
    assert.equal(typeof context.weedjsSyncPaused, 'function', 'weedjsPost.js hands the host its paused sync');
    const calls = [];
    for (const name of ['weedjsSyncPaused', 'weedjsDoStep']) {
      const shipped = context[name];
      context[name] = (...args) => {
        calls.push(name);
        return shipped(...args);
      };
    }
    send(message);
    assert.deepEqual(posted.filter((m) => m.msg === 'error'), [], 'the frame ran through');
    if (message.msg === 'step') assert.deepEqual(posted.at(-1), { msg: 'stepDone', id: message.id }, 'a paused step is answered');
    return calls;
  };
  for (const message of [{ msg: 'start' }, { msg: 'step', deltaTime: 1000 / 60, id: 7 }]) {
    assert.deepEqual(frame(0, message), ['weedjsSyncPaused'], `${message.msg} at a time scale of 0`);
    assert.deepEqual(frame(1, message), ['weedjsDoStep'], `${message.msg} at a time scale of 1`);
  }
});

const ALL = 0xffffffff;

/**
 * The physics worker with `n` entities on the shipped WASM, its time scale word at 0 (`scale[0]` sets it), its stats and
 * its moved list read as the spatial worker reads them.
 */
function pausedWorld(n = 12) {
  const clockData = new SharedArrayBuffer(4);
  const scale = new Float32Array(clockData);
  const physicsStats = new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE);
  const w = bootPhysicsBodies(n, { physics: { gravity: { x: 0, y: 600 } }, buffers: { clockData, physicsStats } });
  bindMovedBodies(w.ready.movedSab);
  const stats = new Float32Array(physicsStats);
  return {
    ...w,
    scale,
    /** Pose publishes so far (each one a frame's pose handed to the renderers). */
    poses: () => stats[PHYSICS_STATS.POSE_PUBLISH_TOTAL],
    /** The moved list's generation, and its entities sorted. */
    moved() {
      const v = getMovedBodiesViews();
      return { generation: v.generation, list: Array.from(v.movedList.subarray(0, v.count)).sort((a, b) => a - b) };
    },
    /** The entities a logic worker's AABB query finds, answered when the worker services its queries. */
    query(x0, y0, x1, y1) {
      const results = new Int32Array(16);
      return box2dQueryAABBAsync(x0, y0, x1, y1, results, { categoryBits: 1, maskBits: ALL })
        .then((count) => Array.from(results.subarray(0, count)).sort((a, b) => a - b));
    },
    release() {
      bindMovedBodies(null);
      w.release();
    },
  };
}

/** A 20 px circle at (x, y): dynamic, static or kinematic, moving at (vx, 0). */
const ball = (x, y, { type = 'dynamic', vx = 0 } = {}) => (e) => {
  RigidBody.active[e] = 1;
  RigidBody.static[e] = type === 'static' ? 1 : 0;
  RigidBody.kinematic[e] = type === 'kinematic' ? 1 : 0;
  RigidBody.mass[e] = 1;
  RigidBody.vx[e] = vx;
  Collider.active[e] = 1;
  Collider.shapeType[e] = ShapeType.Circle;
  Collider.radius[e] = 10;
  Collider.collisionMask[e] = ALL;
  Transform.x[e] = x;
  Transform.y[e] = y;
};

test('a body spawned while paused is in Box2D before the queries are answered, its pose goes out, and nothing moves', async () => {
  const w = pausedWorld();
  try {
    const before = w.moved().generation;
    w.spawn(3, ball(500, 400, { vx: 60 }));
    const found = w.query(490, 390, 510, 410);
    w.step();
    assert.deepEqual(await found, [3], 'the query asked before the frame finds the body it made');
    assert.deepEqual(w.moved(), { generation: before + 1, list: [3] }, 'the new body goes out in the moved list');
    assert.equal(w.poses(), 1, 'and its pose with it');
    assert.deepEqual([Transform.x[3], Transform.y[3], RigidBody.vx[3]], [500, 400, 60], 'no step: it did not move');
  } finally {
    w.release();
  }
});

test('a teleport while paused goes out in the moved list, alone, with its previous pose, and is spent', async () => {
  const w = pausedWorld();
  try {
    // Running: two static balls, a kinematic one and one moving, made by a step.
    w.scale[0] = 1;
    w.spawn(5, ball(100, 100, { type: 'static' }));
    w.spawn(9, ball(200, 100, { type: 'static' }));
    w.spawn(6, ball(300, 100, { type: 'kinematic' }));
    w.spawn(2, ball(400, 100, { vx: 60 }));
    w.step();
    const x2 = Transform.x[2];

    // Paused: logic teleports 5 and 9 (the column and its command, as a setter sends them) and moves 6 by its target.
    w.scale[0] = 0;
    const posesBefore = w.poses();
    Transform.x[5] = 700;
    assert.ok(enqueueSetTransform(5, 700, 100, 1, 0));
    Transform.y[9] = 600;
    assert.ok(enqueueSetTransform(9, 200, 600, 1, 0));
    assert.ok(enqueueMoveKinematic(6, 350, 150, 1, 0));
    const found = w.query(690, 90, 710, 110);
    w.step();
    assert.deepEqual(w.moved().list, [5, 6, 9], 'the teleports, and no body moved by itself');
    assert.deepEqual(await found, [5], 'the query finds 5 where it went');
    assert.deepEqual([Transform.x[6], Transform.y[6]], [350, 150], 'a paused frame places a kinematic body at its target');
    assert.deepEqual([RigidBody.px[5], RigidBody.py[9], RigidBody.px[6]], [700, 600, 350],
      'the previous pose is the new one: the renderers jump there, nothing sweeps');
    assert.equal(Transform.x[2], x2, 'the moving ball stood still');
    assert.equal(w.poses(), posesBefore + 1, 'the pose went out');

    const { generation } = w.moved();
    w.step();
    assert.equal(w.moved().generation, generation, 'the next paused frame publishes no teleport again');
    w.scale[0] = 1;
    w.step();
    assert.deepEqual(w.moved().list.filter((e) => e === 5 || e === 9), [], 'nor does the next step');
  } finally {
    w.release();
  }
});

test("a paused frame whose ring holds only logic's frame marks publishes nothing", () => {
  const w = pausedWorld();
  try {
    w.spawn(4, ball(800, 800, { vx: 60 }));
    w.step();
    const { generation } = w.moved();
    const poses = w.poses();
    // N-701: each logic frame marks its start in the ring, paused or not; a mark is not a command.
    assert.ok(enqueueFrameMark(poseTimeOf(TIME_ORIGIN + 1000)));
    assert.ok(enqueueFrameMark(poseTimeOf(TIME_ORIGIN + 1016.7)));
    w.step();
    assert.equal(w.poses(), poses, 'no pose');
    assert.equal(w.moved().generation, generation, 'no moved list');
  } finally {
    w.release();
  }
});

test('a paused frame that changes nothing answers the queries and publishes nothing', async () => {
  const w = pausedWorld();
  try {
    w.spawn(4, ball(800, 800, { vx: 60 }));
    w.step();
    const { generation } = w.moved();
    const poses = w.poses();
    const found = w.query(790, 790, 810, 810);
    w.step();
    assert.deepEqual(await found, [4]);
    assert.equal(w.moved().generation, generation, 'no moved list');
    assert.equal(w.poses(), poses, 'no pose');
    assert.deepEqual([Transform.x[4], RigidBody.px[4]], [800, 800]);
  } finally {
    w.release();
  }
});

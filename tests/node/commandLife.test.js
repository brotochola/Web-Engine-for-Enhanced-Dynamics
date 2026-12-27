// What was asked of an entity's body (a velocity, an impulse, a kinematic target) waits in the command ring for the
// physics step. An entity that despawned meanwhile leaves its slot to the next one of its class, often at once (the
// free list gives back the last slot): that one's new body took the dead one's commands. A platform that despawned at
// the end of its way and spawned again at the start was driven to the end in one step.
//
// Each command carries the life its entity had when it was asked (Transform.life, which a despawn moves), and the
// physics step's drain leaves out the body commands of a life that ended. The first test runs a real logic world
// (saveWorld.mjs) and reads the stamps in its ring; the second runs the physics worker as shipped
// (physicsWorkerBodies.mjs) on bodies a dead life asked things of; the last is the drain's side of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld } from '../helpers/saveWorld.mjs';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { STATE_CHANNEL_COUNT } from '../../src/box2d/box2dConstants.js';
import {
  bindCommandRing,
  createCommandRingSab,
  drainCommandRing,
  enqueueExplode,
  enqueueMoveKinematic,
  enqueueSetVelocity,
  isCommandRingBound,
  lifeStamp,
} from '../../src/box2d/box2dCommandRing.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { teardownSceneSharedState } from '../../src/util/sceneSharedBuffers.js';

const N = 2;

test("a dead entity's velocity, impulse and kinematic target are told apart from the next entity's in its slot", async () => {
  class Lift extends GameObject {
    static components = [RigidBody, Collider];
    onSpawned() {
      this.isKinematic = true;
      RigidBody.applyImpulse(this.index, 7, 0);
    }
  }
  const { scene, logic } = await buildSaveWorld([{ class: Lift, pool: N, live: 0 }], { config: { logic: { numberOfLogicWorkers: 1 } } });
  const commandSab = createCommandRingSab(64);
  logic.reportReady = () => {}; // this world has no page to load
  // As physics posts it: its pose channels and its command ring.
  logic.handleCustomMessage({
    msg: 'box2dReady',
    sab: new SharedArrayBuffer(N * STATE_CHANNEL_COUNT * 4),
    channelOffsets: Array.from({ length: STATE_CHANNEL_COUNT }, (_, k) => k * N),
    bodyCapacity: N,
    sleepingByteOffset: -1,
    commandSab,
  });
  let asked = [];
  const handlers = {
    takeBodyCommand: () => 0, // one of a life that ended
    setVelocity: (e, vx, vy) => asked.push(['velocity', e, vx, vy]),
    applyImpulse: (e, ix, iy) => asked.push(['impulse', e, ix, iy]),
    moveKinematic: (e, x, y) => asked.push(['target', e, x, y]),
  };
  const drain = () => {
    asked = [];
    drainCommandRing(new Int32Array(commandSab), new Float32Array(commandSab), handlers, 0, Transform.life);
    return asked;
  };
  try {
    const first = GameObject._spawnAt(Lift, { x: 0, y: 0 }, -1, false);
    const lift = GameObject._instanceOf(Lift, first);
    lift.moveKinematicTo(500, 0);
    assert.deepEqual(drain(), [['impulse', first, 7, 0], ['target', first, 500, 0]], 'the living one is driven');

    // The end of the way: its last steps, then it goes and another starts, all before the next physics step.
    lift.setVelocity(30, 0);
    RigidBody.applyImpulse(first, 900, 0);
    lift.moveKinematicTo(510, 0);
    Lift.despawn(first);
    assert.equal(GameObject._spawnAt(Lift, { x: 0, y: 0 }, -1, false), first, 'the same slot');
    GameObject._instanceOf(Lift, first).moveKinematicTo(10, 0);
    assert.deepEqual(drain(), [['impulse', first, 7, 0], ['target', first, 10, 0]], "only the new one's own");

    teardownSceneSharedState(scene);
    assert.equal(isCommandRingBound(), false, "the scene's end lets go of the ring, and of Transform.life with it");
  } finally {
    bindCommandRing(null);
  }
});

/** Entity e's body components: a 10 px box at (x, y), kinematic or dynamic, touching nothing. */
const box = (x, y, kinematic) => (e) => {
  RigidBody.active[e] = 1;
  RigidBody.static[e] = 0;
  RigidBody.kinematic[e] = kinematic ? 1 : 0;
  RigidBody.mass[e] = kinematic ? 0 : 1;
  Collider.active[e] = 1;
  Collider.shapeType[e] = ShapeType.Box;
  Collider.width[e] = 10;
  Collider.height[e] = 10;
  Collider.collisionMask[e] = 0;
  Transform.x[e] = x;
  Transform.y[e] = y;
};

test("the physics step gives a body none of what a dead entity in its slot asked for", () => {
  // The physics worker on the shipped WASM, no gravity; its command ring bound with Transform.life, as a logic worker
  // binds it at box2dReady.
  const w = bootPhysicsBodies(N);
  bindCommandRing(w.ready.commandSab, Transform.life);
  try {
    const BOX = 0;
    const LIFT = 1;
    w.spawn(BOX, box(0, 0, false));
    w.spawn(LIFT, box(0, 50, true));
    w.step();
    enqueueMoveKinematic(LIFT, 500, 50, 1, 0);
    w.step();
    assert.ok(Math.abs(Transform.x[LIFT] - 500) < 1e-3, `the living lift is driven: ${Transform.x[LIFT]}`);

    // Their last asks, then both go and others start in their slots, all before the next physics step.
    enqueueSetVelocity(BOX, 30, 0);
    RigidBody.applyImpulse(BOX, 900, 0);
    enqueueMoveKinematic(LIFT, 0, 50, 1, 0);
    for (const e of [BOX, LIFT]) Transform.endLife(e);
    w.spawn(BOX, box(100, 0, false));
    w.spawn(LIFT, box(200, 50, true));
    RigidBody.applyImpulse(BOX, 0, 6); // the new box's own (a mass of 1: 6 px/s)
    const from = w.wasmCalls.length;
    w.step();

    assert.equal(RigidBody.vx[BOX], 0, "neither the dead one's velocity nor its impulse");
    assert.ok(Math.abs(RigidBody.vy[BOX] - 6) < 1e-3, `the new one's own impulse: ${RigidBody.vy[BOX]}`);
    assert.ok(Math.abs(Transform.x[BOX] - 100) < 1e-3, `where the new one started: ${Transform.x[BOX]}`);
    assert.equal(Transform.x[LIFT], 200, "the new lift is not driven to the dead one's target");
    const impulses = w.wasmCalls.slice(from).filter((c) => c[0].startsWith('body_apply_linear_impulse'));
    assert.deepEqual(impulses.map((c) => c.slice(2, 4)), [[0, 6]], "only the new one's impulse reached Box2D");

    enqueueMoveKinematic(LIFT, 210, 50, 1, 0);
    w.step();
    assert.ok(Math.abs(Transform.x[LIFT] - 210) < 1e-3, `the new lift goes to its own target: ${Transform.x[LIFT]}`);
  } finally {
    bindCommandRing(null);
    w.release();
  }
});

test("the drain asks about a body command of another life than its slot's body: taken, left out, or kept for the next drain with all that follows", () => {
  const sab = createCommandRingSab(4);
  bindCommandRing(sab, new Int32Array([0, 5, 9, 7]));
  const bodyLives = new Int32Array([0, 3, 7, 7]); // entity 3's body was made for the life it is in
  const i32 = new Int32Array(sab);
  const f32 = new Float32Array(sab);
  try {
    let answers = {};
    let seen = [];
    const handlers = {
      takeBodyCommand(entity, stamp) {
        seen.push(['asked', entity, stamp]);
        return answers[entity] ?? 1;
      },
      setVelocity: (entity, vx) => seen.push(['velocity', entity, vx]),
      explode: (mask) => seen.push(['explosion', mask]),
    };
    const drain = () => {
      seen = [];
      return [drainCommandRing(i32, f32, handlers, 0, bodyLives), seen];
    };
    // Twice around the ring's 4 slots.
    for (let lap = 0; lap < 2; lap++) {
      enqueueSetVelocity(1, 10, 0);
      enqueueExplode(3, 0, 0, 1, 1); // no body's: nobody is asked
      enqueueSetVelocity(2, 20, 0);
      enqueueSetVelocity(1, 30, 0);
      answers = { 1: 0, 2: -1 };
      assert.deepEqual(drain(), [2, [['asked', 1, lifeStamp(5)], ['explosion', 3], ['asked', 2, lifeStamp(9)]]],
        'entity 1 is left out, entity 2 waits, and what follows it with it');
      assert.deepEqual(drain(), [0, [['asked', 2, lifeStamp(9)]]], 'still not ready');
      answers = {};
      assert.deepEqual(drain(), [2, [
        ['asked', 2, lifeStamp(9)], ['velocity', 2, 20], ['asked', 1, lifeStamp(5)], ['velocity', 1, 30],
      ]]);
      enqueueSetVelocity(3, 40, 0);
      assert.deepEqual(drain(), [1, [['velocity', 3, 40]]], "one of its slot's body's own life goes in unasked");
    }
  } finally {
    bindCommandRing(null);
  }
});

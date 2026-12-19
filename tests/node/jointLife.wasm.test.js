// N-557, N-558: a joint from Joint.add* to its end, on the physics worker as shipped (the shipped WASM, its joint sync and
// the breaks it publishes: jointWorkerWorld.mjs), the scene's Joint pool in this realm as a logic worker holds it.
//
// A slider's limits were measured from wherever it stood when Box2D last made it, and every Joint.update made it again:
// a lift told to come down at its top had its lower limit there. A joint that broke never gave its slot back, and the
// two entities still counted as joined.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Joint } from '../../src/core/joint.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { remakeBody } from '../../src/box2d/box2dBodySync.js';
import { enqueueSetVelocity } from '../../src/box2d/box2dCommandRing.js';
import { bodyAt, bootJointWorker } from '../helpers/jointWorkerWorld.mjs';

const ENTITIES = 8;
const MAX_JOINTS = 4;

/** No gravity, the Joint pool of MAX_JOINTS, and the worker that steps it. */
function makeWorld() {
  const w = bootJointWorker(ENTITIES, MAX_JOINTS);
  return {
    ...w,
    box: (entity, type, x, y, angle = 0) => w.spawn(entity, bodyAt(x, y, { type, angle })),
    /** What entity.setVelocity sends the body: a command its next step applies. */
    push: (entity, vx, vy) => enqueueSetVelocity(entity, vx, vy),
    /** Whether Box2D made or let go of any joint since `from` (an index into the worker's calls). */
    remadeSince: (from) => w.calls('joint_configure', from).length + w.calls('destroy_joint', from).length > 0,
    end: () => w.release(),
  };
}

const near = (got, want, by, what) => assert.ok(Math.abs(got - want) < by, `${what}: ${got}, not ${want}`);

test("a lift's limits stay where they are when it is told to turn back, and when its joint is made again", () => {
  const w = makeWorld();
  try {
    w.box(0, 'static', 0, 0);
    w.box(1, 'dynamic', 0, 0);
    const lift = Joint.addPrismatic({
      entityA: 0, entityB: 1, axisAngle: Math.PI / 2, enableLimit: true, lowerTranslation: 0, upperTranslation: 5,
      enableMotor: true, motorSpeed: 10, maxMotorForce: 1e4,
    });
    w.steps(90);
    near(Transform.y[1], 5, 0.1, 'at its top');
    near(Transform.x[1], 0, 0.1, 'on its line');

    const from = w.wasmCalls.length;
    Joint.update(lift, { motorSpeed: -10 });
    w.steps(15);
    assert.equal(w.remadeSince(from), false, 'the same Box2D joint');
    assert.ok(w.calls('update_motor_joint', from).some((c) => c[6] === -10), 'its motor told the new speed');
    assert.ok(Transform.y[1] < 3.5, `on its way down: ${Transform.y[1]}`);

    // Its body is made again half way (a property Box2D reads only at its creation changed): the joint with it, and its
    // limits are where they were.
    const halfWay = w.wasmCalls.length;
    remakeBody(1, true);
    w.steps(90);
    assert.equal(w.calls('destroy_body', halfWay).length, 1, 'the body was made again');
    assert.equal(w.calls('joint_configure', halfWay).length, 1, 'and its joint with it');
    assert.deepEqual(w.live(), [lift]);
    near(Transform.y[1], 0, 0.1, 'at its bottom');
    Joint.update(lift, { motorSpeed: 10 });
    w.steps(90);
    near(Transform.y[1], 5, 0.1, 'at its top again');
  } finally {
    w.end();
  }
});

test("a slider goes along its axis in A's own space, through both anchors, and turns neither body", () => {
  const w = makeWorld();
  try {
    w.box(0, 'static', 10, 20, 0.6);
    w.box(1, 'dynamic', 13, 20, -0.4);
    Joint.addPrismatic({
      entityA: 0, entityB: 1, worldAnchorX: 12, worldAnchorY: 20, axisAngle: 0.5, enableMotor: true, motorSpeed: 4, maxMotorForce: 1e4,
    });
    w.steps(30);
    const dx = Transform.x[1] - 13;
    const dy = Transform.y[1] - 20;
    const slid = Math.sqrt(dx * dx + dy * dy);
    assert.ok(slid > 1, `it slid ${slid}`);
    near(Math.atan2(dy, dx), 1.1, 0.02, "A's 0.6 and the axis's 0.5");
    near(Math.atan2(Transform.rotS[1], Transform.rotC[1]), -0.4, 0.01, 'its own turn');
  } finally {
    w.end();
  }
});

test('a new motor speed changes the live joint, and the speed it has changes nothing', () => {
  const w = makeWorld();
  try {
    w.box(0, 'static', 0, 0);
    w.box(1, 'dynamic', 0, 0);
    const wheel = Joint.addRevolute({ entityA: 0, entityB: 1, enableMotor: true, motorSpeed: 2, maxMotorTorque: 1e4 });
    w.steps(5);
    near(RigidBody.angularVelocity[1], 2, 0.05, 'turning');
    const from = w.wasmCalls.length;
    const revision = Joint.revision[wheel];
    Joint.update(wheel, { enableMotor: true, motorSpeed: 2, maxMotorTorque: 1e4 });
    assert.equal(Joint.revision[wheel], revision, 'nothing changed');
    w.steps(1);
    assert.equal(w.calls('update_motor_joint', from).length, 0, 'Box2D is told nothing');
    Joint.update(wheel, { motorSpeed: -3 });
    w.steps(5);
    near(RigidBody.angularVelocity[1], -3, 0.05, 'turning back');
    assert.equal(w.remadeSince(from), false, 'the same Box2D joint');
    Joint.update(wheel, { localAnchorBX: 0.25 });
    w.steps(60);
    near(Transform.x[1] + 0.25 * Transform.rotC[1], 0, 0.02, 'held by its new anchor');
  } finally {
    w.end();
  }
});

test("a rope's length and a weld's spring change on the live joint", () => {
  const w = makeWorld();
  try {
    for (const [entity, type, x] of [[0, 'static', 0], [1, 'dynamic', 3], [2, 'static', 20], [3, 'dynamic', 20]]) w.box(entity, type, x, 0);
    const rope = Joint.addDistance({ entityA: 0, entityB: 1, length: 3 });
    const weld = Joint.addWeld({ entityA: 2, entityB: 3 });
    w.steps(2);
    const from = w.wasmCalls.length;
    Joint.update(rope, { length: 6 });
    Joint.update(weld, { linearHertz: 1, linearDampingRatio: 0.1 });
    w.steps(60);
    near(Transform.x[1], 6, 0.05, "at the rope's new length");
    w.push(3, 8, 0);
    w.steps(5);
    assert.ok(Transform.x[3] > 20.2, `the weld gives: ${Transform.x[3]}`);
    assert.equal(w.remadeSince(from), false, 'the same Box2D joints');
    assert.deepEqual(w.live(), [rope, weld].sort((a, b) => a - b));
  } finally {
    w.end();
  }
});

test('a joint that broke leaves the pool and its two entities, whoever took its slot', () => {
  const w = makeWorld();
  try {
    w.box(0, 'static', 0, 0);
    w.box(1, 'dynamic', 0, 0);
    const breakIt = () => {
      const from = w.wasmCalls.length;
      const i = Joint.addWeld({ entityA: 0, entityB: 1, forceThreshold: 0.5 });
      w.steps(2);
      w.push(1, 50, 0);
      w.steps(2);
      assert.ok(w.calls('joint_configure', from).some((c) => c[2] === i), 'Box2D made it');
      return i;
    };
    // More times than the pool has slots.
    for (let k = 0; k < 3 * MAX_JOINTS; k++) {
      const i = breakIt();
      assert.ok(i >= 0, `the pool ran out after ${k}`);
      assert.equal(w.live().includes(i), false, 'broken: Box2D let it go');
      const from = w.wasmCalls.length;
      Joint.update(i, { linearHertz: k + 1 });
      w.steps(1);
      assert.equal(w.calls('joint_configure', from).length, 0, 'an update does not mend it');
      assert.deepEqual(w.hear(), [i]);
      assert.equal(Joint.isActive(i), false);
      assert.equal(Joint.hasBetween(0, 1), false, 'the two are not joined');
      assert.equal(Joint.getJointCount(1), 0);
    }

    // The game takes it away itself and makes another before logic hears: that one stays.
    const i = breakIt();
    Joint.remove(i);
    const next = Joint.addWeld({ entityA: 0, entityB: 1 });
    assert.equal(next, i, 'the same slot');
    assert.deepEqual(w.hear(), [i]);
    assert.equal(Joint.isActive(next), true);
    w.steps(1);
    assert.deepEqual(w.live(), [next], 'and Box2D has it');
  } finally {
    w.end();
  }
});

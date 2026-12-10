// N-557, N-558: a joint from Joint.add* to its end, on the shipped Box2D module and the host's own code for it
// (weedjsPost.js: the sync of the joints and the breaks it publishes).
//
// A slider's limits were measured from wherever it stood when Box2D last made it, and every Joint.update made it again:
// a lift told to come down at its top had its lower limit there. A joint that broke never gave its slot back, and the
// two entities still counted as joined.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { Joint } from '../../src/core/joint.js';
import { Transform } from '../../src/components/transform.js';
import { EVENT_HEADER, JOINT_REVISION, JOINT_TYPE } from '../../src/box2d/box2dConstants.js';
import {
  bindJointBreakRing,
  createJointBreakRingSab,
  drainJointBreakRing,
  publishJointBreak,
} from '../../src/box2d/box2dJointBreakRing.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

const STATIC = 0;
const DYNAMIC = 1;
const ENTITIES = 8;
const MAX_JOINTS = 4;
const CH = { x: 0, y: 1, w: 5, rotC: 6, rotS: 7 };

const read = (path) => readFileSync(new URL(`../../src/box2d/${path}`, import.meta.url), 'utf8');
const apiSource = read('physicsApi.js');
const post = read('weedjsPost.js');

function slice(from, to) {
  const s = post.indexOf(from);
  const e = post.indexOf(to, s);
  assert.ok(s >= 0 && e > s, `${from} is missing in weedjsPost.js`);
  return post.slice(s, e);
}

/** A world without gravity, the Joint pool, and what the host does with it. */
function makeWorld() {
  const { memory, fn } = instantiateBox2dWasm(['update_motor_joint', 'create_prismatic_joint_local'], { pages: 1024 });
  const Module = { cwrap: (name) => fn(name), HEAPF32: new Float32Array(memory.buffer) };
  const { PhysicsWorld } = new Function('Module', `${apiSource}\nreturn createPhysicsApi(Module);`)(Module);
  const world = new PhysicsWorld(0, 0, { lengthUnitsPerMeter: 1, numberOfPhysicsWorkers: 1 });
  world.enableSleeping(false);
  world.bindBuffers(64, MAX_JOINTS);

  const first = fn('get_state_byte_offset')();
  const capacity = fn('get_body_capacity')();
  for (const channel of ['x', 'y', 'rotC', 'rotS']) {
    Transform[channel] = new Float32Array(memory.buffer, first + CH[channel] * capacity * 4, ENTITIES);
  }
  const turning = new Float32Array(memory.buffer, first + CH.w * capacity * 4, ENTITIES);

  Joint.initializeArrays(new SharedArrayBuffer(Joint.getBufferSize(MAX_JOINTS, ENTITIES)), MAX_JOINTS, ENTITIES);
  const free = new SharedArrayBuffer(MAX_JOINTS * 2);
  const top = new SharedArrayBuffer(8);
  resetFreeList(new Int32Array(top), new Uint16Array(free), MAX_JOINTS, 1);
  Joint.initialize(MAX_JOINTS);
  Joint.initializeFreeList(free, top);

  const breaks = new Int32Array(createJointBreakRingSab(64));
  bindJointBreakRing(breaks.buffer);
  const env = {
    JOINT_TYPE, JOINT_REVISION, EVENT_HEADER, world, publishJointBreak,
    jointViews: Joint,
    maxJoints: MAX_JOINTS,
    hasBody: new Uint8Array(ENTITIES),
    jointHandle: new Int32Array(MAX_JOINTS).fill(-1),
    jointSeenRev: new Uint32Array(MAX_JOINTS),
    jointLive: new Uint8Array(MAX_JOINTS),
    jointEntityA: (_, i) => Joint.getEntityA(i),
    jointEntityB: (_, i) => Joint.getEntityB(i),
    entityGen: () => 0,
    jointBreakRingBound: true,
  };
  const host = new Function('env', `
    const { ${Object.keys(env).join(', ')} } = env;
    let jointDense = new Uint16Array(${MAX_JOINTS}), jointDenseNext = new Uint16Array(${MAX_JOINTS}), jointDenseCount = 0;
    let jointCapacityWarn = false, jointEventCapWarned = false;
    ${slice('function jointRevision(idx) {', 'let sleepingEnabled')}
    ${slice('function publishJointBreaksFromWasm() {', 'function resetLiquidFunEmit')}
    return {
      syncJoints, publishJointBreaksFromWasm, destroyWasmJointsForEntity,
      bind(motor, distance, weld) { updateMotorJointFn = motor; updateDistanceJointFn = distance; updateWeldJointFn = weld; },
    };
  `)(env);
  host.bind(fn('update_motor_joint'), fn('update_distance_joint'), fn('update_weld_joint'));

  let cursor = 0;
  return {
    handles: env.jointHandle,
    turning,
    box(entity, type, x, y, angle = 0) {
      const slot = fn('create_body_box')(
        world.worldId, type, x, y, angle, 0.5, 0.5, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, entity,
      );
      assert.equal(slot, entity);
      env.hasBody[entity] = 1;
    },
    push: (entity, vx, vy) => fn('body_set_linear_velocity')(entity, vx, vy),
    destroyWasmJointsForEntity: host.destroyWasmJointsForEntity,
    steps(n) {
      for (let i = 0; i < n; i++) {
        host.syncJoints();
        world.step(1 / 60, 4);
        host.publishJointBreaksFromWasm();
      }
    },
    /** A logic worker's read of the breaks: what it does to the pool, and the joints it heard of. */
    hear() {
      const heard = [];
      cursor = drainJointBreakRing(breaks, cursor, (joint, a, b, genA, genB, revision) => {
        Joint._removeMade(joint, revision);
        heard.push(joint);
      }).nextCursor;
      return heard;
    },
    end() {
      bindJointBreakRing(null);
      Joint.reset();
    },
  };
}

const near = (got, want, by, what) => assert.ok(Math.abs(got - want) < by, `${what}: ${got}, not ${want}`);

test("a lift's limits stay where they are when it is told to turn back, and when its joint is made again", () => {
  const w = makeWorld();
  w.box(0, STATIC, 0, 0);
  w.box(1, DYNAMIC, 0, 0);
  const lift = Joint.addPrismatic({
    entityA: 0, entityB: 1, axisAngle: Math.PI / 2, enableLimit: true, lowerTranslation: 0, upperTranslation: 5,
    enableMotor: true, motorSpeed: 10, maxMotorForce: 1e4,
  });
  w.steps(90);
  near(Transform.y[1], 5, 0.1, 'at its top');
  near(Transform.x[1], 0, 0.1, 'on its line');

  const handle = w.handles[lift];
  Joint.update(lift, { motorSpeed: -10 });
  w.steps(15);
  assert.equal(w.handles[lift], handle, 'the same Box2D joint');
  assert.ok(Transform.y[1] < 3.5, `on its way down: ${Transform.y[1]}`);

  // Its body is made again half way (a new collider): the joint with it, and its limits are where they were.
  w.destroyWasmJointsForEntity(1);
  w.steps(90);
  near(Transform.y[1], 0, 0.1, 'at its bottom');
  Joint.update(lift, { motorSpeed: 10 });
  w.steps(90);
  near(Transform.y[1], 5, 0.1, 'at its top again');
  w.end();
});

test("a slider goes along its axis in A's own space, through both anchors, and turns neither body", () => {
  const w = makeWorld();
  w.box(0, STATIC, 10, 20, 0.6);
  w.box(1, DYNAMIC, 13, 20, -0.4);
  Joint.addPrismatic({
    entityA: 0, entityB: 1, worldAnchorX: 12, worldAnchorY: 20, axisAngle: 0.5, enableMotor: true, motorSpeed: 4, maxMotorForce: 1e4,
  });
  w.steps(30);
  const dx = Transform.x[1] - 13;
  const dy = Transform.y[1] - 20;
  assert.ok(Math.hypot(dx, dy) > 1, `it slid ${Math.hypot(dx, dy)}`);
  near(Math.atan2(dy, dx), 1.1, 0.02, "A's 0.6 and the axis's 0.5");
  near(Math.atan2(Transform.rotS[1], Transform.rotC[1]), -0.4, 0.01, 'its own turn');
  w.end();
});

test('a new motor speed changes the live joint, and the speed it has changes nothing', () => {
  const w = makeWorld();
  w.box(0, STATIC, 0, 0);
  w.box(1, DYNAMIC, 0, 0);
  const wheel = Joint.addRevolute({ entityA: 0, entityB: 1, enableMotor: true, motorSpeed: 2, maxMotorTorque: 1e4 });
  w.steps(5);
  near(w.turning[1], 2, 0.05, 'turning');
  const handle = w.handles[wheel];
  const revision = Joint.revision[wheel];
  Joint.update(wheel, { enableMotor: true, motorSpeed: 2, maxMotorTorque: 1e4 });
  assert.equal(Joint.revision[wheel], revision, 'nothing changed');
  Joint.update(wheel, { motorSpeed: -3 });
  w.steps(5);
  near(w.turning[1], -3, 0.05, 'turning back');
  assert.equal(w.handles[wheel], handle, 'the same Box2D joint');
  Joint.update(wheel, { localAnchorBX: 0.25 });
  w.steps(60);
  near(Transform.x[1] + 0.25 * Transform.rotC[1], 0, 0.02, 'held by its new anchor');
  w.end();
});

test("a rope's length and a weld's spring change on the live joint", () => {
  const w = makeWorld();
  for (const [entity, type, x] of [[0, STATIC, 0], [1, DYNAMIC, 3], [2, STATIC, 20], [3, DYNAMIC, 20]]) w.box(entity, type, x, 0);
  const rope = Joint.addDistance({ entityA: 0, entityB: 1, length: 3 });
  const weld = Joint.addWeld({ entityA: 2, entityB: 3 });
  w.steps(2);
  const handles = Array.from(w.handles);
  Joint.update(rope, { length: 6 });
  Joint.update(weld, { linearHertz: 1, linearDampingRatio: 0.1 });
  w.steps(60);
  near(Transform.x[1], 6, 0.05, "at the rope's new length");
  w.push(3, 8, 0);
  w.steps(5);
  assert.ok(Transform.x[3] > 20.2, `the weld gives: ${Transform.x[3]}`);
  assert.deepEqual(Array.from(w.handles), handles);
  w.end();
});

test('a joint that broke leaves the pool and its two entities, whoever took its slot', () => {
  const w = makeWorld();
  w.box(0, STATIC, 0, 0);
  w.box(1, DYNAMIC, 0, 0);
  const breakIt = () => {
    const i = Joint.addWeld({ entityA: 0, entityB: 1, forceThreshold: 0.5 });
    w.steps(2);
    w.push(1, 50, 0);
    w.steps(2);
    return i;
  };
  // More times than the pool has slots.
  for (let k = 0; k < 3 * MAX_JOINTS; k++) {
    const i = breakIt();
    assert.ok(i >= 0, `the pool ran out after ${k}`);
    assert.equal(w.handles[i], -2, 'broken');
    Joint.update(i, { linearHertz: k + 1 });
    w.steps(1);
    assert.equal(w.handles[i], -2, 'an update does not mend it');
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
  assert.ok(w.handles[next] >= 0, 'and Box2D has it');
  w.end();
});

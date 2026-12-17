/**
 * N-476: the glue copied a step's joint events (a joint past its force or torque threshold, which the physics host
 * breaks) into a buffer of 256 (MAX_JOINT_EVENTS, a constant of the build) and dropped the rest, uncounted: in a step in
 * which more joints passed their threshold, the rest did not break, and logic's onJointBreak never heard of them. The
 * buffer now grows to a step's events like the contact buffers (N-474), physicsApi.js rebinds its view when the event
 * header's buffer generation changes, and what still does not fit is counted (EVENT_HEADER.JOINT_DROPPED_COUNT). The
 * joint break ring the host hands logic held 1 024 events, a frame's 4 steps of 256: it now holds a whole joint pool
 * (physicsHost.js jointBreakRingCapacity). These run the shipped module and physicsApi.js's PhysicsWorld, publish
 * the step's breaks into the ring as the physics host does, and drain it in a real logic worker into a type's
 * onJointBreak.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsApi } from '../../src/box2d/physicsApi.js';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { EVENT_HEADER } from '../../src/box2d/box2dConstants.js';
import * as Box2dJointBreakRing from '../../src/box2d/box2dJointBreakRing.js';
import {
  createJointBreakRingSab,
  bindJointBreakRing,
  publishJointBreak,
} from '../../src/box2d/box2dJointBreakRing.js';
import { Joint } from '../../src/core/joint.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { JointBreakListener } from '../../src/components/jointBreakListener.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';

const DYNAMIC = 1;
const ALL = 0xffffffff;

// physicsHost.js's ring size, run as shipped (its physics-capacity block, the ring module it imports handed in).
const host = readFileSync(new URL('../../src/box2d/physicsHost.js', import.meta.url), 'utf8');
const capStart = host.indexOf('// physics-capacity-start');
const capEnd = host.indexOf('// physics-capacity-end');
assert.ok(capStart > 0 && capEnd > capStart, 'the physics-capacity block is missing in physicsHost.js');
const jointBreakRingCapacity = new Function(
  'Box2dJointBreakRing',
  `${host.slice(capStart, capEnd)}\nreturn jointBreakRingCapacity;`,
)(Box2dJointBreakRing);

/** More than the old 256 a step, and more than the old ring's 1 024. Joint k holds entities 2k and 2k + 1. */
const JOINTS = 1500;

/**
 * The shipped module behind PhysicsWorld, no gravity, sleeping off: JOINTS pairs of circles 2 apart, each pair held by
 * a rigid distance joint of length 0.5 that breaks past a force of 0.01, so the first step pulls every one past it.
 */
function makeWorld() {
  const { memory, fn } = instantiateBox2dWasm(['get_joint_event_capacity']);
  const Module = { cwrap: (name) => (...args) => fn(name)(...args), HEAPF32: new Float32Array(memory.buffer) };
  const { PhysicsWorld } = createPhysicsApi(Module);
  const world = new PhysicsWorld(0, 0, { lengthUnitsPerMeter: 1, numberOfPhysicsWorkers: 1 });
  world.enableSleeping(false);
  world.bindBuffers(2 * JOINTS + 16, JOINTS);
  const side = Math.ceil(Math.sqrt(JOINTS));
  for (let k = 0; k < JOINTS; k++) {
    const x = (k % side) * 6;
    const y = Math.floor(k / side) * 6;
    for (const [entity, ex] of [[2 * k, x], [2 * k + 1, x + 2]]) {
      const slot = fn('create_body_circle')(
        world.worldId, DYNAMIC, ex, y, 0, 0.5, 0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, ALL, 0, 0, entity,
      );
      assert.equal(slot, entity);
    }
    // No torque threshold: 1e30, as the physics host passes for an infinite one (Box2D takes finite thresholds only).
    world.createDistanceJointLocal({ bodyA: { slot: 2 * k }, bodyB: { slot: 2 * k + 1 }, length: 0.5 }).configure(k, 0.01, 1e30);
  }
  return { world, fn };
}

/** This step's joint events from the glue's buffer: their count, the joints named (each once), and the drops. */
function stepJointEvents(world) {
  const hdr = world._eventHeader;
  const count = hdr[EVENT_HEADER.JOINT_EVENT_COUNT] | 0;
  const seen = new Uint8Array(JOINTS);
  let distinct = 0;
  for (let i = 0; i < count; i++) {
    const k = world._jointEvents[i];
    if (k >= 0 && k < JOINTS && !seen[k]) {
      seen[k] = 1;
      distinct++;
    }
  }
  return { count, distinct, dropped: hdr[EVENT_HEADER.JOINT_DROPPED_COUNT] | 0 };
}

let heard = [];

class Link extends GameObject {
  static components = [JointBreakListener];
  static onJointBreak(i, jointIndex, entityA, entityB) {
    heard.push(i, jointIndex, entityA, entityB);
  }
}

/** A logic worker with Link's pool over every entity, all active, the joint break ring of `ringI32` bound. */
async function logicWith(ringI32) {
  const n = 2 * JOINTS;
  const scene = buildPoolScene({ entities: n });
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Transform.rotation = new Float32Array(n);
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.config = scene.config;
  lw.globalEntityCount = n;
  lw.gameObjects = new Array(n).fill(null);
  lw.previousScreenVisibility = new Uint8Array(n);
  lw.totalLogicWorkers = 1;
  lw.workerIndex = 0;
  lw.nonDecimatedTypes = [];
  lw.decimatedTypes = [];
  lw.tickAllTypes = [];
  lw.tickAllBucketTypes = [];
  lw.directionalTypes = [];
  lw.screenTypes = [];
  globalThis.self.Link = Link;
  Link._activeList = new (EntityIdArray())(1 + n);
  lw.registeredClasses = [{ name: 'Link', poolSize: n, startIndex: 0, endIndex: n - 1, entityType: 0 }];
  await quietly(() => lw.createGameObjectInstances());
  Transform.active.fill(1, 0, n);
  lw.bodyGeneration = new Int32Array(new SharedArrayBuffer(n * 4));
  Joint.initializeArrays(new SharedArrayBuffer(Joint.getBufferSize(JOINTS, n)), JOINTS, n);
  lw.box2dJointBreakRingI32 = ringI32;
  lw.box2dJointBreakCursor = 0;
  lw.useBox2dJointBreaks = true;
  heard = [];
  return lw;
}

/**
 * The breaks of `joints` published in one frame into a joint break ring of `capacity`, as the physics host publishes
 * them (publishJointBreaksFromWasm); then a logic worker drains it. Each break reaches both ends: entities 2k and 2k + 1,
 * each told of joint k between them.
 */
async function breaksHeardByLogic(joints, capacity) {
  const ring = createJointBreakRingSab(capacity);
  bindJointBreakRing(ring);
  for (const k of joints) publishJointBreak(k, 2 * k, 2 * k + 1, 0, 0);
  bindJointBreakRing(null);
  const lw = await logicWith(new Int32Array(ring));
  assert.equal(lw.jointBreakListenerByType[0], 1, 'Link listens to joint breaks');
  lw._processBox2dJointBreakCallbacks();
  const ends = new Uint8Array(2 * JOINTS);
  let exact = 0;
  for (let h = 0; h < heard.length; h += 4) {
    const [i, k, a, b] = heard.slice(h, h + 4);
    if (a === 2 * k && b === 2 * k + 1 && (i === a || i === b) && !ends[i]) {
      ends[i] = 1;
      exact++;
    }
  }
  return { calls: heard.length / 4, exact };
}

const everyJoint = () => Array.from({ length: JOINTS }, (_, k) => k);

test(`a pool of ${JOINTS} joints breaking in one frame fits the joint break ring: every break reaches onJointBreak`, { concurrency: false }, async () => {
  const capacity = jointBreakRingCapacity(JOINTS);
  assert.equal(capacity, JOINTS, 'the ring holds the whole joint pool');
  assert.deepEqual(await breaksHeardByLogic(everyJoint(), capacity), { calls: 2 * JOINTS, exact: 2 * JOINTS });
  // The ring's old 1 024: the logic worker falls a whole ring behind and hears none of them.
  assert.deepEqual(await breaksHeardByLogic(everyJoint(), 1024), { calls: 0, exact: 0 });
});

test('the joint break ring keeps its 1 024 for a small joint pool and holds a big one whole', () => {
  assert.equal(jointBreakRingCapacity(0), 1024);
  assert.equal(jointBreakRingCapacity(256), 1024);
  assert.equal(jointBreakRingCapacity(4096), 4096);
  assert.equal(jointBreakRingCapacity(65535), 65535);
});

test(`${JOINTS} joints pass their threshold in one step: every break comes out of the glue and reaches onJointBreak`, { concurrency: false }, async () => {
  const { world } = makeWorld();
  world.step(1 / 60, 4);
  assert.deepEqual(stepJointEvents(world), { count: JOINTS, distinct: JOINTS, dropped: 0 });
  const joints = Array.from(world._jointEvents.subarray(0, world._eventHeader[EVENT_HEADER.JOINT_EVENT_COUNT]));
  assert.deepEqual(await breaksHeardByLogic(joints, jointBreakRingCapacity(JOINTS)), { calls: 2 * JOINTS, exact: 2 * JOINTS });
});

test('the joint event buffer starts at 256, grows past it, and the view follows', { concurrency: false }, () => {
  const { world, fn } = makeWorld();
  assert.equal(world._jointEvents.length, 256);
  const generation = world._eventBufferGeneration;
  world.step(1 / 60, 4);
  assert.notEqual(world._eventBufferGeneration, generation, 'the view was bound again');
  assert.ok(world._jointEvents.length >= JOINTS);
  assert.equal(world._jointEvents.length, fn('get_joint_event_capacity')());
});

/**
 * N-476: the glue copied a step's joint events (a joint past its force or torque threshold, which the physics host
 * breaks) into a buffer of 256 (MAX_JOINT_EVENTS, a constant of the build) and dropped the rest, uncounted: in a step in
 * which more joints passed their threshold, the rest did not break, and logic's onJointBreak never heard of them. The
 * buffer now grows to a step's events like the contact buffers (N-474), physicsApi.js rebinds its view when the event
 * header's buffer generation changes, and what still does not fit is counted (EVENT_HEADER.JOINT_DROPPED_COUNT). The
 * joint break ring the host hands logic held 1 024 events, a frame's 4 steps of 256: it now holds a whole joint pool.
 * These run the physics worker as shipped (jointWorkerWorld.mjs) with a pool past both, every joint breaking in its first
 * step, and drain the ring it published into in a real logic worker into a type's onJointBreak; the ring's size for each
 * pool from the physics host itself (physicsHostPayload.mjs); the glue's buffer on the shipped module behind
 * physicsApi.js's PhysicsWorld.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsApi } from '../../src/box2d/physicsApi.js';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { loadPhysicsHost, physicsInit } from '../helpers/physicsHostPayload.mjs';
import { bodyAt, bootJointWorker } from '../helpers/jointWorkerWorld.mjs';
import { jointBreakStep } from '../helpers/physicsEvents.mjs';
import { EVENT_HEADER } from '../../src/box2d/box2dConstants.js';
import {
  createJointBreakRingSab,
  bindJointBreakRing,
  drainJointBreakRing,
} from '../../src/box2d/box2dJointBreakRing.js';
import { Joint } from '../../src/core/joint.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { JointBreakListener } from '../../src/components/jointBreakListener.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';

const DYNAMIC = 1;
const ALL = 0xffffffff;
/** The joint break ring's capacity word (box2dJointBreakRing.js HDR_CAP). */
const RING_CAP = 1;

/** More than the old 256 a step, and more than the old ring's 1 024. Pair k is entities 2k and 2k + 1. */
const JOINTS = 1500;

/** Where pair k's first body stands: the pairs 6 apart on a square. */
function pairAt(k) {
  const side = Math.ceil(Math.sqrt(JOINTS));
  return { x: (k % side) * 6, y: Math.floor(k / side) * 6 };
}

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
  for (let k = 0; k < JOINTS; k++) {
    const { x, y } = pairAt(k);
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

/**
 * A logic worker with Link's pool over every entity, all active, the scene's body generations (`generation`, the
 * physics worker's) and the joint break ring of `ringI32` bound.
 */
async function logicWith(ringI32, generation) {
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
  lw.allScreensTypes = [];
  lw.tickAllBucketTypes = [];
  lw.directionalTypes = [];
  lw.screenTypes = [];
  globalThis.self.Link = Link;
  Link._activeList = new (EntityIdArray())(1 + n);
  lw.registeredClasses = [{ name: 'Link', poolSize: n, startIndex: 0, endIndex: n - 1, entityType: 0 }];
  await quietly(() => lw.createGameObjectInstances());
  Transform.active.fill(1, 0, n);
  lw.bodyGeneration = generation;
  Joint.initializeArrays(new SharedArrayBuffer(Joint.getBufferSize(JOINTS, n)), JOINTS, n);
  lw.box2dJointBreakRingI32 = ringI32;
  lw.box2dJointBreakCursor = 0;
  lw.useBox2dJointBreaks = true;
  heard = [];
  return lw;
}

/**
 * The breaks in the ring of `ringI32`, drained by a logic worker into Link's onJointBreak. Each break reaches both ends:
 * the two entities `pairs` names for its joint, each told of that joint between them.
 */
async function breaksHeardByLogic(ringI32, generation, pairs) {
  const lw = await logicWith(ringI32, generation);
  assert.equal(lw.jointBreakListenerByType[0], 1, 'Link listens to joint breaks');
  lw._processBox2dJointBreakCallbacks();
  const ends = new Uint8Array(2 * JOINTS);
  let exact = 0;
  for (let h = 0; h < heard.length; h += 4) {
    const [i, joint, a, b] = heard.slice(h, h + 4);
    const pair = pairs.get(joint);
    if (pair && a === pair[0] && b === pair[1] && (i === a || i === b) && !ends[i]) {
      ends[i] = 1;
      exact++;
    }
  }
  return { calls: heard.length / 4, exact };
}

test(`${JOINTS} joints pass their threshold in one step: every break comes out of the physics worker and reaches onJointBreak`, { concurrency: false }, async () => {
  // The physics worker with a pool of JOINTS: pair k's circles 2 apart, held by a rigid distance joint of length 0.5 that
  // breaks past a force of 0.01, so the first step pulls every one past it.
  const w = bootJointWorker(2 * JOINTS, JOINTS);
  const pairs = new Map();
  const breaks = [];
  let generation;
  try {
    for (let k = 0; k < JOINTS; k++) {
      const { x, y } = pairAt(k);
      w.spawn(2 * k, bodyAt(x, y, { circle: true }));
      w.spawn(2 * k + 1, bodyAt(x + 2, y, { circle: true }));
      pairs.set(Joint.addDistance({ entityA: 2 * k, entityB: 2 * k + 1, length: 0.5, forceThreshold: 0.01 }), [2 * k, 2 * k + 1]);
    }
    w.step();
    assert.equal(w.calls('joint_configure').length, JOINTS, 'Box2D made every joint');
    assert.deepEqual(w.live(), [], 'and let every one go');
    assert.ok(w.breaks[RING_CAP] >= JOINTS, `the ring holds the whole pool: ${w.breaks[RING_CAP]}`);
    generation = new Int32Array(w.init.buffers.bodyGeneration);
    drainJointBreakRing(w.breaks, 0, (...record) => breaks.push(record));
    assert.equal(new Set(breaks.map((r) => r[0])).size, JOINTS, 'each joint broke once, in the ring');
  } finally {
    w.release();
  }
  assert.deepEqual(await breaksHeardByLogic(w.breaks, generation, pairs), { calls: 2 * JOINTS, exact: 2 * JOINTS });

  // The ring's old 1 024: the logic worker falls a whole ring behind and hears none of them.
  const old = createJointBreakRingSab(1024);
  bindJointBreakRing(old);
  for (const record of breaks) jointBreakStep(...record);
  bindJointBreakRing(null);
  assert.deepEqual(await breaksHeardByLogic(new Int32Array(old), generation, pairs), { calls: 0, exact: 0 });
});

test('the joint break ring keeps its 1 024 for a small joint pool and holds a big one whole', () => {
  // The physics host booted on Box2D's stand-in (physicsHostPayload.mjs): the ring it hands logic in box2dReady.
  const ringFor = (maxJoints) => {
    const host = loadPhysicsHost();
    const entities = 8;
    const joints = maxJoints > 0
      ? { enabled: true, maxJoints, entityIdWidth: 16, data: new SharedArrayBuffer(Joint.getBufferSize(maxJoints, entities)) }
      : null;
    host.send(physicsInit(entities, { joints }));
    const [ready] = host.messages('box2dReady');
    assert.ok(ready, `the host booted with ${maxJoints} joints`);
    return new Int32Array(ready.jointBreakSab)[RING_CAP];
  };
  assert.equal(ringFor(0), 1024);
  assert.equal(ringFor(256), 1024);
  assert.equal(ringFor(1024), 1024);
  assert.equal(ringFor(JOINTS), 2048, "past 1 024 the whole pool, in the ring's power of two");
  assert.equal(ringFor(4096), 4096);
  assert.equal(ringFor(65535), 65536);
});

test('the joint event buffer starts at 256, grows past it, and the view follows', { concurrency: false }, () => {
  const { world, fn } = makeWorld();
  assert.equal(world._jointEvents.length, 256);
  const generation = world._eventBufferGeneration;
  world.step(1 / 60, 4);
  assert.deepEqual(stepJointEvents(world), { count: JOINTS, distinct: JOINTS, dropped: 0 });
  assert.notEqual(world._eventBufferGeneration, generation, 'the view was bound again');
  assert.ok(world._jointEvents.length >= JOINTS);
  assert.equal(world._jointEvents.length, fn('get_joint_event_capacity')());
});

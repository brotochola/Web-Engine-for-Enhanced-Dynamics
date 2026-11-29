/**
 * N-476: the joint break ring the physics host hands logic held 1 024 events, as many as the glue passed in a frame's 4
 * steps (256 joint events a step). It now holds a whole joint pool (physicsHostImpl.js jointBreakRingCapacity): a pool
 * past 1 024 breaking at once overran it, and logic heard none of those breaks. These publish the breaks into the ring as
 * the physics host does and drain it in a real logic worker into a type's onJointBreak.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import {
  createJointBreakRingSab,
  bindJointBreakRing,
  publishJointBreak,
} from '../../src/box2d/box2dJointBreakRing.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { JointBreakListener } from '../../src/components/jointBreakListener.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';

// physicsHostImpl.js's ring size, run as shipped (its physics-capacity block).
const host = readFileSync(new URL('../../src/box2d/physicsHostImpl.js', import.meta.url), 'utf8');
const capStart = host.indexOf('// physics-capacity-start');
const capEnd = host.indexOf('// physics-capacity-end');
assert.ok(capStart > 0 && capEnd > capStart, 'the physics-capacity block is missing in physicsHostImpl.js');
const jointBreakRingCapacity = new Function(`${host.slice(capStart, capEnd)}\nreturn jointBreakRingCapacity;`)();

/** More than the old ring's 1 024. Joint k holds entities 2k and 2k + 1. */
const JOINTS = 1500;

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

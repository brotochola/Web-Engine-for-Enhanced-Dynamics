/**
 * N-474: the glue copied a step's contact and sensor events into buffers of 10 000 of a kind (MAX_CONTACT_EVENTS, a
 * constant of the build) and 128 hits, and dropped the rest: a step in which more contacts or sensor overlaps of a kind
 * began or ended (a crowd spawning touching, Predator at crowd 5) lost the rest, so logic's onCollision and the sensor
 * callbacks never heard of them (the drops only showed in the physics stats and a one-time warning). The buffers now grow
 * to a step's events and physicsApi.js rebinds its views when the event header's buffer generation changes. These run
 * the shipped module and physicsApi.js's PhysicsWorld, and pass the step's events through the contact ring logic drains,
 * as the physics worker does.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsApi } from '../../src/box2d/physicsApi.js';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { EVENT_HEADER } from '../../src/box2d/box2dConstants.js';
import {
  BOX2D_CONTACT_KIND,
  createContactRingSab,
  bindContactRing,
  openContactBatch,
  publishContactEvent,
  closeContactBatch,
  drainContactRing,
} from '../../src/box2d/box2dContactRing.js';

const STATIC = 0;
const DYNAMIC = 1;
const ALL = 0xffffffff;

/** More than the old 10 000 of a kind in one step. */
const PAIRS = 10500;

/** The shipped module behind PhysicsWorld, no gravity, sleeping off, room for the crowd. */
function makeWorld(maxBodies) {
  const { memory, fn } = instantiateBox2dWasm(['get_contact_event_capacity']);
  const Module = { cwrap: (name) => (...args) => fn(name)(...args), HEAPF32: new Float32Array(memory.buffer) };
  const { PhysicsWorld } = createPhysicsApi(Module);
  const world = new PhysicsWorld(0, 0, { lengthUnitsPerMeter: 1, numberOfPhysicsWorkers: 1 });
  world.enableSleeping(false);
  world.bindBuffers(maxBodies, 0);
  const circle = (entity, x, y) => {
    const slot = fn('create_body_circle')(
      world.worldId, DYNAMIC, x, y, 0, 0.5, 0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, ALL, 0, 0, entity,
    );
    assert.equal(slot, entity);
  };
  const box = (entity, type, x, y, h, sensor) => {
    const slot = fn('create_body_box')(
      world.worldId, type, x, y, 0, h, h, 0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, sensor, 0, 1, ALL, 0, 0, entity,
    );
    assert.equal(slot, entity);
  };
  const moveAway = (entity) => fn('body_set_transform')(entity, 1e5 + entity * 10, 1e5, 1, 0);
  return { world, fn, circle, box, moveAway };
}

/**
 * PAIRS pairs of circles spawned overlapping (entities 2k and 2k + 1), and PAIRS static sensor boxes each with a small
 * dynamic box inside (sensor 2 PAIRS + 2k, visitor 2 PAIRS + 2k + 1), every group 4 apart from the others.
 */
function spawnCrowd(w) {
  const side = Math.ceil(Math.sqrt(2 * PAIRS));
  for (let k = 0; k < PAIRS; k++) {
    const x = (k % side) * 4;
    const y = Math.floor(k / side) * 4;
    w.circle(2 * k, x, y);
    w.circle(2 * k + 1, x + 0.9, y);
  }
  for (let k = 0; k < PAIRS; k++) {
    const g = PAIRS + k;
    const x = (g % side) * 4;
    const y = Math.floor(g / side) * 4;
    w.box(2 * PAIRS + 2 * k, STATIC, x, y, 1, 1);
    w.box(2 * PAIRS + 2 * k + 1, DYNAMIC, x, y, 0.25, 0);
  }
}

/** This step's events of a kind from the glue's buffers: their count and whether they are exactly the expected pairs. */
function pairsOf(view, count, first) {
  const seen = new Uint8Array(PAIRS);
  let exact = 0;
  for (let i = 0; i < count; i++) {
    const a = Math.min(view[2 * i], view[2 * i + 1]) - first;
    const b = Math.max(view[2 * i], view[2 * i + 1]) - first;
    if (a >= 0 && (a & 1) === 0 && b === a + 1 && a / 2 < PAIRS && !seen[a / 2]) {
      seen[a / 2] = 1;
      exact++;
    }
  }
  return { count, exact };
}

function stepEvents(w) {
  const hdr = w.world._eventHeader;
  return {
    begin: pairsOf(w.world._contactBegin, hdr[EVENT_HEADER.CONTACT_BEGIN_COUNT], 0),
    end: pairsOf(w.world._contactEnd, hdr[EVENT_HEADER.CONTACT_END_COUNT], 0),
    sensorBegin: pairsOf(w.world._sensorBegin, hdr[EVENT_HEADER.SENSOR_BEGIN_COUNT], 2 * PAIRS),
    sensorEnd: pairsOf(w.world._sensorEnd, hdr[EVENT_HEADER.SENSOR_END_COUNT], 2 * PAIRS),
    dropped: (hdr[EVENT_HEADER.CONTACT_DROPPED_COUNT] | 0) + (hdr[EVENT_HEADER.SENSOR_DROPPED_COUNT] | 0),
  };
}

/** The step's events through the contact ring a logic worker drains (onCollision, the sensor callbacks): per kind. */
function throughRing(w) {
  const ring = createContactRingSab();
  bindContactRing(ring);
  const hdr = w.world._eventHeader;
  const publish = (view, count, kind) => {
    for (let i = 0; i < count; i++) publishContactEvent(kind, view[2 * i], view[2 * i + 1], 0, 0);
  };
  openContactBatch(
    hdr[EVENT_HEADER.CONTACT_END_COUNT] + hdr[EVENT_HEADER.SENSOR_END_COUNT] +
    hdr[EVENT_HEADER.CONTACT_BEGIN_COUNT] + hdr[EVENT_HEADER.SENSOR_BEGIN_COUNT],
  );
  publish(w.world._contactEnd, hdr[EVENT_HEADER.CONTACT_END_COUNT], BOX2D_CONTACT_KIND.CONTACT_END);
  publish(w.world._sensorEnd, hdr[EVENT_HEADER.SENSOR_END_COUNT], BOX2D_CONTACT_KIND.SENSOR_END);
  publish(w.world._contactBegin, hdr[EVENT_HEADER.CONTACT_BEGIN_COUNT], BOX2D_CONTACT_KIND.CONTACT_BEGIN);
  publish(w.world._sensorBegin, hdr[EVENT_HEADER.SENSOR_BEGIN_COUNT], BOX2D_CONTACT_KIND.SENSOR_BEGIN);
  closeContactBatch();
  const heard = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const drained = drainContactRing(new Int32Array(ring), 0, (kind) => { heard[kind]++; });
  assert.equal(drained.overrun, false);
  bindContactRing(null);
  return {
    collisionBegin: heard[BOX2D_CONTACT_KIND.CONTACT_BEGIN],
    collisionEnd: heard[BOX2D_CONTACT_KIND.CONTACT_END],
    triggerBegin: heard[BOX2D_CONTACT_KIND.SENSOR_BEGIN],
    triggerEnd: heard[BOX2D_CONTACT_KIND.SENSOR_END],
  };
}

test(`${PAIRS} touches and ${PAIRS} sensor overlaps begin in one step and end in the next: every one reaches logic`, () => {
  const w = makeWorld(4 * PAIRS + 16);
  spawnCrowd(w);

  w.world.step(1 / 60, 4);
  const begun = stepEvents(w);
  assert.deepEqual(begun, {
    begin: { count: PAIRS, exact: PAIRS },
    end: { count: 0, exact: 0 },
    sensorBegin: { count: PAIRS, exact: PAIRS },
    sensorEnd: { count: 0, exact: 0 },
    dropped: 0,
  });
  assert.deepEqual(throughRing(w), { collisionBegin: PAIRS, collisionEnd: 0, triggerBegin: PAIRS, triggerEnd: 0 });

  // Every pair's second circle and every visitor far away: the touches and the overlaps end in the next step.
  for (let k = 0; k < PAIRS; k++) {
    w.moveAway(2 * k + 1);
    w.moveAway(2 * PAIRS + 2 * k + 1);
  }
  w.world.step(1 / 60, 4);
  const ended = stepEvents(w);
  assert.deepEqual(ended, {
    begin: { count: 0, exact: 0 },
    end: { count: PAIRS, exact: PAIRS },
    sensorBegin: { count: 0, exact: 0 },
    sensorEnd: { count: PAIRS, exact: PAIRS },
    dropped: 0,
  });
  assert.deepEqual(throughRing(w), { collisionBegin: 0, collisionEnd: PAIRS, triggerBegin: 0, triggerEnd: PAIRS });
});

test('the event buffers start at 10 000 of a kind, grow past it, and the views follow', () => {
  const w = makeWorld(4 * PAIRS + 16);
  assert.equal(w.world._contactBegin.length, 10000 * 2);
  const generation = w.world._eventBufferGeneration;
  spawnCrowd(w);
  w.world.step(1 / 60, 4);
  assert.notEqual(w.world._eventBufferGeneration, generation, 'the views were bound again');
  assert.ok(w.world._contactBegin.length >= PAIRS * 2);
  assert.ok(w.world._sensorBegin.length >= PAIRS * 2);
  assert.equal(w.world._contactBegin.length / 2, w.fn('get_contact_event_capacity')());
  // A quiet step after it keeps the grown buffers: no rebind.
  const grown = w.world._eventBufferGeneration;
  w.world.step(1 / 60, 4);
  assert.equal(w.world._eventBufferGeneration, grown);
});

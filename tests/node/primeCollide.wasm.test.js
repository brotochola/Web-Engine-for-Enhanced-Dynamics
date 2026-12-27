/**
 * SST-15's final prime finds the world's contacts before the start. In Predator by night's first step every contact was
 * new: Box2D found the broad-phase pairs of every new body, made the contacts and computed their first manifolds (46 ms
 * warm, 87 ms cold; later steps 10-15). collide_world (wasm_wrapper.c, PhysicsWorld.collide) runs that part of a step
 * with no solver and no time: b2World_Step with dt 0. The final prime ('prime', not SST-18's loop) calls it and
 * publishes its contact events (weedjsPost.js weedjsPrime(true)). These run the shipped module, physicsApi.js's
 * PhysicsWorld, and the physics worker whole (physicsWorkerVm.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { loadPhysicsHost, physicsInit } from '../helpers/physicsHostPayload.mjs';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { enqueueSetTransform } from '../../src/box2d/box2dCommandRing.js';
import { bindMovedBodies, readMovedBodiesHeader } from '../../src/box2d/box2dMovedBodies.js';
import { EVENT_HEADER } from '../../src/box2d/box2dConstants.js';
import { createPhysicsApi } from '../../src/box2d/physicsApi.js';
import {
  BOX2D_CONTACT_KIND,
  drainContactRing,
} from '../../src/box2d/box2dContactRing.js';

const STATIC = 0;
const DYNAMIC = 1;
const ALL = 0xffffffff;
const STATE_CHANNELS = 6; // x, y, rotation, vx, vy, angular velocity

/** The shipped module behind physicsApi.js's PhysicsWorld, gravity +y, sleeping on, its buffers bound. */
function makeWorld({ maxBodies = 64, awakeReorderInterval = 30 } = {}) {
  const { memory, fn } = instantiateBox2dWasm(['collide_world']);
  const Module = { cwrap: (name) => (...args) => fn(name)(...args), HEAPF32: new Float32Array(memory.buffer) };
  const { PhysicsWorld } = createPhysicsApi(Module);
  const world = new PhysicsWorld(0, 10, { lengthUnitsPerMeter: 1, numberOfPhysicsWorkers: 1 });
  world.enableSleeping(true);
  world.setAwakeReorderInterval(awakeReorderInterval);
  world.bindBuffers(maxBodies, 0);
  const box = (entity, type, x, y, angle, hx, hy, { sensor = 0, vx = 0, vy = 0, w = 0 } = {}) => {
    const slot = fn('create_body_box')(
      world.worldId, type, x, y, angle, hx, hy, 0, 0, 1, 0.6, 0, 0, 0, 1, vx, vy, w, sensor, 0, 1, ALL, 0, 0, entity,
    );
    assert.equal(slot, entity);
  };
  const circle = (entity, x, y, radius, { vx = 0, vy = 0 } = {}) => {
    const slot = fn('create_body_circle')(
      world.worldId, DYNAMIC, x, y, 0, radius, 0, 0, 1, 0.6, 0, 0, 0, 1, vx, vy, 0, 0, 0, 1, ALL, 0, 0, entity,
    );
    assert.equal(slot, entity);
  };
  const stateByte = fn('get_state_byte_offset')();
  const cap = fn('get_body_capacity')();
  /** Box2D's exported x, y, rotation, vx, vy and angular velocity of the first n slots, channel by channel. */
  const state = (n) => {
    const f32 = new Float32Array(memory.buffer, stateByte, cap * STATE_CHANNELS);
    const out = new Float32Array(n * STATE_CHANNELS);
    for (let c = 0; c < STATE_CHANNELS; c++) out.set(f32.subarray(c * cap, c * cap + n), c * n);
    return out;
  };
  const sleeping = (n) => new Uint8Array(memory.buffer, fn('get_sleeping_byte_offset')(), n).slice();
  /** Where Box2D itself has the first n bodies: x, y, cos, sin, vx, vy and spin of each. */
  const bodies = (n) => Array.from({ length: n }, (_, slot) => {
    fn('body_read_state')(slot);
    return [...new Float32Array(memory.buffer, fn('get_body_read_state_byte_offset')(), 7)];
  });
  /** This step's events: [a, b] pairs, smaller slot first, sorted. */
  const pairs = (view, count) => {
    const out = [];
    for (let i = 0; i < count; i++) {
      const a = view[i * 2];
      const b = view[i * 2 + 1];
      out.push(a < b ? [a, b] : [b, a]);
    }
    return out.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  };
  const events = () => {
    const hdr = world._eventHeader;
    return {
      begin: pairs(world._contactBegin, hdr[EVENT_HEADER.CONTACT_BEGIN_COUNT]),
      end: pairs(world._contactEnd, hdr[EVENT_HEADER.CONTACT_END_COUNT]),
      sensorBegin: pairs(world._sensorBegin, hdr[EVENT_HEADER.SENSOR_BEGIN_COUNT]),
      sensorEnd: pairs(world._sensorEnd, hdr[EVENT_HEADER.SENSOR_END_COUNT]),
      hits: hdr[EVENT_HEADER.CONTACT_HIT_COUNT],
    };
  };
  return { world, fn, box, circle, state, sleeping, bodies, events };
}

/**
 * Bodies spawned touching: a static ground (0), three boxes stacked on it with 0.02 of overlap, the top one turned (1-3),
 * two overlapping circles in the air (4, 5), a lone box (6) inside a static sensor (7).
 */
function spawnTouching({ box, circle }) {
  box(0, STATIC, 0, 10, 0, 20, 0.5);
  box(1, DYNAMIC, 0, 9.02, 0, 0.5, 0.5);
  box(2, DYNAMIC, 0, 8.04, 0, 0.5, 0.5);
  box(3, DYNAMIC, 0.1, 7.06, 0.2, 0.5, 0.5, { w: 0.5 });
  circle(4, 5, 3, 0.5, { vx: 2 });
  circle(5, 5.9, 3, 0.5);
  box(6, DYNAMIC, -10, 0, 0, 0.25, 0.25);
  box(7, STATIC, -10, 0, 0, 2, 2, { sensor: 1 });
  return 8;
}
const TOUCHING = [[0, 1], [1, 2], [2, 3], [4, 5]];
const SENSING = [[6, 7]];

test('collide_world finds the contacts of bodies spawned touching: their begin events come out once', () => {
  const w = makeWorld();
  spawnTouching(w);
  w.world.collide();
  assert.deepEqual(w.events(), { begin: TOUCHING, end: [], sensorBegin: SENSING, sensorEnd: [], hits: 0 });
  // The step after finds them touching already: no begin again (and nothing ended).
  w.world.step(1 / 60, 4);
  const after = w.events();
  assert.deepEqual([after.begin, after.end, after.sensorBegin, after.sensorEnd], [[], [], [], []]);

  // A world that skips it reports the same pairs in its first step.
  const ref = makeWorld();
  spawnTouching(ref);
  ref.world.step(1 / 60, 4);
  const first = ref.events();
  assert.deepEqual([first.begin, first.sensorBegin], [TOUCHING, SENSING]);
});

test('collide_world moves nothing: poses, velocities and the sleep paint stay as they were', () => {
  const w = makeWorld();
  const n = spawnTouching(w);
  const spawned = w.bodies(n);
  const columns = w.state(n);
  const paint = w.sleeping(n);
  assert.deepEqual([spawned[3][6], spawned[4][4]], [0.5, 2], 'some bodies spawn moving');
  w.world.collide();
  assert.deepEqual(w.bodies(n), spawned, 'no time passed: no gravity, no push-out');
  // No export and no sleep paint: step_world paints every dynamic body asleep and its move events clear it.
  assert.deepEqual(w.state(n), columns);
  assert.deepEqual(w.sleeping(n), paint);
});

/** A pile spawned overlapping near the origin: turned boxes and circles, seeded. */
function spawnPile({ box, circle }, n, seed) {
  let s = seed;
  const random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let e = 0; e < n; e++) {
    const x = random() * 12;
    const y = random() * 12;
    if (e % 3 === 0) circle(e, x, y, 0.3 + random() * 0.5);
    else box(e, DYNAMIC, x, y, random() * 6.283, 0.3 + random(), 0.3 + random());
  }
}

test('the step after collide_world gives the poses of a world that skipped it, to rounding', () => {
  const n = 120;
  const results = [];
  for (const collide of [true, false]) {
    const w = makeWorld({ maxBodies: n });
    spawnPile(w, n, 7);
    let primed = null;
    if (collide) {
      w.world.collide();
      primed = w.events().begin;
    }
    w.world.step(1 / 60, 4);
    results.push({ primed, firstStep: w.events().begin, state: w.state(n) });
  }
  const [withCollide, without] = results;
  assert.ok(without.firstStep.length > 100, `a pile: ${without.firstStep.length} contacts`);
  assert.deepEqual(withCollide.primed, without.firstStep, 'the same pairs, a step earlier');
  assert.deepEqual(withCollide.firstStep, []);
  // Not bit for bit: the contacts collide_world made recycle in the next step (their poses did not move), and a
  // recycled manifold's separation (baseSeparation plus the moved distance along the normal, computed from anchors)
  // differs from a fresh one by rounding. With recycling off the two worlds match bit for bit (checked with a build
  // that exposed b2World_SetContactRecycleDistance). Here the pile's bodies push apart at up to 3 m/s (contactSpeed):
  // poses within a float ulp (1e-6), velocities within 8e-6.
  const limits = [1e-5, 1e-5, 1e-5, 1e-4, 1e-4, 1e-4];
  for (let c = 0; c < STATE_CHANNELS; c++) {
    let max = 0;
    for (let i = c * n; i < (c + 1) * n; i++) max = Math.max(max, Math.abs(withCollide.state[i] - without.state[i]));
    assert.ok(max <= limits[c], `channel ${c}: ${max} > ${limits[c]}`);
  }
});

test('the final prime publishes the begin events of bodies spawned touching; the loop\'s primes do not collide', () => {
  // The physics worker whole on the shipped WASM, its contact ring drained as logic drains it.
  const w = bootPhysicsBodies(8);
  const ring = new Int32Array(w.ready.contactSab);
  let cursor = 0;
  const drain = () => {
    const got = [];
    cursor = drainContactRing(ring, cursor, (kind, a, b) => got.push([kind, Math.min(a, b), Math.max(a, b)])).nextCursor;
    return got.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  };
  bindMovedBodies(w.ready.movedSab);
  const movedHeader = () => {
    const out = new Int32Array(3);
    readMovedBodiesHeader(out);
    return [...out];
  };
  const body = (shape, x, y, size, { type = 'dynamic', sensor = 0 } = {}) => (e) => {
    RigidBody.active[e] = 1;
    RigidBody.static[e] = type === 'static' ? 1 : 0;
    RigidBody.mass[e] = 1;
    Collider.active[e] = 1;
    Collider.shapeType[e] = shape;
    Collider.width[e] = size;
    Collider.height[e] = size;
    Collider.radius[e] = size / 2;
    Collider.isTrigger[e] = sensor;
    Collider.collisionMask[e] = 0xffffffff;
    Transform.x[e] = x;
    Transform.y[e] = y;
  };
  try {
    // A box resting 2 px into a static one, a box in a sensor, two circles apart.
    w.spawn(0, body(ShapeType.Box, 1000, 1000, 100, { type: 'static' }));
    w.spawn(1, body(ShapeType.Box, 1000, 902, 100));
    w.spawn(2, body(ShapeType.Circle, 500, 500, 50));
    w.spawn(3, body(ShapeType.Circle, 1500, 500, 50));
    w.spawn(4, body(ShapeType.Box, 200, 200, 20));
    w.spawn(5, body(ShapeType.Box, 200, 200, 100, { type: 'static', sensor: 1 }));
    // The loop's prime (SST-18, weedjsPrime(false)) makes the bodies but finds no contact.
    w.context.weedjsPrime(false);
    assert.deepEqual(drain(), []);
    // Then a teleport (the column and its command, as a setter sends them) puts circle 3 2 px into circle 2, and a
    // pair is spawned touching.
    Transform.x[3] = 548;
    enqueueSetTransform(3, 548, 500, 1, 0);
    w.spawn(6, body(ShapeType.Circle, 800, 200, 50));
    w.spawn(7, body(ShapeType.Circle, 848, 200, 50));
    const before = movedHeader();
    w.send({ msg: 'prime', id: 1 });
    // The bodies made and the commands drained before the world collides: every contact comes out.
    const { CONTACT_BEGIN, SENSOR_BEGIN } = BOX2D_CONTACT_KIND;
    assert.deepEqual(drain(), [[CONTACT_BEGIN, 0, 1], [CONTACT_BEGIN, 2, 3], [CONTACT_BEGIN, 6, 7], [SENSOR_BEGIN, 4, 5]]);
    assert.deepEqual(movedHeader(), before, 'no moved bodies published: nothing stepped');
  } finally {
    bindMovedBodies(null);
    w.release();
  }
});

test('the physics host primes once, after the spawns, asking for the contacts (N-318: no loop while logic0 spawns)', () => {
  // physicsHost.js run whole, Box2D stood in for (physicsHostPayload.mjs records weedjsPrime's calls).
  const host = loadPhysicsHost();
  host.send({ msg: 'prime', id: 1 });
  assert.deepEqual(host.primes, [], 'no world yet: nothing to prime');
  host.send(physicsInit(8));
  // The scene's start: steps prime nothing (SST-18 primed every millisecond while logic0 spawned, reading spawns
  // while they were written).
  host.send({ msg: 'step', deltaTime: 1000 / 60, id: 2 });
  assert.deepEqual(host.primes, []);
  host.send({ msg: 'prime', id: 3 });
  assert.deepEqual(host.primes, [true], "each 'prime' is one final prime, which asks for the contacts");
  host.context.Module.onAbort('OOM');
  host.send({ msg: 'prime', id: 4 });
  assert.deepEqual(host.primes, [true], 'a dead module is not called');
  assert.deepEqual(host.messages('primeDone').map((m) => m.id), [1, 3, 4], 'every prime is answered');
});

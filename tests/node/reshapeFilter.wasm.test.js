/**
 * N-680, N-681, N-682: a body re-shaped at run time keeps its Collider in Box2D: its filter (collisionLayer,
 * collisionMask, collisionGroupIndex), its sensor flag (isTrigger), its friction and its restitution.
 *
 * Box2D shapes a compound body one piece at a time (body_add_shape_polygon), and a body that changes between one
 * shape and several gets its shapes cleared and added again (body_add_shape_*). Each shape added so must be made with
 * the entity's material, sensor flag and filter (Box2D cannot make a shape a sensor after it exists); before N-681 they
 * were made with b2DefaultShapeDef (category 1, every mask bit, group 0, solid, friction 0.6, restitution 0). Here the
 * physics worker runs whole on the shipped wasm (physicsWorkerBodies.mjs), its bodies re-shaped by the engine's own
 * setters and the dirty flags they publish: a wall on layer 2 that collides with every layer but 0, and a layer 0 crate
 * overlapping it, which it must neither stop nor be found by a layer 0 query, before and after the wall changes shape;
 * a trigger, whose shapes must be sensors; and a floor whose friction and restitution must hold after it changes shape.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { BODY_DIRTY } from '../../src/box2d/box2dBodySync.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

const ALL = 0xffffffff;
const WALL_LAYER = 2;
const WALL_MASK = ALL & ~1; // every layer but 0
const LEFT_RIGHT = [[-40, -40, 0, -40, 0, 40, -40, 40], [0, -40, 40, -40, 40, 40, 0, 40]];
const TOP_BOTTOM = [[-40, -40, 40, -40, 40, 0, -40, 0], [-40, 0, 40, 0, 40, 40, -40, 40]];

/**
 * The physics worker with n entities and a fixture pool (compound shapes), sleeping off (a crate resting by a wall
 * would sleep through its re-shape). `published(i)`: the dirty flags the setters published for i, which the next
 * `step()` reads; `overlap(...)`: the worker's own circle query callback (the one it hands Box2dOverlapCircle's
 * service), on the world of the moment.
 */
function physicsWorld(n, { gravityY = 0 } = {}) {
  const maxFixtures = 32;
  const fixtureData = new SharedArrayBuffer(ColliderFixture.getBufferSize(maxFixtures, n));
  ColliderFixture.initializeArrays(fixtureData, maxFixtures, n);
  const freeList = new Uint16Array(new SharedArrayBuffer(maxFixtures * 2));
  const freeListTop = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(freeListTop, freeList, maxFixtures, 1);
  ColliderFixture.initialize(maxFixtures);
  ColliderFixture.initializeFreeList(freeList.buffer, freeListTop.buffer);
  const w = bootPhysicsBodies(n, {
    physics: { gravity: { x: 0, y: gravityY }, sleeping: false },
    fixtures: { enabled: true, maxFixturePoolSize: maxFixtures, entityIdWidth: 16, entityCount: n, data: fixtureData, dataByte: 0 },
  });
  const flags = new Int32Array(w.init.buffers.bodyDirtyFlags);
  const handed = [];
  const shipped = w.context.Box2dOverlapCircle;
  w.context.Box2dOverlapCircle = { ...shipped, servicePendingOverlapCircle: (fn) => handed.push(fn) };
  w.context.weedjsServiceQueries();
  w.context.Box2dOverlapCircle = shipped;
  assert.equal(handed.length, 1, 'the worker handed its circle service no callback');
  const [circle] = handed;
  return {
    ...w,
    published: (i) => Atomics.load(flags, i),
    steps(count) {
      for (let s = 0; s < count; s++) w.step();
    },
    position: (i) => [Transform.x[i], Transform.y[i]],
    /** The entities a circle query asking as `category` for `mask` finds. */
    overlap(x, y, r, category, mask) {
      const out = new Int32Array(64);
      const count = circle(x, y, r, category, mask, out, out.length);
      return Array.from(out.subarray(0, count));
    },
  };
}

const distance = ([x0, y0], [x1, y1]) => Number(Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2).toFixed(3));

/** How a wall gets its first shape and how it changes, through the engine's setters. */
const RESHAPES = {
  'a compound re-shaped (replacePolygons)': {
    spawn: (i) => assert.ok(Collider.replacePolygons(i, LEFT_RIGHT)),
    reshape: (i) => assert.ok(Collider.replacePolygons(i, TOP_BOTTOM)),
  },
  'a compound turned into a box': {
    spawn: (i) => assert.ok(Collider.replacePolygons(i, LEFT_RIGHT)),
    reshape: (i) => {
      Collider.clearFixtures(i);
      Collider.setShapeType(i, ShapeType.Box);
      Collider.setSize(i, 80, 80);
    },
  },
  'a box turned into a compound': {
    spawn: (i) => {
      Collider.setShapeType(i, ShapeType.Box);
      Collider.setSize(i, 80, 80);
    },
    reshape: (i) => assert.ok(Collider.replacePolygons(i, TOP_BOTTOM)),
  },
};

/**
 * Spawns wall 2k and its crate 2k + 1, 400 px apart a pair: a static 80 px wall (a Collider alone; on layer 2, colliding
 * with every layer but 0, unless told otherwise) shaped by `shape`, and a 30 px dynamic crate on layer 0 over its right
 * edge. The next step makes both.
 */
function spawnPair(world, k, shape, { trigger = false, layer = WALL_LAYER, mask = WALL_MASK } = {}) {
  const wall = 2 * k;
  const crate = wall + 1;
  const x = 250 + 400 * k;
  const place = (i, ex) => {
    Transform.x[i] = ex;
    Transform.y[i] = 300;
    Collider.active[i] = 1;
    Collider.collisionMask[i] = ALL;
  };
  world.spawn(wall, (i) => {
    place(i, x);
    Collider.setCollisionLayer(i, layer);
    Collider.setCollisionMask(i, mask);
    Collider.isTrigger[i] = trigger ? 1 : 0;
    shape(i);
  });
  world.spawn(crate, (i) => {
    place(i, x + 45);
    RigidBody.active[i] = 1;
    RigidBody.static[i] = 0;
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, 30, 30);
  });
  return { wall, crate, x, placed: [x + 45, 300] };
}

/**
 * What Box2D does with the wall: found by a layer 1 query for layer 2, by a layer 0 query, and how far its crate is
 * from `from` after 20 more steps (a third of a second).
 */
function wallFilter(world, { wall, crate, x }, from) {
  const layer1FindsIt = world.overlap(x - 20, 300, 5, 1 << 1, 1 << WALL_LAYER).includes(wall);
  const layer0FindsIt = world.overlap(x - 20, 300, 5, 1, ALL).includes(wall);
  world.steps(20);
  return { layer1FindsIt, layer0FindsIt, cratePushedPx: distance(from, world.position(crate)) };
}

const flagNames = (flags) => Object.keys(BODY_DIRTY).filter((k) => flags & BODY_DIRTY[k]).join('|');

const FILTERED = { layer1FindsIt: true, layer0FindsIt: false, cratePushedPx: 0 };

test('a body on a layer, with a mask, keeps its Box2D filter when it changes shape', (t) => {
  // Before N-680's fix the shapes a re-shape made again kept Box2D's default filter (category 1, every mask bit, group 0):
  // after each re-shape a layer 1 query for layer 2 missed the wall, a layer 0 query found it, and the wall pushed the
  // crate 0.9 to 1.4 px.
  const names = Object.keys(RESHAPES);
  const world = physicsWorld(names.length * 2);
  try {
    const pairs = names.map((name, k) => spawnPair(world, k, RESHAPES[name].spawn));
    world.step();
    const differ = [];
    names.forEach((name, k) => {
      const pair = pairs[k];
      const spawned = wallFilter(world, pair, pair.placed);
      const from = world.position(pair.crate);
      RESHAPES[name].reshape(pair.wall);
      const published = world.published(pair.wall);
      world.step(); // the re-shape reaches Box2D
      const reshaped = wallFilter(world, pair, from);
      t.diagnostic(`${name}: spawned ${JSON.stringify(spawned)}; re-shaped (${flagNames(published)}) ${JSON.stringify(reshaped)}`);
      if (JSON.stringify(spawned) !== JSON.stringify(FILTERED)) differ.push(`${name}, spawned: ${JSON.stringify(spawned)}`);
      if (JSON.stringify(reshaped) !== JSON.stringify(FILTERED)) differ.push(`${name}, re-shaped: ${JSON.stringify(reshaped)}`);
    });
    assert.deepEqual(differ, []);
  } finally {
    world.release();
  }
});

test('a trigger (Collider.isTrigger) is a sensor in Box2D as a compound, and after it changes shape', (t) => {
  // Before N-681 a compound trigger pushed its crate 0.892 px from its spawn, and a box trigger turned compound 1.316 px
  // after the re-shape: body_add_shape_* made solid shapes.
  const cases = {
    'a box trigger': { spawn: RESHAPES['a box turned into a compound'].spawn },
    'a compound trigger': { spawn: RESHAPES['a compound re-shaped (replacePolygons)'].spawn },
    'a box trigger turned into a compound': RESHAPES['a box turned into a compound'],
  };
  const names = Object.keys(cases);
  const world = physicsWorld(names.length * 2);
  try {
    // Walls on layer 0 that collide with every layer: only the sensor keeps the crate from being pushed.
    const pairs = names.map((name, k) => spawnPair(world, k, cases[name].spawn, { trigger: true, layer: 0, mask: ALL }));
    world.step();
    const pushed = [];
    names.forEach((name, k) => {
      const { wall, crate, placed } = pairs[k];
      world.steps(20);
      const spawned = distance(placed, world.position(crate));
      let reshaped = 0;
      if (cases[name].reshape) {
        const from = world.position(crate);
        cases[name].reshape(wall);
        world.steps(21);
        reshaped = distance(from, world.position(crate));
      }
      t.diagnostic(`${name}: the crate pushed ${spawned} px after its spawn${cases[name].reshape ? `, ${reshaped} px after the re-shape` : ''}`);
      if (spawned !== 0 || reshaped !== 0) pushed.push(name);
    });
    assert.deepEqual(pushed, []);
  } finally {
    world.release();
  }
});

/** A 400 x 40 floor as two pieces split at `at` px from its centre. */
const floorPieces = (at) => [[-200, -20, at, -20, at, 20, -200, 20], [at, -20, 200, -20, 200, 20, at, 20]];
const floorBox = (i) => {
  Collider.clearFixtures(i);
  Collider.setShapeType(i, ShapeType.Box);
  Collider.setSize(i, 400, 40);
};
const FLOORS = {
  'a box (the reference)': { spawn: floorBox },
  'a compound': { spawn: (i) => assert.ok(Collider.replacePolygons(i, floorPieces(0))) },
  'a compound re-shaped (replacePolygons)': {
    spawn: (i) => assert.ok(Collider.replacePolygons(i, floorPieces(0))),
    reshape: (i) => assert.ok(Collider.replacePolygons(i, floorPieces(-100))),
  },
  'a compound turned into a box': {
    spawn: (i) => assert.ok(Collider.replacePolygons(i, floorPieces(0))),
    reshape: floorBox,
  },
  'a box turned into a compound': { spawn: floorBox, reshape: (i) => assert.ok(Collider.replacePolygons(i, floorPieces(-100))) },
};

test('a floor keeps its friction and restitution (Collider.friction, restitution) as a compound and after it changes shape', (t) => {
  // N-682: before N-681 the shapes body_add_shape_* made had Box2D's 0.6 and 0 until a friction setter ran, so a re-shaped
  // floor lost both, and a compound's default friction was 0.6 where a single shape's is the Collider's 0. Each floor
  // (static, friction 0.1, restitution 0.5) gets a crate (friction 1) dropped 30 px onto it at 200 px/s after the floor's
  // last re-shape, under 1000 px/s² of gravity: the crate bounces (restitution max(0, 0.5)) and slides (friction
  // sqrt(1 x 0.1)) as it does on the plain box floor, made with its material from the start.
  const names = Object.keys(FLOORS);
  const world = physicsWorld(names.length * 2, { gravityY: 1000 });
  try {
    const pairs = names.map((name, k) => {
      const floor = 2 * k;
      const x = 300 + 600 * k;
      world.spawn(floor, (i) => {
        Transform.x[i] = x;
        Transform.y[i] = 300;
        Collider.active[i] = 1;
        Collider.setCollisionLayer(i, 0);
        Collider.setCollisionMask(i, ALL);
        Collider.isTrigger[i] = 0;
        Collider.setFriction(i, 0.1);
        Collider.setRestitution(i, 0.5);
        FLOORS[name].spawn(i);
      });
      return { name, floor, crate: floor + 1, x };
    });
    world.step();
    for (const { name, floor } of pairs) FLOORS[name].reshape?.(floor);
    world.step(); // the re-shapes reach Box2D
    const start = pairs.map(({ crate, x }) => {
      const at = [x + 60, 300 - 20 - 15 - 30]; // 30 px over the floor's top
      world.spawn(crate, (i) => {
        [Transform.x[i], Transform.y[i]] = at;
        Collider.active[i] = 1;
        Collider.setCollisionLayer(i, 0);
        Collider.setCollisionMask(i, ALL);
        Collider.isTrigger[i] = 0;
        Collider.setShapeType(i, ShapeType.Box);
        Collider.setSize(i, 30, 30);
        Collider.setFriction(i, 1);
        Collider.setRestitution(i, 0);
        RigidBody.active[i] = 1;
        RigidBody.static[i] = 0;
        RigidBody.fixedRotation[i] = 1;
        RigidBody.vx[i] = 200;
      });
      return at;
    });
    // Where each crate is after 1/3 s (just after the bounce) and after 1 s (sliding), from its start; the first step
    // makes it.
    const track = pairs.map(() => []);
    for (const steps of [20, 40]) {
      world.steps(steps);
      pairs.forEach(({ crate }, k) => {
        const [px, py] = world.position(crate);
        track[k].push([Number((px - start[k][0]).toFixed(2)), Number((py - start[k][1]).toFixed(2))]);
      });
    }
    const reference = track[0];
    const differ = [];
    pairs.forEach(({ name }, k) => {
      t.diagnostic(`${name}: the crate moved ${JSON.stringify(track[k])} px`);
      for (let s = 0; s < reference.length; s++) {
        const dx = Math.abs(track[k][s][0] - reference[s][0]);
        const dy = Math.abs(track[k][s][1] - reference[s][1]);
        if (dx > 0.5 || dy > 0.5) differ.push(`${name}: ${JSON.stringify(track[k])} vs ${JSON.stringify(reference)}`);
      }
    });
    // The reference slides and slows down: friction 0 would carry it 200 px in 1 s.
    assert.ok(reference[1][0] > 50 && reference[1][0] < 100, `the crate on the box floor slid ${reference[1][0]} px`);
    assert.deepEqual(differ, []);
  } finally {
    world.release();
  }
});

/**
 * N-680, N-681, N-682: a body re-shaped at run time keeps its Collider in Box2D: its filter (collisionLayer,
 * collisionMask, collisionGroupIndex), its sensor flag (isTrigger), its friction and its restitution.
 *
 * Box2D shapes a compound body one piece at a time (body_add_shape_polygon), and a body that changes between one
 * shape and several gets its shapes cleared and added again (body_add_shape_*). Each shape added so must be made with
 * the entity's material, sensor flag and filter (Box2D cannot make a shape a sensor after it exists); before N-681 they
 * were made with b2DefaultShapeDef (category 1, every mask bit, group 0, solid, friction 0.6, restitution 0). Here
 * weedjsPost.js's body creation and property sync run as shipped, on the shipped wasm, with the dirty flags the
 * engine's own setters publish: a wall on layer 2 that collides with every layer but 0, and a layer 0 crate overlapping
 * it, which it must neither stop nor be found by a layer 0 query, before and after the wall changes shape; a trigger,
 * whose shapes must be sensors; and a floor whose friction and restitution must hold after it changes shape.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { BODY_DIRTY, bindBodySyncBuffers } from '../../src/box2d/box2dBodySync.js';
import { Box2dBodyType, ShapeType } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { Transform } from '../../src/components/transform.js';
import { MAX_POLYGON_VERTICES } from '../../src/util/configDefaults.js';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { bindWeedColumns } from '../helpers/queryParityWorld.mjs';

const post = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');

const ALL = 0xffffffff;
const WALL_LAYER = 2;
const WALL_MASK = ALL & ~1; // every layer but 0
const LEFT_RIGHT = [[-40, -40, 0, -40, 0, 40, -40, 40], [0, -40, 40, -40, 40, 40, 0, 40]];
const TOP_BOTTOM = [[-40, -40, 40, -40, 40, 0, -40, 0], [-40, 0, 40, 0, 40, 40, -40, 40]];

/** weedjsPost.js from isFixedRotation to syncBodyProperties (createBodyForEntity, syncBodyGeometry, ...), as shipped. */
function shippedBodySync(env) {
  const start = post.indexOf('  function isFixedRotation(i) {');
  const end = post.indexOf('  function addDenseBody(i) {');
  assert.ok(start >= 0 && end > start, 'the body sync functions are missing in weedjsPost.js');
  return new Function('env', `
    const { views, fixtureViews, maxFixtures, MAX_POLY_VERTS, Module, multiShape, world, bodyCreators, ShapeType,
      Box2dBodyType, BODY_DIRTY, bodyAddShapePolygonFn, bodyClearShapesFn, bodySetShapeCircleFn, bodySetShapeBoxFn,
      bodySetShapePolygonFn, bodySetTypeFn, bodySetLinearDampingFn, bodySetAngularDampingFn, bodySetDensityFn,
      bodySetFilterFn, bodySetFrictionFn, bodySetRestitutionFn, console } = env;
    const chainViews = null;
    const bodySetChainFn = null;
    let polygonVertexHeapPointer = 0;
    let polygonVertexHeapFloatIndex = 0;
    ${post.slice(start, end)}
    return { createBodyForEntity, syncBodyProperties };
  `)(env);
}

/**
 * n entities: the engine's columns, its dirty flags, one Box2D world, and `sync(i)`: what syncBodySlot does with the
 * flags the setters published for i (make the body if it has none, then sync its properties).
 */
function physicsWorld(n, { gravityY = 0 } = {}) {
  bindWeedColumns(n);
  // The flags word the setters publish to (box2dBodySync.js markBodyDirty), as physics reads it.
  const flagsBuffer = new SharedArrayBuffer(n * 4);
  bindBodySyncBuffers({
    bodyDirtyFlags: flagsBuffer,
    bodyDirtyWords: new SharedArrayBuffer(Math.ceil(n / 32) * 4),
    bodyGeneration: new SharedArrayBuffer(n * 4),
  });
  const dirtyFlags = new Int32Array(flagsBuffer);
  const { fn, memory } = instantiateBox2dWasm(['body_add_shape_polygon', 'body_set_filter', 'overlap_circle'], { pages: 512 });
  const worldId = fn('create_world')(0, gravityY, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(worldId, 'create_world failed');
  assert.ok(fn('bind_game_buffers')(n + 8, 0), 'bind_game_buffers failed');
  fn('world_enable_sleeping')(worldId, 0);
  const rbActive = new Uint8Array(n);
  const views = {
    entityActive: Transform.active,
    rbActive,
    rbStatic: new Uint8Array(n),
    rbKinematic: new Uint8Array(n),
    mass: new Float32Array(n),
    linearDamping: new Float32Array(n),
    angularDamping: new Float32Array(n),
    fixedRotation: new Uint8Array(n),
    colActive: Collider.active,
    offsetX: Collider.offsetX,
    offsetY: Collider.offsetY,
    shapeType: Collider.shapeType,
    radius: Collider.radius,
    width: Collider.width,
    height: Collider.height,
    isTrigger: Collider.isTrigger,
    collisionLayer: Collider.collisionLayer,
    collisionMask: Collider.collisionMask,
    collisionGroupIndex: Collider.collisionGroupIndex,
    friction: Collider.friction,
    restitution: Collider.restitution,
    enableHitEvents: Collider.enableHitEvents,
    polyCount: Collider.polyCount,
    polyVertexX: Collider.polyVertexX,
    polyVertexY: Collider.polyVertexY,
    fixtureCount: Collider.fixtureCount,
    x: Transform.x,
    y: Transform.y,
    rotation: new Float32Array(n),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
    angularVelocity: new Float32Array(n),
  };
  const F = ColliderFixture;
  const { createBodyForEntity, syncBodyProperties } = shippedBodySync({
    views,
    fixtureViews: { head: F.head, next: F.next, active: F.active, vertCount: F.vertCount, vertexX: F.vertexX, vertexY: F.vertexY },
    maxFixtures: F.next.length,
    MAX_POLY_VERTS: MAX_POLYGON_VERTICES,
    Module: { HEAPF32: new Float32Array(memory.buffer), _malloc: fn('malloc') },
    multiShape: new Uint8Array(n),
    world: { worldId, destroyBody: fn('destroy_body') },
    bodyCreators: {
      createBody: fn('create_body'),
      createBodyBox: fn('create_body_box'),
      createBodyCircle: fn('create_body_circle'),
      createBodyPolygon: fn('create_body_polygon'),
    },
    ShapeType,
    Box2dBodyType,
    BODY_DIRTY,
    bodyAddShapePolygonFn: fn('body_add_shape_polygon'),
    bodyClearShapesFn: fn('body_clear_shapes'),
    bodySetShapeCircleFn: fn('body_set_shape_circle'),
    bodySetShapeBoxFn: fn('body_set_shape_box'),
    bodySetShapePolygonFn: fn('body_set_shape_polygon'),
    bodySetTypeFn: fn('body_set_type'),
    bodySetLinearDampingFn: fn('body_set_linear_damping'),
    bodySetAngularDampingFn: fn('body_set_angular_damping'),
    bodySetDensityFn: fn('body_set_density'),
    bodySetFilterFn: fn('body_set_filter'),
    bodySetFrictionFn: fn('body_set_friction'),
    bodySetRestitutionFn: fn('body_set_restitution'),
    console,
  });
  const hasBody = new Uint8Array(n);
  const stateByte = fn('get_state_byte_offset')();
  const cap = fn('get_body_capacity')();
  const slotsByte = fn('get_query_slots_byte_offset')();
  return {
    rbActive,
    views,
    /** syncBodySlot on i, with the flags the setters published since the last sync. */
    sync(i) {
      const flags = Atomics.exchange(dirtyFlags, i, 0);
      if (!hasBody[i]) {
        assert.ok(createBodyForEntity(i), `entity ${i}: no body`);
        hasBody[i] = 1;
      }
      if (flags !== BODY_DIRTY.LIFECYCLE) syncBodyProperties(i, flags);
      return flags;
    },
    step(count = 20) {
      for (let s = 0; s < count; s++) fn('step_world')(worldId, 1 / 60, 4);
    },
    position(slot) {
      const f32 = new Float32Array(memory.buffer);
      return [f32[(stateByte >> 2) + slot], f32[(stateByte >> 2) + cap + slot]];
    },
    /** The slots a circle query asking as `category` for `mask` finds. */
    overlap(x, y, r, category, mask) {
      const count = fn('overlap_circle')(worldId, x, y, r, category, mask);
      return Array.from(new Int32Array(memory.buffer, slotsByte, count));
    },
  };
}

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
 * Wall 2k and its crate 2k + 1, 400 px apart a pair: a static 80 px wall (on layer 2, colliding with every layer but 0,
 * unless told otherwise) and a 30 px dynamic crate on layer 0 over its right edge.
 */
function placePair(world, k, { trigger = false, layer = WALL_LAYER, mask = WALL_MASK } = {}) {
  const wall = 2 * k;
  const crate = wall + 1;
  const x = 250 + 400 * k;
  for (const [i, ex] of [[wall, x], [crate, x + 45]]) {
    Transform.active[i] = 1;
    Transform.x[i] = ex;
    Transform.y[i] = 300;
    Collider.active[i] = 1;
    Collider.collisionMask[i] = ALL;
  }
  Collider.setCollisionLayer(wall, layer);
  Collider.setCollisionMask(wall, mask);
  Collider.isTrigger[wall] = trigger ? 1 : 0;
  world.rbActive[crate] = 1;
  Collider.setShapeType(crate, ShapeType.Box);
  Collider.setSize(crate, 30, 30);
  return { wall, crate, x };
}

/** How far the wall pushes its crate in 20 steps (a third of a second), in px. */
function cratePushed(world, { crate }) {
  const [x0, y0] = world.position(crate);
  world.step();
  const [x1, y1] = world.position(crate);
  return Number(Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2).toFixed(3));
}

/** What Box2D does with the wall: found by a layer 1 query for layer 2, by a layer 0 query, and how far it pushed the crate. */
function wallFilter(world, pair) {
  const { wall, x } = pair;
  return {
    layer1FindsIt: world.overlap(x - 20, 300, 5, 1 << 1, 1 << WALL_LAYER).includes(wall),
    layer0FindsIt: world.overlap(x - 20, 300, 5, 1, ALL).includes(wall),
    cratePushedPx: cratePushed(world, pair),
  };
}

const flagNames = (flags) => Object.keys(BODY_DIRTY).filter((k) => flags & BODY_DIRTY[k]).join('|');

const FILTERED = { layer1FindsIt: true, layer0FindsIt: false, cratePushedPx: 0 };

test('a body on a layer, with a mask, keeps its Box2D filter when it changes shape', (t) => {
  // Before N-680's fix the shapes a re-shape made again kept Box2D's default filter (category 1, every mask bit, group 0):
  // after each re-shape a layer 1 query for layer 2 missed the wall, a layer 0 query found it, and the wall pushed the
  // crate 0.9 to 1.4 px.
  const names = Object.keys(RESHAPES);
  const n = names.length * 2;
  const world = physicsWorld(n);
  const pairs = names.map((name, k) => {
    const pair = placePair(world, k);
    RESHAPES[name].spawn(pair.wall);
    return pair;
  });
  for (let i = 0; i < n; i++) world.sync(i);
  const differ = [];
  names.forEach((name, k) => {
    const spawned = wallFilter(world, pairs[k]);
    RESHAPES[name].reshape(pairs[k].wall);
    const synced = world.sync(pairs[k].wall);
    const reshaped = wallFilter(world, pairs[k]);
    t.diagnostic(`${name}: spawned ${JSON.stringify(spawned)}; re-shaped (${flagNames(synced)}) ${JSON.stringify(reshaped)}`);
    if (JSON.stringify(spawned) !== JSON.stringify(FILTERED)) differ.push(`${name}, spawned: ${JSON.stringify(spawned)}`);
    if (JSON.stringify(reshaped) !== JSON.stringify(FILTERED)) differ.push(`${name}, re-shaped: ${JSON.stringify(reshaped)}`);
  });
  bindBodySyncBuffers(null);
  assert.deepEqual(differ, []);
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
  const n = names.length * 2;
  const world = physicsWorld(n);
  // Walls on layer 0 that collide with every layer: only the sensor keeps the crate from being pushed.
  const pairs = names.map((name, k) => {
    const pair = placePair(world, k, { trigger: true, layer: 0, mask: ALL });
    cases[name].spawn(pair.wall);
    return pair;
  });
  for (let i = 0; i < n; i++) world.sync(i);
  const pushed = [];
  names.forEach((name, k) => {
    const spawned = cratePushed(world, pairs[k]);
    let reshaped = 0;
    if (cases[name].reshape) {
      cases[name].reshape(pairs[k].wall);
      world.sync(pairs[k].wall);
      reshaped = cratePushed(world, pairs[k]);
    }
    t.diagnostic(`${name}: the crate pushed ${spawned} px after its spawn${cases[name].reshape ? `, ${reshaped} px after the re-shape` : ''}`);
    if (spawned !== 0 || reshaped !== 0) pushed.push(name);
  });
  bindBodySyncBuffers(null);
  assert.deepEqual(pushed, []);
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
  const n = names.length * 2;
  const world = physicsWorld(n, { gravityY: 1000 });
  const pairs = names.map((name, k) => {
    const floor = 2 * k;
    const crate = floor + 1;
    const x = 300 + 600 * k;
    Transform.active[floor] = 1;
    Transform.x[floor] = x;
    Transform.y[floor] = 300;
    Collider.active[floor] = 1;
    Collider.setCollisionLayer(floor, 0);
    Collider.setCollisionMask(floor, ALL);
    Collider.isTrigger[floor] = 0;
    Collider.setFriction(floor, 0.1);
    Collider.setRestitution(floor, 0.5);
    FLOORS[name].spawn(floor);
    return { name, floor, crate, x };
  });
  for (const { floor } of pairs) world.sync(floor);
  for (const { name, floor } of pairs) {
    if (!FLOORS[name].reshape) continue;
    FLOORS[name].reshape(floor);
    world.sync(floor);
  }
  for (const { crate, x } of pairs) {
    Transform.active[crate] = 1;
    Transform.x[crate] = x + 60;
    Transform.y[crate] = 300 - 20 - 15 - 30; // 30 px over the floor's top
    Collider.active[crate] = 1;
    Collider.setCollisionLayer(crate, 0);
    Collider.setCollisionMask(crate, ALL);
    Collider.isTrigger[crate] = 0;
    Collider.setShapeType(crate, ShapeType.Box);
    Collider.setSize(crate, 30, 30);
    Collider.setFriction(crate, 1);
    Collider.setRestitution(crate, 0);
    world.rbActive[crate] = 1;
    world.views.vx[crate] = 200;
    world.views.fixedRotation = world.views.fixedRotation ?? new Uint8Array(n);
    world.views.fixedRotation[crate] = 1;
    world.sync(crate);
  }
  // Where each crate is after 1/3 s (just after the bounce) and after 1 s (sliding), from its start.
  const track = pairs.map(() => []);
  const startX = pairs.map(({ crate }) => world.position(crate)[0]);
  const startY = pairs.map(({ crate }) => world.position(crate)[1]);
  for (const steps of [20, 40]) {
    world.step(steps);
    pairs.forEach(({ crate }, k) => {
      const [px, py] = world.position(crate);
      track[k].push([Number((px - startX[k]).toFixed(2)), Number((py - startY[k]).toFixed(2))]);
    });
  }
  bindBodySyncBuffers(null);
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
  // The reference does slow down: friction 0 would carry it 200 px in 1 s.
  assert.ok(reference[1][0] < 100, `the crate on the box floor slid ${reference[1][0]} px`);
  assert.deepEqual(differ, []);
});

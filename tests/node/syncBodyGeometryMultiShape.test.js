import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { ShapeType } from '../../src/util/configDefaults.js';

// B21. body_set_shape_* replaces one Box2D shape, or adds one to a shapeless
// body. Measured in the shipped WASM: a body with three 10x10 squares weighed
// 216 after body_set_shape_polygon(4x4), not 16 — the other two stayed. So a
// body going from compound fixtures (or a chain's segments) back to a single
// shape kept invisible stale shapes. Single-shape bodies must keep the
// in-place set: clearing would end and restart their contacts on every resize.

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const post = readFileSync(join(root, 'src/box2d/weedjsPost.js'), 'utf8');

function loadSyncBodyGeometry(env) {
  const start = post.indexOf('// sync-body-geometry-start');
  const end = post.indexOf('// sync-body-geometry-end');
  assert.ok(start >= 0 && end > start, 'syncBodyGeometry block missing in weedjsPost.js');
  return new Function('env', `
    const { views, ShapeType, MAX_POLY_VERTS, multiShape, calls } = env;
    const syncChain = (i) => { calls.push('chain'); return 1; };
    const addAllFixtures = (i) => { calls.push('fixtures'); return 2; };
    const bodyClearShapesFn = (i) => calls.push('clear');
    const bodySetShapeCircleFn = () => calls.push('setCircle');
    const bodySetShapeBoxFn = () => calls.push('setBox');
    const bodySetShapePolygonFn = () => calls.push('setPolygon');
    const writePolygonToHeapScratch = () => 0;
    const polygonSkin = () => 0;
    const categoryBitsFor = () => 1;
    ${post.slice(start, end)}
    return syncBodyGeometry;
  `)(env);
}

function makeEnv() {
  const n = 2;
  const views = {
    shapeType: new Uint8Array(n),
    fixtureCount: new Uint8Array(n),
    offsetX: new Float32Array(n),
    offsetY: new Float32Array(n),
    radius: new Float32Array(n),
    width: new Float32Array(n),
    height: new Float32Array(n),
    polyCount: new Uint8Array(n),
    polyVertexX: new Float32Array(n * 8),
    polyVertexY: new Float32Array(n * 8),
    friction: new Float32Array(n),
    restitution: new Float32Array(n),
    isTrigger: new Uint8Array(n),
    enableHitEvents: new Uint8Array(n),
    collisionMask: new Uint32Array(n),
    collisionGroupIndex: new Int32Array(n),
    // What a create reads besides.
    rbActive: new Uint8Array(n),
    colActive: new Uint8Array(n),
    rbStatic: new Uint8Array(n),
    rbKinematic: new Uint8Array(n),
    x: new Float32Array(n),
    y: new Float32Array(n),
    rotation: new Float32Array(n),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
    angularVelocity: new Float32Array(n),
    linearDamping: new Float32Array(n),
    angularDamping: new Float32Array(n),
  };
  const env = { views, ShapeType, MAX_POLY_VERTS: 8, multiShape: new Uint8Array(n), calls: [] };
  return { env, views, sync: loadSyncBodyGeometry(env) };
}

test('compound fixtures back to one polygon clears the old shapes first', () => {
  const { env, views, sync } = makeEnv();
  views.shapeType[0] = ShapeType.Polygon;
  views.fixtureCount[0] = 3;
  sync(0);
  assert.deepEqual(env.calls, ['clear', 'fixtures']);

  env.calls.length = 0;
  views.fixtureCount[0] = 0; // makePolygon: fixtures removed, primary polygon set
  views.polyCount[0] = 4;
  sync(0);
  assert.deepEqual(env.calls, ['clear', 'setPolygon']);

  env.calls.length = 0;
  sync(0); // now a single shape: resize in place again
  assert.deepEqual(env.calls, ['setPolygon']);
});

test('a chain back to a box clears its segments first', () => {
  const { env, views, sync } = makeEnv();
  views.shapeType[1] = ShapeType.Chain;
  sync(1);
  assert.deepEqual(env.calls, ['chain']);
  env.calls.length = 0;
  views.shapeType[1] = ShapeType.Box;
  views.width[1] = 10;
  views.height[1] = 4;
  sync(1);
  assert.deepEqual(env.calls, ['clear', 'setBox']);
});

test('a single-shape body is resized in place, never cleared', () => {
  const { env, views, sync } = makeEnv();
  views.shapeType[0] = ShapeType.Circle;
  views.radius[0] = 5;
  sync(0);
  views.radius[0] = 7;
  sync(0);
  views.shapeType[0] = ShapeType.Box;
  views.width[0] = 3;
  views.height[0] = 3;
  sync(0);
  assert.deepEqual(env.calls, ['setCircle', 'setCircle', 'setBox']);
});

/** createBodyForEntity as shipped, on makeEnv's views, with creators that record their kind. */
function loadCreateBody(env) {
  const start = post.indexOf('  function createBodyForEntity(i) {');
  const end = post.indexOf('// sync-body-geometry-start');
  assert.ok(start >= 0 && end > start, 'createBodyForEntity missing in weedjsPost.js');
  return new Function('env', `
    const { views, ShapeType, MAX_POLY_VERTS, multiShape, calls } = env;
    const Box2dBodyType = { STATIC: 0, DYNAMIC: 1, KINEMATIC: 2 };
    const world = { worldId: 1, destroyBody: () => calls.push('destroy') };
    const made = (kind) => () => { calls.push(kind); return 0; };
    const bodyCreators = {
      createBody: made('createBody'), createBodyCircle: made('createCircle'), createBodyBox: made('createBox'),
      createBodyPolygon: made('createPolygon'),
    };
    const syncChain = (i) => { calls.push('chain'); return 1; };
    const addAllFixtures = (i) => { calls.push('fixtures'); return 2; };
    const isFixedRotation = () => false;
    const densityForEntity = () => 1;
    const categoryBitsFor = () => 1;
    const polygonSkin = () => 0;
    const writePolygonToHeapScratch = () => 0;
    ${post.slice(start, end)}
    return createBodyForEntity;
  `)(env);
}

test('body creation records how many shapes it made, which the next geometry sync reads', () => {
  const { env, views, sync } = makeEnv();
  const create = loadCreateBody(env);
  for (const i of [0, 1]) views.rbActive[i] = views.colActive[i] = 1;
  // Compound: a shapeless body, then its fixtures. Back to one polygon, the sync clears them first.
  views.shapeType[0] = ShapeType.Polygon;
  views.fixtureCount[0] = 3;
  assert.equal(create(0), true);
  assert.deepEqual(env.calls, ['createBody', 'fixtures']);
  assert.equal(env.multiShape[0], 1);
  env.calls.length = 0;
  views.fixtureCount[0] = 0;
  views.polyCount[0] = 4;
  sync(0);
  assert.deepEqual(env.calls, ['clear', 'setPolygon']);

  // A chain is many shapes too.
  views.shapeType[1] = ShapeType.Chain;
  env.calls.length = 0;
  assert.equal(create(1), true);
  assert.deepEqual(env.calls, ['createBody', 'chain']);
  assert.equal(env.multiShape[1], 1);
  // The slot's next life is one box: the count the chain left is reset, so a resize is in place.
  views.shapeType[1] = ShapeType.Box;
  views.width[1] = 10;
  views.height[1] = 4;
  env.calls.length = 0;
  assert.equal(create(1), true);
  assert.equal(env.multiShape[1], 0);
  sync(1);
  assert.deepEqual(env.calls, ['createBox', 'setBox']);
});

/**
 * DX-QUERYHOOK: physics answers a logic worker's ...NextFrame requests from the shipped module, through weedjsPost.js's
 * query-ring block (run here with physicsApi.js's PhysicsWorld). Each answer is the hits the waiting form of the same
 * query finds (Box2d.queryAABB, overlapCircle, castRayClosest, castRayAll; LiquidFun.queryAABB, rayCast).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

const STATIC = 0;
const ALL = 0xffffffff;
const apiSource = readFileSync(new URL('../../src/box2d/physicsApi.js', import.meta.url), 'utf8');
const ringSource = readFileSync(new URL('../../src/box2d/box2dQueryRingImpl.js', import.meta.url), 'utf8');
const postSource = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');

function block(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  assert.ok(from >= 0 && to > from, `${start} .. ${end} in weedjsPost.js`);
  return source.slice(from, to);
}

function loadRing() {
  const scope = {};
  new Function('globalThis', ringSource)(scope);
  return scope.Box2dQueryRing;
}

/**
 * A world of four static boxes along y = 0 (entities 10..13 at x = 10, 20, 30, 40; entity 13 in category 2) and a block
 * of particles around (60, 0); the physics side of the ring bound with weedjsPost's service on it.
 */
function makeWorld() {
  const { memory, fn } = instantiateBox2dWasm([]);
  const Module = {
    cwrap: (name) => (...args) => fn(name)(...args),
    HEAPF32: new Float32Array(memory.buffer),
    HEAP32: new Int32Array(memory.buffer),
  };
  const { PhysicsWorld } = new Function('Module', `${apiSource}\nreturn createPhysicsApi(Module);`)(Module);
  const world = new PhysicsWorld(0, 0, { lengthUnitsPerMeter: 1, numberOfPhysicsWorkers: 1 });
  world.bindBuffers(64, 0);
  for (let k = 0; k < 4; k++) {
    const entity = 10 + k;
    const category = k === 3 ? 2 : 1;
    const slot = fn('create_body_box')(
      world.worldId, STATIC, 10 + 10 * k, 0, 0, 1, 1, 0, 0, 1, 0.6, 0, 0, 0, 1, 0, 0, 0, 0, 0, category, ALL, 0, 0, entity,
    );
    assert.equal(slot, entity);
  }
  world.createParticleSystem(0.25, 2000);
  world.createParticleBox(60, 0, 2, 2);
  world.step(1 / 60, 1);
  const physics = loadRing();
  const service = new Function(
    'world',
    'Module',
    'Box2dQueryRing',
    `${block(postSource, '// query-ring-start', '// query-ring-end')}\nreturn serviceQueryRings;`,
  )(world, Module, physics);
  return { world, Module, physics, service };
}

test('each kind of request is answered with the hits its waiting form finds', () => {
  const { world, Module, physics, service } = makeWorld();
  const sab = physics.createQueryRingSab(1, 64);
  const logic = loadRing();
  physics.bindQueryRingSab(sab, -1);
  logic.bindQueryRingSab(sab, 0);
  const R = logic;
  const requests = [
    ['box', R.KIND_AABB, [5, -2, 25, 2], [1, ALL]],
    ['box, category 2 only', R.KIND_AABB, [5, -2, 45, 2], [1, 2]],
    ['circle', R.KIND_OVERLAP_CIRCLE, [30, 0, 3, 0], [1, ALL]],
    ['closest ray', R.KIND_RAY_CLOSEST, [0, 0, 50, 0], [1, ALL]],
    ['ray, all', R.KIND_RAY_ALL, [0, 0.5, 50, 0], [1, ALL]],
    ['ray missing', R.KIND_RAY_ALL, [0, 5, 50, 0], [1, ALL]],
    ['particles in a box', R.KIND_PARTICLE_AABB, [59, -1, 61, 1], [1, ALL]],
    ['particles on a ray', R.KIND_PARTICLE_RAY, [55, 0, 65, 0], [1, ALL]],
  ];
  requests.forEach(([, kind, [a, b, c, d], [cat, mask]], id) => {
    assert.equal(logic.requestNextFrame(kind, 5, 7, id, cat, mask | 0, a, b, c, d), true);
  });
  logic.postFrame(1);
  assert.equal(service(), requests.length);

  const hits = {
    index: new Int32Array(logic.queryRingHitCapacity()),
    fraction: new Float32Array(logic.queryRingHitCapacity()),
    x: new Float32Array(logic.queryRingHitCapacity()),
    y: new Float32Array(logic.queryRingHitCapacity()),
  };
  const answers = [];
  logic.takeAnswers(hits, (entity, life, requestId, count) => {
    assert.equal(entity, 5);
    assert.equal(life, 7);
    answers[requestId] = {
      index: Array.from(hits.index.subarray(0, count)),
      fraction: Array.from(hits.fraction.subarray(0, count)),
      x: Array.from(hits.x.subarray(0, count)),
      y: Array.from(hits.y.subarray(0, count)),
    };
  }, null);
  assert.equal(answers.length, requests.length);

  // The waiting forms, on the same world.
  const sorted = (a) => a.slice().sort((p, q) => p - q);
  const slots = (n) => sorted(Array.from(world._querySlots.subarray(0, n)));
  const rayHits = (n) => {
    const stride = world._queryHitStride;
    const out = { index: [], fraction: [], x: [], y: [] };
    for (let h = 0; h < n; h++) {
      out.index.push(world._queryHits[h * stride] | 0);
      out.fraction.push(world._queryHits[h * stride + 1]);
      out.x.push(world._queryHits[h * stride + 2]);
      out.y.push(world._queryHits[h * stride + 3]);
    }
    return out;
  };
  const particles = (n) => sorted(Array.from(Module.HEAP32.subarray(world.particleQueryHitsI32, world.particleQueryHitsI32 + n)));

  assert.deepEqual(sorted(answers[0].index), [10, 11]);
  assert.deepEqual(sorted(answers[0].index), slots(world.overlapAABBBits(5, -2, 25, 2, 1, ALL)));
  assert.deepEqual(answers[1].index, [13], 'the mask keeps category 2 only');
  assert.deepEqual(sorted(answers[2].index), [12]);
  assert.deepEqual(sorted(answers[2].index), slots(world.overlapCircleBits(30, 0, 3, 1, ALL)));

  assert.deepEqual(answers[3].index, [10]);
  const closest = rayHits(world.castRayClosestBits(0, 0, 50, 0, 1, ALL));
  assert.deepEqual(answers[3], closest);
  assert.ok(Math.abs(answers[3].x[0] - 9) < 1e-3, `the closest ray stops at the first box's face (${answers[3].x[0]})`);

  const all = rayHits(world.castRayAllBits(0, 0.5, 50, 0, 1, ALL));
  assert.deepEqual(answers[4], all);
  assert.deepEqual(sorted(answers[4].index), [10, 11, 12, 13]);
  assert.deepEqual(answers[5].index, [], 'a ray above the boxes hits nothing');

  assert.ok(answers[6].index.length > 0, 'particles are in the box');
  assert.deepEqual(sorted(answers[6].index), particles(world.particleQueryAabbHits(59, -1, 61, 1)));
  assert.ok(answers[7].index.length > 0, 'particles lie on the ray');
  assert.deepEqual(sorted(answers[7].index), particles(world.particleRayCastHits(55, 0, 65, 0)));
});

test('nothing posted, nothing answered; a ring not bound is a no-op', () => {
  const { physics, service } = makeWorld();
  assert.equal(service(), 0, 'no ring bound');
  physics.bindQueryRingSab(physics.createQueryRingSab(2, 8), -1);
  assert.equal(service(), 0, 'no bank posted');
});

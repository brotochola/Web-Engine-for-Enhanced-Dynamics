import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { physicsInitInBox2d } from '../helpers/physicsHostPayload.mjs';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindLiquidFunRender } from '../../src/render/liquidFunRender.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';

// E-257: physics' query services. Each service* call made its query callback, a closure (serviceLiquidFunQuery also a
// context), before the impl found nothing pending: six a doStep, six a chain-query wake. The callbacks are made once
// now: every call hands the impl the same function, which answers with the world of the moment and the request's
// filter, as the closures did. These run the physics worker whole on the shipped WASM (physicsWorkerVm.mjs), its query
// impls' service entries replaced by recorders.

const ALL = 0xffffffff;
const SERVICES = {
  aabb: ['Box2dQueryAabb', 'servicePendingQuery'],
  circle: ['Box2dOverlapCircle', 'servicePendingOverlapCircle'],
  rayAll: ['Box2dCastRayAll', 'servicePendingCastRayAll'],
  lfQuery: ['LiquidFunQuery', 'servicePendingLiquidFunQueryBurst'],
  lfExtract: ['LiquidFunExtract', 'servicePendingLiquidFunExtractBurst'],
};

/** The worker's impls keep their code; their service entries record the callback they are handed. */
function recordServices(context) {
  const handed = {};
  for (const [kind, [impl, entry]] of Object.entries(SERVICES)) {
    handed[kind] = [];
    context[impl] = { ...context[impl], [entry]: (fn) => handed[kind].push(fn) };
  }
  return handed;
}

/** Four static 20 px boxes along y = 1000 (entities 10..13 at x = 1000..1300; 13 in category 2), and particles at 1600. */
function makeWorld() {
  const w = bootLiquidFunWorker({ n: 16, maxCount: 2000, physics: { queryRingCapacity: 64 } });
  for (let k = 0; k < 4; k++) {
    w.spawn(10 + k, (e) => {
      RigidBody.active[e] = 1;
      RigidBody.static[e] = 1;
      Collider.active[e] = 1;
      Collider.shapeType[e] = ShapeType.Box;
      Collider.width[e] = 20;
      Collider.height[e] = 20;
      Collider.collisionLayer[e] = k === 3 ? 1 : 0;
      Collider.collisionMask[e] = ALL;
      Transform.x[e] = 1000 + 100 * k;
      Transform.y[e] = 1000;
    });
  }
  LiquidFun.createParticleBox({ posX: 1600, posY: 1000, halfWidth: 20, halfHeight: 20, trackGroup: true });
  w.step();
  return w;
}

const ringSource = readFileSync(new URL('../../src/box2d/box2dQueryRingImpl.js', import.meta.url), 'utf8');

/** The particles a logic worker's ring request of this kind gets: another path to the same LiquidFun query. */
function ringParticles(w, kind, a, b, c, d) {
  const scope = {};
  new Function('globalThis', ringSource)(scope);
  const logic = scope.Box2dQueryRing;
  logic.bindQueryRingSab(w.ready.queryRingSab, 0);
  logic.requestNextFrame(logic[kind], 1, 1, 0, 1, -1, a, b, c, d);
  logic.postFrame(1);
  w.context.weedjsServiceQueryRings();
  const cap = logic.queryRingHitCapacity();
  const hits = { index: new Int32Array(cap), fraction: new Float32Array(cap), x: new Float32Array(cap), y: new Float32Array(cap) };
  let out = [];
  logic.takeAnswers(hits, (entity, life, id, count) => { out = Array.from(hits.index.subarray(0, count)); }, null);
  return out.sort((p, q) => p - q);
}

test('every service call hands its impl the same callback, which answers with the world of the moment', () => {
  const w = makeWorld();
  try {
    const handed = recordServices(w.context);
    for (let k = 0; k < 3; k++) w.context.weedjsServiceQueries();
    for (const [kind, fns] of Object.entries(handed)) {
      assert.equal(fns.length, 3, `${kind}: one hand-over a call`);
      assert.ok(fns.every((f) => f === fns[0]), `${kind}: the same function each time, not a new closure`);
    }

    // The callbacks answer as the closures did: the box, the filter, the copy and the hits.
    const results = new Int32Array(8);
    const sorted = (n) => Array.from(results.subarray(0, n)).sort((p, q) => p - q);
    assert.deepEqual(sorted(handed.aabb[0](950, 980, 1150, 1020, 1, ALL, results, 8)), [10, 11]);
    assert.deepEqual(sorted(handed.aabb[0](950, 980, 1350, 1020, 1, 2, results, 8)), [13], 'the mask keeps category 2');
    assert.deepEqual(sorted(handed.circle[0](1200, 1000, 30, 1, ALL, results, 8)), [12]);
    const hits = new Float32Array(16);
    assert.equal(handed.rayAll[0](900, 1005, 500, 0, 1, 1, hits, 4), 3, 'the boxes of category 1');
    for (let h = 0; h < 3; h++) {
      const face = 1000 + 100 * (hits[h * 4] - 10) - 10;
      assert.ok(Math.abs(hits[h * 4 + 2] - face) < 0.5 && Math.abs(hits[h * 4 + 3] - 1005) < 0.5, 'stride 8 to stride 4');
      assert.ok(Math.abs(hits[h * 4 + 1] - (face - 900) / 500) < 1e-3);
    }
    const particles = new Int32Array(4096);
    const lf = (op, a, b, c, d) => {
      const n = handed.lfQuery[0](op, a, b, c, d, particles, 4096);
      return Array.from(particles.subarray(0, n)).sort((p, q) => p - q);
    };
    const OP = w.context.LiquidFunQuery;
    const inBox = lf(OP.OP_AABB, 1590, 990, 1610, 1010);
    assert.ok(inBox.length > 0);
    assert.deepEqual(inBox, ringParticles(w, 'KIND_PARTICLE_AABB', 1590, 990, 1610, 1010));
    const onRay = lf(OP.OP_RAY, 1550, 1000, 1650, 1000);
    assert.ok(onRay.length > 0);
    assert.deepEqual(onRay, ringParticles(w, 'KIND_PARTICLE_RAY', 1550, 1000, 1650, 1000));

    // An extraction: a new group of the particles asked for, and the reorder it makes counted for the renderer.
    const render = bindLiquidFunRender(w.init.buffers.liquidFunRender, 2000);
    const reordersBefore = Atomics.load(render.reorders, 0);
    const group = LiquidFun.getGroups()[0];
    const picked = new Int32Array([group.lastIndex - 1, group.lastIndex - 2, group.lastIndex - 3]);
    const made = handed.lfExtract[0](group.id, picked, 3, 0, 1);
    assert.ok(made >= 0 && made !== group.id, `a new group: ${made}`);
    assert.equal(Atomics.load(render.reorders, 0), reordersBefore + 1);
    w.step();
    assert.equal(LiquidFun.getGroups().find((g) => g.id === made)?.particleCount, 3);

    // A new world (a scene reload) answers through the same callbacks: no bodies in it yet.
    w.send(physicsInitInBox2d(w, 16, { physics: { queryRingCapacity: 64 } }));
    w.context.weedjsServiceQueries();
    assert.equal(handed.aabb.at(-1), handed.aabb[0]);
    assert.equal(handed.aabb[0](950, 980, 1150, 1020, 1, ALL, results, 8), 0);
  } finally {
    w.release();
  }
});

test('no world: no service hands anything over', () => {
  const w = loadPhysicsWorker();
  const handed = recordServices(w.context);
  w.context.weedjsServiceQueries();
  for (const [kind, fns] of Object.entries(handed)) assert.equal(fns.length, 0, kind);
});

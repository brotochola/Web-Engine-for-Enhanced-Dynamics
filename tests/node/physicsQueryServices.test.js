import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { physicsInitInBox2d } from '../helpers/physicsHostPayload.mjs';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindLiquidFunRender } from '../../src/render/liquidFunRender.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import {
  bindQueryAabbSab,
  box2dQueryAABBAsync,
  createQueryAabbSab,
  servicePendingQuery,
} from '../../src/box2d/box2dQueryAabb.js';
import { isPending } from '../../src/box2d/box2dSyncSlot.js';
import { box2dOverlapCircleAsync } from '../../src/box2d/box2dOverlapCircle.js';
import { box2dCastRayAllAsync } from '../../src/box2d/box2dCastRayAll.js';
import { liquidFunQueryAABBAsync, liquidFunRayCastAsync } from '../../src/box2d/liquidFunQuery.js';
import { liquidFunExtractAsync } from '../../src/box2d/liquidFunExtract.js';

// E-257: physics' query services. Each service* call made its query callback, a closure (serviceLiquidFunQuery also a
// context), before the impl found nothing pending: six a doStep, six a chain-query wake. The callbacks are made once
// now, with the bridge (weedjsPost.js), and answer with the world of the moment and the request's filter, as the
// closures did. These run the physics worker whole on the shipped WASM (physicsWorkerVm.mjs); the requests are a logic
// worker's async ones, which this realm makes on the same query modules (one instance a process), answered when the
// worker services its queries.

const ALL = 0xffffffff;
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

/** The particles a logic worker's ring request of this kind gets: another path to the same LiquidFun query. */
let ringCopies = 0;
async function ringParticles(w, kind, a, b, c, d) {
  // Logic's side of the ring: a copy of the ring module of its own (box2dQueryRingCore.js), as a logic worker has.
  const logic = await import(`../../src/box2d/box2dQueryRingCore.js?copy=${++ringCopies}`);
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

/** A logic worker's async request (`ask` posts it), answered by the worker's query services: what it resolves to. */
function answered(w, ask) {
  const answer = ask();
  w.context.weedjsServiceQueries();
  return answer;
}

/** The garbage collector, for a heap measure (V8's flag set at run time; the vm context of a new realm exposes it). */
function exposedGc() {
  v8.setFlagsFromString('--expose-gc');
  return vm.runInNewContext('gc');
}

test('a service call with nothing pending makes nothing (E-257: no callback made a call)', () => {
  const w = makeWorld();
  try {
    const service = w.bridge.weedjsServiceQueries;
    const gc = exposedGc();
    w.scope.run(() => {
      for (let k = 0; k < 1000; k++) service();
      gc();
      const before = v8.getHeapStatistics().used_heap_size;
      for (let k = 0; k < 20000; k++) service();
      const grown = v8.getHeapStatistics().used_heap_size - before;
      // Six closures a call made 20 000 calls grow the heap by megabytes.
      assert.ok(grown < 256 * 1024, `20 000 service calls grew the heap ${grown} bytes`);
    });
  } finally {
    w.release();
  }
});

test('each callback answers with the world of the moment and the request\'s filter', async () => {
  const w = makeWorld();
  try {
    // The box, the filter, the copy and the hits.
    const results = new Int32Array(8);
    const sorted = (n) => Array.from(results.subarray(0, n)).sort((p, q) => p - q);
    const box = (x0, y0, x1, y1, maskBits) => answered(w, () => box2dQueryAABBAsync(x0, y0, x1, y1, results, { categoryBits: 1, maskBits }));
    assert.deepEqual(sorted(await box(950, 980, 1150, 1020, ALL)), [10, 11]);
    assert.deepEqual(sorted(await box(950, 980, 1350, 1020, 2)), [13], 'the mask keeps category 2');
    const circle = await answered(w, () => box2dOverlapCircleAsync(1200, 1000, 30, results, { categoryBits: 1, maskBits: ALL }));
    assert.deepEqual(sorted(circle), [12]);
    const hits = await answered(w, () => box2dCastRayAllAsync(900, 1005, 500, 0, [], { categoryBits: 1, maskBits: 1 }));
    assert.equal(hits.length, 3, 'the boxes of category 1');
    for (const hit of hits) {
      const face = 1000 + 100 * (hit.entityIndex - 10) - 10;
      assert.ok(Math.abs(hit.hitX - face) < 0.5 && Math.abs(hit.hitY - 1005) < 0.5, `hit at (${hit.hitX}, ${hit.hitY})`);
      assert.ok(Math.abs(hit.fraction - (face - 900) / 500) < 1e-3);
    }
    const particles = new Int32Array(4096);
    const lf = async (ask) => {
      const n = await answered(w, () => ask(particles));
      return Array.from(particles.subarray(0, n)).sort((p, q) => p - q);
    };
    const inBox = await lf((out) => liquidFunQueryAABBAsync(1590, 990, 1610, 1010, out));
    assert.ok(inBox.length > 0);
    assert.deepEqual(inBox, await ringParticles(w, 'KIND_PARTICLE_AABB', 1590, 990, 1610, 1010));
    const onRay = await lf((out) => liquidFunRayCastAsync(1550, 1000, 1650, 1000, out));
    assert.ok(onRay.length > 0);
    assert.deepEqual(onRay, await ringParticles(w, 'KIND_PARTICLE_RAY', 1550, 1000, 1650, 1000));

    // An extraction: a new group of the particles asked for, and the reorder it makes counted for the renderer.
    const render = bindLiquidFunRender(w.init.buffers.liquidFunRender, 2000);
    const reordersBefore = Atomics.load(render.reorders, 0);
    const group = LiquidFun.getGroups()[0];
    const picked = new Int32Array([group.lastIndex - 1, group.lastIndex - 2, group.lastIndex - 3]);
    const made = await answered(w, () => liquidFunExtractAsync(group.id, picked, 3, { trackGroup: true }));
    assert.ok(made >= 0 && made !== group.id, `a new group: ${made}`);
    assert.equal(Atomics.load(render.reorders, 0), reordersBefore + 1);
    w.step();
    assert.equal(LiquidFun.getGroups().find((g) => g.id === made)?.particleCount, 3);

    // A new world (a scene reload) answers through the same callbacks: no bodies in it yet.
    w.send(physicsInitInBox2d(w, 16, { physics: { queryRingCapacity: 64 } }));
    assert.equal(await box(950, 980, 1150, 1020, ALL), 0);
  } finally {
    w.release();
  }
});

test('no world: a request stays pending, unanswered, until there is one', async () => {
  const w = loadPhysicsWorker();
  const sab = createQueryAabbSab();
  bindQueryAabbSab(sab);
  try {
    const results = new Int32Array(4);
    const asked = box2dQueryAABBAsync(0, 0, 1, 1, results);
    w.context.weedjsServiceQueries();
    assert.equal(isPending(new Int32Array(sab)), true, 'answered with no world');
    // Answered by hand, so the request ends.
    servicePendingQuery(() => 0);
    assert.equal(await asked, 0);
  } finally {
    bindQueryAabbSab(null);
  }
});

/**
 * DX-QUERYHOOK: physics answers a logic worker's ...NextFrame requests between steps. These run the physics worker whole
 * on the shipped WASM (physicsWorkerVm.mjs), its query ring the one box2dReady hands logic, and logic's side of the ring
 * as shipped (box2dQueryRingImpl.js, run whole). Each kind of request gets the hits of that query in the world.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindLiquidFunQuerySab } from '../../src/box2d/liquidFunQuery.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';

const ALL = 0xffffffff;
const ringSource = readFileSync(new URL('../../src/box2d/box2dQueryRingImpl.js', import.meta.url), 'utf8');

/** Logic's side of the ring, box2dQueryRingImpl.js run whole in a scope of its own. */
function loadRing() {
  const scope = {};
  new Function('globalThis', ringSource)(scope);
  return scope.Box2dQueryRing;
}

/**
 * Four static 20 px boxes along y = 1000 (entities 10..13 at x = 1000, 1100, 1200, 1300; entity 13 in category 2) and
 * a block of particles around (1600, 1000).
 */
function makeWorld(queryRingCapacity = 64) {
  const w = bootLiquidFunWorker({ n: 16, maxCount: 2000, physics: { queryRingCapacity } });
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
  LiquidFun.createParticleBox({ posX: 1600, posY: 1000, halfWidth: 20, halfHeight: 20 });
  w.step();
  return w;
}

test('each kind of request is answered with the hits its query finds', async () => {
  const w = makeWorld();
  try {
    const logic = loadRing();
    logic.bindQueryRingSab(w.ready.queryRingSab, 0);
    const R = logic;
    const requests = [
      ['box', R.KIND_AABB, [950, 980, 1150, 1020], [1, ALL]],
      ['box, category 2 only', R.KIND_AABB, [950, 980, 1350, 1020], [1, 2]],
      ['circle', R.KIND_OVERLAP_CIRCLE, [1200, 1000, 30, 0], [1, ALL]],
      ['closest ray', R.KIND_RAY_CLOSEST, [900, 1000, 500, 0], [1, ALL]],
      ['ray, all', R.KIND_RAY_ALL, [900, 1005, 500, 0], [1, ALL]],
      ['ray missing', R.KIND_RAY_ALL, [900, 1050, 500, 0], [1, ALL]],
      ['particles in a box', R.KIND_PARTICLE_AABB, [1590, 990, 1610, 1010], [1, ALL]],
      ['particles on a ray', R.KIND_PARTICLE_RAY, [1550, 1000, 1650, 1000], [1, ALL]],
    ];
    requests.forEach(([, kind, [a, b, c, d], [cat, mask]], id) => {
      assert.equal(logic.requestNextFrame(kind, 5, 7, id, cat, mask | 0, a, b, c, d), true);
    });
    logic.postFrame(1);
    assert.equal(w.context.weedjsServiceQueryRings(), requests.length);

    const cap = logic.queryRingHitCapacity();
    const hits = { index: new Int32Array(cap), fraction: new Float32Array(cap), x: new Float32Array(cap), y: new Float32Array(cap) };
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

    const sorted = (a) => a.slice().sort((p, q) => p - q);
    assert.deepEqual(sorted(answers[0].index), [10, 11]);
    assert.deepEqual(answers[1].index, [13], 'the mask keeps category 2 only');
    assert.deepEqual(answers[2].index, [12]);
    assert.deepEqual(answers[3].index, [10]);
    assert.ok(Math.abs(answers[3].x[0] - 990) < 0.5 && Math.abs(answers[3].y[0] - 1000) < 0.5,
      `the closest ray stops at the first box's face (${answers[3].x[0]}, ${answers[3].y[0]})`);
    assert.ok(Math.abs(answers[3].fraction[0] - 90 / 500) < 1e-3, `fraction ${answers[3].fraction[0]}`);
    assert.deepEqual(sorted(answers[4].index), [10, 11, 12, 13]);
    answers[4].x.forEach((x, h) => {
      const face = 1000 + 100 * (answers[4].index[h] - 10) - 10;
      assert.ok(Math.abs(x - face) < 0.5, `a ray hit at the face of box ${answers[4].index[h]}: ${x}`);
    });
    assert.deepEqual(answers[5].index, [], 'a ray above the boxes hits nothing');

    // The particles: what LiquidFun's waiting forms find in the same world.
    bindLiquidFunQuerySab(w.ready.liquidFunQuerySab);
    const waiting = async (ask) => {
      const out = new Int32Array(4096);
      const pending = ask(out);
      await new Promise((resolve) => setTimeout(resolve, 5));
      w.context.weedjsServiceQueries();
      return sorted(Array.from(out.subarray(0, await pending)));
    };
    assert.ok(answers[6].index.length > 0, 'particles are in the box');
    assert.deepEqual(sorted(answers[6].index), await waiting((out) => LiquidFun.queryAABBAsync(1590, 990, 1610, 1010, out)));
    assert.ok(answers[7].index.length > 0, 'particles lie on the ray');
    assert.deepEqual(sorted(answers[7].index), await waiting((out) => LiquidFun.rayCastAsync(1550, 1000, 1650, 1000, out)));
  } finally {
    bindLiquidFunQuerySab(null);
    w.release();
  }
});

test('nothing posted, nothing answered; no ring, nothing to service', () => {
  const none = makeWorld(0);
  try {
    assert.equal(none.context.weedjsServiceQueryRings(), 0, 'no ring (physics.queryRingCapacity 0)');
  } finally {
    none.release();
  }
  const quiet = makeWorld();
  try {
    assert.equal(quiet.context.weedjsServiceQueryRings(), 0, 'no bank posted');
  } finally {
    quiet.release();
  }
});

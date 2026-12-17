import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fillRayCastHit,
  createRayCastSab,
  bindRayCastSab,
  box2dCastRayClosestAsync,
  servicePendingRayCast,
} from '../../src/box2d/box2dRayCast.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

test('fillRayCastHit mutates the same out object', () => {
  const out = { hit: true, entityIndex: 9, fraction: 1, hitX: 1, hitY: 1 };
  const miss = fillRayCastHit(0, [1, 0.5, 3, 4], out);
  assert.equal(miss, out);
  assert.equal(out.hit, false);
  assert.equal(out.entityIndex, -1);
  assert.equal(out.fraction, 0);
  assert.equal(out.hitX, 0);
  assert.equal(out.hitY, 0);

  const hits = [17, 0.25, 8, 9];
  const hit = fillRayCastHit(1, hits, out);
  assert.equal(hit, out);
  assert.equal(out.hit, true);
  assert.equal(out.entityIndex, 17);
  assert.equal(out.fraction, 0.25);
  assert.equal(out.hitX, 8);
  assert.equal(out.hitY, 9);
});

test("the physics worker answers a closest-ray request with Box2D's closest hit, its filter as bits", async () => {
  const w = bootPhysicsBodies(4, { physics: { gravity: { x: 0, y: 0 } } });
  try {
    // A static 40×40 box on collision layer 2 at (200, 100).
    w.spawn(1, (e) => {
      RigidBody.active[e] = 1;
      RigidBody.static[e] = 1;
      Collider.active[e] = 1;
      Collider.shapeType[e] = 0;
      Collider.width[e] = 40;
      Collider.height[e] = 40;
      Collider.collisionLayer[e] = 2;
      Collider.collisionMask[e] = 0xffffffff;
      Transform.x[e] = 200;
      Transform.y[e] = 100;
    });
    w.step();
    // A logic worker's request (made here on the same ray module), answered when the worker services its queries.
    // physicsQueryServices.test.js checks that a service call makes no callback (no garbage a frame).
    const cast = (maskBits) => {
      const answer = box2dCastRayClosestAsync(0, 100, 400, 0, null, { categoryBits: 1, maskBits });
      w.context.weedjsServiceQueries();
      return answer;
    };
    const hit = await cast(1 << 2);
    assert.equal(hit.hit, true);
    assert.equal(hit.entityIndex, 1);
    assert.ok(Math.abs(hit.hitX - 180) < 0.5 && Math.abs(hit.hitY - 100) < 0.5, `hit at (${hit.hitX}, ${hit.hitY})`);
    assert.ok(Math.abs(hit.fraction - 0.45) < 0.002, `fraction ${hit.fraction}`);
    // The filter goes to Box2D as bits: a mask without layer 2 misses.
    assert.deepEqual({ ...(await cast(1 << 3)) }, { hit: false, entityIndex: -1, fraction: 0, hitX: 0, hitY: 0 });
  } finally {
    w.release();
  }
});

test('a cast function that returns nothing answers the requester a miss, not a service error', async () => {
  bindRayCastSab(createRayCastSab());
  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const pending = box2dCastRayClosestAsync(1, 2, 3, 4);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(servicePendingRayCast(() => undefined), 1);
    assert.deepEqual({ ...(await pending) }, { hit: false, entityIndex: -1, fraction: 0, hitX: 0, hitY: 0 });
    assert.deepEqual(errors, []);
  } finally {
    console.error = error;
    bindRayCastSab(null);
  }
});

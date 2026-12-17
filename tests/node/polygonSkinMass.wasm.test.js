/**
 * B20. The physics worker sets density = RigidBody.mass / area. With a polygon
 * skin (Collider.radius on a polygon) Box2D weighs more than the hull, so the
 * worker's area must be the one Box2D uses, or the body weighs more than its
 * RigidBody.mass. Measured here on the physics worker whole, on the shipped WASM
 * (physicsWorkerVm.mjs): a known impulse, mass = impulse / velocity.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ColliderFixture } from '../../src/core/colliderFixture.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

// Counter-clockwise outlines: makePolygon refuses a clockwise one, so none reaches the worker.
const POLYS = {
  square: [-5, -5, 5, -5, 5, 5, -5, 5],
  triangle: [0, 0, 30, 0, 0, 20],
  hexagon: Array.from({ length: 12 }, (_, k) => {
    const a = (Math.floor(k / 2) * Math.PI) / 3;
    return k % 2 === 0 ? 15 * Math.cos(a) : 15 * Math.sin(a);
  }),
  collinear: [0, 0, 10, 0, 20, 0, 20, 20, 0, 20],
  sliver: [0, 0, 40, 0, 40, 3, 0, 3],
};
const SKINS = [0, 0.5, 1, 2.5, 6];
const MASS = 3;
const IMPULSE = 300;

/** The worker with n entities and a fixture pool (compound polygons), no gravity. */
function boot(n) {
  const maxFixtures = 16;
  const fixtureData = new SharedArrayBuffer(ColliderFixture.getBufferSize(maxFixtures, n));
  ColliderFixture.initializeArrays(fixtureData, maxFixtures, n);
  const freeList = new Uint16Array(new SharedArrayBuffer(maxFixtures * 2));
  const freeListTop = new Int32Array(new SharedArrayBuffer(8));
  resetFreeList(freeListTop, freeList, maxFixtures, 1);
  ColliderFixture.initialize(maxFixtures);
  ColliderFixture.initializeFreeList(freeList.buffer, freeListTop.buffer);
  return bootPhysicsBodies(n, {
    physics: { gravity: { x: 0, y: 0 } },
    fixtures: { enabled: true, maxFixturePoolSize: maxFixtures, entityIdWidth: 16, entityCount: n, data: fixtureData, dataByte: 0 },
  });
}

/** A dynamic body at x of MASS, its shape made by makeShape, with this skin. */
function skinned(x, skin, makeShape) {
  return (e) => {
    RigidBody.active[e] = 1;
    RigidBody.static[e] = 0;
    Collider.active[e] = 1;
    Collider.collisionMask[e] = 0xffffffff;
    assert.equal(makeShape(e), true);
    Collider.radius[e] = skin;
    RigidBody.mass[e] = MASS;
    Transform.x[e] = x;
    Transform.y[e] = 0;
  };
}

/** Spawns each case, kicks it with IMPULSE, and checks Box2D's mass (IMPULSE / vx) is MASS. */
function assertMasses(cases) {
  const w = boot(cases.length);
  try {
    cases.forEach((c, e) => w.spawn(e, skinned(e * 2000, c.skin, c.makeShape)));
    w.step();
    cases.forEach((_, e) => RigidBody.applyImpulse(e, IMPULSE, 0));
    w.step();
    cases.forEach((c, e) => {
      const mass = IMPULSE / RigidBody.vx[e];
      assert.ok(Math.abs(mass - MASS) <= MASS * 2e-3, `${c.name}: Box2D mass ${mass.toFixed(4)}, RigidBody.mass ${MASS}`);
    });
  } finally {
    w.release();
  }
}

test('the physics worker weighs a skinned polygon by the area Box2D uses', () => {
  const cases = [];
  for (const [name, verts] of Object.entries(POLYS)) {
    for (const skin of SKINS) cases.push({ name: `${name} r=${skin}`, skin, makeShape: (e) => Collider.makePolygon(e, verts) });
  }
  assertMasses(cases);
});

test('a compound of skinned polygons gets the mass RigidBody.mass says', () => {
  const pieces = [[0, 0, 20, 0, 0, 20], [20, 0, 20, 20, 0, 20]];
  assertMasses(SKINS.map((skin) => ({ name: `compound r=${skin}`, skin, makeShape: (e) => Collider.replacePolygons(e, pieces) })));
});

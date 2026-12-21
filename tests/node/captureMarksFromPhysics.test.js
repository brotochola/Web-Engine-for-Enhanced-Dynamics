/**
 * E-695: logic's capture copies the poses of the entities marked moved or turned (E-692, E-699); the bodies physics
 * moves are marked by physics, from the list of bodies it moved (box2dMovedBodies.js markMovedForCapture), so a class
 * with a body is no longer copied whole every capture. A body physics moved is marked, a still one is not, and a mark
 * another writer set stays.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import {
  bindMovedBodies,
  createMovedBodiesSab,
  markMovedForCapture,
  publishMovedBodies,
} from '../../src/box2d/box2dMovedBodies.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

test('markMovedForCapture marks each body the last publish listed, moved and turned, and nothing else', () => {
  bindMovedBodies(createMovedBodiesSab(16));
  try {
    const moved = new Uint8Array(16);
    const turned = new Uint8Array(16);
    moved[11] = 1; // another writer's mark (a pose method on logic)
    publishMovedBodies(Int32Array.of(3, 9), Uint8Array.of(0, 1), 2, Uint32Array.of(5, 3), 2, new Uint8Array(16));
    assert.equal(markMovedForCapture(moved, turned), 3);
    assert.deepEqual([...moved.keys()].filter((e) => moved[e] === 1), [3, 5, 9, 11]);
    assert.deepEqual([...turned.keys()].filter((e) => turned[e] === 1), [3, 5, 9]);
    // A list longer than the marks: the entities past them are left alone.
    publishMovedBodies(Int32Array.of(15), Uint8Array.of(0), 1, null, 0, null);
    assert.equal(markMovedForCapture(new Uint8Array(8), new Uint8Array(8)), 1);
  } finally {
    bindMovedBodies(null);
  }
});

test('the physics worker marks the bodies its step moved for the capture, not a still one', () => {
  const w = bootPhysicsBodies(8, { physics: { gravity: { x: 0, y: 600 }, sleeping: false } });
  try {
    const body = (e, x, isStatic) => w.spawn(e, (i) => {
      RigidBody.active[i] = 1;
      RigidBody.static[i] = isStatic ? 1 : 0;
      Collider.active[i] = 1;
      Collider.collisionMask[i] = 0xffffffff;
      Collider.shapeType[i] = ShapeType.Box;
      Collider.width[i] = 10;
      Collider.height[i] = 10;
      Transform.x[i] = x;
      Transform.y[i] = 0;
      Transform.rotC[i] = 1;
      Transform.rotS[i] = 0;
      RigidBody.setMass(i, 1);
    });
    body(2, 0, false);
    body(5, 200, true);
    w.step(); // the bodies made
    w.step();
    assert.equal(Transform._poseMoved.length, 8, 'the link region is bound in this realm, on the worker\'s memory');
    Transform._poseMoved.fill(0); // the capture took the marks
    Transform._poseTurned.fill(0);
    const y = Transform.y[2];
    w.step();
    assert.ok(Transform.y[2] > y, 'gravity moved the dynamic body');
    assert.equal(Transform._poseMoved[2], 1, 'the body physics moved is marked moved');
    assert.equal(Transform._poseTurned[2], 1, 'and turned');
    assert.equal(Transform._poseMoved[5], 0, 'the static body is not marked');
    assert.equal(Transform._poseTurned[5], 0);
    Transform._poseMoved[7] = 1;
    w.step();
    assert.equal(Transform._poseMoved[7], 1, 'a mark another writer set stays');
    assert.equal(Transform._poseMoved[0] + Transform._poseMoved[1] + Transform._poseMoved[3], 0, 'no entity without a body');
  } finally {
    w.release();
  }
});

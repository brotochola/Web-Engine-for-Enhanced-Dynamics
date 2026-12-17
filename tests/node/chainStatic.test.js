import test from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { RigidBody, RIGID_BODY_CHAIN_STATIC } from '../../src/components/rigidBody.js';
import { ChainPoints } from '../../src/core/chainPoints.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { Transform } from '../../src/components/transform.js';
import { bootPhysicsBodies } from '../helpers/physicsWorkerBodies.mjs';

test('a dynamic chain is stored as a static body', () => {
  const n = 1;
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(n)), n);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(n)), n);
  RigidBody.active[0] = 1;
  RigidBody.static[0] = 0;
  Collider.active[0] = 1;
  Collider.shapeType[0] = ShapeType.Chain;
  Collider.width[0] = 10;
  Collider.height[0] = 4;
  const warns = [];
  const orig = console.warn;
  console.warn = (msg) => warns.push(String(msg));
  try {
    RigidBody.syncMassFromCollider(0);
    assert.equal(RigidBody.static[0], RIGID_BODY_CHAIN_STATIC);
    assert.equal(RigidBody.mass[0], 0);
    assert.equal(RigidBody.invMass[0], 0);
    assert.equal(RigidBody.inertia[0], 0);
    assert.equal(RigidBody.invInertia[0], 0);
    assert.equal(warns.length, 1);
    RigidBody.syncMassFromCollider(0);
    assert.equal(warns.length, 1);
  } finally {
    console.warn = orig;
  }
});

test('setChain warns once when the outline is too short', () => {
  ChainPoints.initializeArrays(new SharedArrayBuffer(ChainPoints.getBufferSize(8, 1)), 8, 1);
  const warns = [];
  const orig = console.warn;
  console.warn = (msg) => warns.push(String(msg));
  try {
    assert.equal(Collider.setChain(0, new Float32Array([0, 0, 1, 0]), null, false), false);
    assert.equal(Collider.setChain(0, new Float32Array([0, 0, 1, 0]), null, false), false);
  } finally {
    console.warn = orig;
  }
  assert.equal(warns.length, 1);
  assert.match(warns[0], /count/);
  assert.equal(ChainPoints.lastError.code, 'count');
});

// B29 (mass sync flips body type). The chain-static flag used to be 1, the same
// as a user's static, so a body that had a chain for a while stayed static for
// good after its collider became a polygon.
test('a body static only because of its chain is dynamic again without it', async () => {
  const { bindBodySyncBuffers, BODY_DIRTY } = await import('../../src/box2d/box2dBodySync.js');
  const n = 2;
  const buffers = {
    bodyDirtyFlags: new SharedArrayBuffer(n * 4),
    bodyDirtyWords: new SharedArrayBuffer(4),
    bodyGeneration: new SharedArrayBuffer(n * 4),
  };
  bindBodySyncBuffers(buffers);
  const flags = new Int32Array(buffers.bodyDirtyFlags);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(n)), n);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(n)), n);
  const orig = console.warn;
  console.warn = () => {};
  try {
    for (const i of [0, 1]) {
      RigidBody.active[i] = 1;
      Collider.active[i] = 1;
      Collider.shapeType[i] = ShapeType.Chain;
    }
    RigidBody.static[1] = 1; // the user's static
    RigidBody.syncMassFromCollider(0);
    RigidBody.syncMassFromCollider(1);
    assert.equal(RigidBody.static[0], RIGID_BODY_CHAIN_STATIC);
    assert.equal(RigidBody.static[1], 1);

    flags.fill(0);
    assert.equal(Collider.makePolygon(0, [0, 0, 10, 0, 10, 10, 0, 10]), true);
    assert.equal(Collider.makePolygon(1, [0, 0, 10, 0, 10, 10, 0, 10]), true);
    assert.equal(RigidBody.static[0], 0, 'dynamic again');
    assert.ok(RigidBody.invMass[0] > 0);
    assert.equal(flags[0] & BODY_DIRTY.BODY_TYPE, BODY_DIRTY.BODY_TYPE, 'physics told to switch the type');
    assert.equal(RigidBody.static[1], 1, 'a user static stays static');
    assert.equal(RigidBody.invMass[1], 0);
  } finally {
    console.warn = orig;
  }
});

test('the physics worker keeps a chain body static even while RigidBody.static still says dynamic', () => {
  // Box2D 3 chains belong on static bodies. The logic side marks such a body static (above), but physics does not rely
  // on that flag: a chain body is made static, and a body whose collider becomes a chain is switched to static.
  const n = 4;
  const maxChainPoints = 16;
  const chainData = new SharedArrayBuffer(ChainPoints.getBufferSize(maxChainPoints, n));
  ChainPoints.initializeArrays(chainData, maxChainPoints, n);
  const w = bootPhysicsBodies(n, {
    physics: { gravity: { x: 0, y: 1000 } },
    chains: { enabled: true, maxChainPoints, entityCount: n, lengthUnitsPerMeter: 100, data: chainData, dataByte: 0 },
  });
  const outline = new Float32Array([-60, 0, -20, 0, 20, 0, 60, 0]);
  const dynamicBox = (x) => (e) => {
    RigidBody.active[e] = 1;
    RigidBody.static[e] = 0;
    RigidBody.mass[e] = 1;
    Collider.active[e] = 1;
    Collider.shapeType[e] = ShapeType.Box;
    Collider.width[e] = 20;
    Collider.height[e] = 20;
    Collider.collisionMask[e] = 0xffffffff;
    Transform.x[e] = x;
    Transform.y[e] = 100;
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    w.spawn(0, dynamicBox(100));
    w.spawn(1, (e) => {
      dynamicBox(400)(e);
      assert.equal(Collider.setChain(e, outline, 4, false), true);
      RigidBody.static[e] = 0;
      // Only its lifecycle marked: the body is made by the create rule alone, no type switch after.
      new Int32Array(w.init.buffers.bodyDirtyFlags)[e] = 0;
    });
    w.spawn(2, dynamicBox(700));
    w.step();
    assert.ok(Transform.y[0] > 100, 'a dynamic box falls');
    assert.ok(Transform.y[2] > 100, 'so does the box that becomes a chain, before it does');
    // Its collider becomes a chain (setChain marks the geometry, the mass and the body type), the flag left dynamic.
    assert.equal(Collider.setChain(2, outline, 4, false), true);
    RigidBody.static[2] = 0;
    w.step();
    const yAtSwitch = Transform.y[2];
    for (let s = 0; s < 10; s++) w.step();
    assert.ok(Transform.y[0] > 110, 'the box keeps falling');
    assert.equal(Transform.y[1], 100, 'a chain made on a dynamic RigidBody does not fall');
    assert.equal(Transform.y[2], yAtSwitch, 'a body switched to a chain stops');
  } finally {
    console.warn = warn;
    w.release();
  }
});

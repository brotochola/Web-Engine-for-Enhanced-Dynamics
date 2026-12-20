import test from 'node:test';
import { bitsOfFlags } from '../../src/core/entityTypes.js';
import assert from 'node:assert/strict';

import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import {
  BOX2D_CMD,
  bindCommandRing,
  createCommandRingSab,
  drainCommandRing,
} from '../../src/box2d/box2dCommandRing.js';
import { bindPoseColumns } from '../bench/workerHarness.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { clearEntityTypes, noteEntityType } from '../../src/core/entityTypes.js';
import { DT, FORCE_PATHS, bootForceWorker } from '../helpers/bodyForcesWorker.mjs';

// DX 2: applyForce / applyTorque hold until the body's next tick, through the
// ax / ay / angularAccel columns the physics worker already turns into a force
// (× mass) and a torque (× inertia). applyImpulse / applyAngularImpulse are
// commands that run Box2D's own impulse once, so several add up. What physics does with the columns and the commands
// runs on the physics worker whole, on the shipped WASM (bodyForcesWorker.mjs).

const N = 4;
function setup() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(N)), N);
  bindPoseColumns(N);
  for (let i = 0; i < N; i++) {
    Transform.active[i] = 1;
    RigidBody.active[i] = 1;
    Collider.active[i] = 1;
    Collider.shapeType[i] = ShapeType.Box;
    Transform.rotC[i] = 1;
    Transform.rotS[i] = 0;
    RigidBody.mass[i] = 4;
    RigidBody.invMass[i] = 0.25;
    RigidBody.inertia[i] = 10;
    RigidBody.invInertia[i] = 0.1;
  }
}

test('applyForce at the centre adds force / mass to ax, ay', () => {
  setup();
  RigidBody.applyForce(1, 8, -4);
  RigidBody.applyForce(1, 4, 0);
  assert.equal(RigidBody.ax[1], 3);
  assert.equal(RigidBody.ay[1], -1);
  assert.equal(RigidBody.angularAccel[1], 0);
});

test('applyForce at a point also turns the body about its centre of mass', () => {
  setup();
  Transform.x[2] = 100;
  Transform.y[2] = 50;
  // 10 px right of the centre, pushing down (+y): torque = 10 × 6 = 60
  RigidBody.applyForce(2, 0, 6, 110, 50);
  assert.equal(RigidBody.ay[2], 1.5);
  assert.equal(RigidBody.angularAccel[2], 6, 'torque × invInertia');
});

test('a polygon turns about its centroid, rotated with the body', () => {
  setup();
  Collider.shapeType[3] = ShapeType.Polygon;
  Collider.polyCount[3] = 3;
  Collider.polyCentroidX[3] = 4; // local centroid (4, 0)
  Collider.polyCentroidY[3] = 0;
  Transform.x[3] = 0;
  Transform.y[3] = 0;
  Transform.rotC[3] = 0; // turned 90°: the centroid sits at world (0, 4)
  Transform.rotS[3] = 1;
  RigidBody.applyForce(3, 2, 0, 0, 0); // at the body origin, 4 px above the centroid
  // r = (0, 0) - (0, 4) = (0, -4); torque = rx·fy − ry·fx = 0 − (−4)(2) = 8
  assert.ok(Math.abs(RigidBody.angularAccel[3] - 0.8) < 1e-6, `${RigidBody.angularAccel[3]}`);
});

test('an offset collider turns about its shifted centre', () => {
  setup();
  Collider.offsetX[0] = -5; // box shifted 5 px left of the body origin
  Transform.x[0] = 0;
  Transform.y[0] = 0;
  RigidBody.applyForce(0, 0, 2, 0, 0); // at the origin, 5 px right of the box centre
  // r = (0, 0) - (-5, 0) = (5, 0); torque = 5 × 2 = 10
  assert.ok(Math.abs(RigidBody.angularAccel[0] - 1) < 1e-6, `${RigidBody.angularAccel[0]}`);
});

test('applyTorque adds torque × invInertia; static and unpowered bodies stay put', () => {
  setup();
  RigidBody.applyTorque(0, 30);
  assert.equal(RigidBody.angularAccel[0], 3);
  RigidBody.invMass[1] = 0; // static: infinite mass
  RigidBody.invInertia[1] = 0;
  RigidBody.applyForce(1, 100, 100, 50, 50);
  RigidBody.applyTorque(1, 100);
  assert.deepEqual([RigidBody.ax[1], RigidBody.ay[1], RigidBody.angularAccel[1]], [0, 0, 0]);
});

// The physics worker whole on the shipped WASM (bodyForcesWorker.mjs), on both of its force paths (Box2D's batch
// export, and the per-body calls of a build without it): the body moves and turns as the force asked for moves it.
for (const path of FORCE_PATHS) {
  test(`${path}: the physics force pass turns those columns back into the force and torque asked for`, () => {
    const w = bootForceWorker(2, path);
    try {
      w.body(1, { x: 0, y: 0, width: 20, height: 20, mass: 4 }); // inertia 4 × (20² + 20²) / 12 = 266.7
      w.step(); // the body made
      RigidBody.applyForce(1, 12, -8, 30, 0); // at (30, 0): torque = 30 × -8 = -240
      const { forces, torques } = w.stepForces();
      const near = (actual, expected, what) => {
        assert.ok(Math.abs(actual - expected) <= 1e-6, `${what}: ${actual} vs ${expected}`);
      };
      near(RigidBody.vx[1], (12 / 4) * DT, 'vx = fx / mass × dt');
      near(RigidBody.vy[1], (-8 / 4) * DT, 'vy');
      near(RigidBody.angularVelocity[1], (-240 / RigidBody.inertia[1]) * DT, 'angular velocity: torque / inertia × dt');
      if (path === 'per-body') {
        assert.deepEqual(forces, [[1, 12, -8]]);
        assert.equal(torques.length, 1);
        assert.ok(Math.abs(torques[0][1] - -240) < 1e-3, `torque ${torques[0][1]}`);
      } else {
        assert.deepEqual([forces, torques], [[], []], 'the batch: no call a body');
      }
    } finally {
      w.release();
    }
  });
}

test('impulses are commands: point or centre, linear or angular, in order', () => {
  setup();
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  try {
    RigidBody.applyImpulse(2, 5, -6);
    RigidBody.applyImpulse(2, 1, 2, 30, 40);
    RigidBody.applyAngularImpulse(2, 7);
    assert.equal(RigidBody.vx[2], 0, 'no local echo: the step after applies it once');
    const calls = [];
    drainCommandRing(new Int32Array(sab), new Float32Array(sab), {
      applyImpulse: (e, ix, iy, px, py) => calls.push(['impulse', e, ix, iy, px, py]),
      applyAngularImpulse: (e, imp) => calls.push(['angular', e, imp]),
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0].slice(0, 4), ['impulse', 2, 5, -6]);
    assert.ok(Number.isNaN(calls[0][4]) && Number.isNaN(calls[0][5]), 'no point: centre');
    assert.deepEqual(calls[1], ['impulse', 2, 1, 2, 30, 40]);
    assert.deepEqual(calls[2], ['angular', 2, 7]);
    assert.ok(BOX2D_CMD.APPLY_IMPULSE > 0 && BOX2D_CMD.APPLY_ANGULAR_IMPULSE > 0);
  } finally {
    bindCommandRing(null);
  }
});

test('RigidBody.setVelocity writes the columns and sends Box2D the velocity once, as entity.setVelocity does', () => {
  setup();
  // E-533: the static reads the entity's components by its type, as entity.setVelocity reads its class's.
  class Crate {
    static components = [RigidBody, Collider];
  }
  class Marker {
    static components = [];
  }
  noteEntityType(5, Crate);
  noteEntityType(6, Marker);
  Transform.entityType.fill(5);
  Transform.entityType[0] = 6;
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  try {
    RigidBody.setVelocity(1, 30, -40);
    RigidBody.setVelocity(1, 30, -40); // the same again: nothing more
    RigidBody.setVelocity(3, 0, 0); // already still: nothing
    RigidBody.setVelocity(2, 0.1, 0.2);
    RigidBody.setVelocity(2, 0.1, 0.2); // not float32 numbers: the same once stored as float32
    RigidBody.setVelocity(0, 5, 5); // no RigidBody: nothing, as entity.setVelocity
    assert.equal(RigidBody.vx[1], 30);
    assert.equal(RigidBody.vy[1], -40);
    assert.equal(RigidBody.vx[0], 0);
    const calls = [];
    drainCommandRing(new Int32Array(sab), new Float32Array(sab), {
      setVelocity: (e, vx, vy) => calls.push([e, vx, vy]),
    });
    assert.deepEqual(calls, [[1, 30, -40], [2, Math.fround(0.1), Math.fround(0.2)]]);
  } finally {
    bindCommandRing(null);
    clearEntityTypes();
  }
});

test('the physics worker runs Box2D impulses: centre without a point, at the point with one', () => {
  // The worker whole on the shipped WASM, its command ring bound in this realm as logic binds it.
  const w = bootForceWorker(5);
  try {
    for (let e = 1; e <= 4; e++) w.body(e, { x: 200 * e, radius: 10, mass: 4, fixedRotation: e === 4 }); // inertia 200
    w.step(); // the bodies made; entity 0 has none
    RigidBody.applyImpulse(1, 3, 4);
    RigidBody.applyImpulse(2, 3, 4, 410, 0); // 10 px right of its centre: r × J = 10 × 4 = 40
    RigidBody.applyAngularImpulse(3, 5);
    RigidBody.applyAngularImpulse(4, 5); // fixed rotation: nothing
    RigidBody.applyImpulse(0, 9, 9); // no body: nothing
    const from = w.wasmCalls.length;
    w.step();
    assert.deepEqual(w.wasmCalls.slice(from).filter(([name]) => name.includes('impulse')), [
      ['body_apply_linear_impulse_center', 1, 3, 4, 1],
      ['body_apply_linear_impulse', 2, 3, 4, 410, 0, 1],
      ['body_apply_angular_impulse', 3, 5, 1],
    ]);
    // Box2D's mass is the density it is given × the circle's area, in float32: to 6 decimals.
    const motion = (e) => [RigidBody.vx[e], RigidBody.vy[e], RigidBody.angularVelocity[e]].map((v) => +v.toFixed(6));
    assert.deepEqual(motion(1), [0.75, 1, 0], 'J / mass, no turn');
    assert.deepEqual(motion(2), [0.75, 1, 0.2], 'and turned by r × J / inertia');
    assert.deepEqual(motion(3), [0, 0, 0.025], 'impulse / inertia');
    assert.deepEqual(motion(4), [0, 0, 0]);
  } finally {
    w.release();
  }
});

test('GameObject forwards the four calls and chains; a body without RigidBody ignores them', () => {
  setup();
  const go = Object.create(GameObject.prototype);
  go.index = 1;
  go._hasComponents = { RigidBody: true };
  go._componentBits = bitsOfFlags(go._hasComponents);
  assert.equal(go.applyForce(8, 0).applyTorque(10), go);
  assert.equal(RigidBody.ax[1], 2);
  assert.equal(RigidBody.angularAccel[1], 1);
  const ghost = Object.create(GameObject.prototype);
  ghost.index = 2;
  ghost._hasComponents = {};
  ghost._componentBits = bitsOfFlags(ghost._hasComponents);
  ghost.applyForce(8, 0).applyImpulse(1, 1).applyAngularImpulse(1).applyTorque(1);
  assert.equal(RigidBody.ax[2], 0);
  assert.equal(RigidBody.angularAccel[2], 0);
});

// N-290 (E-434): addAcceleration leaves RigidBody.sleeping to physics. The byte is physics' paint of Box2D's sleep;
// physics wakes a sleeping body that has an acceleration only where the paint still says asleep
// (bodyAccelerationsWake.wasm.test.js), so the 0 logic used to store there kept the body asleep.
test('addAcceleration adds the acceleration and leaves the sleeping paint unwritten', () => {
  setup();
  const real = RigidBody.sleeping;
  const writes = [];
  const bytes = new Uint8Array(N);
  RigidBody.sleeping = new Proxy(bytes, {
    get: (t, k) => t[k],
    set: (t, k, v) => {
      writes.push([Number(k), v]);
      t[k] = v;
      return true;
    },
  });
  try {
    const go = Object.create(GameObject.prototype);
    go.index = 1;
    go._hasComponents = { RigidBody: true };
    go._componentBits = bitsOfFlags(go._hasComponents);
    bytes[1] = 1;
    go.addAcceleration(3, 4).addAcceleration(1, 1);
    assert.equal(bytes[1], 1, 'the paint stays as physics left it: physics wakes the body itself');
    assert.deepEqual(writes, []);
    assert.equal(RigidBody.ax[1], 4);
    assert.equal(RigidBody.ay[1], 5);
  } finally {
    RigidBody.sleeping = real;
  }
});

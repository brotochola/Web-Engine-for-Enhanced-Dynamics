import test from 'node:test';
import assert from 'node:assert/strict';
import { RigidBody } from '../../src/components/rigidBody.js';
import { DT, FORCE_PATHS, bootForceWorker } from '../helpers/bodyForcesWorker.mjs';

// N-4. The physics host applied RigidBody.angularAccel as a torque of
// angularAccel × mass, so it was not an angular acceleration: the car and the
// tree branch each multiplied by inertia / mass to get the rotation they wanted.
// The host now multiplies by the body's rotational inertia (the mass only for a
// body without one), and the demos ask for the acceleration itself.
// Here the physics worker runs whole on the shipped WASM (bodyForcesWorker.mjs), on both of its force paths (Box2D's
// batch export, and the per-body calls of a build without it): after one step a body turns at angularAccel × dt.

const near = (actual, expected, eps, what) => {
  assert.ok(Math.abs(actual - expected) <= eps, `${what}: ${actual} vs ${expected}`);
};

for (const path of FORCE_PATHS) {
  test(`${path}: angularAccel turns a body at that many rad/s², whatever its mass and shape (torque × inertia)`, () => {
    const w = bootForceWorker(3, path);
    try {
      w.body(0, { x: 0, radius: 10, mass: 4 }); // inertia 0.5 × 4 × 10² = 200
      w.body(1, { x: 300, width: 20, height: 10, mass: 2 }); // 2 × (20² + 10²) / 12 = 83.3
      w.body(2, { x: 600, radius: 30, mass: 40 }); // 18 000
      w.step(); // the bodies made
      for (let e = 0; e < 3; e++) RigidBody.angularAccel[e] = 3;
      const { forces, torques } = w.stepForces();
      for (let e = 0; e < 3; e++) near(RigidBody.angularVelocity[e], 3 * DT, 1e-6, `body ${e}'s angular velocity`);
      assert.deepEqual(forces, [], 'no linear acceleration, no force');
      if (path === 'per-body') {
        assert.deepEqual(torques.map(([e]) => e), [0, 1, 2]);
        torques.forEach(([e, t]) => near(t, 3 * RigidBody.inertia[e], 1e-3, `body ${e}'s torque`));
      } else {
        assert.deepEqual(torques, [], 'the batch: no call a body');
      }
    } finally {
      w.release();
    }
  });

  test(`${path}: a body with no inertia (a RigidBody, no Collider) is torqued by angularAccel × its mass`, () => {
    const w = bootForceWorker(1, path);
    try {
      w.body(0, { mass: 4 });
      assert.equal(RigidBody.inertia[0], 0, 'no shape, no inertia');
      w.step();
      RigidBody.angularAccel[0] = 3;
      const { torques } = w.stepForces();
      // Box2D weighs a body with no shape as a mass and an inertia of 1: it turns by the torque itself.
      near(RigidBody.angularVelocity[0], 3 * 4 * DT, 1e-6, 'angular velocity');
      assert.deepEqual(torques, path === 'per-body' ? [[0, 12]] : []);
    } finally {
      w.release();
    }
  });
}
// The rest of the force pass (static bodies, fixed rotation, the columns kept between ticks) runs in
// tickDecimationAccel.test.js; RigidBody.applyForce's columns through it, in bodyForces.test.js.

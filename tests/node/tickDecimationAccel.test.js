import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { GameObject } from '../../src/core/gameObject.js';
import { DT, FORCE_PATHS, bootForceWorker } from '../helpers/bodyForcesWorker.mjs';

const near = (actual, expected, what) => {
  assert.ok(Math.abs(actual - expected) <= 1e-6, `${what}: ${actual} vs ${expected}`);
};

// M8: the host's force pass, run (not read): the physics worker whole on the shipped WASM (bodyForcesWorker.mjs), on
// both of its force paths (Box2D's batch export, and the per-body calls of a build without it). A static body's
// accelerations are cleared and push nothing; a dynamic body's stay in the columns, so every step until the entity's
// next tick applies them again; a body with a fixed rotation is pushed and never torqued.
for (const path of FORCE_PATHS) {
  test(`${path}: physics keeps a dynamic body's accelerations for the next step and zeroes a static one's`, () => {
    const w = bootForceWorker(3, path);
    try {
      w.body(0, { x: 0, radius: 10, mass: 5, isStatic: true });
      w.body(1, { x: 300, radius: 10, mass: 2 }); // inertia 0.5 × 2 × 10² = 100
      w.body(2, { x: 600, radius: 10, mass: 3, fixedRotation: true });
      w.step(); // the bodies made
      const asked = [[9, 9, 9], [3, -1, 0.5], [1, 0, 2]];
      asked.forEach(([ax, ay, aa], e) => {
        RigidBody.ax[e] = ax;
        RigidBody.ay[e] = ay;
        RigidBody.angularAccel[e] = aa;
      });
      const columns = (e) => [RigidBody.ax[e], RigidBody.ay[e], RigidBody.angularAccel[e]];
      // Two steps and no tick between them (a type ticked once in several frames).
      for (let step = 1; step <= 2; step++) {
        const { forces, torques } = w.stepForces();
        assert.deepEqual(columns(0), [0, 0, 0], `step ${step}: a static body is zeroed`);
        assert.deepEqual([Transform.x[0], RigidBody.vx[0], RigidBody.angularVelocity[0]], [0, 0, 0], 'and not moved');
        assert.deepEqual(columns(1), asked[1], `step ${step}: dynamic ax, ay, angularAccel kept for the next step`);
        assert.deepEqual(columns(2), asked[2]);
        near(RigidBody.vx[1], 3 * DT * step, `step ${step}: body 1's vx`);
        near(RigidBody.vy[1], -DT * step, `step ${step}: body 1's vy`);
        near(RigidBody.angularVelocity[1], 0.5 * DT * step, `step ${step}: body 1's angular velocity`);
        near(RigidBody.vx[2], DT * step, `step ${step}: body 2's vx`);
        assert.equal(RigidBody.angularVelocity[2], 0, 'a fixed rotation does not turn');
        if (path === 'per-body') {
          assert.deepEqual(forces, [[1, 6, -2], [2, 3, 0]], 'force = a × mass, nothing for the static body');
          assert.deepEqual(torques, [[1, 50]], 'torque = angularAccel × inertia (N-4); none with fixed rotation');
        } else {
          assert.deepEqual([forces, torques], [[], []], 'the batch: no call a body');
        }
      }
    } finally {
      w.release();
    }
  });
}

// Physics applies the columns every step until the entity's next tick, so a type ticked once in four frames keeps what
// its tick set, unscaled; and its next tick starts from 0, so what the tick adds (as applyForce does) is not summed.
test('logicWorker replaces the accelerations on tick and does not scale them by tickInterval', async () => {
  const N = 4;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  Transform.active.fill(1);
  let ticks = 0;
  w.gameObjects = Array.from({ length: N }, (_, i) => ({
    tick() {
      ticks++;
      RigidBody.ax[i] += 3;
      RigidBody.ay[i] -= 2;
      RigidBody.angularAccel[i] += 1;
    },
  }));
  w.nonDecimatedTypes = [];
  w.tickAllTypes = [];
  w.totalLogicWorkers = 1;
  w.workerIndex = 0;
  w._drainSpawnCommandRing = () => {};
  w.processListUpdates = () => {};
  w._latchDisplayPose = () => {};
  w.sendListUpdatesToLogic0 = () => {};
  const savedNextTick = GameObject.nextTick;
  try {
    // The tick buckets (the default) and the countdown.
    for (const logic of [{}, { tickBuckets: false }]) {
      w.config = { logic };
      w.decimatedTypes = [
        { activeList: Uint16Array.of(N, 0, 1, 2, 3), tickInterval: 4, needsScreenCallbacks: false, entityType: 0, hasRigidBody: true },
      ];
      GameObject.nextTick = new Int32Array(N);
      RigidBody.ax.fill(5); // what the tick before left
      ticks = 0;
      for (let f = 0; f < 8; f++) {
        w.frameNumber = f;
        w.update(16.67, 1, false);
        if (f % 4 !== 3) continue;
        const where = `${JSON.stringify(logic)}, frame ${f}`;
        assert.equal(ticks, N * ((f + 1) / 4), `${where}: each entity ticked once in four frames`);
        for (let i = 0; i < N; i++) {
          assert.deepEqual([RigidBody.ax[i], RigidBody.ay[i], RigidBody.angularAccel[i]], [3, -2, 1], `${where}: entity ${i}`);
        }
      }
    }
  } finally {
    GameObject.nextTick = savedNextTick;
  }
});

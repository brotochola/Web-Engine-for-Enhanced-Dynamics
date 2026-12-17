import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { GameObject } from '../../src/core/gameObject.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const weedjsPost = readFileSync(join(root, 'src/box2d/weedjsPost.js'), 'utf8');

// M8: the host's force pass, run (not read). angularMass (N-4) and the pass
// are sliced out of weedjsPost.js and given fake views and recording WASM calls.
function hostForcePass() {
  const massStart = weedjsPost.indexOf('// angular-mass-start');
  const massEnd = weedjsPost.indexOf('// angular-mass-end');
  const start = weedjsPost.indexOf('function applyForcesAndTorque()');
  const end = weedjsPost.indexOf('function entityGen(', start);
  assert.ok(massStart > 0 && massEnd > massStart && start > 0 && end > start, 'force pass not found in weedjsPost.js');
  return new Function(
    'denseList', 'views', 'bodyApplyForceCenterFn', 'bodyApplyTorqueFn',
    `let denseCount = denseList.length;
    function isFixedRotation(i) { return !!(views.fixedRotation && views.fixedRotation[i]); }
    ${weedjsPost.slice(massStart, massEnd)}
    ${weedjsPost.slice(start, end)}
    return applyForcesAndTorque;`,
  );
}

test('Box2D keeps dynamic ax after ApplyForce; static still zeros', () => {
  // Body 0 static, 1 dynamic, 2 dynamic with fixed rotation.
  const views = {
    rbStatic: Uint8Array.of(1, 0, 0),
    fixedRotation: Uint8Array.of(0, 0, 1),
    mass: Float32Array.of(5, 2, 3),
    inertia: Float32Array.of(0, 7, 4),
    ax: Float32Array.of(9, 3, 1),
    ay: Float32Array.of(9, -1, 0),
    angularAccel: Float32Array.of(9, 0.5, 2),
  };
  const forces = [];
  const torques = [];
  const pass = hostForcePass()(
    [0, 1, 2],
    views,
    (i, fx, fy) => forces.push([i, fx, fy]),
    (i, t) => torques.push([i, t]),
  );
  pass();
  assert.deepEqual([views.ax[0], views.ay[0], views.angularAccel[0]], [0, 0, 0], 'a static body is zeroed');
  assert.deepEqual(forces, [[1, 6, -2], [2, 3, 0]], 'force = a × mass, nothing for the static body');
  assert.deepEqual(torques, [[1, 3.5]], 'torque = angularAccel × inertia (N-4); none with fixed rotation');
  assert.deepEqual(Array.from(views.ax), [0, 3, 1], 'dynamic ax is kept for the next step');
});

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

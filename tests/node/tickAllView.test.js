import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';

// E-218: a tickAll type's listed entities went to tickAll copied into a scratch list, each checked active on the way:
// 200 000 a frame in BunnyMark. A type whose listed entities are all active gets a view of its list, with a body or
// without one (E-726); one that is not (an entity despawned this frame) is filtered and copied.

const N = 8;

async function setup() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  const calls = [];
  class Flock {
    static tickAll(list, count) {
      calls.push({ list, ids: Array.from(list.subarray(0, count)) });
    }
  }
  // The worker's list of the type: [count, ids...].
  const activeList = new Uint16Array(N + 1);
  activeList.set([5, 1, 2, 3, 5, 6]);
  for (const i of [1, 2, 3, 5, 6]) Transform.active[i] = 1;
  w.tickAllTypes = [{
    EntityClass: Flock,
    ticker: Flock, // the class whose tickAll runs (E-526: FSM for a type whose FSMs it runs)
    activeList,
    startIndex: 0,
    entityType: 0,
    hasRigidBody: false,
    view: activeList.subarray(1),
  }];
  w._tickAllScratch = new Uint16Array(N);
  return { w, calls, activeList };
}

test('all listed entities active: tickAll reads a view of the active list, no copy', async () => {
  const { w, calls, activeList } = await setup();
  const packed = w._runTickAllTypes(w.tickAllTypes, 1, Transform.active, 1, RigidBody.ax, RigidBody.ay, RigidBody.angularAccel);
  assert.equal(packed, 5);
  assert.deepEqual(calls[0].ids, [1, 2, 3, 5, 6]);
  assert.equal(calls[0].list.buffer, activeList.buffer, 'the list itself');
  assert.equal(calls[0].list.byteOffset, activeList.byteOffset + 2, 'from its first id');
});

test('an entity despawned this frame: filtered into the scratch as before', async () => {
  const { w, calls } = await setup();
  Transform.active[3] = 0;
  const packed = w._runTickAllTypes(w.tickAllTypes, 1, Transform.active, 1, RigidBody.ax, RigidBody.ay, RigidBody.angularAccel);
  assert.equal(packed, 4);
  assert.deepEqual(calls[0].ids, [1, 2, 5, 6]);
  assert.equal(calls[0].list, w._tickAllScratch, 'the scratch');
});

/** The accelerations of the N slots, 7 each. */
const accelerations = () => [0, 1, 2].map(() => new Float32Array(N).fill(7));

test('a type with a body: each acceleration goes to 0, and tickAll reads the view too', async () => {
  const { w, calls, activeList } = await setup();
  w.tickAllTypes[0].hasRigidBody = true;
  const [ax, ay, aa] = accelerations();
  w._runTickAllTypes(w.tickAllTypes, 1, Transform.active, 1, ax, ay, aa);
  assert.deepEqual(calls[0].ids, [1, 2, 3, 5, 6]);
  assert.equal(calls[0].list.buffer, activeList.buffer, 'the list itself');
  for (const i of [1, 2, 3, 5, 6]) assert.deepEqual([ax[i], ay[i], aa[i]], [0, 0, 0], `entity ${i} reset`);
  assert.deepEqual([ax[0], ay[4], aa[7]], [7, 7, 7], 'the unlisted ones are not');
});

test('a type with a body that lost some this frame: a copy of the living, whose accelerations alone go to 0', async () => {
  for (const gone of [[1], [3], [6], [1, 2], [2, 5], [1, 2, 3, 5, 6]]) {
    const { w, calls } = await setup();
    w.tickAllTypes[0].hasRigidBody = true;
    for (const i of gone) Transform.active[i] = 0;
    const living = [1, 2, 3, 5, 6].filter((i) => !gone.includes(i));
    const [ax, ay, aa] = accelerations();
    assert.equal(w._runTickAllTypes(w.tickAllTypes, 1, Transform.active, 1, ax, ay, aa), living.length);
    if (living.length === 0) assert.equal(calls.length, 0, 'nobody left: no call');
    else {
      assert.deepEqual(calls[0].ids, living, `without ${gone}`);
      assert.equal(calls[0].list, w._tickAllScratch, 'the scratch');
    }
    for (const i of [1, 2, 3, 5, 6]) assert.deepEqual([ax[i], ay[i], aa[i]], living.includes(i) ? [0, 0, 0] : [7, 7, 7], `entity ${i}, without ${gone}`);
  }
});

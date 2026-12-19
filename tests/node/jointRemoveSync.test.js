import test from 'node:test';
import assert from 'node:assert/strict';

import { Joint } from '../../src/core/joint.js';
import { Transform } from '../../src/components/transform.js';
import { bodyAt, bootJointWorker } from '../helpers/jointWorkerWorld.mjs';

// Joint.remove takes a joint out of the active list by moving the last one into its slot; the physics step must still
// destroy the removed joint's Box2D joint. The step's joint sync (weedjsPost.js syncJoints) finds removed joints in the
// previous step's list of live handles, so that list must not be overwritten while the new one is built: the landing
// page's ropes, cut by Joint.remove, kept hanging. These run the physics worker on the shipped WASM with the scene's
// Joint pool (jointWorkerWorld.mjs): Box2D's joints are read from the worker's own calls, the rope from its bodies.

/** A step of the worker; the pool indices of the joints Box2D let go in it. */
function stepDestroying(w) {
  const from = w.wasmCalls.length;
  const handles = new Map(w.calls('joint_configure').map((c) => [c[1], c[2]]));
  w.step();
  return w.calls('destroy_joint', from).map((c) => handles.get(c[1])).sort((a, b) => a - b);
}

const sorted = (list) => [...list].sort((a, b) => a - b);

test('joint sync: a removed joint that was not the last active one is destroyed', () => {
  const w = bootJointWorker(8, 16);
  try {
    for (let e = 1; e <= 6; e++) w.spawn(e, bodyAt(e * 3, 0));
    w.step();
    const joints = [];
    for (let i = 0; i < 5; i++) joints.push(Joint.addDistance({ entityA: i + 1, entityB: i + 2, length: 3 }));
    assert.deepEqual(stepDestroying(w), []);
    assert.deepEqual(w.live(), sorted(joints), 'Box2D made all five');

    Joint.remove(joints[1]); // the middle of a rope
    assert.deepEqual(stepDestroying(w), [joints[1]]);

    Joint.remove(joints[0]); // the first one
    Joint.remove(joints[3]);
    assert.deepEqual(stepDestroying(w), sorted([joints[0], joints[3]]));
    assert.deepEqual(w.live(), sorted([joints[2], joints[4]]));

    assert.deepEqual(stepDestroying(w), [], 'nothing left to do');
    assert.deepEqual(w.live(), sorted([joints[2], joints[4]]));
  } finally {
    w.release();
  }
});

test('joint sync: removing every joint but the last, one step at a time, leaves only the last', () => {
  const w = bootJointWorker(4, 16);
  try {
    w.spawn(1, bodyAt(0, 0));
    w.spawn(2, bodyAt(3, 0));
    const joints = [];
    for (let i = 0; i < 8; i++) joints.push(Joint.addDistance({ entityA: 1, entityB: 2, length: 3 }));
    w.step();
    assert.deepEqual(w.live(), sorted(joints));
    for (let i = 0; i < 7; i++) {
      Joint.remove(joints[i]);
      assert.deepEqual(stepDestroying(w), [joints[i]], `joint ${i} goes, and only it`);
    }
    assert.deepEqual(w.live(), [joints[7]]);
  } finally {
    w.release();
  }
});

test('a rope cut in the middle by Joint.remove lets its lower half fall', () => {
  // A static anchor (entity 1) and five links hanging below it under gravity, each 3 below the last.
  const w = bootJointWorker(8, 16, { physics: { gravity: { x: 0, y: 100 } } });
  try {
    w.spawn(1, bodyAt(0, 0, { type: 'static' }));
    for (let e = 2; e <= 6; e++) w.spawn(e, bodyAt(0, (e - 1) * 3));
    const links = [];
    for (let e = 1; e < 6; e++) links.push(Joint.addDistance({ entityA: e, entityB: e + 1, length: 3 }));
    w.steps(30);
    for (let e = 2; e <= 6; e++) assert.ok(Math.abs(Transform.y[e] - (e - 1) * 3) < 0.1, `link ${e} hangs: ${Transform.y[e]}`);

    Joint.remove(links[2]); // between entities 3 and 4, not the last in the active list
    w.steps(30);
    for (let e = 2; e <= 3; e++) assert.ok(Math.abs(Transform.y[e] - (e - 1) * 3) < 0.1, `link ${e} still hangs: ${Transform.y[e]}`);
    for (let e = 4; e <= 6; e++) assert.ok(Transform.y[e] > (e - 1) * 3 + 10, `link ${e} fell: ${Transform.y[e]}`);
  } finally {
    w.release();
  }
});

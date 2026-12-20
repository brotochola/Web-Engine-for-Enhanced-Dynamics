import test from 'node:test';
import assert from 'node:assert/strict';

import { BODY_DIRTY, bindBodySyncBuffers, markBodyDirty } from '../../src/box2d/box2dBodySync.js';
import { ShapeType } from '../../src/box2d/box2dConstants.js';
import { Collider } from '../../src/components/collider.js';
import { Transform } from '../../src/components/transform.js';
import { bootBodySlotWorld } from '../helpers/bodySlotWorld.mjs';

// E-87. The logic side marks a body through a 16-bit view of the dirty words and physics drains them 16 bits at a time
// after a plain 32-bit read, so no Atomics result leaves the Smi range (Chrome boxes one that does, per call). The bytes
// are the same as one 32-bit word per 32 entities. The marker is box2dBodySync.js's; the drain is the physics worker's
// own (syncBodies, weedjsPost.js), run whole on the shipped WASM (bodySlotWorld.mjs) over words the real marker wrote:
// what it visited shows in the Box2D calls each visit makes, a body made for a lifecycle mark, a density set for a mass
// mark, a shape set for a geometry mark, each naming its entity.

test('a mark sets bit i & 31 of 32-bit word i >> 5, the high bits too', () => {
  const buffers = {
    bodyDirtyFlags: new SharedArrayBuffer(96 * 4),
    bodyDirtyWords: new SharedArrayBuffer(3 * 4),
    bodyGeneration: new SharedArrayBuffer(96 * 4),
  };
  bindBodySyncBuffers(buffers);
  const words = new Int32Array(buffers.bodyDirtyWords);
  for (const i of [0, 15, 16, 30, 31, 33, 63]) markBodyDirty(i, BODY_DIRTY.MASS);
  assert.equal(words[0], (1 << 0) | (1 << 15) | (1 << 16) | (1 << 30) | (1 << 31));
  assert.equal(words[1], (1 << 1) | (1 << 31));
  assert.equal(words[2], 0);
  bindBodySyncBuffers(null);
});

/** A static 10 px box (a Collider alone) for entity e, its columns written as a spawn writes them. */
function box(e) {
  Transform.active[e] = 1;
  Transform.x[e] = 20 * e;
  Transform.y[e] = 100;
  Collider.active[e] = 1;
  Collider.shapeType[e] = ShapeType.Box;
  Collider.width[e] = 10;
  Collider.height[e] = 10;
}

/** The calls `w` made to the named exports since `since` (an index into wasmCalls), each as [export, entity]. */
function visits(w, names, since) {
  const entity = (call) => (call[0].startsWith('create_body') ? call.at(-1) : call[1]);
  return w.wasmCalls.slice(since).filter(([name]) => names.includes(name)).map((call) => [call[0], entity(call)]);
}

test('the drain visits every marked body once, in index order, with its flags, and clears the words', () => {
  const w = bootBodySlotWorld(96);
  try {
    const words = new Int32Array(w.init.buffers.bodyDirtyWords);
    const flags = new Int32Array(w.init.buffers.bodyDirtyFlags);
    const marked = [95, 0, 31, 16, 30, 15, 64, 47, 48, 33];
    const inOrder = [...marked].sort((a, b) => a - b);
    for (const e of marked) w.spawn(e, box);
    let since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(visits(w, ['create_body_box'], since), inOrder.map((e) => ['create_body_box', e]), 'made in order');
    assert.deepEqual([...words], [0, 0, 0]);

    for (const e of marked) w.mark(e, e === 30 ? BODY_DIRTY.GEOMETRY : BODY_DIRTY.MASS);
    since = w.wasmCalls.length;
    w.step();
    // A geometry mark sets the shape (and the density it weighs by); a mass mark, the density alone.
    const want = inOrder.flatMap((e) => (e === 30 ? [['body_set_shape_box', e]] : []).concat([['body_set_density', e]]));
    assert.deepEqual(visits(w, ['body_set_shape_box', 'body_set_density'], since), want);
    assert.deepEqual([...words], [0, 0, 0]);
    assert.ok(flags.every((f) => f === 0), 'every flag taken');

    since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(visits(w, ['create_body_box', 'body_set_shape_box', 'body_set_density'], since), [], 'nothing left');
  } finally {
    w.release();
  }
});

test('the drain clears but skips the bits past the scene\'s entities', () => {
  // 40 entities: the second word's bits 8..31 (entities 40..63) are past the flags. Set there, they are cleared and
  // skipped (there is no flag of theirs to read).
  const w = bootBodySlotWorld(40);
  try {
    const words = new Int32Array(w.init.buffers.bodyDirtyWords);
    w.spawn(10, box);
    Atomics.or(words, 1, (1 << (40 & 31)) | (1 << (63 & 31)));
    const since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(visits(w, ['create_body_box'], since), [['create_body_box', 10]]);
    assert.deepEqual([...words], [0, 0]);
  } finally {
    w.release();
  }
});

test('the scene\'s all-dirty start drains every entity below the count', () => {
  const n = 70;
  const w = bootBodySlotWorld(n);
  try {
    const words = new Int32Array(w.init.buffers.bodyDirtyWords);
    for (let e = 0; e < n; e++) box(e);
    // As sceneSharedBuffers fills them: every flag LIFECYCLE, every word -1, the last one masked to the remainder.
    new Int32Array(w.init.buffers.bodyDirtyFlags).fill(BODY_DIRTY.LIFECYCLE);
    words.fill(-1);
    words[2] = (2 ** (n & 31) - 1) | 0;
    const since = w.wasmCalls.length;
    w.step();
    assert.deepEqual(visits(w, ['create_body_box'], since), Array.from({ length: n }, (_, e) => ['create_body_box', e]));
    assert.deepEqual([...words], [0, 0, 0]);
  } finally {
    w.release();
  }
});

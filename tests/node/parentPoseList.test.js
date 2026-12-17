// DX-GPUDECO (GPU_DECORATIONS_PLAN.md design 3, contract C2): pre-render lists, per queue buffer, the poses its parents
// (the entities with an attached decoration) were drawn at, for the parents near the view; Pixi writes them into the
// decorations' copy, from which the vertex shader places every attached decoration. Here: the list's layout, the parents
// found four count bytes at a time, and the frame's list: a parent out of view is not written but stays a parent, one
// without a sprite is written at scale 1, an inactive one is not, the scale and its flip come from what draws it, and the
// writer says whether the buffer holds, word for word, what it held.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PARENT_POSE, PARENT_POSE_FLOATS, bindParentPoseList, clearParentPoseList, createParentPoseLists, listParents,
  parentPoseCapacity, writeParentPoseList,
} from '../../src/util/parentPoseList.js';

const N = 12;

test('the list: a count, 12 bytes of padding, the entities, then 9 floats a parent', () => {
  assert.equal(PARENT_POSE_FLOATS, 9);
  assert.deepEqual(
    [PARENT_POSE.KEY, PARENT_POSE.X, PARENT_POSE.Y, PARENT_POSE.ROT_C, PARENT_POSE.ROT_S, PARENT_POSE.Z, PARENT_POSE.FOOT,
      PARENT_POSE.SCALE_X, PARENT_POSE.SCALE_Y],
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(createParentPoseLists(0), null, 'no list where nothing can be a parent');
  const lists = createParentPoseLists(5);
  assert.equal(lists.length, 2, 'one a queue buffer');
  for (const sab of lists) {
    assert.ok(sab instanceof SharedArrayBuffer);
    assert.equal(sab.byteLength, 16 + 5 * 4 + 5 * 9 * 4);
  }
  const L = bindParentPoseList(lists[0], 5);
  assert.equal(L.capacity, 5);
  assert.equal(L.count.byteOffset, 0);
  assert.equal(L.entity.byteOffset, 16);
  assert.equal(L.entity.length, 5);
  assert.equal(L.pose.byteOffset, 16 + 20);
  assert.equal(L.pose.length, 45);
  assert.equal(L.bits.byteOffset, L.pose.byteOffset, 'the words of the same floats');
  assert.equal(L.bits.length, L.pose.length);
  assert.equal(parentPoseCapacity(100, 30), 30, 'each parent holds a decoration');
  assert.equal(parentPoseCapacity(10, 30), 10, 'and is an entity');
  assert.equal(parentPoseCapacity(10, 0), 0);
  assert.equal(parentPoseCapacity(0, 30), 0);
});

test('the parents: every entity whose count byte is not 0, in order, four bytes at a time and the tail alone', () => {
  for (const n of [0, 1, 3, 4, 5, 8, 13, 64, 67]) {
    const sab = new SharedArrayBuffer(Math.ceil(n / 4) * 4 || 4);
    const counts = new Uint8Array(sab, 0, n);
    const words = new Uint32Array(sab, 0, n >> 2);
    const expected = [];
    for (let e = 0; e < n; e++) {
      if ((e * 7 + 3) % 5 === 0 || e === n - 1) {
        counts[e] = 1 + (e % 3);
        expected.push(e);
      }
    }
    const out = new Int32Array(n);
    const k = listParents(counts, words, n, out);
    assert.deepEqual(Array.from(out.subarray(0, k)), expected, `${n} entities`);
    // The same bytes read one at a time (no word view) give the same list.
    const k1 = listParents(counts, new Uint32Array(0), n, out);
    assert.deepEqual(Array.from(out.subarray(0, k1)), expected, `${n} entities, a byte at a time`);
  }
  const counts = new Uint8Array(8).fill(1);
  const out = new Int32Array(3);
  assert.equal(listParents(counts, new Uint32Array(counts.buffer, 0, 2), 8, out), 3, 'no more than the list holds');
  assert.deepEqual(Array.from(out), [0, 1, 2]);
});

/** Columns for N entities, all active at (10 e, 20 e), with no sprite. */
function columns() {
  return {
    tActive: new Uint8Array(N).fill(1),
    tx: Float32Array.from({ length: N }, (_, e) => 10 * e),
    ty: Float32Array.from({ length: N }, (_, e) => 20 * e),
    tz: new Float32Array(N),
    sActive: new Uint8Array(N),
    sScaleX: new Float32Array(N).fill(1),
    sScaleY: new Float32Array(N).fill(1),
    lpActive: new Uint8Array(N),
    lpScaleX: new Float32Array(N).fill(1),
    lpScaleY: new Float32Array(N).fill(1),
    aaActive: new Uint8Array(N),
    aaScaleX: new Float32Array(N).fill(1),
    aaScaleY: new Float32Array(N).fill(1),
  };
}

/** A pose source as pre-render's: the drawn pose (here the Transform's, turned a little), a key and a foot from y. */
function source(cols, calls) {
  return {
    _storeParentPose(p, out) {
      calls.push(p);
      out[PARENT_POSE.KEY] = Math.round(cols.ty[p] + 4) * 128;
      out[PARENT_POSE.X] = cols.tx[p] + 0.25;
      out[PARENT_POSE.Y] = cols.ty[p] + 0.5;
      out[PARENT_POSE.ROT_C] = 0.6;
      out[PARENT_POSE.ROT_S] = 0.8;
      out[PARENT_POSE.FOOT] = cols.ty[p] + 4;
    },
  };
}

const view = (minX, minY, maxX, maxY, lift = 0, reach = 0) => Float64Array.of(minX, minY, maxX, maxY, lift, reach);
const ALL = view(-Infinity, -Infinity, Infinity, Infinity);

test('the frame\'s list: parents in view with their drawn pose, key, foot, z and scale; the others stay parents', () => {
  const cols = columns();
  const list = bindParentPoseList(createParentPoseLists(N)[0], N);
  const parents = Int32Array.of(1, 3, 5, 7, 9);
  const calls = [];
  cols.tz[5] = 12;
  // 3 draws a flipped sprite, 5 a .lpc character, 7 an Adobe one; 1 and 9 have no sprite.
  cols.sActive[3] = 1;
  cols.sScaleX[3] = -2;
  cols.sScaleY[3] = 0.5;
  cols.lpActive[5] = 1;
  cols.lpScaleX[5] = 1.5;
  cols.lpScaleY[5] = -1;
  cols.aaActive[7] = 1;
  cols.aaScaleX[7] = -0.75;
  // A view holding x 20..80 and y 0..200: 1 (x 10) and 9 (x 90) are out of it.
  writeParentPoseList(list, parents, parents.length, view(20, 0, 80, 200), cols, source(cols, calls));
  assert.equal(list.count[0], 3);
  assert.deepEqual(Array.from(list.entity.subarray(0, 3)), [3, 5, 7]);
  assert.deepEqual(calls, [3, 5, 7], 'a pose is worked out for a parent in view only');
  const row = (k) => Array.from(list.pose.subarray(k * 9, k * 9 + 9));
  const f = Math.fround;
  assert.deepEqual(row(0), [f(64 * 128), 30.25, 60.5, f(0.6), f(0.8), 0, 64, -2, 0.5], 'a flipped sprite: its scale, sign and all');
  assert.deepEqual(row(1), [f(104 * 128), 50.25, 100.5, f(0.6), f(0.8), 12, 104, 1.5, -1], 'a .lpc character\'s, with its z');
  assert.deepEqual(row(2), [f(144 * 128), 70.25, 140.5, f(0.6), f(0.8), 0, 144, -0.75, 1], 'an Adobe character\'s');

  // A parent without a sprite, or whose sprite is hidden, is drawn at scale 1, 1; a sprite takes the place of a character.
  cols.sActive[7] = 1;
  cols.sScaleX[7] = 3;
  calls.length = 0;
  writeParentPoseList(list, parents, parents.length, ALL, cols, source(cols, calls));
  assert.deepEqual(Array.from(list.entity.subarray(0, list.count[0])), [1, 3, 5, 7, 9]);
  assert.deepEqual(row(0).slice(7), [1, 1], 'no sprite: scale 1');
  assert.deepEqual(row(3).slice(7), [3, 1], 'the sprite draws it');

  // An inactive parent is not listed (its decorations draw nothing; they despawn with it).
  cols.tActive[3] = 0;
  writeParentPoseList(list, parents, parents.length, ALL, cols, source(cols, []));
  assert.deepEqual(Array.from(list.entity.subarray(0, list.count[0])), [1, 5, 7, 9]);
});

test('the cull reads the place a parent is drawn at: its y less its height, lifted', () => {
  const cols = columns();
  const list = bindParentPoseList(createParentPoseLists(N)[0], N);
  const parents = Int32Array.of(4);
  // At y 80, below a view that ends at 50; 40 px up with a lift of 1 it is drawn at y 40, in view.
  cols.tz[4] = 40;
  writeParentPoseList(list, parents, 1, view(-100, 0, 100, 50, 0), cols, source(cols, []));
  assert.equal(list.count[0], 0, 'a flat camera: no lift');
  writeParentPoseList(list, parents, 1, view(-100, 0, 100, 50, 1), cols, source(cols, []));
  assert.equal(list.count[0], 1);
});

test('the writer says whether the buffer holds what it held: every word, the entities and the count', () => {
  const cols = columns();
  const list = bindParentPoseList(createParentPoseLists(N)[0], N);
  const parents = Int32Array.of(2, 4, 6);
  const src = source(cols, []);
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 0, 'a new list');
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 1, 'the same');
  cols.tx[4] += 0.5;
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 0, 'a parent moved');
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 1);
  cols.sActive[6] = 1;
  cols.sScaleX[6] = -1;
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 0, 'a parent flipped');
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 1);
  cols.tz[2] = 5;
  assert.equal(writeParentPoseList(list, parents, 3, ALL, cols, src), 0, 'a parent rose');
  assert.equal(writeParentPoseList(list, parents, 2, ALL, cols, src), 0, 'one fewer');
  assert.equal(writeParentPoseList(list, Int32Array.of(2, 6), 2, ALL, cols, src), 0, 'another entity');
  assert.equal(writeParentPoseList(list, Int32Array.of(2, 6), 2, ALL, cols, src), 1);
  assert.equal(clearParentPoseList(list), 0, 'emptied');
  assert.equal(list.count[0], 0);
  assert.equal(clearParentPoseList(list), 1, 'empty again');
});

test('a parent drawn larger than 1 is kept by its decorations\' grown reach: reach · (its larger |scale| − 1) more', () => {
  const cols = columns();
  const list = bindParentPoseList(createParentPoseLists(N)[0], N);
  // Parent 9 stands at x 90, 10 px past a box that ends at x 80 (the caller grew it by the reach, 8 px): out at scale 1.
  const parents = Int32Array.of(9);
  writeParentPoseList(list, parents, 1, view(20, 0, 80, 200, 0, 8), cols, source(cols, []));
  assert.equal(list.count[0], 0, 'scale 1: its decorations reach 8 px, short of the view');
  // Drawn at 2.5 (flipped): its decorations reach 8 · 2.5 = 20 px, so the box grows 12 px more.
  cols.sActive[9] = 1;
  cols.sScaleX[9] = -2.5;
  cols.sScaleY[9] = 1;
  writeParentPoseList(list, parents, 1, view(20, 0, 80, 200, 0, 8), cols, source(cols, []));
  assert.equal(list.count[0], 1, 'scale 2.5: listed');
  // Drawn smaller than 1, the box is the caller's (grown by the plain reach): not grown, not shrunk.
  cols.sScaleX[9] = 0.5;
  writeParentPoseList(list, parents, 1, view(20, 0, 80, 200, 0, 8), cols, source(cols, []));
  assert.equal(list.count[0], 0, 'scale 0.5: out, as at scale 1');
});

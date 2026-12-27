import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { LivingList, LivingSource, bindLivingLists, countOutOfPools, livingEntities, livingOf, livingOfTypes, newLivingFrame } from '../../src/core/livingList.js';
import { popEntity, pushEntity, resetEntity } from '../../src/util/atomicFreeList.js';

// E-726: a thread's own lists of who is alive (src/core/livingList.js). One holds for the thread's frame, whoever is born
// or dies in it, and is made again in the next only if one of its types had a birth or a death since.

const TYPES = [
  { entityType: 0, startIndex: 0, poolSize: 10 },
  { entityType: 1, startIndex: 10, poolSize: 7 },
  { entityType: 2, startIndex: 17, poolSize: 13 },
  { entityType: 3, startIndex: 30, poolSize: 0 },
];
const typeOf = (i) => (i < 10 ? 0 : i < 17 ? 1 : 2);

function scene({ together = false, living = [] } = {}) {
  Transform.active = new Uint8Array(new SharedArrayBuffer(32), 0, 30);
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(16));
  for (const i of living) Transform.active[i] = 1;
  bindLivingLists(TYPES, together);
}

const born = (i) => {
  Transform.active[i] = 1;
  GameObject._typeListChanged({ entityType: typeOf(i) });
};
const dead = (i) => {
  Transform.active[i] = 0;
  GameObject._typeListChanged({ entityType: typeOf(i) });
};
const idsOf = (list) => [...list.look().view];

// First, these two: nobody has said in this process that a frame began (newLivingFrame), as nobody does on the page.
test('where nobody says when a frame begins, a list holds until the running code gives way', async () => {
  scene({ living: [2, 5] });
  const list = livingOf(0);
  assert.deepEqual(idsOf(list), [2, 5]);
  born(7);
  assert.deepEqual(idsOf(list), [2, 5]);
  await null;
  assert.deepEqual(idsOf(list), [2, 5, 7]);
  await null;
  assert.equal(list.made, 2, 'nothing was born since: not made again');
  dead(2);
  assert.deepEqual(idsOf(list), [5, 7]);
});

test('who is born after a despawnAll() there is in the next list', async () => {
  scene({ living: [1, 2, 3] });
  const list = livingOf(0);
  assert.deepEqual(idsOf(list), [1, 2, 3]);
  await null;
  for (const i of [1, 2, 3]) dead(i);
  list.takeOut(new Set([1, 2, 3]));
  assert.deepEqual(idsOf(list), []);
  for (const i of [2, 3]) born(i);
  await null;
  assert.deepEqual(idsOf(list), [2, 3]);
});

test('a list is of its frame, and made again only when one of its own types changed', () => {
  scene({ living: [1, 2, 12] });
  newLivingFrame();
  const list = livingOf(0);
  const first = list.look().view;
  assert.deepEqual([...first], [1, 2]);
  born(9);
  dead(1);
  assert.equal(list.look().view, first);
  assert.deepEqual([...first], [1, 2], 'a loop over it goes on as it began');
  newLivingFrame();
  const second = list.look().view;
  assert.deepEqual([...second], [2, 9]);
  assert.notEqual(second, first, 'another list is another object');
  born(11);
  newLivingFrame();
  assert.equal(list.look().view, second, "another type's birth is not its news");
  assert.equal(list.made, 2);
  assert.deepEqual([...list.ids.subarray(0, 3)], [2, 2, 9], 'the count, then the ids');
});

test('a list of several types goes up, whether they follow one another or not', () => {
  scene({ living: [0, 9, 10, 16, 17, 29] });
  const all = livingEntities();
  assert.deepEqual([...all.ranges], [0, 30], 'one stretch of slots');
  assert.deepEqual(idsOf(all), [0, 9, 10, 16, 17, 29]);
  const ends = livingOfTypes((type) => type.entityType !== 1);
  assert.deepEqual([...ends.ranges], [0, 10, 17, 30]);
  assert.deepEqual(idsOf(ends), [0, 9, 17, 29]);
  assert.equal(livingOfTypes((type) => type.entityType === 2), livingOf(2), 'of one type: that type\'s own');
  assert.deepEqual(idsOf(livingOf(3)), [], 'a type with no slots');
  born(3);
  dead(29);
  newLivingFrame();
  assert.deepEqual(idsOf(ends), [0, 3, 9, 17]);
});

test('put together from its types\' lists, a list is of the frame\'s start however late it is asked for', () => {
  scene({ together: true, living: [4, 12, 20] });
  newLivingFrame();
  for (const { entityType } of TYPES) livingOf(entityType).look();
  born(5);
  dead(12);
  const all = livingEntities();
  assert.deepEqual(idsOf(all), [4, 12, 20]);
  newLivingFrame();
  for (const { entityType } of TYPES) livingOf(entityType).look();
  assert.deepEqual(idsOf(all), [4, 5, 20]);
  const made = all.made;
  newLivingFrame();
  for (const { entityType } of TYPES) livingOf(entityType).look();
  assert.deepEqual(idsOf(all), [4, 5, 20]);
  assert.equal(all.made, made);
});

for (const together of [true, false]) {
  test(`what despawnAll ended is out of its class's list at once, of the others in the next frame (${together ? 'put together' : 'scanned'})`, () => {
    scene({ together, living: [1, 2, 3, 11, 25] });
    newLivingFrame();
    const all = livingEntities();
    assert.deepEqual(idsOf(all), [1, 2, 3, 11, 25]);
    assert.deepEqual(idsOf(livingOf(0)), [1, 2, 3]);
    dead(2); // earlier in this frame: it stays listed in it
    for (const i of [1, 3]) dead(i);
    const walk = all.look().view;
    livingOf(0).takeOut(new Set([1, 3]));
    assert.deepEqual(idsOf(livingOf(0)), [2]);
    born(12); // another class's birth in the same frame
    assert.deepEqual([all.look().view, [...walk]], [walk, [1, 2, 3, 11, 25]], 'a loop over everyone goes on as it began');
    dead(25);
    livingOf(2).takeOut(new Set([25])); // scanned, it was never asked for: there is nothing to take it out of
    assert.deepEqual(idsOf(livingOf(2)), []);
    if (together) assert.deepEqual(idsOf(livingOf(1)), [11]);
    newLivingFrame();
    assert.deepEqual(idsOf(livingOf(0)), []);
    assert.deepEqual(idsOf(all), [11, 12]);
  });
}

test('a list of another column goes by its value, and without versions every frame makes it', () => {
  scene();
  GameObject.typeListVersions = null;
  const owners = new Uint8Array(new SharedArrayBuffer(32), 0, 30);
  owners.set([1, 2, 2, 1, 0, 2]);
  const own = new LivingList([TYPES[0]], new LivingSource(owners, 2));
  const kept = own.reserve();
  newLivingFrame();
  assert.deepEqual(idsOf(own), [1, 2, 5]);
  owners[0] = 2;
  assert.deepEqual(idsOf(own), [1, 2, 5]);
  newLivingFrame();
  assert.deepEqual(idsOf(own), [0, 1, 2, 5]);
  assert.equal(own.ids, kept, 'its array is one for good');
});

test('countOutOfPools: the slots each pool gave out, of the classes that have one', () => {
  class Tree {}
  class Bird {}
  class Shape {} // an abstract class: registered with no entities, so with no pool
  for (const [C, startIndex, poolSize] of [[Tree, 0, 6], [Bird, 6, 4]]) {
    C.freeList = new Uint16Array(new SharedArrayBuffer(poolSize * 2));
    C.freeListTop = new Int32Array(new SharedArrayBuffer(8));
    C.startIndex = startIndex;
    resetEntity(C.freeListTop, C.freeList, poolSize);
  }
  assert.equal(countOutOfPools([Tree, Bird, Shape]), 0);
  const taken = [Tree, Tree, Bird].map((C) => popEntity(C.freeListTop, C.freeList, C.startIndex));
  assert.equal(countOutOfPools([Tree, Bird, Shape]), 3);
  assert.equal(countOutOfPools([Bird]), 1);
  pushEntity(Tree.freeListTop, Tree.freeList, taken[0], Tree.startIndex);
  assert.equal(countOutOfPools([Tree, Bird, Shape]), 2);
});

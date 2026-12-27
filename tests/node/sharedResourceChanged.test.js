import test from 'node:test';
import assert from 'node:assert/strict';

import { SharedResource } from '../../src/core/sharedResource.js';

// SharedResource.changed: where a field is not as this thread last saw it.

class Grid extends SharedResource {
  static networkSync = { amount: { width: 20 } };
}
const schema = { amount: { type: Float32Array, length: 200 }, kind: { type: Uint8Array, length: 55 }, count: { type: Int32Array, length: 4, atomic: true } };

test.beforeEach(() => {
  SharedResource.resetAll();
  Grid.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(schema)), schema);
});

test('the first time it is all of it; then where it changed, and nothing where it did not', () => {
  assert.deepEqual(Grid.changed('amount'), { x: 0, y: 0, width: 20, height: 10 });
  assert.equal(Grid.changed('amount'), null);
  Grid.amount[3 * 20 + 7] = 1;
  Grid.amount[5 * 20 + 2] = 1;
  const area = Grid.changed('amount');
  assert.deepEqual(area, { x: 2, y: 3, width: 6, height: 3 });
  assert.equal(Grid.changed('amount'), null);
  Grid.amount[199] = 4;
  assert.equal(Grid.changed('amount'), area, 'the same object every time');
  assert.deepEqual(area, { x: 19, y: 9, width: 1, height: 1 });
});

test('a list of bytes, a mailbox, and a width of its own', () => {
  assert.deepEqual(Grid.changed('kind'), { x: 0, y: 0, width: 55, height: 1 });
  Grid.kind[54] = 1;
  Grid.kind[50] = 1;
  assert.deepEqual(Grid.changed('kind'), { x: 50, y: 0, width: 5, height: 1 });
  Grid.changed('count', 2);
  Grid.count.add(3, 2);
  assert.deepEqual(Grid.changed('count', 2), { x: 0, y: 1, width: 1, height: 1 });
});

test('a field that is not there is said by its name; a scene that ends forgets', () => {
  assert.throws(() => Grid.changed('amonut'), /Grid\.changed\('amonut'\): it has no such field, but amount, kind, count/);
  Grid.changed('amount');
  SharedResource.resetAll();
  assert.throws(() => Grid.changed('amount'), /in no scene/);
  Grid.initialize(new SharedArrayBuffer(SharedResource.getBufferSize(schema)), schema);
  assert.deepEqual(Grid.changed('amount'), { x: 0, y: 0, width: 20, height: 10 });
});

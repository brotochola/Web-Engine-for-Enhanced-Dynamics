import test from 'node:test';
import assert from 'node:assert/strict';

import { QuerySystem, calculateQueryResultsSABSize } from '../../src/core/querySystem.js';
import { GameObject } from '../../src/core/gameObject.js';

// E-343: a precomputed query is republished only when one of its types' active lists changed since its last publish
// (GameObject.typeListVersions, moved by GameObject._typeListChanged): a Flash spawned republished the crowd's sprite
// query too, and the pre-render collect copied it again. The lists here change through the engine's own
// _addToTypeActiveList / _removeFromTypeActiveList, which move the versions.

class Crowd {}
class Flash {}

function setup({ versions = true } = {}) {
  const list = (ids) => {
    const v = new Uint16Array(new SharedArrayBuffer(2 * 65));
    v[0] = ids.length;
    v.set(ids, 1);
    return v;
  };
  Crowd._activeList = list([1, 2, 3]);
  Crowd.entityType = 0;
  Flash._activeList = list([40]);
  Flash.entityType = 1;
  const qs = new QuerySystem();
  qs.entityMetadata = [
    { entityType: 0, className: 'Crowd', entityClass: Crowd, componentMask: 3n, startIndex: 0, endIndex: 32, poolSize: 32 },
    { entityType: 1, className: 'Flash', entityClass: Flash, componentMask: 5n, startIndex: 32, endIndex: 64, poolSize: 32 },
  ];
  // Transform: both types; SpriteRenderer: the crowd; FlashComponent: the flashes.
  qs.precomputedQueries = [
    { name: 'Transform', queryMask: 1n, typeMask: 3n, resultOffset: 0 },
    { name: 'SpriteRenderer', queryMask: 2n, typeMask: 1n, resultOffset: 0 },
    { name: 'FlashComponent', queryMask: 4n, typeMask: 2n, resultOffset: 0 },
  ];
  qs.precomputedQueries.forEach((q, i) => qs.queryMaskToIndex.set(q.queryMask, i));
  qs.queryEntityCapacity = 64;
  qs.queryResultsSAB = new SharedArrayBuffer(calculateQueryResultsSABSize(3, 64));
  qs._initializeQueryResultViews();
  GameObject.activeEntitiesData = new Uint16Array([0]);
  GameObject.typeListVersions = versions ? new Int32Array(new SharedArrayBuffer(4 * 4)) : null;
  const seq = () => qs.queryResultViews.map((v) => Atomics.load(v.header, 3));
  const ids = (q) => {
    const v = qs.queryResultViews[q];
    const snap = v.snapshots[Atomics.load(v.header, 0)];
    return Array.from(snap.subarray(1, 1 + Atomics.load(v.header, 1)));
  };
  return { qs, seq, ids };
}

test.afterEach(() => {
  GameObject.typeListVersions = null;
});

test('a Flash spawned republishes the queries with the Flash type only', () => {
  const { qs, seq, ids } = setup();
  qs.publishPrecomputedActiveQueries(1);
  assert.deepEqual(seq(), [1, 1, 1], 'the first publish writes every query');
  GameObject._addToTypeActiveList(Flash, 41);
  qs.publishPrecomputedActiveQueries(2);
  assert.deepEqual(seq(), [2, 1, 2], 'the sprite query is left as it was');
  assert.deepEqual(ids(0), [1, 2, 3, 40, 41]);
  assert.deepEqual(ids(1), [1, 2, 3]);
  assert.deepEqual(ids(2), [40, 41]);
  GameObject._removeFromTypeActiveList(Crowd, 2);
  qs.publishPrecomputedActiveQueries(3);
  assert.deepEqual(seq(), [3, 2, 2]);
  assert.deepEqual(ids(0), [1, 3, 40, 41]);
  assert.deepEqual(ids(1), [1, 3]);
});

test('nothing changed: no query is published again', () => {
  const { qs, seq } = setup();
  qs.publishPrecomputedActiveQueries(1);
  qs.publishPrecomputedActiveQueries(2);
  qs.publishPrecomputedActiveQueries(3);
  assert.deepEqual(seq(), [1, 1, 1]);
});

test('a type without a list of its own: its queries are published every time', () => {
  const { qs, seq } = setup();
  Flash._activeList = null;
  qs.publishPrecomputedActiveQueries(1);
  qs.publishPrecomputedActiveQueries(2);
  assert.deepEqual(seq(), [2, 1, 2]);
});

test('without the versions, every publish writes every query (as before E-343)', () => {
  const { qs, seq } = setup({ versions: false });
  qs.publishPrecomputedActiveQueries(1);
  qs.publishPrecomputedActiveQueries(2);
  assert.deepEqual(seq(), [2, 2, 2]);
});

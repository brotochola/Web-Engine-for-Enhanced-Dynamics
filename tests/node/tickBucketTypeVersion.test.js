import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { GameObject } from '../../src/core/gameObject.js';

// E-180: a type's tickInterval buckets are rebuilt when its own active list changed (its version in
// GameObject.typeListVersions), not whenever the global query version moves: that moved with every spawn and despawn
// of any type, and every interval type rebuilt its buckets.

const N = 8;

class Walker {
  constructor(index, log) {
    this.index = index;
    this.log = log;
  }
  tick() {
    this.log.push(this.index);
  }
}

async function worker() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  const w = await loadWorker('logicWorker.js', 'logicWorker');
  for (let i = 0; i < N; i++) Transform.active[i] = 1;
  w.decimatedTypes = [];
  w.nonDecimatedTypes = [];
  w.tickAllTypes = [];
  w.totalLogicWorkers = 1;
  w.workerIndex = 0;
  w.config = { logic: {} };
  w._drainSpawnCommandRing = () => {};
  w.processListUpdates = () => {};
  w.sendListUpdatesToLogic0 = () => {};
  w.queryVersionData = new Int32Array(new SharedArrayBuffer(4));
  return w;
}

test('interval buckets rebuild when their own type list changes, not when another type spawns', async () => {
  const w = await worker();
  const saved = { nextTick: GameObject.nextTick, versions: GameObject.typeListVersions };
  GameObject.nextTick = new Int32Array(N);
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * 3));
  try {
    const log = [];
    w.gameObjects = Array.from({ length: N }, (_, i) => new Walker(i, log));
    const a = { activeList: Uint16Array.of(4, 0, 1, 2, 3), tickInterval: 4, needsScreenCallbacks: false, entityType: 0, hasRigidBody: false };
    const b = { activeList: Uint16Array.of(3, 4, 5, 6, 0), tickInterval: 4, needsScreenCallbacks: false, entityType: 1, hasRigidBody: false };
    w.decimatedTypes = [a, b];
    // Its lists of them, made again when their type's version moves.
    w._ownLists = [{ ids: a.activeList, entityType: 0, from: 0, to: 4 }, { ids: b.activeList, entityType: 1, from: 4, to: 8 }];
    w._listVersions.fill(-1);
    Transform.active.fill(0);
    Transform.active.fill(1, 0, 7);
    const rebuilt = [];
    const rebuild = w._rebuildTickBuckets;
    w._rebuildTickBuckets = function (typeInfo, ...rest) {
      rebuilt.push(typeInfo.entityType);
      return rebuild.call(this, typeInfo, ...rest);
    };
    const frames = (from, count) => {
      for (let f = from; f < from + count; f++) {
        w.frameNumber = f;
        w.update(16.67, 1, false);
      }
    };

    frames(0, 4);
    assert.deepEqual(rebuilt, [0, 1], 'each type builds its buckets once');
    assert.deepEqual(log.slice().sort((p, q) => p - q), [0, 1, 2, 3, 4, 5, 6]);

    // A third type spawns and despawns every frame: the global version moves, its own version moves.
    for (let f = 4; f < 8; f++) {
      Atomics.add(w.queryVersionData, 0, 1);
      Atomics.add(GameObject.typeListVersions, 2, 1);
      frames(f, 1);
    }
    assert.deepEqual(rebuilt, [0, 1], 'neither interval type rebuilt for another type');

    // Type 1 swaps an entity, same count: its version moves, it rebuilds, and the new entity ticks.
    Transform.active[6] = 0;
    Transform.active[7] = 1;
    GameObject._typeListChanged({ entityType: 1 });
    log.length = 0;
    frames(8, 4);
    assert.deepEqual(rebuilt, [0, 1, 1], 'type 1 rebuilt once');
    assert.deepEqual(log.slice().sort((p, q) => p - q), [0, 1, 2, 3, 4, 5, 7]);
  } finally {
    GameObject.nextTick = saved.nextTick;
    GameObject.typeListVersions = saved.versions;
  }
});

test("E-726: a frame's births and deaths of a type move its version once, as the frame ends; outside a frame each does", async () => {
  const w = await worker();
  const saved = GameObject.typeListVersions;
  const versions = GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * 3));
  try {
    const during = [];
    const changes = {
      index: 0,
      tick() {
        for (let k = 0; k < 5; k++) GameObject._typeListChanged({ entityType: 2 });
        GameObject._typeListChanged({ entityType: 0 });
        during.push(...versions);
      },
    };
    w.gameObjects = [changes];
    const ids = Uint16Array.of(0, 0);
    w.nonDecimatedTypes = [{ activeList: ids, needsScreenCallbacks: false, entityType: 0, hasRigidBody: false }];
    w._ownLists = [{ ids, entityType: 0, from: 0, to: 1 }];
    w._listVersions.fill(-1);
    w.frameNumber = 1;
    w.update(16.67, 1, false);
    assert.deepEqual(during, [0, 0, 0], 'nothing told while the frame runs');
    assert.deepEqual(Array.from(versions), [1, 0, 1]);

    GameObject._typeListChanged({ entityType: 2 });
    GameObject._typeListChanged({ entityType: 2 });
    assert.deepEqual(Array.from(versions), [1, 0, 3], 'a message handler, the page: at once');

    // What happened in this frame before its lists were made is in them: the version moves for them too.
    w._drainSpawnCommandRing = () => GameObject._typeListChanged({ entityType: 1 });
    let listed = null;
    const list = w._listOwnEntities;
    w._listOwnEntities = function () {
      listed = Array.from(versions);
      list.call(this);
    };
    changes.tick = () => {};
    w.update(16.67, 1, false);
    assert.deepEqual(listed, [1, 1, 3]);
    assert.deepEqual(Array.from(versions), [1, 1, 3], 'and not again as the frame ends');
  } finally {
    delete w._listOwnEntities;
    GameObject.typeListVersions = saved;
  }
});

test('the list helpers move their type list version', () => {
  const saved = GameObject.typeListVersions;
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * 4));
  try {
    const Cls = { entityType: 3, _activeList: new Uint16Array(8) };
    GameObject._addToTypeActiveList(Cls, 5);
    GameObject._addToTypeActiveList(Cls, 2);
    GameObject._removeFromTypeActiveList(Cls, 5);
    GameObject._batchRemoveFromTypeActiveList(Cls, new Set([2]));
    assert.deepEqual(Array.from(GameObject.typeListVersions), [0, 0, 0, 4]);
  } finally {
    GameObject.typeListVersions = saved;
  }
});

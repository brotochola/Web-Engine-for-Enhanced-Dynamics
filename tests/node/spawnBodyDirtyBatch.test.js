import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import {
  BODY_DIRTY,
  bindBodySyncBuffers,
  bodyLifecyclePending,
  bumpBodyGeneration,
  flushBodyDirtyBatch,
  markBodyDirty,
  openBodyDirtyBatch,
} from '../../src/box2d/box2dBodySync.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { pushFreeIndex } from '../helpers/freeList.mjs';

// E-487. A spawn's window saved its marks and published them at its end, then its LIFECYCLE after its activation: two
// publishes, four Atomics.or. The spawning slot's own marks now wait for the activation and go out with its LIFECYCLE
// (one publish), when physics saw the LIFECYCLE before; marks on other slots, a despawn's, and a call-off's still go
// out when they did. The start's drain (openBodyDirtyBatch, flushBodyDirtyBatch) holds every spawn's marks to its end:
// one Atomics.or a slot's flags and one a run of slots in a half-word, the words as each spawn would have left them.

const N = 40;

function setup() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(N)), N);
  // Pose and velocity live on the Box2D heap in a scene (bindBox2dHotFields).
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotation = new Float32Array(N);
  Transform.rotC = new Float32Array(N);
  Transform.rotS = new Float32Array(N);
  RigidBody.vx = new Float32Array(N);
  RigidBody.vy = new Float32Array(N);
  RigidBody.angularVelocity = new Float32Array(N);
  RigidBody.sleeping = new Uint8Array(N);
  const buffers = {
    bodyDirtyFlags: new SharedArrayBuffer(N * 4),
    bodyDirtyWords: new SharedArrayBuffer(Math.ceil(N / 32) * 4),
    bodyGeneration: new SharedArrayBuffer(N * 4),
    bodyGenEpoch: new SharedArrayBuffer(4),
    poseData: [0, 1, 2, 3].map(() => new SharedArrayBuffer(N * 16)),
    poseDataByte: [0, 0, 0, 0],
  };
  bindBodySyncBuffers(buffers);
  return {
    flags: new Int32Array(buffers.bodyDirtyFlags),
    halves: new Uint16Array(buffers.bodyDirtyWords),
    words: new Int32Array(buffers.bodyDirtyWords),
    generation: new Int32Array(buffers.bodyGeneration),
    epoch: new Int32Array(buffers.bodyGenEpoch),
    rotC: new Float32Array(buffers.poseData[0], N * 8, N),
  };
}

const SIZE = BODY_DIRTY.GEOMETRY | BODY_DIRTY.MASS;

/** A pool of N colliders whose onSpawned sets a size (a mark inside the spawn window, as a radius setter makes). */
function bindPool(Entity, alsoOnSpawned = null) {
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(N);
  resetFreeList(top, links, N, 1);
  Entity.startIndex = 0;
  Entity.poolSize = N;
  Entity.entityType = 0;
  Entity.freeList = links;
  Entity.freeListTop = top;
  Entity._componentClassMap = {};
  Entity.instances = Array.from({ length: N }, (_, index) => ({
    index,
    _hasComponents: { Collider: true },
    onSpawned() {
      markBodyDirty(index, SIZE);
      if (alsoOnSpawned !== null) alsoOnSpawned(this);
    },
  }));
}

/** What a despawn does to the body sync: inactive, the body's life ended (published at once), the slot freed. */
function despawnBody(Entity, i) {
  Transform.active[i] = 0;
  Collider.active[i] = 0;
  bumpBodyGeneration(i);
  pushFreeIndex(Entity.freeListTop, Entity.freeList, i, 0);
}

/** Physics' drain of the dirty words (weedjsPost.js syncBodies): every marked slot, its flags taken. */
function drain(sync) {
  const seen = [];
  for (let h = 0; h < sync.halves.length; h++) {
    let bits = Atomics.exchange(sync.halves, h, 0);
    while (bits !== 0) {
      const bit = 31 - Math.clz32(bits & -bits);
      bits &= bits - 1;
      const i = (h << 4) + bit;
      seen.push({
        i,
        flags: Atomics.exchange(sync.flags, i, 0),
        active: Transform.active[i],
        generation: Atomics.load(sync.generation, i),
      });
    }
  }
  return seen;
}

function withWorkerGlobals(fn) {
  const prevNextTick = GameObject.nextTick;
  const prevForce = GameObject.forceProcessOnLogicWorker;
  GameObject.nextTick = null;
  GameObject.forceProcessOnLogicWorker = null;
  try {
    return fn();
  } finally {
    GameObject.nextTick = prevNextTick;
    GameObject.forceProcessOnLogicWorker = prevForce;
  }
}

/** Watch slot i's activation: what a physics step that syncs at that moment would find. */
function atActivation(i, sync, run) {
  const real = Transform.active;
  let seen = null;
  Transform.active = new Proxy(real, {
    set(target, prop, value) {
      target[prop] = value;
      if (prop === String(i) && value === 1 && seen === null) {
        seen = { generation: Atomics.load(sync.generation, i), rotC: sync.rotC[i], drained: drain(sync) };
      }
      return true;
    },
  });
  try {
    run();
  } finally {
    Transform.active = real;
  }
  return seen;
}

/** spawnStorm's frame: the pool spawned and drained once, then `kill` despawned and as many spawned. */
function storm(batched, kill) {
  class StormEntity extends GameObject {}
  const sync = setup();
  bindPool(StormEntity);
  withWorkerGlobals(() => {
    for (let k = 0; k < N; k++) assert.ok(StormEntity.spawn({}));
    drain(sync);
    if (batched) openBodyDirtyBatch();
    for (let i = 0; i < kill; i++) despawnBody(StormEntity, i);
    for (let k = 0; k < kill; k++) assert.ok(StormEntity.spawn({}));
    if (batched) flushBodyDirtyBatch();
  });
  return {
    flags: Array.from(sync.flags),
    words: Array.from(sync.words),
    generation: Array.from(sync.generation),
    epoch: sync.epoch[0],
    active: Array.from(Transform.active),
  };
}

test('a spawn publishes its window\'s marks with its LIFECYCLE, after its activation under its new generation', { concurrency: false }, () => {
  class OneEntity extends GameObject {}
  const sync = setup();
  bindPool(OneEntity);
  withWorkerGlobals(() => {
    for (let k = 0; k < N; k++) OneEntity.spawn({});
    drain(sync);
    sync.rotC[5] = 1; // the life's published pose

    despawnBody(OneEntity, 5);
    const genDespawned = Atomics.load(sync.generation, 5);
    assert.equal(Atomics.load(sync.flags, 5), BODY_DIRTY.LIFECYCLE, 'the despawn publishes at once');

    const seen = atActivation(5, sync, () => assert.equal(OneEntity.spawn({}).index, 5, 'the freed slot is reused'));
    assert.ok(seen, 'the slot was activated');
    assert.equal(seen.generation, genDespawned + 1, 'its new life\'s generation is out before it is active');
    assert.equal(seen.rotC, 0, 'the previous life\'s pose is gone before activation');
    assert.deepEqual(seen.drained.map((s) => [s.i, s.flags]), [[5, BODY_DIRTY.LIFECYCLE]],
      'a step syncing then finds the despawn\'s mark, not the window\'s');

    assert.equal(bodyLifecyclePending(5), true, 'published, not yet taken by physics');
    const after = drain(sync);
    assert.deepEqual(after.map((s) => [s.i, s.flags, s.active, s.generation]),
      [[5, BODY_DIRTY.LIFECYCLE | SIZE, 1, genDespawned + 1]], 'one publish: the window\'s marks and LIFECYCLE');
    assert.deepEqual(drain(sync), [], 'nothing left saved');
    despawnBody(OneEntity, 7);
    drain(sync);
    assert.equal(OneEntity.spawn({}).index, 7);
    assert.deepEqual(drain(sync).map((s) => [s.i, s.flags]), [[7, BODY_DIRTY.LIFECYCLE | SIZE]], 'a later spawn: its own marks only');
  });
});

test('a spawn\'s window still publishes other slots\' marks at its end, and a call-off publishes its own', { concurrency: false }, () => {
  class MarkEntity extends GameObject {}
  const sync = setup();
  let seenAtOther = null;
  bindPool(MarkEntity, (self) => {
    if (self.index === 39) markBodyDirty(3, BODY_DIRTY.FILTER); // another entity's mark inside this spawn's window
    if (self.index === 38) self._spawnAborted = true; // onSpawned calls its spawn off
  });
  withWorkerGlobals(() => {
    seenAtOther = atActivation(39, sync, () => MarkEntity.spawn({})); // pops 39 first
    assert.deepEqual(seenAtOther.drained.map((s) => [s.i, s.flags]), [[3, BODY_DIRTY.FILTER]],
      'slot 3\'s mark out at the window\'s end, before the spawn\'s activation');
    assert.deepEqual(drain(sync).map((s) => [s.i, s.flags]), [[39, BODY_DIRTY.LIFECYCLE | SIZE]]);

    assert.equal(MarkEntity.spawn({}), null, 'slot 38\'s spawn is called off');
    assert.deepEqual(drain(sync).map((s) => [s.i, s.flags, s.active]), [[38, SIZE, 0]],
      'its window\'s marks go out, with no LIFECYCLE');
    assert.deepEqual(drain(sync), []);
  });
});

test('the start\'s drain held to its end leaves the words as each spawn published them', { concurrency: false }, () => {
  for (const kill of [1, 7, 16, 23, N]) {
    assert.deepEqual(storm(true, kill), storm(false, kill), `${kill} despawned and spawned in the drain`);
  }
});

test('in the drain\'s batch a despawn publishes what its slot holds, and the flush skips it', { concurrency: false }, () => {
  class ShortEntity extends GameObject {}
  const sync = setup();
  bindPool(ShortEntity);
  withWorkerGlobals(() => {
    openBodyDirtyBatch();
    const e = ShortEntity.spawn({});
    assert.equal(Atomics.load(sync.flags, e.index), 0, 'held');
    assert.equal(bodyLifecyclePending(e.index), true, 'the held LIFECYCLE counts as pending');
    despawnBody(ShortEntity, e.index);
    assert.equal(Atomics.load(sync.flags, e.index), BODY_DIRTY.LIFECYCLE | SIZE);
    drain(sync);
    flushBodyDirtyBatch();
    assert.deepEqual(drain(sync), [], 'nothing left to publish');
  });
});

test('one publish a spawn, and in the drain one Atomics.or a slot and one a run of slots in a half-word', { concurrency: false }, () => {
  class RunEntity extends GameObject {}
  const count = (batched) => {
    setup();
    bindPool(RunEntity);
    return withWorkerGlobals(() => {
      const or = Atomics.or;
      let ors = 0;
      Atomics.or = (...args) => {
        ors++;
        return or(...args);
      };
      try {
        if (batched) openBodyDirtyBatch();
        for (let k = 0; k < 16; k++) RunEntity.spawn({});
        if (batched) flushBodyDirtyBatch();
      } finally {
        Atomics.or = or;
      }
      return ors;
    });
  };
  assert.equal(count(false), 16 * 2, 'each spawn: one flags word and one half-word (the window and LIFECYCLE made four)');
  // The free list pops 39 down to 24: slots 32 to 39 in one half-word, 24 to 31 in the next.
  assert.equal(count(true), 16 + 2, 'held: a flags word each, one Atomics.or a half-word for its run');
});

test('a batch a throw left open is flushed when the next one opens', { concurrency: false }, () => {
  class LeftEntity extends GameObject {}
  const sync = setup();
  bindPool(LeftEntity);
  withWorkerGlobals(() => {
    openBodyDirtyBatch();
    const e = LeftEntity.spawn({});
    openBodyDirtyBatch();
    assert.equal(Atomics.load(sync.flags, e.index) & BODY_DIRTY.LIFECYCLE, BODY_DIRTY.LIFECYCLE);
    flushBodyDirtyBatch();
  });
});

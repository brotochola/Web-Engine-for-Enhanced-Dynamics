import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Grid } from '../../src/core/grid.js';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

// A slot's neighbour row stays as the spatial worker left it when its entity dies. The next entity of the slot runs its
// onSpawned, and nearly always its first tick, before that worker has searched for it: it read its predecessor's.
test('a spawned entity has no neighbours until the spatial worker finds its own', { concurrency: false }, () => {
  const seen = [];
  class Scout extends GameObject {
    static components = [Collider];
    onSpawned() {
      seen.push(this.neighborCount);
    }
  }
  const N = 2;
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  for (const key of ['x', 'y', 'rotation', 'rotC', 'rotS']) Transform[key] = new Float32Array(N);
  Collider.initializeArrays(new SharedArrayBuffer(Collider.getBufferSize(N)), N);
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  RigidBody.sleeping = new Uint8Array(N);
  const neighborBuffer = new SharedArrayBuffer(N * 5 * 2);
  Grid.initialize({ neighborBuffer }, { cellSize: 64, gridWidth: 1, gridHeight: 1, maxNeighbors: 4, entityIdBytes: 2 });
  GameObject.nextTick = null;
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(1);
  resetFreeList(top, links, 1, 1);
  Object.assign(Scout, { startIndex: 0, poolSize: 1, entityType: 0, freeList: links, freeListTop: top });
  GameObject._assignComponentClassMap(Scout);
  Scout.instances = [new Scout(0, undefined, null, { page: true })];

  const first = Scout.spawn({ x: 5, y: 6 });
  Grid.neighborData.set([3, 1, 1, 1], first.index * Grid._stride); // what the spatial worker published for it
  assert.equal(first.neighborCount, 3);
  GameObject._despawnAt(Scout, first.index, first); // as a logic worker does
  const next = Scout.spawn({ x: 900, y: 900 });
  assert.equal(next.index, first.index, 'the same slot');
  assert.equal(next.neighborCount, 0);
  assert.deepEqual(seen, [0, 0], 'in onSpawned too');
});

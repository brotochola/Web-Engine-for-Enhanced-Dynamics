// DX-GPUDECO: an attached decoration is drawn where its parent's slot is, read from the parents list each frame, and
// nothing despawns one whose parent died. A spawn on one worker that races its parent's despawn on another can attach it
// after the parent's release cleared the slot's row; the slot's next entity must not inherit it. The pop that takes the
// slot again despawns what its row still holds, and what the new entity attaches in its own setup stays.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { noteEntityType } from '../../src/core/entityTypes.js';
import { bindDecorationPool } from '../helpers/decorationPoolWorld.mjs';

const N = 2;
const TYPE = 0;

class SlotReuseEntity extends GameObject {
  /** Its own decoration, attached in its setup (before Transform.active). */
  static onSpawned(i) {
    DecorationPool.spawn({ parent: i, localX: 5, localY: 6 });
  }
}

function bindEntityPool() {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  // The pose columns live in the physics block, bound apart.
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotation = new Float32Array(N);
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(new SharedArrayBuffer(N * 2));
  resetFreeList(top, links, N, 1);
  SlotReuseEntity.startIndex = 0;
  SlotReuseEntity.poolSize = N;
  SlotReuseEntity.entityType = TYPE;
  SlotReuseEntity.freeList = links;
  SlotReuseEntity.freeListTop = top;
  SlotReuseEntity.instances = new Array(N).fill(null);
  GameObject._assignComponentClassMap(SlotReuseEntity);
  GameObject.classByType[TYPE] = SlotReuseEntity;
  noteEntityType(TYPE, SlotReuseEntity);
}

test('a decoration attached to a released slot goes when the slot is taken again; the new entity\'s own stays', { concurrency: false }, () => {
  const previousForce = GameObject.forceProcessOnLogicWorker;
  const previousNextTick = GameObject.nextTick;
  const previousClass = GameObject.classByType[TYPE];
  GameObject.forceProcessOnLogicWorker = null;
  GameObject.nextTick = null;
  bindDecorationPool(N);
  bindEntityPool();
  try {
    const first = SlotReuseEntity.spawnIndex({});
    assert.ok(first >= 0);
    assert.equal(DecorationPool.getAttachedCount(first), 1, 'its own, from onSpawned');
    SlotReuseEntity.despawn(first);
    assert.equal(DecorationPool.getAttachedCount(first), 0, 'its release took its decorations');

    // The race's outcome: another worker attached one after that release.
    const orphan = DecorationPool.spawn({ parent: first, localX: 1, localY: 2 });
    assert.ok(orphan >= 0);
    assert.equal(DecorationPool.getAttachedCount(first), 1);
    const orphanLife = DecorationComponent.generation[orphan];

    const second = SlotReuseEntity.spawnIndex({});
    assert.equal(second, first, 'the free list gives the same slot back');
    // The new entity's own may take the orphan's pool slot again: a new life of it.
    assert.notEqual(DecorationComponent.generation[orphan], orphanLife, 'the orphan was despawned');
    assert.equal(DecorationPool.getAttachedCount(second), 1, 'only the new entity\'s own');
    const own = DecorationPool.getAttachedDecorationIndex(second, 0);
    assert.equal(DecorationComponent.localX[own], 5);
    assert.equal(DecorationComponent.localY[own], 6);
  } finally {
    GameObject.forceProcessOnLogicWorker = previousForce;
    GameObject.nextTick = previousNextTick;
    GameObject.classByType[TYPE] = previousClass;
  }
});

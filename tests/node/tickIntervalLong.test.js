import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { CameraInOutListener } from '../../src/components/cameraInOutListener.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';

// A type with tickInterval > 1 that lists CameraInOutListener (or has entities pinned to a worker) ticks by a countdown
// per entity (GameObject.nextTick), not by the buckets. The countdown was a byte: tickInterval 300, "once in five
// seconds", was stored as 44 and ticked every 44 frames.

const N = 16;
const INTERVAL = 300;
let ticks = [];

class Lighthouse extends GameObject {
  static components = [SpriteRenderer, CameraInOutListener];
  static tickInterval = INTERVAL;
  tick(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    ticks.push([this.index, frameNumber]);
  }
}

test('tickInterval 300 on a type with CameraInOutListener: each entity ticks every 300 frames', { concurrency: false }, async () => {
  const scene = buildPoolScene({ entities: N, staggeredUpdates: true });
  RigidBody.initializeArrays(new SharedArrayBuffer(RigidBody.getBufferSize(N)), N);
  try {
    const lw = await loadWorker('logicWorker.js', 'logicWorker');
    Object.assign(lw, {
      config: { ...scene.config, logic: { staggeredUpdates: true } }, globalEntityCount: N, gameObjects: new Array(N).fill(null),
      totalLogicWorkers: 1, workerIndex: 0, nonDecimatedTypes: [], decimatedTypes: [], tickAllTypes: [], tickAllBucketTypes: [],
      directionalTypes: [], previousScreenVisibility: new Uint8Array(N),
      _drainSpawnCommandRing() {}, processListUpdates() {}, _latchDisplayPose() {}, checkScreenVisibility() {},
    });
    globalThis.self.Lighthouse = Lighthouse;
    Lighthouse._activeList = new (EntityIdArray())(1 + N);
    lw.registeredClasses = [{ name: 'Lighthouse', poolSize: N, startIndex: 0, endIndex: N - 1, entityType: 0 }];
    await quietly(() => lw.createGameObjectInstances());
    assert.equal(lw.decimatedTypes[0].needsScreenCallbacks, true, 'the countdown path');
    for (const i of [3, 7]) {
      Transform.active[i] = 1;
      Lighthouse._activeList[++Lighthouse._activeList[0]] = i;
      GameObject.nextTick[i] = (i % INTERVAL) + 1; // as a spawn sets it
    }
    for (let f = 1; f <= 2 * INTERVAL + 10; f++) {
      lw.frameNumber = f;
      lw.update(16.67, 1, false);
    }
    assert.deepEqual(ticks.filter(([i]) => i === 3).map(([, f]) => f), [4, 304, 604]);
    assert.deepEqual(ticks.filter(([i]) => i === 7).map(([, f]) => f), [8, 308, 608]);
  } finally {
    GameObject.nextTick = null;
    Transform.active.fill(0);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';
import { liquidFunGroupsByteSize } from '../../src/util/liquidFunGroups.js';
import { physicsInitInBox2d } from '../helpers/physicsHostPayload.mjs';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';

// The physics worker on the shipped WASM (physicsWorkerVm.mjs) with LiquidFun on: what box2dReady hands the scene.

test("box2dReady's liquidFunHeap lets the scene read each particle's group, user data and colour", () => {
  const worker = loadPhysicsWorker();
  const maxCount = 2000;
  worker.send(physicsInitInBox2d(worker, 4, {
    physics: { gravity: { x: 0, y: 0 }, liquidFun: { enabled: true, maxCount, radius: 10 } },
    buffers: {
      liquidFunRender: new SharedArrayBuffer(liquidFunRenderByteSize(maxCount)),
      liquidFunGroups: new SharedArrayBuffer(liquidFunGroupsByteSize()),
    },
  }));
  const ready = worker.posted.find((m) => m.msg === 'box2dReady');
  assert.ok(ready?.liquidFunHeap, 'the worker booted with LiquidFun');
  try {
    bindCommandRing(ready.commandSab);
    LiquidFun.bindHeapPose(ready.liquidFunHeap);
    LiquidFun.createParticleBox({
      posX: 100, posY: 200, halfWidth: 20, halfHeight: 20, trackGroup: true, userData: 0xabc, color: 0x11223344,
    });
    worker.send({ msg: 'step', deltaTime: 1000 / 60, id: 1 });
    const views = LiquidFun.getViews();
    const count = views.count[0];
    assert.ok(count > 0, 'particles were made');
    assert.ok(views.groupIndex[0] >= 0, 'the box is a group');
    for (let i = 0; i < count; i++) {
      assert.equal(views.userData[i], 0xabc);
      assert.equal(views.color[i], 0x11223344);
      assert.equal(views.groupIndex[i], views.groupIndex[0]);
    }
  } finally {
    LiquidFun.unbindSabs();
    bindCommandRing(null);
  }
});

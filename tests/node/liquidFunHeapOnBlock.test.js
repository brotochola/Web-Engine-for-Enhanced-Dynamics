// A worker whose engine block is in Box2D's memory binds LiquidFun's heap views on its own handle of that memory
// (AbstractWorker._liquidFunHeapPayload), as bindBox2dHotFields binds the bodies. The physics worker posts the heap's
// SharedArrayBuffer, which arrives as another object for the same memory; pre-render's emit kernel reads a column
// only when its view is of the block's buffer, so with the posted object every LiquidFun row went back to the JS
// (liquidFunStressScene: 237 of 240 frames). structuredClone gives that second object here.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LiquidFun, LIQUIDFUN_FLAGS } from '../../src/core/liquidFun.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';

const N = 16;
function heapPayload(sab) {
  return { sab, maxCount: N, countByteOffset: 64, xByteOffset: 128, yByteOffset: 256, alphaByteOffset: 384 };
}

test('in the engine block, LiquidFun views the heap through the worker\'s handle of the block', async () => {
  const worker = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const posted = structuredClone(memory.buffer);
  assert.notEqual(posted, memory.buffer, 'the posted buffer is another object');
  new Float32Array(posted, 128, N)[3] = 42.5;

  // The liquidFunHeap message (box2dReady's liquidFunHeap goes through the same _liquidFunHeapPayload).
  worker._box2dHeap = memory.buffer;
  worker.handleCustomMessage({ msg: 'liquidFunHeap', liquidFunHeap: heapPayload(posted) });
  const v = LiquidFun.getViews();
  assert.equal(v.x.buffer, memory.buffer, "x on the block's buffer");
  assert.equal(v.alpha.buffer, memory.buffer, 'alpha too');
  assert.equal(v.x[3], 42.5, 'the same memory');

  // Outside the block the posted buffer is the only handle.
  worker._box2dHeap = null;
  worker.handleCustomMessage({ msg: 'liquidFunHeap', liquidFunHeap: heapPayload(posted) });
  assert.equal(LiquidFun.getViews().x.buffer, posted);
  LiquidFun.unbindSabs();
});

test('the heap the physics worker posts names every column the readers bind, user data, group and colour among them', () => {
  // The physics worker as shipped with LiquidFun on (physicsWorkerBodies.mjs): box2dReady's liquidFunHeap, bound by
  // LiquidFun.bindHeapPose as a logic worker binds it, read after a step made a box of particles with a setting for
  // each column.
  const maxCount = 400;
  const w = bootLiquidFunWorker({ maxCount });
  try {
    const heap = w.ready.liquidFunHeap;
    assert.equal(heap.maxCount, maxCount);
    LiquidFun.createParticleBox({
      posX: 100, posY: 200, halfWidth: 20, halfHeight: 20, vx: 30, vy: -10, flags: LIQUIDFUN_FLAGS.VISCOUS,
      viscousScale: 2.5, trackGroup: true, userData: 0xabc, color: 0x11223344,
    });
    w.step();
    const views = LiquidFun.getViews();
    const columns = ['count', 'x', 'y', 'vx', 'vy', 'alpha', 'weight', 'flags', 'viscousScale', 'groupIndex', 'userData', 'color'];
    for (const column of columns) {
      assert.ok(views[column], `${column} is bound`);
      assert.equal(views[column].buffer, heap.sab, `${column} on the heap the worker posted`);
    }
    const count = views.count[0];
    assert.ok(count > 0, 'particles were made');
    for (let i = 0; i < count; i++) {
      assert.ok(views.x[i] > 75 && views.x[i] < 126 && views.y[i] > 175 && views.y[i] < 221, `particle ${i} in its box`);
      assert.ok(Math.abs(views.vx[i] - 30) < 1e-3 && Math.abs(views.vy[i] + 10) < 1e-3, `particle ${i}'s velocity`);
      assert.equal(views.alpha[i], 1);
      assert.ok(views.weight[i] > 0, `particle ${i}'s weight`);
      assert.equal(views.flags[i] & LIQUIDFUN_FLAGS.VISCOUS, LIQUIDFUN_FLAGS.VISCOUS);
      assert.equal(views.viscousScale[i], 2.5);
      assert.equal(views.groupIndex[i], views.groupIndex[0]);
      assert.equal(views.userData[i], 0xabc);
      assert.equal(views.color[i], 0x11223344);
    }
    assert.ok(views.groupIndex[0] >= 0, 'the box is a group');
  } finally {
    w.release();
  }
});

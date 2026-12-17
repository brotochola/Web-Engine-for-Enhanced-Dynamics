/**
 * preRender.interpolation blends a LiquidFun particle from where it was at the last publish, by index, and LiquidFun
 * moves particles to other indices when some die. Pre-render took a smaller count as the sign of it: a fountain whose
 * particles have a lifespan has as many born as died in a step, so each survivor was drawn on its way from where
 * another one had been. Physics counts its reorders in the render buffer now. The physics worker whole
 * (physicsHostImpl.js, weedjsPost.js) over the shipped WASM, and the real pre-render.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorker } from '../bench/workerHarness.mjs';
import { loadPhysicsHost, physicsInit } from '../helpers/physicsHostPayload.mjs';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bindLiquidFunRender, liquidFunRenderByteSize } from '../../src/render/liquidFunRender.js';

test('the host and the engine bind the reorder counter at the same word, inside the buffer', () => {
  // physicsHostImpl.js whole (physicsHostPayload.mjs): the render views it hands the glue, against the engine's.
  for (const n of [1, 2, 3, 4000, 65535]) {
    for (const at of [0, 64]) {
      const sab = new SharedArrayBuffer(at + liquidFunRenderByteSize(n));
      const host = loadPhysicsHost();
      host.send(physicsInit(4, {
        physics: { liquidFun: { enabled: true, maxCount: n } },
        buffers: { liquidFunRender: sab, liquidFunRenderByte: at },
      }));
      const mine = host.payloads[0].liquidFunViews;
      const engine = bindLiquidFunRender(sab, n, at);
      assert.equal(mine.reorders.buffer, sab);
      assert.equal(mine.reorders.byteOffset, engine.reorders.byteOffset);
      engine.layerMask[n - 1] = 0xffff;
      engine.reorders[0] = 7;
      assert.equal(mine.reorders[0], 7);
      assert.equal(engine.layerMask[n - 1], 0xffff);
    }
  }
});

test('a fountain: the particles that stay are not blended from where others were', async () => {
  // The physics worker whole on the shipped WASM, and the real pre-render reading its publish.
  const CAP = 4000;
  const w = bootLiquidFunWorker({ maxCount: CAP });
  try {
    const box = (x0, lifespan) => LiquidFun.createParticleBox({
      posX: x0 + 30, posY: 1000, halfWidth: 30, halfHeight: 30, lifespan: lifespan || undefined,
    });
    const heap = w.ready.liquidFunHeap;
    const particles = () => new Int32Array(heap.sab, heap.countByteOffset, 1)[0];

    const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
    const poseSync = new Int32Array(new SharedArrayBuffer(8));
    pre.interpolatePhysicsPose = true;
    pre.poseSync = poseSync;
    pre.liquidFunMaxCount = CAP;
    pre.liquidFun = bindLiquidFunRender(w.init.buffers.liquidFunRender, CAP);
    pre.liquidFun.x = new Float32Array(heap.sab, heap.xByteOffset, CAP);
    pre.liquidFun.y = new Float32Array(heap.sab, heap.yByteOffset, CAP);
    /** One physics frame and its publish, read by pre-render. */
    const frame = () => {
      w.step();
      pre.liquidFun.count[0] = particles();
      Atomics.add(poseSync, 0, 1);
      pre._latchLiquidFunPrevPose();
    };

    box(500, 100);
    box(900, 0);
    frame();
    const count = particles();
    assert.ok(count > 0);
    frame();
    assert.equal(pre._prevLfCount, count, 'nothing died: every particle is blended');
    const farthest = () => {
      let far = 0;
      for (let i = 0; i < Math.min(pre._prevLfCount, particles()); i++) far = Math.max(far, Math.abs(pre.liquidFun.x[i] - pre._prevLfX[i]));
      return far;
    };
    assert.ok(farthest() < 20, 'and from near where it is');

    // The first box's time is up, and as many are born beside it before the next publish.
    for (let s = 0; s < 10; s++) w.step();
    box(1300, 0);
    frame();
    assert.equal(particles(), count, 'as many born as died');
    assert.ok(farthest() < 20, `a particle is blended from ${farthest()} px away`);
    frame();
    assert.equal(pre._prevLfCount, count, 'the next frame blends again');
    assert.ok(farthest() < 20);
  } finally {
    w.release();
  }
});

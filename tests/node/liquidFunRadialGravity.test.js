import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCommandRingSab,
  bindCommandRing,
  drainCommandRing,
  enqueueSetRadialGravity,
} from '../../src/box2d/box2dCommandRing.js';
import { LiquidFun } from '../../src/core/liquidFun.js';
import { bootLiquidFunWorker } from '../helpers/physicsWorkerBodies.mjs';

// N-17. The planet's water pull sent one force command per particle per logic
// tick: ~4000 of the ring's 4096 slots, tied to logic ticks instead of physics
// steps. LiquidFun.setRadialGravity(x, y, accel) is one command; the physics
// worker keeps it and adds the pull to every particle's velocity before each step.

test('setRadialGravity reaches the host as one command', () => {
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  assert.ok(enqueueSetRadialGravity(4500, 4400, 1800));
  assert.ok(enqueueSetRadialGravity(1, 2, Number.NaN), 'a bad accel turns it off rather than poisoning it');
  const seen = [];
  drainCommandRing(new Int32Array(sab), new Float32Array(sab), {
    setRadialGravity: (x, y, accel) => seen.push([x, y, accel]),
  });
  assert.deepEqual(seen, [[4500, 4400, 1800], [1, 2, 0]]);
});

test('the physics worker pulls each particle toward the point by accel × dt', () => {
  // The physics worker on the shipped WASM, three lone particles (far apart: nothing else moves them).
  const w = bootLiquidFunWorker();
  try {
    LiquidFun.createParticle({ x: 1100, y: 1000 });
    LiquidFun.createParticle({ x: 1000, y: 1100 });
    LiquidFun.createParticle({ x: 1000, y: 1000 });
    w.step();
    LiquidFun.setRadialGravity(1000, 1000, 600);
    w.step(1000 / 60); // 600 px/s² for 1/60 s: 10 px/s toward (1000, 1000)
    const views = LiquidFun.getViews();
    assert.equal(views.count[0], 3);
    for (let i = 0; i < 3; i++) {
      const dx = 1000 - views.x[i];
      const dy = 1000 - views.y[i];
      const len = Math.sqrt(dx * dx + dy * dy);
      // A particle on the centre is left alone (no direction to pull it in).
      const want = len > 1 ? [(10 * dx) / len, (10 * dy) / len] : [0, 0];
      assert.ok(Math.abs(views.vx[i] - want[0]) < 1e-3 && Math.abs(views.vy[i] - want[1]) < 1e-3,
        `particle at (${views.x[i]}, ${views.y[i]}): velocity (${views.vx[i]}, ${views.vy[i]})`);
    }
  } finally {
    w.release();
  }
});

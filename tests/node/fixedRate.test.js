import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { startHostInNode } from '../helpers/physicsHostInNode.mjs';
import { nextFixedDeadline } from '../../src/util/fixedRate.js';

// N-128: a worker's fixedFps scheduled setInterval(loop, 1000 / fps), and timers take whole milliseconds: 60 frames a
// second asked for 16 ms and ran at 62.5, each step's dt fixed at 1/60, so the simulation ran about 4 % fast. Each
// frame is now due one period after the last frame's deadline.

/**
 * Runs `frames` frames of `worker` at fixedFps under fake timers that, like a browser's, take whole ms and fire a
 * little late; returns the fake clock's ms from the first frame's schedule to the last frame's start.
 */
function runFixed(worker, fps, frames) {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const realNow = performance.now;
  let now = 1000;
  let pending = null;
  let timers = 0;
  let late = 0x2545f491;
  globalThis.setTimeout = (fn, delay) => {
    timers++;
    pending = { fn, delay: Math.trunc(Number(delay) || 0) };
    return timers;
  };
  // An interval would run the real loop on and on: it fails here instead.
  globalThis.setInterval = () => {
    throw new Error('fixedFps scheduled setInterval, which takes whole ms (N-128)');
  };
  performance.now = () => now;
  try {
    worker.fixedFps = fps;
    worker.timeoutId = null;
    worker._fixedNextAt = NaN;
    const start = now;
    for (let f = 0; f < frames; f++) {
      pending = null;
      worker.scheduleNextFrame();
      assert.ok(pending, `frame ${f}: a timer for the next frame`);
      // A second ask while one frame is pending does not start a second loop.
      const before = timers;
      worker.scheduleNextFrame();
      assert.equal(timers, before, 'one frame pending at a time');
      // The timer fires after its whole ms, 0 to 3 ms late; the frame's own work takes no fake time.
      late = (Math.imul(late, 1103515245) + 12345) >>> 0;
      now += pending.delay + (late % 4);
      worker.timeoutId = null; // as the timer's callback does before the loop asks for the next one
    }
    return now - start;
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
    performance.now = realNow;
  }
}

test('a worker at fixedFps 60 runs 60 frames a second, not 62.5', async () => {
  const worker = await loadWorker('logicWorker.js', 'logicWorker');
  const frames = 600;
  const elapsed = runFixed(worker, 60, frames);
  const rate = (frames * 1000) / elapsed;
  // setInterval(16) would read 62.5 (and late timers make a deadline loop catch up, not drift).
  assert.ok(Math.abs(rate - 60) < 0.2, `${rate.toFixed(3)} frames a second`);
});

test('a pause starts the fixed-rate loop again one period from the resume', async () => {
  const worker = await loadWorker('logicWorker.js', 'logicWorker');
  runFixed(worker, 60, 10);
  worker._clearFrameSchedulers();
  assert.ok(Number.isNaN(worker._fixedNextAt), 'no deadline kept across a pause');
});

test('the next deadline is one period after the last, or one from now when there is none or the loop fell behind', () => {
  const P = 1000 / 60;
  assert.equal(nextFixedDeadline(NaN, P, 500), 500 + P);
  assert.equal(nextFixedDeadline(1000, P, 1010), 1000 + P);
  // Late by less than a period: due at once, and the mean rate holds.
  assert.equal(nextFixedDeadline(1000, P, 1020), 1000 + P);
  // More than a period behind (a stall): no burst of catch-up frames.
  assert.equal(nextFixedDeadline(1000, P, 1100), 1100 + P);
});

test('the physics host at fixedFps 60 runs 60 frames a second, by deadline', () => {
  // The host started in Node, its Box2D module never coming: a frame steps nothing but asks for the next one. The fake
  // timers are runFixed's: whole ms, fired 0 to 3 ms late.
  const host = startHostInNode();
  host.send({
    msg: 'init',
    config: { physics: { fixedFps: 60 }, debug: { verboseWorkers: true } },
    globalEntityCount: 1,
    buffers: {
      componentData: {
        Transform: new SharedArrayBuffer(1 << 16),
        RigidBody: new SharedArrayBuffer(1 << 16),
        Collider: new SharedArrayBuffer(1 << 16),
      },
    },
  });
  assert.deepEqual(host.posted.filter((m) => m.msg === 'error'), []);
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realNow = performance.now;
  let now = 1000;
  let pending = null;
  let late = 0x2545f491;
  globalThis.setTimeout = (fn, delay) => {
    assert.equal(pending, null, 'one frame pending at a time');
    pending = { fn, delay: Math.trunc(Number(delay) || 0) };
    return 1;
  };
  globalThis.clearTimeout = () => {
    pending = null;
  };
  globalThis.setInterval = () => {
    throw new Error('fixedFps scheduled setInterval, which takes whole ms (N-128)');
  };
  performance.now = () => now;
  try {
    host.send({ msg: 'start' });
    const start = now;
    const frames = 600;
    for (let f = 0; f < frames; f++) {
      const timer = pending;
      assert.ok(timer, `frame ${f}: a timer for the next frame`);
      pending = null;
      late = (Math.imul(late, 1103515245) + 12345) >>> 0;
      now += timer.delay + (late % 4);
      timer.fn();
    }
    const rate = (frames * 1000) / (now - start);
    assert.ok(Math.abs(rate - 60) < 0.2, `${rate.toFixed(3)} frames a second`);
    host.send({ msg: 'pause' });
    assert.equal(pending, null, 'a pause leaves no frame pending');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setInterval = realSetInterval;
    performance.now = realNow;
  }
});

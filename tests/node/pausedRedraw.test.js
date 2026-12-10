import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';

// A WebGL canvas that changes size is cleared, and a WebGPU one shows its old picture squeezed. A running game draws
// again at its next frame; a paused one has no next frame: its canvas was black behind its own pause menu (a window made
// full screen from there), until the game resumed.

async function renderer({ paused, drawn = 12 }) {
  const worker = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const frames = [];
  worker._applyResize = () => {};
  worker._runFrame = (resuming) => frames.push(resuming);
  worker.scheduleNextFrame = () => {};
  worker.pixiApp = null;
  worker.usesCustomScheduler = true;
  worker._presentingFlag = new Int32Array([1]);
  worker._presenting = true;
  worker.isPaused = paused;
  worker.lastReadFrame = drawn;
  return { worker, frames };
}

test('a paused game’s picture is drawn again after a resize, whole, with no time passed', async () => {
  const { worker, frames } = await renderer({ paused: true });
  worker.lastFrameTime = 0;
  worker.onResize(800, 600);
  assert.deepEqual(frames, [true], 'one frame, every pass of it');
  assert.ok(performance.now() - worker.lastFrameTime < 1000, 'its delta does not count the pause');
  assert.equal(worker.isPaused, true);
});

test('and when its hidden tab comes back: a resize meanwhile is applied then', async () => {
  const { worker, frames } = await renderer({ paused: true });
  worker._presenting = false;
  worker.setPresenting(true);
  assert.deepEqual(frames, [true]);
});

test('a running game draws at its own frames, and one that drew nothing yet has nothing to draw again', async () => {
  for (const state of [{ paused: false }, { paused: true, drawn: 0 }]) {
    const { worker, frames } = await renderer(state);
    worker.onResize(800, 600);
    worker.setPresenting(true);
    assert.deepEqual(frames, []);
  }
});

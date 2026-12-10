import test from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';

// A worker's frame delta starts at its first frame and is at most 100 ms (AbstractWorker.updateFrameTiming). The
// page's counted from the scene's constructor, with no limit: the first Scene.update got the whole load in one step, and
// the one after a hidden tab all the time it was hidden (requestAnimationFrame stops there), and so did the day cycle.

test('Scene.update: the first frame does not count the load, nor the next one after a hidden tab the time away', async () => {
  const steps = [];
  class Level extends Scene {
    update(dtRatio, deltaTime) {
      steps.push(deltaTime);
    }
  }
  const scene = new Level({});
  await new Promise((r) => setTimeout(r, 150)); // the load
  let due = null;
  globalThis.requestAnimationFrame = (fn) => { due = fn; return 1; };
  scene.startMainLoop();
  let now = performance.now() + 5;
  const vsync = (ms) => {
    now += ms;
    const fn = due;
    due = null;
    fn(now);
  };
  vsync(0);
  assert.ok(steps[0] >= 0 && steps[0] < 60, `the first step: ${steps[0]} ms`);
  vsync(16);
  assert.ok(Math.abs(steps[1] - 16) < 1e-6);
  vsync(60000);
  assert.equal(steps[2], 100, 'a minute in another tab');
  vsync(-3); // a frame's timestamp can come before the resume() that asked for it
  assert.equal(steps[3], 0);
  vsync(16);
  assert.ok(Math.abs(steps[4] - 16) < 1e-6);
});

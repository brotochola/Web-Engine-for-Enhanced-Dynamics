import test from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';
import { Mouse } from '../../src/core/mouse.js';

// The page cleared the wheel in the shared memory at the end of its own frame, whether or not a worker's tick had read
// it: of 50 notches in Chrome, an entity's tick saw 30. Two ticks inside one page frame would have read a notch twice.

// Each thread has its own copy of the class, so a second one plays the worker.
const { Mouse: WorkerMouse } = await import('../../src/core/mouse.js?worker');

function startPage() {
  const shared = new SharedArrayBuffer(Mouse.BUFFER_SIZE);
  Mouse.initialize(shared);
  WorkerMouse.initialize(shared);
  const page = [];
  class Level extends Scene {
    update() {
      page.push(Mouse.wheel);
    }
  }
  const scene = new Level({});
  let due = null;
  let now = performance.now() + 1000;
  globalThis.requestAnimationFrame = (fn) => { due = fn; return 1; };
  scene.startMainLoop();
  const pageFrame = () => due((now += 16));
  const workerFrame = () => {
    WorkerMouse.updateEdgeFlags();
    const { wheel } = WorkerMouse;
    WorkerMouse.snapshotPreviousFrame();
    return wheel;
  };
  return { scene, page, pageFrame, workerFrame };
}

test('a notch of the wheel reaches a tick once, whichever of the two frames comes first', () => {
  const { page, pageFrame, workerFrame } = startPage();
  Mouse.addWheel(100);
  pageFrame();
  assert.deepEqual([workerFrame(), workerFrame()], [100, 0], 'the page first');
  Mouse.addWheel(-100);
  const early = workerFrame();
  pageFrame();
  assert.deepEqual([early + workerFrame(), workerFrame()], [-100, 0], 'the worker first');
  Mouse.addWheel(100);
  pageFrame();
  Mouse.addWheel(20);
  pageFrame();
  assert.equal(workerFrame(), 120, 'two page frames in one of the worker');
  pageFrame();
  assert.deepEqual(page, [100, -100, 100, 20, 0], 'the page reads each on its own frame, as before');
});

test('a notch the page took for itself, or turned during a pause, reaches no tick', () => {
  const { scene, pageFrame, workerFrame } = startPage();
  scene.update = () => { Mouse.wheel = 0; };
  Mouse.addWheel(100);
  pageFrame();
  assert.equal(workerFrame(), 0, 'taken');
  scene.state.pause = true;
  Mouse.addWheel(100);
  pageFrame();
  scene.state.pause = false;
  pageFrame();
  assert.equal(workerFrame(), 0, 'paused');
});

test('a scene loaded after another starts with the wheel still', () => {
  startPage();
  Mouse.addWheel(100);
  const { page, pageFrame, workerFrame } = startPage();
  pageFrame();
  assert.deepEqual([page[0], workerFrame()], [0, 0]);
});

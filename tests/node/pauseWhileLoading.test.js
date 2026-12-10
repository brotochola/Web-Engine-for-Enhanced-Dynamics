import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import { Scene } from '../../src/core/scene.js';

// The workers wait paused for 'start', which the scene sends after create() and createNewGame(). A game that opened on a
// menu and called this.pause() there stopped the page's loop alone: 'start' came after and set every worker running. And
// a this.resume() there started each worker's loop before the world was made; 'start' then added a second one to it.

/** A scene at the end of its load, over one real worker; frames by hand. */
async function loadingScene() {
  const pending = new Map();
  let next = 1;
  globalThis.requestAnimationFrame = (fn) => { pending.set(next, fn); return next++; };
  globalThis.cancelAnimationFrame = (id) => pending.delete(id);
  const worker = await loadWorker('particleWorker.js', 'particleWorker');
  worker.pause(); // as init leaves it
  worker.update = () => {};
  worker.reportFPS = () => {};
  const scene = new Scene({});
  scene.workers = { particle: { postMessage: ({ msg }) => (msg === 'start' ? worker.startGameLoop() : worker[msg]()) } };
  return {
    scene,
    /** One display frame: how many frames the worker ran. */
    vsync() {
      const due = [...pending.values()];
      pending.clear();
      for (const fn of due) fn(performance.now());
      return due.length;
    },
  };
}

test('a pause() while the scene loads holds when its workers start; resume() runs them, one loop each', async () => {
  const { scene, vsync } = await loadingScene();
  scene.pause();
  assert.equal(scene.state.pause, true);
  scene.startAllWorkers();
  assert.equal(vsync(), 0, 'the worker ran while the game was paused');
  scene.resume();
  assert.equal(vsync(), 1);
  assert.equal(vsync(), 1);
  scene.pause();
  assert.equal(vsync(), 0);
});

test('a resume() while the scene loads starts no worker before the world is made, nor a second loop after', async () => {
  const { scene, vsync } = await loadingScene();
  scene.pause();
  scene.resume();
  assert.equal(vsync(), 0, 'the worker ran before the start');
  scene.startAllWorkers();
  assert.equal(vsync(), 1, 'two loops');
  assert.equal(vsync(), 1);
  scene.pause();
});

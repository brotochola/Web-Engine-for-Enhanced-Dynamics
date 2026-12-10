// A worker that fails before it is ready never will be: the load ends there with its error on the page (it used to wait for
// that worker for good, and the engine took no other scene: "transition already in progress").
import test from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';
import { bootSceneWorkers } from '../../src/util/sceneWorkerBootstrap.js';
import { quietly } from '../bench/workerHarness.mjs';

class FakeWorker {
  static made = [];
  constructor() {
    this.onmessage = null;
    this.onerror = null;
    FakeWorker.made.push(this);
  }
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}

class LoadScene extends Scene {
  static config = {
    worldWidth: 1000, worldHeight: 1000, physics: { enabled: false },
    logic: { numberOfLogicWorkers: 2 }, spatial: { numberOfSpatialWorkers: 1 },
  };
}

/** A scene with its workers booted, its errors kept in `shown` instead of drawn on a page. */
async function bootedScene() {
  FakeWorker.made = [];
  const canvas = { transferControlToOffscreen: () => ({}) };
  const scene = await quietly(() => new LoadScene({ canvas }));
  scene.shown = [];
  scene._showFatalErrorMessage = (workerName, title, message) => scene.shown.push({ workerName, title, message });
  await quietly(() => bootSceneWorkers(scene));
  return { scene, worker: (name) => FakeWorker.made.find((w) => w.name === name) };
}

/** 'ready', 'waiting' (neither yet) or the error the load ends with. */
const outcome = (scene) => Promise.race([
  scene.readyPromise.then(() => 'ready', (error) => error),
  new Promise((resolve) => setTimeout(() => resolve('waiting'), 5)),
]);

const silenced = async (fn) => {
  const { error } = console;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = error;
  }
};

const savedWorker = globalThis.Worker;
test.beforeEach(() => { globalThis.Worker = FakeWorker; });
test.afterEach(() => {
  if (savedWorker === undefined) delete globalThis.Worker;
  else globalThis.Worker = savedWorker;
});

test('a worker whose module does not load ends the load', async () => {
  for (const name of ['logic1', 'spatial0', 'renderer', 'particle', 'preRender']) {
    const { scene, worker } = await bootedScene();
    assert.equal(await outcome(scene), 'waiting');
    // What the browser sends for a module that is not there: an event with no message.
    await silenced(() => worker(name).onerror({ type: 'error' }));
    const error = await outcome(scene);
    assert.ok(error instanceof Error, `${name}: ${error}`);
    assert.match(error.message, new RegExp(`the ${name} worker failed before the scene started`));
    assert.deepEqual(scene.shown.map((s) => s.workerName), [name]);
  }
});

test('a worker whose init throws ends the load with what it threw', async () => {
  const { scene, worker } = await bootedScene();
  await silenced(() => worker('logic0').onmessage({
    currentTarget: worker('logic0'),
    data: { msg: 'error', title: 'Worker message handling failed', message: 'no such sheet', stack: '' },
  }));
  assert.match((await outcome(scene)).message, /logic0 .*no such sheet/);
  assert.equal(scene.shown.length, 1);
});

test('an error of a worker that is ready ends nothing: the others are still waited for', async () => {
  const { scene, worker } = await bootedScene();
  scene.handleWorkerReady('logic0');
  await silenced(() => worker('logic0').onerror({ type: 'error', message: 'a late timer threw' }));
  assert.equal(await outcome(scene), 'waiting');
  assert.deepEqual(scene.shown, []);
  for (const name of Object.keys(scene.workerReadyStates)) scene.handleWorkerReady(name);
  assert.equal(await outcome(scene), 'ready');
});

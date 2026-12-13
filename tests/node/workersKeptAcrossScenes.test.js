import test from 'node:test';
import assert from 'node:assert/strict';

import { WorkerPool, resetWorkerForPool } from '../../src/core/workerPool.js';
import { Grid } from '../../src/core/grid.js';
import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Layer } from '../../src/core/layer.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { postedMessages, quietly } from '../bench/workerHarness.mjs';

// SST-9: GameEngine keepWorkers. A scene change keeps the engine workers: each resets (AbstractWorker._resetForNextScene)
// and waits in the engine's pool (workerPool.js) for the next scene, which configures it again. Scene A after scene B
// must run as A on a fresh worker (the browser check: tests/bench/sceneChangeParity.mjs, state and picture).

/** A stand-in for a page-side Worker: records its messages, answers a 'reset' as `answer` says. */
function fakeWorker(answer = 'ok') {
  const w = {
    name: 'fake',
    posted: [],
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(m) {
      this.posted.push(m);
      if (m.msg !== 'reset') return;
      if (answer === 'ok') queueMicrotask(() => this.onmessage?.({ data: { msg: 'resetDone', error: null } }));
      if (answer === 'error') queueMicrotask(() => this.onmessage?.({ data: { msg: 'resetDone', error: 'Error: boom' } }));
      if (answer === 'throw') queueMicrotask(() => this.onerror?.({ message: 'boom' }));
    },
    terminate() {
      this.terminated = true;
    },
  };
  return w;
}

test('the pool hands its workers out by script, first in first out, and terminates what is left', () => {
  const pool = new WorkerPool();
  const a = fakeWorker();
  const b = fakeWorker();
  const c = fakeWorker();
  pool.give('logicWorker', a);
  pool.give('logicWorker', b);
  pool.give('spatialWorker', c);
  assert.equal(pool.size, 3);
  assert.equal(pool.take('logicWorker'), a);
  assert.equal(pool.take('pixiWorker'), null);
  assert.equal(pool.size, 2);
  pool.terminateAll();
  assert.equal(pool.size, 0);
  assert.equal(b.terminated, true);
  assert.equal(c.terminated, true);
  assert.equal(a.terminated, false, 'a worker taken is the scene\'s, not the pool\'s');
  assert.equal(pool.take('logicWorker'), null);
});

test('a worker is kept only when it answers its reset without an error, in time', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const ok = fakeWorker('ok');
    assert.equal(await resetWorkerForPool(ok, 1000), true);
    assert.deepEqual(ok.posted, [{ msg: 'reset' }]);
    assert.equal(ok.onmessage, null, 'the reset\'s handlers are taken off: the next scene sets its own');
    assert.equal(await resetWorkerForPool(fakeWorker('error'), 1000), false);
    assert.equal(await resetWorkerForPool(fakeWorker('throw'), 1000), false);
    assert.equal(await resetWorkerForPool(fakeWorker('silent'), 20), false);
  } finally {
    console.warn = warn;
  }
});

test('a spatial worker\'s reset: a new instance takes the global, the scene\'s names and the engine state are gone', async () => {
  const k = await setupSpatialKernel({ n: 3000, workers: 1, still: true });
  const old = k.workers[0];
  const self = globalThis.self;
  self.spatialWorker = old;
  self.SceneOnlyName = class SceneOnlyName {};
  k.frame();
  assert.ok(Grid.neighborData, 'the scene bound its neighbour rows');
  const before = postedMessages().length;
  await quietly(() => old.handleMessage({ data: { msg: 'reset' } }));
  const done = postedMessages().slice(before).find((m) => m && m.msg === 'resetDone');
  assert.ok(done, 'the worker answers resetDone');
  assert.equal(done.error, null);
  const next = self.spatialWorker;
  assert.notEqual(next, old, 'a new instance of the worker class');
  assert.equal(next.constructor, old.constructor);
  assert.equal(next.globalEntityCount, 0, 'the new instance is as constructed: no scene yet');
  assert.equal(next.isPaused, true);
  assert.equal('SceneOnlyName' in self, false, 'a name the scene put on the worker global is deleted');
  assert.equal(GameObject.neighborData, null);
  assert.ok(!Transform.active?.length, 'the components\' views of the old scene\'s memory are let go');
  assert.ok(!Collider.active?.length);
  assert.equal(Layer._postToRenderer, null);
  bindEntityIdWidth(16);
});

test('scene A after scene B on the same worker module state: the same neighbour rows as A before B', async () => {
  // A, B (another size, another cell size), A again, each on workers reset in between: the second A's rows after the
  // same frames must hash as the first's.
  const runA = async () => {
    const k = await setupSpatialKernel({ n: 4000, workers: 2, seed: 0xa11ce });
    for (let f = 0; f < 12; f++) k.frame();
    const sum = k.checksum();
    for (const w of k.workers) {
      globalThis.self.spatialWorker = w;
      await quietly(() => w.handleMessage({ data: { msg: 'reset' } }));
    }
    return sum;
  };
  const first = await runA();
  const b = await setupSpatialKernel({ n: 9000, workers: 3, seed: 0xb0b, spatial: { cellSize: 96, maxNeighbors: 24 } });
  for (let f = 0; f < 6; f++) b.frame();
  for (const w of b.workers) {
    globalThis.self.spatialWorker = w;
    await quietly(() => w.handleMessage({ data: { msg: 'reset' } }));
  }
  const again = await runA();
  assert.equal(again, first);
  bindEntityIdWidth(16);
});

/** The page a GameEngine needs in Node (engineContainer.test.js has the full one). */
async function onFakePage(fn) {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const globals = {
    window: { ...listeners, innerWidth: 800, innerHeight: 600 },
    document: {
      ...listeners,
      visibilityState: 'visible',
      fullscreenElement: null,
      createElement: () => ({ style: {}, parentNode: null, ...listeners }),
      querySelector: () => null,
      head: { appendChild() {} },
      body: { appendChild() {} },
    },
    getComputedStyle: () => ({ position: 'static' }),
  };
  const saved = {};
  for (const key of Object.keys(globals)) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

test('keepWorkers is on unless the game says no, and the workers kept die with the engine', async () => {
  const { GameEngine } = await import('../../src/core/gameEngine.js');
  await onFakePage(async () => {
    assert.equal(new GameEngine({ isolationServiceWorker: false }).keepWorkers, true, 'on unless a game says no');
    assert.equal(new GameEngine({ keepWorkers: false, isolationServiceWorker: false }).keepWorkers, false);
    const game = new GameEngine({ keepWorkers: true, isolationServiceWorker: false });
    assert.equal(game.keepWorkers, true);
    const kept = [fakeWorker(), fakeWorker()];
    game._workerPool.give('logicWorker', kept[0]);
    game._workerPool.give('spatialWorker', kept[1]);
    await game.destroy();
    assert.deepEqual(kept.map((w) => w.terminated), [true, true]);
    assert.equal(game._workerPool.size, 0);
  });
});

test('a page that goes away terminates the workers kept between two scenes', async () => {
  const { GameEngine } = await import('../../src/core/gameEngine.js');
  await onFakePage(async () => {
    const game = new GameEngine({ keepWorkers: true, isolationServiceWorker: false });
    const kept = fakeWorker();
    game._workerPool.give('preRenderWorker', kept);
    game._handlePageHide({ persisted: false });
    assert.equal(kept.terminated, true);
    assert.equal(game._workerPool.size, 0);
  });
});

test('the renderer kept for the next scene destroys its Pixi application whole, the GPU context with it', async () => {
  const { loadWorker, cloneWorker } = await import('../bench/workerHarness.mjs');
  const { twinFormat, setTwinFormat } = await import('../../src/render/twinTexel.js');
  const renderer = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  const calls = [];
  // The application as the context's listeners see it while it is destroyed: none, so its loss is not the GPU's.
  renderer.pixiApp = {
    destroy: (...args) => calls.push({ args, appSeen: renderer.pixiApp }),
  };
  setTwinFormat('normalOnly');
  await renderer.releaseSceneResources();
  assert.equal(calls.length, 1, 'Pixi\'s destroy, once');
  assert.deepEqual(calls[0].args, [false, { children: true }]);
  assert.equal(calls[0].appSeen, null);
  assert.equal(renderer.pixiApp, null);
  assert.equal(twinFormat(), 'heightAndNormal', 'the twin page\'s format back to its default');
  // A renderer whose boot failed has no application: nothing to destroy.
  await renderer.releaseSceneResources();
  assert.equal(calls.length, 1);
});

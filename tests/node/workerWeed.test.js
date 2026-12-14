import test from 'node:test';
import assert from 'node:assert/strict';
import WEED from '../../src/index.js';
import { WORKER_WEED } from '../../src/workers/workerWeed.js';

// Adding a WEED export? Add it to workerWeed.js too, or here if workers must not have it.
const MAIN_THREAD_ONLY = [
  'author',
  'github',
  'GameEngine',
  'BigAtlasInspector',
  'SaveGame',
  'SaveStore',
  'saveGame',
  'loadGame',
  'buildSavePayload',
  'encodeSave',
  'decodeSave',
  'setupWorkerCommunication',
];

test('worker WEED has every WEED name except the main-thread-only ones', () => {
  const missing = Object.keys(WEED).filter((k) => !(k in WORKER_WEED));
  assert.deepEqual(missing.sort(), [...MAIN_THREAD_ONLY].sort());
  assert.deepEqual(Object.keys(WORKER_WEED).filter((k) => !(k in WEED)), [], 'no worker-only names (N-263: DecorationPool is on both)');
  assert.deepEqual(Object.keys(WORKER_WEED.enums), Object.keys(WEED.enums));
});

test('worker WEED shares the engine objects; Scene and DebugUI are worker stand-ins', () => {
  const differ = Object.keys(WORKER_WEED).filter(
    (k) => k in WEED && k !== 'enums' && WORKER_WEED[k] !== WEED[k],
  );
  assert.deepEqual(differ.sort(), ['DebugUI', 'Scene']);
  assert.equal(WORKER_WEED.DebugUI, WEED.DebugDraw);
  // DX-MESSAGES MSG-4: the workers' Scene is SceneCore, which the page's Scene extends: the same send on both.
  assert.equal(WORKER_WEED.Scene, Object.getPrototypeOf(WEED.Scene));
  assert.equal(typeof WORKER_WEED.Scene.send, 'function');
  assert.equal(WEED.Scene.send, WORKER_WEED.Scene.send);
});

test('registerCoreClasses keeps the worker seeded rng; WEED.rng is the wrapper that calls it', async () => {
  // In a browser worker self === globalThis: WEED.rng on self.rng calls itself forever.
  const { loadWorker } = await import('../bench/workerHarness.mjs');
  const worker = await loadWorker('logicWorker.js', 'logicWorker');
  worker.initSeededRandom(42, 'w');
  const seeded = self.rng;
  worker.registerCoreClasses();
  assert.equal(self.rng, seeded);
  assert.equal(self.WEED, WORKER_WEED);
  assert.equal(self.Scene, WORKER_WEED.Scene);
  assert.equal(self.Tween, WORKER_WEED.Tween);
});

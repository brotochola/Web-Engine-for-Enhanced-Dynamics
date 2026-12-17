import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { cloneWorker, loadWorker, quietly } from '../bench/workerHarness.mjs';
import { Time } from '../../src/core/timeScale.js';
import { Scene, loadScenePage } from '../../src/core/scene.js';
import { bootSceneWorkers } from '../../src/util/sceneWorkerBootstrap.js';

/** A Worker that keeps what it is sent. */
class KeepingWorker {
  constructor() {
    this.name = '';
    this.posted = [];
  }
  postMessage(data) {
    this.posted.push(data);
  }
  terminate() {}
}

test('pixi blob workers resolve engine shaders against pageOrigin', async () => {
  // A bundle's workers are blob workers, with an opaque origin where a root-relative /src/... is no URL: the page sends
  // its origin at boot, and the renderer fetches the engine shaders from there.
  const origin = 'https://game.example';
  // The renderer as the harness loads it (this puts the workers' self on the global), its GPU part left out.
  const pixi = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  pixi._bootRenderer = async () => {};
  await loadScenePage();
  class OriginScene extends Scene {
    static config = { physics: { enabled: false }, logic: { numberOfLogicWorkers: 1 } };
  }
  const scene = await quietly(() => new OriginScene({ canvas: { width: 640, height: 360, transferControlToOffscreen: () => ({}) } }));
  scene.sceneScriptUrl = `${origin}/demos/origin/originScene.js`;
  scene.config.canvasWidth = 640;
  scene.config.canvasHeight = 360;
  const saved = { Worker: globalThis.Worker, window: globalThis.window, fetch: globalThis.fetch, origin: self.__weedPageOrigin };
  globalThis.Worker = KeepingWorker;
  globalThis.window = { location: { origin } };
  // The page's server: this repository (the boot also compiles engine.wasm from it).
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    if (!String(url).startsWith(origin)) return new Response('', { status: 404 });
    return new Response(readFileSync(new URL(`../..${String(url).slice(origin.length)}`, import.meta.url)), { status: 200 });
  };
  try {
    await quietly(() => bootSceneWorkers(scene));
    const boots = scene.getAllWorkers().map((w) => w.posted[0]);
    assert.ok(boots.length > 0 && boots.every((m) => m.msg === 'boot' && m.pageOrigin === origin), 'every boot carries the page\'s origin');

    // The renderer's boot keeps it, and its shader fetches go there.
    delete self.__weedPageOrigin;
    await pixi.boot(scene.workers.renderer.posted[0]);
    pixi._useWebGpu = false;
    await pixi._fetchEngineShaders();
    const shaders = fetched.filter((url) => url.includes('/src/shaders/'));
    assert.ok(shaders.length > 0 && shaders.every((url) => url.startsWith(`${origin}/src/shaders/`)), shaders.join(', '));
  } finally {
    for (const key of ['Worker', 'window', 'fetch']) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
    if (saved.origin === undefined) delete self.__weedPageOrigin;
    else self.__weedPageOrigin = saved.origin;
  }
});

test('AbstractWorker updateFrameTiming freezes sim dt when fixedFps > 0', async () => {
  // Review M8: this ran on the source text; it now runs the shipped method.
  const worker = await loadWorker('logicWorker.js', 'logicWorker');
  const step = (wallMs) => {
    worker.lastFrameTime = performance.now() - wallMs;
    return worker.updateFrameTiming().deltaTime;
  };
  worker._injectedDeltaTime = 0;
  worker.fixedFps = 30;
  // fixedFps passes a constant 1000/fixedFps to update(), not the wall-clock dt...
  assert.equal(step(50), Time.scaleSimMs(1000 / 30));
  assert.equal(step(5), Time.scaleSimMs(1000 / 30));
  // ...while FPS readers still see the wall clock.
  // 5 ms of wall clock (a little more if the test is descheduled): about 200 FPS, never 30.
  assert.ok(worker.currentFPS > 50 && worker.currentFPS <= 200.01, `FPS from the wall clock: ${worker.currentFPS}`);
  // A lockstep step injects its dt ahead of fixedFps and the wall clock.
  worker._injectedDeltaTime = 7;
  assert.equal(step(50), Time.scaleSimMs(7));
  // With neither, the sim dt is the wall-clock delta.
  worker._injectedDeltaTime = 0;
  worker.fixedFps = 0;
  const wall = step(40);
  assert.ok(wall >= Time.scaleSimMs(40) - 1e-9 && wall <= Time.scaleSimMs(100), `wall-clock dt: ${wall}`);
});

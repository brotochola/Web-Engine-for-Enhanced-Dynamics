import test from 'node:test';
import assert from 'node:assert/strict';

import { SCENE_DEFAULTS } from '../../src/util/configDefaults.js';
import { Scene, loadScenePage } from '../../src/core/scene.js';
import { reserveBox2dBlock } from '../../src/util/sceneWorkerBootstrap.js';
import { sceneEntitySlots } from '../../src/util/sceneSharedBuffers.js';
import { Transform } from '../../src/components/transform.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { cloneWorker, loadWorker, quietly } from '../bench/workerHarness.mjs';
import { bootPhysicsHost } from '../helpers/physicsHostVm.mjs';

// config.manualStep: the scene starts no loop, and a test drives time with scene.stepFrame(dt), which posts each
// worker a 'step' and waits for its 'stepDone' (in pipeline order: lightingWorkerKind.test.js's lockstep test runs the
// real stepFrame against workers that answer a turn later; the steps' meters, readWorkerStepMs, are read there too).

test('SCENE_DEFAULTS.manualStep is false', () => {
  assert.equal(SCENE_DEFAULTS.manualStep, false);
});

test('a manualStep scene\'s start starts neither the main loop nor the workers\' loops', async () => {
  await loadScenePage();
  for (const manualStep of [true, false]) {
    class LifecycleScene extends Scene {
      static config = { physics: { enabled: false }, logic: { numberOfLogicWorkers: 1 }, manualStep };
    }
    const scene = await quietly(() => new LifecycleScene({ canvas: { width: 640, height: 360, transferControlToOffscreen: () => ({}) } }));
    scene.config.canvasWidth = 640;
    scene.config.canvasHeight = 360;
    scene.totalEntityCount = sceneEntitySlots(scene.totalEntityCount);
    await quietly(() => reserveBox2dBlock(scene));
    await quietly(() => scene.createSharedBuffers());
    // From the workers' ready to the start, with no workers: what starts is noted.
    const started = [];
    scene.startMainLoop = () => started.push('main loop');
    scene.startAllWorkers = () => started.push('workers');
    scene._primeSpatial = async () => {};
    scene._flushCreateSpawns = async () => {};
    await quietly(() => scene._runLifecycle());
    assert.deepEqual(started, manualStep ? [] : ['main loop', 'workers'], `manualStep ${manualStep}`);
  }
});

test('a lockstep run compares frames by a hash of the active poses', () => {
  const n = 4;
  bindEntityIdWidth(16);
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(n)), n);
  // The pose lives on Box2D's heap in a scene (bindBox2dHotFields).
  Transform.x = new Float32Array(n);
  Transform.y = new Float32Array(n);
  Transform.rotation = new Float32Array(n);
  Transform.active[1] = 1;
  Transform.active[3] = 1;
  Transform.x[1] = 10;
  Transform.y[3] = -2.5;
  const hash = () => Scene.prototype.hashActiveTransforms.call(null);
  const first = hash();
  assert.equal(first.count, 2);
  assert.deepEqual(hash(), first, 'the same poses, the same hash');
  Transform.x[0] = 99;
  assert.deepEqual(hash(), first, 'an inactive entity is not in it');
  Transform.rotation[3] = 0.5;
  assert.notEqual(hash().hash, first.hash, 'a pose that turned changes it');
  assert.deepEqual(Scene.prototype.hashLiquidFun.call(null), { hash: 'none', count: 0 }, 'no LiquidFun bound');
});

test('AbstractWorker step runs one frame with the step\'s dt, schedules none, and answers after the step hook', async () => {
  const w = cloneWorker(await loadWorker('miscWorker.js', 'miscWorker'));
  const order = [];
  w.update = (dt) => order.push(`update ${dt}`);
  w.reportFPS = () => {};
  w.afterManualStep = () => order.push('after step');
  w.isPaused = true;
  const saved = { frame: globalThis.requestAnimationFrame, timeout: globalThis.setTimeout, post: self.postMessage };
  globalThis.requestAnimationFrame = () => order.push('frame scheduled');
  globalThis.setTimeout = () => order.push('timer scheduled');
  self.postMessage = (m) => order.push(`${m.msg} ${m.id}`);
  try {
    // The 'step' case runs to its end before handleMessage's first await (it has none). The method, not the instance's
    // own handleMessage: that one is bound to the loaded worker, not this copy.
    Object.getPrototypeOf(w).handleMessage.call(w, { data: { msg: 'step', deltaTime: 7, id: 3 } });
  } finally {
    globalThis.requestAnimationFrame = saved.frame;
    globalThis.setTimeout = saved.timeout;
    self.postMessage = saved.post;
  }
  assert.deepEqual(order, ['update 7', 'after step', 'stepDone 3']);
  assert.equal(w.isPaused, true, 'paused as it was');
  assert.equal(w._injectedDeltaTime, 0, 'the step\'s dt is not kept for the next frame');
});

test('the physics host steps once for a step message and schedules no frame', () => {
  const host = bootPhysicsHost();
  host.send('step', { deltaTime: 20, id: 9 });
  assert.equal(host.steps.length, 1);
  assert.ok(Math.abs(host.steps[0].dt * host.steps[0].steps - 0.02) < 1e-12, 'the step\'s dt');
  assert.deepEqual(host.posted.at(-1), { msg: 'stepDone', id: 9 });
  assert.equal(host.frames.pending, 0, 'no display frame asked for');
  assert.equal(host.timers.pending.length, 0, 'no timer set');
  host.send('step', { deltaTime: 20, id: 10 });
  assert.equal(host.steps.length, 2, 'each step message one step');
});

test('pixi presents the canvas after a manual step, and a manualStep scene\'s ticker stays stopped', async () => {
  const px = cloneWorker(await loadWorker('pixiWorker.js', 'pixiRenderer'));
  const ticker = () => ({
    autoStart: true,
    stopped: 0,
    stop() {
      this.stopped++;
    },
  });
  const stage = {};
  const drawn = [];
  px.pixiApp = { ticker: ticker(), stage, renderer: {} };
  // A live GPU, no render view, no screen layers and Pixi's own present: the stage is submitted.
  px._gpuLive = () => true;
  px._renderView = 0;
  px.screenLayers = { passes: [] };
  px._pixiPresent = null;
  px._loadMarksOpen = false;
  px._submitRender = (s) => drawn.push(s);
  px.isPaused = true;
  px.afterManualStep();
  assert.deepEqual(drawn, [stage], 'the stage drawn');
  assert.deepEqual([px.pixiApp.ticker.stopped, px.pixiApp.ticker.autoStart], [1, false], 'a paused renderer\'s ticker stopped');
  px.isPaused = false;
  px.pixiApp.ticker = ticker();
  px.afterManualStep();
  assert.equal(drawn.length, 2);
  assert.equal(px.pixiApp.ticker.stopped, 0, 'a running renderer\'s ticker runs on');
  // At init: a manualStep scene's ticker is stopped, any other's left to run.
  for (const manualStep of [true, false]) {
    px.config = { manualStep };
    px.pixiApp.ticker = ticker();
    px._reportGpuInfo();
    assert.equal(px.pixiApp.ticker.stopped, manualStep ? 1 : 0, `manualStep ${manualStep}`);
  }
});

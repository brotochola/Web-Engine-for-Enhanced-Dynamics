// LW-5 (LIGHTING_WORKER_PLAN.md): the lighting worker, a worker kind a scene runs when its light is on with shadows or
// walls (the owner's decision 8), read once from the resolved config. It steps with the display (what its steps do, LW-6:
// lightingWorkerPass.test.js, lampWallsSeen.test.js). These run the real rule on real Scenes, the real bootstrap with
// workers that record what they are sent, the real lockstep order, the real release paths (killWorkers, the worker pool) and the real worker module in the harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { Scene, loadScenePage } from '../../src/core/scene.js';
import {
  bootSceneWorkers, createSceneWorkers, emitTexturesBeforeMemory, keyedSunPoolBeforeMemory, reserveBox2dBlock,
} from '../../src/util/sceneWorkerBootstrap.js';
import { sceneEntitySlots } from '../../src/util/sceneSharedBuffers.js';
import { sceneUsesLightingWorker } from '../../src/util/lightingWorkerRule.js';
import { LIGHTING_STATS, PRE_RENDER_STATS } from '../../src/util/workersUtils.js';
import { frameClockSlot } from '../../src/util/frameClock.js';
import { WorkerPool, KEPT_WORKER_SCRIPTS } from '../../src/core/workerPool.js';
import { SCENE_WORKER_NAMES } from '../../scripts/buildBundle.js';
import { createWorkerBenchmarkReader } from '../bench/workerBenchmarkMetrics.js';
import { initWorker, loadWorker, postedMessages, quietly } from '../bench/workerHarness.mjs';
// SST-14: the page's side of a Scene (Scene.init loads it; these tests call its methods without an init).
await loadScenePage();

const SHADOWS = { enabled: true, shadows: true };

/** console.warn too: a scene with the light on and no sun warns that it is dark (DX-GUARDS C8). */
async function silently(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await quietly(fn);
  } finally {
    console.warn = warn;
  }
}

/** A canvas the renderer's boot can take. */
const canvasStub = () => ({ width: 640, height: 360, transferControlToOffscreen: () => ({ offscreen: true }) });

/** A real Scene whose static config has `lighting` (none: the defaults), no physics, one logic worker. */
function sceneWith(lighting, game = { canvas: canvasStub() }) {
  class LightingRuleScene extends Scene {
    static config = {
      physics: { enabled: false },
      logic: { numberOfLogicWorkers: 1 },
      ...(lighting === undefined ? {} : { lighting }),
    };
  }
  return silently(() => new LightingRuleScene(game));
}

test('the rule: the light on with shadows or walls makes a lighting worker; anything else none', async () => {
  const without = await sceneWith(undefined);
  for (const [lighting, uses] of [
    [undefined, false], // the light is off by default
    [{ enabled: true }, false], // and shadows too, once it is on
    [SHADOWS, true],
    [{ enabled: false, shadows: true }, false],
    [{ enabled: false, shadows: true, walls: true }, false],
    [{ enabled: true, shadows: false }, false],
    [{ enabled: true, shadows: false, walls: true }, true],
    [{ enabled: true, walls: true }, true],
  ]) {
    const label = JSON.stringify(lighting);
    const scene = await sceneWith(lighting);
    assert.equal(scene._usesLightingWorker, uses, label);
    assert.equal(sceneUsesLightingWorker(scene.config.lighting), uses, `${label}: the rule on the resolved config`);
    assert.equal('lighting' in scene.workerReadyStates, uses, `${label}: the scene waits for its ready`);
    assert.equal(scene.totalWorkers, without.totalWorkers + (uses ? 1 : 0), label);
    assert.equal(scene.workers.lighting, null, `${label}: no worker before the boot`);
  }
  // On the resolved values only: walls or shadows that resolution left on (it turns both off with the light).
  assert.equal(sceneUsesLightingWorker({ enabled: true, shadows: true, walls: false }), true);
  assert.equal(sceneUsesLightingWorker({ enabled: true, shadows: false, walls: true }), true);
  assert.equal(sceneUsesLightingWorker({ enabled: false, shadows: false, walls: false }), false);
});

// The page's side, with workers that record what they are sent (tests/node/startupBootMessages.test.js).
class RecordingWorker {
  static made = [];
  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.name = '';
    this.posted = [];
    this.onmessage = null;
    this.onerror = null;
    this.terminated = false;
    RecordingWorker.made.push(this);
  }
  postMessage(data, transfer = []) {
    this.posted.push({ data, transfer });
    // SST-9: a kept worker answers its reset (AbstractWorker._resetForNextScene).
    if (data?.msg === 'reset') queueMicrotask(() => this.onmessage?.({ data: { msg: 'resetDone', error: null } }));
  }
  terminate() {
    this.terminated = true;
  }
}

/** The script a recorded worker runs ('/src/workers/lightingWorker.js' → 'lightingWorker'). */
const scriptOf = (w) => path.basename(w.url.split('?')[0], '.js');

/** Boot `scene`'s workers with RecordingWorker as the page's Worker, then (init) the buffers and the init messages. */
async function bootRecorded(scene, { init = false } = {}) {
  const savedWorker = globalThis.Worker;
  globalThis.Worker = RecordingWorker;
  RecordingWorker.made.length = 0;
  try {
    scene.sceneScriptUrl = 'http://127.0.0.1/demos/lighting/lightingRuleScene.js';
    scene.config.canvasWidth = 640;
    scene.config.canvasHeight = 360;
    await silently(() => bootSceneWorkers(scene));
    if (!init) return;
    scene.totalEntityCount = sceneEntitySlots(scene.totalEntityCount);
    scene.preloadAssets = async function () {
      this.loadedTextures = {};
      this.loadedSpritesheets = {};
      this.loadedTilemaps = {};
    };
    scene.buildTextureMetadata = () => null;
    // As Scene.init without physics: the memory of the engine's own is laid out once the atlas is in (N-719: the opaque
    // pass's frame tables in it, sized by the atlas), then the buffers.
    await silently(() => keyedSunPoolBeforeMemory(scene));
    await silently(() => emitTexturesBeforeMemory(scene));
    await silently(() => reserveBox2dBlock(scene));
    await silently(() => scene.createSharedBuffers());
    await silently(() => createSceneWorkers(scene));
  } finally {
    if (savedWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = savedWorker;
  }
}

test('a scene with the worker boots it and inits it with its frame row, its clock slot and its stats block', async () => {
  const scene = await sceneWith(SHADOWS);
  await bootRecorded(scene, { init: true });
  const lighting = scene.workers.lighting;
  assert.ok(lighting instanceof RecordingWorker, 'made at the boot');
  assert.equal(lighting.name, 'lighting');
  assert.equal(scriptOf(lighting), 'lightingWorker');
  assert.equal(lighting.options?.type, 'module');
  assert.ok(scene.getAllWorkers().includes(lighting));
  assert.equal(typeof lighting.onmessage, 'function', 'its messages reach the scene');
  assert.equal(typeof lighting.onerror, 'function', 'and its errors');
  // The bundle starts every kind the bootstrap makes by name (scripts/buildBundle.js).
  for (const w of RecordingWorker.made) assert.ok(SCENE_WORKER_NAMES.includes(scriptOf(w)), `${scriptOf(w)} is a bundle worker`);

  assert.deepEqual(lighting.posted.map((p) => p.data.msg), ['boot', 'init']);
  assert.equal(lighting.posted[0].data.workerName, 'lighting');
  const init = lighting.posted[1].data;
  const preRenderInit = scene.workers.preRenderWorkers[0].posted[1].data;
  assert.equal(init.frameRateIndex, preRenderInit.frameRateIndex + 1, 'its row follows pre-render (no custom worker here)');
  assert.ok(scene.buffers.frameRateData.byteLength >= (init.frameRateIndex + 1) * 16 * 4, 'frameRateData has its row');
  assert.equal(init.frameClockSlot, frameClockSlot('lighting'));
  assert.ok(init.buffers.lightingStats instanceof SharedArrayBuffer);
  assert.equal(init.buffers.lightingStats, scene.buffers.lightingStats);
  assert.equal(init.buffers.lightingStats.byteLength, LIGHTING_STATS.BUFFER_SIZE);
  // The benchmark reads the worker from the row the scene gave it.
  const row = createWorkerBenchmarkReader(scene).workerLayout.find((e) => e.type === 'lighting');
  assert.equal(row.frameRateIndex, init.frameRateIndex);
  // The scene reads its step (0 until it runs).
  assert.equal(scene.readWorkerStepMs().lighting, 0);
  new Float32Array(scene.buffers.lightingStats)[LIGHTING_STATS.STEP_MS] = 0.75;
  assert.equal(scene.readWorkerStepMs().lighting, 0.75);
});

test('a scene without the worker makes none, and keeps no buffer or row for it', async () => {
  const scene = await sceneWith({ enabled: true, shadows: false });
  await bootRecorded(scene, { init: true });
  assert.equal(scene.workers.lighting, null);
  assert.ok(!RecordingWorker.made.some((w) => scriptOf(w) === 'lightingWorker'));
  assert.equal(scene.buffers.lightingStats, null);
  assert.ok(!createWorkerBenchmarkReader(scene).workerLayout.some((e) => e.type === 'lighting'));
  assert.equal(scene.readWorkerStepMs().lighting, 0);
  // The last row is pre-render's: frameRateData ends with it.
  const preRenderInit = scene.workers.preRenderWorkers[0].posted[1].data;
  assert.equal(scene.buffers.frameRateData.byteLength, (preRenderInit.frameRateIndex + 1) * 16 * 4);
  assert.equal(new Float32Array(scene.buffers.preRenderStats).length * 4, PRE_RENDER_STATS.BUFFER_SIZE);
});

/** A worker that answers each step after a turn of the event loop, and notes the order the steps came in. */
function steppingWorker(scene, name, order) {
  const worker = {
    name,
    postMessage(data) {
      if (data.msg !== 'step') return;
      order.push(name);
      setImmediate(() => scene.handleMessageFromWorker({ data: { msg: 'stepDone', id: data.id }, currentTarget: worker }));
    },
    terminate() {},
  };
  return worker;
}

/** The scene's workers as steppingWorkers, the lighting one only when the scene has it. */
function fakeStepWorkers(scene, order) {
  const w = (name) => steppingWorker(scene, name, order);
  scene.workers.logicWorkers = [w('logic0')];
  scene.workers.spatialWorkers = [];
  scene.workers.physics = null;
  scene.workers.misc = w('misc');
  scene.workers.preRenderWorkers = [w('preRender')];
  scene.workers.lighting = scene._usesLightingWorker ? w('lighting') : null;
  scene.workers.renderer = w('renderer');
  scene.workers.customWorkers = [];
}

test('lockstep: the lighting worker steps after pre-render and before Pixi, in stepFrame and in the paused start', async () => {
  for (const lighting of [SHADOWS, undefined]) {
    const scene = await sceneWith(lighting);
    scene.config.manualStep = true;
    scene.updateInternal = () => {};
    const order = [];
    fakeStepWorkers(scene, order);
    await scene.stepFrame(16);
    const chain = lighting ? ['misc', 'preRender', 'lighting', 'renderer'] : ['misc', 'preRender', 'renderer'];
    assert.deepEqual(order, ['logic0', ...chain], `stepFrame, lighting ${JSON.stringify(lighting)}`);

    order.length = 0;
    scene.state.pause = true;
    await scene._drawPausedStart();
    assert.deepEqual(order, chain, `the paused start, lighting ${JSON.stringify(lighting)}`);
  }
});

test('release: the scene\'s end terminates the worker, or the pool keeps it for a next scene that has one', async () => {
  assert.ok(KEPT_WORKER_SCRIPTS.includes('lightingWorker'));
  // No pool: killWorkers ends it with the others.
  const ended = await sceneWith(SHADOWS);
  await bootRecorded(ended);
  const first = ended.workers.lighting;
  ended.killWorkers();
  assert.equal(first.terminated, true);
  assert.equal(first.onmessage, null);
  assert.equal(first.onerror, null);

  // GameEngine keepWorkers: the scene's end resets it and gives it to the pool; it leaves the scene's lists.
  const pool = new WorkerPool();
  const kept = await sceneWith(SHADOWS, { canvas: canvasStub(), _workerPool: pool });
  await bootRecorded(kept);
  const lighting = kept.workers.lighting;
  await silently(() => kept._giveWorkersToPool(pool));
  assert.equal(kept.workers.lighting, null, 'the scene no longer holds it');
  assert.ok(!kept.getAllWorkers().includes(lighting));
  assert.equal(lighting.posted.at(-1).data.msg, 'reset');
  assert.equal(lighting.terminated, false);
  kept.killWorkers();
  assert.equal(lighting.terminated, false, 'killWorkers ends only what the scene still holds');

  // A next scene with the worker takes it back instead of making one.
  const next = await sceneWith(SHADOWS, { canvas: canvasStub(), _workerPool: pool });
  await bootRecorded(next);
  assert.equal(next.workers.lighting, lighting);
  assert.ok(!RecordingWorker.made.some((w) => scriptOf(w) === 'lightingWorker'), 'no new lighting worker made');
  await silently(() => next._giveWorkersToPool(pool));

  // A next scene without it leaves it in the pool, which terminates what that scene did not take.
  const plain = await sceneWith({ enabled: true, shadows: false }, { canvas: canvasStub(), _workerPool: pool });
  await bootRecorded(plain);
  assert.equal(plain.workers.lighting, null);
  assert.equal(lighting.terminated, true);
  assert.equal(pool.size, 0);
});

test('the worker: no frame-rate section of its own, its meters in its stats block each frame, a new instance after a scene', async () => {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  // lighting is the light's section: its keys are no frame rate of this worker's (no config key, decision 2).
  const stats = new SharedArrayBuffer(LIGHTING_STATS.BUFFER_SIZE);
  await initWorker(worker, {
    config: { lighting: { ...SHADOWS, fixedFps: 30, noLimitFPS: true } },
    globalEntityCount: 1,
    buffers: { lightingStats: stats },
  });
  assert.equal(worker.fixedFps, 0);
  assert.equal(worker.noLimitFPS, false);
  assert.equal(worker.stats.buffer, stats);

  // A frame of the shipped loop, as a 'step' runs it: the frame meters land in its block, and it answers.
  const keys = Object.keys(worker);
  const view = new Float32Array(stats);
  const sent = postedMessages().length;
  await quietly(() => worker.handleMessage({ data: { msg: 'step', deltaTime: 16, id: 7 } }));
  assert.ok(view[LIGHTING_STATS.STEP_MS] >= 0 && Number.isFinite(view[LIGHTING_STATS.STEP_MS]));
  assert.ok(view[LIGHTING_STATS.FPS] > 0, 'its frame rate');
  assert.deepEqual(postedMessages().slice(sent).filter((m) => m.msg === 'stepDone'), [{ msg: 'stepDone', id: 7 }]);
  assert.deepEqual(Object.keys(worker), keys, 'a frame adds no field');

  // SST-9: the scene ends and the worker is kept: a new instance takes the global, holding no view of the old block.
  const before = postedMessages().length;
  await quietly(() => worker.handleMessage({ data: { msg: 'reset' } }));
  const next = globalThis.self.lightingWorker;
  assert.notEqual(next, worker);
  assert.equal(next.constructor, worker.constructor);
  assert.equal(next.stats.length, 0, 'no stats block until the next init');
  assert.deepEqual(postedMessages().slice(before).filter((m) => m.msg === 'resetDone'), [{ msg: 'resetDone', error: null }]);
});

test('the Performance tab: a row for the worker after pre-render\'s, read from its stats block, only in a scene with it', async () => {
  const { StatsCollector } = await import('../../src/core/debug/stats/statsCollector.js');
  const { WORKER_ROW_ORDER, WORKER_DISPLAY_CONFIG } = await import('../../src/util/workersUtils.js');
  assert.equal(WORKER_ROW_ORDER.indexOf('lighting'), WORKER_ROW_ORDER.indexOf('preRender') + 1);
  for (const stat of WORKER_DISPLAY_CONFIG.lighting.stats) {
    if (stat.key === 'LOAD' || stat.kind === 'rest') continue;
    assert.ok(Number.isInteger(LIGHTING_STATS[stat.key]), `${stat.key} is a LIGHTING_STATS slot`);
  }
  for (const [lighting, has] of [[SHADOWS, true], [{ enabled: true, shadows: false }, false]]) {
    const scene = await sceneWith(lighting);
    await bootRecorded(scene, { init: true });
    const stats = new StatsCollector();
    stats.attach(scene);
    assert.equal(stats.workerStatViews.lighting !== null, has, JSON.stringify(lighting));
    if (!has) continue;
    new Float32Array(scene.buffers.lightingStats)[LIGHTING_STATS.STEP_MS] = 1.25;
    assert.equal(stats.workerStatViews.lighting[LIGHTING_STATS.STEP_MS], 1.25);
  }
});

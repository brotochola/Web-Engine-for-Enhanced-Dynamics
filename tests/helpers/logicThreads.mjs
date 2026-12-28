// A scene's logic workers in Node: each a real logicWorker.js in its own thread (logicThread.mjs), all on one scene's
// shared buffers, which the page's real code makes (createSceneSharedBuffers). The page's real spawn routing
// (Scene._spawnFromPage, _flushCreateSpawns) runs on the test's thread. Frames by 'step': one worker after another in
// the order the test gives, or several at once.
import assert from 'node:assert/strict';
import { MessageChannel, Worker } from 'node:worker_threads';

import { Scene } from '../../src/core/scene.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { CameraInOutListener } from '../../src/components/cameraInOutListener.js';
import { CollisionListener } from '../../src/components/collisionListener.js';
import { JointBreakListener } from '../../src/components/jointBreakListener.js';
import { Grab } from '../../src/components/grab.js';
import { Query } from '../../src/core/query.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { buildSceneSharedBuffers } from '../../src/util/sceneWorkerBootstrap.js';
import { createWeedPosePayload, initWeedPoseDefaults } from '../../src/box2d/box2dHotFields.js';
import { bindEntityIdWidth, resolveEntityIdWidth } from '../../src/util/entityIdWidth.js';

/** The page's componentPools before any class registers (Scene's constructor). */
function seededComponentPools() {
  const seeded = [Transform, RigidBody, Collider, SpriteRenderer, MeshRenderer, CameraInOutListener, CollisionListener,
    JointBreakListener, Grab];
  const pools = {};
  for (let k = 0; k < seeded.length; k++) {
    pools[seeded[k].name] = { ComponentClass: seeded[k] };
    seeded[k].componentId = k;
  }
  return { pools, next: seeded.length };
}

function sceneConfig(total, logicWorkers, { logic = {}, debug = {} }) {
  return {
    seed: 4711,
    worldWidth: 4000,
    worldHeight: 4000,
    canvasWidth: 1280,
    canvasHeight: 720,
    manualStep: true,
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 0, maxAttachedDecorationsPerEntity: 0 },
    bullet: { maxBullets: 0, maxImpactsPerFrame: 64 },
    physics: { enabled: false, maxJoints: 0 },
    spatial: { cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 8, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
    lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
    logic: { numberOfLogicWorkers: logicWorkers, staggeredUpdates: false, ...logic },
    debug: { maxDebugDrawEntries: 1, ...debug },
    navigation: { enabled: false },
    renderer: { maxVisibleRenderables: 0 },
    layers: {},
    wasm: { ...WASM_DEFAULTS },
    entityIdWidth: resolveEntityIdWidth({}, total),
  };
}

/** The page: a scene of `classes` ([Class, pool size] each), its shared buffers, and each logic worker's init. */
function buildPage(classes, logicWorkers, config) {
  const log = console.log;
  console.log = () => {};
  try {
    Query.reset();
    const { pools, next } = seededComponentPools();
    const scene = Object.create(Scene.prototype);
    Object.assign(scene, {
      registeredClasses: [],
      totalEntityCount: 0,
      componentPools: pools,
      nextComponentId: next,
      grabByType: [],
      _anyGrabType: false,
      _anyCollisionListener: false,
      _anyDeriveSpeed: false,
      state: { pause: true },
      buffers: { componentData: {} },
      views: {},
      camera: { zoom: 1, x: 0, y: 0 },
      inputBufferSize: 1,
      keyMap: {},
      updateKeyboardBuffer() {},
      preInitializeEntityTypeArrays() {},
      _spawnBatchOpen: false,
      _createSpawnExtras: [],
      _createLogic0Spawns: 0,
      _createOwnerSpawns: new Set(),
      _warnedNotInScene: new Set(),
      _pendingSpawnBatch: null,
    });
    Object.defineProperty(scene, 'constructor', { value: { name: 'LogicThreadsWorld', queries: [] } });
    for (const [C, count] of classes) scene.registerEntityClass(C, count);
    scene.config = sceneConfig(scene.totalEntityCount, logicWorkers, config);
    bindEntityIdWidth(scene.config.entityIdWidth);
    createSceneSharedBuffers(scene);
    const weedPose = createWeedPosePayload(scene.totalEntityCount);
    initWeedPoseDefaults(weedPose);
    const registeredClasses = scene.registeredClasses.map((r) => ({
      name: r.class.name,
      poolSize: r.count,
      startIndex: r.startIndex,
      endIndex: r.startIndex + r.count,
      entityType: r.entityType,
      isStatic: false,
      animationEnd: false,
      tickInterval: r.class.tickInterval ?? 1,
      ticks: GameObject.typeNeedsLogicTick(r.class),
      engineProvided: false,
      components: r.components.map((c) => c.name),
    }));
    const componentPools = Object.fromEntries(
      Object.entries(scene.componentPools).map(([name, pool]) => [
        name,
        { count: scene.totalEntityCount, componentId: pool.ComponentClass.componentId },
      ]),
    );
    const buffers = buildSceneSharedBuffers(scene);
    const initFor = (workerIndex) => ({
      msg: 'init',
      pageOrigin: '',
      buffers,
      frameRateStride: 16,
      frameRateIndex: 4 + workerIndex,
      workerName: `logic${workerIndex}`,
      workerIndex,
      totalLogicWorkers: logicWorkers,
      globalEntityCount: scene.totalEntityCount,
      config: scene.config,
      gridMetadata: scene.gridMetadata,
      registeredClasses,
      componentPools,
      maxParticles: 0,
      maxDecorations: 0,
      maxBullets: 0,
      weedPose,
      renderQueueMemory: scene.renderQueueMemory?.memory ?? null,
      renderQueueLayout: scene.renderQueueMemory?.layout ?? null,
    });
    return { scene, initFor };
  } finally {
    console.log = log;
  }
}

/**
 * The logic workers started and initialized; the page's postMessage to each goes to its thread.
 * @param {object} options
 * @param {string} options.world the URL of the module of the entity classes, which each thread imports too: it exports
 *   WORLD_CLASSES (name -> class) and bindWorld(shared, { workerIndex, globalEntityCount })
 * @param {Array<[Function, number]>} options.classes the scene's entity classes and their pool sizes, in order
 * @param {number} [options.logicWorkers] 2 by default
 * @param {object} [options.config] the scene's own `logic` and `debug` keys
 * @param {*} [options.shared] what bindWorld gets in each thread (shared memory)
 */
export async function startLogicThreads({ world, classes, logicWorkers = 2, config = {}, shared = null }) {
  const { scene, initFor } = buildPage(classes, logicWorkers, config);
  // The logic workers' ports to each other, as the page makes them: a spawn pinned to another worker goes there.
  const ports = Array.from({ length: logicWorkers }, () => ({}));
  for (let a = 0; a < logicWorkers; a++) {
    for (let b = a + 1; b < logicWorkers; b++) {
      const { port1, port2 } = new MessageChannel();
      ports[a][`logic${b}`] = port1;
      ports[b][`logic${a}`] = port2;
    }
  }
  const threads = [];
  const errors = [];
  /** What the workers warned: { workerIndex, text } each, in the order each sent them. */
  const warnings = [];
  for (let w = 0; w < logicWorkers; w++) {
    const thread = new Worker(new URL('./logicThread.mjs', import.meta.url), {
      workerData: { init: { ...initFor(w), workerPorts: ports[w] }, world, shared },
      transferList: Object.values(ports[w]),
    });
    const entry = { thread, ready: null, stepped: null };
    entry.ready = new Promise((resolve, reject) => {
      // A failure in a frame ends that frame's wait, and step() reports it.
      const failed = (error) => {
        errors.push(String(error));
        reject(new Error(String(error)));
        entry.stepped?.();
      };
      thread.on('error', (error) => failed(error?.stack || error));
      thread.on('message', (m) => {
        if (m?.msg === 'threadReady') resolve();
        else if (m?.msg === 'threadError') failed(m.error);
        else if (m?.msg === 'threadWarn') warnings.push({ workerIndex: m.workerIndex, text: m.text });
        else if (m?.msg === 'drainSpawnCommandsComplete' || m?.msg === 'spawnBatchComplete') {
          const pending = scene._pendingSpawnBatch?.get(m.workerIndex | 0);
          if (pending) {
            scene._pendingSpawnBatch.delete(m.workerIndex | 0);
            pending.resolve(m);
          }
        } else if (m?.msg === 'stepDone') entry.stepped?.();
      });
    });
    threads.push(entry);
  }
  await Promise.all(threads.map((t) => t.ready));
  scene.workers = {
    logicWorkers: threads.map((t, w) => ({ name: `logic${w}`, postMessage: (m) => t.thread.postMessage(m) })),
  };
  /** One frame of each logic worker in `workers`, all at the same time. */
  const step = async (workers) => {
    await Promise.all(workers.map((w) => new Promise((resolve) => {
      threads[w].stepped = resolve;
      threads[w].thread.postMessage({ msg: 'step', deltaTime: 16.67, id: 1 });
    })));
    assert.deepEqual(errors, []);
  };
  /** One frame of each logic worker in `order`, one after another; logic0's first by default. */
  const frame = async (order = threads.keys()) => {
    for (const w of order) await step([w]);
  };
  const stop = () => Promise.all(threads.map((t) => t.thread.terminate()));
  return { scene, step, frame, warnings, stop };
}

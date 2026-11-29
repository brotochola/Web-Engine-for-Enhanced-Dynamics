// N-471: the page of the onSpawned-fields tests (tests/node/onSpawnedFields*.test.js): a scene of the classes a test
// names, its shared buffers, and its logic workers, each a real logicWorker.js in its own thread
// (onSpawnedFieldsWorker.mjs) on those buffers. The page's real spawn routing (Scene._spawnFromPage,
// _flushCreateSpawns) runs on the test's thread; frames by 'step', logic0 first. What the workers warn comes back to
// the page, in `warnings`.
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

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
import { logicBlockRange } from '../../src/util/logicOwner.js';
import { ROW, SEEN } from './onSpawnedFieldsWorld.mjs';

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

function sceneConfig(total, logicWorkers, debug) {
  return {
    seed: 4711,
    worldWidth: 4000,
    worldHeight: 4000,
    canvasWidth: 1280,
    canvasHeight: 720,
    manualStep: true,
    particle: { maxParticles: 0, decals: false, swayFrequencyBuckets: 0 },
    decoration: { maxDecorations: 0, maxAttachedDecorationsPerEntity: 0, swayDecimation: 1 },
    bullet: { maxBullets: 0, maxImpactsPerFrame: 64 },
    physics: { enabled: false, maxJoints: 0 },
    spatial: { cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 8, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
    lighting: { enabled: false, maxLights: 10, shadowsEnabled: false, maxFlashes: 0 },
    logic: { numberOfLogicWorkers: logicWorkers, staggeredUpdates: false },
    debug: { maxDebugDrawEntries: 1, ...debug },
    navigation: { enabled: false },
    renderer: { maxVisibleRenderables: 0 },
    layers: {},
    wasm: { ...WASM_DEFAULTS },
    entityIdWidth: resolveEntityIdWidth({}, total),
  };
}

/** The page: a scene of `classes` ([Class, pool size] each), its shared buffers, and each logic worker's init. */
function buildPage(classes, logicWorkers, debug) {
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
    Object.defineProperty(scene, 'constructor', { value: { name: 'FieldsWorld', queries: [] } });
    for (const [C, count] of classes) scene.registerEntityClass(C, count);
    scene.config = sceneConfig(scene.totalEntityCount, logicWorkers, debug);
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
      tickInterval: 1,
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
    });
    return { scene, initFor };
  } finally {
    console.log = log;
  }
}

/**
 * The logic workers started and initialized; the page's postMessage to each goes to its thread.
 * @param {object} options
 * @param {Array<[Function, number]>} options.classes the scene's entity classes and their pool sizes, in order
 * @param {number} [options.logicWorkers] 2 by default
 * @param {object} [options.debug] the scene's config.debug, beside maxDebugDrawEntries
 */
export async function startWorld({ classes, logicWorkers = 2, debug = {} }) {
  const { scene, initFor } = buildPage(classes, logicWorkers, debug);
  const n = scene.totalEntityCount;
  const seenSab = new SharedArrayBuffer((n * ROW + 1) * 4);
  const rows = new Int32Array(seenSab, 0, n * ROW);
  rows.fill(-1);
  for (let i = 0; i < n; i++) {
    rows[i * ROW + SEEN.TICKS] = 0;
    rows[i * ROW + SEEN.LIFE] = 0;
  }
  const cmd = new Int32Array(seenSab, n * ROW * 4, 1);
  const threads = [];
  const errors = [];
  /** What the workers warned: { workerIndex, text } each, in the order each sent them. */
  const warnings = [];
  let stepWaiter = null;
  for (let w = 0; w < logicWorkers; w++) {
    const thread = new Worker(new URL('./onSpawnedFieldsWorker.mjs', import.meta.url), {
      workerData: { init: initFor(w), seenSab },
    });
    const ready = new Promise((resolve, reject) => {
      // A failure in a frame ends that frame's wait, and frame() reports it.
      const failed = (error) => {
        errors.push(String(error));
        reject(new Error(String(error)));
        if (stepWaiter) stepWaiter();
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
        } else if (m?.msg === 'stepDone' && stepWaiter) {
          const done = stepWaiter;
          stepWaiter = null;
          done();
        }
      });
    });
    threads.push({ thread, ready });
  }
  await Promise.all(threads.map((t) => t.ready));
  scene.workers = {
    logicWorkers: threads.map((t, w) => ({ name: `logic${w}`, postMessage: (m) => t.thread.postMessage(m) })),
  };
  /** One frame: logic0's (it lists the spawns and despawns of the frame before), then the others'. */
  const frame = async () => {
    for (const t of threads) {
      const done = new Promise((resolve) => {
        stepWaiter = resolve;
      });
      t.thread.postMessage({ msg: 'step', deltaTime: 16.67, id: 1 });
      await done;
    }
    assert.deepEqual(errors, []);
  };
  const read = (i) => {
    const r = i * ROW;
    return {
      spawnedBy: rows[r + SEEN.SPAWNED_BY],
      tickedBy: rows[r + SEEN.TICKED_BY],
      field: rows[r + SEEN.FIELD],
      late: rows[r + SEEN.LATE],
      column: rows[r + SEEN.COLUMN],
      ticks: rows[r + SEEN.TICKS],
      life: rows[r + SEEN.LIFE],
    };
  };
  /** Class C's live entities in its list's order, each with the worker whose block holds it. */
  const blocks = (C) => {
    const list = C._activeList;
    const count = list[0];
    const owner = new Map();
    for (let w = 0; w < logicWorkers; w++) {
      const { start, end } = logicBlockRange(count, w, logicWorkers);
      for (let k = start; k < end; k++) owner.set(list[1 + k], w);
    }
    return owner;
  };
  const stop = () => Promise.all(threads.map((t) => t.thread.terminate()));
  return { scene, frame, read, blocks, cmd, warnings, stop };
}

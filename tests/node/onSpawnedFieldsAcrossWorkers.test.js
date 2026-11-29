import test from 'node:test';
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
import { Tagger, Spawner, ROW, SEEN, fieldOf, lateOf, columnOf } from '../helpers/onSpawnedFieldsWorld.mjs';

// N-471. With two or more logic workers, an entity's tick runs on the worker whose block of its type's active list
// holds it (logicBlockRange), and its onSpawned on the thread that set it up: logic0 for the page's spawns (before the
// first frame and during play), the spawning worker for a spawn made in game code, the pinned worker for a pinned
// class. Each worker has its own instance of the entity: a plain field onSpawned writes is on that thread's object
// only, so a tick on another worker reads its own object's value (the constructor's, or a past life's of that slot).
// A component column is shared memory and every worker reads what onSpawned wrote. As the guide says
// (COMING_FROM.md, FIRST_GAME.md, bible_of_weed_js.md: "plain fields are per-thread scratch"),
// and not only at the start: a spawn or despawn of the type moves the blocks' borders, and entities change worker.
//
// Two real logic workers, each in its own thread, on one scene's shared buffers; the page's real spawn routing
// (Scene._spawnFromPage, _flushCreateSpawns) on the test's thread; frames by 'step', logic0 then logic1.

const TAGGERS = 8;
const LOGIC_WORKERS = 2;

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

function sceneConfig(total) {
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
    logic: { numberOfLogicWorkers: LOGIC_WORKERS, staggeredUpdates: false },
    debug: { maxDebugDrawEntries: 1 },
    navigation: { enabled: false },
    renderer: { maxVisibleRenderables: 0 },
    layers: {},
    wasm: { ...WASM_DEFAULTS },
    entityIdWidth: resolveEntityIdWidth({}, total),
  };
}

/** The page: a scene of TAGGERS Taggers and one Spawner, its shared buffers, and each logic worker's init. */
function buildPage() {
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
    scene.registerEntityClass(Tagger, TAGGERS);
    scene.registerEntityClass(Spawner, 1);
    scene.config = sceneConfig(scene.totalEntityCount);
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
      totalLogicWorkers: LOGIC_WORKERS,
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

/** Both logic workers started and initialized; the page's postMessage to each goes to its thread. */
async function startWorld() {
  const { scene, initFor } = buildPage();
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
  let stepWaiter = null;
  for (let w = 0; w < LOGIC_WORKERS; w++) {
    const thread = new Worker(new URL('../helpers/onSpawnedFieldsWorker.mjs', import.meta.url), {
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
  /** One frame: logic0's (it lists the spawns and despawns of the frame before), then logic1's. */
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
  /** The live Taggers in their list's order, each with the worker whose block holds it. */
  const blocks = () => {
    const list = Tagger._activeList;
    const count = list[0];
    const owner = new Map();
    for (let w = 0; w < LOGIC_WORKERS; w++) {
      const { start, end } = logicBlockRange(count, w, LOGIC_WORKERS);
      for (let k = start; k < end; k++) owner.set(list[1 + k], w);
    }
    return owner;
  };
  const stop = () => Promise.all(threads.map((t) => t.thread.terminate()));
  return { scene, frame, read, blocks, cmd, stop };
}

/**
 * What entity i's last tick read, checked against where its current life was set up: 'own' when it ticked on that
 * worker (it reads what its onSpawned wrote), else 'constructor' (that worker's object never ran an onSpawned: the
 * declared field's initial value, undefined for the other) or 'past' (that worker set up an earlier life of the slot:
 * that life's values). The component column reads the current life's everywhere.
 */
function readTick(world, i, label) {
  const s = world.read(i);
  assert.ok(s.ticks > 0, `${label}: ${i} ticked`);
  assert.equal(s.column, columnOf(i, s.life), `${label}: ${i}'s component column is the same on every worker`);
  if (s.tickedBy === s.spawnedBy) {
    assert.equal(s.field, fieldOf(i, s.life), `${label}: ${i} ticked where it was set up reads its declared field`);
    assert.equal(s.late, lateOf(i, s.life), `${label}: and the field onSpawned first wrote`);
    return { ...s, read: 'own' };
  }
  if (s.field === -1) {
    assert.equal(s.late, -1, `${label}: ${i} on logic${s.tickedBy}, set up on logic${s.spawnedBy}: undefined, not ${s.late}`);
    return { ...s, read: 'constructor' };
  }
  const pastLife = Math.floor(s.field / 1000);
  assert.ok(pastLife >= 1 && pastLife < s.life, `${label}: ${i} on logic${s.tickedBy} read ${s.field}: a past life's value`);
  assert.equal(s.field, fieldOf(i, pastLife), `${label}: ${i}'s declared field from life ${pastLife}`);
  assert.equal(s.late, lateOf(i, pastLife), `${label}: and its other field from the same life`);
  return { ...s, read: 'past' };
}

/** Every live Tagger's read, by index, each ticked by the worker whose block holds it. */
function readAll(world, label) {
  const owner = world.blocks();
  const out = new Map();
  for (const [i, w] of owner) {
    const s = readTick(world, i, label);
    assert.equal(s.tickedBy, w, `${label}: ${i} ticked by the worker whose block of the list holds it`);
    out.set(i, s);
  }
  return out;
}

const reads = (m, kind) => [...m.values()].filter((s) => s.read === kind).length;

test('N-471: a plain field onSpawned writes is on that worker\'s object only, at the start and in play; a column is on every worker', { concurrency: false }, async () => {
  const world = await startWorld();
  try {
    // Before the first frame: create()'s spawns. Unpinned ones go to logic0 by the ring, the pinned Spawner to logic1.
    const { scene } = world;
    scene._spawnBatchOpen = true;
    for (let k = 0; k < 4; k++) scene._spawnFromPage(Tagger, { x: 10 * k, y: 0 });
    const spawner = scene._spawnFromPage(Spawner, { x: 0, y: 0 });
    scene._spawnBatchOpen = false;
    await scene._flushCreateSpawns();
    await world.frame();

    const start = readAll(world, 'start');
    assert.equal(start.size, 4);
    for (const s of start.values()) assert.equal(s.spawnedBy, 0, 'the start\'s unpinned spawns are set up on logic0');
    assert.equal(reads(start, 'own'), 2, 'the start: logic0\'s half of the list reads its fields');
    assert.equal(reads(start, 'constructor'), 2, 'logic1\'s half never sees what onSpawned wrote');
    // A pinned class is set up on its worker and ticked there: its plain fields hold.
    const p = world.read(spawner);
    assert.deepEqual([p.spawnedBy, p.tickedBy, p.field], [1, 1, fieldOf(spawner, 1)], 'pinned: onSpawned and tick on logic1');

    // During play: the page spawns one (by the ring: logic0 sets it up) and the pinned Spawner one from its tick (set
    // up on logic1). The list grows from 4 to 6 and the blocks' border moves.
    const fromPage = scene._spawnFromPage(Tagger, { x: 50, y: 0 });
    Atomics.store(world.cmd, 0, 1);
    await world.frame(); // logic0 sets up the page's spawn and lists it; logic1's Spawner spawns its Tagger
    await world.frame(); // logic0 lists logic1's spawn
    await world.frame();
    const play = readAll(world, 'play');
    assert.equal(play.size, 6);
    assert.equal(play.get(fromPage).spawnedBy, 0, 'a page spawn during play is set up on logic0');
    const fromTick = [...play.values()].find((s) => s.spawnedBy === 1);
    assert.ok(fromTick, 'one Tagger set up on logic1, spawned in its tick');
    const moved = [...start.keys()].filter((i) => play.get(i).tickedBy !== start.get(i).tickedBy);
    assert.ok(moved.length > 0, 'a start entity changed worker when the list grew');
    assert.ok(moved.some((i) => play.get(i).read !== start.get(i).read), 'and what its tick reads changed with it');
    assert.ok(reads(play, 'constructor') >= 2, 'in play too, ticks on the other worker read no field');

    // A despawn moves the border back: an entity that returns to a worker reads that worker's object as it left it.
    const live = [...play.keys()];
    scene._despawnFromPage(live[0]);
    await world.frame();
    await world.frame();
    const afterDespawn = readAll(world, 'after a despawn');
    assert.equal(afterDespawn.size, 5);

    // The slot's next life: one logic0 set up and ticks is despawned, and logic1's Spawner spawns the next Tagger,
    // which takes that slot (the free list's top). logic0 ticks it with its object of the slot's first life.
    const reused = [...afterDespawn.values()].find((s) => s.read === 'own' && s.spawnedBy === 0 && s.tickedBy === 0);
    const slot = [...afterDespawn.keys()].find((i) => afterDespawn.get(i) === reused);
    scene._despawnFromPage(slot);
    await world.frame();
    Atomics.store(world.cmd, 0, 1);
    await world.frame();
    await world.frame();
    await world.frame();
    const nextLife = readAll(world, 'next life');
    const s = nextLife.get(slot);
    assert.ok(s, 'the spawn took the despawned slot');
    assert.deepEqual([s.life, s.spawnedBy, s.tickedBy, s.read], [2, 1, 0, 'past'], 'logic0 reads the slot\'s last life\'s fields');
  } finally {
    await world.stop();
  }
});

// The physics host: the physics worker's entry (physicsWorker.js) starts it. It speaks Weed's protocol (init/start/…)
// and calls weedjsPost.js's step in-process (no nested Atomics). Box2D's pthreads never load it: they run the glue alone.
// It binds the engine's blocks with the engine's own layouts (the components' columns, the joint, fixture and chain pools,
// LiquidFun's buffers, the frame clock and totals), each imported from a module that imports nothing heavy.

import * as Box2dCommandRing from './box2dCommandRing.js';
import * as Box2dContactRing from './box2dContactRing.js';
import * as Box2dContactHitRing from './box2dContactHitRing.js';
import * as Box2dJointBreakRing from './box2dJointBreakRing.js';
import * as Box2dMovedBodies from './box2dMovedBodies.js';
import * as Box2dQueryAabb from './box2dQueryAabb.js';
import * as Box2dOverlapCircle from './box2dOverlapCircle.js';
import * as Box2dRayCast from './box2dRayCast.js';
import * as Box2dCastRayAll from './box2dCastRayAll.js';
import * as LiquidFunQuery from './liquidFunQuery.js';
import * as LiquidFunExtract from './liquidFunExtract.js';
import * as LiquidFunUserDataList from './liquidFunUserDataList.js';
import * as Box2dQueryRing from './box2dQueryRingCore.js';
import { setWakeService } from './box2dSyncSlot.js';
import { PHYSICS_STATS } from './box2dConstants.js';
import { PHYSICS_SIM_DEFAULTS, stepSpinPays, validatePhysicsConfig } from './physicsConfig.js';
import { createWeedjsPost } from './weedjsPost.js';
import { WAIT_METER } from '../util/waitMeter.js';
import { TIME_ORIGIN, bindFrameClock, stampStep } from '../util/frameClock.js';
import { FRAME_GAP, newFrameGap, noteFrameGap, poseTimeOf } from '../util/poseSlots.js';
import { addFrame, bindFrameTotals } from '../util/frameTotals.js';
import { sanitizeTimeScale } from '../core/timeScale.js';
import { delayTo, nextFixedDeadline } from '../util/fixedRate.js';
import { laySchema, schemaEntry } from '../util/schemaLayout.js';
import { TRANSFORM_COLUMNS, bindLinkRegion } from '../components/transformLayout.js';
import { RIGID_BODY_COLUMNS } from '../components/rigidBodyLayout.js';
import { COLLIDER_COLUMNS } from '../components/colliderLayout.js';
import { layJoints } from '../core/jointLayout.js';
import { layColliderFixtures } from '../core/colliderFixtureLayout.js';
import { layChainPoints } from '../core/chainPointsLayout.js';
import { bindLiquidFunRender } from '../render/liquidFunRender.js';
import { bindLiquidFunGroups } from '../util/liquidFunGroups.js';

/** A component's columns in `buffer` from `byte`, laid out as Component.initializeArrays lays them (laySchema). */
function bindColumns(buffer, count, columns, byte) {
  var views = {};
  laySchema(columns, schemaEntry, count, byte | 0, buffer, function (name, view) {
    views[name] = view;
  });
  return views;
}

/**
 * The component blocks physics reads, where the scene laid them (componentData, each at its componentDataByte):
 * Transform's columns, its parent column at the scene's entity id width (16 or 32), and its link region after them;
 * RigidBody's and Collider's columns. The layouts are the components' own (transformLayout.js, rigidBodyLayout.js,
 * colliderLayout.js).
 * @param {{ Transform: ArrayBufferLike, RigidBody: ArrayBufferLike, Collider: ArrayBufferLike }} componentData
 * @param {{ Transform?: number, RigidBody?: number, Collider?: number }} componentByte
 * @param {number} count the scene's entities
 * @param {number} entityIdWidth 16 or 32
 */
export function bindPhysicsComponents(componentData, componentByte, count, entityIdWidth) {
  var transformColumns = entityIdWidth === 32
    ? Object.assign({}, TRANSFORM_COLUMNS, { parent: { type: Uint32Array, entityId: true } })
    : TRANSFORM_COLUMNS;
  var transformByte = componentByte.Transform | 0;
  return {
    transform: bindColumns(componentData.Transform, count, transformColumns, transformByte),
    transformLinks: bindLinkRegion(
      componentData.Transform,
      count,
      transformByte,
      laySchema(transformColumns, schemaEntry, count, 0, null, null),
    ),
    rigidBody: bindColumns(componentData.RigidBody, count, RIGID_BODY_COLUMNS, componentByte.RigidBody | 0),
    collider: bindColumns(componentData.Collider, count, COLLIDER_COLUMNS, componentByte.Collider | 0),
  };
}

/**
 * Starts the host: its message handler at once, Box2D's module when the glue's factory comes.
 * @param {Promise<Function>} box2dFactory the glue's default export (createBox2dModule)
 * @param {object} Module the module's settings so far (the single-file bundle's instantiateWasm); the host adds its
 *   memory, its abort handler and the step's hooks, and the factory fills it
 * @param {Array} entryMarks the entry's load marks ([name, ms, …])
 * @param {object} [bridge] the bridge to Box2D, createWeedjsPost(Module) unless a test hands its own
 */
export function startPhysicsHost(box2dFactory, Module, entryMarks, bridge) {
  // The query kinds woken between steps (review N-24), by name.
  var QUERY_KINDS = {
    Box2dQueryAabb: Box2dQueryAabb,
    Box2dOverlapCircle: Box2dOverlapCircle,
    Box2dRayCast: Box2dRayCast,
    Box2dCastRayAll: Box2dCastRayAll,
    LiquidFunQuery: LiquidFunQuery,
    LiquidFunExtract: LiquidFunExtract,
  };
  // The bridge to Box2D (weedjsPost.js), its entries called through it (a test hands a bridge of its own).
  var post = bridge || createWeedjsPost(Module);

  // SST-15: the prime before the start ('prime'): the spawned world's bodies and, with final, its contacts (weedjsPost.js
  // weedjsPrime). N-318: once, after the spawns. SST-18 primed every millisecond while logic0 spawned, reading spawns
  // while they were written, and a scene's two runs no longer matched (the lockstep gate's balls and liquidfun).
  function primeOnce(final) {
    if (state.box2dReady && !state.box2dAborted) {
      post.weedjsPrime(final === true);
    }
  }
  // SST-0 / SST-12: this worker's load marks, on the clock every thread shares: posted with the engine block's answer
  // and with the ready message. The entry starts the list (the worker's origin, its own marks).
  var loadMarks = entryMarks.concat('host started', TIME_ORIGIN + performance.now());
  function loadMark(name) {
    loadMarks.push(name, TIME_ORIGIN + performance.now());
  }
  function takeLoadMarks() {
    var out = loadMarks;
    loadMarks = [];
    return out;
  }

  // Defaults and the validator: physicsConfig.js (N-15).
  var PHYSICS_DEFAULTS = PHYSICS_SIM_DEFAULTS;

  // The stats slots (box2dConstants.js: CR-20). The host writes FPS, STEP_MS, MSG_MS,
  // WAIT_MS and IDLE_MS (E-01: it is not an AbstractWorker) and QUERY_WAKE_MS (E-56).
  var PS = PHYSICS_STATS;

  // M4: blocked-on-sibling ms inside the step: the query bursts waiting for the next logic query add to this thread's
  // meter (src/util/waitMeter.js WAIT_METER); the step resets it.

  // E-24: the frame's start and end (ms since the epoch) for stampStep (frameClock.js), in a typed array (N-158).
  var stampTimes = new Float64Array(2);

  var state = {
    config: {},
    customWorkerThreads: 0,
    settings: null,
    sleepingEnabled: true,
    globalEntityCount: 0,
    stats: null,
    frameRateData: null,
    clockScale: null,
    frameRateIndex: -1,
    frameRateStride: 1,
    // Phase 4: the engine block malloc'd in Box2D's memory (its raw pointer), 0 without one.
    engineBlockRaw: 0,
    // DX-ONEPATH decision 1: the sun frames' pool, a block of its own asked once the atlas is in (its raw pointer).
    keyedSunPoolRaw: 0,
    // DX-ONEPATH decision 2: the emit's texture tables, a block of their own asked once the atlas is in (its raw pointer).
    emitTexturesRaw: 0,
    // N-719: the opaque pass's frame tables, likewise (its raw pointer).
    opaqueTablesRaw: 0,
    // E-24: the frame clock (bindFrameClock) and this worker's slot in it, stamped each frame (stampStep).
    frameClock: null,
    fcSlot: -1,
    // Running totals of every step, on the frame clock's slot (frameTotals.js addFrame).
    frameTotals: null,
    commandSab: null,
    queryAabbSab: null,
    overlapCircleSab: null,
    rayCastSab: null,
    castRayAllSab: null,
    liquidFunQuerySab: null,
    liquidFunExtractSab: null,
    liquidFunUserDataListSab: null,
    contactSab: null,
    movedSab: null,
    hitSab: null,
    jointBreakSab: null,
    // DX-QUERYHOOK: every logic worker's ring of the queries answered a frame later (null when no type asks).
    queryRingSab: null,
    bodySyncViews: null,
    transform: null,
    // DX-PARENT: Transform's link region (bindPhysicsComponents) and its parent column's id width.
    transformLinks: null,
    transformIdWidth: 16,
    rigidBody: null,
    collider: null,
    jointsEnabled: false,
    maxJoints: 0,
    jointViews: null,
    fixturesEnabled: false,
    maxFixtures: 0,
    fixtureViews: null,
    chainsEnabled: false,
    maxChainPoints: 0,
    chainViews: null,
    box2dReady: false,
    isPaused: true,
    lastFrameTime: 0,
    // N-264: the last frame's own time a step (its waits left out), for the next frame's catch-up (NaN: none yet).
    ownStepMs: NaN,
    // N-701: the gap between two frames on the vsync (poseSlots.js newFrameGap: smoothed, and half of it), for the
    // commands' frame marks.
    markGap: newFrameGap(),
    frameNumber: 0,
    currentFPS: 0,
    messageTimeThisFrame: 0,
    noLimitFPS: false,
    fixedFps: 0,
    // N-128: the fixed-rate loop's next deadline (performance.now() ms; NaN: none since the last start or pause).
    fixedNextAt: NaN,
    posePublish: null,
    workerPorts: new Map(),
    timeoutId: 0,
    // The pending requestAnimationFrame: a pause cancels it (clearSchedulers).
    rafId: 0,
    collectDetailedStats: false,
    // Box2D aborted (out of memory, first of all): the error is on screen and the module is dead.
    box2dAborted: false,
  };

  function reportReady() {
    loadMark('ready');
    self.postMessage({ msg: 'workerReady', worker: 'PhysicsHost', loadMarks: takeLoadMarks() });
  }

  // Box2D's memory, made here and handed to the glue (Module.wasmMemory), sized once from this worker's name
  // ('physics pages=N', physics.wasmMemoryMB x 16; 8192 pages without one), initial = maximum: it never grows. Every
  // Weed worker binds views onto it once, at boot, and a growth would put new allocations in pages those views do not
  // cover. When Box2D runs out, its attempt to grow fails and ends in abort("OOM") (ABORTING_MALLOC).
  function box2dMemoryPagesOf(workerName) {
    var match = /(?:^|\s)pages=(\d+)(?:\s|$)/.exec(workerName || '');
    return match ? +match[1] : 8192;
  }
  function createBox2dMemory(workerName) {
    var pages = box2dMemoryPagesOf(workerName);
    if (!(pages >= 256 && pages <= 32768)) {
      throw new Error('memory: ' + pages + ' pages is outside 256..32768 (physics.wasmMemoryMB 16..2048)');
    }
    try {
      return new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
    } catch (e) {
      throw new Error('Box2D could not reserve ' + pages / 16 + ' MB (physics.wasmMemoryMB): ' + (e && e.message ? e.message : e));
    }
  }
  // A glue built without -sIMPORTED_MEMORY makes its own memory, which can grow, and the other workers' views would
  // not see what Box2D allocates after a growth. The host refuses to start instead.
  function box2dMemoryMismatch(workerName, heapBytes) {
    var wantedBytes = box2dMemoryPagesOf(workerName) * 65536;
    if (heapBytes === wantedBytes) return '';
    return (
      'Box2D memory is ' + heapBytes / 1048576 + ' MB but the scene asked for ' + wantedBytes / 1048576 +
      ' MB. Rebuild box2dWasm.js with weedjs\\build_for_weed.bat: the glue must take the memory it is given (-sIMPORTED_MEMORY).'
    );
  }

  function reportError(title, err) {
    self.postMessage({
      msg: 'error',
      title: title,
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack,
      when: Date.now(),
    });
  }

  // The text the scene shows when Box2D aborts. "OOM" is the glue's abort when Box2D's memory is
  // full; the memory never grows, so name the key that sizes it, with the value the scene set: the
  // worker's name carries it ('mb=M'), since Phase 4 grows the memory by the engine's block (pages=N
  // is then more than M MB).
  function box2dAbortMessage(what, heapBytes, workerName) {
    if (String(what) === 'OOM') {
      var heapMB = Math.round(heapBytes / 1048576);
      var match = /(?:^|\s)mb=(\d+)(?:\s|$)/.exec(workerName || '');
      var setMB = match ? +match[1] : heapMB;
      return (
        'Box2D ran out of memory: physics.wasmMemoryMB is ' + setMB + ' MB' +
        (heapMB > setMB ? ' (' + heapMB + ' MB with the engine\'s block in the same memory)' : '') +
        '. Raise physics.wasmMemoryMB in the scene config; the memory panel shows the Box2D peak.'
      );
    }
    return 'Box2D aborted: ' + what;
  }

  // An abort (out of memory, first of all) stops physics with the scene's fatal error. Set at load,
  // before the first pthread_create: Emscripten hands a helper thread the main thread's onAbort when
  // the helper starts, so a helper's abort is proxied here too (and the crash wakes this thread out
  // of its wait). Nothing here calls into Box2D: the abort may come from inside malloc.
  Module.onAbort = function (what) {
    if (state.box2dAborted) return;
    state.box2dAborted = true;
    state.isPaused = true;
    clearSchedulers();
    var heapBytes = Module.HEAPF32 ? Module.HEAPF32.buffer.byteLength : 0;
    reportError('Box2D stopped', new Error(box2dAbortMessage(what, heapBytes, typeof self !== 'undefined' ? self.name : '')));
  };

  function writeFPS() {
    if (state.frameRateData && state.frameRateIndex >= 0) {
      var base = state.frameRateIndex * state.frameRateStride;
      state.frameRateData[base] = state.currentFPS;
      if (state.frameRateStride > 1) {
        state.frameRateData[base + 1] = state.frameNumber;
      }
    }
    if (state.stats) {
      state.stats[PS.FPS] = state.currentFPS;
      if (state.collectDetailedStats) {
        state.stats[PS.MSG_MS] = state.messageTimeThisFrame;
      }
    }
  }

  function fanoutBox2dReady(ready) {
    self.postMessage({
      msg: 'box2dReady',
      sab: ready.sab,
      bodyCapacity: ready.bodyCapacity,
      channelOffsets: ready.channelOffsets,
      sleepingByteOffset: ready.sleepingByteOffset,
      bornVelocityByteOffset: ready.bornVelocityByteOffset,
      columnWriters: ready.columnWriters,
      commandSab: state.commandSab,
      queryAabbSab: state.queryAabbSab,
      overlapCircleSab: state.overlapCircleSab,
      rayCastSab: state.rayCastSab,
      castRayAllSab: state.castRayAllSab,
      liquidFunQuerySab: state.liquidFunQuerySab,
      liquidFunExtractSab: state.liquidFunExtractSab,
      liquidFunUserDataListSab: state.liquidFunUserDataListSab,
      contactSab: state.contactSab,
      movedSab: state.movedSab,
      hitSab: state.hitSab,
      jointBreakSab: state.jointBreakSab,
      queryRingSab: state.queryRingSab,
      eventHeaderBaseIndex: ready.eventHeaderBaseIndex,
      contactBeginBaseIndex: ready.contactBeginBaseIndex,
      contactEndBaseIndex: ready.contactEndBaseIndex,
      sensorBeginBaseIndex: ready.sensorBeginBaseIndex,
      sensorEndBaseIndex: ready.sensorEndBaseIndex,
      contactEventCapacity: ready.contactEventCapacity,
      sensorEventCapacity: ready.sensorEventCapacity,
      contactPairIntStride: ready.contactPairIntStride || 2,
      eventHeaderIntCount: ready.eventHeaderIntCount || 11,
      liquidFunHeap: ready.liquidFunHeap || null,
    });
  }

  // A joint is an index into the Joint component's 16-bit lists (activeIndices, 0xffff for none: jointLayout.js).
  var JOINT_INDEX_LIMIT = 65535;

  /**
   * N-253, N-310: why Box2D cannot hold the scene, or '' when it can. Box2D keeps a body slot per entity, physics or
   * not (the pose, sleeping and moved buffers are indexed by entity), so the scene's whole entity count must fit
   * maxBodySlots (wasm_wrapper.c get_max_body_slots: 1 048 575, the engine's ceiling at 32-bit ids). Its tables are
   * sized for the scene at bind_game_buffers, joints from physics.maxJoints.
   */
  function physicsCapacityError(entityCount, maxBodySlots, maxJoints) {
    if (entityCount > maxBodySlots) {
      return (
        'Physics: the scene has ' + entityCount + ' entities, and Box2D holds ' + maxBodySlots +
        " at most (a body slot per entity, with a RigidBody or not). Lower the scene's entity pools."
      );
    }
    if (maxJoints > JOINT_INDEX_LIMIT) {
      return (
        'Physics: physics.maxJoints is ' + maxJoints + ', and ' + JOINT_INDEX_LIMIT +
        " is the most (the Joint pool's lists hold 16-bit indices)."
      );
    }
    return '';
  }

  /**
   * N-476: the joint break ring's room (events a logic worker can be behind on): every joint of the scene breaking in
   * one frame, and at least the ring's default (1 024). The glue passed 256 joint events a step, so 1 024 over a frame's
   * 4 steps; it now passes a step's events whole, and a pool past 1 024 breaking at once overran the ring, so logic heard
   * none of those breaks.
   */
  function jointBreakRingCapacity(maxJoints) {
    var defaultCapacity = Box2dJointBreakRing.BOX2D_JOINT_BREAK_DEFAULT_CAPACITY;
    return maxJoints > defaultCapacity ? maxJoints | 0 : defaultCapacity;
  }

  function bootWorld() {
    var entityCount = state.globalEntityCount | 0;
    var capacityError = physicsCapacityError(
      entityCount,
      Module._get_max_body_slots(),
      state.jointsEnabled ? state.maxJoints | 0 : 0,
    );
    if (capacityError) throw new Error(capacityError);
    var maxBodies = entityCount;

    state.commandSab = Box2dCommandRing.createCommandRingSab(
      state.settings.commandRingCapacity,
    );
    Box2dCommandRing.bindCommandRing(state.commandSab);
    state.queryAabbSab = Box2dQueryAabb.createQueryAabbSab();
    Box2dQueryAabb.bindQueryAabbSab(state.queryAabbSab);
    state.overlapCircleSab = Box2dOverlapCircle.createOverlapCircleSab();
    Box2dOverlapCircle.bindOverlapCircleSab(state.overlapCircleSab);
    state.rayCastSab = Box2dRayCast.createRayCastSab();
    Box2dRayCast.bindRayCastSab(state.rayCastSab);
    state.castRayAllSab = Box2dCastRayAll.createCastRayAllSab();
    Box2dCastRayAll.bindCastRayAllSab(state.castRayAllSab);
    state.liquidFunQuerySab = LiquidFunQuery.createLiquidFunQuerySab();
    LiquidFunQuery.bindLiquidFunQuerySab(state.liquidFunQuerySab);
    state.liquidFunExtractSab = LiquidFunExtract.createLiquidFunExtractSab();
    LiquidFunExtract.bindLiquidFunExtractSab(state.liquidFunExtractSab);
    state.liquidFunUserDataListSab = LiquidFunUserDataList.createLiquidFunUserDataListSab();
    LiquidFunUserDataList.bindLiquidFunUserDataListSab(state.liquidFunUserDataListSab);
    state.contactSab = Box2dContactRing.createContactRingSab(
      state.settings.contactRingCapacity,
    );
    state.movedSab = Box2dMovedBodies.createMovedBodiesSab(entityCount);
    Box2dMovedBodies.bindMovedBodies(state.movedSab);
    state.hitSab = Box2dContactHitRing.createContactHitRingSab(
      state.settings.contactRingCapacity,
    );
    state.jointBreakSab = Box2dJointBreakRing.createJointBreakRingSab(
      jointBreakRingCapacity(state.jointsEnabled ? state.maxJoints | 0 : 0),
    );
    // DX-QUERYHOOK: a ring a logic worker, physics.queryRingCapacity requests a frame each (0: none, no buffer).
    state.queryRingSab = Box2dQueryRing.createQueryRingSab(
      (state.config.logic && state.config.logic.numberOfLogicWorkers) || 1,
      state.settings.queryRingCapacity | 0,
    );
    Box2dQueryRing.bindQueryRingSab(state.queryRingSab, -1);

    var s = state.settings;
    var T = state.transform;
    var R = state.rigidBody;
    var C = state.collider;
    var initPayload = {
      type: 'WEEDJS_INIT',
      gravityX: s.gravity.x,
      gravityY: s.gravity.y,
      lengthUnitsPerMeter: s.lengthUnitsPerMeter,
      contactHertz: s.contactHertz,
      contactDampingRatio: s.contactDampingRatio,
      contactSpeed: s.contactSpeed,
      maximumLinearSpeed: s.maximumLinearSpeed,
      numberOfPhysicsWorkers: s.numberOfPhysicsWorkers,
      // E-298: with physics.stepSpin 'auto', the pool spins through a step only where each engine thread has a logical
      // CPU: the spatial and logic workers, the renderer, misc and pre-render workers, the lighting worker where the
      // scene runs one (lightingWorkerRule.js: shadows or walls), the game's custom workers (DX-CUSTOMWORKER), and Box2D's
      // threads (this one and its pool). True or false forces it (E-426).
      stepSpin: s.stepSpin === true || s.stepSpin === false
        ? s.stepSpin
        : stepSpinPays(
          (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) | 0,
          ((state.config.spatial && state.config.spatial.numberOfSpatialWorkers) || 1) +
            ((state.config.logic && state.config.logic.numberOfLogicWorkers) || 1) + 3 + (s.numberOfPhysicsWorkers | 0) +
            (state.config.lighting && (state.config.lighting.shadows === true || state.config.lighting.walls === true) ? 1 : 0) +
            (state.customWorkerThreads | 0),
        ),
      // E-322: Box2D's awake bodies back in body id order every this many steps (0: never).
      awakeReorderInterval: s.awakeReorderInterval,
      // E-353: Box2D writes RigidBody.speed with the velocities (a registered type sets deriveSpeed).
      deriveSpeed: (state.config.physics || {}).deriveSpeed === true,
      maxBodies: maxBodies,
      entityCount: entityCount,
      subSteps: s.subStepCount,
      sleeping: state.sleepingEnabled !== false,
      worldWidth: state.config.worldWidth | 0,
      worldHeight: state.config.worldHeight | 0,
      commandSab: state.commandSab,
      queryAabbSab: state.queryAabbSab,
      overlapCircleSab: state.overlapCircleSab,
      rayCastSab: state.rayCastSab,
      castRayAllSab: state.castRayAllSab,
      liquidFunQuerySab: state.liquidFunQuerySab,
      liquidFunExtractSab: state.liquidFunExtractSab,
      liquidFunUserDataListSab: state.liquidFunUserDataListSab,
      contactSab: state.contactSab,
      movedSab: state.movedSab,
      hitSab: state.hitSab,
      jointBreakSab: state.jointBreakSab,
      hitEventThreshold: s.hitEventThreshold,
      publishContactRing: (state.config.physics || {}).publishContactRing !== false,
      liquidFun: s.liquidFun,
      stats: state.stats,
      collectDetailedStats: !!state.collectDetailedStats,
      posePublish: state.posePublish
        ? {
          // The ring's slots (src/util/poseSlots.js) and each one's byte.
          data: state.posePublish.data,
          dataByte: state.posePublish.dataByte,
          sync: state.posePublish.sync,
          latency: state.posePublish.latency || null,
          capacity: state.posePublish.capacity | 0,
        }
        : null,
      bodySync: state.bodySyncViews,
      // DX-PARENT: the link columns weedjsPost's kinematic children's drive reads (N-711: logic composes the trees).
      links: state.transformLinks
        ? {
          words: state.transformLinks.words,
          parent: T.parent,
          parentWidth: state.transformIdWidth,
          localX: T.localX,
          localY: T.localY,
          localRotation: T.localRotation,
          z: T.z,
          localZ: T.localZ,
          parentLife: state.transformLinks.parentLife,
          life: state.transformLinks.life,
          list: state.transformLinks.list,
          orphans: state.transformLinks.orphans,
          // E-695: logic's capture marks, which physics sets for the bodies it moved.
          moved: state.transformLinks.moved,
          turned: state.transformLinks.turned,
        }
        : null,
      views: {
        entityActive: T.active,
        rbActive: R.active,
        rbStatic: R.static,
        rbKinematic: R.kinematic,
        ax: R.ax,
        ay: R.ay,
        px: R.px,
        py: R.py,
        pRotation: R.pRotation,
        angularAccel: R.angularAccel,
        mass: R.mass,
        inertia: R.inertia,
        linearDamping: R.linearDamping,
        angularDamping: R.angularDamping,
        fixedRotation: R.fixedRotation,
        sleepThreshold: R.sleepThreshold,
        colActive: C.active,
        offsetX: C.offsetX,
        offsetY: C.offsetY,
        shapeType: C.shapeType,
        radius: C.radius,
        width: C.width,
        height: C.height,
        isTrigger: C.isTrigger,
        collisionLayer: C.collisionLayer,
        collisionMask: C.collisionMask,
        collisionGroupIndex: C.collisionGroupIndex,
        friction: C.friction,
        restitution: C.restitution,
        enableHitEvents: C.enableHitEvents,
        polyCount: C.polyCount,
        polyVertexX: C.polyVertexX,
        polyVertexY: C.polyVertexY,
        fixtureCount: C.fixtureCount || null,
      },
    };

    if (state.jointsEnabled && state.jointViews) {
      initPayload.maxJoints = state.maxJoints;
      initPayload.entityIdWidth = state.entityIdWidth || 16;
      initPayload.jointViews = state.jointViews;
    }

    if (state.chainsEnabled && state.chainViews) {
      initPayload.maxChainPoints = state.maxChainPoints;
      initPayload.chainViews = state.chainViews;
    }

    if (state.fixturesEnabled && state.fixtureViews) {
      initPayload.maxFixturePoolSize = state.maxFixtures;
      initPayload.fixtureViews = state.fixtureViews;
    }

    if (state.liquidFun) {
      initPayload.liquidFunMaxCount = state.liquidFunMaxCount;
      initPayload.liquidFunViews = state.liquidFun;
    }

    if (state.liquidFunGroups) {
      initPayload.liquidFunGroupsViews = state.liquidFunGroups;
    }

    post.hooks.onReady = function (ready) {
      state.box2dReady = true;
      fanoutBox2dReady(ready);
      console.log(
        '[physics_host] Box2D READY + hot rebind + command ring',
        ready.bodyCapacity,
      );
    };

    post.hooks.onLiquidFunHeap = function (heap) {
      self.postMessage({ msg: 'liquidFunHeap', liquidFunHeap: heap || null });
    };

    post.hooks.onLiquidFunCleared = function () {
      self.postMessage({ msg: 'liquidFunCleared' });
    };

    post.weedjsHandleInit(initPayload);
  }

  function applyPhysicsConfig(partial) {
    state.config.physics = Object.assign(
      {},
      state.config.physics || {},
      partial || {},
    );
    state.settings = validatePhysicsConfig(
      state.settings,
      state.config.physics,
    );
    state.sleepingEnabled =
      state.config.physics.sleeping != null
        ? state.config.physics.sleeping
        : PHYSICS_DEFAULTS.sleeping;

    if (state.box2dReady) {
      post.weedjsApplyConfig({
        subSteps: state.settings.subStepCount,
        sleeping: state.sleepingEnabled !== false,
        hitEventThreshold: state.settings.hitEventThreshold,
        publishContactRing: (state.config.physics || {}).publishContactRing !== false,
        awakeReorderInterval: state.settings.awakeReorderInterval,
      });
    }
  }

  function initializeWorkerPorts(ports) {
    if (!ports) return;
    var keys = Object.keys(ports);
    for (var i = 0; i < keys.length; i++) {
      var name = keys[i];
      var port = ports[name];
      state.workerPorts.set(name, port);
      port.onmessage = function () {
        /* physics host: ports reserved for renderer link; no entity scripts */
      };
    }
  }

  function installSeededRng(data) {
    var seed = data.config && data.config.seed != null ? data.config.seed : Date.now();
    var workerId = data.workerName || 'physics';
    var sid = 5381;
    var s = String(workerId);
    for (var i = 0; i < s.length; i++) {
      sid = (((sid << 5) + sid) ^ s.charCodeAt(i)) >>> 0;
    }
    var z = ((seed >>> 0) + Math.imul(sid, 0x9e3779b9)) >>> 0;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    var t = (z ^ (z >>> 16)) >>> 0;
    self.rng = function () {
      t += 0x6d2b79f5;
      var r = Math.imul(t ^ (t >>> 15), 1 | t);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  function initializeFromWeedInit(data) {
    state.config = data.config || {};
    installSeededRng(data);
    state.globalEntityCount = data.globalEntityCount | 0;
    // DX-CUSTOMWORKER: the scene's custom worker copies, one thread each (E-298's count).
    state.customWorkerThreads = data.customWorkerThreads | 0;
    state.posePublish = data.posePublish || null;
    state.collectDetailedStats = !!(state.config.debug && state.config.debug.collectDetailedStats);
    if (!(state.config.debug && state.config.debug.verboseWorkers) && typeof console !== 'undefined') {
      console.log = function () {};
    }

    if (data.buffers && data.buffers.physicsStats) {
      state.stats = new Float32Array(data.buffers.physicsStats);
    }
    if (data.buffers && data.buffers.frameRateData) {
      state.frameRateData = new Float32Array(data.buffers.frameRateData);
    }
    if (data.buffers && data.buffers.clockData) {
      state.clockScale = new Float32Array(data.buffers.clockData);
    }
    if (data.buffers && data.buffers.frameClock && (data.frameClockSlot | 0) === data.frameClockSlot) {
      state.frameClock = bindFrameClock(data.buffers.frameClock);
      state.fcSlot = data.frameClockSlot | 0;
      if (data.buffers.frameTotals) state.frameTotals = bindFrameTotals(data.buffers.frameTotals);
    }
    if (data.frameRateIndex !== undefined) {
      state.frameRateIndex = data.frameRateIndex | 0;
    }
    if (data.frameRateStride !== undefined) {
      state.frameRateStride = data.frameRateStride | 0 || 1;
    }

    var physCfg = state.config.physics || {};
    var fixedFps = Number(physCfg.fixedFps);
    if (fixedFps > 0) {
      state.fixedFps = fixedFps;
      state.noLimitFPS = false;
    } else if (physCfg.noLimitFPS === true) {
      state.noLimitFPS = true;
    }

    var buffers = data.buffers || {};
    var componentData = buffers.componentData || {};
    if (!componentData.Transform || !componentData.RigidBody || !componentData.Collider) {
      throw new Error('[physics_host] init missing Transform/RigidBody/Collider buffers');
    }

    // Each block's byte in its buffer: a region of the render-queue memory (Phase 4: Box2D's block), else 0.
    var componentByte = buffers.componentDataByte || {};
    // The scene's entity id width (resolveEntityIdWidth: the scene writes the one it chose back into its config).
    var idWidthRaw = state.config.entityIdWidth;
    state.transformIdWidth = idWidthRaw === 32 || idWidthRaw === '32'
      ? 32
      : idWidthRaw === 16 || idWidthRaw === '16' ? 16 : state.globalEntityCount > 65535 ? 32 : 16;
    var components = bindPhysicsComponents(componentData, componentByte, state.globalEntityCount, state.transformIdWidth);
    state.transform = components.transform;
    state.transformLinks = components.transformLinks;
    state.rigidBody = components.rigidBody;
    state.collider = components.collider;

    var lfMax = data.liquidFunMaxCount | 0;
    if (!lfMax && data.config && data.config.physics && data.config.physics.liquidFun) {
      lfMax = data.config.physics.liquidFun.maxCount | 0;
    }
    if (buffers.liquidFunRender && lfMax > 0) {
      state.liquidFun = bindLiquidFunRender(buffers.liquidFunRender, lfMax, buffers.liquidFunRenderByte | 0);
      state.liquidFunMaxCount = lfMax;
    }
    if (buffers.liquidFunGroups) {
      state.liquidFunGroups = bindLiquidFunGroups(buffers.liquidFunGroups);
    }

    if (buffers.bodyDirtyFlags && buffers.bodyDirtyWords && buffers.bodyGeneration) {
      state.bodySyncViews = {
        dirtyFlags: new Int32Array(buffers.bodyDirtyFlags),
        dirtyWords: new Int32Array(buffers.bodyDirtyWords),
        generation: new Int32Array(buffers.bodyGeneration),
        epoch: buffers.bodyGenEpoch ? new Int32Array(buffers.bodyGenEpoch) : null,
      };
    } else {
      state.bodySyncViews = null;
    }

    if (data.joints && data.joints.enabled) {
      state.jointsEnabled = true;
      state.maxJoints = data.joints.maxJoints | 0;
      state.entityIdWidth = data.joints.entityIdWidth | 0 || 16;
      // The pool's views (jointLayout.js; its per-entity heads are not physics').
      state.jointViews = {};
      layJoints(state.jointViews, data.joints.data, state.maxJoints, 0, state.entityIdWidth === 32);
    }

    if (data.fixtures && data.fixtures.enabled) {
      state.fixturesEnabled = true;
      state.maxFixtures = data.fixtures.maxFixturePoolSize | 0;
      state.fixtureViews = {};
      layColliderFixtures(
        state.fixtureViews,
        data.fixtures.data,
        state.maxFixtures,
        data.fixtures.entityCount | 0,
        (data.fixtures.entityIdWidth | 0 || state.entityIdWidth || 16) === 32 ? 4 : 2,
        data.fixtures.dataByte | 0,
      );
    }

    if (data.chains && data.chains.enabled && data.chains.data) {
      state.chainsEnabled = true;
      state.maxChainPoints = data.chains.maxChainPoints | 0;
      // The buffer's views (chainPointsLayout.js); physics reads xy, begin, count and loop.
      state.chainViews = {};
      layChainPoints(state.chainViews, data.chains.data, state.maxChainPoints, data.chains.entityCount | 0, data.chains.dataByte | 0);
    }

    initializeWorkerPorts(data.workerPorts);
    applyPhysicsConfig(physCfg);

    post.weedjsWhenModuleReady(function () {
      try {
        var heapBytes = Module.HEAPF32 ? Module.HEAPF32.buffer.byteLength : -1;
        var mismatch =
          heapBytes < 0 ? '' : box2dMemoryMismatch(typeof self !== 'undefined' ? self.name : '', heapBytes);
        if (mismatch) {
          console.error('[physics_host] ' + mismatch);
          reportError('Box2D memory size mismatch', new Error(mismatch));
          return;
        }
        bootWorld();
        reportReady();
      } catch (err) {
        console.error('[physics_host] boot failed', err);
        // After an abort the error on screen is onAbort's; this one only says "Aborted(OOM)".
        if (!state.box2dAborted) reportError('Physics host boot failed', err);
      }
    });
  }

  // Wake between steps for every sync query kind (review N-24). doStep answers
  // them once per frame; a request posted after that point would wait for the
  // next requestAnimationFrame, its logic worker blocked the whole time.
  var WAKE_KINDS = [
    'Box2dQueryAabb',
    'Box2dOverlapCircle',
    'Box2dRayCast',
    'Box2dCastRayAll',
    'LiquidFunQuery',
    'LiquidFunExtract',
  ];
  var wakeArmed = Object.create(null);
  var wakeDepth = 0;
  // Time spent answering in the wake since the last published frame, less the time its bursts spun waiting for the
  // caller's next request: that is a wait, as it is inside the step (the step zeroes the meter, so the wake's own
  // reading of it is the only place it can be taken out).
  var queryWakeMs = 0;

  function pumpQueryWake() {
    for (var k = 0; k < WAKE_KINDS.length; k++) armQueryWake(WAKE_KINDS[k]);
    armQueryRingWake();
  }

  // DX-QUERYHOOK: the logic workers' rings (box2dQueryRingCore.js), answered between steps: here, after each step (the
  // pump), and whenever a logic worker posts a frame's requests while physics waits for its next frame.
  var queryRingWakeArmed = false;

  function armQueryRingWake() {
    if (queryRingWakeArmed || !state.queryRingSab) return;
    var rings = Box2dQueryRing;
    // A bank posted since the last service is answered first; the wait is armed on what that service saw.
    for (var tries = 0; tries < 4; tries++) {
      if (rings.queryRingsPosted()) {
        // Mid-step, or Box2D not ready: the pump after the step comes back.
        if (state._inStep || !state.box2dReady) return;
        var t0 = performance.now();
        post.weedjsServiceQueryRings();
        queryWakeMs += performance.now() - t0;
      }
      if (rings.armQueryRingWake(onQueryRingPosted)) {
        queryRingWakeArmed = true;
        return;
      }
    }
  }

  function onQueryRingPosted() {
    queryRingWakeArmed = false;
    armQueryRingWake();
  }

  function armQueryWake(kind) {
    if (wakeArmed[kind]) return;
    var api = QUERY_KINDS[kind];
    if (!api || typeof api.armPendingWake !== 'function') return;
    wakeArmed[kind] = true;
    var armed = api.armPendingWake(function () {
      wakeArmed[kind] = false;
      // Not ready, or mid-step: the end-of-frame pump arms it again.
      if (state._inStep || !state.box2dReady) return;
      // A request that lands as the last one is answered fires the next arm
      // synchronously; past a few in a row, leave it to the pump.
      if (wakeDepth > 8) return;
      wakeDepth++;
      try {
        var t0 = performance.now();
        var waited0 = WAIT_METER.ms;
        setWakeService(true);
        try {
          post.weedjsServiceQueries();
        } finally {
          setWakeService(false);
        }
        var own = performance.now() - t0 - (WAIT_METER.ms - waited0);
        if (own > 0) queryWakeMs += own;
        armQueryWake(kind);
      } finally {
        wakeDepth--;
      }
    });
    if (!armed) wakeArmed[kind] = false;
  }

  /** The scene's time scale (clockData's first float, timeScale.js sanitizeTimeScale); 1 without a clock. */
  function readTimeScale() {
    var view = state.clockScale;
    return view ? sanitizeTimeScale(view[0]) : 1;
  }

  /** Longest step Box2D and LiquidFun stay stable with. */
  var MAX_STABLE_DT = 1 / 30;
  /** Most ordinary steps one frame may take; past that the frame is cut short. */
  var MAX_FRAME_STEPS = 4;
  var _frameSplit = { dt: 0, steps: 1 };
  /**
   * N-264: past this a step costs more than half the stable dt, so the steps that would catch a long frame up do not
   * fit in a frame either: the next frame comes as long, takes as many steps, and physics never gets back (on a
   * 2-core laptop Predator crowd 0.5 fell to 16 to 388 physics frames in 10 s, ~560 without the spiral). One step a
   * frame then: the world runs slower than the clock until a step is cheap again. Not in lockstep (fixedFps).
   */
  var CATCH_UP_STEP_MS = (1000 * MAX_STABLE_DT) / 2;

  /**
   * B7. A frame's scaled dt as equal steps no longer than MAX_STABLE_DT. It was
   * one step capped at 1/30 s, so Time.scale above 2 at 60 Hz ran at 2 and
   * fixedFps under 30 ran slow. Scale 3 at 60 Hz is 2 steps of 1/40 s; fixedFps
   * 20 is 2 of 1/40 s. Past MAX_FRAME_STEPS (a long hitch at scale 4) the steps
   * stay at MAX_STABLE_DT and the frame loses the rest, as the cap did. `ownStepMs`, the last frame's own time a
   * step: past CATCH_UP_STEP_MS one step (N-264).
   */
  function splitFrameDt(dt, ownStepMs) {
    var steps = Math.ceil(dt / MAX_STABLE_DT - 1e-9);
    if (!(steps >= 1)) steps = 1;
    if (steps > MAX_FRAME_STEPS) steps = MAX_FRAME_STEPS;
    if (steps > 1 && ownStepMs > CATCH_UP_STEP_MS) steps = 1;
    var step = dt / steps;
    if (step > MAX_STABLE_DT) step = MAX_STABLE_DT;
    _frameSplit.dt = step;
    _frameSplit.steps = steps;
    return _frameSplit;
  }

  /** N-128: the fixed-rate frame's timer, which clears its id before the loop asks for the next one. */
  function fixedTick() {
    state.timeoutId = 0;
    gameLoop();
  }

  /** @param {number} [vsyncMs] requestAnimationFrame's time (N-701); none off the vsync */
  function gameLoop(vsyncMs) {
    if (state.isPaused) return;

    // E-01: scheduler idle since the previous frame, measured before anything
    // else so it cannot absorb the step it sits beside. This is the number
    // E-06 needs and the physics host could not report it at all before.
    var frameStart = performance.now();
    var frameStartAbs = TIME_ORIGIN + frameStart;
    // N-701: the vsync this frame belongs to, the same time in every worker it wakes (each one's own start is late by its
    // wake-up): the pose it publishes and the commands it takes are timed by it. Off the vsync, the frame's start.
    var vsyncAbs = vsyncMs > 0 ? TIME_ORIGIN + vsyncMs : frameStartAbs;
    if (state.stats && state._lastFrameEndAt > 0) {
      state.stats[PS.IDLE_MS] = Math.max(0, frameStart - state._lastFrameEndAt);
    }

    state.frameNumber++;
    var now = performance.now();
    var deltaTime = now - state.lastFrameTime;
    // Reject sub-ms deltas too. startGameLoop() sets lastFrameTime then calls
    // gameLoop() synchronously, so the first dt is often << 1ms. LiquidFun
    // pressure scales with (diameter/dt)^2 — that micro-step explodes a
    // restored settled puddle upward on the first frame after load.
    if (!(deltaTime >= 1) || deltaTime > 1000) {
      deltaTime = 1000 / 60;
    }
    state.lastFrameTime = now;
    state.currentFPS = 1000 / deltaTime;
    var markLimit = frameMarkLimit(vsyncAbs, deltaTime);

    if (state.box2dReady) {
      var t0 = performance.now();
      var dt;
      if (state.fixedFps > 0) {
        // Lockstep: ignore wall clock so each interval fires the same sim step.
        dt = 1 / state.fixedFps;
      } else {
        dt = deltaTime / 1000;
        // Stutter guard: cap a single step so one hitch cannot hand Box2D /
        // LiquidFun an unstable dt. Variable-rate path stays at 1/20s.
        var maxDt = 1 / 20;
        if (dt > maxDt) dt = maxDt;
      }
      dt *= readTimeScale();
      WAIT_METER.ms = 0;
      if (dt > 0) {
        // B7: a long frame is several stable steps, not one capped step.
        // N-264's cut only off lockstep: a fixed rate fires the same steps on every machine, slow or not.
        var split = splitFrameDt(dt, state.fixedFps > 0 ? NaN : state.ownStepMs);
        state._inStep = true;
        try {
          // N-701: the pose this step publishes carries the frame's start, which pre-render picks a frame by.
          post.weedjsDoStep(split.dt, state.settings.subStepCount, split.steps, poseTimeOf(vsyncAbs), markLimit);
        } finally {
          state._inStep = false;
        }
        state.ownStepMs = (performance.now() - t0 - WAIT_METER.ms) / split.steps;
      } else {
        syncPausedFrame(markLimit);
      }
      if (state.stats) {
        var stepMs = performance.now() - t0;
        state.stats[PS.STEP_MS] = stepMs;
        state.stats[PS.WAIT_MS] = WAIT_METER.ms;
        state.stats[PS.QUERY_WAKE_MS] = queryWakeMs;
        if (state.frameTotals !== null) addFrame(state.frameTotals, state.fcSlot, stepMs, WAIT_METER.ms, queryWakeMs);
        queryWakeMs = 0;
      }
    }
    state._lastFrameEndAt = performance.now();
    stampTimes[0] = frameStartAbs;
    stampTimes[1] = TIME_ORIGIN + state._lastFrameEndAt;
    stampStep(state.frameClock, state.fcSlot, stampTimes);

    writeFPS();
    state.messageTimeThisFrame = 0;

    if (state.fixedFps > 0) {
      // N-128: each frame at the deadline one period after the last (src/util/fixedRate.js nextFixedDeadline), not
      // setInterval(1000 / fps): timers take whole ms, so 60 ran at 62.5 with dt 1/60, the world about 4 % fast. First
      // frame, a pause or more than a frame behind: one period from now.
      if (!state.timeoutId) {
        var fixedNow = performance.now();
        state.fixedNextAt = nextFixedDeadline(state.fixedNextAt, 1000 / state.fixedFps, fixedNow);
        state.timeoutId = setTimeout(fixedTick, delayTo(state.fixedNextAt, fixedNow));
      }
    } else if (state.noLimitFPS) {
      state.timeoutId = setTimeout(gameLoop, 2);
    } else {
      state.rafId = requestAnimationFrame(gameLoop);
    }
    pumpQueryWake();
  }

  /**
   * N-701: the commands this frame's step takes (box2dCommandRing.js enqueueFrameMark): those of the logic frames that
   * began half a frame or more before this one, the frame of the refresh before. Every worker wakes on the vsync and
   * none waits for another (E-661), so the commands of logic's frame of this vsync were in the ring or not by chance: a
   * body moved by its pose setters every tick moved 0, 1 or 2 ticks a step. Returns the limit (a poseTimeOf time), or 0
   * off the vsync (a fixed rate, noLimitFPS): every command is taken.
   * @param {number} vsyncAbs the frame's vsync (absolute ms)
   * @param {number} gapMs this frame's gap from the last
   */
  function frameMarkLimit(vsyncAbs, gapMs) {
    if (state.fixedFps > 0 || state.noLimitFPS) return 0;
    const gap = state.markGap;
    noteFrameGap(gap, gapMs);
    return poseTimeOf(vsyncAbs - gap[FRAME_GAP.HALF]);
  }

  // N-81: a frame at a time scale of 0 steps nothing, but what logic spawned, despawned, teleported or joined in it
  // reaches Box2D now (weedjsPost.js weedjsSyncPaused), so a game's hitstop and the editor's held world can query it.
  // Marked in a step, so the query wake leaves the services to it.
  function syncPausedFrame(markLimit) {
    state._inStep = true;
    try {
      post.weedjsSyncPaused(markLimit);
    } finally {
      state._inStep = false;
    }
  }

  function stepOnce(deltaTimeMs) {
    if (!(deltaTimeMs > 0)) deltaTimeMs = 1000 / 60;
    state.frameNumber++;
    state.lastFrameTime = performance.now();
    state.currentFPS = 1000 / deltaTimeMs;
    var dt = (deltaTimeMs / 1000) * readTimeScale();
    if (state.box2dReady && !(dt > 0)) syncPausedFrame();
    if (state.box2dReady && dt > 0) {
      var t0 = performance.now();
      WAIT_METER.ms = 0;
      var split = splitFrameDt(dt);
      state._inStep = true;
      try {
        post.weedjsDoStep(split.dt, state.settings.subStepCount, split.steps);
      } finally {
        state._inStep = false;
      }
      if (state.stats) {
        var stepMs = performance.now() - t0;
        state.stats[PS.STEP_MS] = stepMs;
        state.stats[PS.WAIT_MS] = WAIT_METER.ms;
        state.stats[PS.QUERY_WAKE_MS] = queryWakeMs;
        if (state.frameTotals !== null) addFrame(state.frameTotals, state.fcSlot, stepMs, WAIT_METER.ms, queryWakeMs);
        queryWakeMs = 0;
      }
    }
    writeFPS();
    state.messageTimeThisFrame = 0;
  }

  function clearSchedulers() {
    // A frame left pending would run after a resume beside the loop it starts: a pause and resume within one frame (a
    // fast swap) made a second loop, and each extra frame stepped the world another 1/60 s.
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
    if (state.timeoutId) {
      clearTimeout(state.timeoutId);
      state.timeoutId = 0;
    }
    // A resume starts the fixed-rate loop one period from then, not from a deadline before the pause.
    state.fixedNextAt = NaN;
  }

  // Phase 4 (WASM_HYPOTHESES): a block of Box2D's memory for the engine's regions (the render-queue memory),
  // asked for before init. Allocated once the module runs, 64-byte aligned and zeroed, and posted back with the
  // memory itself, which every kernel then imports. memory null: no block, and the engine makes its own memory.
  // DX-ONEPATH decision 1: part 'keyedSunPool', the sun frames' pool, a second block asked once the atlas is in (the
  // words the scene's direction tables take); decision 2: part 'emitTextures', the emit's texture tables, likewise; N-719:
  // part 'opaqueTables', the opaque pass's frame tables, likewise; each part once.
  function reserveEngineBlock(bytes, part) {
    var key = part === 'keyedSunPool' ? 'keyedSunPoolRaw' : part === 'emitTextures' ? 'emitTexturesRaw'
      : part === 'opaqueTables' ? 'opaqueTablesRaw' : 'engineBlockRaw';
    loadMark('block asked');
    post.weedjsWhenModuleReady(function () {
      loadMark('module ready');
      var memory = Module.wasmMemory;
      var raw = 0;
      // SST-12: the heap's break before the block (sbrk(0); dlmalloc never trims, so it only rises). Memory past it was
      // never written, and a WebAssembly memory starts zeroed, so only the part of the block below it needs zeroing.
      var freshFrom = typeof Module._weedjs_memory_peak_bytes === 'function'
        ? Module._weedjs_memory_peak_bytes() >>> 0
        : 0;
      if (memory && bytes > 0 && !state[key] && typeof Module._malloc === 'function') {
        try {
          raw = Module._malloc(bytes + 64);
        } catch (err) {
          raw = 0;
        }
      }
      if (!raw) {
        self.postMessage({ msg: 'engineBlock', part: part, memory: null, byte: 0, bytes: 0, loadMarks: takeLoadMarks() });
        return;
      }
      var byte = (raw + 63) & ~63;
      loadMark('block malloc');
      // 440 ms of a Predator start went to zeroing a block that was already zero (the fill also committed every page).
      var dirtyEnd = freshFrom > 0 ? Math.min(byte + bytes, freshFrom) : byte + bytes;
      if (dirtyEnd > byte) new Uint8Array(memory.buffer, byte, dirtyEnd - byte).fill(0);
      loadMark('block zeroed');
      state[key] = raw;
      self.postMessage({ msg: 'engineBlock', part: part, memory: memory, byte: byte, bytes: bytes, loadMarks: takeLoadMarks() });
    });
  }

  function startGameLoop() {
    state.isPaused = false;
    state.lastFrameTime = performance.now();
    // A pause (or the time before start) is not scheduler idle (M4).
    state._lastFrameEndAt = 0;
    clearSchedulers();
    gameLoop();
  }

  self.onmessage = function (event) {
    var data = event.data;
    if (!data || !data.msg) return;
    // A dead module answers nothing that would call into it; a barrier needs no Box2D, and a prime answers without it.
    if (state.box2dAborted && data.msg !== 'barrier' && data.msg !== 'prime') return;
    var t0 = state.collectDetailedStats ? performance.now() : 0;
    try {
      if (data.msg === 'init') {
        state.isPaused = true;
        initializeFromWeedInit(data);
      } else if (data.msg === 'reserveEngineBlock') {
        reserveEngineBlock(data.bytes | 0, data.part === 'keyedSunPool' || data.part === 'emitTextures' || data.part === 'opaqueTables'
          ? data.part : 'engine');
      } else if (data.msg === 'start') {
        startGameLoop();
      } else if (data.msg === 'pause') {
        state.isPaused = true;
        clearSchedulers();
      } else if (data.msg === 'prime') {
        // SST-15: the spawned world's bodies made before the start (weedjsPost.js weedjsPrime), and their contacts;
        // paused, between steps.
        primeOnce(true);
        loadMark('primed');
        self.postMessage({ msg: 'primeDone', id: data.id | 0, loadMarks: takeLoadMarks() });
      } else if (data.msg === 'barrier') {
        // Between steps by construction: the reply proves the world is idle.
        self.postMessage({ msg: 'barrierDone', id: data.id | 0 });
      } else if (data.msg === 'resume') {
        // Running already: its loop goes on (a frame started here would step the world an extra 1/60 s).
        if (state.isPaused) startGameLoop();
      } else if (data.msg === 'step') {
        var stepMs = Number(data.deltaTime);
        state.isPaused = false;
        stepOnce(stepMs);
        state.isPaused = true;
        self.postMessage({ msg: 'stepDone', id: data.id | 0 });
      } else if (data.msg === 'updatePhysicsConfig') {
        applyPhysicsConfig(data.config || {});
      } else if (data.msg === 'snapshotLiquidFun') {
        var snap = post.weedjsSnapshotLiquidFun();
        var transfer = [];
        var pushBuf = function (a) {
          if (a && a.buffer) transfer.push(a.buffer);
        };
        if (snap) {
          Object.keys(snap).forEach(function (k) { pushBuf(snap[k]); });
          if (snap.groups) {
            Object.keys(snap.groups).forEach(function (k) { pushBuf(snap.groups[k]); });
          }
          if (snap.pairs) {
            Object.keys(snap.pairs).forEach(function (k) { pushBuf(snap.pairs[k]); });
          }
          if (snap.render) {
            Object.keys(snap.render).forEach(function (k) { pushBuf(snap.render[k]); });
          }
        }
        self.postMessage({ msg: 'liquidFunSnapshot', requestId: data.requestId | 0, snapshot: snap }, transfer);
      } else if (data.msg === 'restoreLiquidFun') {
        var result = post.weedjsRestoreLiquidFun(data.payload || null);
        self.postMessage({ msg: 'liquidFunRestoreComplete', requestId: data.requestId | 0, result: result });
      }
    } catch (err) {
      console.error('[physics_host]', err);
      // A step that aborted throws here too; the error on screen is onAbort's.
      if (!state.box2dAborted) reportError('Physics host message failed', err);
    }
    if (state.collectDetailedStats) {
      state.messageTimeThisFrame += performance.now() - t0;
    }
  };

  self.postMessage({
    msg: 'log',
    message: 'physics_host loaded',
    when: Date.now(),
  });

  // Box2D's module: the memory first, then the glue's factory with this Module (it calls weedjsPost's
  // onRuntimeInitialized once the wasm runs). A failure here reaches the scene as the worker's error.
  try {
    Module.wasmMemory = createBox2dMemory(self.name);
  } catch (err) {
    reportError('Box2D memory', err);
    return;
  }
  box2dFactory
    .then(function (createBox2dModule) {
      loadMark('glue imported');
      return createBox2dModule(Module);
    })
    .catch(function (err) {
      console.error('[physics_host] Box2D could not start', err);
      if (!state.box2dAborted) reportError('Box2D could not start', err);
    });
}

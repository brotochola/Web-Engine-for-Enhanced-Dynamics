// AbstractWorker.js - Base class for all game engine workers
// Provides common functionality: frame timing,  FPS tracking, pause state, message handling

import { cameraFloorScaleY, cameraHeightScaleY } from '../util/cameraView.js';
import { setSceneParams } from '../core/sceneParams.js';
import { GameObject } from '../core/gameObject.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import Keyboard from '../core/keyboard.js';
import { Network } from '../core/network/network.js';
import { Mouse } from '../core/mouse.js';
import { Gamepad } from '../core/gamepad.js';
import { dropPausedPresses } from '../core/pausedInput.js';
import { DecorationPool } from '../core/decorationPool.js';
import { DecorationMarks } from '../core/decorationMarks.js';
import { DecorationSpatial } from '../core/decorationSpatial.js';
import { BulletPool } from '../core/bulletPool.js';
import { BulletComponent } from '../components/bulletComponent.js';
import { FRAME_WALL, Time } from '../core/timeScale.js';
import { Tween } from '../core/tween.js';
import { WORKER_WEED } from './workerWeed.js';
import {
  bindSceneGraph,
  missingWorkerEntityClasses,
  nativeImport,
} from '../util/sceneScript.js';
import { swapModule, hotModuleUrl, keepScriptRecords, loadedScriptUrl } from '../core/debug/hotSwap.js';
import {
  seededRandom,
  loadEntityScripts,
  collectAllComponentsFromClasses,
  initializeComponentViews,
  exposeComponentsGlobally,
  exposeEntityClassesGlobally,
} from '../util/utils.js';
import { Camera } from '../core/camera.js';
import { Sun } from '../core/sun.js';
import { LightingControl } from '../core/lightingControl.js';
import { RendererControl } from '../core/rendererControl.js';
import { Layer } from '../core/layer.js';
import { TileMap } from '../core/tileMap.js';
import { Ray } from '../core/ray.js';
import { LiquidFun } from '../core/liquidFun.js';
import { setAssertRotCSUnit } from '../box2d/box2dCommandRing.js';
import { resetWaitMeter, waitMeterMs, waitTotals } from '../util/waitMeter.js';
import { bindFrameClock, stampStep, TIME_ORIGIN } from '../util/frameClock.js';

/** A frame's two ends for stampStep (N-158: in a Float64Array, not as arguments). */
const FRAME_STAMP = new Float64Array(2);
/** A frame of a page that nobody sees (setUnseen), ms. */
const UNSEEN_FRAME_MS = 1000 / 60;
const BEAT = Object.freeze({ msg: 'beat' });
import { loadMark, takeLoadMarks } from '../util/loadMarks.js';
import { useEngineWasmModule } from '../util/wasmKernel.js';
import { addFrame, bindFrameTotals, setWaitTotals } from '../util/frameTotals.js';
import { SharedResource } from '../core/sharedResource.js';
import { DebugDraw } from '../core/debug/debugDraw.js';
import { Grid } from '../core/grid.js';
import { NavGrid } from '../core/navGrid.js';
import { DecorationComponent } from '../components/decorationComponent.js';
import { Joint } from '../core/joint.js';
import { ColliderFixture } from '../core/colliderFixture.js';
import { ChainPoints } from '../core/chainPoints.js';
import { SoundManager } from '../core/soundManager.js';
import { QuerySystem } from '../core/querySystem.js';
import { Query } from '../core/query.js';
import { Box2d } from '../core/box2d.js';
import { Decal } from '../core/decal.js';
import { bindSpawnCommandRing } from '../util/spawnCommandRing.js';
import { bindEntityIdWidth, resolveEntityIdWidth, EntityIdArray, entityIdNone } from '../util/entityIdWidth.js';
import { setVerboseWorkers, debugWorkerLog } from '../util/debugLog.js';
import { setGpuTimestampsInsidePasses } from '../render/webgpu/requestGpuDevice.js';
import { bindBox2dHotFields, bindWeedPoseFields } from '../box2d/box2dHotFields.js';
import { bindCommandRing } from '../box2d/box2dCommandRing.js';
import { bindQueryAabbSab } from '../box2d/box2dQueryAabb.js';
import { bindOverlapCircleSab } from '../box2d/box2dOverlapCircle.js';
import { bindRayCastSab } from '../box2d/box2dRayCast.js';
import { bindCastRayAllSab } from '../box2d/box2dCastRayAll.js';
import { bindLiquidFunQuerySab } from '../box2d/liquidFunQuery.js';
import { bindLiquidFunExtractSab } from '../box2d/liquidFunExtract.js';
import { bindLiquidFunUserDataListSab } from '../box2d/liquidFunUserDataList.js';
import { bindMovedBodies } from '../box2d/box2dMovedBodies.js';
import { bindBodySyncBuffers, bindPoseSlotBuffers } from '../box2d/box2dBodySync.js';
import { bindStaticSceneryGen, bindStaticTypes } from '../core/staticScenery.js';

import { Component } from '../core/component.js';
import { Transform } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { Collider } from '../components/collider.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { MeshRenderer } from '../components/meshRenderer.js';
import { MeshGeometry } from '../core/meshGeometry.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { LightEmitter } from '../components/lightEmitter.js';
import { ShadowCaster } from '../components/shadowCaster.js';
import { VolumeShadowCaster } from '../components/volumeShadowCaster.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { FlashComponent } from '../components/flashComponent.js';
import { LightOccluder } from '../components/lightOccluder.js';
import { PlayerInput } from '../components/playerInput.js';
import { bindPoolExhaustion } from '../util/poolExhaustion.js';
import { PoolSlotArray } from '../util/poolSlotWidth.js';
import { reportWorkerError } from '../util/errorReport.js';
import { Messages } from '../core/messages.js';
import { bindWorkerSceneClass, bindWorkerSceneConfig } from '../core/sceneCore.js';
import { customWorkerRoutes } from '../core/customWorkerRoutes.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { setDevChecks } from '../core/debug/devChecks.js';
import { delayTo, nextFixedDeadline } from '../util/fixedRate.js';
import { bindLatencyStamp } from '../util/latencyStamp.js';
import { resetEngineModules } from '../util/engineModuleReset.js';
import { POSE_SLOTS, poseSlotOf } from '../util/poseSlots.js';

// SST-0: the engine's modules are evaluated (this one runs after everything it imports).
loadMark('modules');

/**
 * SST-9: the worker global's own keys when its first worker was made (the engine's modules evaluated, no scene yet). A
 * worker kept for the next scene deletes every other key in its reset: the game's classes, the engine names
 * registerCoreClasses put there, the seeded generator, as a new worker has none of them.
 * @type {Set<string|symbol>|null}
 */
let workerGlobalKeys = null;

/**
 * AbstractWorker - Base class for all game engine workers
 * Handles common worker functionality like frame timing, FPS tracking, and message handling
 */
export class AbstractWorker {
  constructor(selfRef) {
    loadMark('constructed');
    this.self = selfRef;
    if (workerGlobalKeys === null) workerGlobalKeys = new Set(Reflect.ownKeys(selfRef));

    // Explicit queue preserves ordering without building a promise chain per message.
    this._pendingMessages = [];
    this._pendingMessageReadIndex = 0;
    this._isProcessingMessages = false;

    this.self.onmessage = (e) => {
      this._pendingMessages.push(e);
      if (!this._isProcessingMessages) {
        this._drainMessageQueue();
      }
    };

    // SST-1: the 'boot' message's work (boot(): what a worker starts before the assets load), null until it came. A
    // subclass's initialize awaits it before it uses what boot made; init awaits it last, so a failed boot fails it.
    this._bootPromise = null;
    // The game scripts boot started (their import or evaluation), and their list: init loads only the ones it adds.
    this._bootScripts = null;
    this._bootScriptList = [];

    // Frame timing and FPS tracking
    // E-350: the fields that hold fractions start as -0, a double zero (falsy, and equal to 0 in every comparison and
    // sum). As the Smi 0, each one's first fractional write changed its representation to double and moved the worker
    // to a new map: a deopt of every method that had seen the old one, in every worker, on its first frames.
    this.frameNumber = 0;
    this.lastFrameTime = performance.now();
    this.accumulatedTime = -0; // Total time elapsed since start (in milliseconds)
    this.currentFPS = -0;
    this.stepTimeThisFrame = -0; // Wall ms for update() this frame (STEP_MS)

    // Stats buffer for writing detailed metrics (set during initialization)
    this.stats = null; // Float32Array view into worker's stat buffer

    // State
    this.isPaused = true;
    this.globalEntityCount = 0;
    this.config = {};
    // The canvas size; a 'resize' message rewrites both. Declared here (N-32): a worker whose initialize does not set
    // them (logic) gained both fields on its first resize, in play, a new map for the worker.
    this.canvasWidth = 0;
    this.canvasHeight = 0;

    // Scheduling
    this.usesCustomScheduler = false; // Override in subclass if using custom scheduler
    this.noLimitFPS = false; // Set to true to run as fast as possible (no RAF limiting)
    // A page that nobody sees and that plays on (Scene._playUnseen): its frames are a timer's, 60 a second.
    this._unseen = false;
    this._beats = false; // this worker's frames are the page's too
    this.fixedFps = 0; // >0 → a frame every 1000 / fixedFps ms AND constant sim dt; overrides noLimitFPS/RAF
    this.timeoutId = null; // Store timeout ID for clearing
    // N-701: the vsync this frame belongs to (requestAnimationFrame's time, performance.now()'s clock: the same in every
    // worker that vsync wakes, where each one's own start is late by its wake-up), NaN in a frame off the vsync (a fixed
    // rate, noLimitFPS, a lockstep step, a resume). frameVsyncStart() reads it.
    this.frameVsyncTime = NaN;
    // N-128: the fixed-rate loop's next deadline (performance.now() ms; NaN: none since the last start or pause).
    this._fixedNextAt = NaN;
    this.rafId = 0; // The pending requestAnimationFrame: a pause cancels it

    // Script loading (ALL workers now load scripts and initialize components)
    // This flag now indicates if worker needs to CREATE GameObject instances (logic workers only)
    this.needsGameScripts = true; // Override to false in generic workers (spatial, physics)

    // Shared buffers (common to most workers)
    // Following the naming pattern: xBuffer (SharedArrayBuffer) -> xData (TypedArray view)
    this.inputData = null;
    // E-197: the input-to-screen latency stamp buffer's views ({ base, i32 }), null without one.
    this._latency = null;
    // E-198: the frame chain ([0] the logic workers' frames done), null without one.
    this._frameChain = null;
    this.cameraData = null;
    this.neighborData = null;
    this.activeEntitiesData = null; // Compact list of active entity indices [count, idx0, idx1, ...]
    this.frameRateData = null; // Real-time FPS tracking for all workers
    this.frameRateIndex = -1; // Index into frameRateData array (different from workerIndex used by logic workers!)
    this.frameRateStride = 1; // Float stride between worker FPS slots in frameRateData

    // Published physics pose (a ring of POSE_SLOTS slots, src/util/poseSlots.js). Latch via _latchPose().
    this.poseSync = null;
    this.poseBuffers = [null, null, null, null, null, null];
    this.poseCapacity = 0;
    // Phase 4: Box2D's memory's buffer when the render-queue regions are a block of it, so Transform's pose
    // (Box2D's heap) is bound on the same buffer as the regions and a kernel finds both in one memory.
    this._box2dHeap = null;
    this._poseX = null;
    this._poseY = null;
    this._poseRotC = null;
    this._poseRotS = null;
    // Other double-buffer slot (previous physics frame) - only valid once
    // readyFrame >= 2. Used for pose interpolation (preRender.interpolation).
    this._prevPoseX = null;
    this._prevPoseY = null;
    this._prevPoseRotC = null;
    this._prevPoseRotS = null;
    this._poseReadyFrame = 0;

    // Registered entity classes information (set during initialization)
    this.registeredClasses = [];
    this._noParent = 0xffff;

    this.queryVersionData = null; // Shared version for active query result invalidation

    // MessagePorts for direct worker-to-worker communication
    this.workerPorts = new Map(); // Map<workerName, MessagePort>

    // Bind methods
    // The next frame's callback. Not gameLoop itself: requestAnimationFrame passes its timestamp, which gameLoop would
    // take for `resuming`, and every frame would drop its input as one after a pause does.
    this._nextFrame = (t) => {
      this.frameVsyncTime = t > 0 ? t : NaN;
      this.gameLoop();
    };
    // N-128: the fixed-rate frame's timer, which clears its id before the loop asks for the next one.
    this._fixedTick = () => {
      this.timeoutId = null;
      this.gameLoop();
    };
    this.handleMessage = this.handleMessage.bind(this);
    this._drainMessageQueue = this._drainMessageQueue.bind(this);

    // PERFORMANCE: Reusable timing object to avoid GC pressure
    // This is returned by updateFrameTiming() every frame on every worker
    // E-350: both start as doubles (-0). Nothing reads them before updateFrameTiming writes both.
    this._timing = {
      deltaTime: -0,
      dtRatio: -0,
    };

    // Lightweight worker diagnostics written into the existing stats buffers.
    this.messageTimeThisFrame = -0;

    // Wall ms between the end of the previous frame and the start of this one.
    //
    // Every other metric the engine publishes is intra-step, so this gap has
    // never been visible: a worker that does 1 ms of work every 16.7 ms and a
    // worker that does 8 ms of work every 16.7 ms both report only their step.
    // `_lastFrameEndAt` is stamped at the end of every frame; `_runFrame` turns
    // the distance into the next frame into IDLE_MS.
    //
    // It is NOT algorithm time and NOT part of STEP_MS, and it must not be
    // folded into either. It is scheduler idle: time this thread had nothing to
    // do. E-01 / E-06 in docs/internal/EXECUTION_PLAN.md. Two limits: messages
    // handled between frames (MSG_MS) are inside it, and resume() clears the
    // stamp so a pause is not reported as idle.
    this.idleTimeThisFrame = -0;
    this._lastFrameEndAt = -0;
    // E-24. Null until init hands over the shared frame clock. Stamps stay
    // outside STEP_MS: they run before the step timer starts and after it stops.
    this._frameClock = null;
    this._frameClockSlot = -1;
    // Running totals of the frames this worker publishes, on its frame clock slot (frameTotals.js).
    this._frameTotals = null;

    // Injected dt for `{ msg: 'step' }` (lockstep). 0 = use wall / fixedFps.
    this._injectedDeltaTime = -0;

    this.reportLog('finished constructor');
  }

  async _drainMessageQueue() {
    this._isProcessingMessages = true;

    try {
      while (this._pendingMessageReadIndex < this._pendingMessages.length) {
        const e = this._pendingMessages[this._pendingMessageReadIndex++];

        try {
          const shouldProfileMessages = !!this.collectDetailedStats;
          const startTime = shouldProfileMessages ? performance.now() : 0;

          await this.handleMessage(e);

          if (shouldProfileMessages) {
            this.messageTimeThisFrame += performance.now() - startTime;
          }
        } catch (error) {
          console.error(`[${this.constructor.name}] Error in handleMessage:`, error);
          this.reportError('Worker message handling failed', error);
        }
      }
    } finally {
      this._pendingMessages.length = 0;
      this._pendingMessageReadIndex = 0;
      this._isProcessingMessages = false;
    }
  }

  /**
   * Calculate delta time and update FPS
   * @returns {Object} - { deltaTime, dtRatio }
   */
  updateFrameTiming() {
    const now = performance.now();
    const rawDelta = now - this.lastFrameTime;
    // 0..100 ms (comparisons, not Math.min/max, which ran out of line here and returned heap numbers: N-158).
    const wallDelta = rawDelta > 100 ? 100 : rawDelta > 0 ? rawDelta : 0;
    this.lastFrameTime = now;

    // FPS from wall-clock delta; tiny or zero deltas happen (timer resolution, same-tick work).
    // Use a small floor only for FPS so we never divide by zero and stats stay interpretable.
    const FPS_MIN_DELTA_MS = 0.2;
    const instantaneousFPS = 1000 / (wallDelta > FPS_MIN_DELTA_MS ? wallDelta : FPS_MIN_DELTA_MS);
    this.currentFPS = instantaneousFPS;

    // Sim dt: injected lockstep step, else freeze when fixedFps > 0.
    // Wall delta stays for FPS / STEP_MS only. Time.scale is the hitstop.
    const simBase = this._injectedDeltaTime > 0
      ? this._injectedDeltaTime
      : this.fixedFps > 0
        ? 1000 / this.fixedFps
        : wallDelta;
    const deltaTime = Time.scaleSimMs(simBase);

    // Write instantaneous FPS + frame index (slot 1, unused by FPS readers).
    if (this.frameRateData && this.frameRateIndex >= 0) {
      const base = this.frameRateIndex * this.frameRateStride;
      this.frameRateData[base] = instantaneousFPS;
      if (this.frameRateStride > 1) {
        this.frameRateData[base + 1] = this.frameNumber;
      }
    }

    // Normalize delta time to 60fps (16.67ms per frame)
    const dtRatio = deltaTime / 16.67;

    // Accumulate total time in milliseconds
    this.accumulatedTime += deltaTime;

    // Reuse timing object to avoid GC pressure
    this._timing.deltaTime = deltaTime;
    this._timing.dtRatio = dtRatio;

    return this._timing;
  }

  /**
   * Write worker FPS / metrics into this worker's SharedArrayBuffer stats view.
   * Base no-op; subclasses override to fill their schema.
   */
  reportFPS() {
    // Subclasses write to SharedArrayBuffer stats
  }

  /**
   * The config section whose fixedFps / noLimitFPS set this worker's frame rate (read at init): the one named after its
   * class, pre-render's and the renderer's under their keys (N-303 CR-21: the renderer's class is PixiRenderer, so its
   * alias was 'pixi' in name only and the Pixi worker read the key again itself). A worker that steps with the display
   * and has no such key returns null (LW-5: the lighting worker; a key for it would be a public knob).
   * @returns {string|null}
   */
  _frameRateConfigSection() {
    const workerType = this.constructor.name.replace('Worker', '').toLowerCase();
    const configKeyAliases = {
      prerender: 'preRender',
      pixirenderer: 'renderer',
      // The misc worker's frame rate is the particle section's (particle.fixedFps, particle.noLimitFPS).
      misc: 'particle',
    };
    return configKeyAliases[workerType] || workerType;
  }

  /**
   * The frame meters every worker publishes whether detailed stats are on or
   * not (E-01): the protocol decides on runs with them off. FPS, STEP_MS,
   * IDLE_MS (the gap before this frame) and WAIT_MS (blocked on a sibling,
   * from the shared meter). Subclasses call it first in reportFPS().
   * @param {{ FPS: number, STEP_MS: number, IDLE_MS: number, WAIT_MS: number }} schema
   */
  /**
   * Before the frame's input edge flags and update, inside its step (E-219: logic waits here for the main thread's
   * frame, so it reads the inputs of this vsync). A wait counts in WAIT_MS.
   */
  beforeUpdate() {}

  /** After the frame's update, inside its step (E-197: logic publishes its latency stamp here). */
  afterUpdate() {}

  _writeFrameMeters(schema) {
    const stats = this.stats;
    const waitMs = waitMeterMs();
    stats[schema.FPS] = this.currentFPS;
    stats[schema.STEP_MS] = this.stepTimeThisFrame;
    stats[schema.IDLE_MS] = this.idleTimeThisFrame;
    stats[schema.WAIT_MS] = waitMs;
    // Every frame that publishes meters, so the bench reads a window exactly instead of sampling it.
    if (this._frameTotals) {
      addFrame(this._frameTotals, this._frameClockSlot, this.stepTimeThisFrame, waitMs, 0);
      // E-581: this thread's bounded-wait totals (waitMeter.js), no field of its own (the worker's shape stays).
      setWaitTotals(this._frameTotals, this._frameClockSlot, waitTotals());
    }
  }

  reportLog(message) {
    self.postMessage({ msg: 'log', message, when: Date.now() });
  }

  reportError(title, error) {
    console.error(`❌ [${this.constructor.name}] ${title}:`, error);
    self.postMessage({
      msg: 'error',
      title,
      message: error?.message || String(error),
      stack: error?.stack,
      when: Date.now(),
    });
  }

  /**
   * Main game loop - calls update() method each frame
   * @param {boolean} resuming - Whether we're resuming from pause
   */
  gameLoop(resuming = false) {
    if (this.isPaused) return;

    try {
      this._runFrame(resuming);
    } catch (error) {
      // A throw used to skip scheduleNextFrame below and stop this worker for good.
      reportWorkerError(error, 'frame');
    }
    this.frameVsyncTime = NaN;

    // Schedule next frame (only if not using custom scheduler)
    if (!this.usesCustomScheduler) {
      this.scheduleNextFrame();
    }
    // The page's own loop has no animation frames then: this worker's are its beat (Scene._playUnseen).
    if (this._beats) this.self.postMessage(BEAT);
  }

  /**
   * N-701: when this frame began, as the workers that time each other's frames compare it (logic's command marks,
   * pre-render's picks): its vsync's time (frameVsyncTime) when it has one, else its own start (lastFrameTime).
   * @returns {number} performance.now()'s clock
   */
  frameVsyncStart() {
    const v = this.frameVsyncTime;
    return v === v ? v : this.lastFrameTime;
  }

  /**
   * One simulation/render tick without scheduling the next frame.
   * Used by gameLoop and by `{ msg: 'step' }` lockstep.
   */
  _runFrame(resuming = false) {
    this.frameNumber++;
    // Two clock reads a frame, its start and its end (N-158: each performance.now() returns a new heap number, and the
    // frame read it five times). updateFrameTiming reads the start and leaves it in lastFrameTime; the idle gap, the
    // frame clock's stamp and STEP_MS all start from it.
    const timing = this.updateFrameTiming();
    const frameStart = this.lastFrameTime;
    // Absolute ms. performance.now() alone is not comparable with other workers.
    const frameStartAbs = TIME_ORIGIN + frameStart;
    // This frame's clock reads take its start (E-174): the sim clock moves by frames, and asking the wall clock is slow.
    FRAME_WALL[0] = frameStartAbs;
    // Scheduler idle since the previous frame: up to the frame's start, so it absorbs none of the step.
    const sinceLastEnd = frameStart - this._lastFrameEndAt;
    this.idleTimeThisFrame = this._lastFrameEndAt > 0 && sinceLastEnd > 0 ? sinceLastEnd : 0;

    // The sibling-block meter resets here, before update(), because every wait in
    // this engine happens inside update() (the sync Box2D query protocol). Reset
    // after reportFPS would publish the previous frame's value.
    resetWaitMeter();

    // STEP_MS = wall time of the frame's work: the input edge flags, update() and the hooks around it (from the frame's
    // start: the timing above is a microsecond).
    this.beforeUpdate();

    if (this.needsGameScripts) {
      if (resuming) dropPausedPresses();
      Keyboard.updateEdgeFlags();
      Gamepad.updateEdgeFlags();
      Network._beginFrame(resuming, TIME_ORIGIN + this.frameVsyncStart());
    }

    // Call the worker-specific update logic
    this.update(timing.deltaTime, timing.dtRatio, resuming);
    this.afterUpdate();
    const frameEnd = performance.now();
    this.stepTimeThisFrame = frameEnd - frameStart;
    this._lastFrameEndAt = frameEnd;
    if (this._frameClock) {
      FRAME_STAMP[0] = frameStartAbs;
      FRAME_STAMP[1] = TIME_ORIGIN + frameEnd;
      stampStep(this._frameClock, this._frameClockSlot, FRAME_STAMP);
    }

    // Report FPS
    this.reportFPS();

    // Reset per-frame diagnostics after subclasses publish them.
    this.messageTimeThisFrame = 0;
  }

  /**
   * Hook after a lockstep `{ msg: 'step' }` (pixi presents the canvas).
   */
  afterManualStep() {}

  /**
   * Schedule the next frame (can be overridden for custom scheduling)
   * fixedFps > 0, or a page that nobody sees and plays on → a timer to the next deadline; noLimitFPS → setTimeout(2); else
   * requestAnimationFrame
   */
  scheduleNextFrame() {
    const every = this.fixedFps > 0 ? 1000 / this.fixedFps : this._unseen && !this.noLimitFPS ? UNSEEN_FRAME_MS : 0;
    if (every > 0) {
      // One frame pending at a time (setPresenting may ask again). N-128: each frame at the deadline one period after
      // the last, not setInterval(1000 / fps), which takes whole ms: 60 ran at 62.5 with dt 1/60, about 4 % fast.
      if (this.timeoutId !== null) return;
      const now = performance.now();
      this._fixedNextAt = nextFixedDeadline(this._fixedNextAt, every, now);
      this.timeoutId = setTimeout(this._fixedTick, delayTo(this._fixedNextAt, now));
      return;
    }
    if (this.noLimitFPS) {
      // Run as fast as possible while still yielding to event loop
      this.timeoutId = setTimeout(this._nextFrame, 2);
    } else {
      this.rafId = requestAnimationFrame(this._nextFrame);
    }
  }

  /** The page is hidden and plays on, or is seen again. `beats`: this worker's frames are the page's too. */
  setUnseen(on, beats) {
    this._beats = on && beats;
    if (on === this._unseen) return;
    this._unseen = on;
    if (this.isPaused || this.usesCustomScheduler) return;
    this._clearFrameSchedulers();
    this.scheduleNextFrame();
  }

  _clearFrameSchedulers() {
    // A frame left pending would run after a resume beside the loop resume() starts: a pause and resume within one
    // frame (a fast swap takes 2-6 ms) made a second loop, every frame twice.
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.timeoutId !== null) {
      clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    // A resume starts the fixed-rate loop one period from then, not from a deadline before the pause.
    this._fixedNextAt = NaN;
  }

  /**
   * Start the game loop. In a game that opens paused its 'pause' comes next: a worker runs this one frame, and the
   * picture is drawn from them (Scene._drawPausedStart). A custom worker, which draws nothing, waits for resume().
   * @param {boolean} [_paused] the game opens paused
   */
  startGameLoop(_paused) {
    this.reportLog('starting game loop');
    this.isPaused = false;
    this.lastFrameTime = performance.now(); // Reset timing

    if (this.usesCustomScheduler) {
      // Custom scheduler will call gameLoop manually
      this.onCustomSchedulerStart();
    } else {
      // Use requestAnimationFrame
      this.gameLoop();
    }
  }

  /**
   * Override this if using custom scheduler (like PIXI ticker)
   */
  onCustomSchedulerStart() {
    // Override in subclass
  }

  /**
   * Initialize common buffers
   * @param {Object} data - Initialization data from Scene
   */
  async initializeCommonBuffers(data) {
    setSceneParams(data.sceneParams);
    // console.log(
    //   `${this.constructor.name}: initializeCommonBuffers called, needsGameScripts=${this.needsGameScripts}`
    // );
    this.reportLog('initializing common buffers');
    this.globalEntityCount = data.globalEntityCount;
    this.bodySyncViews = bindBodySyncBuffers(data.buffers);
    // E-127: static scenery's counter, and which types are static (their spawns, moves and despawns move it).
    bindStaticSceneryGen(data.buffers?.staticSceneryGen || null);
    bindStaticTypes(data.registeredClasses);
    Decal.bindStampRing(data.buffers?.decalStampRing || null);
    bindSpawnCommandRing(data.buffers?.spawnCommandRing || null);

    // Store config for worker access
    this.config = data.config || {};
    setDevChecks(this.config.debug?.checks !== false);
    // N-508: Scene.config on this thread: the same config, through the live view (this.config stays the engine's).
    bindWorkerSceneConfig(this.config);
    VolumeShadowCaster.defaultFloorScaleY = cameraFloorScaleY(this.config);
    SoundManager._floorScaleY = cameraFloorScaleY(this.config);
    bindEntityIdWidth(resolveEntityIdWidth(this.config));
    this._noParent = entityIdNone;

    // Fine worker subtimers + SAB detail fields (config.debug.collectDetailedStats)
    this.collectDetailedStats = !!(this.config.debug?.collectDetailedStats);
    setVerboseWorkers(!!this.config.debug?.verboseWorkers);
    // Read where a worker asks for its WebGPU device (the Pixi worker's initialize, after this).
    setGpuTimestampsInsidePasses(!!this.config.debug?.gpuTimestampsInsidePasses);
    Ray.collectDetailedStats = this.collectDetailedStats;
    Box2d.collectDetailedStats = this.collectDetailedStats;
    Ray.assertRotCSUnit = !!(this.config.debug?.assertRotCSUnit);
    // Box2D's linear slop (0.005 m), where its ray meets a polygon's skin (N-679).
    Ray._skinSlop = 0.005 * (this.config.physics?.lengthUnitsPerMeter || 100);
    setAssertRotCSUnit(!!this.config.debug?.assertRotCSUnit);

    this._bindPosePublish(data.posePublish);
    this._box2dHeap = data.renderQueueLayout?.inBox2dBlock && data.renderQueueMemory
      ? data.renderQueueMemory.buffer
      : null;

    // Boot: query/explode throw if no WASM worker. Not a per-tick gate.
    Box2d.physicsWorkerAbsent = data.config?.physics?.enabled === false;

    // Check nested config for fixedFps / noLimitFPS (the section _frameRateConfigSection names).
    const section = this._frameRateConfigSection();
    const workerConfig = (section !== null && this.config[section]) || {};
    const fixedFps = Number(workerConfig.fixedFps);
    if (fixedFps > 0) {
      this.fixedFps = fixedFps;
    } else if (workerConfig.noLimitFPS === true) {
      this.noLimitFPS = true;
    }

    // Register core engine classes globally BEFORE loading scripts
    // This ensures GameObject, Component, etc. are available when entity scripts are evaluated
    // (SST-1: boot did, before the scripts it started: again now, an export named like an engine global would lose it).
    if (this._bootScripts === null) this.registerCoreClasses();

    // Initialize worker-side SoundManager (shared slot SAB + sound ID map)
    SoundManager._importSoundTable(data.audio?.soundTable || null);
    SoundManager.initializeSlotSAB(data.audio?.slotSAB || null);
    SoundManager.importChannelMap(data.audio?.channelMap || null);
    SoundManager.initializeChannelSAB(data.audio?.channelSAB || null);

    // Load game-specific scripts dynamically (entity classes + custom components)
    // ALL workers now receive entity classes for consistent component access
    // Uses the unified loadEntityScripts function from utils.js (auto-detects worker context)
    await this._loadGameScripts(data.scriptsToLoad, data.scriptTexts || null);

    if (data.sceneClassName && self[data.sceneClassName]) {
      bindSceneGraph(self[data.sceneClassName], self, GameObject, SharedResource);
    }
    // DX-MESSAGES: Scene.send's debug check compares the class it was called on with the scene this worker runs.
    bindWorkerSceneClass(data.sceneClassName ? self[data.sceneClassName] : null);
    // DX-CUSTOMWORKER: this thread's routes to the scene's custom workers (RoutingWorker.send), and each class's
    // workerCount. The logic workers and the custom worker copies get a port to each copy; the others none.
    customWorkerRoutes.bind(data.customWorkers || null, data.customWorkerPorts || null, (name) => self[name]);

    const missingEntities = missingWorkerEntityClasses(data.registeredClasses, self);
    if (missingEntities.length > 0) {
      throw new Error(
        `Worker: entity classes not loaded: ${missingEntities.join(', ')}. ` +
          `Pass the scene module URL to loadScene() (game.loadScene('/path/to/scene.js')).`,
      );
    }

    if (data.sharedResources && data.sharedResources.length > 0) {
      SharedResource.bindFromInit(data.sharedResources, self);
    }

    GameObject.initializeArrays(
      this.globalEntityCount,
      data.buffers?.neighborData,
      data.buffers?.nextTickData,
      data.buffers?.forceProcessOnLogicWorkerData,
      data.buffers?.entityTypeHasForcedLogicWorker,
      data.buffers?.entityTypeForcedLogicWorkerCount,
      data.gridMetadata?.neighborByte | 0,
      data.buffers?.typeListVersions,
    );

    // Initialize DecorationComponent arrays (separate decoration pool system)
    // Decorations are NOT entities - they have their own pool with maxDecorations size
    if (data.maxDecorations && data.maxDecorations > 0) {
      if (data.buffers?.componentData?.DecorationComponent) {
        DecorationComponent.initializeArrays(
          data.buffers.componentData.DecorationComponent,
          data.maxDecorations,
          data.buffers.componentDataByte?.DecorationComponent | 0
        );
        DecorationComponent.decorationCount = data.maxDecorations;
        this.maxDecorations = data.maxDecorations;
        this.reportLog(`initialized DecorationComponent for ${data.maxDecorations} decorations`);
      }

      // Initialize DecorationPool with shared free list (enables any worker to spawn decorations)
      DecorationPool.initialize(data.maxDecorations);
      if (data.decorationFreeList && data.decorationFreeListTop) {
        DecorationPool.initializeFreeList(data.decorationFreeList, data.decorationFreeListTop);
        this.reportLog(`initialized DecorationPool free list`);
      }

      // Initialize activeDecorationsData compact list (for optimized iteration)
      if (data.activeDecorationsData) {
        DecorationPool.initializeActiveList(data.activeDecorationsData, data.activeDecorationsLock || null);
        DecorationMarks.bind(data.decorationMarks || null, data.maxDecorations | 0);
        // E-129: u32 past 65 535 decorations.
        this.activeDecorationsData = new (PoolSlotArray(data.maxDecorations | 0))(data.activeDecorationsData);
        this.reportLog(`initialized DecorationPool activeDecorationsData`);
      }

      const maxAttached = data.maxAttachedDecorationsPerEntity | 0;
      if (
        data.attachedDecorationCount &&
        data.attachedDecorationIndices &&
        data.globalEntityCount > 0 &&
        maxAttached > 0
      ) {
        DecorationPool.initializeAttachmentSlots(
          data.attachedDecorationCount,
          data.attachedDecorationIndices,
          data.globalEntityCount,
          maxAttached
        );
        this.reportLog(
          `initialized DecorationPool attachment slots (${data.globalEntityCount} entities × ${maxAttached})`
        );
      }

      if (
        data.decorationSpatialHead &&
        data.decorationSpatialNext &&
        data.decorationSpatialPrev &&
        data.decorationSpatialCellOf &&
        data.decorationSpatialMeta
      ) {
        DecorationSpatial.initialize(
          {
            head: data.decorationSpatialHead,
            next: data.decorationSpatialNext,
            prev: data.decorationSpatialPrev,
            cellOf: data.decorationSpatialCellOf,
            lock: data.decorationSpatialLock || null,
          },
          data.decorationSpatialMeta,
          false
        );
        this.reportLog(
          `initialized DecorationSpatial (${data.decorationSpatialMeta.gridWidth}x${data.decorationSpatialMeta.gridHeight})`
        );
      }

    }

    // Initialize BulletComponent arrays (separate bullet pool system)
    if (data.maxBullets && data.maxBullets > 0) {
      if (data.buffers?.componentData?.BulletComponent) {
        BulletComponent.initializeArrays(
          data.buffers.componentData.BulletComponent,
          data.maxBullets,
          data.buffers.componentDataByte?.BulletComponent | 0
        );
        BulletComponent.bulletCount = data.maxBullets;
        this.maxBullets = data.maxBullets;
        this.reportLog(`initialized BulletComponent for ${data.maxBullets} bullets`);
      }
      BulletPool.initialize(data.maxBullets);
      if (data.bulletFreeList && data.bulletFreeListTop) {
        BulletPool.initializeFreeList(data.bulletFreeList, data.bulletFreeListTop);
      }
      // E-129: u32 past 65 535 bullets.
      const BulletSlots = PoolSlotArray(data.maxBullets | 0);
      if (data.activeBulletsData) {
        this.activeBulletsData = new BulletSlots(data.activeBulletsData);
      }
      if (data.impactBuffer) {
        this.impactBuffer = data.impactBuffer;
      }
      this.totalLogicWorkers = data.totalLogicWorkers ?? 1;
    }

    // Initialize Joint system (Box2D-mapped distance/revolute/weld)
    if (data.joints && data.joints.enabled) {
      Joint.initializeArrays(
        data.joints.data,
        data.joints.maxJoints,
        data.joints.entityCount || 0
      );
      Joint.initialize(data.joints.maxJoints);
      Joint.initializeFreeList(data.joints.freeList, data.joints.freeListTop);
      this.reportLog(`initialized Joint system for ${data.joints.maxJoints} joints`);
    }

    if (data.fixtures && data.fixtures.enabled) {
      const maxFixturePoolSize = data.fixtures.maxFixturePoolSize | 0;
      ColliderFixture.initializeArrays(
        data.fixtures.data,
        maxFixturePoolSize,
        data.fixtures.entityCount || 0,
        data.fixtures.dataByte | 0
      );
      ColliderFixture.initialize(maxFixturePoolSize);
      ColliderFixture.initializeFreeList(data.fixtures.freeList, data.fixtures.freeListTop);
      this.reportLog(`initialized ColliderFixture pool for ${maxFixturePoolSize} fixtures`);
    }

    if (data.chains && data.chains.enabled && data.chains.data) {
      ChainPoints.lengthUnitsPerMeter = data.chains.lengthUnitsPerMeter || 100;
      ChainPoints.initializeArrays(
        data.chains.data,
        data.chains.maxChainPoints | 0,
        data.chains.entityCount || 0,
        data.chains.dataByte | 0,
      );
      this.reportLog(`initialized chain points for ${data.chains.maxChainPoints | 0} points`);
    }

    // Gameplay writes, pixi reads. The Box2D worker is not an AbstractWorker.
    if (data.meshGeom && data.meshGeom.enabled && data.meshGeom.data) {
      MeshGeometry.initializeArrays(
        data.meshGeom.data,
        data.meshGeom.maxMeshVerts | 0,
        data.meshGeom.maxMeshIndices | 0,
        data.meshGeom.entityCount | 0,
      );
      this.reportLog(`initialized MeshGeometry for ${data.meshGeom.maxMeshVerts | 0} verts`);
    }

    this._latency = bindLatencyStamp(data.buffers?.latencyStamp);
    this._frameChain = data.buffers?.frameChain ? new Int32Array(data.buffers.frameChain) : null;

    // Initialize common shared buffers using Buffer->Data naming pattern
    if (data.buffers?.inputData) {
      this.inputData = new Int32Array(data.buffers.inputData);
      if (data.keyIndexMap) {
        Keyboard.initialize(this.inputData, data.keyIndexMap);
      }
    }

    if (data.buffers?.cameraData) {
      this.cameraData = new Float32Array(data.buffers.cameraData);
      // Initialize Camera static class for entity code
      Camera.initialize(
        this.cameraData,
        this.config.canvasWidth || 800,
        this.config.canvasHeight || 600,
        cameraHeightScaleY(this.config),
      );
      // Set world bounds for camera clamping
      if (this.config.worldWidth && this.config.worldHeight) {
        Camera._setWorldBounds(this.config.worldWidth, this.config.worldHeight);
      }
    }

    // LiquidFun groups + thin emit SAB (HEAP pose bound later on box2dReady).
    if (data.buffers?.liquidFunGroups || data.buffers?.liquidFunRender) {
      LiquidFun.bindSabs({
        groups: data.buffers.liquidFunGroups || null,
        render: data.buffers.liquidFunRender || null,
        renderByte: data.buffers.liquidFunRenderByte | 0,
        maxCount: data.liquidFunMaxCount | 0,
      });
    }

    // Initialize Mouse static class (input state shared across workers)
    if (data.buffers?.mouseData) {
      Mouse.initialize(data.buffers.mouseData);
    }

    // Initialize Gamepad static class (multipad state shared across workers)
    if (data.buffers?.gamepadData) {
      Gamepad.initialize(data.buffers.gamepadData);
    }

    // Who plays (networkPlayers.js), and the way out of this worker's messages.
    Network._post = (message, transfer) => self.postMessage(message, transfer);
    Network._bind(data.buffers?.networkSeats || null);

    // Initialize Sun static class (directional light shared across workers)
    if (data.sunData) {
      Sun.initialize(data.sunData);
      // A tick may call Sun.setTimeOfDay: it reads the scene's table, as the main thread does.
      Sun.setColors(this.config.lighting?.sun?.colors);
    }

    // DX-LIGHTTICK: the lighting's live controls (lighting.updateInterval), read by pre-render and the renderer each frame.
    if (data.buffers?.lightingControl) LightingControl.bind(data.buffers.lightingControl);
    else LightingControl.unbind();
    // E-595: the renderer's live controls (renderer.atlasMipmapFilter): any thread writes them, the renderer reads them.
    if (data.buffers?.rendererControl) RendererControl.bind(data.buffers.rendererControl);
    else RendererControl.unbind();

    // Initialize Layer static class (rendering layers shared across workers)
    if (data.layerData) {
      Layer.initializeFromBuffers(data.layerData);
    }
    // GPU particle rings (particle.maxParticlesPerThread, LAYER_KIND.PARTICLES). A logic worker takes its writer slot.
    GpuParticles.initializeFromBuffers(data.gpuParticles);

    // Initialize TileMap static class (SAB-backed tile data shared across workers)
    if (data.tilemapData) {
      TileMap.initializeFromBuffers(data.tilemapData);
    }

    // Initialize neighbor data reference (single buffer - row ownership eliminates races)
    // Uses Uint16 since max entities = 65535 (fits in 16 bits)
    if (data.buffers?.neighborData) {
      this.neighborData = new (EntityIdArray())(
        data.buffers.neighborData,
        data.gridMetadata?.neighborByte | 0,
      );
    }

    // Initialize active entities list (for load-balanced processing)
    // Layout: [count, entityIdx0, entityIdx1, ...]
    // Maintained incrementally by spawn/despawn, consumed by all workers
    // Uses Uint16 since max entities = 65535 (fits in 16 bits)
    if (data.buffers?.activeEntitiesData) {
      this.activeEntitiesData = new (EntityIdArray())(data.buffers.activeEntitiesData);
      // Also set on GameObject for static access via GameObject.getAllActive()
      GameObject.activeEntitiesData = this.activeEntitiesData;
    }

    if (data.buffers?.queryVersion) {
      this.queryVersionData = new Int32Array(data.buffers.queryVersion);
    }

    // Per-type active entity lists (SABs for O(1) type-specific queries)
    // These are attached to EntityClass in createGameObjectInstances()
    if (data.buffers?.perTypeActiveLists) {
      this.perTypeActiveLists = data.buffers.perTypeActiveLists;
    }

    // Entity free lists (SABs for atomic spawn/despawn from any worker)
    // These are attached to EntityClass later after scripts load
    if (data.buffers?.entityFreeLists) {
      this.entityFreeLists = data.buffers.entityFreeLists;
      this.entityFreeListTops = data.buffers.entityFreeListTops;
    }

    // Initialize frame rate tracking buffer
    if (data.buffers?.frameRateData) {
      this.frameRateData = new Float32Array(data.buffers.frameRateData);
    }

    if (data.buffers?.clockData) {
      Time.bind(data.buffers.clockData);
    }
    if (data.buffers?.poolExhaustionData) {
      bindPoolExhaustion(data.buffers.poolExhaustionData);
    }
    // The generations come in every scene (a link waits on a reserved parent); the inboxes only with onMessage.
    Messages.bind(
      data.buffers?.messageSpawnGen
        ? { inboxes: data.buffers.messageInboxes || [], spawnGen: data.buffers.messageSpawnGen }
        : null,
      data.messageListeners === true
    );
    if (data.buffers?.frameClock && Number.isInteger(data.frameClockSlot)) {
      this._frameClock = bindFrameClock(data.buffers.frameClock);
      this._frameClockSlot = data.frameClockSlot;
      if (data.buffers.frameTotals) this._frameTotals = bindFrameTotals(data.buffers.frameTotals);
    }
    if (data.buffers?.tweenData) {
      Tween.bind(data.buffers.tweenData, data.config?.tween?.maxTweens | 0, data.globalEntityCount | 0);
    }

    // Store frame rate buffer index for writing to frameRateData
    // Note: This is different from workerIndex used by logic workers for job partitioning!
    if (data.frameRateIndex !== undefined) {
      this.frameRateIndex = data.frameRateIndex;
    }
    if (data.frameRateStride !== undefined) {
      this.frameRateStride = data.frameRateStride;
    }

    // Store registered classes (used by logic worker and potentially others)
    this.registeredClasses = data.registeredClasses || [];

    // Initialize query system for component-based entity filtering (SAB-based only)
    if (data.queries && data.buffers?.queryResults) {
      // N-303 CR-26: the page's QuerySystem class, made from its serialized data over the shared snapshots.
      const querySystem = QuerySystem.fromSerialized(
        data.queries,
        { queryResultsSAB: data.buffers.queryResults },
        this.activeEntitiesData,
        this.queryVersionData
      );

      this._publishPrecomputedActiveQueries = (frameNumber) => querySystem.publishPrecomputedActiveQueries(frameNumber);
      this._precomputedQueries = querySystem.precomputedQueries;

      Query.bindSystem(querySystem);

      this.reportLog(
        `initialized query system with ${this._precomputedQueries?.length || 0} pre-computed queries`
      );
    } else if (data.queries) {
      throw new Error('Query system requires its SAB (queryResults)');
    }

    if (data.adobeAnimateMetadata) {
      AdobeAnimRegistry.deserialize(data.adobeAnimateMetadata);
    }

    this.reportLog('finished initializing common buffers');

    // Keep a reference to neighbor data for easy access (already set above, but also from GameObject)
    // neighborData is a single SAB (row ownership). Prefer Grid.neighborData.
    if (GameObject.neighborData) {
      this.neighborData = GameObject.neighborData;
    }

    // Make camera data available to GameObject for direct access
    if (this.cameraData) {
      GameObject.cameraData = this.cameraData;
    }

    // Note: registerCoreClasses() already called earlier (before loadEntityScripts)

    // Initialize ALL components (core + custom) for ALL workers
    // Connects components to SharedArrayBuffers and makes them globally available
    // Always called: core components (Transform, RigidBody, etc.) need SAB views
    // even when no entity classes are registered (e.g. particle-only scenes)
    this.initializeAllComponents(data);

    // Boot bind: same Transform.x views as HEAP. Logic uses _weedPoseBound only for reportReady.
    if (data.weedPose?.sab) {
      bindWeedPoseFields(data.weedPose);
      this._weedPoseBound = true;
    } else {
      this._weedPoseBound = false;
    }

    // Attach per-type active list views to EntityClasses
    // Now that scripts are loaded and components initialized, EntityClasses are on self
    // This gives ALL workers access to EntityClass._activeList for O(1) getAllActive()
    if (this.perTypeActiveLists && this.registeredClasses) {
      for (const registration of this.registeredClasses) {
        const EntityClass = self[registration.name];
        const sab = this.perTypeActiveLists[registration.name];
        if (EntityClass && sab) {
          EntityClass._activeList = new (EntityIdArray())(sab);
        }
      }
    }

    // Attach entity free lists (SAB-backed) to EntityClasses
    // This enables atomic spawn/despawn from ANY worker without routing to worker-0
    if (this.entityFreeLists && this.entityFreeListTops && this.registeredClasses) {
      for (const registration of this.registeredClasses) {
        const EntityClass = self[registration.name];
        const freeListSAB = this.entityFreeLists[registration.name];
        const freeListTopSAB = this.entityFreeListTops[registration.name];
        if (EntityClass && freeListSAB && freeListTopSAB) {
          EntityClass.freeList = new (EntityIdArray())(freeListSAB);
          EntityClass.freeListTop = new Int32Array(freeListTopSAB);
        }
      }
    }

    // Initialize Grid system with shared buffers and metadata
    // ARCHITECTURE: Row-based partitioned spatial grid
    // - gridBuffer: SINGLE buffer, each spatial worker owns specific rows
    // - neighborData: SINGLE buffer, row ownership eliminates races
    // - cellSleepingBuffer: SINGLE buffer, written by misc_worker, read by all
    // Row ownership: each spatial worker owns one contiguous range of rows (spatialOwnership.js, E-586)
    // No double buffering, no Atomics, no locks - pure deterministic memory.
    if (data.gridMetadata && data.buffers?.gridBuffer) {
      // Use gridMetadata directly - it now includes maxNeighbors and maxEntitiesPerCell from scene config
      Grid.initialize(
        {
          gridBuffer: data.buffers.gridBuffer,
          neighborBuffer: data.buffers.neighborData,
          cellSleepingBuffer: data.buffers.cellSleepingBuffer,
        },
        data.gridMetadata
      );
      // this.reportLog('Grid system initialized (row-based partitioning, single buffers)');
    }

    // Initialize DebugDraw ring buffer (shared across all workers and main thread)
    if (data.buffers?.debugDrawData) {
      DebugDraw.initialize(data.buffers.debugDrawData, data.maxDebugDrawEntries || 256);
    }

    // Initialize NavGrid system (if navigation enabled)
    // Navigation buffer is shared across all workers
    // Logic workers read flowfields/paths, misc worker writes them
    if (data.buffers?.navigationData && data.config?.navigation?.enabled) {
      debugWorkerLog(`[${this.constructor.name}] Initializing NavGrid with navigation buffer`);
      NavGrid.initialize(data.buffers.navigationData, {
        worldWidth: data.config.worldWidth,
        worldHeight: data.config.worldHeight,
      });
    } else {
      debugWorkerLog(`[${this.constructor.name}] NavGrid NOT initialized - navigationData: ${!!data.buffers?.navigationData}, enabled: ${data.config?.navigation?.enabled}`);
      // this.reportLog('NavGrid initialized for pathfinding');
    }

    // Register static (pre-baked) flowfields from JSON
    if (data.staticFlowfields) {
      for (const [name, ff] of Object.entries(data.staticFlowfields)) {
        NavGrid.registerStaticFlowfield(name, ff);
      }
    }
  }

  /**
   * Scene and entity scripts read engine names from `WEED` or as globals: both are set here, before the worker
   * import()s them (loadEntityScripts).
   */
  registerCoreClasses() {
    self.WEED = WORKER_WEED;
    const names = Object.keys(WORKER_WEED);
    for (let i = 0; i < names.length; i++) {
      // self.rng is this worker's seeded generator (initSeededRandom). WEED.rng
      // is the wrapper that calls it: on self it would call itself forever.
      if (names[i] === 'rng') continue;
      // WEED.params changes with the scene; a global would keep the first value.
      if (names[i] === 'params') continue;
      self[names[i]] = WORKER_WEED[names[i]];
    }
  }

  /**
   * Initialize ALL components by collecting them from entity classes
   * This runs in ALL workers, making all components available everywhere with SharedArrayBuffer connections
   * Handles core components (Transform, RigidBody) and custom scene components
   * @param {Object} data - Initialization data containing componentPools and buffers
   */
  initializeAllComponents(data) {
    const componentData = data.buffers?.componentData;
    const componentBytes = data.buffers?.componentDataByte || null;
    const componentPools = data.componentPools;
    const totalEntityCount = data.globalEntityCount || 0;

    if (this.registeredClasses && this.registeredClasses.length > 0) {
      // Collect ALL components from all registered entity classes
      const componentClasses = collectAllComponentsFromClasses(this.registeredClasses, self);

      // Initialize component views from SharedArrayBuffers
      const initializedCount = initializeComponentViews(
        componentClasses,
        componentData,
        componentPools,
        totalEntityCount,
        componentBytes
      );

      // Make all components globally available for dynamic lookups
      exposeComponentsGlobally(componentClasses, self);

      if (componentClasses.size > 0) {
        this.reportLog(
          `initialized ${initializedCount}/${componentClasses.size} component classes with SharedArrayBuffers`
        );
      }
    }

    // Always initialize dense cores if buffers exist, even when no entity uses them.
    // Workers receive componentPools as { name: { count, componentId } } (no ComponentClass ref).
    // Without this, scenes whose entities don't use RigidBody/Collider crash in spatial/physics/logic
    // because those workers access .active, pose/vel fields etc. which are undefined typed arrays.
    const coreComponents = [Transform, RigidBody, Collider, SpriteRenderer, MeshRenderer, AdobeAnimComponent];
    for (const ComponentClass of coreComponents) {
      const name = ComponentClass.name;
      const buffer = componentData?.[name];
      const pool = componentPools?.[name];
      if (buffer) {
        const alreadyInit = ComponentClass.active && ComponentClass.active.length === totalEntityCount;
        if (!alreadyInit) {
          ComponentClass.initializeArrays(buffer, totalEntityCount, (componentBytes && componentBytes[name]) | 0);
          if (pool?.componentId !== undefined) ComponentClass.componentId = pool.componentId;
        }
      }
    }

    // Optional SoA: connect when allocated, else drop stale views from a prior scene
    const optionalComponents = [
      AdobeAnimComponent,
      LpcAnimComponent,
      LightEmitter,
      ShadowCaster,
      VolumeShadowCaster,
      DirectionalSprite,
      FlashComponent,
      LightOccluder,
      PlayerInput,
    ];
    for (const ComponentClass of optionalComponents) {
      const name = ComponentClass.name;
      const buffer = componentData?.[name];
      const pool = componentPools?.[name];
      if (buffer) {
        const alreadyInit = ComponentClass.active && ComponentClass.active.length === totalEntityCount;
        if (!alreadyInit) {
          ComponentClass.initializeArrays(buffer, totalEntityCount, (componentBytes && componentBytes[name]) | 0);
          if (pool?.componentId !== undefined) ComponentClass.componentId = pool.componentId;
        }
      } else {
        ComponentClass.clearArrays();
        ComponentClass.componentId = null;
      }
    }
  }

  /**
   * Bind the published physics pose's ring (all workers; same SABs).
   * @param {{ sync: SharedArrayBuffer, data: SharedArrayBuffer[], dataByte: number[], capacity: number }|null|undefined} pose
   */
  _bindPosePublish(pose) {
    this.poseSync = null;
    this.poseBuffers = [null, null, null, null, null, null];
    this.poseCapacity = 0;
    if (!pose?.sync || !pose.data || pose.data.length !== POSE_SLOTS) {
      bindPoseSlotBuffers(null);
      return;
    }
    const n = pose.capacity | 0;
    if (!(n > 0)) {
      bindPoseSlotBuffers(null);
      return;
    }
    this.poseCapacity = n;
    this.poseSync = new Int32Array(pose.sync);
    // 4 channels: x,y,rotC,rotS - must mirror weedjsPost.js bindPosePublish
    // (physics-worker-side writer of this same SAB layout), from each buffer's byte.
    for (let i = 0; i < POSE_SLOTS; i++) {
      const sab = pose.data[i];
      const at = pose.dataByte[i] | 0;
      this.poseBuffers[i] = {
        x: new Float32Array(sab, at, n),
        y: new Float32Array(sab, at + n * 4, n),
        rotC: new Float32Array(sab, at + n * 8, n),
        rotS: new Float32Array(sab, at + n * 12, n),
      };
    }
    bindPoseSlotBuffers(pose);
  }

  /**
   * Pin published pose views on this._poseX/Y/rotC/rotS.
   * @param {boolean} [consume=false] - If true, store sync[1] (pre_render only).
   * @param {number} [readyOverride] - If a number (including 0), pin that generation
   *   and skip Atomics.load(poseSync). Pixi passes the render-queue stamp.
   */
  _latchPose(consume = false, readyOverride) {
    this._poseX = null;
    this._poseY = null;
    this._poseRotC = null;
    this._poseRotS = null;
    this._poseReadyFrame = 0;
    if (!this.poseBuffers[0]) return;
    const ready = readyOverride !== undefined && readyOverride !== null
      ? readyOverride | 0
      : (this.poseSync ? Atomics.load(this.poseSync, 0) : 0);
    if (!(ready > 0)) return;
    const buf = this.poseBuffers[poseSlotOf(ready)];
    this._poseX = buf.x;
    this._poseY = buf.y;
    this._poseRotC = buf.rotC;
    this._poseRotS = buf.rotS;
    this._poseReadyFrame = ready;
    if (ready >= 2) {
      const prevBuf = this.poseBuffers[poseSlotOf(ready - 1)];
      this._prevPoseX = prevBuf.x;
      this._prevPoseY = prevBuf.y;
      this._prevPoseRotC = prevBuf.rotC;
      this._prevPoseRotS = prevBuf.rotS;
    } else {
      this._prevPoseX = null;
      this._prevPoseY = null;
      this._prevPoseRotC = null;
      this._prevPoseRotS = null;
    }
    if (consume && this.poseSync) Atomics.store(this.poseSync, 1, ready);
  }

  initSeededRandom(seed, workerId) {
    if (seed == null || seed == undefined) {
      seed = Date.now();
    }
    self.rng = seededRandom(seed, workerId ?? 'worker');
    // Also make it available globally without 'self.' prefix for entity code
    globalThis.rng = self.rng;
  }

  /**
   * SST-1: the worker's start, from the scene's 'boot' message, sent right after the worker was made and before any
   * asset loads: { workerName, config, engineWasm, pageOrigin, sceneParams, scriptsToLoad, scriptTexts } (the
   * renderer's also carries its canvas). This default hands engine.wasm to the kernel loader (SST-2), keeps the config (init's replaces
   * it) and starts the game scripts, so their import or evaluation runs while the page loads the assets: the engine
   * names on self first, and the page's params (a scene module may read WEED.params at its top level). Every script is
   * a native import() of its URL; an inline scene script comes as module text (scriptTexts). It does not wait for
   * them: init does (_loadGameScripts). A subclass that starts more calls super.boot(data) first.
   * @param {object} data the 'boot' message
   */
  async boot(data) {
    useEngineWasmModule(data.engineWasm);
    this.config = data.config || {};
    bindWorkerSceneConfig(this.config);
    if (data.pageOrigin) self.__weedPageOrigin = data.pageOrigin;
    const scripts = data.scriptsToLoad;
    if (!Array.isArray(scripts) || scripts.length === 0) return;
    setSceneParams(data.sceneParams);
    this.registerCoreClasses();
    keepScriptRecords();
    this._bootScriptList = scripts.slice();
    this._bootScripts = loadEntityScripts(this._bootScriptList, null, null, data.scriptTexts || null).then(() => {
      loadMark('boot scripts');
    });
    // Init reports its failure (_loadGameScripts).
    this._bootScripts.catch(() => {});
  }

  /**
   * The game scripts init names: the ones boot started are awaited, the rest (a script only init adds) loaded now.
   * @param {string[]} [scriptsToLoad]
   */
  async _loadGameScripts(scriptsToLoad, scriptTexts = null) {
    let rest = scriptsToLoad || [];
    if (this._bootScripts !== null) {
      await this._bootScripts;
      const started = new Set(this._bootScriptList);
      rest = rest.filter((url) => !started.has(url));
    }
    if (rest.length > 0) await loadEntityScripts(rest, null, null, scriptTexts);
    loadMark('entity scripts');
  }

  /**
   * Handle incoming messages from Scene
   * @param {MessageEvent} e - Message event
   */
  async handleMessage(e) {
    const { msg } = e.data;

    switch (msg) {
      case 'boot':
        loadMark('boot');
        this._bootPromise = this.boot(e.data);
        // A failed boot is reported by the init that waits for it, not as an unhandled rejection before.
        this._bootPromise.catch(() => {});
        break;

      case 'engineWasm':
        // SST-2: the page's compile of engine.wasm, when it ended after this worker's boot.
        useEngineWasmModule(e.data.engineWasm);
        break;

      case 'init':
        loadMark('init');
        debugWorkerLog(`[${this.constructor.name}] Received 'init' message, starting initialization...`);
        if (e.data.pageOrigin) {
          self.__weedPageOrigin = e.data.pageOrigin;
        }
        this.initSeededRandom(
          e.data.config.seed,
          e.data.workerName ?? e.data.frameRateIndex ?? e.data.workerIndex ?? 'worker'
        );
        this.isPaused = true; // Keep paused until "start" message
        debugWorkerLog(`[${this.constructor.name}] Initializing common buffers...`);
        await this.initializeCommonBuffers(e.data);
        loadMark('common buffers');
        debugWorkerLog(`[${this.constructor.name}] Common buffers initialized, setting up worker ports...`);
        this.initializeWorkerPorts(e.data.workerPorts); // Initialize direct worker communication
        debugWorkerLog(`[${this.constructor.name}] Worker ports initialized, calling worker-specific initialize()...`);
        await this.initialize(e.data);
        // SST-1: a boot that failed fails the init (a subclass's initialize may have waited for it already).
        if (this._bootPromise !== null) await this._bootPromise;
        loadMark('initialized');
        debugWorkerLog(`[${this.constructor.name}] Worker-specific initialize() completed`);
        // Logic defers reportReady until box2dReady (hot fields bound before onSpawned).
        if (this.shouldReportReadyAfterInit()) {
          debugWorkerLog(`[${this.constructor.name}] calling reportReady()...`);
          this.reportReady();
          debugWorkerLog(`[${this.constructor.name}] reportReady() called, waiting for 'start' message...`);
        } else {
          debugWorkerLog(`[${this.constructor.name}] deferring reportReady until box2dReady`);
        }
        break;

      case 'start':
        // All workers are ready, start the game loop
        this.reportLog('received start signal, beginning game loop');
        this.startGameLoop(e.data.paused === true);
        break;

      case 'pause':
        this.pause();
        break;

      case 'resume':
        this.resume();
        break;

      case 'barrier':
        // Messages run only between frames, so this reply (sent after a
        // 'pause') proves the worker is idle. See Scene.pauseAndSettle.
        self.postMessage({ msg: 'barrierDone', id: e.data.id | 0 });
        break;

      case 'step': {
        const dt = Number(e.data.deltaTime);
        this._injectedDeltaTime = dt > 0 ? dt : 16.67;
        // Run one frame whatever the pause state is, then put it back exactly as
        // it was. Restoring only under manualStep left a `step` sent to a
        // running, paused worker silently un-pausing it for good.
        const wasPaused = this.isPaused;
        this.isPaused = false;
        this._runFrame(false);
        this._injectedDeltaTime = 0;
        this.isPaused = wasPaused;
        this.afterManualStep();
        self.postMessage({ msg: 'stepDone', id: e.data.id | 0 });
        break;
      }

      case 'resize': {
        const { width, height } = e.data;
        this.canvasWidth = width;
        this.canvasHeight = height;
        this.config.canvasWidth = width;
        this.config.canvasHeight = height;
        Camera.canvasWidth = width;
        Camera.canvasHeight = height;
        this.onResize(width, height);
        break;
      }

      case 'unseen':
        this.setUnseen(!!e.data.value, !!e.data.beats);
        break;

      case 'presenting':
        this.setPresenting(!!e.data.value);
        break;

      case 'rebindSurface':
        this.rebindSurface();
        break;

      case 'reset':
        // SST-9: the scene ended and the page keeps this worker for the next one.
        await this._resetForNextScene();
        break;

      case 'hotSwap':
        this.hotSwap(e.data).then((result) => {
          self.postMessage({ msg: 'hotSwapResult', id: e.data.id, worker: this.constructor.name, ...result });
        });
        break;

      default:
        this.handleCustomMessage(e.data);
        break;
    }
  }

  /**
   * SST-9: the scene this worker ran ended and the page keeps the worker for the next one (GameEngine keepWorkers). The
   * worker stops, lets go of what the scene made (releaseSceneResources, each worker's own), closes its ports, clears
   * the engine's module state (engineModuleReset.js) and the names the scene put on the worker global, and a new
   * instance of its class takes over the global's messages: the next scene's 'boot' and 'init' find the worker as a new
   * one, with its code, its compiled modules and what releaseSceneResources keeps. Replies 'resetDone'.
   */
  async _resetForNextScene() {
    this.isPaused = true;
    this._clearFrameSchedulers();
    let error = null;
    try {
      await this.releaseSceneResources();
    } catch (e) {
      error = e;
    }
    for (const port of this.workerPorts.values()) port?.close?.();
    this.workerPorts.clear();
    const componentClasses = [...collectAllComponentsFromClasses(this.registeredClasses, self).values()];
    const entityClasses = [];
    for (const info of this.registeredClasses || []) {
      const C = self[info.name];
      if (typeof C === 'function') entityClasses.push(C);
    }
    resetEngineModules(entityClasses, componentClasses, self.rng);
    const scope = this.self;
    let instanceKey = null;
    for (const key of Reflect.ownKeys(scope)) {
      if (scope[key] === this) instanceKey = key;
      if (!workerGlobalKeys.has(key)) Reflect.deleteProperty(scope, key);
    }
    const next = new this.constructor(scope);
    if (instanceKey !== null) scope[instanceKey] = next;
    scope.postMessage({ msg: 'resetDone', error: error ? String(error?.stack || error) : null });
  }

  /**
   * SST-9: what this worker made for its scene, released before the worker is kept for the next (_resetForNextScene).
   * A worker that holds no more than its shared memories' views and its instance's fields has nothing to do here.
   */
  async releaseSceneResources() {}

  /**
   * Debug hot swap (core/debug/hotSwap.js): load the new version of a game script
   * and copy its code onto the classes this worker runs. A file this worker never
   * loaded (the page's own script, a bundle) is none of the scene's: the page reloads.
   * @param {{ url: string, version: number }} data
   * @returns {Promise<{ swapped: string[], reload: string|null }>}
   */
  async hotSwap({ url, version }) {
    if (loadedScriptUrl(url) === null) return { swapped: [], reload: `${url} is not one of the scene's scripts` };
    try {
      // The module the worker runs (import() of the same URL is its own module map's entry), then the new version's.
      const oldNs = await nativeImport(url);
      const freshNs = await nativeImport(hotModuleUrl(url, version));
      return swapModule(oldNs, freshNs);
    } catch (error) {
      return { swapped: [], reload: `could not load the new ${url} (${error && error.message})` };
    }
  }

  /**
   * Whether to post workerReady at end of init.
   * LogicWorker returns false — it reports ready after box2dReady + GameObject construction.
   */
  shouldReportReadyAfterInit() {
    return true;
  }

  /**
   * Report to Scene that this worker is ready
   * Called automatically after initialization completes (unless deferred)
   */
  reportReady() {
    this.reportLog('initialization complete, signaling ready');
    debugWorkerLog(`${this.constructor.name}: Sending workerReady message`);
    loadMark('ready');
    // SST-0: this worker's load marks go to the page with its ready message.
    self.postMessage({ msg: 'workerReady', worker: this.constructor.name, loadMarks: takeLoadMarks() });
  }

  /**
   * Initialize MessagePorts for direct worker-to-worker communication
   * Called during init with ports object from Scene
   * @param {Object} ports - Object mapping worker names to MessagePorts
   */
  initializeWorkerPorts(ports) {
    this.reportLog('initializing worker ports');
    if (!ports) return;

    Object.entries(ports).forEach(([workerName, port]) => {
      this.workerPorts.set(workerName, port);

      // Setup message handler for this port
      port.onmessage = (e) => {
        this.handleWorkerMessage(workerName, e.data);
      };
    });

    // If this worker has a port to the misc worker, configure NavGrid to use it
    // Logic workers use this to send pathfinding requests to the misc worker
    if (this.workerPorts.has('misc')) {
      debugWorkerLog(`[${this.constructor.name}] Setting NavGrid port to misc worker`);
      NavGrid.setNavWorkerPort(this.workerPorts.get('misc'));
    } else {
      debugWorkerLog(`[${this.constructor.name}] No misc port found. Available ports:`, Array.from(this.workerPorts.keys()));
    }

    // console.log(
    //   `${this.constructor.name}: Connected to workers:`,
    //   Array.from(this.workerPorts.keys())
    // );
  }

  /**
   * Send data directly to another worker via MessagePort
   * This bypasses the main thread for faster communication
   * @param {string} workerName - Target worker name ('renderer', 'logic0', 'misc', 'physics', …)
   * @param {Object} data - Data to send
   * @returns {boolean} True when the message was posted, false when no port exists
   */
  sendDataToWorker(workerName, data) {
    const port = this.workerPorts.get(workerName);
    if (!port) {
      console.warn(
        `${this.constructor.name}: No port to worker "${workerName}". Available:`,
        Array.from(this.workerPorts.keys())
      );
      return false;
    }
    port.postMessage(data);
    return true;
  }

  /**
   * Handle messages from other workers (via MessagePort)
   * Override in subclass for custom handling, or handle in handleCustomMessage
   * @param {string} fromWorker - Name of sender worker
   * @param {Object} data - Message data
   */
  handleWorkerMessage(fromWorker, data) {
    // Default implementation - subclasses can override
    // Or just pass to handleCustomMessage for unified handling
    if (data && typeof data === 'object') {
      data._fromWorker = fromWorker;
      this.handleCustomMessage(data);
      return;
    }

    this.handleCustomMessage({
      data,
      _fromWorker: fromWorker,
    });
  }

  /**
   * Pause the worker
   */
  pause() {
    this.isPaused = true;
    this._clearFrameSchedulers();
  }

  /**
   * Resume the worker
   */
  resume() {
    // Running already: its loop goes on (a second gameLoop here would be a second loop).
    if (!this.isPaused) return;
    this.isPaused = false;
    this.lastFrameTime = performance.now(); // Reset timing to avoid large delta
    // The pause is not scheduler idle: the first frame after it reports 0 (M4).
    this._lastFrameEndAt = 0;

    if (!this.usesCustomScheduler) {
      this.gameLoop(true);
    }
    // If using custom scheduler, it will continue calling gameLoop automatically
  }

  /** Canvas present on/off. Renderer overrides; other workers no-op. */
  setPresenting(_on) {}

  /** Reconfigure the GPU swapchain. Renderer overrides; other workers no-op. */
  rebindSurface() {}

  // ==========================================
  // ABSTRACT METHODS - Must be implemented by subclasses
  // ==========================================

  /**
   * Initialize the worker with data from Scene
   * @abstract
   * @param {Object} data - Initialization data
   */
  async initialize(data) {
    throw new Error('initialize() must be implemented by subclass');
  }

  /**
   * Update logic called each frame
   * @abstract
   * @param {number} deltaTime - Time since last frame in milliseconds
   * @param {number} dtRatio - Delta time ratio normalized to 60fps
   * @param {boolean} resuming - Whether we're resuming from pause
   */
  update(deltaTime, dtRatio, resuming) {
    throw new Error('update() must be implemented by subclass');
  }

  /**
   * Called after canvas dimensions are updated on resize.
   * Override in subclasses that need extra resize logic (e.g. pixi_worker resizes the renderer).
   * @param {number} width - New canvas width
   * @param {number} height - New canvas height
   */
  onResize(width, height) {
    // Override in subclass if needed
  }

  /**
   * Handle custom messages not covered by standard messages
   * @param {Object} data - Message data
   */
  handleCustomMessage(data) {
    if (data?.msg === 'box2dReady' && data.channelOffsets) {
      // The same memory as the posted heap: its offsets hold there (Box2D's memory does not grow).
      bindBox2dHotFields(this._box2dHeap ? { ...data, sab: this._box2dHeap } : data);
      if (data.commandSab) {
        bindCommandRing(data.commandSab, Transform.life);
      }
      if (data.queryAabbSab) {
        bindQueryAabbSab(data.queryAabbSab);
      }
      if (data.overlapCircleSab) {
        bindOverlapCircleSab(data.overlapCircleSab);
      }
      if (data.rayCastSab) {
        bindRayCastSab(data.rayCastSab);
      }
      if (data.castRayAllSab) {
        bindCastRayAllSab(data.castRayAllSab);
      }
      if (data.liquidFunQuerySab) {
        bindLiquidFunQuerySab(data.liquidFunQuerySab);
      }
      if (data.liquidFunExtractSab) {
        bindLiquidFunExtractSab(data.liquidFunExtractSab);
      }
      if (data.liquidFunUserDataListSab) {
        bindLiquidFunUserDataListSab(data.liquidFunUserDataListSab);
      }
      if (data.movedSab) {
        bindMovedBodies(data.movedSab);
      }
      if (data.liquidFunHeap) {
        LiquidFun.bindHeapPose(this._liquidFunHeapPayload(data.liquidFunHeap));
      }
    } else if (data?.msg === 'liquidFunHeap' && data.liquidFunHeap) {
      LiquidFun.bindHeapPose(this._liquidFunHeapPayload(data.liquidFunHeap));
    }
  }

  /**
   * A LiquidFun heap payload on this worker's own handle of Box2D's memory when the engine block is in it, as
   * bindBox2dHotFields binds the bodies: the posted SharedArrayBuffer is another object for the same memory, and
   * a kernel on the block reads a column only when its view is of that memory's buffer (pre-render's LiquidFun rows).
   */
  _liquidFunHeapPayload(payload) {
    return this._box2dHeap ? { ...payload, sab: this._box2dHeap } : payload;
  }
}

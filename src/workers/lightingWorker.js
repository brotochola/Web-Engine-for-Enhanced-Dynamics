// lightingWorker.js - the lighting worker (docs/internal/LIGHTING_WORKER_PLAN.md, LW-5, LW-6)
//
// The light's CPU work, behind the sprites: the shadow casters' rows (the keyed caster scan, the lamps' stamp rows, the
// lights' ids: src/render/shadowPack.js) into a light slot (src/render/lightSlots.js), and the walls' sweep
// (src/render/visibility/wallRowsPass.js) into the walls' row buffers. Pre-render does none of it: it publishes the
// render queue, and this worker takes the newest published frame at its next step (src/render/lightQueueSlots.js: the
// slot's rows, and the light pass's inputs the slot carries), on its own schedule, and Pixi draws the light frame it
// finished during the vsync before (the rows' age, 2 in the steady state).
//
// - The schedule: at lighting.updateInterval N the shadows are packed from published frame P when (P + 2) % N === 0 and
//   the walls swept when (P + 2) % N === 1, so they arrive for the frames the renderer draws the maps and the light on
//   (lightTick.js); both every frame at N = 1. Lockstep (a 'step' message) packs the frame pre-render just published
//   for the renderer's frame after it (age 0): the schedule's frame is P itself, as pre-render's was.
// - The guard: P's slot is the one frame P + 2 is written into. After the scan, a begun frame of P + 2 or more
//   (renderQueueSync[2]) says the slot may have been rewritten under it: the pack is thrown away, counted, and the last
//   light frame stays; the next step packs whatever the schedule says.
// - The renderer's request (LightingControl.LIGHT_REQUEST: a camera jump, a resize, a resume) packs and sweeps at the
//   next step whatever the schedule says; so does a pack or sweep thrown away or skipped before.
//
// A scene has one when its light is on with shadows or walls (src/util/lightingWorkerRule.js, decided once at load): no
// config key turns it on or off. It steps on each publish of the render queue (it waits on the ready word pre-render
// notifies, LW-8), not on the display's frame, and reads no fixedFps or noLimitFPS: a config section of its own would be
// a public knob.

import { AbstractWorker } from './abstractWorker.js';
import { LIGHTING_STATS, createStatsWriter } from '../util/workersUtils.js';
import { LIGHT_FOLLOW_MAX_PX, LightingControl } from '../core/lightingControl.js';
import { LightQueueSlots } from '../render/lightQueueSlots.js';
import { ShadowPack } from '../render/shadowPack.js';
import { WallRowsPass, WALLS_PUBLISHED, WALLS_TORN } from '../render/visibility/wallRowsPass.js';
import { WallPoseLatch } from '../render/visibility/wallPoseLatch.js';
import { VisibleLights } from '../render/visibleLights.js';
import {
  LIGHT_STATE_WORDS, emptyLightSlotViews, lightSlotPublish, lightSlotToWrite, writeLightSlotHeader,
} from '../render/lightSlots.js';
import { bindLightPass } from './lightingWorkerBind.js';

const EMPTY_U16 = new Uint16Array(0);
const EMPTY_LIGHT_SLOT = emptyLightSlotViews();

/** The frames between the queue frame the worker reads and the renderer's frame that draws its light (free running). */
const FREE_RUNNING_LAG = 2;

/**
 * LW-8: the longest a wait for pre-render's next publish lasts before it is armed again (ms). A scene whose pre-render
 * stopped publishing costs one wake a half second, and a wait a pause or the scene's end left behind is let go within it.
 */
const PUBLISH_WAIT_MS = 500;
const HAS_WAIT_ASYNC = typeof Atomics.waitAsync === 'function';

class LightingWorker extends AbstractWorker {
  constructor(selfRef) {
    super(selfRef);

    // It creates no game objects and reads no input: no edge flags to update.
    this.needsGameScripts = false;
    // Its row of the scene's lightingStats (LIGHTING_STATS), bound at init; empty until then.
    this.stats = new Float32Array(0);

    // ---- The render queue it reads behind pre-render, and the newest frame it stepped on (0: none).
    this._queue = new LightQueueSlots();
    this._lastFrame = 0;
    /** Whether the scene has a camera (cameraData): without one the walls' lights are culled at zoom 1 at 0, 0. */
    this._hasCamera = false;

    // ---- The shadows: the pass, the two light slots it writes (lightSlots.js) and their state line, whether the scene
    // has them, the entities' frames (the emit's region), and a pack owed (thrown away or skipped: the next step packs).
    this._shadowPack = new ShadowPack();
    this._lightSlotViews = [EMPTY_LIGHT_SLOT, EMPTY_LIGHT_SLOT];
    this._lightState = new Int32Array(LIGHT_STATE_WORDS);
    this._shadowsOn = false;
    this._entityFrames = EMPTY_U16;
    this._packOwed = false;

    // ---- The walls: the sweep, the pose it reads (the newest physics publish, latched), the lights it sweeps (its own
    // list, from the queue slot's camera: [count, entity...]), whether the scene has walls, and a sweep owed.
    this._wallRows = new WallRowsPass();
    this._poses = new WallPoseLatch();
    this._visibleLights = new VisibleLights();
    this._wallLights = new Uint32Array(1);
    this._wallsOn = false;
    this._sweepOwed = false;

    // ---- The step's timers (with collectDetailedStats; doubles) and the counters since the scene started.
    this.shadowQTimeThisFrame = -0;
    this.stampLightsTimeThisFrame = -0;
    this.visibilityTimeThisFrame = -0;
    this.packsDropped = 0;
    this.packsHeld = 0;
    this.packsForced = 0;
    this.sweepsDropped = 0;

    // ---- LW-8: the step's wake, the publish's (scheduleNextFrame). A pause and the scene's end move it on: a wait armed
    // before them does nothing when it ends.
    this._wakeGen = 0;
  }

  /**
   * LW-8: the next step at pre-render's next publish of the render queue, not at the display's next frame. On its own
   * requestAnimationFrame the worker saw two publishes between two of its frames now and then and stepped on the newest;
   * at lighting.updateInterval 2 the one it missed was the frame the schedule packs, and the next pack's rows were drawn
   * 3 frames old (46 of 1852 map frames in Predator's heavy case, over LW-8's 1 %). A publish during the step steps at
   * once, in a task of its own (the messages between frames still run). Without a queue bound (a test's bare init) or
   * Atomics.waitAsync it steps with the display, as the other workers do.
   */
  scheduleNextFrame() {
    if (!HAS_WAIT_ASYNC || !this._queue.bound) {
      super.scheduleNextFrame();
      return;
    }
    const wait = this._queue.waitForPublish(this._lastFrame, PUBLISH_WAIT_MS);
    if (!wait.async) {
      this.timeoutId = setTimeout(this._fixedTick, 0);
      return;
    }
    const gen = this._wakeGen;
    wait.value.then((result) => this._published(gen, result));
  }

  /** A wait scheduleNextFrame armed ended: the step, or the wait again after its time ran out; nothing after a pause. */
  _published(gen, result) {
    if (gen !== this._wakeGen) return;
    if (result === 'timed-out') this.scheduleNextFrame();
    else this.gameLoop();
  }

  _clearFrameSchedulers() {
    super._clearFrameSchedulers();
    this._wakeGen++;
  }

  /** No section of its own: it steps on the render queue's publish. */
  _frameRateConfigSection() {
    return null;
  }

  async initialize(data) {
    this._releaseScene();
    if (data.buffers?.lightingStats) this.stats = createStatsWriter(data.buffers.lightingStats, LIGHTING_STATS);
    this._hasCamera = this.cameraData !== null;
    // The render queue it reads behind pre-render (none: a scene without one, a test's bare init: every step does
    // nothing), and the passes on what the scene has.
    this._queue.bind(data.renderQueue);
    const bound = await bindLightPass(this, data);
    this._shadowsOn = bound.shadows;
    this._wallsOn = bound.walls;
  }

  /**
   * The newest queue frame pre-render published, if this worker has not stepped on it: its inputs read, then the shadows
   * and the walls as the schedule (or a request, or a pack owed) says.
   */
  update() {
    this.shadowQTimeThisFrame = 0;
    this.stampLightsTimeThisFrame = 0;
    this.visibilityTimeThisFrame = 0;
    const queue = this._queue;
    if (!queue.bound) return;
    const frame = queue.ready();
    if (frame <= this._lastFrame) return;
    this._lastFrame = frame;
    const schedule = frame + (this._injectedDeltaTime > 0 ? 0 : FREE_RUNNING_LAG);
    const interval = LightingControl.frameInterval;
    const asked = LightingControl.takeLightRequest();
    const input = this._shadowPack.input;
    const pieces = queue.readInputs(frame, input.camera, input.canvas);
    // The inputs were read from a slot pre-render may have begun to rewrite: neither half uses them.
    const torn = queue.torn(frame);
    const detail = this.collectDetailedStats;
    let started = 0;
    if (this._shadowsOn) {
      if (detail) started = performance.now();
      this._packShadows(frame, schedule, interval, asked, pieces, torn);
      if (detail) this.shadowQTimeThisFrame = performance.now() - started;
    }
    if (this._wallsOn) {
      if (detail) started = performance.now();
      this._sweepWalls(frame, schedule, interval, asked, torn);
      if (detail) this.visibilityTimeThisFrame = performance.now() - started;
    }
  }

  /**
   * The shadows from queue frame `frame` into the light slot lightSlotToWrite names, when the schedule (`schedule`, at
   * `interval`) says, or forced (`asked`, or a pack owed). The slot's header (the counts and flags, the queue frame, the
   * camera) and its publish after a pack the guard keeps. A slot the renderer holds is not written: nothing packed,
   * counted, owed. A keyed scan that declined publishes nothing (the last light frame stands, said once). With the
   * shadows off each step publishes an empty pack (ShadowPack.packsEmpty), so the maps stop drawing.
   */
  _packShadows(frame, schedule, interval, asked, pieces, torn) {
    const pack = this._shadowPack;
    const input = pack.input;
    input.frame = schedule;
    input.interval = interval;
    input.force = false;
    const scheduled = pack.due() || pack.packsEmpty();
    const force = asked || this._packOwed;
    if (!scheduled && !force) return;
    if (torn) {
      this.packsDropped++;
      this._packOwed = true;
      return;
    }
    const state = this._lightState;
    const slot = lightSlotToWrite(state, 0);
    if (slot < 0) {
      this.packsHeld++;
      this._packOwed = true;
      return;
    }
    const dst = this._lightSlotViews[slot];
    input.force = force;
    input.dst = dst;
    input.q = this._queue.rows(frame);
    input.entityFrames = this._entityFrames;
    input.pieces = pieces;
    input.collectDetailedStats = this.collectDetailedStats;
    const res = pack.pack();
    this.stampLightsTimeThisFrame = pack.stampLightsTimeThisFrame;
    if (!res.packed) return;
    if (this._queue.torn(frame)) {
      this.packsDropped++;
      this._packOwed = true;
      return;
    }
    writeLightSlotHeader(dst, res, frame, input.camera);
    lightSlotPublish(state, 0, slot);
    this._packOwed = false;
    if (!scheduled) this.packsForced++;
  }

  /**
   * The walls from the lights in view of queue frame `frame`'s camera, at the newest physics pose, when the schedule says
   * or forced (as _packShadows). A sweep whose poses physics rewrote while it ran publishes nothing: counted, owed.
   *
   * LW-7: the list reaches LIGHT_FOLLOW_MAX_PX canvas px past the view (world px at the slot's zoom). The renderer draws
   * the rows a frame or two later, with a camera that much further on at most before it computes the light again, and it
   * holds a lamp no sweep looked at dark (PixiLighting.holdUnsweptLamps): without the margin a lamp scrolling into its view
   * stayed dark for the frames until the worker's camera caught up.
   */
  _sweepWalls(frame, schedule, interval, asked, torn) {
    const walls = this._wallRows;
    const force = asked || this._sweepOwed;
    if (!walls.due(schedule, interval, force)) return;
    if (torn) {
      this.sweepsDropped++;
      this._sweepOwed = true;
      return;
    }
    const input = this._shadowPack.input;
    const canvas = input.canvas;
    const camera = input.camera;
    const zoom = this._hasCamera && camera[0] > 0 ? camera[0] : 1;
    this._visibleLights.collect(this._wallLights, camera, canvas[0], canvas[1], this._hasCamera, null, LIGHT_FOLLOW_MAX_PX / zoom);
    this._poses.latch();
    const code = walls.run(this._wallLights, schedule, interval, force);
    if (code === WALLS_TORN) {
      this.sweepsDropped++;
      this._sweepOwed = true;
    } else if (code === WALLS_PUBLISHED) {
      this._sweepOwed = false;
    }
  }

  reportFPS() {
    if (this.stats.length === 0) return;
    this._writeFrameMeters(LIGHTING_STATS);
    const stats = this.stats;
    stats[LIGHTING_STATS.PACKS_DROPPED] = this.packsDropped;
    stats[LIGHTING_STATS.PACKS_HELD] = this.packsHeld;
    stats[LIGHTING_STATS.PACKS_FORCED] = this.packsForced;
    stats[LIGHTING_STATS.SWEEPS_DROPPED] = this.sweepsDropped;
    if (!this.collectDetailedStats) return;
    stats[LIGHTING_STATS.MSG_MS] = this.messageTimeThisFrame;
    stats[LIGHTING_STATS.SHADOW_Q_MS] = this.shadowQTimeThisFrame;
    // STAMP_LIGHTS_MS is contained in SHADOW_Q_MS; do not add them.
    stats[LIGHTING_STATS.STAMP_LIGHTS_MS] = this.stampLightsTimeThisFrame;
    stats[LIGHTING_STATS.VISIBILITY_MS] = this.visibilityTimeThisFrame;
  }

  /** SST-9: the scene ends: its views, kernels, queries and memories go (_releaseScene). */
  async releaseSceneResources() {
    this._releaseScene();
  }

  /**
   * What a scene bound, let go of (at its end, and first at every init): the queue's views, the passes with their
   * kernels, their regions' views and the LightEmitter queries (new ones: a pass holds them in its fields), the walls'
   * visibility memory and kernels (WallRowsPass.unbind), the pose views, the light slots' views and state line.
   */
  _releaseScene() {
    this._queue.unbind();
    this._lastFrame = 0;
    this._shadowPack = new ShadowPack();
    this._lightSlotViews = [EMPTY_LIGHT_SLOT, EMPTY_LIGHT_SLOT];
    this._lightState = new Int32Array(LIGHT_STATE_WORDS);
    this._shadowsOn = false;
    this._entityFrames = EMPTY_U16;
    this._packOwed = false;
    this._wallRows.unbind();
    this._poses.unbind();
    this._visibleLights = new VisibleLights();
    this._wallLights = new Uint32Array(1);
    this._wallsOn = false;
    this._sweepOwed = false;
  }
}

self.lightingWorker = new LightingWorker(self);

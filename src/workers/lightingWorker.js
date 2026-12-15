// lightingWorker.js - the lighting worker (docs/internal/LIGHTING_WORKER_PLAN.md, LW-5)
//
// The worker that will do the light's CPU work one or two frames behind the sprites (the shadow casters' rows, the
// lights' list for the stamp, the walls' sweep: LW-6 moves them here from pre-render). For now it starts, steps and does
// nothing: the worker kind, its stats, its frame-clock slot and its place in the scene's lists, measured on its own.
//
// A scene has one when its light is on with shadows or walls (src/util/lightingWorkerRule.js, decided once at load): no
// config key turns it on or off. It steps with the display (its own requestAnimationFrame) and reads no fixedFps or
// noLimitFPS: a config section of its own would be a public knob.

import { AbstractWorker } from './abstractWorker.js';
import { LIGHTING_STATS, createStatsWriter } from '../util/workersUtils.js';

class LightingWorker extends AbstractWorker {
  constructor(selfRef) {
    super(selfRef);

    // It creates no game objects and reads no input: no edge flags to update.
    this.needsGameScripts = false;
    // Its row of the scene's lightingStats (LIGHTING_STATS), bound at init; empty until then.
    this.stats = new Float32Array(0);
  }

  /** No section of its own: it steps with the display. */
  _frameRateConfigSection() {
    return null;
  }

  async initialize(data) {
    if (data.buffers?.lightingStats) this.stats = createStatsWriter(data.buffers.lightingStats, LIGHTING_STATS);
  }

  /** Nothing yet (LW-6 brings the light pass). */
  update() {}

  reportFPS() {
    if (this.stats.length === 0) return;
    this._writeFrameMeters(LIGHTING_STATS);
    if (!this.collectDetailedStats) return;
    this.stats[LIGHTING_STATS.MSG_MS] = this.messageTimeThisFrame;
  }
}

self.lightingWorker = new LightingWorker(self);

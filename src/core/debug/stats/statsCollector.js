// StatsCollector.js — Reads worker shared buffers and provides smoothed stats

import {
  RENDERER_STATS,
  PARTICLE_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  CUSTOM_STATS,
  WORKER_DISPLAY_CONFIG,
  WORKER_ROW_ORDER,
  createStatsReader,
  createMultiWorkerStatsReaderArray,
  workerLoadPct,
  computeRestMs,
  displayHeadKeys,
  displayDetailStart,
} from '../../../util/workersUtils.js';

/** The previous-value caches' start: nothing written yet (CR-23: the constructor and attach() each had a copy). */
const PREV_START = Object.freeze({
  mainFPS: -1,
  mainStepMs: -1,
  audioProcessMs: -1,
  audioActive: -1,
  audioMax: -1,
  audioLoaded: -1,
  audioDropped: -1,
  audioMixGain: -1,
  audioMasterVol: -1,
  audioMuted: false,
  audioRate: -1,
  audioLatency: -1,
  activeGO: -1,
  totalGO: -1,
  visibleGO: -1,
  drawnP: -1,
  capacityP: -1,
  poolDrawnP: -1,
  poolCapacityP: -1,
  activeD: -1,
  totalD: -1,
  visibleD: -1,
  flashUpdated: -1,
  activeEntities: -1,
  totalEntities: -1,
  visibleEntities: -1,
  decorationTotal: -1,
  decorationActive: -1,
  decorationVisible: -1,
  decorationSprites: -1,
  bulletActive: -1,
  bulletTotal: -1,
  bulletVisible: -1,
});

/**
 * Manages worker stat buffer views, FPS smoothing, and cached previous values.
 * Panels read from this collector instead of touching buffers directly.
 */
export class StatsCollector {
  constructor() {
    this.workerStatViews = null;

    // 60-frame circular buffer for smoothed FPS
    this.fpsSmoothing = {
      renderer: this._createSmoother(),
      gpu: { values: new Array(60).fill(0), index: 0, sum: 0 },
      particle: this._createSmoother(),
      physics: this._createSmoother(),
      preRender: [],
      spatial: [],
      logic: [],
      custom: [],
    };
    /** DX-CUSTOMWORKER: each custom worker row's title (WeatherWorker, RoutingWorker #1), in the stats' order. */
    this.customRowNames = [];

    // Previous-value caches (shared across panels to avoid duplicate DOM writes)
    this._prevValues = { ...PREV_START };

    // Per-worker previous stat cache: { workerType: { workerIndex: { statKey: prev } } }
    this._prevWorkerStats = {};
  }

  // ------- lifecycle -------

  attach(scene) {
    if (!scene || !scene.buffers) return;

    const buffers = scene.buffers;
    const spatialCount = scene.config.spatial.numberOfSpatialWorkers;
    const logicCount = scene.numberOfLogicWorkers;
    const preRenderCount = scene.numberOfPreRenderWorkers || 1;
    const customNames = scene.customWorkerRowNames || [];

    this.workerStatViews = {
      renderer: buffers.rendererStats ? createStatsReader(buffers.rendererStats, RENDERER_STATS) : null,
      particle: buffers.particleStats ? createStatsReader(buffers.particleStats, PARTICLE_STATS) : null,
      physics: buffers.physicsStats ? createStatsReader(buffers.physicsStats, PHYSICS_STATS) : null,
      spatial: buffers.spatialStats
        ? createMultiWorkerStatsReaderArray(buffers.spatialStats, SPATIAL_STATS, spatialCount)
        : [],
      logic: buffers.logicStats
        ? createMultiWorkerStatsReaderArray(buffers.logicStats, LOGIC_STATS, logicCount)
        : [],
      preRender: buffers.preRenderStats
        ? createMultiWorkerStatsReaderArray(buffers.preRenderStats, PRE_RENDER_STATS, preRenderCount)
        : [],
      custom: buffers.customStats
        ? createMultiWorkerStatsReaderArray(buffers.customStats, CUSTOM_STATS, customNames.length)
        : [],
    };
    this.customRowNames = customNames.slice();

    this.fpsSmoothing.spatial = this._createSmoothers(spatialCount);
    this.fpsSmoothing.logic = this._createSmoothers(logicCount);
    this.fpsSmoothing.preRender = this._createSmoothers(preRenderCount);
    this.fpsSmoothing.custom = this._createSmoothers(customNames.length);

    this._prevWorkerStats = {};

    Object.assign(this._prevValues, PREV_START);
  }

  detach() {
    this.workerStatViews = null;
  }

  // ------- helpers -------

  get prev() {
    return this._prevValues;
  }

  get prevWorker() {
    return this._prevWorkerStats;
  }

  smoothFPS(rawFPS, smoothing) {
    smoothing.sum -= smoothing.values[smoothing.index];
    smoothing.values[smoothing.index] = rawFPS;
    smoothing.sum += rawFPS;
    smoothing.index = (smoothing.index + 1) % smoothing.values.length;
    return smoothing.sum / smoothing.values.length;
  }

  _createSmoother() {
    return { values: new Array(60).fill(60), index: 0, sum: 3600 };
  }

  _createSmoothers(count) {
    const out = [];
    for (let i = 0; i < count; i++) out.push(this._createSmoother());
    return out;
  }
}

// Re-export stat constants for convenience
export {
  RENDERER_STATS,
  PARTICLE_STATS,
  PHYSICS_STATS,
  SPATIAL_STATS,
  LOGIC_STATS,
  PRE_RENDER_STATS,
  CUSTOM_STATS,
  WORKER_DISPLAY_CONFIG,
  WORKER_ROW_ORDER,
  workerLoadPct,
  computeRestMs,
  displayHeadKeys,
  displayDetailStart,
};

/**
 * DX-AUTOQUALITY: the renderer's side of renderer.autoQuality and renderer.renderScale. At each drawn frame it feeds the
 * governor (qualityGovernor.js) the time since the frame drawn before, and draws at the level it answers, through the
 * paths a resize and the live config already take:
 *
 * 1. the light at half lighting.resolution: the light's targets made again at the new share (PixiRenderer
 *    _resizeLightTargets); only where the light draws into a target of its own;
 * 2. the light and shadows computed every other frame at least: LightingControl's quality interval, which pre-render and
 *    the renderer read with lighting.updateInterval (LightingControl.frameInterval);
 * 3. and 4. the frame at 3/4 and 1/2 of renderer.renderScale: Pixi's resolution, through the canvas's resize path.
 *
 * A step the scene cannot take (no light) is not among its levels. Off, the level goes back to 0 and every lever to
 * the game's own values. The level and the scene's highest go to RendererControl for AutoQuality to read on any thread.
 */

import { LightingControl } from '../../core/lightingControl.js';
import { RENDER_SCALE_MIN, RendererControl } from '../../core/rendererControl.js';
import { QualityGovernor } from '../qualityGovernor.js';

/** A level no scene reaches: the step is not among the scene's. */
const NO_STEP = 0x7fffffff;
/** The light's least resolution at the first step. */
const LIGHT_RESOLUTION_MIN = 1 / 16;
/** The interval the second step asks at least. */
const QUALITY_INTERVAL = 2;

export class RenderQuality {
  /**
   * @param {object} worker the Pixi worker (PixiRenderer)
   */
  constructor(worker) {
    this.worker = worker;
    this.governor = new QualityGovernor(0);
    /** The scene's levels are laid out at its first drawn frame (the light's target is made by then); false until. */
    this._configured = false;
    /** The level at which each step starts (NO_STEP: the scene has no such step). */
    this._lightLevel = NO_STEP;
    this._intervalLevel = NO_STEP;
    this._scaleLevel = NO_STEP;
    this._halfScaleLevel = NO_STEP;
    /** The quality interval written to LightingControl (0: none). */
    this._interval = 0;
    /** The level written to RendererControl. */
    this._publishedLevel = 0;
    /** When the last drawn frame started (performance.now()); NaN before the first. */
    this._lastDrawnMs = NaN;
  }

  /** A new scene: its levels are laid out again at its first frame, from level 0. */
  reset() {
    this._configured = false;
    this._interval = 0;
    this._publishedLevel = 0;
    this._lastDrawnMs = NaN;
    this.governor.reset();
  }

  _configure() {
    const w = this.worker;
    const lit = w.lightingEnabled === true;
    let n = 0;
    this._lightLevel = lit && w.lighting.lightingRT !== null ? ++n : NO_STEP;
    this._intervalLevel = lit && LightingControl.isBound ? ++n : NO_STEP;
    this._scaleLevel = ++n;
    this._halfScaleLevel = ++n;
    this.governor = new QualityGovernor(n);
    RendererControl.qualitySteps = n;
    RendererControl.qualityLevel = 0;
    this._configured = true;
  }

  /**
   * At the start of a frame that draws, before anything is drawn.
   * @param {number} frameStartMs this frame's start (performance.now())
   * @param {boolean} resuming the first frame after a pause (its interval is not the GPU's)
   */
  frame(frameStartMs, resuming) {
    if (!this._configured) this._configure();
    const interval = frameStartMs - this._lastDrawnMs;
    this._lastDrawnMs = frameStartMs;
    const governor = this.governor;
    if (RendererControl.autoQuality) {
      governor.setMinFps(RendererControl.autoQualityMinFps);
      if (!resuming) governor.frame(interval);
    } else if (governor.level !== 0) {
      governor.reset();
    }
    this.apply(governor.level);
  }

  /**
   * Draw at `level`: each lever at the game's value times the level's share (the game's renderScale and
   * lighting.updateInterval may change at any frame; lighting.resolution is the scene's).
   * @param {number} level
   */
  apply(level) {
    const w = this.worker;
    if (w.lightingEnabled === true && w.lighting.lightingRT !== null) {
      const base = w._configLightingResolution;
      let res = level >= this._lightLevel ? base * 0.5 : base;
      if (res < LIGHT_RESOLUTION_MIN) res = base < LIGHT_RESOLUTION_MIN ? base : LIGHT_RESOLUTION_MIN;
      if (res !== w.lightingResolution) w._setLightingResolution(res);
    }
    const interval = level >= this._intervalLevel ? QUALITY_INTERVAL : 0;
    if (interval !== this._interval) {
      LightingControl.qualityInterval = interval;
      this._interval = interval;
    }
    const share = level >= this._halfScaleLevel ? 0.5 : level >= this._scaleLevel ? 0.75 : 1;
    const game = RendererControl.isBound ? RendererControl.renderScale : 1;
    let scale = game * share;
    if (scale < RENDER_SCALE_MIN) scale = game < RENDER_SCALE_MIN ? game : RENDER_SCALE_MIN;
    if (scale !== w._renderScale) w._setRenderScale(scale);
    if (level !== this._publishedLevel) {
      RendererControl.qualityLevel = level;
      this._publishedLevel = level;
    }
  }
}

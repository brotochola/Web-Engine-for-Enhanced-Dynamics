/**
 * E-595: the renderer's live controls, one word each in a small SharedArrayBuffer every scene makes
 * (scene.buffers.rendererControl). The scene writes the config's values into it when it starts; a running scene's config
 * changes them (Scene.config.renderer.atlasMipmapFilter, renderScale, autoQuality and autoQualityMinFps, from any thread,
 * through sceneConfig.js). DX-AUTOQUALITY: the renderer writes one back, the quality level it draws at (AutoQuality.level). The Pixi worker
 * compares the words with what it applied at the start of each frame, so the frame after a write draws with it. Not
 * public API: games write Scene.config.
 *
 * Not in a save, as LightingControl: a save made with one filter does not set it when it loads.
 */

import { onSceneResetStatics } from '../util/sceneReset.js';

/** A value as an error names it. */
function describe(value) {
  return typeof value === 'string' ? `'${value}'` : String(value);
}

/**
 * renderer.atlasMipmapFilter as the scene loads: 'linear' or 'nearest', or null (the default) for the atlas's own scale
 * mode's ('linear' with a linear atlas, trilinear; 'nearest' with a nearest one, as Pixi's style had it). Anything else
 * throws.
 * @param {unknown} value the scene's renderer.atlasMipmapFilter
 * @param {unknown} atlasScaleMode the scene's renderer.atlasScaleMode
 * @returns {'linear' | 'nearest'}
 */
export function resolveAtlasMipmapFilter(value, atlasScaleMode) {
  if (value === 'linear' || value === 'nearest') return value;
  if (value === null || value === undefined) return atlasScaleMode === 'nearest' ? 'nearest' : 'linear';
  throw new RangeError(
    `WeedJS: config.renderer.atlasMipmapFilter is 'linear' (two mip levels blended, trilinear), 'nearest' (the one ` +
      `level nearest the sprite's size on the screen) or null (the default: as renderer.atlasScaleMode); got ` +
      `${describe(value)}.`
  );
}

/**
 * renderer.atlasMipmapFilter written while the scene runs: 'linear' or 'nearest'.
 * @param {unknown} value
 * @returns {'linear' | 'nearest'}
 */
export function atlasMipmapFilterOf(value) {
  if (value === 'linear' || value === 'nearest') return value;
  throw new RangeError(
    `WeedJS: config.renderer.atlasMipmapFilter takes 'linear' (two mip levels blended, trilinear) or 'nearest' (the ` +
      `one level nearest the sprite's size on the screen) while the scene runs; got ${describe(value)}.`
  );
}

/** DX-AUTOQUALITY: renderer.renderScale's range. */
export const RENDER_SCALE_MIN = 0.25;

/**
 * renderer.renderScale, at load or while the scene runs: a number from RENDER_SCALE_MIN to 1. Anything else throws.
 * @param {unknown} value
 * @returns {number}
 */
export function renderScaleOf(value) {
  if (typeof value === 'number' && value >= RENDER_SCALE_MIN && value <= 1) return value;
  throw new RangeError(
    `WeedJS: config.renderer.renderScale is the share of the canvas's width and height the frame draws, a number from ` +
      `${RENDER_SCALE_MIN} to 1; got ${describe(value)}.`
  );
}

/**
 * renderer.autoQualityMinFps, at load or while the scene runs: a number from 10 to 240. Anything else throws.
 * @param {unknown} value
 * @returns {number}
 */
export function autoQualityMinFpsOf(value) {
  if (typeof value === 'number' && value >= 10 && value <= 240) return value;
  throw new RangeError(
    `WeedJS: config.renderer.autoQualityMinFps is the frames a second under which autoQuality lowers the quality, a ` +
      `number from 10 to 240; got ${describe(value)}.`
  );
}

export class RendererControl {
  /** Bytes of the buffer: eight words (five used). */
  static BYTE_LENGTH = 32;

  /** The words. */
  static WORDS = Object.freeze({
    /** renderer.atlasMipmapFilter: 0 'linear', 1 'nearest'. Int32. */
    ATLAS_MIPMAP_FILTER: 0,
    /** DX-AUTOQUALITY: renderer.renderScale, the game's (the renderer draws at it times the quality level's share). Float32. */
    RENDER_SCALE: 1,
    /** DX-AUTOQUALITY: renderer.autoQuality, 1 or 0. Int32. */
    AUTO_QUALITY: 2,
    /** DX-AUTOQUALITY: renderer.autoQualityMinFps. Float32. */
    AUTO_QUALITY_MIN_FPS: 3,
    /** DX-AUTOQUALITY: the quality level the renderer draws at, 0 (as configured) and up; the renderer writes it. Int32. */
    QUALITY_LEVEL: 4,
    /** DX-AUTOQUALITY: the steps this scene's quality has (the highest level); the renderer writes it. Int32. */
    QUALITY_STEPS: 5,
  });

  /** The words' views, or null where no scene bound one. */
  static _i32 = null;
  static _f32 = null;

  /**
   * Bind a scene's buffer (the main thread when it makes it, each worker at init).
   * @param {SharedArrayBuffer} sab at least BYTE_LENGTH bytes
   */
  static bind(sab) {
    if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < RendererControl.BYTE_LENGTH) {
      throw new Error(`RendererControl needs a SharedArrayBuffer of at least ${RendererControl.BYTE_LENGTH} bytes`);
    }
    this._i32 = new Int32Array(sab, 0, RendererControl.BYTE_LENGTH / 4);
    this._f32 = new Float32Array(sab, 0, RendererControl.BYTE_LENGTH / 4);
  }

  /** Let go of the buffer (a scene's teardown, a test). */
  static unbind() {
    this._i32 = null;
    this._f32 = null;
  }

  /** Whether a scene's buffer is bound on this thread. */
  static get isBound() {
    return this._i32 !== null;
  }

  /** renderer.atlasMipmapFilter now, 'linear' or 'nearest'; null with no buffer bound (the renderer keeps its own). */
  static get atlasMipmapFilter() {
    const w = this._i32;
    if (w === null) return null;
    return Atomics.load(w, RendererControl.WORDS.ATLAS_MIPMAP_FILTER) === 1 ? 'nearest' : 'linear';
  }

  /** Set it ('nearest', else 'linear': the caller checks); nothing with no buffer bound. */
  static set atlasMipmapFilter(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, RendererControl.WORDS.ATLAS_MIPMAP_FILTER, v === 'nearest' ? 1 : 0);
  }

  /** DX-AUTOQUALITY: renderer.renderScale now, the game's (1 with no buffer bound, or one the scene did not write). */
  static get renderScale() {
    const f = this._f32;
    if (f === null) return 1;
    const v = f[RendererControl.WORDS.RENDER_SCALE];
    return v > 0 ? v : 1;
  }

  /** Set it (RENDER_SCALE_MIN to 1: the caller checks); nothing with no buffer bound. */
  static set renderScale(v) {
    const f = this._f32;
    if (f === null) return;
    f[RendererControl.WORDS.RENDER_SCALE] = v;
  }

  /** DX-AUTOQUALITY: renderer.autoQuality now (false with no buffer bound). */
  static get autoQuality() {
    const w = this._i32;
    return w !== null && Atomics.load(w, RendererControl.WORDS.AUTO_QUALITY) !== 0;
  }

  /** Set it (any truthy value is on); nothing with no buffer bound. */
  static set autoQuality(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, RendererControl.WORDS.AUTO_QUALITY, v ? 1 : 0);
  }

  /** DX-AUTOQUALITY: renderer.autoQualityMinFps now (0 with no buffer bound). */
  static get autoQualityMinFps() {
    const f = this._f32;
    return f === null ? 0 : f[RendererControl.WORDS.AUTO_QUALITY_MIN_FPS];
  }

  /** Set it (10 to 240: the caller checks); nothing with no buffer bound. */
  static set autoQualityMinFps(v) {
    const f = this._f32;
    if (f === null) return;
    f[RendererControl.WORDS.AUTO_QUALITY_MIN_FPS] = v;
  }

  /** DX-AUTOQUALITY: the quality level the renderer draws at, 0 (as configured) and up (0 with no buffer bound). */
  static get qualityLevel() {
    const w = this._i32;
    return w === null ? 0 : Atomics.load(w, RendererControl.WORDS.QUALITY_LEVEL);
  }

  /** DX-AUTOQUALITY: the renderer's; nothing with no buffer bound. */
  static set qualityLevel(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, RendererControl.WORDS.QUALITY_LEVEL, v | 0);
  }

  /** DX-AUTOQUALITY: the steps this scene's quality has, the highest level (0 with no buffer bound). */
  static get qualitySteps() {
    const w = this._i32;
    return w === null ? 0 : Atomics.load(w, RendererControl.WORDS.QUALITY_STEPS);
  }

  /** DX-AUTOQUALITY: the renderer's; nothing with no buffer bound. */
  static set qualitySteps(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, RendererControl.WORDS.QUALITY_STEPS, v | 0);
  }
}

// N-666: the scene ends, and its control words' views go with it.
onSceneResetStatics(RendererControl);

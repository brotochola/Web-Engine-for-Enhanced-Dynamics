/**
 * E-595: the renderer's live controls, one word each in a small SharedArrayBuffer every scene makes
 * (scene.buffers.rendererControl). The scene writes the config's values into it when it starts; a running scene's config
 * changes them (Scene.config.renderer.atlasMipmapFilter, from any thread, through sceneConfig.js). The Pixi worker
 * compares the words with what it applied at the start of each frame, so the frame after a write draws with it. Not
 * public API: games write Scene.config.
 *
 * Not in a save, as LightingControl: a save made with one filter does not set it when it loads.
 */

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

export class RendererControl {
  /** Bytes of the buffer: four words (one used). */
  static BYTE_LENGTH = 16;

  /** The words. */
  static WORDS = Object.freeze({
    /** renderer.atlasMipmapFilter: 0 'linear', 1 'nearest'. Int32. */
    ATLAS_MIPMAP_FILTER: 0,
  });

  /** The words' view, or null where no scene bound one. */
  static _i32 = null;

  /**
   * Bind a scene's buffer (the main thread when it makes it, each worker at init).
   * @param {SharedArrayBuffer} sab at least BYTE_LENGTH bytes
   */
  static bind(sab) {
    if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < RendererControl.BYTE_LENGTH) {
      throw new Error(`RendererControl needs a SharedArrayBuffer of at least ${RendererControl.BYTE_LENGTH} bytes`);
    }
    this._i32 = new Int32Array(sab, 0, RendererControl.BYTE_LENGTH / 4);
  }

  /** Let go of the buffer (a scene's teardown, a test). */
  static unbind() {
    this._i32 = null;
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
}

/**
 * DX-LIGHTTICK: the lighting's live controls, one Int32 word each in a small SharedArrayBuffer the scene makes with the
 * lighting (scene.buffers.lightingControl), read by pre-render and the renderer at every frame. The scene writes
 * lighting.updateInterval into it when it starts; the debug UI's Light tab changes it at run time, and the next frame of
 * each worker follows without the scene loading again. Not public API (game code sets lighting.updateInterval in its
 * config).
 *
 * Kept apart from Sun's buffer on purpose: a save holds the sun's words by index and puts them back, and a save made at
 * one interval would set it on load.
 */

import { lightUpdateIntervalOf } from '../util/configDefaults.js';

export class LightingControl {
  /** Bytes of the buffer: four words (one used). */
  static BYTE_LENGTH = 16;

  /** The words. */
  static WORDS = Object.freeze({
    /** lighting.updateInterval: the frames between two computations of the light (1: every frame). */
    UPDATE_INTERVAL: 0,
  });

  /** The words' view, or null where no scene with lighting bound one (every frame computes the light). */
  static _i32 = null;

  /**
   * Bind a scene's buffer (the main thread when it makes it, each worker at init).
   * @param {SharedArrayBuffer} sab at least BYTE_LENGTH bytes
   */
  static bind(sab) {
    if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < LightingControl.BYTE_LENGTH) {
      throw new Error(`LightingControl needs a SharedArrayBuffer of at least ${LightingControl.BYTE_LENGTH} bytes`);
    }
    this._i32 = new Int32Array(sab, 0, LightingControl.BYTE_LENGTH / 4);
  }

  /** Let go of the buffer (a scene's teardown, a test): every frame computes the light again. */
  static unbind() {
    this._i32 = null;
  }

  /** lighting.updateInterval now, 1 to LIGHT_UPDATE_INTERVAL_MAX (1 with no buffer bound). */
  static get updateInterval() {
    const w = this._i32;
    if (w === null) return 1;
    const n = Atomics.load(w, LightingControl.WORDS.UPDATE_INTERVAL);
    return n > 1 ? n : 1;
  }

  /** Set it (clamped and rounded down as the config's key is); nothing with no buffer bound. */
  static set updateInterval(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, LightingControl.WORDS.UPDATE_INTERVAL, lightUpdateIntervalOf(v));
  }
}

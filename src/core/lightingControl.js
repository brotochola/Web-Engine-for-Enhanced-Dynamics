/**
 * DX-LIGHTTICK: the lighting's live controls, one word each in a small SharedArrayBuffer the scene makes with the
 * lighting (scene.buffers.lightingControl). The scene writes the config's values into it when it starts; a running
 * scene's config changes them (N-508: Scene.config.lighting.updateInterval, Scene.config.lighting.sun.dayCycle's keys,
 * from any thread, through sceneConfig.js), and so does the debug UI's Light tab, through the same path. The lighting
 * worker and the renderer read the interval at every frame, the page the day cycle at every frame, so the next frame of each follows
 * without the scene loading again. Not public API: games write Scene.config.
 *
 * Kept apart from Sun's buffer on purpose: a save holds the sun's words by index and puts them back, and a save made at
 * one interval would set it on load.
 */

import { lightUpdateIntervalOf } from '../util/configDefaults.js';
import { onSceneResetStatics } from '../util/sceneReset.js';

/**
 * A camera move, or a zoom that moves the screen's far corner, past this many canvas px since the maps or the light were
 * done computes both at once (a jump: src/render/pixi/lightTick.js); under it the light's frames follow the camera. LW-7:
 * the lighting worker's list of the lamps it sweeps the walls for reaches this much past its camera's view, a frame or two
 * older than the renderer's (lightingWorker.js _sweepWalls). Here, not in lightTick.js, so the lighting worker reads it
 * without Pixi.
 */
export const LIGHT_FOLLOW_MAX_PX = 32;

export class LightingControl {
  /** Bytes of the buffer: five words. */
  static BYTE_LENGTH = 20;

  /** The words. */
  static WORDS = Object.freeze({
    /** lighting.updateInterval: the frames between two computations of the light (1: every frame). Int32. */
    UPDATE_INTERVAL: 0,
    /** N-508: lighting.sun.dayCycle.enabled, 1 or 0 (the page advances the hour each frame while 1). Int32. */
    DAY_CYCLE: 1,
    /** N-508: lighting.sun.dayCycle.dayDurationMinutes, the real minutes of a whole day. Float32. */
    DAY_MINUTES: 2,
    /**
     * DX-AUTOQUALITY: the least interval the renderer's quality level asks (0 or 1: none); the frames compute the light at
     * the larger of it and UPDATE_INTERVAL (frameInterval). The renderer writes it. Int32.
     */
    QUALITY_INTERVAL: 3,
    /**
     * LW-6: 1 when the renderer forced a frame of the light (lightTick.js: a camera jump, a resize, a new interval, a
     * resume) and asks the lighting worker for its shadows and walls at its next step whatever the schedule. The renderer
     * sets it; the worker takes it (and clears it) when it packs. Int32.
     */
    LIGHT_REQUEST: 4,
  });

  /** The words' views, or null where no scene with lighting bound one (every frame computes the light). */
  static _i32 = null;
  static _f32 = null;

  /**
   * Bind a scene's buffer (the main thread when it makes it, each worker at init).
   * @param {SharedArrayBuffer} sab at least BYTE_LENGTH bytes
   */
  static bind(sab) {
    if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < LightingControl.BYTE_LENGTH) {
      throw new Error(`LightingControl needs a SharedArrayBuffer of at least ${LightingControl.BYTE_LENGTH} bytes`);
    }
    this._i32 = new Int32Array(sab, 0, LightingControl.BYTE_LENGTH / 4);
    this._f32 = new Float32Array(sab, 0, LightingControl.BYTE_LENGTH / 4);
  }

  /** Let go of the buffer (a scene's teardown, a test): every frame computes the light again. */
  static unbind() {
    this._i32 = null;
    this._f32 = null;
  }

  /** Whether a scene's buffer is bound (a scene with lighting runs on this thread). */
  static get isBound() {
    return this._i32 !== null;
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

  /**
   * DX-AUTOQUALITY: the interval the frames compute the light at: updateInterval, or the quality level's if that is
   * larger (1 with no buffer bound). Pre-render and the renderer read this one; the game's config reads updateInterval.
   */
  static get frameInterval() {
    const w = this._i32;
    if (w === null) return 1;
    const n = Atomics.load(w, LightingControl.WORDS.UPDATE_INTERVAL);
    const q = Atomics.load(w, LightingControl.WORDS.QUALITY_INTERVAL);
    const m = n > q ? n : q;
    return m > 1 ? m : 1;
  }

  /** DX-AUTOQUALITY: the quality level's least interval (0: none), the renderer's; nothing with no buffer bound. */
  static set qualityInterval(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, LightingControl.WORDS.QUALITY_INTERVAL, v | 0);
  }

  /** N-508: lighting.sun.dayCycle.enabled now (false with no buffer bound). */
  static get dayCycleEnabled() {
    const w = this._i32;
    return w !== null && Atomics.load(w, LightingControl.WORDS.DAY_CYCLE) !== 0;
  }

  /** Set it (any truthy value is on, as the config's key); nothing with no buffer bound. */
  static set dayCycleEnabled(v) {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, LightingControl.WORDS.DAY_CYCLE, v ? 1 : 0);
  }

  /** N-508: lighting.sun.dayCycle.dayDurationMinutes now (0 with no buffer bound). */
  static get dayDurationMinutes() {
    const f = this._f32;
    return f === null ? 0 : f[LightingControl.WORDS.DAY_MINUTES];
  }

  /** Set it (minutes, above 0: the caller checks); nothing with no buffer bound. */
  static set dayDurationMinutes(v) {
    const f = this._f32;
    if (f === null) return;
    f[LightingControl.WORDS.DAY_MINUTES] = v;
  }

  /** LW-6: the renderer asks the lighting worker for a pack out of schedule (LIGHT_REQUEST); nothing with no buffer bound. */
  static requestLightPack() {
    const w = this._i32;
    if (w === null) return;
    Atomics.store(w, LightingControl.WORDS.LIGHT_REQUEST, 1);
  }

  /** LW-6: whether the renderer asked for a pack since the last take, cleared by the take (false with no buffer bound). */
  static takeLightRequest() {
    const w = this._i32;
    return w !== null && Atomics.exchange(w, LightingControl.WORDS.LIGHT_REQUEST, 0) !== 0;
  }
}

// N-666: the scene ends, and its control words' views go with it.
onSceneResetStatics(LightingControl);

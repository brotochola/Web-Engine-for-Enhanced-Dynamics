import { Component } from '../core/component.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { LPC_CLIP_FPS, LPC_DIRECTIONS, pieceClipFrame } from '../core/animationClips.js';
import { Transform } from './transform.js';
import { warnOnce } from '../util/dxWarn.js';
import {
  CLOCK_MASK, RETIME, clockMsFor, clockNow, clockRateOf, clockRawFps, clockRetimeRaw, clockUnits,
} from '../util/animationClock.js';

/**
 * DX-GPUANIM phase 5: a character of the LPC generator fork (a `.lpc` file) on an entity: it plays an action in one of
 * four directions. Adobe Animate characters and these share one runtime (src/core/animationClips.js, the piece asset
 * directory, pre-render's root expansion): this component's columns mirror AdobeAnimComponent's.
 *
 * - The entity's position is the action's ground point (where the feet stand); the pieces are placed from it.
 * - `play` with another action starts it at its first frame; the same action in another direction (a turn,
 *   `setDirection`) keeps the phase.
 * - An action loops as the file says unless `play` says otherwise; `loopFrom` actions play their way in once.
 */
export class LpcAnimComponent extends Component {
  static _emptyOptions = Object.freeze({});

  static ARRAY_SCHEMA = {
    active: Uint8Array,
    assetId: Uint16Array,
    // The clip pre-render draws: the action's clip in the direction (the asset's lpcActionClips).
    clipId: Uint16Array,
    // The action (an index in the asset's lpcActions) and the direction (LPC_DIRECTIONS: 0 up, 1 left, 2 down, 3 right).
    actionId: Uint16Array,
    direction: Uint8Array,
    // The speed: 1 plays the action at the file's frame durations. Set through playbackRate or setPlaybackRate, which
    // re-anchor the clock.
    playbackRate: Float32Array,
    loop: Uint8Array,
    // 0 while paused: the clock is frozen.
    playing: Uint8Array,
    // The clock anchor, as AdobeAnimComponent's (src/util/animationClock.js); the unit is a millisecond of the action.
    animationStart: Uint32Array,
    animationRate: Float32Array,
    animationEndSeen: Uint32Array,
    // onAnimationEvent's state (logicWorker.js _lpcEventsAt): the play the events told belong to (its start + 1, carried
    // by a re-anchor) and the clock unit up to which they were told (the next one not told).
    eventStart: Uint32Array,
    eventUnits: Uint32Array,
    scaleX: Float32Array,
    scaleY: Float32Array,
    // Read by the root expansion for clips placed by bounds (Adobe's); a .lpc clip is placed from its ground.
    anchorX: Float32Array,
    anchorY: Float32Array,
    rotC: Float32Array,
    rotS: Float32Array,
    alpha: Float32Array,
    tint: Uint32Array,
    layerMask: Uint16Array,
    renderVisible: Uint8Array,
    isItOnScreen: Uint8Array,
    boundsHalfW: Float32Array,
    boundsHalfH: Float32Array,
    screenX: Float32Array,
    screenY: Float32Array,
    // bit 0 flipX, bit 1 flipY (sign of scaleX / scaleY), as on SpriteRenderer.
    flip: Uint8Array,
  };

  /** The cull's half extents: the clip's bounds around its ground. */
  static applyClipBounds(i) {
    const asset = assetAt(i);
    const clip = LpcAnimComponent.clipId[i];
    const ok = asset !== null && asset.clipBoundsHalfW && clip < asset.clipBoundsHalfW.length;
    LpcAnimComponent.boundsHalfW[i] = ok ? asset.clipBoundsHalfW[clip] : 0;
    LpcAnimComponent.boundsHalfH[i] = ok ? asset.clipBoundsHalfH[clip] : 0;
  }

  /**
   * Entity i shows character `assetName` playing `action` facing `direction`, from the action's first frame; options
   * set its playback rate, loop (default: the action's), playing, scale, rotation, alpha, tint, layer mask, visibility.
   * @param {number} i
   * @param {string} assetName
   * @param {string} action
   * @param {string|number} [direction='down'] 'up', 'left', 'down', 'right' or 0..3
   * @param {Object} [options]
   */
  static setAsset(i, assetName, action, direction = 'down', options) {
    setAssetAt(i, assetName, action, direction, options);
  }

  /**
   * Entity i plays `action`: another action from its first frame; the one it plays turns to `direction` keeping its
   * phase. `loop` defaults to the action's own.
   * @param {number} i
   * @param {string} action
   * @param {string|number} [direction] the direction it faces now when left out
   * @param {boolean} [loop]
   */
  static play(i, action, direction, loop) {
    playAt(i, action, direction, loop);
  }

  /** Entity i faces `direction` ('up', 'left', 'down', 'right' or 0..3), its action keeping its phase. */
  static setDirection(i, direction) {
    turnAt(i, directionIndex(direction, LpcAnimComponent.direction[i]));
  }

  /** Entity i's action holds its frame. */
  static pause(i) {
    pauseAt(i);
  }

  /** Entity i's action plays on. */
  static resume(i) {
    resumeAt(i);
  }

  /**
   * Entity i's action plays at `playbackRate` times its speed from where it is. A change under 1/64 keeps the clock;
   * 0 or less holds the frame.
   */
  static setPlaybackRate(i, playbackRate) {
    setPlaybackRateAt(i, playbackRate);
  }

  /** How many frames entity i's action has in its direction, 0 without one. */
  static frameCount(i) {
    const asset = assetAt(i);
    const clip = LpcAnimComponent.clipId[i];
    return asset !== null && clip < asset.clipFrameCount.length ? asset.clipFrameCount[clip] : 0;
  }

  /** The frame entity i's action shows now, 1-based (0 without one). */
  static currentFrame(i) {
    return currentFrameAt(i) + 1;
  }

  /**
   * Named point `name` of the frame entity i shows now (a `.lpc` frame's `points`, e.g. 'muzzle'), relative to the
   * entity's position, through its scale (flips included) and rotations, into `out` ([x, y]).
   * @param {number} i
   * @param {string} name
   * @param {number[]|Float32Array|Float64Array} out
   * @returns {boolean} whether the frame has the point (out is left as it was when not)
   */
  static getAnimationPoint(i, name, out) {
    return pointAt(i, name, out);
  }

  get assetName() {
    return AdobeAnimRegistry.assetNames?.[LpcAnimComponent.assetId[this.index]] || '';
  }

  /** The action it plays ('' without one). */
  get action() {
    const asset = assetAt(this.index);
    return (asset !== null && asset.lpcActions?.[LpcAnimComponent.actionId[this.index]]) || '';
  }

  /** The direction it faces: 'up', 'left', 'down' or 'right'. */
  get direction() {
    return LPC_DIRECTIONS[LpcAnimComponent.direction[this.index] & 3];
  }
  set direction(value) {
    LpcAnimComponent.setDirection(this.index, value);
  }

  get frameCount() {
    return LpcAnimComponent.frameCount(this.index);
  }

  get currentFrame() {
    return currentFrameAt(this.index) + 1;
  }

  get playbackRate() {
    return LpcAnimComponent.playbackRate[this.index];
  }
  set playbackRate(value) {
    setPlaybackRateAt(this.index, value);
  }

  get rotation() {
    const i = this.index;
    return Math.atan2(LpcAnimComponent.rotS[i], LpcAnimComponent.rotC[i]);
  }
  set rotation(v) {
    const i = this.index;
    LpcAnimComponent.rotC[i] = Math.cos(v);
    LpcAnimComponent.rotS[i] = Math.sin(v);
  }

  setAsset(assetName, action, direction = 'down', options) {
    setAssetAt(this.index, assetName, action, direction, options);
    return this;
  }

  play(action, direction, loop) {
    playAt(this.index, action, direction, loop);
    return this;
  }

  pause() {
    pauseAt(this.index);
    return this;
  }

  resume() {
    resumeAt(this.index);
    return this;
  }

  getAnimationPoint(name, out) {
    return pointAt(this.index, name, out);
  }

  static initializeArrays(buffer, count, byteOffset = 0) {
    super.initializeArrays(buffer, count, byteOffset);
    if (this.rotC) this.rotC.fill(1);
  }
}

// The work by entity index, for the methods and the statics.

/** Entity i's asset, or null. */
function assetAt(i) {
  return AdobeAnimRegistry.getAsset(LpcAnimComponent.assetId[i]);
}

/** A direction name or index as 0..3; `fallback` for anything else. */
function directionIndex(direction, fallback) {
  if (typeof direction === 'number' && direction >= 0 && direction <= 3) return direction | 0;
  const d = LPC_DIRECTIONS.indexOf(direction);
  return d >= 0 ? d : fallback & 3;
}

/** The clip of action `action` (an index) facing `d` in entity i's asset, or -1. */
function clipOf(asset, action, d) {
  const clips = asset !== null ? asset.lpcActionClips : null;
  return clips && action * 4 + d < clips.length ? clips[action * 4 + d] : -1;
}

/** The clock's raw rate (clockRawFps): 0 while paused. A .lpc clip counts milliseconds (LPC_CLIP_FPS). */
function rawRateAt(i) {
  if (LpcAnimComponent.playing[i] === 0) return 0;
  return clockRawFps(LPC_CLIP_FPS, LpcAnimComponent.playbackRate[i]);
}

/** Entity i's action plays from `units` (ms of the action) now, or holds them while it does not play. */
function startClipAt(i, units) {
  const rate = clockRateOf(rawRateAt(i));
  LpcAnimComponent.animationRate[i] = rate;
  LpcAnimComponent.animationStart[i] = rate > 0 ? ((clockNow() - clockMsFor(units, rate)) & CLOCK_MASK) >>> 0 : units;
}

/** The clock after its rate became `raw` (clockRetimeRaw): re-anchored where it is; the end told carried. */
function retimeClipAt(i, raw) {
  const start = LpcAnimComponent.animationStart[i];
  if (!clockRetimeRaw(start, LpcAnimComponent.animationRate[i], raw)) return;
  if (LpcAnimComponent.animationEndSeen[i] === start + 1) LpcAnimComponent.animationEndSeen[i] = RETIME[0] + 1;
  if (LpcAnimComponent.eventStart[i] === start + 1) LpcAnimComponent.eventStart[i] = RETIME[0] + 1;
  LpcAnimComponent.animationStart[i] = RETIME[0];
  LpcAnimComponent.animationRate[i] = RETIME[1];
}

function pauseAt(i) {
  LpcAnimComponent.playing[i] = 0;
  retimeClipAt(i, 0);
}

function resumeAt(i) {
  LpcAnimComponent.playing[i] = 1;
  retimeClipAt(i, rawRateAt(i));
}

function setPlaybackRateAt(i, playbackRate) {
  LpcAnimComponent.playbackRate[i] = playbackRate;
  retimeClipAt(i, rawRateAt(i));
}

/** The frame (0-based) entity i shows now, -1 without a clip. */
function currentFrameAt(i) {
  const asset = assetAt(i);
  if (asset === null) return -1;
  const units = clockUnits(clockNow(), LpcAnimComponent.animationStart[i], LpcAnimComponent.animationRate[i]);
  return pieceClipFrame(asset, LpcAnimComponent.clipId[i], units, LpcAnimComponent.loop[i] !== 0);
}

/** A turn: the action's clip facing `d`, the clock kept (the phase carries). */
function turnAt(i, d) {
  const asset = assetAt(i);
  const clip = clipOf(asset, LpcAnimComponent.actionId[i], d);
  LpcAnimComponent.direction[i] = d;
  if (clip < 0) return;
  LpcAnimComponent.clipId[i] = clip;
  LpcAnimComponent.applyClipBounds(i);
}

/** The loop flag of clip `clip` (its timing row), for an action played without saying. */
function clipLoops(asset, clip) {
  const T = asset.clipTiming;
  return !!T && (T[clip * 6 + 1] & 0x10000) !== 0;
}

/** N-523: play() or setAsset() named an action the scene left out of the character (excludedActions): once an action. */
function warnExcluded(asset, action) {
  if (!asset.lpcExcludedActions || !asset.lpcExcludedActions.includes(action)) return;
  warnOnce(
    `LpcAnimComponent:${asset.name}:${action}`,
    'lpc-excludedActions',
    `LpcAnimComponent.play('${action}'): "${asset.name}" was loaded without it (its excludedActions in assets.LpcCharacters), so it keeps playing what it played.`,
  );
}

function playAt(i, action, direction, loop) {
  const asset = assetAt(i);
  if (asset === null) return;
  const a = asset.lpcActionIndex ? asset.lpcActionIndex[action] : undefined;
  if (a === undefined) {
    warnExcluded(asset, action);
    return;
  }
  const d = directionIndex(direction, LpcAnimComponent.direction[i]);
  if (a === LpcAnimComponent.actionId[i] && LpcAnimComponent.playing[i] !== 0 && clipOf(asset, a, d) === LpcAnimComponent.clipId[i]) {
    if (loop !== undefined) LpcAnimComponent.loop[i] = loop ? 1 : 0;
    return;
  }
  const same = a === LpcAnimComponent.actionId[i];
  LpcAnimComponent.actionId[i] = a;
  const clip = clipOf(asset, a, d);
  LpcAnimComponent.direction[i] = d;
  if (clip < 0) return;
  LpcAnimComponent.clipId[i] = clip;
  LpcAnimComponent.loop[i] = (loop === undefined ? clipLoops(asset, clip) : loop) ? 1 : 0;
  // The same action in another direction is a turn: the phase carries. Another action starts from its first frame.
  if (!same || LpcAnimComponent.playing[i] === 0) {
    LpcAnimComponent.playing[i] = 1;
    startClipAt(i, 0);
  }
  LpcAnimComponent.applyClipBounds(i);
}

function setAssetAt(i, assetName, action, direction, options) {
  const o = options || LpcAnimComponent._emptyOptions;
  const C = LpcAnimComponent;
  C.assetId[i] = AdobeAnimRegistry.getAssetId(assetName);
  C.playbackRate[i] = o.playbackRate ?? 1;
  C.scaleX[i] = o.scaleX ?? C.scaleX[i] ?? 1;
  C.scaleY[i] = o.scaleY ?? C.scaleY[i] ?? 1;
  C.anchorX[i] = 0;
  C.anchorY[i] = 0;
  if (o.rotation != null) {
    C.rotC[i] = Math.cos(o.rotation);
    C.rotS[i] = Math.sin(o.rotation);
  } else if (C.rotC[i] === 0 && C.rotS[i] === 0) {
    C.rotC[i] = 1;
    C.rotS[i] = 0;
  }
  C.alpha[i] = o.alpha ?? C.alpha[i] ?? 1;
  C.tint[i] = o.tint ?? C.tint[i] ?? 0xffffff;
  C.renderVisible[i] = o.visible === false ? 0 : 1;
  C.layerMask[i] = o.layerMask ?? C.layerMask[i] ?? 0;
  // A fresh start: another action than any it played, so play starts it at its first frame.
  C.actionId[i] = 0xffff;
  C.playing[i] = o.playing === false ? 0 : 1;
  playAt(i, action, direction, o.loop);
  if (o.playing === false) pauseAt(i);
}

const GROUND = new Float32Array(2);
const GROUND_BITS = new Uint32Array(GROUND.buffer);

/** getAnimationPoint: the current frame's point, through scale, flips and rotations, relative to the entity. */
function pointAt(i, name, out) {
  const asset = assetAt(i);
  if (asset === null || !asset.pointNames) return false;
  const k = asset.pointNames.indexOf(name);
  if (k < 0) return false;
  const frame = currentFrameAt(i);
  if (frame < 0) return false;
  // The step's frame (points belong to the frame), its point in the cell less the clip's ground.
  const clip = LpcAnimComponent.clipId[i];
  const f = asset.stepFrame[asset.clipFrameStart[clip] + frame];
  const at = (f * asset.pointNames.length + k) * 2;
  const T = asset.clipTiming;
  GROUND_BITS[0] = T[clip * 6 + 4];
  GROUND_BITS[1] = T[clip * 6 + 5];
  const px = asset.framePoints[at] - GROUND[0];
  const py = asset.framePoints[at + 1] - GROUND[1];
  if (px !== px) return false;
  const lx = px * LpcAnimComponent.scaleX[i];
  const ly = py * LpcAnimComponent.scaleY[i];
  // The root's rotation: the body's pose × the component's (preRenderEmit.c adobe_root).
  const pc = Transform.rotC ? Transform.rotC[i] : 1;
  const ps = Transform.rotS ? Transform.rotS[i] : 0;
  const ac = LpcAnimComponent.rotC[i];
  const as = LpcAnimComponent.rotS[i];
  const c = pc * ac - ps * as;
  const s = ps * ac + pc * as;
  out[0] = c * lx - s * ly;
  out[1] = s * lx + c * ly;
  return true;
}

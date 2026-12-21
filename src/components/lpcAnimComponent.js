import { Component } from '../core/component.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { CLIP_TIMING_WORDS, LPC_CLIP_FPS, LPC_DIRECTIONS, pieceClipFrame } from '../core/animationClips.js';
import { DIRECTION_COLUMNS, FACING_COLUMNS, FACING_FROM, NO_DIRECTION, facingTable } from '../core/facingColumns.js';
import {
  facingFromName, facingOf, resetFacing, resolveFacing, turnMarginOf, writeFacingFrom, writeFacingFromArgs,
  writeLookAtFromArgs, writeTurnMargin,
} from '../core/facingCore.js';
import { SETTER_ARGS, SETTER_ARGS64 } from '../core/setterArgs.js';
import { Transform } from './transform.js';
import { warnOnce } from '../util/dxWarn.js';
import {
  CLOCK_MASK, RETIME, clockMsFor, clockNow, clockRateOf, clockRawFps, clockRetimeRaw, clockUnits,
} from '../util/animationClock.js';
import { onSceneReset } from '../util/sceneReset.js';

/**
 * DX-LPCFACING: the four directions as the facing core's table, from east, clockwise on the screen: right, down, left,
 * up. Table index k is LPC_DIRECTIONS index 3 - k (0 up, 1 left, 2 down, 3 right). One table for every character, built
 * at load.
 */
const LPC_FACING = facingTable([0, Math.PI * 0.5, Math.PI, Math.PI * 1.5], true, 0, Math.PI * 0.5);

/**
 * DX-GPUANIM phase 5: a character of the LPC generator fork (a `.lpc` file) on an entity: it plays an action in one of
 * four directions. Adobe Animate characters and these share one runtime (src/core/animationClips.js, the piece asset
 * directory, pre-render's root expansion): this component's columns mirror AdobeAnimComponent's.
 *
 * - The entity's position is the action's ground point (where the feet stand); the pieces are placed from it.
 * - DX-LPCFACING: it faces as a DirectionalSprite does (the facing core, src/core/facingCore.js): the game says where it
 *   looks (`facing`, `lookAt`) or that it looks where it moves or where its rotation points (`facingFrom`), and it
 *   draws the nearest of the four directions; onDirectionChanged tells the game. A turn keeps the action's phase; a
 *   direction the action lacks keeps the clip it draws. `setAsset` starts it facing the camera.
 * - `play` with another action starts it at its first frame, in the direction it faces.
 * - An action loops as the file says unless `play` says otherwise; `loopFrom` actions play their way in once.
 */
export class LpcAnimComponent extends Component {
  static _emptyOptions = Object.freeze({});

  static ARRAY_SCHEMA = {
    active: Uint8Array,
    assetId: Uint16Array,
    // The clip pre-render draws: the action's clip in the direction (the asset's lpcActionClips).
    clipId: Uint16Array,
    // The action (an index in the asset's lpcActions); its direction is the facing core's directionIndex (LPC_FACING).
    actionId: Uint16Array,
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
    boundsHalfW: Float32Array,
    boundsHalfH: Float32Array,
    screenX: Float32Array,
    screenY: Float32Array,
    // bit 0 flipX, bit 1 flipY (sign of scaleX / scaleY), as on SpriteRenderer.
    flip: Uint8Array,
    // DX-LPCFACING: where it looks and the direction drawn, as DirectionalSprite's (the facing core's columns).
    ...FACING_COLUMNS,
    ...DIRECTION_COLUMNS,
    // WS-6: the clock unit of the next step with an event at or after eventUnits, in the clip and loop it plays
    // (animationClips.js lpcNextEventUnit; 0xffffffff none ahead, 0 not known: the event scan looks at it). The logic
    // worker writes it after it told; every setter that changes the clip or the loop writes 0.
    eventNext: Uint32Array,
  };

  /** @internal DX-LPCFACING: an entity faces through one component on the facing core (collectComponents checks). */
  static _facingOwner = true;

  /** The cull's half extents: the clip's bounds around its ground. */
  static applyClipBounds(i) {
    const asset = assetAt(i);
    const clip = LpcAnimComponent.clipId[i];
    const ok = asset !== null && asset.clipBoundsHalfW && clip < asset.clipBoundsHalfW.length;
    LpcAnimComponent.boundsHalfW[i] = ok ? asset.clipBoundsHalfW[clip] : 0;
    LpcAnimComponent.boundsHalfH[i] = ok ? asset.clipBoundsHalfH[clip] : 0;
  }

  /**
   * Entity i shows character `assetName` playing `action` from its first frame, facing the camera (south, 'down',
   * written by hand: the game writes facing or facingFrom after); options set its playback rate, loop (default: the
   * action's), playing, scale, rotation, alpha, tint, layer mask, visibility.
   * @param {number} i
   * @param {string} assetName
   * @param {string} action
   * @param {Object} [options]
   */
  static setAsset(i, assetName, action, options) {
    setAssetAt(i, assetName, action, options);
  }

  /**
   * Entity i plays `action` in the direction it faces: another action from its first frame; the one it plays goes on.
   * `loop` defaults to the action's own.
   * @param {number} i
   * @param {string} action
   * @param {boolean} [loop]
   */
  static play(i, action, loop) {
    playAt(i, action, loop);
  }

  /**
   * DX-LPCFACING: entity i's `facing`, by index (world radians, π/2 south): a manual facing and the direction drawn for
   * it; NaN changes nothing. The radians go through SETTER_ARGS, so a call each frame boxes nothing (E-533).
   */
  static setFacing(i, radians) {
    SETTER_ARGS[0] = radians;
    if (writeFacingFromArgs(LpcAnimComponent, i)) resolveAt(i);
  }

  /** Entity i's `facingFrom`, by index: 'manual', 'velocity', 'rotation' or a FACING_FROM value; anything else throws. */
  static setFacingFrom(i, source) {
    if (writeFacingFrom(LpcAnimComponent, i, source, 'LpcAnimComponent')) resolveAt(i);
  }

  /**
   * Entity i's `turnMargin`, by index; a negative or NaN margin is the default (a tenth of a quarter turn). Resolved at
   * once, as the other setters are: the pass after the ticks leaves a manual facing alone.
   */
  static setTurnMargin(i, radians) {
    writeTurnMargin(LpcAnimComponent, i, radians);
    resolveAt(i);
  }

  /** Entity i looks at a point of the world (`lookAt`, by index), through SETTER_ARGS64 (E-533). */
  static lookAt(i, x, y) {
    SETTER_ARGS64[0] = x;
    SETTER_ARGS64[1] = y;
    if (writeLookAtFromArgs(LpcAnimComponent, i)) resolveAt(i);
  }

  /** Entity i's drawn direction by name ('up', 'left', 'down', 'right'), null without a character (onDirectionChanged's). */
  static directionName(i) {
    const k = LpcAnimComponent.directionIndex[i];
    return k < 4 && assetAt(i) !== null ? LPC_DIRECTIONS[3 - k] : null;
  }

  /**
   * DX-LPCFACING: the logic worker's pass after the ticks: entity i's facing from its velocity or rotation, the nearest
   * of the four directions and its action's clip in it (resolveAt). A manual facing was resolved when it was written
   * (the setters, setAsset), so the pass skips it: a crowd of characters the game turns by hand costs a load each.
   * @returns {number} the direction drawn (LPC_FACING's index), NO_DIRECTION without a character
   */
  static resolve(i) {
    if (LpcAnimComponent.facingFrom[i] === FACING_FROM.MANUAL) return LpcAnimComponent.directionIndex[i];
    return resolveAt(i);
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

  /** The direction it draws: 'up', 'left', 'down' or 'right' (null without a character). Read-only: write facing. */
  get direction() {
    return LpcAnimComponent.directionName(this.index);
  }

  /** Where it looks, in world radians (like `rotation`): π/2 is south. With facingFrom 'velocity' or 'rotation', read-only in effect. */
  get facing() {
    return facingOf(LpcAnimComponent, this.index);
  }
  set facing(radians) {
    LpcAnimComponent.setFacing(this.index, radians);
  }

  /** 'manual' (default: the game writes facing), 'velocity' (where it moves; still, the last) or 'rotation'. */
  get facingFrom() {
    return facingFromName(LpcAnimComponent, this.index);
  }
  set facingFrom(source) {
    LpcAnimComponent.setFacingFrom(this.index, source);
  }

  /** Radians past the border between two directions before it turns; default a tenth of a quarter turn (9°). */
  get turnMargin() {
    return turnMarginOf(LpcAnimComponent, this.index, LPC_FACING);
  }
  set turnMargin(radians) {
    LpcAnimComponent.setTurnMargin(this.index, radians);
  }

  /** Look at a point of the world. */
  lookAt(x, y) {
    LpcAnimComponent.lookAt(this.index, x, y);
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

  setAsset(assetName, action, options) {
    setAssetAt(this.index, assetName, action, options);
    return this;
  }

  play(action, loop) {
    playAt(this.index, action, loop);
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

// N-75: its views of the scene's memories go with the scene.
onSceneReset(() => LpcAnimComponent.clearArrays());

// The work by entity index, for the methods and the statics.

/** Entity i's asset, or null. */
function assetAt(i) {
  return AdobeAnimRegistry.getAsset(LpcAnimComponent.assetId[i]);
}

/**
 * DX-LPCFACING: entity i's direction brought up to date: its facing from its source and the nearest of the four
 * directions (the facing core's resolveFacing), and its action's clip in that direction when it changed (the phase kept).
 * Asset id 0 is none (AdobeAnimRegistry), tested without the lookup since the pass calls this for every moving character.
 * @returns {number} the direction drawn (LPC_FACING's index), NO_DIRECTION without a character
 */
function resolveAt(i) {
  if (LpcAnimComponent.assetId[i] === 0) return NO_DIRECTION;
  const cur = LpcAnimComponent.directionIndex[i];
  const k = resolveFacing(LpcAnimComponent, LPC_FACING, i);
  if (k !== cur) turnAt(i, 3 - k);
  return k;
}

/** The LPC_DIRECTIONS index entity i draws (2, down, before its first). */
function drawnDirection(i) {
  const k = LpcAnimComponent.directionIndex[i];
  return k < 4 ? 3 - k : 2;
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

/**
 * Entity i's looping action, now played once, finishes the pass it is in, as a sprite's does: its clock goes back to the
 * same place in the first pass, whose end is the action's, and the events already told go back with it.
 */
function finishPassAt(i, asset) {
  const C = LpcAnimComponent;
  const T = asset.clipTiming;
  const at = C.clipId[i] * CLIP_TIMING_WORDS;
  if (!T || at + CLIP_TIMING_WORDS > T.length) return;
  const duration = T[at + 2];
  const loopStart = T[at + 3];
  const period = duration - loopStart;
  const start = C.animationStart[i];
  const rate = C.animationRate[i];
  const now = clockNow();
  const t = clockUnits(now, start, rate);
  if (t < duration || !(period > 0)) return;
  const back = (Math.floor((t - duration) / period) + 1) * period;
  const from = rate > 0 ? ((now - clockMsFor(t - back, rate)) & CLOCK_MASK) >>> 0 : t - back;
  if (C.eventStart[i] === start + 1) {
    C.eventStart[i] = from + 1;
    C.eventUnits[i] = Math.max(C.eventUnits[i] - back, loopStart);
  }
  C.animationStart[i] = from;
}

/** Entity i's loop flag; a loop that stops looping finishes the pass it is in. */
function setLoopAt(i, asset, loop) {
  const flag = loop ? 1 : 0;
  if (LpcAnimComponent.loop[i] === flag) return;
  if (!loop) finishPassAt(i, asset);
  LpcAnimComponent.loop[i] = flag;
  // WS-6: the steps ahead are another loop's.
  LpcAnimComponent.eventNext[i] = 0;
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

/** A turn: the action's clip facing `d` (an LPC_DIRECTIONS index), the clock kept (the phase carries). */
function turnAt(i, d) {
  const asset = assetAt(i);
  const clip = clipOf(asset, LpcAnimComponent.actionId[i], d);
  if (clip < 0) return;
  LpcAnimComponent.clipId[i] = clip;
  // WS-6: another clip's steps (the clock kept).
  LpcAnimComponent.eventNext[i] = 0;
  LpcAnimComponent.applyClipBounds(i);
}

/** The loop flag of clip `clip` (its timing row), for an action played without saying. */
function clipLoops(asset, clip) {
  const T = asset.clipTiming;
  return !!T && (T[clip * 6 + 1] & 0x10000) !== 0;
}

/** play() or setAsset() named an action the character does not have (a name mistyped, or left out by excludedActions): once an action. */
function warnNoAction(asset, action) {
  const excluded = asset.lpcExcludedActions ? asset.lpcExcludedActions.includes(action) : false;
  const why = excluded
    ? 'was loaded without it (its excludedActions in assets.LpcCharacters)'
    : `has no such action (it has: ${Object.keys(asset.lpcActionIndex ?? {}).join(', ') || 'none, it is not a .lpc character'})`;
  warnOnce(
    `LpcAnimComponent:${asset.name}:${action}`,
    'lpc-no-action',
    `LpcAnimComponent.play('${action}'): "${asset.name}" ${why}, so it keeps playing what it played.`,
  );
}

function playAt(i, action, loop) {
  const asset = assetAt(i);
  if (asset === null) return;
  const a = asset.lpcActionIndex ? asset.lpcActionIndex[action] : undefined;
  if (a === undefined) {
    warnNoAction(asset, action);
    return;
  }
  const d = drawnDirection(i);
  if (a === LpcAnimComponent.actionId[i] && LpcAnimComponent.playing[i] !== 0 && clipOf(asset, a, d) === LpcAnimComponent.clipId[i]) {
    if (loop !== undefined) setLoopAt(i, asset, loop);
    return;
  }
  const same = a === LpcAnimComponent.actionId[i];
  LpcAnimComponent.actionId[i] = a;
  const clip = clipOf(asset, a, d);
  if (clip < 0) return;
  LpcAnimComponent.clipId[i] = clip;
  LpcAnimComponent.loop[i] = (loop === undefined ? clipLoops(asset, clip) : loop) ? 1 : 0;
  // WS-6: another clip or loop.
  LpcAnimComponent.eventNext[i] = 0;
  // The same action, playing, keeps its phase (a turn); paused, or another action, it starts from its first frame.
  if (!same || LpcAnimComponent.playing[i] === 0) {
    LpcAnimComponent.playing[i] = 1;
    startClipAt(i, 0);
  }
  LpcAnimComponent.applyClipBounds(i);
}

function setAssetAt(i, assetName, action, options) {
  const o = options || LpcAnimComponent._emptyOptions;
  const C = LpcAnimComponent;
  C.assetId[i] = AdobeAnimRegistry.assetIdOrWarn('LpcAnimComponent', assetName);
  C.playbackRate[i] = o.playbackRate ?? 1;
  // A flip is the scale's sign in the column (flipX, setFlip): an option's scale keeps the one the entity has.
  if (o.scaleX != null) C.scaleX[i] = C.flip[i] & 1 ? -o.scaleX : o.scaleX;
  if (o.scaleY != null) C.scaleY[i] = C.flip[i] & 2 ? -o.scaleY : o.scaleY;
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
  // Its first clip, for an action it does not have: the clip the last character played is another one's here.
  C.clipId[i] = 0;
  // WS-6: another character (its first play may start where the last one's did: the same ms with a stopped clock).
  C.eventNext[i] = 0;
  startClipAt(i, 0);
  // DX-LPCFACING (the owner, 2026-12-09): a character starts facing the camera; the game writes facing after.
  resetFacing(C, i);
  // A name that is no loaded asset (its file failed): no directions to face, and no onDirectionChanged to call.
  if (C.assetId[i] !== 0) resolveFacing(C, LPC_FACING, i);
  playAt(i, action, o.loop);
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

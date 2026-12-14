import { Component } from '../core/component.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import {
  CLOCK_MASK, RETIME, clockFrame, clockMsFor, clockNow, clockRateOf, clockRawFps, clockRetimeRaw, clockUnits,
} from '../util/animationClock.js';
import { onSceneReset } from '../util/sceneReset.js';

/** Adobe Animate timeline on an entity (clip playback, SoA pose/tint/layerMask). */
export class AdobeAnimComponent extends Component {
  static _emptyOptions = Object.freeze({});

  static ARRAY_SCHEMA = {
    active: Uint8Array,
    assetId: Uint16Array,
    clipId: Uint16Array,
    // The clip's speed: 1 plays it at its own frame rate. Set it through adobeAnimComponent.playbackRate or
    // setPlaybackRate, which re-anchor the clock (a column write alone does not change how fast it plays).
    playbackRate: Float32Array,
    loop: Uint8Array,
    // 0 while paused (pause, gotoAndStop): the clock is frozen. A play-once clip that ended stays 1.
    playing: Uint8Array,
    // DX-GPUANIM: the clip's clock anchor, as SpriteRenderer's (src/util/animationClock.js): animationStart the sim ms
    // (30 bits) its frame 0 was shown at, its frozen frames while the rate is 0; animationRate its frames a ms (frame
    // rate × playbackRate, an f16), 0 while paused; animationEndSeen the play whose end onAnimationEnd told, its start
    // + 1 (the logic workers', logicWorker.js _scanAnimationEnds).
    animationStart: Uint32Array,
    animationRate: Float32Array,
    animationEndSeen: Uint32Array,
    scaleX: Float32Array,
    scaleY: Float32Array,
    // Where the clip's box (its bounds over all its frames) sits on the entity's point, in fractions of it. One nobody
    // set is the clip's own 0,0, worked out again for each clip: every clip has a box of its own.
    anchorX: Float32Array,
    anchorY: Float32Array,
    anchorIsOrigin: Uint8Array, // bit 0 anchorX, bit 1 anchorY: nobody set it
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
  };

  static applyClipBounds(entityIndex) {
    const assetId = this.assetId?.[entityIndex] ?? 0;
    const clipId = this.clipId?.[entityIndex] ?? 0;
    const bounds = AdobeAnimRegistry.getClipBounds(assetId, clipId) || AdobeAnimRegistry.getAssetBounds(assetId);
    if (!bounds) {
      this.boundsHalfW[entityIndex] = 0;
      this.boundsHalfH[entityIndex] = 0;
      return;
    }

    const minX = bounds.minX ?? 0;
    const minY = bounds.minY ?? 0;
    const maxX = bounds.maxX ?? 0;
    const maxY = bounds.maxY ?? 0;
    const width = maxX - minX;
    const height = maxY - minY;

    const isOrigin = this.anchorIsOrigin[entityIndex];
    if (isOrigin & 1) this.anchorX[entityIndex] = width !== 0 ? -minX / width : 0;
    if (isOrigin & 2) this.anchorY[entityIndex] = height !== 0 ? -minY / height : 0;
    const anchorX = this.anchorX[entityIndex];
    const anchorY = this.anchorY[entityIndex];

    const pivotX = minX + width * anchorX;
    const pivotY = minY + height * anchorY;
    this.boundsHalfW[entityIndex] = Math.max(Math.abs(minX - pivotX), Math.abs(maxX - pivotX));
    this.boundsHalfH[entityIndex] = Math.max(Math.abs(minY - pivotY), Math.abs(maxY - pivotY));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // E-537: the clip's methods by entity index (AdobeAnimComponent.play(i, clip, loop) is adobeAnimComponent.play(clip,
  // loop)), for code that holds an index and no instance. A method and its static call the same work (the ...At
  // functions below); the statics return nothing, the reads their number. frameCount and currentFrame make no object.
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Entity i plays `clipName` of asset `assetName` (adobeAnimComponent.setAsset): from its start, looping and playing
   * unless the options say otherwise; options also set its rate, scale, anchor, rotation, alpha, tint, layer mask and
   * visibility.
   * @param {number} i
   * @param {string} assetName
   * @param {string|null} [clipName]
   * @param {Object} [options]
   */
  static setAsset(i, assetName, clipName = null, options) {
    setAssetAt(i, assetName, clipName, options);
  }

  /**
   * Entity i plays clip `clipName` of its asset from its start (adobeAnimComponent.play).
   * @param {number} i
   * @param {string} clipName
   * @param {boolean} [loop=true]
   */
  static play(i, clipName, loop = true) {
    playAt(i, clipName, loop);
  }

  /** Entity i's clip shows frame `frameNum` (1-based, clamped) and stops (adobeAnimComponent.gotoAndStop). */
  static gotoAndStop(i, frameNum) {
    gotoFrameAt(i, frameNum, 0);
  }

  /** Entity i's clip plays on from frame `frameNum` (1-based, clamped) (adobeAnimComponent.gotoAndPlay). */
  static gotoAndPlay(i, frameNum) {
    gotoFrameAt(i, frameNum, 1);
  }

  /** Entity i's clip holds its frame (adobeAnimComponent.pause). */
  static pause(i) {
    pauseAt(i);
  }

  /** Entity i's clip plays on (adobeAnimComponent.resume). */
  static resume(i) {
    resumeAt(i);
  }

  /**
   * Entity i's clip plays at `playbackRate` times its frame rate from the frame it shows (adobeAnimComponent.playbackRate =
   * rate). A change under 1/64 keeps the clock; 0 or less holds the frame.
   * @param {number} i
   * @param {number} playbackRate
   */
  static setPlaybackRate(i, playbackRate) {
    setPlaybackRateAt(i, playbackRate);
  }

  /**
   * How many frames entity i's clip has, 0 without one (adobeAnimComponent.frameCount). Makes no object.
   * @param {number} i
   * @returns {number}
   */
  static frameCount(i) {
    return frameCountAt(i);
  }

  /**
   * The frame entity i's clip shows, 1-based, from its time: wrapped when it loops, held at its ends when not; 0 without
   * a clip (adobeAnimComponent.currentFrame). Makes no object.
   * @param {number} i
   * @returns {number}
   */
  static currentFrame(i) {
    return currentFrameAt(i);
  }

  get assetName() {
    return AdobeAnimRegistry.assetNames?.[AdobeAnimComponent.assetId[this.index]] || '';
  }

  get clipName() {
    return AdobeAnimRegistry.getClipName(
      AdobeAnimComponent.assetId[this.index],
      AdobeAnimComponent.clipId[this.index]
    ) || '';
  }

  get frameCount() {
    return frameCountAt(this.index);
  }

  get currentFrame() {
    return currentFrameAt(this.index);
  }

  get playbackRate() {
    return AdobeAnimComponent.playbackRate[this.index];
  }
  /** DX-GPUANIM: through setPlaybackRate, so the clip's clock re-anchors where it is. */
  set playbackRate(value) {
    setPlaybackRateAt(this.index, value);
  }

  get anchorX() {
    return AdobeAnimComponent.anchorX[this.index];
  }
  set anchorX(value) {
    setAnchorXAt(this.index, value);
    AdobeAnimComponent.applyClipBounds(this.index);
  }

  get anchorY() {
    return AdobeAnimComponent.anchorY[this.index];
  }
  set anchorY(value) {
    setAnchorYAt(this.index, value);
    AdobeAnimComponent.applyClipBounds(this.index);
  }

  setAsset(assetName, clipName = null, options) {
    setAssetAt(this.index, assetName, clipName, options);
    return this;
  }

  play(clipName, loop = true) {
    playAt(this.index, clipName, loop);
    return this;
  }

  gotoAndStop(frameNum) {
    gotoFrameAt(this.index, frameNum, 0);
    return this;
  }

  gotoAndPlay(frameNum) {
    gotoFrameAt(this.index, frameNum, 1);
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

  get rotation() {
    const i = this.index;
    return Math.atan2(AdobeAnimComponent.rotS[i], AdobeAnimComponent.rotC[i]);
  }
  set rotation(v) {
    const i = this.index;
    AdobeAnimComponent.rotC[i] = Math.cos(v);
    AdobeAnimComponent.rotS[i] = Math.sin(v);
  }

  static initializeArrays(buffer, count, byteOffset = 0) {
    super.initializeArrays(buffer, count, byteOffset);
    if (this.rotC) this.rotC.fill(1);
  }
}

// N-75: its views of the scene's memories go with the scene.
onSceneReset(() => AdobeAnimComponent.clearArrays());

// ═══════════════════════════════════════════════════════════════════════════
// E-537: the clip's work by entity index, for the methods and the statics. The clip's frame count and rate are read
// from its asset's columns here, not through functions that return them: a frame rate is a float, which a call TurboFan
// left out would return boxed.
// ═══════════════════════════════════════════════════════════════════════════

/** Entity i's asset, or null. */
function assetAt(i) {
  return AdobeAnimRegistry.getAsset(AdobeAnimComponent.assetId[i]);
}

/** frameCount: entity i's clip's frames, 0 without an asset or a clip. */
function frameCountAt(i) {
  const asset = assetAt(i);
  if (asset === null) return 0;
  const counts = asset.clipFrameCount;
  return counts ? counts[AdobeAnimComponent.clipId[i]] ?? 0 : 0;
}

/** The frame rate of entity i's clip (frames a second), 0 without an asset or a clip. */
function frameRateAt(i) {
  const asset = assetAt(i);
  if (asset === null) return 0;
  const rates = asset.clipFrameRate;
  return rates ? rates[AdobeAnimComponent.clipId[i]] ?? 0 : 0;
}

/** DX-GPUANIM: the raw clock rate entity i's clip plays at (clockRawFps): 0 while paused or without a frame rate. */
function rawRateAt(i) {
  if (AdobeAnimComponent.playing[i] === 0) return 0;
  return clockRawFps(frameRateAt(i), AdobeAnimComponent.playbackRate[i]);
}

/** DX-GPUANIM: entity i's clip plays from frame `frame` (0-based) now, or holds it while it does not play. */
function startClipAt(i, frame) {
  const rate = clockRateOf(rawRateAt(i));
  AdobeAnimComponent.animationRate[i] = rate;
  AdobeAnimComponent.animationStart[i] = rate > 0 ? ((clockNow() - clockMsFor(frame, rate)) & CLOCK_MASK) >>> 0 : frame;
}

/** DX-GPUANIM: entity i's clock after its rate became `raw` (clockRetimeRaw): re-anchored where it is; the end told carried. */
function retimeClipAt(i, raw) {
  const start = AdobeAnimComponent.animationStart[i];
  if (!clockRetimeRaw(start, AdobeAnimComponent.animationRate[i], raw)) return;
  if (AdobeAnimComponent.animationEndSeen[i] === start + 1) AdobeAnimComponent.animationEndSeen[i] = RETIME[0] + 1;
  AdobeAnimComponent.animationStart[i] = RETIME[0];
  AdobeAnimComponent.animationRate[i] = RETIME[1];
}

/** pause: the clock frozen at the frame it shows. */
function pauseAt(i) {
  AdobeAnimComponent.playing[i] = 0;
  retimeClipAt(i, 0);
}

/** resume: the clock on from the frame it holds. */
function resumeAt(i) {
  AdobeAnimComponent.playing[i] = 1;
  retimeClipAt(i, rawRateAt(i));
}

/** setPlaybackRate: the rate kept; the clock re-anchored to it while the clip plays. */
function setPlaybackRateAt(i, playbackRate) {
  AdobeAnimComponent.playbackRate[i] = playbackRate;
  retimeClipAt(i, rawRateAt(i));
}

/** currentFrame: the 1-based frame entity i's clip shows now (its clock, wrapped or held), 0 without a clip. */
function currentFrameAt(i) {
  const asset = assetAt(i);
  if (asset === null) return 0;
  const clipId = AdobeAnimComponent.clipId[i];
  const counts = asset.clipFrameCount;
  const rates = asset.clipFrameRate;
  const frameCount = counts ? counts[clipId] ?? 0 : 0;
  const frameRate = rates ? rates[clipId] ?? 0 : 0;
  if (frameCount <= 0 || frameRate <= 0) return 0;
  const units = clockUnits(clockNow(), AdobeAnimComponent.animationStart[i], AdobeAnimComponent.animationRate[i]);
  return clockFrame(units, AdobeAnimComponent.loop[i] !== 0, frameCount) + 1;
}

/** gotoAndStop (playing 0) and gotoAndPlay (1): frame `frameNum`, clamped to the clip, held or played on; no clip, no change. */
function gotoFrameAt(i, frameNum, playing) {
  const asset = assetAt(i);
  if (asset === null) return;
  const clipId = AdobeAnimComponent.clipId[i];
  const counts = asset.clipFrameCount;
  const rates = asset.clipFrameRate;
  const frameCount = counts ? counts[clipId] ?? 0 : 0;
  const frameRate = rates ? rates[clipId] ?? 0 : 0;
  if (frameCount <= 0 || frameRate <= 0) return;
  const requestedFrame = Number.isFinite(frameNum) ? Math.floor(frameNum) : 1;
  const clampedFrame = Math.min(frameCount, Math.max(1, requestedFrame));
  AdobeAnimComponent.playing[i] = playing;
  startClipAt(i, clampedFrame - 1);
}

function setAnchorXAt(i, value) {
  AdobeAnimComponent.anchorX[i] = value;
  AdobeAnimComponent.anchorIsOrigin[i] &= ~1;
}

function setAnchorYAt(i, value) {
  AdobeAnimComponent.anchorY[i] = value;
  AdobeAnimComponent.anchorIsOrigin[i] &= ~2;
}

/** play: clip `clipName` of entity i's asset from its start. */
function playAt(i, clipName, loop) {
  const assetId = AdobeAnimComponent.assetId[i];
  AdobeAnimComponent.clipId[i] = AdobeAnimRegistry.clipIdOrWarn('AdobeAnimComponent', assetId, clipName);
  AdobeAnimComponent.loop[i] = loop ? 1 : 0;
  AdobeAnimComponent.playing[i] = 1;
  startClipAt(i, 0);
  AdobeAnimComponent.applyClipBounds(i);
}

/** setAsset: the asset, its clip from the start, and what the options set (the rest kept, or its default). */
function setAssetAt(i, assetName, clipName, options) {
  const o = options || AdobeAnimComponent._emptyOptions;
  const assetId = AdobeAnimRegistry.assetIdOrWarn('AdobeAnimComponent', assetName);
  AdobeAnimComponent.assetId[i] = assetId;
  AdobeAnimComponent.playbackRate[i] = o.playbackRate ?? 1;
  AdobeAnimComponent.loop[i] = o.loop === false ? 0 : 1;
  AdobeAnimComponent.playing[i] = o.playing === false ? 0 : 1;
  // A flip is the scale's sign in the column (flipX, setFlip): an option's scale keeps the one the entity has.
  if (o.scaleX != null) AdobeAnimComponent.scaleX[i] = AdobeAnimComponent.flip[i] & 1 ? -o.scaleX : o.scaleX;
  if (o.scaleY != null) AdobeAnimComponent.scaleY[i] = AdobeAnimComponent.flip[i] & 2 ? -o.scaleY : o.scaleY;
  if (o.anchorX != null) setAnchorXAt(i, o.anchorX);
  if (o.anchorY != null) setAnchorYAt(i, o.anchorY);
  {
    const a = o.rotation;
    if (a != null) {
      AdobeAnimComponent.rotC[i] = Math.cos(a);
      AdobeAnimComponent.rotS[i] = Math.sin(a);
    } else if (AdobeAnimComponent.rotC[i] === 0 && AdobeAnimComponent.rotS[i] === 0) {
      AdobeAnimComponent.rotC[i] = 1;
      AdobeAnimComponent.rotS[i] = 0;
    }
  }
  AdobeAnimComponent.alpha[i] = o.alpha ?? AdobeAnimComponent.alpha[i] ?? 1;
  AdobeAnimComponent.tint[i] = o.tint ?? AdobeAnimComponent.tint[i] ?? 0xffffff;
  AdobeAnimComponent.renderVisible[i] = o.visible === false ? 0 : 1;
  AdobeAnimComponent.layerMask[i] = o.layerMask ?? AdobeAnimComponent.layerMask[i] ?? 0;

  AdobeAnimComponent.clipId[i] = AdobeAnimRegistry.clipIdOrWarn('AdobeAnimComponent', assetId, clipName);
  startClipAt(i, 0);
  AdobeAnimComponent.applyClipBounds(i);
}

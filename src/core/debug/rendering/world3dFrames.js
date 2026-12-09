// world3dFrames.js — what the 3D world view reads of an atlas frame: its trimmed rectangle, where it stands (the base
// measured when the atlas was made, frameBase.js), its footprint and its lathe profile (latheProfile.js). An entity's frame is found through its sprite
// columns and kept by (sheet, animation) so a frame of the view does no lookup by name: the records of an animation are
// made once, and dropped with the atlas json they came from.

import { SpriteRenderer } from '../../../components/spriteRenderer.js';
import { LATHE_PROFILE_FLOATS } from '../../../render/latheProfile.js';
import { SpriteSheetRegistry } from '../../spriteSheetRegistry.js';

/** What a frame stands on: nothing measured (the picture's lowest row), an ellipse (one view: feet, a trunk) or a contact (a render). */
export const BASE_NONE = 0;
export const BASE_ELLIPSE = 1;
export const BASE_RENDER = 2;

const NO_POINTS = new Float32Array(0);

export class FrameInfo {
  constructor() {
    // The part of the source picture that is drawn (the json's spriteSourceSize), and the source's size (sourceSize).
    this.trimX = 0;
    this.trimY = 0;
    this.trimW = 0;
    this.trimH = 0;
    this.sizeW = 0;
    this.sizeH = 0;
    this.baseKind = BASE_NONE;
    // An ellipse base: its centre column in the source picture, its x radius, and whether it is round (ry = rx) or the
    // feet's (ry = 0.6 rx).
    this.baseCx = 0;
    this.baseRx = 0;
    this.baseRound = false;
    // A contact base: the row it stands on (the centre of its pixel row), the height a row of the picture is (px of
    // height; -1: not measured, every row is height), and whether the frame casts its card for the sun.
    this.contactRow = 0;
    this.heightPerRow = -1;
    this.casts = false;
    // The footprint: x, y floor px around the anchor, a vertex after another; empty when the frame has none.
    this.footprint = NO_POINTS;
    // DX-LATHE: the lathe profile the atlas measured (LATHE_PROFILE_FLOATS, latheProfile.js's layout); empty: none.
    this.lathe = NO_POINTS;
  }
}

/** A frame the view cannot draw (no size): the cache keeps it so the lookup is not repeated. */
const NO_FRAME = new FrameInfo();
const NO_FRAMES = Object.freeze([]);

/**
 * One atlas json frame as the view reads it.
 * @param {object} frame scene.bigAtlasJson.frames[name]
 * @returns {FrameInfo} a frame with sizeW 0 when the json has none of the sizes
 */
export function readFrameInfo(frame) {
  const info = new FrameInfo();
  const trim = frame.spriteSourceSize;
  const source = frame.sourceSize;
  if (!trim || !source) return info;
  info.trimX = trim.x;
  info.trimY = trim.y;
  info.trimW = trim.w;
  info.trimH = trim.h;
  info.sizeW = source.w;
  info.sizeH = source.h;
  const base = frame.base;
  if (base && base.contact >= 0) {
    info.baseKind = BASE_RENDER;
    // The base's code keeps the contact's whole row; the card stands on that row's centre (frameBase.js lutBaseFloats).
    info.contactRow = Math.floor(base.contact) + 0.5;
    info.heightPerRow = base.heightPerRow >= 0 && base.mapless !== true ? base.heightPerRow : -1;
    info.casts = base.card === true;
  } else if (base && base.rx > 0 && base.cx >= 0) {
    info.baseKind = BASE_ELLIPSE;
    info.baseCx = base.cx;
    info.baseRx = base.rx;
    info.baseRound = base.ry >= base.rx;
  }
  const poly = frame.footprint;
  if (Array.isArray(poly) && poly.length >= 3) {
    const points = new Float32Array(poly.length * 2);
    for (let k = 0; k < poly.length; k++) {
      points[k * 2] = poly[k][0];
      points[k * 2 + 1] = poly[k][1];
    }
    info.footprint = points;
  }
  const lathe = frame.lathe;
  if (Array.isArray(lathe) && lathe.length === LATHE_PROFILE_FLOATS) info.lathe = Float32Array.from(lathe);
  return info;
}

export class FrameCache {
  constructor() {
    this._json = null;
    // _bySheet[spritesheetId][animationState]: the frames of that animation, in order.
    this._bySheet = [];
    // A caster's frame of its own by ShadowCaster.textureId (setSprite({ frame })).
    this._byOwnId = new Map();
  }

  /** A different atlas json (a scene reload, an atlas rebuilt) drops every record of the old one. */
  _sync(json) {
    if (json === this._json) return;
    this._json = json;
    this._bySheet = [];
    this._byOwnId.clear();
  }

  /**
   * The frame entity i draws now, or null when it has no sprite or the atlas does not know the frame. A different atlas
   * json (a scene reload, an atlas rebuilt) drops every record of the old one first.
   * @param {number} i
   * @param {object} json scene.bigAtlasJson
   * @returns {FrameInfo|null}
   */
  frameOf(i, json) {
    this._sync(json);
    const sheet = SpriteRenderer.spritesheetId[i];
    if (sheet === 0) return null;
    const state = SpriteRenderer.animationState[i];
    let states = this._bySheet[sheet];
    if (states === undefined) {
      states = [];
      this._bySheet[sheet] = states;
    }
    let frames = states[state];
    if (frames === undefined) {
      frames = this._readAnimation(i, json);
      states[state] = frames;
    }
    const k = SpriteRenderer.getAnimationFrame(i);
    if (k < 0 || k >= frames.length) return null;
    const info = frames[k];
    return info.sizeW > 0 ? info : null;
  }

  /** Entity i's animation as FrameInfos, the way toolManager's inspector finds its frame: sheet, animation, then the atlas's list. */
  _readAnimation(i, json) {
    const sheet = SpriteRenderer.getSpritesheetName(i);
    const anim = SpriteRenderer.getAnimationName(i);
    if (sheet === null || anim === null || !json.frames || !json.animations) return NO_FRAMES;
    const prefixed = SpriteSheetRegistry.getBigAtlasAnimName(sheet, anim);
    const names = (prefixed !== null ? json.animations[prefixed] : undefined) ?? json.animations[anim] ?? json.animations[sheet];
    if (!Array.isArray(names)) return NO_FRAMES;
    const out = [];
    for (let k = 0; k < names.length; k++) {
      const frame = json.frames[names[k]];
      out.push(frame ? readFrameInfo(frame) : NO_FRAME);
    }
    return out;
  }

  /**
   * A caster's frame of its own (setSprite({ frame })): ShadowCaster.textureId holds the global frame id of a bigAtlas
   * animation's first frame, one past (shadowCaster.js atlasFrameStart), so the animation that starts there names it.
   * Null when none does.
   * @param {number} textureId ShadowCaster.textureId (above 0)
   * @param {object} json scene.bigAtlasJson
   * @returns {FrameInfo|null}
   */
  ownFrameOf(textureId, json) {
    this._sync(json);
    let info = this._byOwnId.get(textureId);
    if (info === undefined) {
      info = readOwnFrame(textureId - 1, json);
      this._byOwnId.set(textureId, info);
    }
    return info.sizeW > 0 ? info : null;
  }

  /** The records and the json they came from go: the debug UI closed, or the scene changed. */
  release() {
    this._json = null;
    this._bySheet = [];
    this._byOwnId.clear();
  }
}

/** The first frame of the bigAtlas animation whose first global frame id is `frameId`, counted as atlasFrameStart counts. */
function readOwnFrame(frameId, json) {
  const atlas = SpriteSheetRegistry.spritesheets?.get?.('bigAtlas');
  if (!atlas || !atlas.indexToName || !json.frames || !json.animations) return NO_FRAME;
  const n = atlas.totalAnimations | 0;
  let at = 0;
  for (let a = 0; a < n && at <= frameId; a++) {
    const name = atlas.indexToName[a];
    if (at === frameId) {
      const names = json.animations[name];
      const frame = Array.isArray(names) && names.length > 0 ? json.frames[names[0]] : undefined;
      return frame ? readFrameInfo(frame) : NO_FRAME;
    }
    at += atlas.animations[name]?.frameCount ?? 1;
  }
  return NO_FRAME;
}

// DX-DIRSPRITE: a sprite drawn from several directions. The game says where the entity looks (`facing`, or where it moves,
// or its rotation) and which directionless animation it plays (`setAnimation('walk')`); the component draws the animation
// of the direction nearest the facing, from the sheet's direction table (spriteDirections.js). The sprite does not turn:
// it changes frames.
//
// Who writes what: the game writes facing, facingFrom, turnMargin and the animation it asks for (mode, animation). The
// resolver writes directionIndex and the sprite's animationState and flip: in the setters, so a tick reads the direction
// it just asked for, and in the logic worker's pass after the ticks, which follows velocity and rotation, and calls
// onDirectionChanged. Where it looks and which direction is nearest is the facing core's (src/core/facingCore.js),
// shared with LpcAnimComponent; this component draws the direction: the sheet's animation and flip.

import { Component } from '../core/component.js';
import { DIRECTION_COLUMNS, FACING_COLUMNS, NO_DIRECTION, facingTable } from '../core/facingColumns.js';
import {
  facingFromName, facingOf, resetFacing, resolveFacing, turnMarginOf, writeFacingFrom, writeFacingFromArgs,
  writeLookAtFromArgs, writeTurnMargin,
} from '../core/facingCore.js';
import { SETTER_ARGS, SETTER_ARGS64 } from '../core/setterArgs.js';
import { SpriteSheetRegistry } from '../core/spriteSheetRegistry.js';
import { wrapAngle } from '../core/spriteDirections.js';
import { warnOnce } from '../util/dxWarn.js';
import { LightEmitter } from './lightEmitter.js';
import { SpriteRenderer, startAnimationAt } from './spriteRenderer.js';
import { onSceneReset } from '../util/sceneReset.js';

export { FACING_FROM, FACING_MIN_SPEED, NO_DIRECTION, TURN_MARGIN_SHARE } from '../core/facingColumns.js';

/** What the entity asked for: nothing yet, a directionless animation, or a sheet's animation shown as it is. */
const MODE_NONE = 0;
export const MODE_GROUP = 1;
export const MODE_PINNED = 2;

const EMPTY = Object.freeze({ count: 0 });

/** A sheet's table, made once per sheet id and thread (N-548: apart from makeTable, so V8 inlines it into resolve). */
function tableOf(sheetId) {
  const t = DirectionalSprite._tables[sheetId];
  return t !== undefined ? t : makeTable(sheetId);
}

/**
 * A sheet's table as the resolver reads it: its directions as the facing core's table (`facing`), and the sheet's plain
 * arrays as typed ones.
 * @param {number} sheetId
 */
function makeTable(sheetId) {
  let t;
  const name = SpriteSheetRegistry.getSpritesheetName(sheetId);
  const src = name ? SpriteSheetRegistry.spritesheets.get(name)?.directions : null;
  if (!src || !(src.count > 0)) {
    t = EMPTY;
  } else {
    t = {
      count: src.count,
      facing: facingTable(src.angles, src.uniform === true, +src.start, +src.step),
      names: src.names.slice(),
      groups: src.groups.slice(),
      groupIndex: new Map(src.groups.map((g, k) => [g, k])),
      anim: Uint16Array.from(src.anim),
      flip: Uint8Array.from(src.flip),
      hasFlip: src.hasFlip === true,
      groupOfAnim: Int16Array.from(src.groupOfAnim),
    };
  }
  DirectionalSprite._tables[sheetId] = t;
  return t;
}

export class DirectionalSprite extends Component {
  // The facing core's columns, in the order pre-render's kernels and saves have always had them.
  static ARRAY_SCHEMA = {
    active: Uint8Array,
    ...FACING_COLUMNS,
    mode: Uint8Array, // MODE_*
    animation: Uint16Array, // the group (MODE_GROUP) or the sheet's animation (MODE_PINNED; u16 as animationState's)
    ...DIRECTION_COLUMNS,
  };

  /** @internal DX-LPCFACING: an entity faces through one component on the facing core (collectComponents checks). */
  static _facingOwner = true;

  /** setAnimation brings the sprite; DirectionalSprite draws through it. */
  static get requires() {
    return [SpriteRenderer];
  }

  /** @internal the resolver's tables, by sheet id (this thread's). */
  static _tables = [];

  static clearArrays() {
    super.clearArrays();
    DirectionalSprite._tables = [];
  }

  /** A spawned slot's defaults (GameObject's reset). */
  static resetRow(i) {
    DirectionalSprite.active[i] = 1;
    resetFacing(DirectionalSprite, i);
    DirectionalSprite.mode[i] = MODE_NONE;
    DirectionalSprite.animation[i] = 0;
    if (SpriteRenderer.inheritTransformRotation) {
      SpriteRenderer.inheritTransformRotation[i] = 0;
      SpriteRenderer.spriteRotC[i] = 1;
      SpriteRenderer.spriteRotS[i] = 0;
    }
  }

  /** Where it looks, in world radians (like `rotation`): π/2 is south. With facingFrom 'velocity' or 'rotation', read-only in effect. */
  get facing() {
    return facingOf(DirectionalSprite, this.index);
  }
  set facing(radians) {
    DirectionalSprite.setFacing(this.index, radians);
  }

  /**
   * E-533: entity i's `facing`, by index: a manual facing and the direction drawn for it; NaN changes nothing. A game may
   * write it each frame: the radians go through SETTER_ARGS to setFacingFromArgs, so no call boxes them.
   * @param {number} i
   * @param {number} radians
   */
  static setFacing(i, radians) {
    SETTER_ARGS[0] = radians;
    if (writeFacingFromArgs(DirectionalSprite, i)) DirectionalSprite.resolve(i);
  }

  /** 'manual' (default: the game writes facing), 'velocity' (where it moves; still, the last) or 'rotation'. */
  get facingFrom() {
    return facingFromName(DirectionalSprite, this.index);
  }
  set facingFrom(source) {
    DirectionalSprite.setFacingFrom(this.index, source);
  }

  /**
   * E-533: entity i's `facingFrom`, by index: 'manual', 'velocity', 'rotation' or a FACING_FROM value; anything else
   * throws.
   * @param {number} i
   * @param {'manual'|'velocity'|'rotation'|number} source
   */
  static setFacingFrom(i, source) {
    if (writeFacingFrom(DirectionalSprite, i, source, 'DirectionalSprite')) DirectionalSprite.resolve(i);
  }

  /** Radians past the border between two directions before it changes; default a tenth of the step (9° with four). */
  get turnMargin() {
    const i = this.index;
    const t = tableOf(SpriteRenderer.spritesheetId[i]);
    return turnMarginOf(DirectionalSprite, i, t.count > 0 ? t.facing : null);
  }
  set turnMargin(radians) {
    DirectionalSprite.setTurnMargin(this.index, radians);
  }

  /**
   * E-533: entity i's `turnMargin`, by index; a negative or NaN margin is the default (TURN_MARGIN_SHARE of a step).
   * @param {number} i
   * @param {number} radians
   */
  static setTurnMargin(i, radians) {
    writeTurnMargin(DirectionalSprite, i, radians);
  }

  /** The direction drawn: its name in the sheet ('left', 'downRight', '12'), or null before the first. */
  get direction() {
    return DirectionalSprite.directionName(this.index);
  }

  /** Entity i's drawn direction by name, as `direction` reads it, with no instance (a static onDirectionChanged's). */
  static directionName(i) {
    const k = DirectionalSprite.directionIndex[i];
    if (k === NO_DIRECTION) return null;
    const t = tableOf(SpriteRenderer.spritesheetId[i]);
    return k < t.count ? t.names[k] : null;
  }

  /** The direction drawn as world radians (π/2 south), NaN before the first: where a mirrored or rendered frame looks. */
  get directionAngle() {
    const i = this.index;
    const k = DirectionalSprite.directionIndex[i];
    const t = tableOf(SpriteRenderer.spritesheetId[i]);
    return k < t.count ? t.facing.angles[k] : Number.NaN;
  }

  /** The direction drawn as a number (an index into the sheet's directions, from east), NO_DIRECTION (65535) before the first. */
  get directionIndex() {
    return DirectionalSprite.directionIndex[this.index];
  }

  /** The sheet's directions, in order from east (world angles increase clockwise on the screen). */
  get directions() {
    const t = tableOf(SpriteRenderer.spritesheetId[this.index]);
    return t.count > 0 ? t.names.slice() : [];
  }

  /** Look at a point of the world. */
  lookAt(x, y) {
    DirectionalSprite.lookAt(this.index, x, y);
  }

  /**
   * E-533: entity i looks at a point of the world (`lookAt`, by index); the point it stands on changes nothing. A state's
   * tick may call it each frame: the point goes through SETTER_ARGS64 (doubles, as the atan2 takes them) to lookAtFromArgs.
   * @param {number} i
   * @param {number} x
   * @param {number} y
   */
  static lookAt(i, x, y) {
    SETTER_ARGS64[0] = x;
    SETTER_ARGS64[1] = y;
    if (writeLookAtFromArgs(DirectionalSprite, i)) DirectionalSprite.resolve(i);
  }

  /**
   * setAnimation on an entity with this component: a directionless name of the sheet's table plays in the facing's
   * direction; any other name is looked up as a plain animation (pinned: shown as it is until the next directionless one).
   * @returns {boolean} true when `name` is one of the sheet's directionless animations
   */
  static setGroup(i, name) {
    const t = tableOf(SpriteRenderer.spritesheetId[i]);
    if (t.count === 0) return false;
    const g = t.groupIndex.get(name);
    if (g === undefined) return false;
    // E-363: the group it already plays: the frame pass keeps its direction.
    if (DirectionalSprite.mode[i] === MODE_GROUP && DirectionalSprite.animation[i] === g) return true;
    DirectionalSprite.mode[i] = MODE_GROUP;
    DirectionalSprite.animation[i] = g;
    // DX-GPUANIM: another group starts at its frame 0; a turn within it (resolve) keeps the clock.
    startAnimationAt(i);
    DirectionalSprite.resolve(i);
    return true;
  }

  /** A plain animation shown as it is (setAnimation('walk_left') on a directional entity). */
  static pin(i, animIndex) {
    // E-363: the animation it already shows pinned.
    if (
      DirectionalSprite.mode[i] === MODE_PINNED &&
      DirectionalSprite.animation[i] === animIndex &&
      SpriteRenderer.animationState[i] === animIndex
    ) {
      return;
    }
    DirectionalSprite.mode[i] = MODE_PINNED;
    DirectionalSprite.animation[i] = animIndex;
    // DX-GPUANIM: a pinned animation starts at its frame 0.
    startAnimationAt(i);
    DirectionalSprite.resolve(i);
  }

  /** setSprite: a sprite of bigAtlas is drawn now, so there is no pinned animation for resolve to put back each frame. */
  static unpin(i) {
    if (DirectionalSprite.mode[i] === MODE_PINNED) DirectionalSprite.mode[i] = MODE_NONE;
  }

  /**
   * setSpritesheet, the new sheet's id written: entity i goes on with the animation it asked for, by its name in sheet
   * `oldSheetId` (another sheet numbers its animations and its directions its own way); one the new sheet lacks gives its
   * first. The mirror of a side the old sheet flipped does not stay on a sheet that flips none.
   * @param {number} i
   * @param {number} oldSheetId
   */
  static changeSheet(i, oldSheetId) {
    const D = DirectionalSprite;
    const sheetId = SpriteRenderer.spritesheetId[i];
    const mode = D.mode[i];
    if (sheetId === oldSheetId || mode === MODE_NONE) return;
    const from = tableOf(oldSheetId);
    const to = tableOf(sheetId);
    if (mode === MODE_GROUP) {
      // A sheet without directions (a setSprite between two sheets) names no group: the number is kept.
      if (from.count > 0 && to.count > 0) D.animation[i] = to.groupIndex.get(from.groups[D.animation[i]]) ?? 0;
    } else {
      const name = SpriteSheetRegistry.getAnimationName(SpriteSheetRegistry.getSpritesheetName(oldSheetId), D.animation[i]);
      D.animation[i] = Math.max(0, SpriteSheetRegistry._animationIndexOf(SpriteSheetRegistry.getSpritesheetName(sheetId), name));
    }
    if (from.hasFlip && !to.hasFlip) flipX(i, false);
    if (to.count === 0) return;
    // Its direction is picked again from where it looks: one that stands would keep the old sheet's number.
    D.facing[i] = facingOf(D, i);
    D.directionIndex[i] = NO_DIRECTION;
    resolveFacing(D, to.facing, i);
  }

  /** Whether entity i plays a directionless animation (then `animIndex`, the sheet's, names its group). */
  static groupOf(i, animIndex) {
    if (DirectionalSprite.mode[i] !== MODE_GROUP) return null;
    const t = tableOf(SpriteRenderer.spritesheetId[i]);
    const g = t.count > 0 && animIndex < t.groupOfAnim.length ? t.groupOfAnim[animIndex] : -1;
    return g >= 0 ? t.groups[g] : null;
  }

  /** The name of a sheet's directionless animation `g`, what `animation` holds in MODE_GROUP (a save's names); undefined for none. */
  static _groupNameOf(sheetId, g) {
    const t = tableOf(sheetId);
    return t.count > 0 ? t.groups[g] : undefined;
  }

  /** The number of a sheet's directionless animation by name, -1 for one it does not have. */
  static _groupIndexOf(sheetId, name) {
    const t = tableOf(sheetId);
    return (t.count > 0 ? t.groupIndex.get(name) : undefined) ?? -1;
  }

  /** The animation a group's name asks for is missing from the sheet's table: said once per sheet and name. */
  static warnNoGroup(className, i, name) {
    const sheet = SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[i]) || '?';
    const t = tableOf(SpriteRenderer.spritesheetId[i]);
    const why = t.count === 0
      ? `sheet "${sheet}" has no directions: give assets.spritesheets.${sheet}.directions, or name its animations <name>_<direction> (walk_up, walk_left…)`
      : `"${name}" is not one of sheet "${sheet}"'s directionless animations (${t.groups.join(', ')}) nor one of its animations`;
    warnOnce(`${className}:${sheet}:${name}`, 'DX-DIRSPRITE', `${className}.setAnimation('${name}'): ${why}.`);
  }

  /**
   * Bring entity i's drawn animation up to date: its facing from its source and the direction nearest it (the facing
   * core's resolveFacing), and that direction's animation and flip. The setters call it, and the logic worker's pass
   * once a frame.
   * @returns {number} the direction drawn, NO_DIRECTION when there is none
   */
  static resolve(i) {
    const mode = DirectionalSprite.mode[i];
    if (mode === MODE_NONE) return NO_DIRECTION;
    const sheetId = SpriteRenderer.spritesheetId[i];
    if (!sheetId) return NO_DIRECTION;
    if (mode === MODE_PINNED) {
      setState(i, DirectionalSprite.animation[i]);
      return DirectionalSprite.directionIndex[i];
    }
    const t = tableOf(sheetId);
    const count = t.count;
    if (count === 0) return NO_DIRECTION;
    const dir = resolveFacing(DirectionalSprite, t.facing, i);
    const g = DirectionalSprite.animation[i];
    const k = (g < t.groups.length ? g : 0) * count + dir;
    setState(i, t.anim[k]);
    if (t.hasFlip) flipX(i, t.flip[k] === 1);
    return dir;
  }

  /**
   * E-597: entity i's animation and flip back to what its direction draws, without moving its facing (resolve's last
   * part): setAnimationState and flip call it on a directional sprite, since the logic worker's pass no longer resolves
   * an entity that stands, and resolve used to put them back each frame.
   */
  static redraw(i) {
    const mode = DirectionalSprite.mode[i];
    if (mode === MODE_NONE) return;
    const sheetId = SpriteRenderer.spritesheetId[i];
    if (!sheetId) return;
    if (mode === MODE_PINNED) {
      setState(i, DirectionalSprite.animation[i]);
      return;
    }
    const t = tableOf(sheetId);
    const count = t.count;
    const dir = DirectionalSprite.directionIndex[i];
    if (dir >= count) return;
    const g = DirectionalSprite.animation[i];
    const k = (g < t.groups.length ? g : 0) * count + dir;
    setState(i, t.anim[k]);
    if (t.hasFlip) flipX(i, t.flip[k] === 1);
  }

  /** wrapAngle, for game code that compares facings. */
  static wrapAngle = wrapAngle;
}

// N-75: its views of the scene's memories go with the scene.
onSceneReset(() => DirectionalSprite.clearArrays());

/** GameObject.setAnimationState for a static caller: the sprite's animation, its bounds and its dirty flags. */
function setState(i, anim) {
  if (SpriteRenderer.animationState[i] === anim) return;
  SpriteRenderer.animationState[i] = anim;
  SpriteRenderer.updateBounds(i);
  SpriteRenderer.renderDirty[i] = 1;
  SpriteRenderer.keyedDirty[i] = 1;
}

/** GameObject's flipX for a static caller: the sprite's mirror, and a light that follows it. */
function flipX(i, on) {
  if (((SpriteRenderer.flip[i] & 1) !== 0) === on) return;
  const follows = LightEmitter.active && LightEmitter.active[i] && LightEmitter.followFlip[i] !== 0;
  SpriteRenderer.flip[i] ^= 1;
  SpriteRenderer.scaleX[i] = -SpriteRenderer.scaleX[i];
  SpriteRenderer.updateBounds(i);
  SpriteRenderer.renderDirty[i] = 1;
  SpriteRenderer.keyedDirty[i] = 1;
  if (follows) LightEmitter.mirrorX(i);
}

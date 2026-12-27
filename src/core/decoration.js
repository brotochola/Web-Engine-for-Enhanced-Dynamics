// Decoration.js - Lazy facade over one decoration pool slot (logic worker / main thread), and the same setters by pool id

import { DecorationComponent } from '../components/decorationComponent.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { Transform } from '../components/transform.js';
import { ensureDecorationFacade, evictDecorationFacade } from '../util/decorationFacades.js';
import { DECORATION_INNER_Z_MIN, DECORATION_INNER_Z_MAX } from '../util/configDefaults.js';
import { DecorationSpatial } from './decorationSpatial.js';
import { DecorationMarks } from './decorationMarks.js';
import { clockNow } from '../util/animationClock.js';
import { DecorationPool, decorationNoParent } from './decorationPool.js';
import { SETTER_ARGS, SETTER_ARGS64 } from './setterArgs.js';
import { decodeFaceHeight, decodeFaceNormal, encodeFaceHeight, encodeFaceNormal } from '../render/faceMap.js';
import { decoImpulseEnded } from '../render/decorationGpuSway.js';
import { SWAY_OFF, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_IMPULSE, skewMarkerC } from '../util/decorationSway.js';

export { SWAY_OFF, SWAY_LOOP, SWAY_LOOP_SKEW, SWAY_IMPULSE } from '../util/decorationSway.js';

/** The facade's getters' decorationPose (x, y, cos, sin). */
const POSE = new Float64Array(4);

/**
 * DX-GPUDECO: decoration i's place and facing without its sway and its offset, into out (x, y, cos, sin): what the
 * getters read and the debug tools draw. A world-owned decoration: its x and y, and its base facing. An attached one is
 * worked out from its parent when read: the parent's Transform x and y plus its local, scaled and mirrored by the
 * parent's drawn scale (its SpriteRenderer's scaleX and scaleY, else its LpcAnimComponent's, else its AdobeAnimComponent's,
 * a flip being their sign; 1 for none: what pre-render's parents list carries, parentPoseList.js), then turned by the
 * parent's rotation when it inherits it; its facing is its base facing mirrored by the parent's flip (the sine's sign
 * when one of the two scales is negative), then the parent's turn when it inherits it: what the shaders draw, without
 * the sway (decorationGpuSway.js decoAttachedPose). A sheared decoration faces (1, 0): its facing columns hold the
 * shear. Allocates nothing.
 * @param {number} i - a live decoration's pool index
 * @param {Float64Array} out - 4 doubles: x, y, cos, sin
 * @returns {Float64Array} out
 */
export function decorationPose(i, out) {
  const D = DecorationComponent;
  const sheared = D.skewX[i] !== 0 || D.skewY[i] !== 0;
  const bc = sheared ? 1 : D.baseRotC[i];
  const bs = sheared ? 0 : D.baseRotS[i];
  const p = D.parentEntityIndex[i];
  if (p === decorationNoParent()) {
    out[0] = D.x[i];
    out[1] = D.y[i];
    out[2] = bc;
    out[3] = bs;
    return out;
  }
  let sx = 1;
  let sy = 1;
  if (SpriteRenderer.active && SpriteRenderer.active[p] === 1) {
    sx = SpriteRenderer.scaleX[p];
    sy = SpriteRenderer.scaleY[p];
  } else if (LpcAnimComponent.active && LpcAnimComponent.active[p] === 1) {
    sx = LpcAnimComponent.scaleX[p];
    sy = LpcAnimComponent.scaleY[p];
  } else if (AdobeAnimComponent.active && AdobeAnimComponent.active[p] === 1) {
    sx = AdobeAnimComponent.scaleX[p];
    sy = AdobeAnimComponent.scaleY[p];
  }
  const lx = D.localX[i] * sx;
  const ly = D.localY[i] * sy;
  const ms = (sx < 0) !== (sy < 0) ? -bs : bs;
  const turn = D.inheritParentRotation[i] !== 0 && !!Transform.rotC;
  const pc = turn ? Transform.rotC[p] : 1;
  const ps = turn ? Transform.rotS[p] : 0;
  out[0] = Transform.x[p] + pc * lx - ps * ly;
  out[1] = Transform.y[p] + ps * lx + pc * ly;
  out[2] = pc * bc - ps * ms;
  out[3] = ps * bc + pc * ms;
  return out;
}

/**
 * A decoration's setters come in two forms that do the same work (E-537): the facade's (Decoration.get(id).alpha = a)
 * and the statics by pool id (Decoration.setAlpha(id, a)), for code that holds ids and wants no object per
 * decoration. A facade remembers the generation of the decoration it was made for, so one kept past its decoration's
 * despawn writes nothing; a static checks only that the slot is active: an id is a raw slot, and once its decoration
 * despawns and the pool reuses the slot, the id names the new one.
 *
 * F10: they are the only way a game changes a decoration, world-owned or attached (DecorationComponent's columns are the
 * engine's). Each marks what the renderer must copy again (markDrawn), allocates nothing, and is small enough to inline:
 * a static by pool id is the cheap way to change many decorations every frame.
 */
export class Decoration {
  /**
   * @param {number} index - Decoration pool index
   */
  constructor(index) {
    this.index = index;
    this._generation = DecorationComponent.generation?.[index] ?? 0;
  }

  /**
   * @param {number} id - Decoration pool index
   * @returns {Decoration}
   */
  static get(id) {
    return ensureDecorationFacade(Decoration, id);
  }

  static evictFacade(id) {
    evictDecorationFacade(id);
  }

  /**
   * Query world-owned decorations in a circle (parented decorations are never indexed).
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   * @param {Uint16Array|Uint32Array} out - Preallocated pool-index buffer (a Uint32Array past 65 535 decorations,
   *   whose indices do not fit 16 bits: E-129)
   * @returns {number} Count written (capped by out.length)
   */
  static queryCircle(x, y, radius, out) {
    return DecorationSpatial.queryCircle(x, y, radius, out);
  }

  /** Spawn one decoration. Returns pool index, or -1 if the pool is full. */
  static spawn(config) {
    return DecorationPool.spawn(config);
  }

  /** Spawn `config.count` decorations (same fields as spawn). Returns how many spawned. */
  static spawnMany(config) {
    return DecorationPool.spawnMany(config);
  }

  /** Despawn by pool index. */
  static despawn(index) {
    return DecorationPool.despawn(index);
  }

  /**
   * E-650: despawn the first `count` pool indices of `ids` (all by default) in one batch: what as many despawn() calls
   * do, each lock taken once for up to 1 024 of them. Indices not live (already despawned, twice in `ids`) are skipped.
   * Returns how many were despawned.
   */
  static despawnMany(ids, count = ids.length) {
    return DecorationPool.despawnMany(ids, count);
  }

  static despawnAll() {
    return DecorationPool.despawnAll();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // E-537: the setters by pool id. Each does what the facade's setter of the same name does, on an active slot (a raw
  // slot: no generation is checked, see the class's comment), and returns nothing.
  // ═══════════════════════════════════════════════════════════════════════════

  /** Whether pool slot `id` holds a live decoration (what the statics check). */
  static isActive(id) {
    return liveAt(id);
  }

  /**
   * Move world-owned decoration `id` and update the spatial hash (decoration.setPosition). An attached one stays.
   * @param {number} id
   * @param {number} x
   * @param {number} y
   */
  static setPosition(id, x, y) {
    if (worldOwnedAt(id)) DecorationSpatial.move(id, x, y);
  }

  /** decoration.x = x by pool id (world-owned only). */
  static setX(id, x) {
    if (worldOwnedAt(id)) DecorationSpatial.move(id, x, DecorationComponent.y[id]);
  }

  /** decoration.y = y by pool id (world-owned only). */
  static setY(id, y) {
    if (worldOwnedAt(id)) DecorationSpatial.move(id, DecorationComponent.x[id], y);
  }

  /** decoration.scaleX = v by pool id; the pool's largest reach follows (N-141). */
  static setScaleX(id, v) {
    if (liveAt(id)) scaleXAt(id, v);
  }

  /** decoration.scaleY = v by pool id; the pool's largest reach follows. */
  static setScaleY(id, v) {
    if (liveAt(id)) scaleYAt(id, v);
  }

  /**
   * Both scales at once by pool id (y = x when omitted); the reach follows once.
   * @param {number} id
   * @param {number} x
   * @param {number} [y]
   */
  static setScale(id, x, y) {
    if (!liveAt(id)) return;
    const sx = DecorationComponent.scaleX;
    const sy = DecorationComponent.scaleY;
    const x0 = sx[id];
    const y0 = sy[id];
    sx[id] = x;
    sy[id] = y !== undefined ? y : x;
    if (sx[id] === x0 && sy[id] === y0) return;
    DecorationPool.noteReach(id);
    markDrawn(id);
  }

  /** decoration.alpha = a by pool id (0-1). */
  static setAlpha(id, a) {
    if (liveAt(id)) alphaAt(id, a);
  }

  /** decoration.tint = 0xRRGGBB by pool id. */
  static setTint(id, tint) {
    if (liveAt(id)) tintAt(id, tint);
  }

  /** decoration.localX = v by pool id: where an attached decoration hangs from its parent. */
  static setLocalX(id, v) {
    if (liveAt(id)) localXAt(id, v);
  }

  /** decoration.localY = v by pool id. */
  static setLocalY(id, v) {
    if (liveAt(id)) localYAt(id, v);
  }

  /** Both local coordinates at once by pool id. */
  static setLocalPosition(id, x, y) {
    if (!liveAt(id)) return;
    const lx = DecorationComponent.localX;
    const ly = DecorationComponent.localY;
    const x0 = lx[id];
    const y0 = ly[id];
    lx[id] = x;
    ly[id] = y;
    if (lx[id] === x0 && ly[id] === y0) return;
    DecorationPool.noteLocal(id); // DX-GPUDECO: the attached reach
    markDrawn(id);
  }

  /** decoration.anchorX = v by pool id (0-1); the reach follows. */
  static setAnchorX(id, v) {
    if (liveAt(id)) anchorXAt(id, v);
  }

  /** decoration.anchorY = v by pool id (0-1); the reach follows. */
  static setAnchorY(id, v) {
    if (liveAt(id)) anchorYAt(id, v);
  }

  /** decoration.innerZ = z by pool id: its order around its parent's sprite, clamped (a face's depth tie follows). */
  static setInnerZ(id, z) {
    if (liveAt(id)) innerZAt(id, z | 0);
  }

  /** decoration.setFaceNormal(x, y, z) by pool id (DX-FACES; 0, 0, 0 makes it a sprite again). */
  static setFaceNormal(id, x, y, z) {
    if (liveAt(id)) faceNormalAt(id, x, y, z);
  }

  /** decoration.faceHeight = px by pool id (DX-FACES). */
  static setFaceHeight(id, height) {
    if (liveAt(id)) faceHeightAt(id, height);
  }

  /** decoration.textureId = t by pool id (a bigAtlas animation index); the reach follows. */
  static setTextureId(id, textureId) {
    if (liveAt(id)) textureIdAt(id, textureId);
  }

  /** decoration.offsetX = v by pool id: the draw offset in world px; the reach follows. */
  static setOffsetX(id, v) {
    if (liveAt(id)) offsetXAt(id, v);
  }

  /** decoration.offsetY = v by pool id; the reach follows. */
  static setOffsetY(id, v) {
    if (liveAt(id)) offsetYAt(id, v);
  }

  /** decoration.sortOffsetY = v by pool id: world px added to the y it sorts at. */
  static setSortOffsetY(id, v) {
    if (liveAt(id)) sortOffsetYAt(id, v);
  }

  /** decoration.setSkew(skewX, skewY) by pool id (DX-DECOSKEW): a shear stops its sway and its turning. */
  static setSkew(id, skewX, skewY) {
    if (!liveAt(id)) return;
    SETTER_ARGS64[0] = skewX;
    SETTER_ARGS64[1] = skewY;
    skewAt(id);
  }

  /** decoration.skewX = v by pool id. */
  static setSkewX(id, v) {
    if (!liveAt(id)) return;
    SETTER_ARGS64[0] = v;
    SETTER_ARGS64[1] = DecorationComponent.skewY[id];
    skewAt(id);
  }

  /** decoration.skewY = v by pool id. */
  static setSkewY(id, v) {
    if (!liveAt(id)) return;
    SETTER_ARGS64[0] = DecorationComponent.skewX[id];
    SETTER_ARGS64[1] = v;
    skewAt(id);
  }

  /** decoration.sway = on by pool id (a sheared one does not sway). */
  static setSway(id, on) {
    if (liveAt(id) && !shearedAt(id)) swayAt(id, !!on);
  }

  /** decoration.swayAmplitude = radians by pool id. */
  static setSwayAmplitude(id, v) {
    if (liveAt(id)) swayAmplitudeAt(id, v);
  }

  /** decoration.swayFrequency = v by pool id. */
  static setSwayFrequency(id, v) {
    if (liveAt(id)) swayFrequencyAt(id, v);
  }

  /** decoration.impulseSway(amplitude, frequency) by pool id: no-op while it sways already, or sheared. */
  static impulseSway(id, amplitude, frequency) {
    if (!liveAt(id) || shearedAt(id)) return;
    SETTER_ARGS[0] = amplitude;
    SETTER_ARGS[1] = frequency;
    impulseSwayAt(id);
  }

  /** decoration.rotation = radians by pool id: its facing and its base facing (not when sheared). */
  static setRotation(id, radians) {
    if (!liveAt(id) || shearedAt(id)) return;
    SETTER_ARGS64[0] = radians;
    rotationAt(id);
  }

  /** decoration.baseRotation = radians by pool id (not when sheared). */
  static setBaseRotation(id, radians) {
    if (!liveAt(id) || shearedAt(id)) return;
    SETTER_ARGS64[0] = radians;
    rotationAt(id);
  }

  /** decoration.setBaseRotCS(c, s) by pool id: its facing as a unit complex (not when sheared). */
  static setBaseRotCS(id, c, s) {
    if (!liveAt(id) || shearedAt(id)) return;
    SETTER_ARGS[0] = c;
    SETTER_ARGS[1] = s;
    baseRotCSAt(id);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // The facade
  // ═══════════════════════════════════════════════════════════════════════════

  _isCurrent() {
    return (
      DecorationComponent.active[this.index] !== 0 &&
      (DecorationComponent.generation?.[this.index] ?? 0) === this._generation
    );
  }

  _isWorldOwned() {
    return (
      this._isCurrent() &&
      DecorationComponent.parentEntityIndex[this.index] === decorationNoParent()
    );
  }

  get active() {
    return this._isCurrent();
  }

  /** Where it stands (its offset aside): an attached one's is worked out from its parent when read (decorationPose). */
  get x() {
    return this._isCurrent() ? decorationPose(this.index, POSE)[0] : 0;
  }
  set x(v) {
    if (!this._isWorldOwned()) return;
    DecorationSpatial.move(this.index, v, DecorationComponent.y[this.index]);
  }

  get y() {
    return this._isCurrent() ? decorationPose(this.index, POSE)[1] : 0;
  }
  set y(v) {
    if (!this._isWorldOwned()) return;
    DecorationSpatial.move(this.index, DecorationComponent.x[this.index], v);
  }

  /**
   * Move a world-owned decoration and update the spatial hash.
   * No-op for inactive or parented decorations.
   * @param {number} x
   * @param {number} y
   */
  setPosition(x, y) {
    if (!this._isWorldOwned()) return;
    DecorationSpatial.move(this.index, x, y);
  }

  get scaleX() {
    return this._isCurrent() ? DecorationComponent.scaleX[this.index] : 0;
  }
  set scaleX(v) {
    if (this._isCurrent()) scaleXAt(this.index, v);
  }

  get scaleY() {
    return this._isCurrent() ? DecorationComponent.scaleY[this.index] : 0;
  }
  set scaleY(v) {
    if (this._isCurrent()) scaleYAt(this.index, v);
  }

  get alpha() {
    return this._isCurrent() ? DecorationComponent.alpha[this.index] : 0;
  }
  set alpha(v) {
    if (this._isCurrent()) alphaAt(this.index, v);
  }

  get tint() {
    return this._isCurrent() ? DecorationComponent.tint[this.index] : 0xffffff;
  }
  set tint(v) {
    if (this._isCurrent()) tintAt(this.index, v);
  }

  get localX() {
    return this._isCurrent() ? DecorationComponent.localX[this.index] : 0;
  }
  set localX(v) {
    if (this._isCurrent()) localXAt(this.index, v);
  }

  get localY() {
    return this._isCurrent() ? DecorationComponent.localY[this.index] : 0;
  }
  set localY(v) {
    if (this._isCurrent()) localYAt(this.index, v);
  }

  get anchorX() {
    return this._isCurrent() ? DecorationComponent.anchorX[this.index] : 0.5;
  }
  set anchorX(v) {
    if (this._isCurrent()) anchorXAt(this.index, v);
  }

  get anchorY() {
    return this._isCurrent() ? DecorationComponent.anchorY[this.index] : 0.5;
  }
  set anchorY(v) {
    if (this._isCurrent()) anchorYAt(this.index, v);
  }

  get innerZ() {
    return this._isCurrent() ? DecorationComponent.innerZ[this.index] : 0;
  }
  set innerZ(v) {
    if (this._isCurrent()) innerZAt(this.index, v | 0);
  }

  /** DX-FACES: whether this decoration is a face (it carries a normal, set at spawn or with setFaceNormal). */
  get isFace() {
    return this._isCurrent() && DecorationComponent.faceOct[this.index] !== 0;
  }

  /**
   * DX-FACES: makes this decoration a flat face looking along (x, y, z), in the floor's space (x along the screen, y
   * towards the camera, z up), lit as a surface; (0, 0, 0) makes it a sprite again. The normal is stored octahedral (a
   * few thousandths off). The first face turns the G-buffer on.
   */
  setFaceNormal(x, y, z) {
    if (this._isCurrent()) faceNormalAt(this.index, x, y, z);
  }

  /**
   * DX-FACES: this face's normal into `out` (unit length; 0, 0, 0 when it is no face).
   * @param {number[]|Float32Array|Float64Array} [out]
   */
  getFaceNormal(out = [0, 0, 0]) {
    const code = this._isCurrent() ? DecorationComponent.faceOct[this.index] : 0;
    if (code === 0) {
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      return out;
    }
    decodeFaceNormal(code, out);
    return out;
  }

  /** DX-FACES: px above the floor of the face at this decoration's position (0 to 1023.875, in steps of 1/8). */
  get faceHeight() {
    return this._isCurrent() ? decodeFaceHeight(DecorationComponent.faceZ[this.index]).height : 0;
  }
  set faceHeight(v) {
    if (this._isCurrent()) faceHeightAt(this.index, v);
  }

  get textureId() {
    return this._isCurrent() ? DecorationComponent.textureId[this.index] : 0;
  }
  set textureId(v) {
    if (this._isCurrent()) textureIdAt(this.index, v);
  }

  get offsetX() {
    return this._isCurrent() ? DecorationComponent.offsetX[this.index] : 0;
  }
  set offsetX(v) {
    if (this._isCurrent()) offsetXAt(this.index, v);
  }

  get offsetY() {
    return this._isCurrent() ? DecorationComponent.offsetY[this.index] : 0;
  }
  set offsetY(v) {
    if (this._isCurrent()) offsetYAt(this.index, v);
  }

  /** World px added to the y it sorts at (its own, or its parent's sort line when attached); not where it draws or culls. */
  get sortOffsetY() {
    return this._isCurrent() ? DecorationComponent.sortOffsetY[this.index] : 0;
  }
  set sortOffsetY(v) {
    if (this._isCurrent()) sortOffsetYAt(this.index, v);
  }

  /** DX-DECOSKEW. Horizontal shear of the scaled sprite about its anchor: x += skewX·y. 0 = none. */
  get skewX() {
    return this._isCurrent() ? DecorationComponent.skewX[this.index] : 0;
  }
  set skewX(v) {
    if (this._isCurrent()) this.setSkew(v, DecorationComponent.skewY[this.index]);
  }

  /** DX-DECOSKEW. Vertical shear: y += skewY·x (a wall seen at an angle). A sheared decoration does not turn or sway. */
  get skewY() {
    return this._isCurrent() ? DecorationComponent.skewY[this.index] : 0;
  }
  set skewY(v) {
    if (this._isCurrent()) this.setSkew(DecorationComponent.skewX[this.index], v);
  }

  /**
   * Both shears at once (DX-DECOSKEW). A shear stops the decoration's sway and, attached, its turning with the parent
   * (inheritParentRotation off); (0, 0) draws it unturned (set its rotation again to turn it).
   * @param {number} skewX
   * @param {number} skewY
   */
  setSkew(skewX, skewY) {
    if (!this._isCurrent()) return;
    SETTER_ARGS64[0] = skewX;
    SETTER_ARGS64[1] = skewY;
    skewAt(this.index);
  }

  /** Whether it sways: a loop, or an impulse whose half sine has not ended (N-673: swayingAt). */
  get sway() {
    return this._isCurrent() ? swayingAt(this.index) : false;
  }
  set sway(v) {
    if (!this._isCurrent() || shearedAt(this.index)) return;
    swayAt(this.index, !!v);
  }

  get swayAmplitude() {
    return this._isCurrent() ? DecorationComponent.swayAmplitude[this.index] : 0;
  }
  set swayAmplitude(v) {
    if (this._isCurrent()) swayAmplitudeAt(this.index, v);
  }

  get swayFrequency() {
    return this._isCurrent() ? DecorationComponent.swayFrequency[this.index] : 0;
  }
  set swayFrequency(v) {
    if (this._isCurrent()) swayFrequencyAt(this.index, v);
  }

  /**
   * One-shot half-sine sway (phase 0→π) then settle at baseRotation.
   * Same angular rate as continuous: dPhase/dt_ms = 0.002 * frequency.
   * No-op if already looping or mid-impulse (one whose half sine has ended is over: a new one starts).
   * @param {number} amplitude - Radians
   * @param {number} frequency - Speed multiplier (same as continuous swayFrequency)
   */
  impulseSway(amplitude, frequency) {
    if (!this._isCurrent() || shearedAt(this.index)) return;
    SETTER_ARGS[0] = amplitude;
    SETTER_ARGS[1] = frequency;
    impulseSwayAt(this.index);
  }

  /** Its facing in radians, never with its sway: attached, the parent's turn (when it inherits it) plus its base. */
  get rotation() {
    if (!this._isCurrent() || shearedAt(this.index)) return 0;
    decorationPose(this.index, POSE);
    return Math.atan2(POSE[3], POSE[2]);
  }
  set rotation(v) {
    if (!this._isCurrent() || shearedAt(this.index)) return;
    SETTER_ARGS64[0] = v;
    rotationAt(this.index);
  }

  get baseRotation() {
    if (!this._isCurrent() || shearedAt(this.index)) return 0;
    const i = this.index;
    return Math.atan2(DecorationComponent.baseRotS[i], DecorationComponent.baseRotC[i]);
  }
  set baseRotation(v) {
    if (!this._isCurrent() || shearedAt(this.index)) return;
    SETTER_ARGS64[0] = v;
    rotationAt(this.index);
  }

  /** Facing as unit complex (no atan2/cos/sin). */
  setBaseRotCS(c, s) {
    if (!this._isCurrent() || shearedAt(this.index)) return;
    SETTER_ARGS[0] = c;
    SETTER_ARGS[1] = s;
    baseRotCSAt(this.index);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// E-537: the setters' work, by pool id, for the facade (after its generation check) and the statics (after their active
// check). A double is passed only to work small enough that TurboFan always inlines it; larger work reads it from
// SETTER_ARGS (float32, what its column holds) or SETTER_ARGS64 (computed with before it is stored).
// ═══════════════════════════════════════════════════════════════════════════

/** A static's check: slot `id` holds a live decoration (false for an id outside the pool). */
function liveAt(id) {
  return DecorationComponent.active[id] > 0;
}

/** setPosition's check: live and world-owned (an attached one is placed by its parent). */
function worldOwnedAt(id) {
  return liveAt(id) && DecorationComponent.parentEntityIndex[id] === decorationNoParent();
}

/**
 * F10: a setter wrote slot `i`: it is marked for the renderer's copy (decorationMarks.js), after the write. DX-GPUDECO:
 * attached decorations too, as the GPU draws every decoration from its copy row (an attached one's row holds its local
 * and its parent; the parent's pose comes each frame from the parents list). A setter on it every frame (a car's
 * lights) costs one bit and one copy row a frame when the value changed, nothing when the column held it already (each
 * setter compares what its column holds after the write: a float32's rounding is the same value); an alpha or a tint
 * marks the tint word alone (alphaAt).
 */
function markDrawn(i) {
  DecorationMarks.mark(i);
}

/**
 * Slot i's alpha: its tint word alone goes to the GPU (DecorationMarks.markTint), and nothing when the column holds the
 * value already (a fade set every tick).
 */
function alphaAt(i, a) {
  const col = DecorationComponent.alpha;
  const old = col[i];
  col[i] = a;
  if (col[i] !== old) DecorationMarks.markTint(i);
}

/** Slot i's tint (0xRRGGBB), as alphaAt. */
function tintAt(i, tint) {
  const col = DecorationComponent.tint;
  const old = col[i];
  col[i] = tint;
  if (col[i] !== old) DecorationMarks.markTint(i);
}

/** Whether a shear stands for decoration i's facing (it then does not turn or sway). */
function shearedAt(i) {
  return DecorationComponent.skewX[i] !== 0 || DecorationComponent.skewY[i] !== 0;
}

function scaleXAt(i, v) {
  const col = DecorationComponent.scaleX;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

function scaleYAt(i, v) {
  const col = DecorationComponent.scaleY;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

/** DX-GPUDECO: an attached decoration's local raises the attached reach (the parents' cull). */
function localXAt(i, v) {
  const col = DecorationComponent.localX;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteLocal(i);
  markDrawn(i);
}

function localYAt(i, v) {
  const col = DecorationComponent.localY;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteLocal(i);
  markDrawn(i);
}

function anchorXAt(i, v) {
  const col = DecorationComponent.anchorX;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

function anchorYAt(i, v) {
  const col = DecorationComponent.anchorY;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

function textureIdAt(i, v) {
  const col = DecorationComponent.textureId;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

function offsetXAt(i, v) {
  const col = DecorationComponent.offsetX;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

function offsetYAt(i, v) {
  const col = DecorationComponent.offsetY;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  DecorationPool.noteReach(i); // N-141
  markDrawn(i);
}

/** innerZ: z an int, clamped; a face's depth tie (in its height's top bits) follows. */
function innerZAt(i, z) {
  const clamped = z < DECORATION_INNER_Z_MIN ? DECORATION_INNER_Z_MIN : z > DECORATION_INNER_Z_MAX ? DECORATION_INNER_Z_MAX : z;
  if (DecorationComponent.innerZ[i] === clamped) return;
  DecorationComponent.innerZ[i] = clamped;
  // N-263: a face's innerZ is also its depth's tie on a shared plane (DX-FACEDEPTH), in its height's top bits.
  if (DecorationComponent.faceOct[i] !== 0) {
    DecorationComponent.faceZ[i] = encodeFaceHeight(decodeFaceHeight(DecorationComponent.faceZ[i]).height, clamped);
  }
  markDrawn(i);
}

function faceNormalAt(i, x, y, z) {
  const oct = encodeFaceNormal(x, y, z);
  DecorationComponent.faceOct[i] = oct;
  if (oct !== 0) DecorationPool._markFacesInUse();
  markDrawn(i);
}

function faceHeightAt(i, v) {
  const z = encodeFaceHeight(+v || 0, DecorationComponent.innerZ[i]);
  if (DecorationComponent.faceZ[i] === z) return;
  DecorationComponent.faceZ[i] = z;
  markDrawn(i);
}

/** setSkew: skewX and skewY in SETTER_ARGS64[0] and [1], exactly as given (the facing's marker is computed from them). */
function skewAt(i) {
  const skewX = SETTER_ARGS64[0];
  const skewY = SETTER_ARGS64[1];
  DecorationComponent.skewX[i] = skewX;
  DecorationComponent.skewY[i] = skewY;
  const sheared = skewX !== 0 || skewY !== 0;
  const c = sheared ? skewMarkerC(skewX, skewY) : 1;
  const s = sheared ? skewX : 0;
  DecorationComponent.baseRotC[i] = c;
  DecorationComponent.baseRotS[i] = s;
  if (sheared) {
    DecorationComponent.sway[i] = SWAY_OFF;
    DecorationComponent.inheritParentRotation[i] = 0;
  }
  DecorationPool.noteReach(i);
  markDrawn(i);
}

/** sway = on (a boolean), on a decoration that is not sheared: turning, or shearing if it was spawned with swaySkew. */
function swayAt(i, on) {
  DecorationComponent.sway[i] = !on ? SWAY_OFF : DecorationComponent.swaySkew[i] ? SWAY_LOOP_SKEW : SWAY_LOOP;
  if (DecorationComponent.swaySkew[i]) DecorationPool.noteReach(i);
  markDrawn(i);
}

/**
 * N-673: whether decoration i sways: a loop, or an impulse whose half sine has not ended. Nothing writes a decoration's
 * mode back to SWAY_OFF when its impulse ends (the GPU draws 0 past it), so its end is read from the clock its start was
 * taken on and the GPU sways it by (decorationGpuSway.js decoImpulseEnded), when asked: nothing runs a frame for it.
 * DX-GPUDECO: attached decorations too, as the GPU sways them on the same clock.
 */
function swayingAt(i) {
  const mode = DecorationComponent.sway[i];
  if (mode !== SWAY_IMPULSE) return mode !== SWAY_OFF;
  return !decoImpulseEnded(clockNow(), DecorationComponent.swayStart[i], DecorationComponent.swayFrequency[i]);
}

/** impulseSway: amplitude and frequency in SETTER_ARGS[0] and [1] (float32, as their columns hold them). */
function impulseSwayAt(i) {
  const amplitude = SETTER_ARGS[0];
  const frequency = SETTER_ARGS[1];
  if (swayingAt(i)) return;
  DecorationComponent.sway[i] = SWAY_IMPULSE;
  DecorationComponent.swayAmplitude[i] = amplitude;
  DecorationComponent.swayFrequency[i] = frequency < 0 ? -frequency : frequency;
  // E-203: where the GPU's half sine starts (the sim clock's ms, as an animation's start).
  DecorationComponent.swayStart[i] = clockNow();
  markDrawn(i);
}

/** rotation and baseRotation (the same write): the radians in SETTER_ARGS64[0]. */
function rotationAt(i) {
  const v = SETTER_ARGS64[0];
  const rc = DecorationComponent.baseRotC;
  const rs = DecorationComponent.baseRotS;
  const c0 = rc[i];
  const s0 = rs[i];
  rc[i] = Math.cos(v);
  rs[i] = Math.sin(v);
  if (rc[i] !== c0 || rs[i] !== s0) markDrawn(i);
}

/** setBaseRotCS: c and s in SETTER_ARGS[0] and [1]. */
function baseRotCSAt(i) {
  const c = SETTER_ARGS[0];
  const s = SETTER_ARGS[1];
  const rc = DecorationComponent.baseRotC;
  const rs = DecorationComponent.baseRotS;
  if (rc[i] === c && rs[i] === s) return;
  rc[i] = c;
  rs[i] = s;
  markDrawn(i);
}

/** sortOffsetY (world px), as the one-column setters: nothing marked when the column holds it. */
function sortOffsetYAt(i, v) {
  const col = DecorationComponent.sortOffsetY;
  const old = col[i];
  col[i] = v;
  if (col[i] !== old) markDrawn(i);
}

function swayAmplitudeAt(i, v) {
  const col = DecorationComponent.swayAmplitude;
  const old = col[i];
  col[i] = v;
  if (col[i] === old) return;
  if (DecorationComponent.sway[i] === SWAY_LOOP_SKEW) DecorationPool.noteReach(i);
  markDrawn(i);
}

function swayFrequencyAt(i, v) {
  const col = DecorationComponent.swayFrequency;
  const old = col[i];
  col[i] = v;
  if (col[i] !== old) markDrawn(i);
}

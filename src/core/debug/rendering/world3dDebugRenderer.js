// world3dDebugRenderer.js — the 3D world the engine rebuilds, drawn as wireframes over the game with the game's camera,
// so a wrong height, a card off its foot or a lamp's elevation shows as lines and not as an odd shadow. Main thread only,
// and only for the layers whose bit is on in SHOW_WORLD_3D (debugFlags.js WORLD_3D_LAYERS).
//
// A frame reads the columns of what is on the screen, hands each one's numbers to world3dGeometry.js (which writes
// segments in canvas px) and strokes each layer's lines once: a path and a stroke a layer and colour, not a shape.
// Nothing is allocated in a steady frame: the scratch typed arrays and the segment buffers are the renderer's and grow
// only when a frame needs more than any before it. What leaves the screen is skipped before any projection.

import { LightEmitter } from '../../../components/lightEmitter.js';
import { CAST_KIND, ShadowCaster } from '../../../components/shadowCaster.js';
import { SpriteRenderer } from '../../../components/spriteRenderer.js';
import { Transform } from '../../../components/transform.js';
import { VolumeShadowCaster } from '../../../components/volumeShadowCaster.js';
import { MeshGeometry } from '../../meshGeometry.js';
import { MeshRenderer } from '../../../components/meshRenderer.js';
import { Sun } from '../../sun.js';
import { sunMapTerms, towardsSunInFloor } from '../../../render/sunShadowMap.js';
import {
  LATHE_POSE_ANCHOR_X, LATHE_POSE_ANCHOR_Y, LATHE_POSE_FLOATS, LATHE_POSE_HEIGHT, LATHE_POSE_SCALE_X, LATHE_POSE_SCALE_Y,
  LATHE_POSE_X, LATHE_POSE_Y, LATHE_POSE_Z,
} from '../../../render/latheShadowMap.js';
import { cameraFloorScaleY, cameraHeightScaleY } from '../../../util/cameraView.js';
import { DEBUG_FLAGS, WORLD_3D_LAYERS } from '../debugFlags.js';
import {
  VIEW_CAM_X, VIEW_CAM_Y, VIEW_FLOATS, VIEW_FLOOR_SCALE_Y, VIEW_HEIGHT, VIEW_HEIGHT_SCALE_Y, VIEW_WIDTH, VIEW_ZOOM,
  readEntityPose, setProjectionView,
} from './debugProjection.js';
import { FrameCache } from './world3dFrames.js';
import {
  CARD, frameRaise, pushCard, pushFootprint, pushHeight, pushLathe, pushLight, pushSunRay, pushVolume,
} from './world3dGeometry.js';
import { SegmentBuffer } from './world3dSegments.js';

/** One colour a layer's lines (a layer with two kinds of line has two). */
const STYLE_VOLUMES = 'rgba(170, 130, 255, 0.95)';
const STYLE_SOLIDS = 'rgba(255, 140, 90, 0.95)';
const STYLE_CARDS = 'rgba(255, 255, 255, 0.95)';
const STYLE_BASES = 'rgba(255, 255, 255, 0.45)';
const STYLE_LAMPS = 'rgba(255, 230, 90, 0.95)';
const STYLE_SUN = 'rgba(255, 170, 40, 1)';
const STYLE_HEIGHTS = 'rgba(90, 220, 255, 0.95)';
const STYLE_LATHES = 'rgba(120, 255, 140, 0.9)';

/** The sun's ray, in canvas px. */
const SUN_RAY_PX = 120;
/** How far past the canvas an entity's origin may be before its lines cannot reach it, besides its own size. */
const CULL_MARGIN_PX = 32;

export class World3dDebugRenderer {
  constructor() {
    this._view = new Float64Array(VIEW_FLOATS);
    this._pose4 = new Float32Array(4);
    this._card = new Float64Array(CARD.FLOATS);
    // A lamp's floor point: x, y.
    this._lamp = new Float64Array(2);
    // The sun in floor space (towardsSunInFloor) and its terms (sunMapTerms): kx, ky, and the cards' direction across it.
    this._towards = new Float32Array(4);
    this._terms = new Float32Array(4);
    // DX-LATHE: a lathe caster's pose (latheShadowMap.js LATHE_POSE_*) and the camera's terms (1 / floorScaleY, heightScaleY).
    this._lathePose = new Float32Array(LATHE_POSE_FLOATS);
    this._latheTerms = new Float32Array(2);
    this._sunOn = false;
    this._frames = new FrameCache();
    this._volumes = new SegmentBuffer(STYLE_VOLUMES);
    this._solids = new SegmentBuffer(STYLE_SOLIDS);
    this._cards = new SegmentBuffer(STYLE_CARDS);
    this._bases = new SegmentBuffer(STYLE_BASES);
    this._lamps = new SegmentBuffer(STYLE_LAMPS);
    this._sun = new SegmentBuffer(STYLE_SUN);
    this._heights = new SegmentBuffer(STYLE_HEIGHTS);
    this._lathes = new SegmentBuffer(STYLE_LATHES);
    // In drawing order: a layer's lines over those of the one before.
    this._buffers = [
      this._volumes, this._solids, this._bases, this._cards, this._lathes, this._heights, this._lamps, this._sun,
    ];
  }

  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {{ width: number, height: number }} canvas
   * @param {{ x: number, y: number }} camera the world point at the canvas's top left
   * @param {number} zoom
   * @param {object|null} pose the display pose (DebugCanvas._colliderPose)
   * @param {import('../debugFlags.js').DebugFlags} flags
   * @param {object|null} scene its config.camera gives the two scales, its bigAtlasJson the frames
   */
  draw(ctx, canvas, camera, zoom, pose, flags, scene) {
    const layers = flags.getWorld3dLayers();
    if (layers === 0) return;
    const config = scene ? scene.config : null;
    const floorScaleY = cameraFloorScaleY(config);
    setProjectionView(this._view, camera, zoom, canvas, floorScaleY, cameraHeightScaleY(config));
    for (let b = 0; b < this._buffers.length; b++) this._buffers[b].clear();

    // "Selected only" draws the selected entity alone, as the meshes do.
    const selected = flags.getSelectedEntity();
    const only = flags.isEnabled(DEBUG_FLAGS.SHOW_ACTIVE_ONLY) && selected >= 0 ? selected : -1;
    this._sunOn = (layers & (WORLD_3D_LAYERS.cards | WORLD_3D_LAYERS.lights)) !== 0 && this._updateSun(floorScaleY);

    if (layers & WORLD_3D_LAYERS.volumes) this._collectVolumes(pose, only);
    if (layers & (WORLD_3D_LAYERS.cards | WORLD_3D_LAYERS.solids)) this._collectSprites(layers, pose, only, selected, scene);
    if (layers & WORLD_3D_LAYERS.lights) this._collectLights(pose, only);
    if (layers & WORLD_3D_LAYERS.lathes) this._collectLathes(pose, only, scene);
    if (layers & WORLD_3D_LAYERS.heights) this._collectHeights(pose, only);

    ctx.lineWidth = 1;
    for (let b = 0; b < this._buffers.length; b++) this._buffers[b].stroke(ctx);
  }

  /** The records read from the atlas go: the debug UI closed or the scene changed. */
  release() {
    this._frames.release();
  }

  /** The sun's terms for this frame; false when the scene has no sun on (its cards and ray have nothing to turn to). */
  _updateSun(floorScaleY) {
    if (!Sun.isInitialized || !Sun.enabled) return false;
    towardsSunInFloor(Sun.elevation, Sun.shadowDirX, Sun.shadowDirY, floorScaleY, this._towards);
    sunMapTerms(this._towards, this._terms, Sun.shadowMaxLengthRatio);
    return true;
  }

  /** Every volume ShadowCaster.setBox, addLevel or setHull made: its triangles' edges at its pose and heights. */
  _collectVolumes(pose, only) {
    const floorScales = VolumeShadowCaster.floorScaleY;
    const active = Transform.active;
    const xs = MeshGeometry.vertexX;
    if (!floorScales || !active || !xs || !MeshGeometry.uvU || !MeshGeometry.indices) return;
    const visible = MeshRenderer.renderVisible;
    const n = floorScales.length < active.length ? floorScales.length : active.length;
    const p = this._pose4;
    // DX-WORLD3D 1g: a volume stands on its owner's Transform.z, as the maps cast it (screen px of height).
    const zs = Transform.z;
    const rise = this._view[VIEW_HEIGHT_SCALE_Y];
    for (let i = 0; i < n; i++) {
      const floorScale = floorScales[i];
      if (!(floorScale > 0) || !active[i]) continue;
      if (only >= 0 && i !== only) continue;
      if (visible && !visible[i]) continue;
      const base = MeshGeometry.vertOffset[i] | 0;
      const indexAt = MeshGeometry.indexOffset[i] | 0;
      if (base < 0 || indexAt < 0) continue;
      readEntityPose(i, pose, p);
      pushVolume(
        this._volumes, this._view, p[0], p[1], p[2], p[3], floorScale, xs, MeshGeometry.vertexY, MeshGeometry.uvU,
        base, MeshGeometry.vertCount[i] | 0, MeshGeometry.indices, indexAt, MeshGeometry.indexCount[i] >>> 0,
        zs ? zs[i] * rise : 0,
      );
    }
  }

  /** The lamp the light panel has selected (the inspector's entity, when it holds a light), or -1: the sun. */
  _selectedLamp(selected) {
    const lights = LightEmitter.active;
    if (selected < 0 || !lights || selected >= lights.length) return -1;
    return lights[selected] === 1 && Transform.active[selected] === 1 ? selected : -1;
  }

  /** A lamp's floor point, world px: its entity's pose and its offset turned by it (what the lamp draws and lights from). */
  _lightPoint(i, pose, out) {
    const p = this._pose4;
    readEntityPose(i, pose, p);
    const ox = LightEmitter.offsetX ? LightEmitter.offsetX[i] : 0;
    const oy = LightEmitter.offsetY ? LightEmitter.offsetY[i] : 0;
    out[0] = p[0] + ox * p[2] - oy * p[3];
    out[1] = p[1] + ox * p[3] + oy * p[2];
  }

  /**
   * The sprite casters: each frame's footprint as a solid (the Solids layer), the rest as the card they cast (the Cards
   * layer), turned to the sun or, with a lamp selected, to that lamp. A caster with a frame of its own
   * (setSprite({ frame })) is drawn from its sprite's frame.
   */
  _collectSprites(layers, pose, only, selected, scene) {
    const casting = ShadowCaster.active;
    const sprites = SpriteRenderer.active;
    const active = Transform.active;
    const json = scene ? scene.bigAtlasJson : null;
    if (!casting || !sprites || !active || !json) return;
    const lamp = this._selectedLamp(selected);
    if (lamp < 0 && !this._sunOn) return;
    const lampXY = this._lamp;
    if (lamp >= 0) this._lightPoint(lamp, pose, lampXY);
    const terms = this._terms;
    const sunLength = Math.sqrt(terms[0] * terms[0] + terms[1] * terms[1]);
    const sunToX = sunLength > 1e-6 ? terms[0] / sunLength : 0;
    const sunToY = sunLength > 1e-6 ? terms[1] / sunLength : 0;
    const kinds = lamp >= 0 ? ShadowCaster.lampKind : ShadowCaster.sunKind;
    const view = this._view;
    const zoom = view[VIEW_ZOOM];
    const camX = view[VIEW_CAM_X];
    const camY = view[VIEW_CAM_Y];
    const width = view[VIEW_WIDTH];
    const height = view[VIEW_HEIGHT];
    const floorScaleY = view[VIEW_FLOOR_SCALE_Y];
    const heightScaleY = view[VIEW_HEIGHT_SCALE_Y];
    const visible = SpriteRenderer.renderVisible;
    const zs = Transform.z;
    const p = this._pose4;
    const a = this._card;
    const n = Math.min(casting.length, sprites.length, active.length);
    for (let i = 0; i < n; i++) {
      if (!casting[i] || !active[i] || !sprites[i]) continue;
      if (only >= 0 && i !== only) continue;
      if (visible && !visible[i]) continue;
      // Boxes, hulls, walls and "none" cast no sprite shadow: another layer shows what they cast.
      const kind = kinds[i];
      if (kind > CAST_KIND.HEIGHT_MAP) continue;
      const heightMultiplier = ShadowCaster.heightMultiplier[i];
      if (!(heightMultiplier > 0)) continue;
      readEntityPose(i, pose, p);
      // N-532 1g: a caster at a height casts from its rows raised by its z: its card and solid stand that much higher.
      const lift = zs ? zs[i] * heightScaleY : 0;
      const liftedY = p[1] - lift;
      const margin = (SpriteRenderer.boundsHalfW[i] + SpriteRenderer.boundsHalfH[i]) * 2 * zoom + CULL_MARGIN_PX;
      const sx = (p[0] - camX) * zoom;
      const sy = (liftedY - camY) * zoom;
      if (sx < -margin || sx > width + margin || sy < -margin || sy > height + margin) continue;
      const frame = this._frames.frameOf(i, json);
      if (frame === null) continue;
      const scaleX = SpriteRenderer.scaleX[i];
      const scaleY = SpriteRenderer.scaleY[i];
      // A render with a footprint casts its solid (unless its caster is a card, or the frame casts its card): a footprint.
      if (frame.footprint.length >= 6 && !frame.casts && kind !== CAST_KIND.SPRITE) {
        if (layers & WORLD_3D_LAYERS.solids) {
          const absY = scaleY < 0 ? -scaleY : scaleY;
          pushFootprint(
            this._solids, view, p[0], liftedY, scaleX, scaleY, frame.footprint, frame.footprint.length >> 1,
            frameRaise(frame, absY, heightScaleY) * heightMultiplier,
          );
        }
        continue;
      }
      if (!(layers & WORLD_3D_LAYERS.cards)) continue;
      // The card's foot, base and quad are all placed from PY on the floor: lifted, they all rise.
      a[CARD.PX] = p[0];
      a[CARD.PY] = liftedY;
      a[CARD.SCALE_X] = scaleX;
      a[CARD.SCALE_Y] = scaleY;
      a[CARD.ANCHOR_X] = SpriteRenderer.anchorX[i];
      a[CARD.ANCHOR_Y] = SpriteRenderer.anchorY[i];
      a[CARD.OFFSET_X] = ShadowCaster.anchorOffsetX[i];
      a[CARD.OFFSET_Y] = ShadowCaster.anchorOffsetY[i];
      a[CARD.HEIGHT] = heightMultiplier;
      a[CARD.BASE_RADIUS] = ShadowCaster.baseRadius[i];
      const fixed = ShadowCaster.orient[i] === 1;
      a[CARD.FIXED] = fixed ? 1 : 0;
      if (fixed) {
        // A card along the object lies along its turn, whatever the light.
        a[CARD.PERP_X] = p[2];
        a[CARD.PERP_Y] = p[3];
        a[CARD.TO_X] = 0;
        a[CARD.TO_Y] = 0;
      } else if (lamp < 0) {
        a[CARD.TO_X] = sunToX;
        a[CARD.TO_Y] = sunToY;
        a[CARD.PERP_X] = terms[2];
        a[CARD.PERP_Y] = terms[3];
      } else {
        // The way to the lamp in floor space, and across it with its x not negative (a card is never mirrored).
        const dx = lampXY[0] - p[0];
        const dy = (lampXY[1] - p[1]) / floorScaleY;
        const length = Math.sqrt(dx * dx + dy * dy);
        const toX = length > 1e-3 ? dx / length : 0;
        const toY = length > 1e-3 ? dy / length : 0;
        const rightX = length > 1e-3 ? toY : 1;
        const rightY = length > 1e-3 ? -toX : 0;
        a[CARD.TO_X] = toX;
        a[CARD.TO_Y] = toY;
        a[CARD.PERP_X] = rightX < 0 ? -rightX : rightX;
        a[CARD.PERP_Y] = rightX < 0 ? -rightY : rightY;
      }
      pushCard(this._cards, this._bases, view, frame, a);
    }
  }

  /**
   * Each LightEmitter: its reach on the floor, a stem up to its source (its elevation over its entity's z), a mark when it
   * casts shadows; and the sun's ray.
   */
  _collectLights(pose, only) {
    const lights = LightEmitter.active;
    const active = Transform.active;
    if (lights && active) {
      const view = this._view;
      const zoom = view[VIEW_ZOOM];
      const camX = view[VIEW_CAM_X];
      const camY = view[VIEW_CAM_Y];
      const width = view[VIEW_WIDTH];
      const height = view[VIEW_HEIGHT];
      const floorScaleY = view[VIEW_FLOOR_SCALE_Y];
      const heightScaleY = view[VIEW_HEIGHT_SCALE_Y];
      const at = this._lamp;
      const n = lights.length < active.length ? lights.length : active.length;
      for (let i = 0; i < n; i++) {
        if (!lights[i] || !active[i]) continue;
        if (only >= 0 && i !== only) continue;
        this._lightPoint(i, pose, at);
        const radius = LightEmitter.radius[i];
        const elevation = LightEmitter.elevation[i] + Transform.z[i];
        const reachX = radius * zoom;
        const reachY = reachX * floorScaleY;
        const sx = (at[0] - camX) * zoom;
        const sy = (at[1] - camY) * zoom;
        if (sx + reachX < 0 || sx - reachX > width || sy + reachY < 0 || sy - reachY - elevation * heightScaleY * zoom > height) continue;
        pushLight(this._lamps, view, at[0], at[1], radius, elevation, LightEmitter.castShadows[i] !== 0);
      }
    }
    if (this._sunOn) pushSunRay(this._sun, this._view, this._towards[0], this._towards[1], this._towards[2], SUN_RAY_PX);
  }

  /**
   * DX-LATHE: each lathe caster (setLathe, for the sun or the lamps) as the lathe it casts, from the frame its card would
   * cast (its own frame from setSprite({ frame }), with that frame's scale and anchor where set) at its pose and z.
   */
  _collectLathes(pose, only, scene) {
    const casting = ShadowCaster.active;
    const sprites = SpriteRenderer.active;
    const active = Transform.active;
    const json = scene ? scene.bigAtlasJson : null;
    if (!casting || !sprites || !active || !json) return;
    const sunKinds = ShadowCaster.sunKind;
    const lampKinds = ShadowCaster.lampKind;
    const view = this._view;
    const zoom = view[VIEW_ZOOM];
    const camX = view[VIEW_CAM_X];
    const camY = view[VIEW_CAM_Y];
    const width = view[VIEW_WIDTH];
    const height = view[VIEW_HEIGHT];
    const terms = this._latheTerms;
    terms[0] = 1 / view[VIEW_FLOOR_SCALE_Y];
    terms[1] = view[VIEW_HEIGHT_SCALE_Y];
    const visible = SpriteRenderer.renderVisible;
    const p = this._pose4;
    const a = this._lathePose;
    const n = Math.min(casting.length, sprites.length, active.length);
    for (let i = 0; i < n; i++) {
      if (sunKinds[i] !== CAST_KIND.LATHE && lampKinds[i] !== CAST_KIND.LATHE) continue;
      if (!casting[i] || !active[i] || !sprites[i]) continue;
      if (only >= 0 && i !== only) continue;
      if (visible && !visible[i]) continue;
      const own = ShadowCaster.textureId[i];
      const frame = own > 0 ? this._frames.ownFrameOf(own, json) : this._frames.frameOf(i, json);
      if (frame === null) continue;
      const ownScaleX = own > 0 ? ShadowCaster.textureScaleX[i] : 0;
      const ownScaleY = own > 0 ? ShadowCaster.textureScaleY[i] : 0;
      const scaleX = ownScaleX !== 0 ? ownScaleX : SpriteRenderer.scaleX[i];
      const scaleY = ownScaleY !== 0 ? ownScaleY : SpriteRenderer.scaleY[i];
      readEntityPose(i, pose, p);
      const reach = (frame.sizeW * (scaleX < 0 ? -scaleX : scaleX) + frame.sizeH * (scaleY < 0 ? -scaleY : scaleY)) * zoom;
      const sx = (p[0] - camX) * zoom;
      const sy = (p[1] - camY) * zoom;
      // Its shadow falls from its floor point and its profile is drawn z higher: either in view keeps it.
      const lift = Math.max(0, Transform.z[i]) * view[VIEW_HEIGHT_SCALE_Y] * zoom;
      const margin = reach + CULL_MARGIN_PX;
      if (sx < -margin || sx > width + margin || sy < -margin || sy - lift > height + margin) continue;
      const ownAnchorX = own > 0 ? ShadowCaster.textureAnchorX[i] : NaN;
      const ownAnchorY = own > 0 ? ShadowCaster.textureAnchorY[i] : NaN;
      a[LATHE_POSE_X] = p[0];
      a[LATHE_POSE_Y] = p[1];
      a[LATHE_POSE_Z] = Transform.z[i];
      a[LATHE_POSE_SCALE_X] = scaleX;
      a[LATHE_POSE_SCALE_Y] = scaleY;
      a[LATHE_POSE_ANCHOR_X] = ownAnchorX === ownAnchorX ? ownAnchorX : SpriteRenderer.anchorX[i];
      a[LATHE_POSE_ANCHOR_Y] = ownAnchorY === ownAnchorY ? ownAnchorY : SpriteRenderer.anchorY[i];
      a[LATHE_POSE_HEIGHT] = ShadowCaster.heightMultiplier[i];
      pushLathe(this._lathes, view, frame, a, terms);
    }
  }

  /** Transform.z: for each entity with z not 0, a cross on the floor under it and a stem up to where it is drawn. */
  _collectHeights(pose, only) {
    const active = Transform.active;
    const zs = Transform.z;
    if (!active || !zs) return;
    const view = this._view;
    const zoom = view[VIEW_ZOOM];
    const camX = view[VIEW_CAM_X];
    const camY = view[VIEW_CAM_Y];
    const width = view[VIEW_WIDTH] + CULL_MARGIN_PX;
    const height = view[VIEW_HEIGHT] + CULL_MARGIN_PX;
    const rise = view[VIEW_HEIGHT_SCALE_Y] * zoom;
    const at = this._pose4;
    const n = active.length < zs.length ? active.length : zs.length;
    for (let i = 0; i < n; i++) {
      const z = zs[i];
      if (z === 0 || !active[i]) continue;
      if (only >= 0 && i !== only) continue;
      readEntityPose(i, pose, at);
      const sx = (at[0] - camX) * zoom;
      const sy = (at[1] - camY) * zoom;
      const top = sy - z * rise;
      const low = top < sy ? top : sy;
      const high = top < sy ? sy : top;
      if (sx < -CULL_MARGIN_PX || sx > width || high < -CULL_MARGIN_PX || low > height) continue;
      pushHeight(this._heights, view, at[0], at[1], z);
    }
  }
}

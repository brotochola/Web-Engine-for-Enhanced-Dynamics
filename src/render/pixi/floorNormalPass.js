/**
 * DX-FLOORNORMALS: the floor normal target and the pass that draws it (src/render/floorNormals.js says what it holds and
 * why). Each floor layer that brings maps gives this pass a display object of its normals: a tilemap its pages over its
 * tileset's normal page (scenery.js), a worldRect shader floor its normalFragment over its quad (customLayers.js). The
 * pass draws them, in their layers' order, into a target the face map's size and place, right after the face map
 * (lighting.js renderLightingToTexture), only when what they show changed: the camera, the target's size, which layers
 * show, or a layer's uniforms, pictures or tiles (`changed`). Where the relief no longer shows at the camera's zoom
 * (floorReliefStrength 0) it is not drawn at all.
 *
 * Each object is placed as its layer's colour is on the stage, in canvas px (a tilemap's container's transform copied,
 * a worldRect's camera placed); the pass's transform takes canvas px to the target's texels, a texel in from its corner as
 * the face map is (N-272).
 */

import { Layer } from '../../core/layer.js';
import { Container, Matrix, RenderTexture, Texture } from '../../vendor/pixi.min.js';
import { createFloorNormalsCache, floorNormalsStale, floorReliefStrength } from '../floorNormals.js';
import { layerIsVisible } from './layerHelpers.js';

/** The floor normal pass of one renderer worker. */
export class PixiFloorNormals {
  /** @param {object} worker the PixiRenderer that owns this */
  constructor(worker) {
    this.worker = worker;
    // A floor layer brings maps: decided once, before the light pass is made (pixiWorker _initLighting).
    this.on = false;
    // The target (RGBA8, the face map's size), made with the face map (lighting.js createFaceMap).
    this.rt = null;
    // The layers' normal objects, sorted by their layers' zIndex.
    this.root = null;
    // Canvas px to the target's texels: the light's resolution, a texel in (N-272).
    this.transform = new Matrix();
    // The light pass's uFloorRelief: x the relief's share at this zoom (floorReliefStrength).
    this.relief = new Float32Array(4);
    this.cache = createFloorNormalsCache();
    // A layer's normals changed (its uniforms, pictures or tiles, or the layers themselves): drawn again.
    this.changed = true;
    /** @type {Array<{ layerId: number, object: object, follow: object|null, everyFrame: boolean }>} */
    this.layers = [];
    // A layer with maps over the entities was said once (its relief is not drawn: nothing it covers is the floor).
    this.aboveWarned = false;
    /** Times the target was drawn since the start (tests read it). */
    this.draws = 0;
  }

  /**
   * A floor layer's normals: drawn into the target while its layer shows.
   * @param {number} layerId
   * @param {object} object its display object (in its layer's own units)
   * @param {object|null} follow the stage container whose transform it copies (a tilemap's); null: placed by the world
   *   camera (a worldRect's)
   * @param {boolean} [everyFrame] its shader reads the frame's time: drawn every light pass
   */
  add(layerId, object, follow, everyFrame = false) {
    const entities = Layer.entities;
    if (entities && Layer._zIndex && Layer._zIndex[layerId] > Layer._zIndex[entities.id]) {
      if (!this.aboveWarned) {
        this.aboveWarned = true;
        console.warn(`WeedJS: layer "${Layer.getName(layerId)}" brings floor maps (normalMap, heightMap or normalFragment) ` +
          'but is drawn over the entities: only a floor under them lights with relief, so its maps are left out.');
      }
      return false;
    }
    if (this.root === null) {
      this.root = new Container();
      this.root.sortableChildren = true;
    }
    object.zIndex = Layer._zIndex ? Layer._zIndex[layerId] : layerId;
    this.root.addChild(object);
    this.layers.push({ layerId, object, follow, everyFrame });
    this.changed = true;
    return true;
  }

  /** A floor layer's normals off the target (its layer goes). */
  remove(object) {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      if (this.layers[i].object !== object) continue;
      this.layers.splice(i, 1);
      if (object.parent) object.parent.removeChild(object);
      this.changed = true;
    }
  }

  /**
   * The target, at the face map's size, bound to the light pass (any earlier one let go of first).
   * @param {number} width
   * @param {number} height
   * @param {object|null} resources the light pass's shader resources
   */
  createTarget(width, height, resources) {
    this.releaseTarget(resources);
    this.rt = RenderTexture.create({ width, height, scaleMode: 'nearest' });
    if (resources) resources.uFloorNormals = this.rt.source;
    const res = this.worker.lightingResolution || 1;
    const mx = this.transform;
    mx.a = res;
    mx.b = 0;
    mx.c = 0;
    mx.d = res;
    mx.tx = -1;
    mx.ty = -1;
    this.cache.drawn = false;
  }

  /** The target let go of (the light pass reads the empty texture until the next one). */
  releaseTarget(resources) {
    const rt = this.rt;
    if (rt === null) return;
    if (resources && resources.uFloorNormals) resources.uFloorNormals = Texture.EMPTY.source;
    this.rt = null;
    rt.destroy(true);
  }

  /** The relief's share at this frame's zoom, into the light pass's uniform (before its update). */
  writeStrength() {
    this.relief[0] = this.rt !== null ? floorReliefStrength(this.worker._renderZoom, this.worker.lightingResolution || 1) : 0;
  }

  /** The target drawn for this frame, when what it shows changed (after the face map, before the light pass). */
  render() {
    const rt = this.rt;
    if (rt === null || !(this.relief[0] > 0)) return;
    const w = this.worker;
    const list = this.layers;
    // Which layers show, as one number; their zIndex followed.
    let signature = list.length;
    let changed = this.changed;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const shown = layerIsVisible(e.layerId);
      if (e.object.visible !== shown) e.object.visible = shown;
      if (!shown) continue;
      signature = (signature * 31 + e.layerId + 1) % 2147483647;
      if (e.everyFrame) changed = true;
      const z = Layer._zIndex ? Layer._zIndex[e.layerId] : e.object.zIndex;
      if (e.object.zIndex !== z) e.object.zIndex = z;
    }
    const zoom = w._renderZoom;
    const x = w._renderCameraX;
    const y = w._renderCameraY;
    const rot = w._renderCameraRot || 0;
    if (!floorNormalsStale(this.cache, zoom, x, y, rot, rt.width, rt.height, signature, changed)) return;
    this.changed = false;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e.object.visible) continue;
      const o = e.object;
      const f = e.follow;
      if (f === null) {
        w._placeWorldCamera(o, zoom, x, y, rot);
        continue;
      }
      o.position.set(f.position.x, f.position.y);
      o.scale.set(f.scale.x, f.scale.y);
      o.pivot.set(f.pivot.x, f.pivot.y);
      o.rotation = f.rotation;
    }
    const opts = w._rtRenderOpts;
    opts.container = this.root !== null ? this.root : w._rtEmptyContainer;
    opts.target = rt;
    opts.clear = true;
    opts.clearColor = w._clearTransparent;
    opts.transform = this.transform;
    // N-272: drawn inside the edge ring, as the face map.
    opts.frame = w.lighting.faceRtFrame;
    // No GPU (lost): nothing went into the target, so the next light pass draws again.
    if (w._submitRender(opts)) this.draws++;
    else this.cache.drawn = false;
    opts.transform = null;
    opts.frame = null;
  }

  /** Drawn again at the next light pass (a restored context lost the target's pixels). */
  invalidate() {
    this.cache.drawn = false;
  }
}

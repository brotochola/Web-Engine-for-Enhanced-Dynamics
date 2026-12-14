/**
 * The particles that stand among the entities (their own, and a layer's of `sortWithEntities`), for one renderer worker. Nothing
 * is sorted and the entities' batch is not cut: each pixel of the particles tests the depth, which holds the floor place of
 * the sprite shown there. The sprites leave it themselves in a view with pixel depth (pixelDepth.js); in any other, a
 * depth-only draw after theirs does (placeMark.js), only while such a layer has live particles and only where they are.
 *
 * The particles' draws go in the entities' root, after the entities' own: first every layer's solid pixels, which write
 * their depth, then every layer's soft ones, by the layers' zIndex.
 *   - A plain layer draws its particles there (gpuParticleDepth.js).
 *   - A layer with a look draws them into its picture, as any look layer, and their places into a small texture
 *     (drawPlaces); then the finished picture goes there once (placedPicture.js).
 * Its display object on the stage (the one the layer's alpha, blend, visibility and zIndex are set on) draws nothing.
 * N-640: last, while they show, the entities' halos, which their own draws then leave out (haloPass.js).
 * N-665: a lit scene draws their unshaded particles again into the unshaded target (lighting.js _renderUnshaded), which
 * holds none of the canvas's depth: the mark goes there first, in any view (unshadedMark), and they test it as on the canvas.
 */
import { SpriteRenderer } from '../../components/spriteRenderer.js';
import { GpuParticles } from '../../core/gpuParticles.js';
import { cameraHeightScaleY } from '../../util/cameraView.js';
import { zSortBand } from '../../util/sortIndexByKey.js';
import { Container, RenderTexture, Texture } from '../../vendor/pixi.min.js';
import { FLOOR_VIEW, GPU_PARTICLE_PASS, PLACES_PAD, PLACES_SCALE } from '../gpuParticleDepth.js';
import { pixelDepthTerms } from '../pixelDepth.js';
import { HaloPass } from '../haloPass.js';
import { PlacedPicture } from '../placedPicture.js';
import { NO_ZONE, entityZones } from '../placeMark.js';
import { layerIsVisible } from './layerHelpers.js';

/** Screen px round the particles in which the mark is drawn: a snapped one is moved by a part of one. */
const BOX_MARGIN = 2;
/** World px past every world's. */
const EVERYWHERE = 1e30;

/** The places' texture as _writeCameraRtTransform takes a layer: the camera into it. */
const PLACES_VIEW = Object.freeze({ resolution: PLACES_SCALE });

/** The blends of a look layer's particles into its picture that add up places as they add up colours. */
const PLACED_BLENDS = new Set(['normal', 'add']);

/** Where a layer's draws of one pass go, or null. */
const passContainer = (cl, kind) => cl.gpu.passes.find((pass) => pass.kind === kind)?.container ?? null;

/** One sorted layer's draws. */
class SortedLayer {
  constructor(cl, picture, solid, soft) {
    this.cl = cl;
    /** @type {PlacedPicture|null} a look layer's finished picture */
    this.picture = picture;
    /** Its draws in the entities' root: pass containers, or the picture's two meshes. `solid` null: an additive layer. */
    this.solid = solid;
    this.soft = soft;
    /** A look layer: its particles' places (gpuParticleDepth.js PLACES); made when first drawn. */
    this.places = null;
  }
}

export class PixiSortedParticles {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, camera, entities batch and custom layers) */
  constructor(worker) {
    this.worker = worker;
    /** @type {SortedLayer[]} */
    this.layers = [];
    this._mark = null;
    /** @type {HaloPass|null} */
    this._halos = null;
    this._root = null;
    /** This frame's view of the floor (FLOOR_VIEW). */
    this._view = new Float32Array(FLOOR_VIEW.WORDS);
    this._zones = new Float32Array([0, NO_ZONE, 0]);
    /** Min x, min y, max x, max y of the world this frame's particles are in: the mark's. */
    this._box = new Float32Array(4);
  }

  /**
   * Whether a GPU particle layer's draws stand among the entities: it asks for it, the entities sort by y, and a look
   * layer's particles blend in a way their places can follow. Otherwise it draws at its zIndex, and says why.
   * @param {object} info GpuParticles.layerOf(...)
   * @param {string} blend the particles' blend
   */
  takes(info, blend) {
    if (!info.sortWithEntities) return false;
    let missing = '';
    if (!GpuParticles.sortsWithEntities(this.worker.config)) missing = 'renderer.ySort';
    else if (info.look && !PLACED_BLENDS.has(blend)) missing = 'a containerBlend of "normal" or "add" under its look shader';
    if (missing !== '') console.warn(`WeedJS: particle layer "${info.name}" draws at its zIndex: sortWithEntities needs ${missing}`);
    return missing === '';
  }

  /** Once the layers are made: the sorted ones' draws into the entities' root, with the entities' own particles. */
  init() {
    const { customLayers, particleLayers } = this.worker;
    const sorted = customLayers.list.filter((cl) => cl.gpu !== null && cl.gpu.sorted);
    if (particleLayers.entities !== null && particleLayers.entities.gpu.sorted) sorted.unshift(particleLayers.entities);
    if (sorted.length === 0) return;
    this.layers = sorted.map((cl) => (cl.gpu.look ? this._lookLayer(cl) : this._plainLayer(cl)));
    this._root = new Container();
    this._root.label = 'sorted-particles';
    const batch = this.worker.entitiesBatch;
    // The mark on the canvas where the sprites write no depth of their own; N-665: in the unshaded target in any view, where
    // a layer's unshaded particles are drawn again (unshadedMark).
    const unshaded = this.layers.some((layer) => layer.cl.gpu.unshaded !== null);
    if (!batch.pixelDepthOn || unshaded) this._mark = batch.makePlaceMark();
    if (!batch.pixelDepthOn) this._root.addChild(this._mark.host);
    const solids = new Container();
    const softs = new Container();
    for (const layer of this.layers) {
      if (layer.solid !== null) solids.addChild(layer.solid);
      softs.addChild(layer.soft);
    }
    const halos = new Container();
    halos.label = 'sorted-particles-halos';
    this._root.addChild(solids, softs, halos);
    this._halos = new HaloPass(batch, batch.pixelDepthOn ? null : this._mark, halos);
    this.worker._entitiesRoot.addChild(this._root);
  }

  /**
   * N-665: the place mark's draw into the unshaded target this frame (placeMark.js unshadedHost), or null: the lighting
   * draws it after the sprites' unshaded pass and before the unshaded particles, which test it there as on the canvas.
   * @returns {Container|null}
   */
  unshadedMark() {
    const mark = this._mark;
    return mark !== null && mark.unshadedHost.visible ? mark.unshadedHost : null;
  }

  _plainLayer(cl) {
    return new SortedLayer(cl, null, passContainer(cl, GPU_PARTICLE_PASS.SOLID), passContainer(cl, GPU_PARTICLE_PASS.SOFT));
  }

  _lookLayer(cl) {
    const picture = new PlacedPicture(this.worker._useWebGpu, `sorted-${cl.layerName}`, Texture.EMPTY.source);
    cl.displaySprite.renderable = false;
    return new SortedLayer(cl, picture, picture.solid, picture.soft);
  }

  /** Each frame, after the sprites went up and before the looks draw: the view, and which draws show. */
  update() {
    const layers = this.layers;
    if (layers.length === 0) return;
    const worker = this.worker;
    const viewHeight = worker.canvasHeight / (worker._renderZoom || 1);
    // As the entities' pixel depth takes them (updateSpritesFromRenderQueue).
    const view = this._view;
    pixelDepthTerms(view, worker._groundScaleY || 1, cameraHeightScaleY(worker.config), worker._renderCameraY || 0, viewHeight);
    view[FLOOR_VIEW.PAD] = PLACES_PAD / (PLACES_SCALE * (worker._renderZoom || 1));
    const batch = worker.entitiesBatch;
    const marked = !batch.pixelDepthOn;
    this._updateZones(batch);
    view[FLOOR_VIEW.BAND] = marked ? 0 : this._zones[2];
    const box = this._box;
    box[0] = EVERYWHERE;
    box[1] = EVERYWHERE;
    box[2] = -EVERYWHERE;
    box[3] = -EVERYWHERE;
    let live = false;
    for (let i = 0; i < layers.length; i++) if (this._updateLayer(layers[i], viewHeight)) live = true;
    // The halos after the particles only where the scene sorts them among the entities (lighting.lightGlow 'sorted'),
    // and a light in view has one.
    this._halos.update(live && !worker._lightGlowAdd && worker.lighting.glowsInView > 0);
    if (this._mark === null) return;
    const margin = BOX_MARGIN / (worker._renderZoom || 1);
    box[0] -= margin;
    box[1] -= margin;
    box[2] += margin;
    box[3] += margin;
    // The halos drawn after the particles test the mark's depth: every sprite in front of one must be in it, near the
    // particles or not, or a lamp behind a tree shines through its crown while a spark flies elsewhere (N-640).
    if (this._halos.shown && marked) this._boxEverywhere();
    // With pixel depth, in the unshaded target alone.
    if (live && batch.mesh.visible) {
      this._mark.setView(view);
      this._mark.show(batch.mesh.geometry, this._zones, worker.globalEntityCount | 0, box, marked);
    } else {
      this._mark.hide();
    }
  }

  /** The entities' zIndex zones in the instances drawn; a frame that keeps the one before keeps its zones. */
  _updateZones(batch) {
    const worker = this.worker;
    if ((worker._newQueueThisFrame === 0 && worker.renderQueueSync) || batch.pieceFrameRows < 0) return;
    const zones = this._zones;
    zones[0] = 0;
    zones[1] = NO_ZONE;
    zones[2] = 0;
    if (!(SpriteRenderer.zIndexUsers() > 0) || !batch.mesh.visible) return;
    entityZones(zones, batch.dataU32, batch.mesh.geometry.instanceCount | 0, worker.renderQueueSortKey, zSortBand(worker.config.worldHeight || 0),
      worker._decoDraw !== null ? worker._decoDraw.chunks.keyOf : undefined);
  }

  /** One layer's draws this frame; whether it shows any. */
  _updateLayer(layer, viewHeight) {
    const { cl, picture, solid, soft } = layer;
    const worker = this.worker;
    cl.gpu.setFloorView(this._view);
    const display = worker._layerRuntime[cl.layerName];
    const shown = cl.gpu.drawnParticles > 0 && layerIsVisible(cl.layerId);
    if (soft.zIndex !== display.zIndex) soft.zIndex = display.zIndex;
    if (shown) this._growBox(cl.gpu);
    if (picture !== null) {
      if (shown) picture.show(this._view, worker.canvasWidth, worker.canvasHeight, viewHeight, display.blendMode, display.alpha);
      else picture.hide();
      return shown;
    }
    // The entities' own are in their layer's display object, which has its alpha.
    const alpha = display === worker._entitiesRoot ? 1 : display.alpha;
    soft.visible = shown;
    soft.alpha = alpha;
    if (solid !== null) {
      solid.visible = shown;
      solid.alpha = alpha;
    }
    return shown;
  }

  /** The mark reaches a shown layer's particles; a look's picture may have pixels anywhere. */
  _growBox(gpu) {
    if (!gpu.look) gpu.growBox(this._box);
    else this._boxEverywhere();
  }

  /** The mark over every sprite of the view. */
  _boxEverywhere() {
    const box = this._box;
    box[0] = -EVERYWHERE;
    box[1] = -EVERYWHERE;
    box[2] = EVERYWHERE;
    box[3] = EVERYWHERE;
  }

  /** A sorted look layer's particles' places, drawn the frame its picture is, before the picture goes among the entities. */
  drawPlaces(cl) {
    const layer = this._layerOf(cl);
    const worker = this.worker;
    if (layer.places === null) {
      layer.places = RenderTexture.create({
        width: Math.ceil(worker.canvasWidth * PLACES_SCALE), height: Math.ceil(worker.canvasHeight * PLACES_SCALE),
        format: 'rg16float', scaleMode: 'linear',
      });
      layer.picture.setTextures(cl.rtOut.source, layer.places.source);
    }
    const options = worker._rtRenderOpts;
    options.container = passContainer(cl, GPU_PARTICLE_PASS.PLACES);
    options.target = layer.places;
    options.clear = true;
    options.clearColor = worker._clearTransparent;
    options.transform = worker._writeCameraRtTransform(worker._meshRtTransform, PLACES_VIEW);
    worker._submitRender(options);
    options.transform = null;
  }

  /** A look layer's picture is about to be made again or let go of: its draws off it, and the places' texture goes. */
  releaseTarget(cl) {
    const layer = this._layerOf(cl);
    if (layer === null || layer.places === null) return;
    layer.picture.setTextures(Texture.EMPTY.source, Texture.EMPTY.source);
    this.worker._releaseTextureBindGroups(layer.places);
    layer.places.destroy(true);
    layer.places = null;
  }

  _layerOf(cl) {
    for (let i = 0; i < this.layers.length; i++) if (this.layers[i].cl === cl) return this.layers[i];
    return null;
  }

  /** Before the custom layers are made again: the draws off the entities' root (the plain ones are the layers' own). */
  destroyAll() {
    for (const layer of this.layers) {
      this.releaseTarget(layer.cl);
      if (layer.picture !== null) layer.picture.destroy();
    }
    this.layers = [];
    if (this._halos !== null) {
      this._halos.destroy();
      this._halos = null;
    }
    if (this._root === null) return;
    if (this._mark !== null) {
      this._mark.hide();
      this._mark.host.removeFromParent();
      this._mark.unshadedHost.removeFromParent();
      this._mark = null;
    }
    this._root.removeFromParent();
    this._root.destroy({ children: false });
    this._root = null;
  }
}

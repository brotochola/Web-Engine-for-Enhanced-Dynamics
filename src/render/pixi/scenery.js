/**
 * N-256 PW-5: the renderer's scenery layers, moved out of pixiWorker.js as they were. A layer's content (LAYER_KIND's
 * scenery types, by handleSetLayerContent): a static sprite, a cover background, a tiling sprite or a tilemap, each
 * following the camera with its parallax. DX-FLOORNORMALS: a tilemap, a tiling or a static layer that brings floor maps
 * also gives the floor normal target (floorNormalPass.js) a display object of its relief, placed as its colour is. The tilemap is a scenery kind here: its pages and its gid program are made,
 * filled and freed with its layer's entry. (The split plan had a tilemap.js apart; the two share the layer entries'
 * bind and destroy, so they stay one class.)
 *
 * Until the renderer's other subsystems move (N-256), what this class reads of the worker (its renderer, backend,
 * camera, canvas, world, shaders, layer runtime and the asset textures) goes through `this.worker`.
 */

import { Layer } from '../../core/layer.js';
import { TileMap } from '../../core/tileMap.js';
import { Container, Geometry, GlProgram, GpuProgram, Mesh, RenderTexture, Shader, Sprite, TextureSource, TilingSprite } from '../../vendor/pixi.min.js';
import { coverBackgroundTransform } from '../coverBackground.js';
import {
  gidLayersPerDraw,
  gidPageHasTile,
  gidPageQuads,
  gidPageSize,
  listGidPages,
  packGidStacksRgba8,
} from '../tilemapGid.js';
import { gpuProgramFromWgsl } from '../webgpu/pixiMeshWgsl.js';
import { createWorldRectCache, WORLD_RECT_DIRECT, WORLD_RECT_SHOW, worldRectCacheStep } from '../worldRectCache.js';

// The Pixi classes the moved bodies name as PIXI.X, as pixiWorker.js's namespace does.
const PIXI = Object.freeze({ Container, Sprite, TilingSprite });

function gpuFromWgsl(source, name) {
  return gpuProgramFromWgsl(GpuProgram, source, name);
}

/** The scenery layers and their camera, for one renderer worker. */
export class PixiScenery {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, camera, layers and assets) */
  constructor(worker) {
    this.worker = worker;
    /** @type {Array<{kind:string, displayObject:*, parallaxX:number, parallaxY:number, cover?:object, tilemap?:object}|null>} */
    this.layers = [];
    this.tilemapGidProgramOpts = null;
    // DX-FLOORNORMALS: the program that draws a tilemap's relief into the floor normal target (tilemapGidNormal).
    this.tilemapGidNormalProgramOpts = null;
    // DX-FLOORNORMALS: the one that draws a tiling or static layer's picture's relief there (floorPictureNormal).
    this.pictureNormalProgramOpts = null;
    this.camDirty = true;
    this.camZoom = NaN;
    this.camX = NaN;
    this.camY = NaN;
    this.camCw = -1;
    this.camCh = -1;
    this.camRot = NaN;
    this.coverBgArgs = null;
    this.coverBgOut = null;
    /** E-400: cached tilemaps painted into their targets, since the start (tests read it). */
    this.tilemapCachePaints = 0;
  }

  destroy(layerId) {
    const s = this.layers[layerId];
    if (!s) return;
    if (s.tilemap) {
      this._destroyTilemapCache(s.tilemap);
      this._destroyTilemapPages(s.tilemap);
      // DX-FLOORNORMALS: its relief off the floor normal target.
      const normals = s.tilemap.normalContainer;
      if (normals !== null) {
        this.worker.lighting?.floorNormals.remove(normals);
        normals.destroy({ children: true });
        s.tilemap.normalContainer = null;
      }
    }
    // DX-FLOORNORMALS: a tiling or static layer's relief off the floor normal target.
    if (s.normalMesh) {
      this.worker.lighting?.floorNormals.remove(s.normalMesh);
      this._destroyPictureNormals(s.normalMesh);
      s.normalMesh = null;
    }
    if (s.displayObject) {
      if (s.displayObject.parent) s.displayObject.parent.removeChild(s.displayObject);
      s.displayObject.destroy({ children: true });
    }
    const name = Layer.getName(layerId);
    if (name) delete this.worker._layerRuntime[name];
    this.layers[layerId] = null;
    this.worker._syncLayerRefsFromRuntime();
  }

  _bind(layerId, layerName, entry) {
    const tmScale = entry.tilemap && entry.tilemap.scale;
    entry.sx = tmScale ? +tmScale.x || 1 : 1;
    entry.sy = tmScale ? +tmScale.y || 1 : 1;
    entry.px = Number.isFinite(entry.parallaxX) ? entry.parallaxX : 1;
    entry.py = Number.isFinite(entry.parallaxY) ? entry.parallaxY : 1;
    this.layers[layerId] = entry;
    this.camDirty = true;
    if (entry.displayObject) {
      this.worker._registerLayerDisplayObject(layerName, entry.displayObject);
      this.worker.pixiApp.stage.addChild(entry.displayObject);
    }
    this.worker._syncLayerRefsFromRuntime();
  }

  createStatic(layerId, layerName, textureId, parallaxX, parallaxY) {
    const texture = this.worker.assets.standaloneTexture(textureId);
    if (!texture) {
      console.warn(`PIXI WORKER: Texture "${textureId}" not found for static scenery`);
      return;
    }
    // DX-FLOORNORMALS: its floor maps did not load: the layer is left out (said at load).
    if (this._pictureMapsFailed(layerName, textureId)) return;
    const sprite = new PIXI.Sprite(texture);
    // At its picture's own size from the world's corner: applyCamera sets its scale every camera move.
    const entry = {
      kind: 'static',
      displayObject: sprite,
      parallaxX: Number.isFinite(parallaxX) ? parallaxX : 1,
      parallaxY: Number.isFinite(parallaxY) ? parallaxY : 1,
      normalMesh: null,
    };
    this._bind(layerId, layerName, entry);
    this._addPictureNormals(layerId, layerName, entry, textureId);
  }

  createCover(layerId, layerName, textureId, { parallaxX, parallaxY, margin, zoomParallax } = {}) {
    const texture = this.worker.assets.standaloneTexture(textureId);
    if (!texture) {
      console.warn(`PIXI WORKER: Texture "${textureId}" not found for cover scenery`);
      return;
    }
    const sprite = new PIXI.Sprite(texture);
    const entry = {
      kind: 'cover',
      displayObject: sprite,
      parallaxX: Number.isFinite(parallaxX) ? parallaxX : 0,
      parallaxY: Number.isFinite(parallaxY) ? parallaxY : 0,
      cover: { parallaxX, parallaxY, margin, zoomParallax },
    };
    this._bind(layerId, layerName, entry);
    this._applyCoverTransform(entry);
  }

  createTiling(layerId, layerName, textureId, tileScale = 1, parallaxX, parallaxY) {
    const texture = this.worker.assets.standaloneTexture(textureId);
    if (!texture) {
      console.warn(`PIXI WORKER: Texture "${textureId}" not found for tiling scenery`);
      return;
    }
    // DX-FLOORNORMALS: its floor maps did not load: the layer is left out (said at load).
    if (this._pictureMapsFailed(layerName, textureId)) return;
    const sprite = new PIXI.TilingSprite({
      texture,
      width: this.worker.worldWidth,
      height: this.worker.worldHeight,
    });
    const scale = Number.isFinite(tileScale) ? tileScale : 1;
    sprite.tileScale.set(scale, scale);
    sprite.tilePosition.set(0, 0);
    const entry = {
      kind: 'tiling',
      displayObject: sprite,
      parallaxX: Number.isFinite(parallaxX) ? parallaxX : 1,
      parallaxY: Number.isFinite(parallaxY) ? parallaxY : 1,
      normalMesh: null,
    };
    this._bind(layerId, layerName, entry);
    this._addPictureNormals(layerId, layerName, entry, textureId);
  }

  /** DX-FLOORNORMALS: whether the layer's floor maps, for this picture, failed to load (floorPictureLoad.js). */
  _pictureMapsFailed(layerName, textureId) {
    const picture = this.worker.assets.floorPictures[layerName];
    return picture !== undefined && picture.source === null && picture.texture === textureId;
  }

  /**
   * DX-FLOORNORMALS: a tiling or static layer's relief, while it shows the picture its maps were loaded for: a mesh over
   * its colour sprite's rectangle, in the sprite's own units, that draws the picture's normal page into the floor normal
   * target and copies the sprite's transform there (its parallax and the zoom, as its colour). A TILING picture's page
   * repeats as the picture does: a texel per picture px times the sprite's tile scale, from its tile position (its
   * sampler wraps). A STATIC picture's covers the sprite's rectangle once.
   * @param {number} layerId
   * @param {string} layerName
   * @param {{ kind: string, displayObject: object, normalMesh: object|null }} entry the layer's, bound
   * @param {string} textureId the picture it shows
   */
  _addPictureNormals(layerId, layerName, entry, textureId) {
    const floorNormals = this.worker.lighting?.floorNormals;
    const picture = this.worker.assets.floorPictures[layerName];
    if (!floorNormals || !floorNormals.on || !picture || picture.source === null || picture.texture !== textureId) return;
    const sprite = entry.displayObject;
    const uvMap = new Float32Array(4);
    let w = 1;
    let h = 1;
    if (entry.kind === 'tiling') {
      // The tiling sprite's own size (the world's), its picture repeated at the frame's size times its tile scale.
      w = sprite.width;
      h = sprite.height;
      const frame = sprite.texture.frame;
      const tileW = frame.width * sprite.tileScale.x;
      const tileH = frame.height * sprite.tileScale.y;
      uvMap[0] = 1 / tileW;
      uvMap[1] = 1 / tileH;
      uvMap[2] = -sprite.tilePosition.x / tileW;
      uvMap[3] = -sprite.tilePosition.y / tileH;
    } else {
      // The sprite's picture at its own size (its trim inside it), the page over it once.
      w = sprite.texture.width;
      h = sprite.texture.height;
      uvMap[0] = 1 / w;
      uvMap[1] = 1 / h;
    }
    this.initPictureNormalProgram();
    const source = picture.source;
    const uniforms = { uUvMap: { value: uvMap, type: 'vec4<f32>' } };
    const resources = this.worker._useWebGpu
      ? { uNormals: source, uNormalsSampler: source.style, uniforms }
      : { uNormals: source, uniforms };
    const geometry = new Geometry({
      attributes: { aPosition: { buffer: new Float32Array([0, 0, w, 0, w, h, 0, h]), format: 'float32x2' } },
      indexBuffer: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    const mesh = new Mesh({ geometry, shader: new Shader({ ...this.pictureNormalProgramOpts, resources }) });
    mesh.eventMode = 'none';
    mesh.cullable = false;
    // Over the entities it is no floor (the pass says so once): nothing of it is kept.
    if (floorNormals.add(layerId, mesh, sprite)) entry.normalMesh = mesh;
    else this._destroyPictureNormals(mesh);
  }

  /** DX-FLOORNORMALS: a picture's relief mesh, its geometry and shader (not the page: the assets'). */
  _destroyPictureNormals(mesh) {
    const geometry = mesh.geometry;
    const shader = mesh.shader;
    if (mesh.parent) mesh.parent.removeChild(mesh);
    mesh.destroy(false);
    geometry.destroy();
    shader.destroy(false);
  }

  applyCamera(zoom, cameraX, cameraY, rot = 0) {
    const cw = this.worker.canvasWidth;
    const ch = this.worker.canvasHeight;
    if (
      !this.camDirty &&
      zoom === this.camZoom &&
      cameraX === this.camX &&
      cameraY === this.camY &&
      cw === this.camCw &&
      ch === this.camCh &&
      rot === this.camRot
    ) {
      return;
    }
    this.camDirty = false;
    this.camZoom = zoom;
    this.camX = cameraX;
    this.camY = cameraY;
    this.camCw = cw;
    this.camCh = ch;
    this.camRot = rot;
    for (let i = 0; i < this.layers.length; i++) {
      const s = this.layers[i];
      if (!s || !s.displayObject) continue;
      if (s.kind === 'cover' && s.cover) {
        this._applyCoverTransform(s);
        continue;
      }
      // A cached tilemap's layer is its holder; the camera moves the tilemap's own container in it.
      const o = s.tilemap && s.tilemap.holder ? s.tilemap.container : s.displayObject;
      if (rot) {
        // Turned about the canvas's centre: where it lies unturned (below), then the turn.
        const zx = zoom * s.sx;
        const zy = zoom * s.sy;
        o.pivot.set((cw * 0.5 + cameraX * zoom * s.px) / zx, (ch * 0.5 + cameraY * zoom * s.py) / zy);
        o.position.set(cw * 0.5, ch * 0.5);
        o.scale.set(zx, zy);
        o.rotation = rot;
        continue;
      }
      if (o.rotation) o.rotation = 0;
      if (o.pivot && (o.pivot.x || o.pivot.y)) {
        o.pivot.set(0, 0);
      }
      o.scale.set(zoom * s.sx, zoom * s.sy);
      o.x = -cameraX * zoom * s.px;
      o.y = -cameraY * zoom * s.py;
    }
  }

  applyCoverTransforms() {
    for (let i = 0; i < this.layers.length; i++) {
      const s = this.layers[i];
      if (s?.kind === 'cover') this._applyCoverTransform(s);
    }
  }

  _applyCoverTransform(entry) {
    const sprite = entry?.displayObject;
    const cfg = entry?.cover;
    if (!sprite || !cfg) return;
    const tex = sprite.texture;
    const args = this.coverBgArgs || (this.coverBgArgs = {
      canvasW: 0,
      canvasH: 0,
      texW: 1,
      texH: 1,
      zoom: 1,
      cameraX: 0,
      cameraY: 0,
      worldW: 0,
      worldH: 0,
      parallaxX: 0,
      parallaxY: 0,
      margin: 0,
      zoomParallax: 0,
    });
    args.canvasW = this.worker.canvasWidth;
    args.canvasH = this.worker.canvasHeight;
    args.texW = tex?.width || 1;
    args.texH = tex?.height || 1;
    args.zoom = this.worker._renderZoom;
    args.cameraX = this.worker._renderCameraX;
    args.cameraY = this.worker._renderCameraY;
    args.worldW = this.worker.worldWidth;
    args.worldH = this.worker.worldHeight;
    args.parallaxX = cfg.parallaxX;
    args.parallaxY = cfg.parallaxY;
    args.margin = cfg.margin;
    args.zoomParallax = cfg.zoomParallax;
    const t = coverBackgroundTransform(args, this.coverBgOut || (this.coverBgOut = { scale: 1, x: 0, y: 0 }));
    sprite.scale.set(t.scale);
    sprite.x = t.x;
    sprite.y = t.y;
  }

  _createTilemapRuntime() {
    return {
      container: null,
      tilemapId: null,
      buildOptions: null,
      tilesetTexture: null,
      pages: [],
      scale: { x: 1, y: 1 },
      // E-400: the cache (_buildTilemapCache), null without one.
      holder: null,
      cache: null,
      cacheRt: null,
      cacheSprite: null,
      paintRoot: null,
      paintCamera: null,
      // DX-FLOORNORMALS: its pages' relief (a mesh a page over the tileset's normal page), drawn into the floor normal
      // target with the camera of its container; null without a normal page.
      normalContainer: null,
    };
  }

  /**
   * E-400: a tilemap's pages painted into a target the canvas' size by meshes on the same geometry and shaders, shown 1:1
   * by a sprite while the camera holds; the pages draw on the stage while it keeps moving (worldRectCacheStep, as E-504's
   * worldRect layers). Its holder is the layer. Predator's floor (one draw over the whole canvas, every frame) cost 1.15 ms
   * of the screen's 3.0 ms a frame on the Radeon iGPU. Tiles do not change after the pages are built, so only the view
   * repaints.
   */
  _buildTilemapCache(tm) {
    tm.cacheRt = RenderTexture.create({ width: Math.max(1, this.worker.canvasWidth | 0), height: Math.max(1, this.worker.canvasHeight | 0) });
    tm.paintRoot = new Container();
    tm.paintCamera = new Container();
    tm.paintRoot.addChild(tm.paintCamera);
    for (let i = 0; i < tm.pages.length; i++) {
      const page = tm.pages[i].mesh;
      const paint = new Mesh({ geometry: page.geometry, shader: page.shader });
      paint.eventMode = 'none';
      paint.cullable = false;
      tm.paintCamera.addChild(paint);
    }
    tm.cacheSprite = new Sprite(tm.cacheRt);
    tm.cacheSprite.anchor.set(0, 0);
    tm.cacheSprite.position.set(0, 0);
    tm.cacheSprite.visible = false;
    tm.holder.addChild(tm.cacheSprite);
    tm.cache = createWorldRectCache();
  }

  /** E-400: the cache's target, its sprite and the paint meshes (not their geometry and shaders: the pages'). */
  _destroyTilemapCache(tm) {
    if (!tm.cache) return;
    const paints = tm.paintCamera.children.slice();
    for (let i = 0; i < paints.length; i++) paints[i].destroy(false);
    tm.paintRoot.destroy({ children: true });
    tm.cacheSprite.destroy();
    this.worker._releaseTextureBindGroups(tm.cacheRt);
    tm.cacheRt.destroy(true);
    tm.cache = null;
    tm.cacheRt = null;
    tm.cacheSprite = null;
    tm.paintRoot = null;
    tm.paintCamera = null;
  }

  /**
   * E-400: each cached tilemap this frame, after applyCamera: its target shown as painted, painted again when the camera
   * or the canvas changed, or (a view that keeps changing) its pages drawn on the stage.
   */
  stepTilemapCaches(zoom, cameraX, cameraY, rot) {
    for (let i = 0; i < this.layers.length; i++) {
      const s = this.layers[i];
      if (s && s.tilemap && s.tilemap.cache) this._stepTilemapCache(s.tilemap, zoom, cameraX, cameraY, rot || 0);
    }
  }

  _stepTilemapCache(tm, zoom, x, y, rot) {
    const w = Math.max(1, this.worker.canvasWidth | 0);
    const h = Math.max(1, this.worker.canvasHeight | 0);
    const step = worldRectCacheStep(tm.cache, zoom, x, y, rot, w, h, false);
    if (step === WORLD_RECT_SHOW) return;
    if (step === WORLD_RECT_DIRECT) {
      if (!tm.container.visible || tm.cacheSprite.visible) {
        tm.container.visible = true;
        tm.cacheSprite.visible = false;
      }
      return;
    }
    if (tm.container.visible || !tm.cacheSprite.visible) {
      tm.container.visible = false;
      tm.cacheSprite.visible = true;
    }
    if (tm.cacheRt.width !== w || tm.cacheRt.height !== h) {
      const old = tm.cacheRt;
      tm.cacheRt = RenderTexture.create({ width: w, height: h });
      tm.cacheSprite.texture = tm.cacheRt;
      // N-475: the sprite's batch bind groups (WebGPU) let go of the old target before it goes.
      this.worker._releaseTextureBindGroups(old);
      old.destroy(true);
    }
    const c = tm.container;
    const p = tm.paintCamera;
    p.position.set(c.position.x, c.position.y);
    p.scale.set(c.scale.x, c.scale.y);
    p.pivot.set(c.pivot.x, c.pivot.y);
    p.rotation = c.rotation;
    const o = this.worker._rtRenderOpts;
    o.container = tm.paintRoot;
    o.target = tm.cacheRt;
    o.clear = true;
    o.clearColor = this.worker._clearTransparent;
    o.transform = null;
    // No GPU (lost): nothing went into the target, so the next frame paints again.
    if (!this.worker._submitRender(o)) tm.cache.drawn = false;
    else this.tilemapCachePaints++;
  }

  /** E-400: every cached tilemap painted again at its next frame (a restored context lost the targets' pixels). */
  invalidateTilemapCaches() {
    for (let i = 0; i < this.layers.length; i++) {
      const s = this.layers[i];
      if (s && s.tilemap && s.tilemap.cache) s.tilemap.cache.drawn = false;
    }
  }

  _destroyTilemapPages(tm) {
    if (!tm?.pages) return;
    for (let i = 0; i < tm.pages.length; i++) {
      const entry = tm.pages[i];
      // A Pixi mesh leaves its geometry and its shader to whoever made them.
      const { geometry, shader } = entry.mesh;
      // DX-FLOORNORMALS: the page's relief mesh (its geometry is the page mesh's).
      if (entry.normalMesh) {
        const normalShader = entry.normalMesh.shader;
        if (entry.normalMesh.parent) entry.normalMesh.parent.removeChild(entry.normalMesh);
        entry.normalMesh.destroy(false);
        normalShader.destroy(false);
      }
      if (entry.mesh.parent) entry.mesh.parent.removeChild(entry.mesh);
      entry.mesh.destroy();
      geometry.destroy(true);
      shader.destroy(false);
      if (entry.gidSource && typeof entry.gidSource.destroy === 'function') {
        entry.gidSource.destroy();
      }
    }
    // DX-FLOORNORMALS: its relief drawn again (the pages are rebuilt, or go).
    const floorNormals = tm.normalContainer ? this.worker.lighting?.floorNormals : null;
    if (floorNormals) floorNormals.changed = true;
    tm.pages.length = 0;
  }

  initTilemapGidProgram() {
    if (this.tilemapGidProgramOpts) return;
    if (this.worker._useWebGpu) {
      const src = this.worker._engineShaders?.tilemapGid;
      if (!src) {
        throw new Error('WeedJS: tilemapGid.wgsl was not loaded before tilemap creation.');
      }
      this.tilemapGidProgramOpts = { gpuProgram: gpuFromWgsl(src, 'tilemap-gid') };
      return;
    }
    const vert = this.worker._engineShaders?.tilemapGidVert;
    const frag = this.worker._engineShaders?.tilemapGidFrag;
    if (!vert || !frag) {
      throw new Error('WeedJS: tilemapGid GLSL was not loaded before tilemap creation.');
    }
    this.tilemapGidProgramOpts = {
      glProgram: new GlProgram({ vertex: vert, fragment: frag, name: 'tilemap-gid' }),
    };
  }

  /** DX-FLOORNORMALS: tilemapGidNormal's program, once (tilemapGid's vertex on WebGL). */
  initTilemapGidNormalProgram() {
    if (this.tilemapGidNormalProgramOpts) return;
    const sh = this.worker._engineShaders;
    if (this.worker._useWebGpu) {
      if (!sh?.tilemapGidNormal) throw new Error('WeedJS: tilemapGidNormal.wgsl was not loaded before tilemap creation.');
      this.tilemapGidNormalProgramOpts = { gpuProgram: gpuFromWgsl(sh.tilemapGidNormal, 'tilemap-gid-normal') };
      return;
    }
    if (!sh?.tilemapGidVert || !sh?.tilemapGidNormalFrag) {
      throw new Error('WeedJS: tilemapGidNormal GLSL was not loaded before tilemap creation.');
    }
    this.tilemapGidNormalProgramOpts = {
      glProgram: new GlProgram({ vertex: sh.tilemapGidVert, fragment: sh.tilemapGidNormalFrag, name: 'tilemap-gid-normal' }),
    };
  }

  /** DX-FLOORNORMALS: floorPictureNormal's program, once. */
  initPictureNormalProgram() {
    if (this.pictureNormalProgramOpts) return;
    const sh = this.worker._engineShaders;
    if (this.worker._useWebGpu) {
      if (!sh?.floorPictureNormal) throw new Error('WeedJS: floorPictureNormal.wgsl was not loaded before the floor maps.');
      this.pictureNormalProgramOpts = { gpuProgram: gpuFromWgsl(sh.floorPictureNormal, 'floor-picture-normal') };
      return;
    }
    if (!sh?.floorPictureNormalVert || !sh?.floorPictureNormalFrag) {
      throw new Error('WeedJS: floorPictureNormal GLSL was not loaded before the floor maps.');
    }
    this.pictureNormalProgramOpts = {
      glProgram: new GlProgram({ vertex: sh.floorPictureNormalVert, fragment: sh.floorPictureNormalFrag, name: 'floor-picture-normal' }),
    };
  }

  /**
   * DX-FLOORNORMALS: a page's relief shader: the page's own resources (its stack, the tileset, the uniforms its colour
   * shader made) and the tileset's normal page.
   */
  _createTilemapNormalShader(colorShader, normalSource) {
    this.initTilemapGidNormalProgram();
    const r = colorShader.resources;
    const resources = this.worker._useWebGpu
      ? { uGid: r.uGid, uTileset: r.uTileset, uTilesetSampler: r.uTilesetSampler, uniforms: r.uniforms, uTileNormals: normalSource }
      : { uGid: r.uGid, uTileset: r.uTileset, uniforms: r.uniforms, uTileNormals: normalSource };
    return new Shader({ ...this.tilemapGidNormalProgramOpts, resources });
  }

  _createTilemapGidShader(gidSource, tilesetSource, uniforms) {
    this.initTilemapGidProgram();
    const resources = this.worker._useWebGpu
      ? {
        uGid: gidSource,
        uTileset: tilesetSource,
        uTilesetSampler: tilesetSource.style,
        uniforms,
      }
      : {
        uGid: gidSource,
        uTileset: tilesetSource,
        uniforms,
      };
    return new Shader({
      ...this.tilemapGidProgramOpts,
      resources,
    });
  }

  _fillTilemapPages(tm, tileMapData) {
    this._destroyTilemapPages(tm);
    const tileset = tileMapData.tilesets && tileMapData.tilesets[0];
    if (!tileset || !tm.tilesetTexture) return;
    const atlas = tm.tilesetTexture;
    const atlasSource = atlas.source || atlas;
    const atlasW = atlas.width || atlasSource.width || 1;
    const atlasH = atlas.height || atlasSource.height || 1;
    const tw = tileMapData.tileWidth || 1;
    const th = tileMapData.tileHeight || 1;
    const mapW = tileMapData.mapWidth;
    const pages = listGidPages(mapW, tileMapData.mapHeight);
    const layersFilter = tm.buildOptions && tm.buildOptions.layers;
    // The layers drawn, bottom first.
    const drawn = tileMapData
      .getLayers()
      .filter((layer) => layer.visible && (!layersFilter || layersFilter.includes(layer.name)));
    const maxSide = this._maxTextureSide();
    // DX-FLOORNORMALS: the tileset's normal page, where its tilemap brings maps and the light reads the floor's relief.
    const floorNormals = this.worker.lighting?.floorNormals;
    const normalSource = floorNormals && floorNormals.on ? this.worker.assets.tilemaps[tm.tilemapId]?.normalSource ?? null : null;
    if (normalSource !== null && tm.normalContainer === null) {
      tm.normalContainer = new PIXI.Container();
      tm.normalContainer.eventMode = 'none';
    }
    for (let pi = 0; pi < pages.length; pi++) {
      const page = pages[pi];
      const { pageW, pageH } = gidPageSize(page);
      if (pageW <= 0 || pageH <= 0) continue;
      const withTiles = drawn.filter((layer) => gidPageHasTile(layer.data, mapW, page));
      // E-432: one draw composites up to perDraw of the page's layers (each tile's stack of them in one texture), front
      // to back in the shader, over the chunks where one of them has tiles. Pages do not overlap, so only the order of a
      // page's draws matters: its bottom layers first.
      const perDraw = gidLayersPerDraw(pageH, maxSide);
      for (let g = 0; g < withTiles.length; g += perDraw) {
        const group = withTiles.slice(g, g + perDraw);
        const data = group.map((layer) => layer.data);
        const quads = gidPageQuads(data, mapW, page, tw, th);
        if (quads.quads === 0) continue;
        const { depth, bytes } = packGidStacksRgba8(data, mapW, page);
        const gidSource = TextureSource.from({
          resource: bytes,
          width: pageW,
          height: pageH * depth,
          format: 'rgba8unorm',
          scaleMode: 'nearest',
          addressMode: 'clamp-to-edge',
          autoGenerateMipmaps: false,
          alphaMode: 'no-premultiply-alpha',
        });
        gidSource.autoGarbageCollect = false;
        if (gidSource.style) {
          gidSource.style.scaleMode = 'nearest';
          gidSource.style.addressMode = 'clamp-to-edge';
        }
        const geometry = new Geometry({
          attributes: {
            aPosition: {
              buffer: quads.positions,
              format: 'float32x2',
            },
          },
          indexBuffer: quads.indices,
        });
        // Each layer's opacity, the group's layer l (a stack entry's index) at l (0 to 3 low, 4 to 7 high).
        const opacity = new Float32Array(8);
        for (let l = 0; l < group.length; l++) opacity[l] = group[l].opacity !== undefined ? +group[l].opacity : 1;
        const uniforms = {
          uTileSize: { value: new Float32Array([tw, th]), type: 'vec2<f32>' },
          uPageOrigin: { value: new Float32Array([page.minX, page.minY]), type: 'vec2<f32>' },
          uPageSize: { value: new Float32Array([pageW, pageH]), type: 'vec2<f32>' },
          uFirstGid: { value: tileset.firstgid || 1, type: 'f32' },
          uColumns: { value: tileset.columns || 1, type: 'f32' },
          uAtlasSize: { value: new Float32Array([atlasW, atlasH]), type: 'vec2<f32>' },
          uStackDepth: { value: depth, type: 'f32' },
          uOpacityLo: { value: opacity.slice(0, 4), type: 'vec4<f32>' },
          uOpacityHi: { value: opacity.slice(4, 8), type: 'vec4<f32>' },
        };
        const shader = this._createTilemapGidShader(gidSource, atlasSource, uniforms);
        const mesh = new Mesh({ geometry, shader });
        mesh.eventMode = 'none';
        tm.container.addChild(mesh);
        let normalMesh = null;
        if (normalSource !== null) {
          normalMesh = new Mesh({ geometry, shader: this._createTilemapNormalShader(shader, normalSource) });
          normalMesh.eventMode = 'none';
          normalMesh.cullable = false;
          tm.normalContainer.addChild(normalMesh);
        }
        tm.pages.push({ mesh, gidSource, normalMesh });
      }
    }
  }

  /** E-432: the GPU's largest 2D texture side (WebGL's MAX_TEXTURE_SIZE, WebGPU's maxTextureDimension2D). */
  _maxTextureSide() {
    const renderer = this.worker.pixiApp?.renderer;
    if (this.worker._useWebGpu) return renderer?.gpu?.device?.limits?.maxTextureDimension2D || 8192;
    const gl = renderer?.gl;
    return gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 2048;
  }

  createTilemap(layerId, layerName, tilemapId, options = {}, parallaxX, parallaxY) {
    const texEntry = this.worker.assets.tilemaps[tilemapId];
    if (!texEntry || !texEntry.tilesetTexture) {
      console.warn(`PIXI WORKER: Tileset texture for "${tilemapId}" not found`);
      return;
    }

    const tileMapData = TileMap.get(tilemapId);
    if (!tileMapData) {
      console.warn(`PIXI WORKER: TileMap "${tilemapId}" not initialized (SAB not available)`);
      return;
    }

    const tm = this._createTilemapRuntime();
    tm.container = new PIXI.Container();
    // E-400: cached unless the layer says cache: false.
    if (options && options.cache !== false) {
      tm.holder = new PIXI.Container();
      tm.holder.addChild(tm.container);
    }
    tm.tilemapId = tilemapId;
    tm.buildOptions = options || {};
    tm.tilesetTexture = texEntry.tilesetTexture;
    this._destroyTilemapPages(tm);

    if (options.scale !== undefined) {
      if (typeof options.scale === 'number') {
        tm.scale = { x: options.scale, y: options.scale };
      } else if (typeof options.scale === 'object' && options.scale.x !== undefined) {
        tm.scale = {
          x: options.scale.x,
          y: options.scale.y !== undefined ? options.scale.y : options.scale.x,
        };
      }
    }

    this._bind(layerId, layerName, {
      kind: 'tilemap',
      displayObject: tm.holder || tm.container,
      parallaxX: Number.isFinite(parallaxX) ? parallaxX : 1,
      parallaxY: Number.isFinite(parallaxY) ? parallaxY : 1,
      tilemap: tm,
    });

    const zoom = this.worker.cameraData ? this.worker.cameraData[0] : 1;
    tm.container.scale.set(zoom * tm.scale.x, zoom * tm.scale.y);
    this._fillTilemapPages(tm, tileMapData);
    if (tm.holder) this._buildTilemapCache(tm);
    // DX-FLOORNORMALS: its relief drawn into the floor normal target, placed as its container is (applyCamera).
    if (tm.normalContainer !== null) this.worker.lighting.floorNormals.add(layerId, tm.normalContainer, tm.container);
  }
}

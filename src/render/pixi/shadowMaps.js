/**
 * N-256 PW-8: the renderer's 3D shadow maps, moved out of pixiWorker.js as they were (DX-SHADOW3D and after), the one way
 * shadows are drawn (E-531). The sun's map, its keyed rows, the volumes drawn into it and the solids' columns; the
 * lamps' map (lampMap.js), its tiles, keyed strips, card and volume programs and the still lamps' cache (E-508); the keyed
 * caster rows both draw (DX-GPUSHADOWS, E-191: keyedCasterRows.js). The light pass binds the maps' targets, which stay
 * the worker's with the lighting state (sunMapRT, lampMapRT, the tile size and fades).
 *
 * Until the renderer's other subsystems move (N-256), what this class reads of the worker (its renderer, backend,
 * camera, config, lighting state, batches, queues, shaders, assets and custom layers) goes through `this.worker`.
 */

import { Layer } from '../../core/layer.js';
import { Sun } from '../../core/sun.js';
import { LIGHT_FOLLOW_MAX_PX, LightingControl } from '../../core/lightingControl.js';
import { LIGHTING_DEFAULTS } from '../../util/configDefaults.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import {
  Buffer,
  BufferUsage,
  Container,
  Geometry,
  GlProgram,
  GpuProgram,
  Matrix,
  Mesh,
  RenderTexture,
  Shader,
  State,
  UniformGroup,
} from '../../vendor/pixi.min.js';
import { GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS } from '../gpuQueueLayout.js';
import {
  LIGHT_FLAG_KEYED_CASTERS, LIGHT_FLAG_PIECE_CASTERS, LIGHT_HDR_CASTER_WAYS, LIGHT_HDR_FLAGS, LIGHT_HDR_STAMP, LIGHT_HDR_SUN,
} from '../lightSlots.js';
import { rtPixelSize } from '../gpuShadowCasters.js';
import { TEX_LUT_FLOATS } from '../instancedSpriteBatch.js';
import { KeyedCasterRows, keyedRowsTallestZ } from '../keyedCasterRows.js';
import { lampMapColumnsVertex, lampMapColumnsWgsl, lampMapFragment } from '../lampShadowMap.js';
import { layerIsVisible } from '../pixi/layerHelpers.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../spriteIndexed.js';
import {
  SUN_MAP_COLUMNS,
  SUN_MAP_MARGIN_MAX,
  SUN_MAP_ZMAX,
  VOLUME_MAP_FRAGMENT,
  compactKeyedColumnRows,
  mapTexelIds,
  partitionLampCeilingRows,
  sunMapColumnGrid,
  sunMapColumnIndex,
  sunMapColumnsVertex,
  sunMapColumnsWgsl,
  sunMapMargins,
  sunMapTerms,
  sunMapVertex,
  sunMapWgsl,
  volumeMapVertex,
  volumeShiftFromTerms,
} from '../sunShadowMap.js';
import { volumeMapGpuProgram, volumeMapWgsl } from '../volumeShadowMap.js';
import { glProgramFrom } from '../webgl/glProgram.js';
import { sunShadowGpuProgram } from '../webgpu/instancedSpriteWgsl.js';

// The Pixi classes the moved bodies name as PIXI.X, as pixiWorker.js's namespace does.
const PIXI = Object.freeze({ Container, Geometry, GlProgram, Mesh, RenderTexture, Shader });

/**
 * DX-GBUF: the shadow maps' programs' state (sunShadowMap.frag.glsl): no blending, a depth test (less) and its writes, so
 * each texel keeps its highest caster point, whose depth is 1 - height / ZMAX, with that caster's entity id.
 */
export function mapDepthState() {
  const state = new State();
  state.blendMode = 'none';
  state.depthTest = true;
  state.depthMask = true;
  state.culling = false;
  return state;
}

/** The sun's and the lamps' shadow maps and the casters' passes, for one renderer worker. */
export class PixiShadowMaps {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, camera, lighting state and batches) */
  constructor(worker) {
    this.worker = worker;
    // DX-SHADOW3D (F6): the volumes' map programs, one a volumes' batch (made on first use).
    this.volumeMapMeshes = [];
    // World px to the sun map's texels, (world - camera) · screenScale as its cards land, for the volumes (written when
    // it changes: a Matrix's fields are tagged, each double written a heap number).
    this.volumeMapTransform = new Matrix();
    // E-395: the sun's map over keyed caster rows, and its host (the mesh inside a container: a mesh drawn as the render's
    // root takes the root's blend mode, not its own).
    this.sunMapKeyedMesh = null;
    this.sunMapKeyedHost = null;
    // The sun map's columns' grid, its indices and depth state (sunMapColumnGrid), which its columns pass draws.
    this.sunMapColumnGrid = null;
    // E-395: the columns passes over keyed caster rows, made on first use (_keyedColumnsFor, which picks one by name).
    this.sunMapKeyedColumns = null;
    this.lampMapKeyedColumns = null;
    // The sun map's programs' uniforms (made with the map's passes, _makeSunMapPasses).
    this.sunMapUniforms = null;
    // sunMapTerms: kx, ky, the cards' never-mirrored perpendicular and the sun's right (a render's card, uSunPerp.zw).
    this.sunMapTerms = new Float32Array(6);
    this.sunMapNeed = new Float64Array(4);
    this.sunMapTallestPx = 0;
    this.sunMapCamX = 0.5;
    this.sunMapCamY = 0.5;
    // DX-LIGHTTICK: the map's world px to texels and the camera's zoom when it was last fitted (_fitSunMap; NaN: not yet),
    // for a light pass on a later frame (sunMapFollowCamera).
    this.sunMapScale = NaN;
    this.sunMapZoom = NaN;
    this.sunMapDrew = false;
    this.sunMapClear = false;
    // The casters and the lamps' tiles of the frame that last drew the maps, which a frame that keeps them reports
    // (update: at lighting.updateInterval 2 the stats read 0 every second frame otherwise, and the bench's load gate drew
    // samples of either).
    this.mapCasters = 0;
    this.mapShadowLights = 0;
    /**
     * LW-7: what the sun's map drew from this frame's light slot, for a draw again after the sprites once the slot is given
     * back (a camera that left the early one): its keyed rows in the caster batch's ring (and the batch's generation then:
     * a regrown piece array lost them), the tallest caster's lift, its columns' and lathes' instances (null: none).
     */
    this.sunMapRows = 0;
    this.sunMapRowsGeneration = 0;
    this.sunMapLiftZ = 0;
    this.sunMapColumnsHost = null;
    this.sunMapLathesHost = null;
  }

  /**
   * LW-7: whether the renderer's early part draws the maps: not while the casted-shadows layer is hidden (the late part
   * clears them then, and forces the frame after).
   */
  drawsEarly() {
    return layerIsVisible(Layer.castedShadows?.id);
  }

  /**
   * E-531: the shadows' state, made once with shadows on: lighting's shadow keys and the keyed caster rows' copy, whose
   * geometries the sun's and the lamps' maps draw (the lighting worker's sun and stamp rows).
   */
  create() {
    const lightingConfig = this.worker.config.lighting || {};
    this.worker.shadowResolution = lightingConfig.shadowResolution ?? LIGHTING_DEFAULTS.shadowResolution;
    this.worker.maxLights = lightingConfig.maxLights;
    if (lightingConfig.maxShadowCastingLights !== undefined) {
      this.worker.maxShadowCastingLights = lightingConfig.maxShadowCastingLights;
    }

    const gpuCaps = this.worker.gpuQueueBuffers && this.worker.gpuQueueBuffers[0] ? this.worker.gpuQueueBuffers[0].caps : null;
    const casterCap = gpuCaps
      ? Math.max(1, gpuCaps.maxSun | 0, gpuCaps.maxStamp | 0)
      : Math.max(1, this.worker.renderQueueMaxItems | 0);
    // A stamp row (GPU_KEYED_STAMP_FLOATS) a caster at most.
    this.destroyCasters();
    this.worker.gpuCasterBatch = new KeyedCasterRows({
      capacity: casterCap,
      label: 'gpu-casters',
      atlasSource: this.worker.assets.resolveAtlasSource(),
      lutSource: this.worker.assets.texLutSource,
      useWebGpu: this.worker._useWebGpu,
      arena: this.worker.layerBatches.arena(casterCap * GPU_KEYED_STAMP_FLOATS),
    });
    debugWorkerLog(`PIXI WORKER: shadow maps' casters (${casterCap})`);
  }

  /** N-703: the casters' rows let go of (made again: create; the scene's end: pixiWorker.releaseSceneResources). */
  destroyCasters() {
    if (this.worker.gpuCasterBatch !== null) this.worker.gpuCasterBatch.destroy();
    this.worker.gpuCasterBatch = null;
  }

  /** The screen's size in the sun map's texels before N-317's margins: the canvas at lighting.shadowResolution. */
  viewWidth() {
    return rtPixelSize(this.worker.canvasWidth, this.worker.shadowResolution);
  }

  viewHeight() {
    return rtPixelSize(this.worker.canvasHeight, this.worker.shadowResolution);
  }

  /**
   * A frame's shadows: the sun's and the lamps' maps drawn from the lighting worker's rows, or cleared once while the casted-shadows
   * layer is hidden.
   * @param {boolean} [drawMaps] whether this frame draws them (DX-LIGHTTICK: lighting.updateInterval above 1 draws them
   *   one frame of N, lightTick.js); the others keep the last ones drawn
   * @param {boolean} [early] LW-7: drawn in the renderer's early part, around the camera last drawn: the sun's map with the
   *   follow margin
   * @param {boolean} [again] LW-7: drawn a second time this frame, after the sprites (the camera left the early one), from
   *   the copy kept of the light slot and the rows the first draw sent to the GPU
   */
  update(drawMaps = true, early = false, again = false) {
    if (!this.worker.shadowsEnabled) return;
    if (!layerIsVisible(Layer.castedShadows?.id)) {
      this._clearShadowMapsWhileHidden();
      this.mapCasters = 0;
      this.mapShadowLights = 0;
      return;
    }
    if (drawMaps) {
      this._drawMaps(early, again);
      this.mapCasters = this.worker._gpuCastersThisFrame;
      this.mapShadowLights = this.worker._gpuShadowLightsThisFrame;
    } else {
      // DX-LIGHTTICK: the maps stand from the frame that drew them, and so do their counts.
      this.worker._gpuCastersThisFrame = this.mapCasters;
      this.worker._gpuShadowLightsThisFrame = this.mapShadowLights;
    }
  }

  /**
   * DBG-1: the casted-shadows layer hidden means no shadows. The light pass samples the sun's and the lamps' maps, and
   * only the shadow pass draws or clears them: left alone they would stand on screen, frozen. They are cleared once, and
   * the first frame shown again draws them and computes the light whatever lighting.updateInterval is (DX-LIGHTTICK).
   */
  _clearShadowMapsWhileHidden() {
    this.worker.lightTick?.forceNext();
    if (this.worker._sunMapOn) {
      this.sunMapDrew = false;
      this._clearSunMapIfEmpty();
    }
    if (this.worker._lampMapOn) {
      this.worker.lampMap.mapDrew = false;
      this.worker.lampMap.clearIfEmpty();
    }
  }

  /**
   * The sun's rows into its map, the stamps' into the lamps' tiles, the volumes into both. LW-7: `early` and `again` as
   * update's.
   */
  _drawMaps(early = false, again = false) {
    if (!again) {
      this.worker._gpuPassesThisFrame = 0;
      // LW-7: nothing of this draw's to draw again until it commits it.
      this.sunMapRows = 0;
      this.sunMapLiftZ = 0;
      this.sunMapColumnsHost = null;
      this.sunMapLathesHost = null;
      this.worker.lampMap.committedRows = null;
    }
    this.worker._gpuCastersThisFrame = 0;
    this.worker._gpuShadowLightsThisFrame = 0;
    const batch = this.worker.gpuCasterBatch;
    if (!batch || !this.shadowSourcesLoaded()) return;

    // LW-6: this frame's light slot (the newest the lighting worker published, held while read: _takeLightSlot), never
    // null; LW-7: drawn again, the copy kept of it (header and stamp lights alone, _lightKept).
    const slot = this.worker._lightRead;
    const header = slot.header;
    // DBG-1: the sun and stamp rows are the entities' (the lighting worker takes them from the render queue), so a hidden entities
    // layer casts nothing. Volumes cast on their own.
    const castersShown = layerIsVisible(Layer.entitiesId);
    const sunN = castersShown ? (header[LIGHT_HDR_SUN] | 0) : 0;
    const stampN = castersShown ? (header[LIGHT_HDR_STAMP] | 0) : 0;
    // E-191 step 2: the sun and stamp rows are keyed caster rows (a pose, a key, the shadow terms; a stamp's
    // light) when it found Pixi's statics recent.
    const keyedRows = ((header[LIGHT_HDR_FLAGS] | 0) & LIGHT_FLAG_KEYED_CASTERS) !== 0;
    // DX-ONEPATH item 4: the casters' own ways the lighting worker listed with them, into the entity batch's records by key
    // (casterWays.js), which the keyed programs and the keyed columns' pick read. A scan's list is taken once.
    if (keyedRows && !again && this.worker.entitiesBatch) {
      this.worker.entitiesBatch.takeCasterWays(slot.sunWaysFrame[0] >>> 0, slot.sunWays, header[LIGHT_HDR_CASTER_WAYS] | 0);
    }
    // DX-GPUANIM phase 6 step 7: and piece roots among them, which the keyed commit expands into their layers' rows.
    const pieceRows = ((header[LIGHT_HDR_FLAGS] | 0) & LIGHT_FLAG_PIECE_CASTERS) !== 0;
    this.worker._gpuCastersThisFrame = sunN;

    const screenScale = (this.worker._renderZoom || 1) * this.worker.lighting.shadowPixelScale();
    // The map takes out Sun.shadowAlpha of the sun (_drawSunMap): it draws whenever that is above 0. Sun.shadowOpacity is
    // a layer's alpha, 0 where a strong sun saturates even the shadowed floor, while a face in that shadow still darkens.
    const sunOn = Sun.isInitialized && Sun.enabled && Sun.intensity > Sun.SHADOW_MIN_INTENSITY && Sun.shadowAlpha > 0;
    this.sunMapDrew = false;
    if (this.worker._sunMapOn) {
      if (sunOn && (sunN > 0 || this._volumesCast()) && this._drawSunMap(batch, slot, sunN, screenScale, keyedRows, pieceRows, early, again)) {
        this.sunMapDrew = true;
      }
      this._clearSunMapIfEmpty();
    }

    const lampMap = this.worker.lampMap;
    lampMap.mapDrew = false;
    if (this.worker._lampMapOn) {
      if (stampN > 0) {
        // DX-SHADOW3D (F7): each lamp's casters into its tile of the lamps' map; the light pass takes each lamp out alone.
        // E-395: keyed stamp rows too.
        lampMap.mapDrew = lampMap.draw(slot, stampN, keyedRows, pieceRows, again);
      } else if ((lampMap.tileCount | 0) > 0) {
        // OL-5: lamps with tiles and no stamp row (no sprite caster in any lamp's reach): the volumes alone.
        lampMap.mapDrew = lampMap.drawVolumes(slot);
      }
      if (!lampMap.mapDrew) lampMap.clearIfEmpty();
      this.worker._gpuShadowLightsThisFrame = lampMap.tileCount | 0;
    }
  }

  /**
   * E-191 step 2, DX-ONEPATH step 2: at load, once the entity batch is made (before the first frame), whether the maps draw
   * the lighting worker's keyed caster rows. With the entity batch's keyed frames (and, where the atlas has height maps, its copy
   * of the slots' statics, which the columns over keyed rows pick their rows by: enableStaticsMirror) and the shadow
   * programs' sources, the entity batch registers them (its header's LIVE word), and the lighting worker writes such rows from its first
   * frame on; the maps' keyed programs (_drawSunMap, lampMap.js draw) read them. They used to register on the first
   * frame the maps drew, so a scene's first frames, and every frame while the casted-shadows layer was hidden at load,
   * took the full rows (and expanded its piece roots on the CPU).
   * @returns {boolean} whether they registered
   */
  registerKeyedCasters() {
    const b = this.worker.entitiesBatch;
    const casters = this.worker.gpuCasterBatch;
    if (!b || !b.keyed || !casters || !this.shadowSourcesLoaded()) return false;
    if (this.worker.assets.atlasMapsSource !== null && !b.enableStaticsMirror()) return false;
    return b.registerKeyedCasters();
  }

  /** Whether the shadow programs' sources loaded (the maps' keyed programs are made from them). */
  shadowSourcesLoaded() {
    const shaders = this.worker._engineShaders;
    return this.worker._useWebGpu ? !!shaders?.shadowWgsl : !!shaders?.shadowVert;
  }

  /**
   * N-317: the sun map reaches past the screen by the margins this frame's sun needs (sunMapMargins: the atlas's
   * tallest frame, at most SUN_MAP_ZMAX px of height, landing by the sun's terms), so a pixel near the screen's edge finds
   * its ray's landing in it. The map is made again only when a margin needs more than it has, or has more than twice what
   * it needs and 64 texels besides (each made with a quarter more, rounded up to 16 texels). Sets the camera its passes
   * draw from (moved by the top-left margins) and the light pass's uSunMapRect (the screen's uv into the map).
   * DX-WORLD3D 1g: `liftZ`, the highest caster's Transform.z this frame (px of height), and the volumes' highest lift
   * raise that frame, so a flyer's shadow is still in the map. LW-7: `early`, fitted in the renderer's early part around
   * the camera last drawn, which the frame's may have left by up to LIGHT_FOLLOW_MAX_PX: the follow margin as at an
   * interval above 1.
   */
  _fitSunMap(screenScale, liftZ = 0, early = false) {
    const w = this.viewWidth();
    const h = this.viewHeight();
    const hs = this.worker._heightScaleY > 0 ? this.worker._heightScaleY : 1;
    const s = screenScale > 0 ? screenScale : 1;
    const volumesZ = this._volumesTallestLift() / hs;
    const tallest = Math.min(SUN_MAP_ZMAX, this.sunMapTallestPx / hs + (liftZ > volumesZ ? liftZ : volumesZ));
    const need = sunMapMargins(this.sunMapTerms, tallest, hs, this.worker._groundScaleY || 1, s, this.sunMapNeed);
    // DX-LIGHTTICK: with lighting.updateInterval above 1 the light pass may read the map a frame after it was drawn, the
    // camera moved by up to LIGHT_FOLLOW_MAX_PX (more computes both at once): the map reaches that much further each way.
    if (early || LightingControl.frameInterval > 1) {
      const follow = LIGHT_FOLLOW_MAX_PX * (w / (this.worker.canvasWidth || w));
      for (let i = 0; i < 4; i++) need[i] += follow;
    }
    // At most SUN_MAP_MARGIN_MAX of the screen's side each (a low sun throws a tall frame's ray far).
    const capX = w * SUN_MAP_MARGIN_MAX;
    const capY = h * SUN_MAP_MARGIN_MAX;
    if (need[0] > capX) need[0] = capX;
    if (need[2] > capX) need[2] = capX;
    if (need[1] > capY) need[1] = capY;
    if (need[3] > capY) need[3] = capY;
    const m = this.worker._sunMapMargins;
    let refit = this.worker.sunMapRT === null;
    for (let i = 0; i < 4; i++) {
      if (need[i] > m[i] || m[i] > 2 * need[i] + 64) refit = true;
    }
    if (refit) {
      for (let i = 0; i < 4; i++) {
        const cap = Math.ceil((i & 1 ? capY : capX) / 16) * 16;
        const want = need[i] > 0 ? Math.ceil((need[i] * 1.25) / 16) * 16 : 0;
        m[i] = want < cap ? want : cap;
      }
      this.createSunMap(w + m[0] + m[2], h + m[1] + m[3]);
    }
    const W = w + m[0] + m[2];
    const H = h + m[1] + m[3];
    const r = this.worker.lighting.sunMapRect;
    r[0] = w / W;
    r[1] = h / H;
    r[2] = m[0] / W;
    r[3] = m[1] / H;
    this.sunMapCamX = this.worker._renderCameraX - m[0] / s;
    this.sunMapCamY = this.worker._renderCameraY - m[1] / s;
    this.sunMapScale = s;
    this.sunMapZoom = this.worker._renderZoom;
  }

  /**
   * DX-LIGHTTICK: a light pass on a frame that draws no map reads the map drawn on an earlier frame, around that frame's
   * camera: uSunMapRect from the camera now (a screen pixel's world point, into the map as it was drawn). Its offset is the
   * camera's corner now in the map's texels; its size the screen's texels in the map scaled by the zoom then over the zoom
   * now (a camera easing its zoom). With the camera where the map was drawn it is _fitSunMap's own rect.
   */
  sunMapFollowCamera() {
    const s = this.sunMapScale;
    const rt = this.worker.sunMapRT;
    if (!(s > 0) || rt === null) return;
    const r = this.worker.lighting.sunMapRect;
    const ratio = this.sunMapZoom / this.worker._renderZoom;
    r[0] = (this.viewWidth() / rt.width) * ratio;
    r[1] = (this.viewHeight() / rt.height) * ratio;
    r[2] = ((this.worker._renderCameraX - this.sunMapCamX) * s) / rt.width;
    r[3] = ((this.worker._renderCameraY - this.sunMapCamY) * s) / rt.height;
  }

  /** DX-SHADOW3D: the sun's shadow map, the screen at lighting.shadowResolution and N-317's margins, bound to the light pass. */
  createSunMap(width, height) {
    // N-475: the light pass binds the new map before the old one goes (a refit as the sun moves, a resize), and a render
    // view showing it lets go (DBG-5: the next present binds the new one): destroyed while bound, Pixi warned of it on
    // every refit.
    const old = this.worker.sunMapRT;
    this.worker.sunMapRT = PIXI.RenderTexture.create({ width, height, scaleMode: 'nearest' });
    // DX-GBUF: its programs keep the highest caster point by a depth test (sunShadowMap.frag.glsl).
    this.worker._ensureTargetDepth(this.worker.sunMapRT);
    const res = this.worker.lighting.lightingShader?.resources;
    if (res) res.uSunMap = this.worker.sunMapRT.source;
    if (old) {
      this.worker._unbindRenderView();
      old.destroy(true);
    }
  }

  /**
   * DX-SHADOW3D: the sun map's programs' uniforms (the keyed cards' and columns' programs share them) and its columns'
   * grid, made on the map's first draw. DX-ONEPATH: the programs over full caster rows they were made with went, with
   * those rows (4b).
   */
  _makeSunMapPasses() {
    this.sunMapUniforms = new UniformGroup({
      uTileWorld: { value: new Float32Array([0, 0, 0, 0]), type: 'vec4<f32>' },
      uSun: { value: new Float32Array(4), type: 'vec4<f32>' },
      uLight: { value: new Float32Array(4), type: 'vec4<f32>' },
      uCam: { value: new Float32Array(4), type: 'vec4<f32>' },
      uPointScale: { value: 0, type: 'f32' },
      uGroundInvScaleY: { value: 1, type: 'f32' },
      uSunK: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSunPerp: { value: new Float32Array(4), type: 'vec4<f32>' },
    });
    this.sunMapColumnGrid = {
      grid: new Buffer({ data: sunMapColumnGrid(), usage: BufferUsage.VERTEX }),
      index: sunMapColumnIndex(SUN_MAP_COLUMNS),
      state: mapDepthState(),
    };
  }

  /**
   * DX-SHADOW3D: this frame's sun rows drawn into the sun's map (a depth test keeps the highest point): the keyed
   * caster rows through the map's keyed program (_sunMapKeyedMeshFor), the rows that cast columns through the keyed
   * columns pass, the lathes' (latheCasters.js), then the volumes. `slot`: this frame's light slot (LW-3). LW-7: `early`
   * fits it with the follow margin; `again` draws this frame's rows a second time (the keyed mesh's geometry as the first
   * draw committed it, its columns' and lathes' instances as it made them), the map fitted to the camera now.
   * @returns {boolean} whether it drew
   */
  _drawSunMap(batch, slot, sunN, screenScale, keyedRows = false, pieceRows = false, early = false, again = false) {
    const shaders = this.worker._engineShaders;
    if (!(this.worker._useWebGpu ? shaders?.shadowWgsl : shaders?.shadowVert && shaders?.sunMapFrag)) return false;
    // Made here, to the margins the sun asks for now.
    this.worker.lighting.writeFaceSun();
    sunMapTerms(this.worker.lighting.faceSun, this.sunMapTerms, Sun.shadowMaxLengthRatio);
    if (!again) this.sunMapLiftZ = keyedRows && sunN > 0 ? keyedRowsTallestZ(slot.sun, sunN) : 0;
    this._fitSunMap(screenScale, this.sunMapLiftZ, early);
    if (this.sunMapUniforms === null) this._makeSunMapPasses();
    // N-190: with no sprite caster's row this frame the volumes still cast (a scene of boxes alone): the cards' and the
    // columns' passes are left out, the map is cleared by the first of what draws. A frame without keyed rows has no
    // caster row (the lighting worker sends none until Pixi's maps registered them: DX-ONEPATH 4b).
    // E-395: keyed rows (7 floats a caster, the statics by key) through the keyed program.
    let rows = 0;
    if (again) {
      // The rows the first draw committed, unless a regrown piece array took them (KeyedCasterRows.generation).
      rows = batch.generation === this.sunMapRowsGeneration ? this.sunMapRows : 0;
    } else if (keyedRows && sunN > 0) {
      const keyedMesh = this._sunMapKeyedMeshFor(batch);
      if (keyedMesh === null) return false;
      const geometry = batch.commit(slot.sun, sunN, GPU_KEYED_CASTER_FLOATS, null, pieceRows);
      if (geometry !== null) {
        keyedMesh.geometry = geometry;
        rows = geometry.instanceCount | 0;
      }
      this.sunMapRows = rows;
      this.sunMapRowsGeneration = batch.generation;
    }
    if (rows <= 0 && !this._volumesCast()) return false;
    const u = this.sunMapUniforms.uniforms;
    // N-317: from the camera moved by the map's top-left margin (_fitSunMap), so the screen sits inside the map.
    u.uCam[0] = this.sunMapCamX;
    u.uCam[1] = this.sunMapCamY;
    u.uCam[2] = screenScale;
    u.uSun[3] = 1;
    u.uGroundInvScaleY = this.worker._groundInvScaleY || 1;
    u.uSunK[0] = this.sunMapTerms[0];
    u.uSunK[1] = this.sunMapTerms[1];
    u.uSunK[3] = this.worker._heightScaleY > 0 ? this.worker._heightScaleY : 1;
    u.uSunPerp[0] = this.sunMapTerms[2];
    u.uSunPerp[1] = this.sunMapTerms[3];
    // A render's frame is the view from the sun: its card keeps the sun's right (sunMapTerms).
    u.uSunPerp[2] = this.sunMapTerms[4];
    u.uSunPerp[3] = this.sunMapTerms[5];
    this.sunMapUniforms.update();
    const k = this.worker.lighting.sunMapK;
    k[0] = this.sunMapTerms[0];
    k[1] = this.sunMapTerms[1];
    k[2] = this.worker._groundScaleY || 1;
    // How much of the sun a shadow takes out: Sun.shadowAlpha alone (the light pass's sun term is already scaled by its
    // intensity). Sun.shadowOpacity is a black layer's alpha that darkens the floor about as much (N-468).
    k[3] = Math.max(0, Math.min(1, Sun.shadowAlpha));
    const rtOpts = this.worker._rtRenderOpts;
    rtOpts.container = rows > 0 ? this.sunMapKeyedHost : this.worker._rtEmptyContainer;
    rtOpts.target = this.worker.sunMapRT;
    rtOpts.clear = true;
    rtOpts.clearColor = this.worker._clearTransparent;
    this.worker._submitRender(rtOpts);
    // E-379: the rows that cast columns, as their own instances (LW-7: drawn again, the first draw's: the caster batch's
    // rows are the lamps' by then).
    let sunColumns = null;
    if (again) sunColumns = rows > 0 ? this.sunMapColumnsHost : null;
    else if (rows > 0 && this.worker.assets.atlasMapsSource !== null) sunColumns = this._keyedColumnsHost(rows, this._keyedColumnsFor('sun', batch), 0);
    this.sunMapColumnsHost = sunColumns;
    if (sunColumns !== null) {
      rtOpts.container = sunColumns;
      rtOpts.clear = false;
      this.worker._submitRender(rtOpts);
      this.worker._gpuPassesThisFrame++;
    }
    // DX-LATHE: the rows whose record says LATHE, as the lathes their frames imply.
    let sunLathes = null;
    if (again) sunLathes = rows > 0 ? this.sunMapLathesHost : null;
    else if (rows > 0) sunLathes = this.worker.latheCasters.host(0, rows);
    this.sunMapLathesHost = sunLathes;
    if (sunLathes !== null) {
      rtOpts.container = sunLathes;
      rtOpts.clear = false;
      this.worker._submitRender(rtOpts);
      this.worker._gpuPassesThisFrame++;
    }
    this._drawVolumesInSunMap(rtOpts, screenScale);
    this.worker._gpuPassesThisFrame++;
    return true;
  }

  /**
   * E-395: the sun map's mesh over keyed caster rows (either backend), made on first use: sunMapVertex over
   * spriteIndexedVertex's keyed rows (the statics by key from the entity batch's statics; the caster's entity from its key,
   * casterEntityId), the map's fragment program, uniforms and depth state. Null where the entity batch keeps no keyed frames.
   */
  _sunMapKeyedMeshFor(batch) {
    if (this.sunMapKeyedMesh !== null) return this.sunMapKeyedMesh;
    const entities = this.worker.entitiesBatch;
    if (!entities || !entities.keyed) return null;
    const program = this.sunMapKeyedProgram();
    if (program === null) return null;
    const r = batch.resources;
    const shader = entities.makeKeyedRowsShader(program, {
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uniforms: this.sunMapUniforms,
    });
    if (shader === null) return null;
    const mesh = new PIXI.Mesh({ geometry: batch.geometry(false), shader, state: mapDepthState(), label: 'sun-map-keyed' });
    mesh.blendMode = 'none';
    this.sunMapKeyedHost = new PIXI.Container();
    this.sunMapKeyedHost.addChild(mesh);
    this.sunMapKeyedMesh = mesh;
    return mesh;
  }

  /**
   * E-395: the sun map's program over keyed caster rows (sunMapVertex over spriteIndexedVertex's keyed rows), or null
   * when its sources did not load. E-411: the worker also makes it at start (_makeFirstUsePrograms), where it links ahead
   * with the others (E-475); GlProgram.from keeps one a source, so the mesh made on first use takes that one. Made on
   * first use only, it linked after the first frame: 93 ms of the start's frames in Predator light3d.
   */
  sunMapKeyedProgram() {
    const shaders = this.worker._engineShaders;
    if (this.worker._useWebGpu) {
      if (!shaders?.shadowWgsl) return null;
      const source = sunMapWgsl(spriteIndexedWgsl(shaders.shadowWgsl, { shadow: true, casterRows: true }));
      return { gpuProgram: sunShadowGpuProgram(GpuProgram, mapTexelIds(source), 'mainFragMap', 'sun-map-keyed', { statics: true }) };
    }
    if (!shaders?.shadowVert || !shaders?.sunMapFrag) return null;
    const vertex = sunMapVertex(spriteIndexedVertex(shaders.shadowVert, { shadow: true, casterRows: true }));
    return { glProgram: glProgramFrom(PIXI.GlProgram, vertex, mapTexelIds(shaders.sunMapFrag), 'sun-map-keyed') };
  }

  /** DX-SHADOW3D: a frame with no sun rows clears the sun's map (once). */
  _clearSunMapIfEmpty() {
    if (this.sunMapDrew || !this.worker.sunMapRT || this.sunMapClear === true) {
      if (this.sunMapDrew) this.sunMapClear = false;
      return;
    }
    const rtOpts = this.worker._rtRenderOpts;
    rtOpts.container = this.worker._rtEmptyContainer;
    rtOpts.target = this.worker.sunMapRT;
    rtOpts.clear = true;
    rtOpts.clearColor = this.worker._clearTransparent;
    this.worker._submitRender(rtOpts);
    this.sunMapClear = true;
  }

  /** N-190: whether a sun-projected volumes' layer has a volume this frame (they cast into the maps without sprite rows). */
  _volumesCast() {
    for (let i = 0; i < this.worker.customLayers.list.length; i++) {
      const cl = this.worker.customLayers.list[i];
      const batch = cl.sunProjected ? cl.uvFillBatch : null;
      if (batch && (batch.geometry.instanceCount | 0) > 0) return true;
    }
    return false;
  }

  /** DX-WORLD3D 1g: the highest lift (screen px) among the volumes' layers' last pose uploads, 0 for none. */
  _volumesTallestLift() {
    let tallest = 0;
    for (let i = 0; i < this.worker.customLayers.list.length; i++) {
      const cl = this.worker.customLayers.list[i];
      const batch = cl.sunProjected ? cl.uvFillBatch : null;
      if (batch && (batch.geometry.instanceCount | 0) > 0 && batch._poseTallestZ > tallest) tallest = batch._poseTallestZ;
    }
    return tallest;
  }

  /** DX-SHADOW3D: the sun map's volumes' program as a Shader's options (GlProgram.from: one program for every layer). */
  sunMapVolumeProgram() {
    const shaders = this.worker._engineShaders;
    if (this.worker._useWebGpu) {
      return { gpuProgram: volumeMapGpuProgram(GpuProgram, mapTexelIds(volumeMapWgsl(shaders.meshUvFill)), 'mainFragMap', 'sun-map-volumes') };
    }
    return {
      glProgram: PIXI.GlProgram.from({
        vertex: volumeMapVertex(shaders.meshUvFillVert),
        fragment: mapTexelIds(VOLUME_MAP_FRAGMENT),
        name: 'sun-map-volumes',
      }),
    };
  }

  _drawVolumesInSunMap(rtOpts, screenScale) {
    const shaders = this.worker._engineShaders;
    if (!(this.worker._useWebGpu ? shaders?.meshUvFill : shaders?.meshUvFillVert)) return;
    const t = this.sunMapTerms;
    const hs = this.worker._heightScaleY > 0 ? this.worker._heightScaleY : 1;
    const g = this.worker._groundScaleY || 1;
    for (let i = 0; i < this.worker.customLayers.list.length; i++) {
      const cl = this.worker.customLayers.list[i];
      const batch = cl.sunProjected ? cl.uvFillBatch : null;
      if (!batch || (batch.geometry.instanceCount | 0) <= 0) continue;
      let entry = null;
      for (let k = 0; k < this.volumeMapMeshes.length; k++) {
        if (this.volumeMapMeshes[k].batch === batch) entry = this.volumeMapMeshes[k];
      }
      if (entry === null) {
        const r = batch.shader.resources;
        const terms = new Float32Array(4);
        const shader = new PIXI.Shader({
          ...this.sunMapVolumeProgram(),
          resources: {
            uTexture: r.uTexture,
            uSampler: r.uSampler,
            uTexLut: r.uTexLut,
            uPoseTable: r.uPoseTable,
            sunShadow: { uSunShadow: { value: terms, type: 'vec4<f32>' } },
          },
        });
        const state = mapDepthState();
        const mesh = new PIXI.Mesh({ geometry: batch.geometry, shader, state, label: 'sun-map-volumes' });
        mesh.blendMode = 'none';
        const host = new PIXI.Container();
        host.addChild(mesh);
        entry = { batch, mesh, host, terms };
        this.volumeMapMeshes.push(entry);
      }
      if (entry.mesh.geometry !== batch.geometry) entry.mesh.geometry = batch.geometry;
      this._syncVolumeResources(entry.mesh.shader, batch);
      const v = entry.terms;
      // A vertex h screen px high is h / heightScaleY px of height: it lands (kx, ky) further per px of height, the
      // floor's y drawn groundScaleY tall (N-468: the layer moves it the same, sunProjectedShift).
      volumeShiftFromTerms(t, hs, g, v);
      v[2] = 1;
      v[3] = 1 / hs;
      entry.mesh.shader.resources.sunShadow.update();
      rtOpts.container = entry.host;
      rtOpts.clear = false;
      rtOpts.transform = this._writeVolumeMapTransform(screenScale, this.sunMapCamX, this.sunMapCamY);
      this.worker._submitRender(rtOpts);
      rtOpts.transform = null;
      this.worker._gpuPassesThisFrame++;
    }
  }

  /**
   * DX-SHADOW3D: a volumes' map program's textures as its batch's are now (the atlas, the LUT and the pose table can be
   * replaced after the program was made).
   */
  _syncVolumeResources(shader, batch) {
    const r = batch.shader.resources;
    const res = shader.resources;
    if (res.uTexture !== r.uTexture) res.uTexture = r.uTexture;
    if (res.uSampler !== r.uSampler) res.uSampler = r.uSampler;
    if (res.uTexLut !== r.uTexLut) res.uTexLut = r.uTexLut;
    if (res.uPoseTable !== r.uPoseTable) res.uPoseTable = r.uPoseTable;
  }

  /** DX-SHADOW3D (F6): world px to the sun map's texels, (world - camera) · screenScale (sunMapVertex's uCam), no turn. */
  _writeVolumeMapTransform(screenScale, cameraX, cameraY) {
    const mx = this.volumeMapTransform;
    const z = screenScale > 0 ? screenScale : 1;
    const tx = -cameraX * z;
    const ty = -cameraY * z;
    if (mx.a !== z) mx.a = z;
    if (mx.b !== 0) mx.b = 0;
    if (mx.c !== 0) mx.c = 0;
    if (mx.d !== z) mx.d = z;
    if (mx.tx !== tx) mx.tx = tx;
    if (mx.ty !== ty) mx.ty = ty;
    return mx;
  }

  /**
   * E-395: a columns pass's program (`kind` 'sun' or 'lamp'): the map's columns composed over spriteIndexed's keyed rows
   * (statics by key) on either backend, or null when its sources did not load. N-739: the worker also makes it at start
   * (_makeFirstUsePrograms) where the atlas has a frame that casts columns, as sunMapKeyedProgram: made with its pass, it
   * linked in a frame of the game's start, 220 to 250 ms of a first visit.
   * @param {'sun'|'lamp'} kind
   * @returns {object|null} what PIXI.Shader takes: { glProgram } or { gpuProgram }
   */
  keyedColumnsProgram(kind) {
    const shaders = this.worker._engineShaders;
    const lamp = kind === 'lamp';
    const name = lamp ? 'lamp-map-columns-keyed' : 'sun-map-columns-keyed';
    if (this.worker._useWebGpu) {
      if (!shaders?.shadowWgsl) return null;
      const keyed = spriteIndexedWgsl(shaders.shadowWgsl, { shadow: true, casterRows: true, light: lamp });
      const source = lamp ? lampMapColumnsWgsl(keyed) : sunMapColumnsWgsl(keyed, SUN_MAP_COLUMNS);
      return { gpuProgram: sunShadowGpuProgram(GpuProgram, mapTexelIds(source), lamp ? 'mainFragLamp' : 'mainFragMap', name, { maps: true, lampTiles: lamp, statics: true }) };
    }
    if (!shaders?.shadowVert || !shaders?.sunMapFrag) return null;
    const keyed = spriteIndexedVertex(shaders.shadowVert, { shadow: true, casterRows: true, light: lamp });
    const vertex = lamp ? lampMapColumnsVertex(keyed) : sunMapColumnsVertex(keyed, SUN_MAP_COLUMNS);
    return { glProgram: glProgramFrom(PIXI.GlProgram, vertex, mapTexelIds(lamp ? lampMapFragment(shaders.sunMapFrag) : shaders.sunMapFrag), name) };
  }

  /**
   * E-395: a columns pass over keyed caster rows (`kind` 'sun': the sun's map, 'lamp': the lamps' map), made on first use
   * and kept: its program (keyedColumnsProgram), the map's uniform groups, its columns' grid and state, and the caster
   * batch's keyed geometry as the rows' layout. Null where the entity batch keeps no keyed frames or the map's passes are
   * not made yet.
   */
  _keyedColumnsFor(kind, batch) {
    const key = kind === 'sun' ? 'sunMapKeyedColumns' : 'lampMapKeyedColumns';
    if (this[key] !== null) return this[key];
    const grid = kind === 'sun' ? this.sunMapColumnGrid : this.worker.lampMap.columnGrid;
    const entities = this.worker.entitiesBatch;
    if (!grid || !entities || !entities.keyed) return null;
    const lamp = kind === 'lamp';
    const program = this.keyedColumnsProgram(kind);
    if (program === null) return null;
    const r = batch.resources;
    const resources = (uniforms) => ({
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uMaps: this.worker.assets.atlasMapsSource ?? this.worker.lighting.emptyMapsSource(),
      uMapsLut: this.worker.assets.mapsTableSourceOrEmpty(),
      uFoot: this.worker.assets.footSourceOrEmpty(),
      ...(lamp ? { uLampTiles: this.worker.lampMap.tileSource } : {}),
      uniforms,
    });
    const shader = entities.makeKeyedRowsShader(program, resources(lamp ? this.worker.lampMap.uniforms : this.sunMapUniforms));
    const shaderCeil = lamp ? entities.makeKeyedRowsShader(program, resources(this.worker.lampMap.uniformsCeil)) : null;
    if (shader === null || (lamp && shaderCeil === null)) return null;
    const floats = lamp ? GPU_KEYED_STAMP_FLOATS : GPU_KEYED_CASTER_FLOATS;
    this[key] = {
      shader,
      ...(lamp ? { shaderCeil } : {}),
      grid: grid.grid,
      index: grid.index,
      state: grid.state,
      blendMode: 'none',
      rows: new Float32Array(64 * floats),
      blocks: new Float32Array(64 * 4),
      // E-461: the lamps' partition's room (partitionLampCeilingRows), grown with rows and blocks.
      scratchRows: new Float32Array(0),
      scratchBlocks: new Float32Array(0),
      slots: [],
      ring: 0,
      label: `${kind}-map-columns-keyed`,
      floats,
      layout: batch.geometry(lamp),
    };
    return this[key];
  }

  /**
   * E-379, E-395: a columns pass's container over its own instances: of this frame's keyed rows (in the caster batch's
   * rows, committed by KeyedCasterRows.commit), the ones whose frame casts columns for `light` (0 the sun, 1 the lamps),
   * picked with the entity batch's copy of the slots' statics (compactKeyedColumnRows), a large render as blocks of the
   * grid. The programs ran their grid for every caster row and threw away the rows that cast none (2 000 cards beside 20
   * renders: 5.1 ms of the sun map's columns against 0.1). The instances go up into two ring slots, as the batch's do; null
   * when no row casts columns.
   */
  _keyedColumnsHost(rows, columns, light) {
    const lut = this.worker.assets.texLut;
    const b = this.worker.entitiesBatch;
    const statics = b ? b.staticsMirror : null;
    // DX-GPUANIM phase 6 step 7: the rows the keyed commit wrote (piece roots' expanded into their layers').
    const src = this.worker.gpuCasterBatch ? this.worker.gpuCasterBatch.rowsData : null;
    // E-549: an atlas without a frame that casts columns from a keyed row: no row to find.
    if (columns === null || !lut || !statics || !src || rows <= 0 || b.columnTextureCount === 0) return null;
    const F = columns.floats;
    // DX-ONEPATH item 4: and the casters' records by key (their kinds, frames of their own).
    const ways = b.casterWays !== null ? b.casterWays.records : null;
    // E-461: the lamps' rows that may stand above their lamp first, the ceiling's half drawing only those.
    const peaks = light === 1 && this.worker.assets.mapsTablePeaks.length > 0 ? this.worker.assets.mapsTablePeaks : null;
    const tiles = peaks !== null ? this.worker.lampMap.tileData : null;
    let n = compactKeyedColumnRows(src, rows, F, statics, lut, TEX_LUT_FLOATS, light, columns.rows, columns.blocks, ways, peaks, tiles);
    if (n > columns.blocks.length / 4) {
      let cap = Math.max(64, columns.blocks.length / 4);
      while (cap < n) cap *= 2;
      columns.rows = new Float32Array(cap * F);
      columns.blocks = new Float32Array(cap * 4);
      for (const slot of columns.slots) slot.dispose();
      columns.slots = [];
      n = compactKeyedColumnRows(src, rows, F, statics, lut, TEX_LUT_FLOATS, light, columns.rows, columns.blocks, ways, peaks, tiles);
    }
    if (n <= 0) return null;
    let ceiling = n;
    if (tiles !== null) {
      if (columns.scratchRows.length < columns.rows.length) {
        columns.scratchRows = new Float32Array(columns.rows.length);
        columns.scratchBlocks = new Float32Array(columns.blocks.length);
      }
      ceiling = partitionLampCeilingRows(columns.rows, columns.blocks, n, F, columns.scratchRows, columns.scratchBlocks);
    }
    if (columns.slots.length === 0) {
      for (let k = 0; k < 2; k++) columns.slots.push(this._columnsSlot(columns, k));
    }
    const slot = columns.slots[columns.ring];
    columns.ring ^= 1;
    slot.rowBuffer.update(n * F * 4);
    slot.blockBuffer.update(n * 16);
    slot.mesh.geometry.instanceCount = n;
    if (slot.ceilGeometry !== null) {
      slot.ceilGeometry.instanceCount = ceiling;
      slot.ceil.visible = ceiling > 0;
    }
    return slot.host;
  }

  /**
   * E-379: one ring slot of a columns pass: buffers over the pass's instance arrays (its keyed rows' layout, and aBlock)
   * and the mesh over them and the grid.
   *
   * E-565: STATIC on WebGL, as the mesh batches' (E-466, E-477). ANGLE (Direct3D 11) binds only a STATIC buffer directly,
   * and promotes a DYNAMIC one by the vertices its draws read (VertexDataManager::PromoteDynamicAttribs: the grid's 2 304
   * for the sun, 3 456 for the lamps) against three times its size: a slot of 1 024 rows or more (4 096 for the lamps,
   * drawn twice with the ceiling) was never promoted, and its rows were streamed at every draw. Every row changes each use,
   * so a STATIC slot is copied whole (its capacity, at most twice the rows sent) from its staging copy before its first
   * draw: on the GTX 1650 that still costs the draw less than reading streamed rows (sunShadowMapStressScene's sun
   * columns, 2 573 rows, 6.55 -> 6.37 ms; ?lamps=256, 3 840 rows, 8.23 -> 7.68 and 6.90 -> 6.34), on the Radeon iGPU it
   * is level, and smaller slots were promoted already.
   */
  _columnsSlot(columns, k) {
    const usage = BufferUsage.VERTEX | BufferUsage.COPY_DST | (this.worker._useWebGpu ? 0 : BufferUsage.STATIC);
    const rowBuffer = new Buffer({ data: columns.rows, usage, label: `${columns.label}-rows-${k}` });
    const blockBuffer = new Buffer({ data: columns.blocks, usage, label: `${columns.label}-blocks-${k}` });
    const attributes = {
      aCell: { buffer: columns.grid, format: 'float32x4', stride: 16, offset: 0 },
      aBlock: { buffer: blockBuffer, format: 'float32x4', stride: 16, offset: 0, instance: true },
    };
    // E-395: the rows' layout, the keyed rows' (the caster batch's keyed geometry).
    for (const [name, a] of Object.entries(columns.layout.attributes)) {
      if (name === 'aQuad') continue;
      attributes[name] = { buffer: rowBuffer, format: a.format, stride: a.stride, offset: a.offset, instance: true };
    }
    const geometry = new PIXI.Geometry({ attributes, indexBuffer: columns.index });
    const mesh = new PIXI.Mesh({ geometry, shader: columns.shader, state: columns.state, label: columns.label });
    // Max blending (the layer shadows' solids), so overlapping columns are one shadow; the maps' columns keep their
    // highest by a depth test instead (columns.blendMode 'none'). A mesh's own blend mode holds only as a child.
    mesh.blendMode = columns.blendMode || 'max';
    const host = new PIXI.Container();
    host.addChild(mesh);
    // DX-LAMPPANO: the lamps' columns into the ceiling's half too, the same rows in the same render; E-461: over a geometry
    // of the same buffers whose instances are only the rows that may stand above their lamp (the first ones).
    let ceil = null;
    let ceilGeometry = null;
    if (columns.shaderCeil) {
      const ceilAttributes = {};
      for (const [name, a] of Object.entries(attributes)) ceilAttributes[name] = { ...a };
      ceilGeometry = new PIXI.Geometry({ attributes: ceilAttributes, indexBuffer: columns.index });
      ceil = new PIXI.Mesh({ geometry: ceilGeometry, shader: columns.shaderCeil, state: columns.state, label: `${columns.label}-ceiling` });
      ceil.blendMode = columns.blendMode || 'max';
      host.addChild(ceil);
    }
    return {
      rowBuffer,
      blockBuffer,
      mesh,
      ceil,
      ceilGeometry,
      host,
      dispose() {
        host.destroy({ children: true });
        geometry.destroy();
        if (ceilGeometry !== null) ceilGeometry.destroy();
        rowBuffer.destroy();
        blockBuffer.destroy();
      },
    };
  }

  /**
   * DX-SHADOW3D: every program that binds the footprints (uFoot) on the current source: the sun map's columns and the
   * lamps' map's (their layouts name binding 7 whether or not their WGSL reads it).
   */
  pointFootPrograms() {
    const source = this.worker.assets.footSource;
    const holders = [this.sunMapKeyedColumns, this.lampMapKeyedColumns];
    for (let i = 0; i < holders.length; i++) {
      const c = holders[i];
      if (c && c.shader && c.shader.resources.uFoot !== source) c.shader.resources.uFoot = source;
      if (c && c.shaderCeil && c.shaderCeil.resources.uFoot !== source) c.shaderCeil.resources.uFoot = source;
    }
  }

  /** E-496: every program that binds the maps table (uMapsLut) on the current source: the columns', the entities'. */
  pointMapsTablePrograms() {
    const source = this.worker.assets.mapsTableSource;
    const holders = [this.sunMapKeyedColumns, this.lampMapKeyedColumns];
    for (let i = 0; i < holders.length; i++) {
      const c = holders[i];
      if (c && c.shader && c.shader.resources.uMapsLut !== undefined) c.shader.resources.uMapsLut = source;
      if (c && c.shaderCeil && c.shaderCeil.resources.uMapsLut !== undefined) c.shaderCeil.resources.uMapsLut = source;
    }
    if (this.worker.entitiesBatch) this.worker.entitiesBatch.setMapsTable(source);
  }
}

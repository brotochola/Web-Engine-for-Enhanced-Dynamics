/**
 * N-256: the lamps' shadow map, moved out of shadowMaps.js as it was. Its tiles (a lamp each, its floor point, height and
 * reach; DX-LAMPPANO: a floor half and a ceiling half), the cards and the columns drawn into them over the keyed stamp
 * rows (E-395), the volumes drawn once a tile in use (E-389, E-453) and kept in a cache under the movers (E-508).
 *
 * What it shares with the sun's map (the columns' hosts and passes over keyed rows, the volumes' resources, whether the
 * volumes cast) stays in shadowMaps.js, reached through `this.worker.shadowMaps`; the rest of the renderer through
 * `this.worker`.
 */

import { LightEmitter } from '../../components/lightEmitter.js';
import { Transform } from '../../components/transform.js';
import { LIGHT_FOLLOW_MAX_PX } from '../../core/lightingControl.js';
import {
  Buffer, BufferUsage, Container, Geometry, GlProgram, GpuProgram, Mesh, RenderTexture, Shader, UniformGroup,
} from '../../vendor/pixi.min.js';
import { GPU_KEYED_STAMP_FLOATS } from '../gpuQueueLayout.js';
import { LIGHT_HDR_STAMP, LIGHT_HDR_STAMP_LIGHTS } from '../lightSlots.js';
import {
  LAMP_MAP_COLUMNS,
  LAMP_MAP_MAX_TEXELS,
  LAMP_PACK_SIZE,
  autoLampTileSize,
  LAMP_RECT_UNIT,
  lampCardStrip,
  lampColumnGrid,
  lampColumnIndex,
  lampMapFragment,
  lampMapVertex,
  lampMapWgsl,
  lampGridRects,
  lampRectCode,
  lampSpan,
  lampSpanStep,
  lampTileLayout,
  lampTileSide,
  packLampTiles,
  writeLampTile,
  writeLampTileOwner,
} from '../lampShadowMap.js';
import {
  LAMP_TILE_ROWS,
  createLampVolumeCache,
  lampCacheLayout,
  lampCachePays,
  planLampVolumeCache,
  writeDirectLampList,
} from '../lampVolumeCache.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../spriteIndexed.js';
import {
  LAMP_CACHE_COPY_FRAGMENT,
  LAMP_CACHE_COPY_VERTEX,
  VOLUME_LAMP_CACHE_FRAGMENT,
  VOLUME_LAMP_FRAGMENT,
  lampCacheCopyGpuProgram,
  volumeLampVertex,
  volumeLampWgsl,
  volumeMapGpuProgram,
  writeVolumeLampTerms,
} from '../volumeShadowMap.js';
import { glProgramFrom } from '../webgl/glProgram.js';
import { sunShadowGpuProgram } from '../webgpu/instancedSpriteWgsl.js';
import { rgba32FloatSource } from '../dataTexture.js';
import { mapDepthState } from './shadowMaps.js';
import { mapTexelIds } from '../sunShadowMap.js';

// The Pixi classes the moved bodies name as PIXI.X, as pixiWorker.js's namespace does.
const PIXI = Object.freeze({ Container, Geometry, GlProgram, Mesh, RenderTexture, Shader });

/**
 * The frames a much smaller lamps' map must be asked for, in a row, before the atlas is made again (E-551: past twice the
 * texels the tiles take, so a light that lives a few frames, a muzzle flash, does not make a 4096 px atlas again every few
 * frames, N-416; a fixed tile's layout changes are settled the same). A map too small for this frame's tiles is made at once,
 * at most to the budget.
 */
export const LAMP_MAP_SETTLE_FRAMES = 120;

/** DX-SHADOW3D (F7): the volumes' lamp terms' scales, 1 / heightScaleY and 1 / groundScaleY (writeVolumeLampTerms). */
const VOLUME_LAMP_SCALES = new Float64Array(2);

/** The lamps' shadow map: its tiles, its passes and its volumes' cache, for one renderer worker. */
export class PixiLampMap {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, lighting state, batches and shadow maps) */
  constructor(worker) {
    this.worker = worker;
    // DX-SHADOW3D (F7): the volumes in the lamps' map: { batch, host, mesh, geometry: the batch's vertices and indices,
    // drawn with an instance a tile in use (E-389, E-453) } a volumes' batch, and their program's options and state (made
    // on first use).
    this.volumeEntries = [];
    this.volumeProgram = null;
    this.volumeState = null;
    this.volumeCacheProgram = null;
    this.cache = createLampVolumeCache();
    this.cacheTarget = null;
    this.cacheColor = null;
    this.cacheDepth = null;
    this.cacheSlots = 0;
    this.cacheSize = 0;
    this.cachePerRow = 1;
    this.cacheCopy = null;
    this.volumesEpoch = 0;
    this.volumeScales = new Float64Array(2);
    // This frame's volumes' entries in order (_drawVolumes), and how many.
    this.volumeActive = [];
    this.volumeActiveCount = 0;
    /** N-196: the most floor px a casting lamp's tile spans round it this frame (E-593: its reach, or less; a double from
     * the start). */
    this.maxReach = 0.5;
    this.tilesPerRow = 1;
    // E-551: this frame's planned layout (_planLayout, in readTiles): the tiles, a half's side, the grid and the atlas's size.
    this.planLights = 0;
    this.planSize = 0;
    this.planPerRow = 1;
    this.planWidth = 0;
    this.planHeight = 0;
    // E-551: each tile's rect in the map (its floor half's corner x0, y0 and its side, texels), three floats a tile.
    this.tileRects = new Float32Array(0);
    // E-551: the packing's order scratch, the budget's scale this frame (the cache's halves hold only at one) and the map's
    // size as made.
    this.packOrder = new Int32Array(0);
    this.planScale = NaN;
    this.planCap = 64;
    this.mapWidth = 0;
    this.mapHeight = 0;
    this.lights = 0;
    // The frames in a row another layout than the map's has been asked for (LAMP_MAP_SETTLE_FRAMES).
    this.settleFrames = 0;
    // E-395: the lamps' map over keyed stamp rows (either backend): its two halves' meshes (DX-LAMPPANO: the ceiling's
    // with its own uniforms, uTileWorld.z 1) and host, and a strip a ring geometry.
    this.keyedMesh = null;
    this.keyedMeshCeil = null;
    this.keyedHost = null;
    this.keyedStrips = new Map();
    // The two halves' uniforms, which the cards' and the columns' programs share (made with the map's passes, _makePasses).
    this.uniforms = null;
    this.uniformsCeil = null;
    // The lamps' columns' grid, its indices and depth state (lampColumnGrid), which the columns pass draws.
    this.columnGrid = null;
    /** DX-LAMPPANO: the cards' strip (lampCardStrip): its vertices and indices. */
    this.stripBuffer = null;
    this.stripIndex = new Uint16Array(0);
    this.mapClear = false;
    this.mapDrew = false;
    // E-585: the map's depth in 16 bits (depth16unorm, no stencil) instead of Pixi's depth24plus-stencil8 (D24S8 on WebGL,
    // a 32-bit float with its stencil under Dawn on D3D), whose test and write were two fifths of the map's time on the
    // Radeon; and what the map made last has (a change makes it again). The depth runs from the floor (1) to the lamp's
    // height (0) as 1 / w does (lampClipZGlsl), so a 16-bit step ties caster points within E / 1040 px of height at the floor
    // (less nearer the lamp): there a texel keeps the first drawn rather than the higher, and a caster's base within that
    // step of the floor rounds to the cleared depth and is not drawn (its height, 128, shades no floor point). Off, the map is
    // main's: lampMapParity.mjs --switch depth16 --tolerance rounding compares the two in one frame.
    this.depth16 = true;
    this.mapDepth16 = false;
    // Each tile's lamp (floor point, height, reach) as RGBA32F, a texel a tile, and below it (row 1) its owner (E-389);
    // entity -> tile; last frame's lamps.
    // E-508: a third row, the volumes' draws' lists (lampVolumeCache.js).
    this.tileData = new Float32Array(4 * LAMP_TILE_ROWS);
    this.tileSource = null;
    this.tileIds = new Uint32Array(1);
    this.tileCount = 0;
    /**
     * LW-7: the stamp rows this frame's draw committed (the caster batch's ring geometry; null: none yet this frame) and the
     * batch's generation then, which a draw again after the sprites draws once the light slot is given back.
     */
    this.committedRows = null;
    this.committedGeneration = 0;
  }

  /**
   * DX-SHADOW3D (F7): this frame's lamps with a tile in the lamps' map, read before the light data is packed: the lighting
   * worker's stamp lights (this frame's light slot's stampLightIds, a stamp row's stampLightIdx counts them; the renderer's
   * _lightRead), each one's tile its index. The light pack tags their first row (_lampTileOf); the tiles' texture holds
   * each lamp's floor point, height and reach (lampShadowMap.js writeLampTile), which the map's programs read.
   */
  readTiles() {
    const slot = this.worker._lightRead;
    const ids = slot.stampLightIds;
    let n = Math.min(slot.header[LIGHT_HDR_STAMP_LIGHTS] | 0, ids.length);
    // OL-5: the lighting worker names the casting lamps in a frame with no stamp row too. They take tiles then only when volumes
    // are there to draw into them: every pixel of a lamp reads its tile, and an empty one is read for nothing.
    if (n > 0 && (slot.header[LIGHT_HDR_STAMP] | 0) <= 0 && !this.worker.shadowMaps._volumesCast()) n = 0;
    const entities = Transform.x ? Transform.x.length : 0;
    if (this.worker.lighting.lampTileOf.length !== entities) this.worker.lighting.lampTileOf = new Int16Array(entities).fill(-1);
    if (this.worker.lighting.lampFadeOf.length !== entities) this.worker.lighting.lampFadeOf = new Float32Array(entities).fill(1);
    const of = this.worker.lighting.lampTileOf;
    const fadeOf = this.worker.lighting.lampFadeOf;
    if (this.worker.lighting.lampSpanOf.length !== entities) this.worker.lighting.lampSpanOf = new Uint8Array(entities);
    const spanOf = this.worker.lighting.lampSpanOf;
    // N-212: the lighting worker's fades beside the ids (a slot without them: none fade).
    const fades = slot.stampLightFade.length >= n ? slot.stampLightFade : null;
    const last = this.tileIds;
    for (let i = 0; i < this.tileCount; i++) {
      const id = last[i];
      if (id < of.length) {
        of[id] = -1;
        fadeOf[id] = 1;
      }
    }
    const cap = Math.max(1, ids.length);
    if (this.tileIds.length < cap) this.tileIds = new Uint32Array(cap);
    if (this.tileData.length < cap * 4 * LAMP_TILE_ROWS) this.tileData = new Float32Array(cap * 4 * LAMP_TILE_ROWS);
    const data = this.tileData;
    // E-389: the texture's width; row 1 holds each tile's owner, row 2 the volumes' draws' lists (E-508).
    const width = data.length / (4 * LAMP_TILE_ROWS);
    const groundInvY = this.worker._groundInvScaleY || 1;
    // E-593: the view's centre and the floor px from it to its farthest corner, with what the light pass may read past it
    // (LIGHT_FOLLOW_MAX_PX, a camera that moved since the maps were drawn): a circle, so a turned camera changes nothing.
    const zoom = this.worker._renderZoom || 1;
    const halfW = this.worker.canvasWidth / (2 * zoom);
    const halfH = this.worker.canvasHeight / (2 * zoom);
    const viewX = this.worker._renderCameraX + halfW;
    const viewY = (this.worker._renderCameraY + halfH) * groundInvY;
    const margin = LIGHT_FOLLOW_MAX_PX / zoom;
    const farX = halfW + margin;
    const farY = (halfH + margin) * groundInvY;
    const viewFar = Math.sqrt(farX * farX + farY * farY);
    let maxReach = 0.5;
    const worldX = Transform.x;
    const worldY = Transform.y;
    const rotC = Transform.rotC;
    const rotS = Transform.rotS;
    const offsetX = LightEmitter.offsetX;
    const offsetY = LightEmitter.offsetY;
    // N-731: a lamp listed with the queue frame drawn stands where pre-render drew it, the centre the light pass gives its
    // pool (lighting.js packLightData): from its Transform, already logic's next step, every shadow it casts fell ahead of it.
    const poseFrame = this.worker._lightPoseFrame;
    const poseStamp = this.worker._lightQueueStamp;
    const drawnPose = this.worker._lightQueuePose;
    for (let t = 0; t < n; t++) {
      const id = ids[t];
      this.tileIds[t] = id;
      if (id < of.length) {
        of[id] = t;
        fadeOf[id] = fades !== null ? fades[t] : 1;
      }
      const ox = offsetX[id];
      const oy = offsetY[id];
      let px = worldX[id];
      let py = worldY[id];
      let pc = rotC[id];
      let ps = rotS[id];
      if (poseFrame > 0 && id < poseStamp.length && poseStamp[id] === poseFrame) {
        const d = id * 4;
        px = drawnPose[d];
        py = drawnPose[d + 1];
        pc = drawnPose[d + 2];
        ps = drawnPose[d + 3];
      }
      const x = px + ox * pc - oy * ps;
      const y = (py + ox * ps + oy * pc) * groundInvY;
      // DX-WORLD3D 1d: the source's height above the floor, its elevation over its entity's z.
      const elevation = LightEmitter.elevation[id] + Transform.z[id];
      // E-510: the tile spans how far its shadows reach: its shadowRange where that is under its radius (the light
      // data's fourth row carries the same, for the light pass).
      const radius = LightEmitter.radius[id];
      const shadowRange = LightEmitter.shadowRange[id];
      const reach = shadowRange > 0 && shadowRange < radius ? shadowRange : radius;
      // E-593: past the farthest floor in view nothing reads the tile, so it spans no more of the reach than that.
      let span = reach;
      if (id < spanOf.length) {
        const dx = x - viewX;
        const dy = y - viewY;
        const step = lampSpanStep(reach, Math.sqrt(dx * dx + dy * dy) + viewFar, spanOf[id]);
        spanOf[id] = step;
        span = lampSpan(reach, step);
      }
      writeLampTile(data, t, x, y, elevation, span);
      writeLampTileOwner(data, width, t, id);
      if (elevation > 0 && span > maxReach) maxReach = span;
    }
    this.maxReach = maxReach;
    // E-551: the layout planned before the light data is packed, so the rects the light pass reads from the tags
    // (lampRectCode) and the map's programs from row 1 are those of the map drawn later this frame (_ensureMap).
    if (this.tileRects.length < cap * 3) this.tileRects = new Float32Array(cap * 3);
    if (this.packOrder.length < cap) this.packOrder = new Int32Array(cap);
    this._planLayout(slot, n);
    const rects = this.tileRects;
    const lighting = this.worker.lighting;
    if (lighting.lampRectCodes.length < cap) lighting.lampRectCodes = new Float64Array(cap);
    const codes = lighting.lampRectCodes;
    for (let t = 0; t < n; t++) {
      const x0 = rects[t * 3];
      const y0 = rects[t * 3 + 1];
      const side = rects[t * 3 + 2];
      codes[t] = lampRectCode(x0, y0, side);
      writeLampTileOwner(data, width, t, this.tileIds[t], x0, y0, side);
    }
    const stale = Math.max(n, this.tileCount);
    data.fill(0, n * 4, stale * 4);
    for (let t = n; t < stale; t++) writeLampTileOwner(data, width, t, -1);
    this.tileCount = n;
    this._uploadTiles();
  }

  /**
   * DX-SHADOW3D (F7): the tiles' texture (a texel a tile: its lamp in row 0, its owner in row 1), made on first use,
   * written each frame.
   */
  _uploadTiles() {
    const width = Math.max(1, this.tileData.length / (4 * LAMP_TILE_ROWS));
    if (this.tileSource === null || this.tileSource.width !== width) {
      const old = this.tileSource;
      this.tileSource = rgba32FloatSource(this.tileData, width, LAMP_TILE_ROWS, this.worker._useWebGpu);
      // Never unloaded by Pixi's texture GC while the programs keep it bound.
      this.tileSource.autoGarbageCollect = false;
      // Every program that binds it moves to the new one before the old one is destroyed.
      this._pointTilePrograms();
      if (old) old.destroy();
    }
    this.worker.gpuRecording.uploadRgba32Float(this.tileSource, this.tileData, width, LAMP_TILE_ROWS, 'weed-lamp-tiles');
  }

  /**
   * DX-SHADOW3D (F7): every program that binds the tiles' lamps (uLampTiles) on the current source: the lamps' map's cards,
   * columns and lathes, and each volumes' layer's mesh.
   */
  _pointTilePrograms() {
    const source = this.tileSource;
    const columns = this.worker.shadowMaps ? this.worker.shadowMaps.lampMapKeyedColumns : null;
    const shaders = [
      this.keyedMesh && this.keyedMesh.shader,
      this.keyedMeshCeil && this.keyedMeshCeil.shader,
      columns && columns.shader,
      columns && columns.shaderCeil,
      this.worker.latheCasters && this.worker.latheCasters.lampShader,
    ];
    for (let i = 0; i < this.volumeEntries.length; i++) {
      shaders.push(this.volumeEntries[i].mesh.shader, this.volumeEntries[i].paintMesh.shader);
    }
    if (this.cacheCopy !== null) shaders.push(this.cacheCopy.mesh.shader);
    for (let i = 0; i < shaders.length; i++) {
      const shader = shaders[i];
      if (shader && shader.resources.uLampTiles !== source) shader.resources.uLampTiles = source;
    }
  }

  /**
   * DX-SHADOW3D (F7), E-551: this frame's lamps' map layout, an atlas of a square tile a stamp light (lampTileLayout), for
   * the most lights the queue's stamps can go to, at the fixed side or the largest one whose rows fit 4096 texels; planned
   * in readTiles, before the light data is packed (the decision _ensureMap made until E-551), and made by _ensureMap.
   * @param {object|null} slot this frame's light slot (its caps, the GPU queue's: the most stamp lights)
   * @param {number} count this frame's tiles
   */
  _planLayout(slot, count) {
    const most = Math.max(1, (slot && slot.caps && slot.caps.maxStampLights) | 0);
    let lights = most;
    let size = this.worker._lampTileSize;
    if (this.worker._lampTileAuto) {
      this._planPacked(count, most);
      return;
    }
    if (this.worker.lighting.lampMapRT !== null) {
      if (this.lights === lights && this.worker._lampTileSize === size) {
        this.settleFrames = 0;
      } else if (lights <= this.lights && ++this.settleFrames < LAMP_MAP_SETTLE_FRAMES) {
        // A map with room for this frame's lamps keeps its layout until another one has been asked for a while.
        lights = this.lights;
        size = this.worker._lampTileSize;
      } else {
        this.settleFrames = 0;
      }
    }
    let layout = lampTileLayout(lights, size, 4096);
    // A tile's rect rides in its lamp's tag with 8 bits a corner (lampRectCode): rows past 4096 texels would read other
    // tiles, so the side shrinks until every row fits.
    while (layout.height > 4096 && size > LAMP_RECT_UNIT) {
      size -= LAMP_RECT_UNIT;
      layout = lampTileLayout(lights, size, 4096);
    }
    if (size !== this.worker._lampTileSize) {
      console.warn(
        `WeedJS: lighting.lampShadowTile ${this.worker._lampTileSize} does not fit ${lights} lamps in a 4096 x 4096 map: their tiles take ${size} texels a side (a lower lighting.maxShadowCastingLights allows larger ones)`
      );
      // Kept at once, map made or not: the next frame starts from it.
      this.worker._lampTileSize = size;
    }
    this.planLights = lights;
    this.planSize = size;
    this.planPerRow = layout.perRow;
    this.planWidth = layout.width;
    this.planHeight = layout.height;
    lampGridRects(this.tileRects, count, layout.perRow, size);
  }

  /**
   * E-551, lampShadowTile 'auto': each tile at its own lamp's side (lampTileSide: its reach, the shadows' resolution;
   * DX-PIXELSHADOW: twice it with pixel-art lighting, so a lamp's shadow steps on the art's pixels), shelf-packed
   * (packLampTiles) into a map of at most 4096 a side and LAMP_MAP_MAX_TEXELS; when they do not fit, every side shrinks by
   * steps of 7/8. The map grows at once to what the tiles take and shrinks only after LAMP_MAP_SETTLE_FRAMES frames in a
   * row at under half its texels: a light that lives a few frames (a muzzle flash, a fire) does not make it again.
   * @param {number} count this frame's tiles
   * @param {number} most the most stamp lights
   */
  _planPacked(count, most) {
    let lights = 1;
    while (lights < count && lights < most) lights *= 2;
    if (lights > most) lights = most;
    const res = this.worker.shadowResolution * (this.worker._pixelArtLight ? 2 : 1);
    // E-551: no tile above the uniform rule's side (a wide lamp keeps what it had, a narrow one takes less).
    this.planCap = autoLampTileSize(this.maxReach, res, lights);
    let scale = 1;
    let largest = this._packAt(count, res, scale, 4096);
    while (largest > 64 && !(LAMP_PACK_SIZE[1] <= 4096 && LAMP_PACK_SIZE[0] * LAMP_PACK_SIZE[1] <= LAMP_MAP_MAX_TEXELS)) {
      scale *= 0.875;
      largest = this._packAt(count, res, scale, 4096);
    }
    let width = Math.min(4096, Math.max(256, Math.ceil(LAMP_PACK_SIZE[0] / 256) * 256));
    let height = Math.min(4096, Math.max(64, Math.ceil(LAMP_PACK_SIZE[1] / 64) * 64));
    if (this.worker.lighting.lampMapRT !== null) {
      const mapW = this.mapWidth;
      const mapH = this.mapHeight;
      if (mapW >= width && mapH >= height) {
        // Room enough: kept, and made smaller only after LAMP_MAP_SETTLE_FRAMES frames in a row at under half its texels.
        if (mapW * mapH <= 2 * width * height) {
          this.settleFrames = 0;
          width = mapW;
          height = mapH;
        } else if (++this.settleFrames < LAMP_MAP_SETTLE_FRAMES) {
          width = mapW;
          height = mapH;
        } else {
          this.settleFrames = 0;
        }
      } else {
        const w = Math.max(width, mapW);
        const h = Math.max(height, mapH);
        if (w * h <= LAMP_MAP_MAX_TEXELS) {
          // Not enough room, and within the budget what the tiles and the others take (a lamp that comes and goes, a muzzle
          // flash or a fire, grows the map at most once to it): made again at once.
          this.settleFrames = 0;
          width = w;
          height = h;
        } else if (++this.settleFrames < LAMP_MAP_SETTLE_FRAMES) {
          // Past the budget: this frame's tiles shrink into the map (coarser shadows) until the larger one has been asked
          // for a while.
          while (largest > 64 && !(LAMP_PACK_SIZE[0] <= mapW && LAMP_PACK_SIZE[1] <= mapH)) {
            scale *= 0.875;
            largest = this._packAt(count, res, scale, mapW);
          }
          if (LAMP_PACK_SIZE[0] <= mapW && LAMP_PACK_SIZE[1] <= mapH) {
            width = mapW;
            height = mapH;
          }
        } else {
          this.settleFrames = 0;
        }
      }
    }
    this.planSize = largest;
    // The cache's halves are drawn at each tile's side: a new scale makes every one of them again.
    if (scale !== this.planScale) {
      this.planScale = scale;
      this.volumesEpoch = (this.volumesEpoch + 1) | 0;
    }
    this.planLights = lights;
    this.planPerRow = 1;
    this.planWidth = width;
    this.planHeight = height;
  }

  /**
   * E-551: the tiles' sides at `scale` (lampTileSide: each one's reach, the tiles' texture's row 0 w) and their shelves
   * (packLampTiles) at most `maxWidth` wide, into tileRects; LAMP_PACK_SIZE says what they take. Returns the largest side.
   * @param {number} count
   * @param {number} res the shadows' resolution
   * @param {number} scale
   * @param {number} maxWidth
   */
  _packAt(count, res, scale, maxWidth) {
    const rects = this.tileRects;
    const data = this.tileData;
    const cap = this.planCap;
    let largest = LAMP_RECT_UNIT;
    for (let t = 0; t < count; t++) {
      const own = lampTileSide(data[t * 4 + 3], res, scale);
      const side = own < cap ? own : cap;
      rects[t * 3 + 2] = side;
      if (side > largest) largest = side;
    }
    packLampTiles(rects, count, this.packOrder, maxWidth);
    return largest;
  }

  /**
   * DX-SHADOW3D (F7): the lamps' map made to this frame's plan (_planLayout, readTiles), bound to the light pass with its
   * size (uLampAtlas.zw; E-551: each tile's rect rides in its lamp's tag and the tiles' texture). Made again only when the
   * plan changed.
   * @returns {boolean}
   */
  _ensureMap(slot) {
    if (this.planLights === 0) this._planLayout(slot, this.tileCount);
    const lights = this.planLights;
    const size = this.planSize;
    if (this.worker.lighting.lampMapRT !== null && this.mapWidth === this.planWidth && this.mapHeight === this.planHeight
      && this.mapDepth16 === this.depth16) {
      this.lights = lights;
      this.worker._lampTileSize = size;
      return true;
    }
    this.worker._lampTileSize = size;
    const layout = { perRow: this.planPerRow, width: this.planWidth, height: this.planHeight, size };
    // The light pass lets go of the old map before it goes (Pixi warns of a source destroyed while bound), and so does a
    // render view showing it (N-477, DBG-5: the next present binds the new one).
    const old = this.worker.lighting.lampMapRT;
    this.worker.lighting.lampMapRT = PIXI.RenderTexture.create({ width: layout.width, height: layout.height, scaleMode: 'nearest' });
    const bound = this.worker.lighting.lightingShader?.resources;
    if (bound) bound.uLampMap = this.worker.lighting.lampMapRT.source;
    if (old) {
      this.worker._unbindRenderView();
      old.destroy(true);
    }
    // DX-GBUF: its programs keep the highest caster point by a depth test, as the sun's. E-585: in 16 bits (depth16).
    if (this.depth16) this.worker._ensureTargetDepth16(this.worker.lighting.lampMapRT);
    else this.worker._ensureTargetDepth(this.worker.lighting.lampMapRT);
    this.mapDepth16 = this.depth16;
    this.lights = lights;
    this.tilesPerRow = layout.perRow;
    this.mapWidth = layout.width;
    this.mapHeight = layout.height;
    const a = this.worker.lighting.lampAtlas;
    a[0] = layout.perRow;
    a[1] = layout.size;
    a[2] = layout.width;
    a[3] = layout.height;
    this.mapClear = false;
    return true;
  }

  /**
   * E-395: the lamps' map's program over keyed stamp rows (lampMapVertex over spriteIndexedVertex's keyed stamp rows), or
   * null when its sources did not load. E-411: the worker also makes it at start (_makeFirstUsePrograms), where it links
   * ahead with the others (E-475); GlProgram.from keeps one a source, so the meshes made on first use take that one. Made on
   * first use only, it linked after the first frame: 100 ms of the start's frames in Predator light3d.
   */
  keyedProgram() {
    const shaders = this.worker._engineShaders;
    if (this.worker._useWebGpu) {
      if (!shaders?.shadowWgsl) return null;
      const source = lampMapWgsl(spriteIndexedWgsl(shaders.shadowWgsl, { shadow: true, casterRows: true, light: true }));
      return { gpuProgram: sunShadowGpuProgram(GpuProgram, mapTexelIds(source), 'mainFragLamp', 'lamp-map-keyed', { lampTiles: true, statics: true }) };
    }
    if (!shaders?.shadowVert || !shaders?.sunMapFrag) return null;
    const vertex = lampMapVertex(spriteIndexedVertex(shaders.shadowVert, { shadow: true, casterRows: true, light: true }));
    return { glProgram: glProgramFrom(PIXI.GlProgram, vertex, mapTexelIds(lampMapFragment(shaders.sunMapFrag)), 'lamp-map-keyed') };
  }

  /**
   * DX-SHADOW3D (F7): the lamps' map's programs' uniforms, a group a half (DX-LAMPPANO), the cards' strip and the columns'
   * grid, made on the map's first draw. DX-ONEPATH: the programs over full stamp rows they were made with went, with those
   * rows (4b).
   */
  _makePasses() {
    const lampUniforms = () => new UniformGroup({
      uTileWorld: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSun: { value: new Float32Array(4), type: 'vec4<f32>' },
      uLight: { value: new Float32Array(4), type: 'vec4<f32>' },
      uCam: { value: new Float32Array(4), type: 'vec4<f32>' },
      uPointScale: { value: 0, type: 'f32' },
      uGroundInvScaleY: { value: 1, type: 'f32' },
      uSunK: { value: new Float32Array(4), type: 'vec4<f32>' },
      uSunPerp: { value: new Float32Array(4), type: 'vec4<f32>' },
    });
    this.uniforms = lampUniforms();
    this.uniformsCeil = lampUniforms();
    // DX-LAMPPANO: the cards on a strip of three rows (lampCardStrip) over the stamp rows' instance attributes.
    const strip = lampCardStrip();
    this.stripBuffer = new Buffer({ data: strip.vertices, usage: BufferUsage.VERTEX, label: 'lamp-card-strip' });
    this.stripIndex = strip.indices;
    this.columnGrid = {
      grid: new Buffer({ data: lampColumnGrid(LAMP_MAP_COLUMNS), usage: BufferUsage.VERTEX }),
      index: lampColumnIndex(LAMP_MAP_COLUMNS),
      state: mapDepthState(),
    };
  }

  /**
   * DX-SHADOW3D (F7), E-395: this frame's keyed stamp rows drawn into the lamps' map: each caster's card in its lamp's
   * tile (a depth test keeps the highest point landing at each texel), their light's z the tile + 1
   * (KeyedCasterRows.commit), the cards' strip over the caster rows' ring geometry (one a ring slot, made once), the
   * two halves' keyed programs (lampMapVertex over spriteIndexedVertex's keyed stamp rows), the rows that cast columns
   * towards their lamp, then the volumes. A frame without keyed rows has no stamp row (the lighting worker sends none until Pixi's
   * maps registered them: DX-ONEPATH 4b). `slot`: this frame's light slot (LW-3). LW-7: `again`, drawn a second time this
   * frame after the sprites (the tiles planned again for the camera now): the rows the first draw committed, their columns
   * and lathes picked again from the caster batch's rows (the stamps', committed last).
   * @returns {boolean} whether it drew
   */
  draw(slot, stampN, keyedRows = false, pieceRows = false, again = false) {
    const shaders = this.worker._engineShaders;
    if (!(this.worker._useWebGpu ? shaders?.shadowWgsl : shaders?.shadowVert && shaders?.sunMapFrag)) return false;
    if (!keyedRows || !slot.stampLightIdx || !this._ensureMap(slot)) return false;
    if (this.tileSource === null) this._uploadTiles();
    if (this.uniforms === null) this._makePasses();
    const entities = this.worker.entitiesBatch;
    const casters = this.worker.gpuCasterBatch;
    if (!entities || !entities.keyed || !casters) return false;
    if (this.keyedMesh === null) {
      const program = this.keyedProgram();
      if (program === null) return false;
      const r = casters.resources;
      const keyedShader = (uniforms) => entities.makeKeyedRowsShader(program, {
        uTexture: r.uTexture,
        uSampler: r.uSampler,
        uTexLut: r.uTexLut,
        uLampTiles: this.tileSource,
        uniforms,
      });
      const shader = keyedShader(this.uniforms);
      const shaderCeil = keyedShader(this.uniformsCeil);
      if (shader === null || shaderCeil === null) return false;
      const state = mapDepthState();
      const geometry = this._keyedStripFor(casters.geometry(true));
      this.keyedMesh = new PIXI.Mesh({ geometry, shader, state, label: 'lamp-map-keyed' });
      this.keyedMeshCeil = new PIXI.Mesh({ geometry, shader: shaderCeil, state, label: 'lamp-map-keyed-ceiling' });
      // A depth test keeps the highest caster point and its entity; a mesh's blend mode holds only as a child (the sun
      // map's host says why). Both halves in one render: they write apart.
      this.keyedMesh.blendMode = 'none';
      this.keyedMeshCeil.blendMode = 'none';
      this.keyedHost = new PIXI.Container();
      this.keyedHost.addChild(this.keyedMesh);
      this.keyedHost.addChild(this.keyedMeshCeil);
    }
    // DX-GPUANIM phase 6 step 7: piece roots' rows expanded into their layers' (pieceRows).
    let rows = null;
    if (!again) {
      rows = casters.commit(slot.stamp, stampN, GPU_KEYED_STAMP_FLOATS, slot.stampLightIdx, pieceRows);
      this.committedRows = rows;
      this.committedGeneration = casters.generation;
    } else if (casters.generation === this.committedGeneration) {
      rows = this.committedRows;
    }
    if (rows === null) return false;
    const keep = rows.instanceCount | 0;
    const strip = this._keyedStripFor(rows);
    strip.instanceCount = rows.instanceCount;
    this.keyedMesh.geometry = strip;
    this.keyedMeshCeil.geometry = strip;
    for (let half = 0; half < 2; half++) {
      const group = half === 0 ? this.uniforms : this.uniformsCeil;
      const u = group.uniforms;
      u.uTileWorld[0] = this.tilesPerRow;
      u.uTileWorld[1] = this.worker._lampTileSize;
      u.uTileWorld[2] = half;
      u.uSunK[3] = this.worker._heightScaleY > 0 ? this.worker._heightScaleY : 1;
      u.uGroundInvScaleY = this.worker._groundInvScaleY || 1;
      group.update();
    }
    const rtOpts = this.worker._rtRenderOpts;
    rtOpts.container = this.keyedHost;
    rtOpts.target = this.worker.lighting.lampMapRT;
    rtOpts.clear = true;
    rtOpts.clearColor = this.worker._clearTransparent;
    this.worker._submitRender(rtOpts);
    this.worker._gpuPassesThisFrame++;
    // E-379: the keyed rows that cast columns towards their lamp, as their own instances.
    const lampColumns = this.worker.assets.atlasMapsSource !== null ? this.worker.shadowMaps._keyedColumnsHost(keep, this.worker.shadowMaps._keyedColumnsFor('lamp', casters), 1) : null;
    if (lampColumns !== null) {
      rtOpts.container = lampColumns;
      rtOpts.clear = false;
      this.worker._submitRender(rtOpts);
      this.worker._gpuPassesThisFrame++;
    }
    // DX-LATHE: the stamp rows whose record says LATHE, into the tiles' floor half (latheCasters.js).
    const lampLathes = this.worker.latheCasters.host(1, keep);
    if (lampLathes !== null) {
      rtOpts.container = lampLathes;
      rtOpts.clear = false;
      this.worker._submitRender(rtOpts);
      this.worker._gpuPassesThisFrame++;
    }
    this._drawVolumes(rtOpts);
    this.mapClear = false;
    return true;
  }

  /** E-395: the lamps' cards' strip (lampCardStrip) over a keyed stamp rows' ring geometry, made once for each. */
  _keyedStripFor(rows) {
    let strip = this.keyedStrips.get(rows);
    if (strip === undefined) {
      const attributes = { aQuad: { buffer: this.stripBuffer, format: 'float32x2', stride: 8, offset: 0 } };
      for (const [name, a] of Object.entries(rows.attributes)) {
        if (name === 'aQuad') continue;
        attributes[name] = { buffer: a.buffer, format: a.format, stride: a.stride, offset: a.offset, instance: true };
      }
      strip = new PIXI.Geometry({ attributes, indexBuffer: this.stripIndex });
      this.keyedStrips.set(rows, strip);
    }
    return strip;
  }

  /**
   * OL-5: the lamps' map in a frame whose lamps have tiles and no stamp row: cleared, and the volumes drawn into it as
   * draw draws them after its cards. Without it a street of houses with nobody near its lamps cast no lamp
   * shadow at all: the map was drawn only in a frame with a sprite caster in some lamp's reach.
   * @returns {boolean} whether it drew
   */
  drawVolumes(slot) {
    if (!this.worker.shadowMaps._volumesCast() || !this._ensureMap(slot)) return false;
    if (this.tileSource === null) this._uploadTiles();
    const rtOpts = this.worker._rtRenderOpts;
    rtOpts.container = this.worker._rtEmptyContainer;
    rtOpts.target = this.worker.lighting.lampMapRT;
    rtOpts.clear = true;
    rtOpts.clearColor = this.worker._clearTransparent;
    this.worker._submitRender(rtOpts);
    this.worker._gpuPassesThisFrame++;
    this._drawVolumes(rtOpts);
    this.mapClear = false;
    return true;
  }

  /**
   * DX-SHADOW3D (F7): each sun-projected volumes' layer drawn into the lamps' map, every tile in use in one draw (E-389):
   * the batch's vertices and indices with an instance a tile (E-453; volumeShadowMap.js volumeLampVertex /
   * volumeLampWgsl), each vertex landing on the floor along its tile's lamp's ray (the tiles' texture holds the lamps and
   * their owners), its height out, the highest kept by the depth test. A mesh past an edge of a tile is left out in its
   * vertices, and one of the tile's lamp's own entity. Last frame's records, as the sun map's volumes. A mesh a tile drew
   * the same: about 47 draws and as many uniform syncs a frame in Predator ?light3d=1.
   *
   * E-508: a lamp still for a few frames, under volumes that held too, is drawn into the cache
   * once (_paintCache) and copied into its tile each frame (_copyCache), after the cards and the columns as the
   * volumes were; the others draw as before. The draws take their tiles from lists in the tiles' texture's row 2
   * (lampVolumeCache.js), written here, after the map's layout is this frame's, and sent again.
   */
  _drawVolumes(rtOpts) {
    const shaders = this.worker._engineShaders;
    const tiles = this.tileCount | 0;
    if (tiles <= 0 || this.tileSource === null) return;
    if (!(this.worker._useWebGpu ? shaders?.meshUvFill : shaders?.meshUvFillVert)) return;
    VOLUME_LAMP_SCALES[0] = 1 / (this.worker._heightScaleY > 0 ? this.worker._heightScaleY : 1);
    VOLUME_LAMP_SCALES[1] = this.worker._groundInvScaleY || 1;
    // This frame's volumes' layers, in order; E-508: whether they, their records or their scales moved (the epoch).
    const active = this.volumeActive;
    let count = 0;
    let indices = 0;
    let moved = false;
    for (let i = 0; i < this.worker.customLayers.list.length; i++) {
      const cl = this.worker.customLayers.list[i];
      const batch = cl.sunProjected ? cl.uvFillBatch : null;
      // instanceCount 1: the batch has triangles (MeshUvFillBatch.upload).
      if (batch === null || (batch.geometry.instanceCount | 0) <= 0) continue;
      let entry = null;
      for (let k = 0; k < this.volumeEntries.length; k++) {
        if (this.volumeEntries[k].batch === batch) entry = this.volumeEntries[k];
      }
      if (entry === null) {
        entry = this._volumeEntry(batch);
        this.volumeEntries.push(entry);
      }
      if (count >= active.length) active.push(entry);
      if (active[count] !== entry) {
        active[count] = entry;
        moved = true;
      }
      count++;
      indices += batch.indexCount;
      if (entry.version !== batch.version) {
        entry.version = batch.version;
        moved = true;
      }
    }
    if (count !== this.volumeActiveCount) {
      this.volumeActiveCount = count;
      moved = true;
    }
    if (count === 0) return;
    const scales = this.volumeScales;
    if (scales[0] !== VOLUME_LAMP_SCALES[0] || scales[1] !== VOLUME_LAMP_SCALES[1]) {
      scales[0] = VOLUME_LAMP_SCALES[0];
      scales[1] = VOLUME_LAMP_SCALES[1];
      moved = true;
    }
    if (moved) this.volumesEpoch = (this.volumesEpoch + 1) | 0;
    const data = this.tileData;
    const width = data.length / (4 * LAMP_TILE_ROWS);
    let direct = tiles;
    let cached = 0;
    let paint = false;
    // E-508: only volumes heavy enough for their lamps' tiles (lampCachePays): a copy writes every texel of the half.
    const pays = lampCachePays(indices, this.worker._lampTileSize);
    if (this.worker._lampCacheOn && pays && this._ensureCache(this.lights | 0, this.worker._lampTileSize)) {
      const plan = planLampVolumeCache(
        this.cache, this.tileIds, data, width, tiles, this.tileRects, this.cacheSlots, this.cachePerRow, this.cacheSize,
        this.volumesEpoch,
      );
      direct = plan.direct;
      cached = plan.cached;
      paint = plan.paint;
    } else {
      writeDirectLampList(data, width, tiles, this.tileRects);
    }
    this._uploadTiles();
    rtOpts.clear = false;
    if (direct > 0) {
      for (let k = 0; k < count; k++) {
        const entry = active[k];
        this._drawVolumeMesh(entry.batch, entry.mesh, entry.host, entry.geometry, direct, 0, rtOpts);
      }
    }
    if (paint) this._paintCache(active, count, cached, direct, rtOpts);
    if (cached > 0) this._copyCache(cached, direct, rtOpts);
  }

  /** One volumes' mesh into the target in rtOpts: `instances` entries of the draws' list from `listStart`. */
  _drawVolumeMesh(batch, mesh, host, geometry, instances, listStart, rtOpts) {
    geometry.instanceCount = instances;
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    this.worker.shadowMaps._syncVolumeResources(mesh.shader, batch);
    const group = mesh.shader.resources.sunShadow;
    const u = group.uniforms;
    if (writeVolumeLampTerms(u.uSunShadow, u.uLampVolume, listStart, this.tilesPerRow, this.worker._lampTileSize, VOLUME_LAMP_SCALES)) {
      group.update();
    }
    rtOpts.container = host;
    this.worker._submitRender(rtOpts);
    this.worker._gpuPassesThisFrame++;
  }

  /**
   * E-508: the cache painted again, whole: each volumes' layer drawn for the `cached` lamps of the list (from
   * `listStart`), each into its slot, the texel and its depth's bits (VOLUME_LAMP_CACHE_FRAGMENT), the first clearing it.
   */
  _paintCache(active, count, cached, listStart, rtOpts) {
    const map = rtOpts.target;
    rtOpts.target = this.cacheTarget;
    for (let k = 0; k < count; k++) {
      const entry = active[k];
      rtOpts.clear = k === 0;
      this._drawVolumeMesh(entry.batch, entry.paintMesh, entry.paintHost, entry.paintGeometry, cached, listStart, rtOpts);
    }
    rtOpts.clear = false;
    rtOpts.target = map;
  }

  /**
   * E-508: the cached lamps' slots copied into their tiles (`cached` entries of the list from `listStart`), each texel a
   * volume drew with the depth it drew at, so the map's depth test keeps what drawing the volumes there would have.
   */
  _copyCache(cached, listStart, rtOpts) {
    const copy = this._cacheCopyMesh();
    copy.geometry.instanceCount = cached;
    const v = copy.group.uniforms.uLampVolume;
    if (v[0] !== listStart || v[1] !== this.tilesPerRow || v[2] !== this.worker._lampTileSize) {
      v[0] = listStart;
      v[1] = this.tilesPerRow;
      v[2] = this.worker._lampTileSize;
      v[3] = 0;
      copy.group.update();
    }
    rtOpts.container = copy.host;
    this.worker._submitRender(rtOpts);
    this.worker._gpuPassesThisFrame++;
  }

  /**
   * E-508: the cache's target, `slots` floor halves of `size` texels (lampCacheLayout), two colours (the texels, their
   * depths' bits) and a depth buffer; made again when the slots or their size change (the epoch moves: nothing in it
   * holds). False where it cannot be made (no RenderTarget class: the volumes then draw directly).
   */
  _ensureCache(slots, size) {
    // E-551: slots of at least the largest tile's side (each tile's half is drawn at its own side in its slot's corner):
    // a cache with larger ones keeps them.
    if (this.cacheTarget !== null && this.cacheSlots === slots && this.cacheSize >= size) return true;
    const RenderTargetClass = this.worker.pixiApp?.renderer?.view?.renderTarget?.constructor;
    if (slots <= 0 || typeof RenderTargetClass !== 'function') return false;
    const layout = lampCacheLayout(slots, size, 4096);
    const opts = { width: layout.width, height: layout.height, scaleMode: 'nearest' };
    const color = PIXI.RenderTexture.create(opts);
    const depth = PIXI.RenderTexture.create(opts);
    const target = new RenderTargetClass({ colorTextures: [color, depth], label: 'weed-lamp-volume-cache' });
    if (typeof target.ensureDepthStencilTexture !== 'function') {
      color.destroy(true);
      depth.destroy(true);
      this.worker._lampCacheOn = false;
      return false;
    }
    target.ensureDepthStencilTexture();
    const oldColor = this.cacheColor;
    const oldDepth = this.cacheDepth;
    this._releaseCacheTarget();
    this.cacheTarget = target;
    this.cacheColor = color;
    this.cacheDepth = depth;
    // The copy lets go of the old textures before they go (Pixi warns of a source destroyed while bound).
    if (this.cacheCopy !== null) {
      const res = this.cacheCopy.mesh.shader.resources;
      res.uCacheColor = color.source;
      res.uCacheDepth = depth.source;
    }
    if (oldColor) oldColor.destroy(true);
    if (oldDepth) oldDepth.destroy(true);
    this.cacheSlots = slots;
    this.cacheSize = size;
    this.cachePerRow = layout.perRow;
    this.volumesEpoch = (this.volumesEpoch + 1) | 0;
    return true;
  }

  /** E-508: the cache's target's GPU side, through the render target system's records (_releaseGbufTarget says why). */
  _releaseCacheTarget() {
    const target = this.cacheTarget;
    if (target === null) return;
    this.cacheTarget = null;
    const system = this.worker.pixiApp?.renderer?.renderTarget;
    const gpuTargets = system ? system._gpuRenderTargetHash : null;
    const gpu = gpuTargets ? gpuTargets[target.uid] : null;
    if (gpu && system.adaptor && typeof system.adaptor.destroyGpuRenderTarget === 'function') {
      gpuTargets[target.uid] = null;
      system.adaptor.destroyGpuRenderTarget(gpu);
    }
    if (system && system._renderSurfaceToRenderTargetHash) system._renderSurfaceToRenderTargetHash.delete(target);
    if (typeof target.destroy === 'function') target.destroy();
  }

  /** E-508: the cache's copy's program as a Shader's options (volumeShadowMap.js LAMP_CACHE_COPY_*). */
  cacheCopyProgram() {
    if (this.worker._useWebGpu) return { gpuProgram: lampCacheCopyGpuProgram(GpuProgram, 'lamp-map-volume-copy') };
    return {
      glProgram: PIXI.GlProgram.from({
        vertex: LAMP_CACHE_COPY_VERTEX,
        fragment: LAMP_CACHE_COPY_FRAGMENT,
        name: 'lamp-map-volume-copy',
      }),
    };
  }

  /**
   * E-508: the copy's mesh (made once): a quad an instance (a cached lamp), its program (volumeShadowMap.js
   * LAMP_CACHE_COPY_*), the tiles' texture, the cache's two colours and its terms (lampCopy: uLampVolume), the depth test
   * and write of the map's other draws.
   */
  _cacheCopyMesh() {
    if (this.cacheCopy !== null) return this.cacheCopy;
    const program = this.cacheCopyProgram();
    const quad = new Buffer({ data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), usage: BufferUsage.VERTEX, label: 'lamp-cache-quad' });
    const geometry = new PIXI.Geometry({
      attributes: { aPosition: { buffer: quad, format: 'float32x2', stride: 8, offset: 0 } },
      indexBuffer: new Uint16Array([0, 1, 2, 0, 2, 3]),
    });
    geometry.instanceCount = 0;
    const shader = new PIXI.Shader({
      ...program,
      resources: {
        uLampTiles: this.tileSource,
        uCacheColor: this.cacheColor.source,
        uCacheDepth: this.cacheDepth.source,
        lampCopy: { uLampVolume: { value: new Float32Array(4), type: 'vec4<f32>' } },
      },
    });
    const mesh = new PIXI.Mesh({ geometry, shader, state: mapDepthState(), label: 'lamp-map-volume-copy' });
    mesh.blendMode = 'none';
    const host = new PIXI.Container();
    host.addChild(mesh);
    this.cacheCopy = { mesh, host, geometry, group: shader.resources.lampCopy };
    return this.cacheCopy;
  }

  /**
   * E-389, E-453: the lamps' map volumes' geometry: the batch's vertex attributes and its index buffer (the same buffers:
   * what the batch's last upload sent), drawn with an instance an entry of the draw's list (E-508). Two a batch, the
   * direct draw's and the cache's paint's: the frame sets each one's instanceCount.
   */
  _volumeGeometry(batch) {
    const attributes = {};
    for (const [name, a] of Object.entries(batch.geometry.attributes)) {
      attributes[name] = { buffer: a.buffer, format: a.format, stride: a.stride, offset: a.offset };
    }
    const geometry = new PIXI.Geometry({ attributes, indexBuffer: batch.indexBuffer });
    geometry.instanceCount = 0;
    return geometry;
  }

  /**
   * DX-SHADOW3D (F7): a volumes' batch's entry in the lamps' map: one mesh, its own terms (sunShadow: uSunShadow, then
   * uLampVolume, the WGSL struct's order), in its own host, over its geometry (_volumeGeometry). E-508: and its twin
   * for the cache's paint (its program writes two colours), and the batch's version the cache last saw.
   */
  _volumeEntry(batch) {
    const host = new PIXI.Container();
    const geometry = this._volumeGeometry(batch);
    const paintHost = new PIXI.Container();
    const paintGeometry = this._volumeGeometry(batch);
    return {
      batch,
      host,
      mesh: this._volumeMesh(batch, host, geometry, false),
      geometry,
      paintHost,
      paintMesh: this._volumeMesh(batch, paintHost, paintGeometry, true),
      paintGeometry,
      version: -1,
    };
  }

  /**
   * DX-SHADOW3D (F7): the mesh over a volumes' batch in the lamps' map, with its terms, in `host`; E-508: `cache`, the
   * cache's paint's (two colours). The programs and state are made once.
   */
  _volumeMesh(batch, host, geometry, cache) {
    this.makeVolumePrograms();
    const r = batch.shader.resources;
    const shader = new PIXI.Shader({
      ...(cache ? this.volumeCacheProgram : this.volumeProgram),
      resources: {
        uTexture: r.uTexture,
        uSampler: r.uSampler,
        uTexLut: r.uTexLut,
        uPoseTable: r.uPoseTable,
        uLampTiles: this.tileSource,
        // No tile in use until the frame writes this mesh's terms (writeVolumeLampTerms).
        sunShadow: {
          uSunShadow: { value: new Float32Array(4), type: 'vec4<f32>' },
          uLampVolume: { value: new Float32Array(4), type: 'vec4<f32>' },
        },
      },
    });
    const label = cache ? 'lamp-map-volume-cache' : 'lamp-map-volumes';
    const mesh = new PIXI.Mesh({ geometry, shader, state: this.volumeState, label });
    // A depth test keeps the highest point and its entity; a mesh's blend mode holds only as a child (the sun map's host
    // says why).
    mesh.blendMode = 'none';
    host.addChild(mesh);
    return mesh;
  }

  /** DX-SHADOW3D (F7), E-508: the lamps' map volumes' programs (direct, and the cache's paint) and their state, made once. */
  makeVolumePrograms() {
    if (this.volumeProgram === null) {
      const shaders = this.worker._engineShaders;
      this.volumeProgram = this.worker._useWebGpu
        ? {
            gpuProgram: volumeMapGpuProgram(GpuProgram, mapTexelIds(volumeLampWgsl(shaders.meshUvFill)), 'mainFragLamp', 'lamp-map-volumes', {
              lampTiles: true,
            }),
          }
        : {
            glProgram: PIXI.GlProgram.from({
              vertex: volumeLampVertex(shaders.meshUvFillVert),
              fragment: mapTexelIds(VOLUME_LAMP_FRAGMENT),
              name: 'lamp-map-volumes',
            }),
          };
      this.volumeCacheProgram = this.worker._useWebGpu
        ? {
            gpuProgram: volumeMapGpuProgram(GpuProgram, mapTexelIds(volumeLampWgsl(shaders.meshUvFill)), 'mainFragLampCache', 'lamp-map-volume-cache', {
              lampTiles: true,
            }),
          }
        : {
            glProgram: PIXI.GlProgram.from({
              vertex: volumeLampVertex(shaders.meshUvFillVert),
              fragment: mapTexelIds(VOLUME_LAMP_CACHE_FRAGMENT),
              name: 'lamp-map-volume-cache',
            }),
          };
      this.volumeState = mapDepthState();
    }
  }

  /** DX-SHADOW3D (F7): a frame with no stamp rows clears the lamps' map (once). */
  clearIfEmpty() {
    if (!this.worker.lighting.lampMapRT || this.mapClear === true) return;
    const rtOpts = this.worker._rtRenderOpts;
    rtOpts.container = this.worker._rtEmptyContainer;
    rtOpts.target = this.worker.lighting.lampMapRT;
    rtOpts.clear = true;
    rtOpts.clearColor = this.worker._clearTransparent;
    this.worker._submitRender(rtOpts);
    this.mapClear = true;
  }
}

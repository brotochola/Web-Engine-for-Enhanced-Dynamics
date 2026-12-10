/**
 * N-256 PW-1: the renderer's assets, moved out of pixiWorker.js as they were. The textures the init message brings (the
 * atlas's pictures and its twin page, posted earlier (SST-19), and the tilesets), and the tables made from the atlas's own
 * (src/core/atlas/atlasTables.js): the texture lookup (per textureId UV, trim and orig, folded past TEX_LUT_MAX_ROWS), the
 * renders' footprints, the maps table (E-496) and the GPU particles' animation lookup, uploaded together.
 *
 * The worker owns the batches and programs these are bound to: rebuildTextureLut builds the tables, and the worker's
 * rebuildInstancedTextureLut points its batches at them. Until the renderer's other subsystems move (N-256), what this
 * class reads of the worker (its renderer, backend and config, the programs the footprints and the maps table are
 * bound to) goes through `this.worker`.
 */

import { GpuParticles } from '../../core/gpuParticles.js';
import { SpriteSheetRegistry } from '../../core/spriteSheetRegistry.js';
import { textureIdStarts } from '../../core/atlas/textureMetadata.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { loadMark } from '../../util/loadMarks.js';
import { ImageSource, Rectangle, Texture, TextureSource } from '../../vendor/pixi.min.js';
import { FOOTPRINT_TEXELS } from '../frameBase.js';
import { LATHE_PROFILE_FLOATS, latheProfileLayout } from '../latheProfile.js';
import { packAnimStartLookup } from '../gpuParticleBatch.js';
import { TEX_LUT_FLOATS, TEX_LUT_RGBA_WIDTH, buildTextureLut, lutFlagTexels, packTextureLutRgba, textureLutLayout } from '../instancedSpriteBatch.js';
import { LIGHTING_DEFAULTS } from '../../util/configDefaults.js';
import { packMapsTable } from '../mapsTable.js';
import { setTwinFormat } from '../twinTexel.js';
import { twinLevelsSource } from '../twinLevels.js';
import { atlasPagesSource, whiteAtlasSource } from '../atlasPages.js';
import { writeRgba32Float } from '../webgpu/pinGpuTexture.js';

// The Pixi classes the moved bodies name as PIXI.X, as pixiWorker.js's namespace does.
const PIXI = Object.freeze({ ImageSource, Rectangle, Texture, TextureSource });

/** The atlas, the textures and their tables, for one renderer worker. */
export class PixiAssets {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, backend, config and batches) */
  constructor(worker) {
    this.worker = worker;
    this.texLut = null;
    this.texLutCount = 0;
    this.texLutSource = null;
    this.texLutRgba = null;
    // N-111: the LUT texture's size (textureLutLayout), folded past TEX_LUT_MAX_ROWS textureIds.
    this.texLutWidth = TEX_LUT_RGBA_WIDTH;
    this.texLutHeight = 1;
    this.texLutNeedsGpuUpload = false;
    // DX-SHADOW3D: the renders' footprints (frameBase.js writeFootprintRow), a row each, uploaded with the LUT; a row
    // of nothing (count 0) when no frame has one, so the column programs always have the texture.
    this.footSource = null;
    this.footRgba = new Float32Array(0);
    this.footRows = 1;
    // DX-LATHE: the frames' lathe profiles (latheProfile.js), a row a textureId up to the last frame with one, uploaded with
    // the LUT; one empty row before the atlas or with none, so the lathe programs always have the texture.
    this.latheSource = null;
    this.latheRgba = new Float32Array(0);
    this.latheWidth = 1;
    this.latheHeight = 1;
    // E-496: the maps table (src/render/mapsTable.js), each frame's window in the twin page and its marks, a texel a
    // textureId, uploaded with the LUT; a texel of nothing before the atlas, so its readers always have the texture.
    this.mapsTableSource = null;
    this.mapsTableRgba = new Float32Array(0);
    this.mapsTableWidth = 1;
    this.mapsTableHeight = 1;
    // E-500: whether some frame of the table has heights (MAPS_HEIGHTS); none: the entities' opaque pass is one program.
    this.mapsTableHeights = false;
    // GPU particle layers (LAYER_KIND.GPU_PARTICLES): animation index -> atlas lookup id, as RGBA32F (red).
    this.gpuAnimStartSource = null;
    this.gpuAnimStartRgba = new Float32Array(0);
    this.gpuAnimStartWidth = 0;
    this.gpuAnimStartHeight = 0;
    /** @type {import('../../core/atlas/atlasTables.js').AtlasTables | null} the atlas, once loadAtlas has it */
    this.atlas = null;
    /** Its pages' source (atlasPages.js), null until then. */
    this.atlasSource = null;
    this.tilemaps = {}; // Store PIXI tileset textures by tilemap name (tile data comes from TileMap SAB)
    /**
     * DX-FLOORNORMALS: the tiling and static layers' floor pictures, by layer name (loadFloorPictures): the texture their
     * maps are twins of, its normal page's source (null: the maps did not load, the layer is left out) and whether it
     * repeats.
     * @type {Record<string, { texture: string, source: object|null, wrap: boolean }>}
     */
    this.floorPictures = {};
    // The atlas's frames copied for Pixi's own sprites, by name (standaloneTexture).
    this.standaloneTextures = new Map();
    /** By animation: its first textureId and its frames. */
    this.animationFrameStart = null;
    this.animationFrameCount = null;
    /** By texture id (an animation, then each single frame): its first textureId (textureMetadata.js textureIdStarts). */
    this.textureIdStart = new Int32Array(0);
    this.atlasUnshaded = false;
    this.atlasMapsSource = null; // DX-MAPS: the atlas's twin page (src/render/spriteMaps.js), when a sheet has maps
    /**
     * SST-19: the atlas's pictures the page posted before the init ('atlasBitmaps'), their sources made and uploaded once the
     * renderer is booted; null until then, and after loadAtlas took them.
     * @type {{ imageBitmaps: ImageBitmap[], mapsBitmap: ImageBitmap | null, source: object | null, mapsSource: object | null } | null}
     */
    this.earlyAtlas = null;
  }

  /**
   * The atlas of the registry (SpriteSheetRegistry.atlas), its pictures and the tables made from it.
   * @param {{ imageBitmaps: ImageBitmap[] | null, mapsBitmap: ImageBitmap | null }} pictures null ones: posted before (SST-19)
   */
  loadAtlas(pictures) {
    const { atlas } = SpriteSheetRegistry;
    const early = this.earlyAtlas;
    this.earlyAtlas = null;
    if (atlas === null || (early === null && !pictures?.imageBitmaps)) return;
    this.atlas = atlas;
    this.atlasSource = early?.source ?? this._atlasSourceOf(early?.imageBitmaps ?? pictures.imageBitmaps);
    // DX-UNSHADED: a sheet of the atlas is unshaded.
    this.atlasUnshaded = atlas.unshaded;
    // E-497: the twin page's format, before any reader's program is made.
    setTwinFormat(atlas.mapsFormat);
    // DX-MAPS: the atlas's twin page (heights and normals), data: nearest, no premultiplied alpha, E-596's point-sampled
    // levels (_atlasMapsSourceOf).
    const mapsBitmap = early?.mapsBitmap ?? pictures.mapsBitmap;
    if (mapsBitmap) this.atlasMapsSource = early?.mapsSource ?? this._atlasMapsSourceOf(mapsBitmap);
    this.animationFrameStart = atlas.animationStart.subarray(0, atlas.animationCount);
    this.animationFrameCount = Int32Array.from({ length: atlas.animationCount }, (_, animation) => atlas.framesIn(animation));
    this.textureIdStart = textureIdStarts(atlas, -1);
    loadMark('atlas textures');
    this.worker.rebuildInstancedTextureLut();
    loadMark('texture lut');
    debugWorkerLog(`✅ bigAtlas loaded: ${atlas.frameCount} frames, ${atlas.animationCount} animations`);
  }

  /**
   * Load tileset bitmaps and create PIXI Textures for tilemap rendering.
   * Tile data is accessed via TileMap static class (SAB-backed, initialized by AbstractWorker).
   * DX-FLOORNORMALS: a tileset's normal page (tileMapLoad.js, from its normalMap or heightMap) as its tilemap's
   * normalSource: data, linear, no mipmaps, no premultiplied alpha, sampled at the tileset's UV (tilemapGidNormal).
   * @param {Record<string, ImageBitmap>} tilesetBitmaps
   * @param {Record<string, { width: number, height: number, data: Uint8Array }>} [normalPages]
   */
  loadTilesetBitmaps(tilesetBitmaps, normalPages = {}) {
    if (!tilesetBitmaps || Object.keys(tilesetBitmaps).length === 0) {
      return;
    }

    debugWorkerLog(`PIXI WORKER: Loading ${Object.keys(tilesetBitmaps).length} tileset textures...`);

    for (const [tilemapId, bitmap] of Object.entries(tilesetBitmaps)) {
      try {
        const source = new PIXI.ImageSource({
          resource: bitmap,
          autoGenerateMipmaps: false,
          scaleMode: 'linear',
        });
        if (source.style) {
          source.style.scaleMode = 'linear';
          source.style.addressMode = 'clamp-to-edge';
        }
        const tilesetTexture = new PIXI.Texture({ source });
        const page = normalPages ? normalPages[tilemapId] : null;
        const normalSource = page && page.data ? PIXI.TextureSource.from({
          resource: page.data,
          width: page.width,
          height: page.height,
          format: 'rgba8unorm',
          scaleMode: 'linear',
          addressMode: 'clamp-to-edge',
          autoGenerateMipmaps: false,
          alphaMode: 'no-premultiply-alpha',
        }) : null;

        this.tilemaps[tilemapId] = { tilesetTexture, normalSource };

        debugWorkerLog(`  ✅ Loaded tileset texture: ${tilemapId}`);
      } catch (error) {
        console.error(`  ❌ Failed to load tileset texture "${tilemapId}":`, error);
      }
    }
  }

  /**
   * DX-FLOORNORMALS: the tiling and static layers' floor pictures (floorPictureLoad.js), each normal page a source: data,
   * linear, no mipmaps, no premultiplied alpha, repeated for a TILING picture (its sampler wraps where the picture does)
   * and clamped for a STATIC one. A scene's pictures replace the last scene's (SST-9 keeps the worker).
   * @param {Record<string, { texture: string, wrap: boolean, page: { width: number, height: number, data: Uint8Array }
   *   | null }>} [pictures]
   */
  loadFloorPictures(pictures = {}) {
    for (const name in this.floorPictures) this.floorPictures[name].source?.destroy();
    this.floorPictures = {};
    for (const name in pictures || {}) {
      const p = pictures[name];
      if (!p) continue;
      const page = p.page;
      const source = page && page.data ? PIXI.TextureSource.from({
        resource: page.data,
        width: page.width,
        height: page.height,
        format: 'rgba8unorm',
        scaleMode: 'linear',
        addressMode: p.wrap ? 'repeat' : 'clamp-to-edge',
        autoGenerateMipmaps: false,
        alphaMode: 'no-premultiply-alpha',
      }) : null;
      if (source !== null) {
        source.autoGarbageCollect = false;
        if (source.style) {
          source.style.scaleMode = 'linear';
          source.style.addressMode = p.wrap ? 'repeat' : 'clamp-to-edge';
        }
      }
      this.floorPictures[name] = { texture: p.texture, source, wrap: p.wrap === true };
    }
  }

  /**
   * The atlas's Pixi source over its pages' pictures: a texture array, a layer a page (atlasPages.js, DX-ONEPATH step 5),
   * which every atlas reader binds. It premultiplies on upload (PMA on the GPU, as PixiJS 8's default alphaMode did for the
   * one picture): InstancedSpriteBatch's fragment does not premultiply again (that darkens soft alpha).
   * @param {ImageBitmap[]} bitmaps a page each
   */
  _atlasSourceOf(bitmaps) {
    return atlasPagesSource(bitmaps, {
      scaleMode: this.worker.atlasScaleMode,
      mipmaps: this.worker.autoGenerateMipmaps,
      mipmapFilter: this.worker.atlasMipmapFilter,
    });
  }

  /**
   * E-595: renderer.atlasMipmapFilter changed while the game runs (Scene.config). The atlas's style takes it, and so does
   * every texture made with the atlas's sampling (the scenery's copies of its frames); one made later takes it too (the worker's field). Every atlas reader binds the atlas's style, so WebGL's texture gets its min filter
   * again and WebGPU a sampler of that filter, from the next draw. The twin page keeps its own (data, read nearest).
   * @param {'linear' | 'nearest'} filter
   */
  setAtlasMipmapFilter(filter) {
    this.worker.atlasMipmapFilter = filter;
    const copies = [...this.standaloneTextures.values()].map((copy) => copy.source);
    const sources = [this.atlasSource, this.earlyAtlas?.source, ...copies].filter(Boolean);
    for (const source of sources) {
      const style = source.style;
      if (!style || style.mipmapFilter === filter) continue;
      style.mipmapFilter = filter;
      style.update();
    }
  }

  /**
   * DX-MAPS: the twin page's source (heights and normals at the atlas's rectangles): data, nearest, no premultiplied
   * alpha. The G-buffer pass samples it with the colour's UV. E-596: with a point-sampled level chain (twinLevels.js),
   * which pixel depth reads at its pixel's level; every other reader reads level 0.
   * @param {ImageBitmap} bitmap
   */
  _atlasMapsSourceOf(bitmap) {
    return twinLevelsSource(bitmap);
  }

  /**
   * SST-19: the atlas's pictures, which the page posted as soon as the atlas was in ('atlasBitmaps'), before it built the init
   * data: kept now, made Pixi sources and uploaded once the renderer is booted. loadAtlas takes them.
   * @param {{ imageBitmaps: ImageBitmap[], mapsBitmap: ImageBitmap | null }} pictures
   */
  takeEarlyAtlas({ imageBitmaps, mapsBitmap }) {
    this.earlyAtlas = { imageBitmaps, mapsBitmap, source: null, mapsSource: null };
    const booted = this.worker._bootPromise ?? Promise.resolve();
    booted.then(() => this._uploadEarlyAtlas(), () => {});
  }

  /** SST-19: the early atlas's sources made and put on the GPU (the init's uploadAssetTextures finds them there). */
  _uploadEarlyAtlas() {
    const early = this.earlyAtlas;
    if (early === null) return;
    early.source ??= this._atlasSourceOf(early.imageBitmaps);
    if (early.mapsBitmap) early.mapsSource ??= this._atlasMapsSourceOf(early.mapsBitmap);
    const textures = this.worker.pixiApp?.renderer?.texture;
    textures?.initSource?.(early.source);
    if (early.mapsSource) textures?.initSource?.(early.mapsSource);
    loadMark('atlas uploaded');
  }

  /**
   * SST-7 step 1: the textures the init message brought (the atlas and its maps page, the tilesets)
   * made and uploaded on the GPU here, through Pixi's texture system as a first draw would (initSource: the GL texture or
   * the GPUTexture, and the image's upload), instead of in the first frame that draws each. Each source once.
   */
  uploadAssetTextures() {
    const textures = this.worker.pixiApp?.renderer?.texture;
    if (!textures || typeof textures.initSource !== 'function') return;
    const sources = new Set();
    if (this.atlasSource !== null) sources.add(this.atlasSource);
    if (this.atlasMapsSource !== null) sources.add(this.atlasMapsSource);
    for (const id in this.tilemaps) {
      const tileset = this.tilemaps[id]?.tilesetTexture;
      if (tileset && tileset.source) sources.add(tileset.source);
      const normals = this.tilemaps[id]?.normalSource;
      if (normals) sources.add(normals);
    }
    for (const name in this.floorPictures) {
      const source = this.floorPictures[name].source;
      if (source) sources.add(source);
    }
    for (const source of sources) textures.initSource(source);
  }

  /** The atlas's source for the batches (its pages' array; a white one-layer array before it loads). */
  resolveAtlasSource() {
    return this.atlasSource ?? whiteAtlasSource();
  }

  /**
   * A texture for Pixi's own sprites (scenery's static, cover and tiling layers): a frame of the bigAtlas copied once into
   * a picture of its own (its trim and size kept), so a tiling layer repeats its frame without the seams a sub-rectangle
   * of the atlas left (its neighbours' texels in the mip levels at each repeat), and the atlas can be a texture the
   * engine's programs alone read (DX-ONEPATH step 5: its pages' array).
   * @param {string} name the frame's (a texture's own)
   * @returns {Texture | null} null for a name the atlas lacks
   */
  standaloneTexture(name) {
    const made = this.standaloneTextures.get(name);
    if (made) return made;
    const { atlas } = this;
    const frame = atlas === null ? -1 : atlas.frameOf(name);
    if (frame < 0) return null;
    const [x, y, w, h] = atlas.rect.subarray(frame * 4, frame * 4 + 4);
    const [trimX, trimY, fullW, fullH] = atlas.source.subarray(frame * 4, frame * 4 + 4);
    const canvas = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
    canvas.getContext('2d').drawImage(this.atlasSource.resource[atlas.page[frame]], x, y, w, h, 0, 0, w, h);
    const source = new PIXI.ImageSource({
      resource: canvas.transferToImageBitmap(),
      autoGenerateMipmaps: this.worker.autoGenerateMipmaps,
      scaleMode: this.worker.atlasScaleMode,
      mipmapFilter: this.worker.atlasMipmapFilter,
    });
    const trimmed = fullW !== w || fullH !== h;
    const copy = new PIXI.Texture({
      source,
      orig: trimmed ? new PIXI.Rectangle(0, 0, fullW, fullH) : undefined,
      trim: trimmed ? new PIXI.Rectangle(trimX, trimY, w, h) : undefined,
    });
    this.standaloneTextures.set(name, copy);
    return copy;
  }

  /**
   * The texture lookup (per textureId UV, trim and orig) after the atlas loads, with the footprints and the maps table it
   * names and the GPU particles' animation lookup, uploaded. The worker's rebuildInstancedTextureLut points its batches
   * at them.
   */
  rebuildTextureLut() {
    const { atlas } = this;
    this._buildFootprintTexture();
    this._buildLatheTexture();
    // E-496: each frame's window in the twin page.
    this._buildMapsTable();
    this.texLut = buildTextureLut(atlas, this.worker.config);
    this.texLutCount = atlas === null ? 0 : atlas.textureCount;
    // N-317: the tallest frame, which bounds how far a pixel's sun ray lands past the screen (_fitSunMap).
    let tallest = 0;
    for (let t = 0; t < this.texLutCount; t++) tallest = Math.max(tallest, this.texLut[t * TEX_LUT_FLOATS + 1]);
    this.worker.shadowMaps.sunMapTallestPx = tallest;
    // N-111: one textureId a row would pass MAX_TEXTURE_SIZE with a big atlas (9 020 frames drew nothing on
    // SwiftShader's 8 192): past TEX_LUT_MAX_ROWS the rows hold several.
    // N-418: the sorted halos' frame adds its light (the table's additive flags texel).
    const additive = this._additiveFrames();
    const layout = textureLutLayout(this.texLutCount, undefined, lutFlagTexels(additive));
    this.texLutWidth = layout.width;
    this.texLutHeight = layout.height;
    const rgba = packTextureLutRgba(this.texLut, Math.max(1, this.texLutCount), undefined, additive, this._framePages());
    this.texLutRgba = rgba;
    this.texLutSource = PIXI.TextureSource.from({
      resource: rgba,
      width: layout.width,
      height: layout.height,
      format: 'rgba32float',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    this.texLutSource.uploadMethodId = this.worker._useWebGpu ? 'external' : 'unknown';
    this.texLutNeedsGpuUpload = true;
    this.uploadTexLutTexture();
    this.rebuildGpuAnimStartLookup();
  }

  /** DX-ONEPATH step 5: each textureId's page of the atlas, or null when every frame is on page 0. */
  _framePages() {
    const { atlas } = this;
    if (atlas === null || !atlas.page.some((page) => page > 0)) return null;
    return Uint8Array.from(atlas.textureFrame, (frame) => atlas.page[frame]);
  }

  /**
   * DX-SHADOW3D: the renders' footprints, a row each (the atlas's footprintRows), for the solids' columns: the texture table
   * names a frame's row in its base's spare float (writeLutSlot). Made with the texture table, uploaded with it.
   */
  _buildFootprintTexture() {
    const rows = this.atlas === null ? 0 : this.atlas.footprintFrame.length;
    const height = Math.max(1, rows);
    const data = new Float32Array(height * FOOTPRINT_TEXELS * 4);
    if (rows > 0) data.set(this.atlas.footprintRows);
    this.footRgba = data;
    // Its texels go up with the LUT (_uploadTexLutTexture writes this array into the source's texture).
    this.texLutNeedsGpuUpload = true;
    // One source while the rows' count holds. A program binds it (uFoot) when it is made and keeps it: a new source
    // each rebuild left the lamps' columns on the old one, which WebGPU then failed every frame as destroyed.
    if (this.footSource !== null && this.footRows === height) return;
    this.footRows = height;
    const old = this.footSource;
    this.footSource = PIXI.TextureSource.from({
      resource: data,
      width: FOOTPRINT_TEXELS,
      height,
      format: 'rgba32float',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    this.footSource.uploadMethodId = this.worker._useWebGpu ? 'external' : 'unknown';
    // Never unloaded by Pixi's texture GC while bound (writeRgba32Float pins it too, but only when it makes the texture).
    this.footSource.autoGarbageCollect = false;
    this.worker.shadowMaps.pointFootPrograms();
    if (old !== null) old.destroy();
  }

  /**
   * DX-LATHE: the frames' lathe profiles (latheProfile.js), row p the profile of textureId p, up to the last frame with one,
   * wrapped as latheProfileLayout says. Made with the texture table, uploaded
   * with it; one source while its size holds, a new one re-points the lathe programs and the old one is destroyed.
   */
  _buildLatheTexture() {
    const { textureFrame = [], latheFrame = [], latheRows = null } = this.atlas ?? {};
    const rowOf = new Map(Array.from(latheFrame, (frame, row) => [frame, row]));
    let count = 0;
    if (rowOf.size > 0) textureFrame.forEach((frame, t) => { if (rowOf.has(frame)) count = t + 1; });
    // 2 048: WebGL 2's smallest MAX_TEXTURE_SIZE.
    const { width, height } = latheProfileLayout(count, 2048);
    const data = new Float32Array(width * height * 4);
    for (let t = 0; t < count; t++) {
      const row = rowOf.get(textureFrame[t]);
      if (row === undefined) continue;
      data.set(latheRows.subarray(row * LATHE_PROFILE_FLOATS, (row + 1) * LATHE_PROFILE_FLOATS), t * LATHE_PROFILE_FLOATS);
    }
    this.latheRgba = data;
    this.texLutNeedsGpuUpload = true;
    if (this.latheSource !== null && this.latheWidth === width && this.latheHeight === height) return;
    this.latheWidth = width;
    this.latheHeight = height;
    const old = this.latheSource;
    this.latheSource = TextureSource.from({
      resource: data,
      width,
      height,
      format: 'rgba32float',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    this.latheSource.uploadMethodId = this.worker._useWebGpu ? 'external' : 'unknown';
    this.latheSource.autoGarbageCollect = false;
    if (old !== null) {
      this.worker.latheCasters.pointLathePrograms();
      old.destroy();
    }
  }

  /** DX-LATHE: the lathe profiles' texture, or one row of nothing before the atlas made it. */
  latheSourceOrEmpty() {
    if (this.latheSource === null) {
      this._buildLatheTexture();
      this.texLutNeedsGpuUpload = true;
    }
    return this.latheSource;
  }

  /** DX-SHADOW3D: the footprint texture, or one row of nothing before the atlas made it. */
  footSourceOrEmpty() {
    if (this.footSource === null) {
      this._buildFootprintTexture();
      // Uploaded with the LUT (uploadTextureLookupIfNeeded).
      this.texLutNeedsGpuUpload = true;
    }
    return this.footSource;
  }

  /**
   * E-496: the maps table (src/render/mapsTable.js packMapsTable) of the atlas: each texture's frame's window in the twin page
   * and its marks. One source while its size holds, its texels uploaded with the
   * LUT; a new one re-points every program that binds it (uMapsLut), as the footprints do.
   */
  _buildMapsTable() {
    const packed = packMapsTable(this.atlas);
    this.mapsTableRgba = packed.data;
    this.mapsTableHeights = packed.heights > 0;
    this.texLutNeedsGpuUpload = true;
    if (this.mapsTableSource !== null && this.mapsTableWidth === packed.width && this.mapsTableHeight === packed.height) return;
    this.mapsTableWidth = packed.width;
    this.mapsTableHeight = packed.height;
    const old = this.mapsTableSource;
    this.mapsTableSource = PIXI.TextureSource.from({
      resource: packed.data,
      width: packed.width,
      height: packed.height,
      format: 'rgba32float',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    this.mapsTableSource.uploadMethodId = this.worker._useWebGpu ? 'external' : 'unknown';
    this.mapsTableSource.autoGarbageCollect = false;
    this.worker.shadowMaps.pointMapsTablePrograms();
    if (old !== null) old.destroy();
  }

  /** E-496: the maps table, or a texel of nothing before the atlas made it (uploaded with the LUT). */
  mapsTableSourceOrEmpty() {
    if (this.mapsTableSource === null) {
      this._buildMapsTable();
      this.texLutNeedsGpuUpload = true;
    }
    return this.mapsTableSource;
  }

  /**
   * N-418: the frames whose colour is added, a flag a textureId, or null: the lights' halos' own frame (_lightHalo) where
   * they join the entities (lighting.lightGlow 'sorted'), so they add their light over what is under them as the 'add'
   * layer does, and whatever stands in front still covers them.
   * @returns {Uint8Array|null}
   */
  _additiveFrames() {
    const sorted = (this.worker.config?.lighting?.lightGlow ?? LIGHTING_DEFAULTS.lightGlow) === 'sorted';
    const frame = sorted && this.atlas !== null ? this.atlas.frameOf('_lightHalo') : -1;
    const id = frame < 0 ? -1 : this.atlas.textureOfFrame(frame);
    if (id < 0) return null;
    const out = new Uint8Array(this.atlas.textureCount);
    out[id] = 1;
    return out;
  }

  /**
   * Force RGBA32F LUT into a GPUTexture Pixi samples (no RENDER_ATTACHMENT).
   */
  uploadTexLutTexture() {
    const source = this.texLutSource;
    const data = this.texLutRgba;
    if (!source || !data) return;
    if (this.worker._useWebGpu) {
      const renderer = this.worker.pixiApp?.renderer;
      if (!renderer?.gpu?.device) return;
      writeRgba32Float(
        renderer,
        source,
        data,
        this.texLutWidth,
        this.texLutHeight,
        'weed-tex-lut'
      );
      if (this.footSource) writeRgba32Float(renderer, this.footSource, this.footRgba, FOOTPRINT_TEXELS, this.footRows, 'weed-footprints');
      if (this.latheSource) writeRgba32Float(renderer, this.latheSource, this.latheRgba, this.latheWidth, this.latheHeight, 'weed-lathes');
      if (this.mapsTableSource) {
        writeRgba32Float(renderer, this.mapsTableSource, this.mapsTableRgba, this.mapsTableWidth, this.mapsTableHeight, 'weed-maps-table');
      }
      this.texLutNeedsGpuUpload = false;
      return;
    }
    this.worker._uploadRgba32FloatGl(source, data, this.texLutWidth, this.texLutHeight);
    if (this.footSource) this.worker._uploadRgba32FloatGl(this.footSource, this.footRgba, FOOTPRINT_TEXELS, this.footRows);
    if (this.latheSource) this.worker._uploadRgba32FloatGl(this.latheSource, this.latheRgba, this.latheWidth, this.latheHeight);
    if (this.mapsTableSource) {
      this.worker._uploadRgba32FloatGl(this.mapsTableSource, this.mapsTableRgba, this.mapsTableWidth, this.mapsTableHeight);
    }
    this.texLutNeedsGpuUpload = false;
  }

  /**
   * GPU particles store a texture as CPU particles do, an animation's index or a frame's id; their vertex shader maps it
   * to the atlas lookup's id through this table (textureIdStart, 0 = the white circle, as the emit kernel does).
   */
  rebuildGpuAnimStartLookup() {
    if (!GpuParticles.layers.some(Boolean)) return;
    const white = this.animationFrameStart?.[SpriteSheetRegistry.getTextureId('_whiteCircle')] ?? 0;
    const packed = packAnimStartLookup(this.textureIdStart, white);
    this.gpuAnimStartRgba = packed.data;
    this.gpuAnimStartWidth = packed.width;
    this.gpuAnimStartHeight = packed.height;
    this.gpuAnimStartSource = PIXI.TextureSource.from({
      resource: packed.data,
      width: packed.width,
      height: packed.height,
      format: 'rgba32float',
      scaleMode: 'nearest',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    this.gpuAnimStartSource.uploadMethodId = this.worker._useWebGpu ? 'external' : 'unknown';
    this._uploadGpuAnimStartLookup();
  }

  _uploadGpuAnimStartLookup() {
    const source = this.gpuAnimStartSource;
    if (!source) return;
    if (this.worker._useWebGpu) {
      const renderer = this.worker.pixiApp?.renderer;
      if (!renderer?.gpu?.device) return;
      writeRgba32Float(renderer, source, this.gpuAnimStartRgba, this.gpuAnimStartWidth, this.gpuAnimStartHeight, 'weed-gpu-anim-start');
      return;
    }
    this.worker._uploadRgba32FloatGl(source, this.gpuAnimStartRgba, this.gpuAnimStartWidth, this.gpuAnimStartHeight);
  }
}

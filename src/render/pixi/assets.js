/**
 * N-256 PW-1: the renderer's assets, moved out of pixiWorker.js as they were. The textures the init message brings (the
 * atlas and its twin page, the loose textures, the tilesets), the atlas sheets the page posts earlier (SST-19), and the
 * tables made from the atlas: the texture lookup (per textureId UV, trim and orig, folded past TEX_LUT_MAX_ROWS), the
 * renders' footprints, the maps table (E-496) and the GPU particles' animation lookup, uploaded together.
 *
 * The worker owns the batches and programs these are bound to: rebuildTextureLut builds the tables, and the worker's
 * rebuildInstancedTextureLut points its batches at them. Until the renderer's other subsystems move (N-256), what this
 * class reads of the worker (its renderer, backend and config, the programs the footprints and the maps table are
 * bound to) goes through `this.worker`.
 */

import { GpuParticles } from '../../core/gpuParticles.js';
import { SpriteSheetRegistry } from '../../core/spriteSheetRegistry.js';
import { frameTextureIds } from '../../core/atlas/atlasFrames.js';
import { COLUMN_ANIMATION_INDEX_MAX } from '../../core/atlas/frameIds.js';
import { textureIdStarts } from '../../core/atlas/textureMetadata.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { loadMark } from '../../util/loadMarks.js';
import { ImageSource, Rectangle, Texture, TextureSource } from '../../vendor/pixi.min.js';
import { proxyTexturesByPrefix } from '../atlasProxyTextures.js';
import { FOOTPRINT_TEXELS, foreignArtFloor, frameBaseWithBuiltinTexels, writeFootprintRow } from '../frameBase.js';
import { LATHE_PROFILE_FLOATS, latheProfileLayout } from '../latheProfile.js';
import { packAnimStartLookup } from '../gpuParticleBatch.js';
import { TEX_LUT_RGBA_WIDTH, buildTextureLut, lutFlagTexels, packTextureLutRgba, textureLutLayout } from '../instancedSpriteBatch.js';
import { cameraFloorScaleY } from '../../util/cameraView.js';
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
    // A baked atlas from before E-496: its twin page has the atlas's layout, so every frame reads at its atlas texel.
    this.mapsAtlasLayout = false;
    // GPU particle layers (LAYER_KIND.GPU_PARTICLES): animation index -> atlas lookup id, as RGBA32F (red).
    this.gpuAnimStartSource = null;
    this.gpuAnimStartRgba = new Float32Array(0);
    this.gpuAnimStartWidth = 0;
    this.gpuAnimStartHeight = 0;
    // Texture and spritesheet storage
    this.textures = {}; // Store simple PIXI textures by name
    this.spritesheets = {}; // Store loaded spritesheets by name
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
    // ========================================
    // All textures flattened into single array for O(1) lookup
    // Index = globalTextureId from pre_render_worker
    this.flatTextures = [];           // PIXI.Texture[] indexed by globalTextureId
    this.animationFrameStart = [];    // Starting index in flatTextures for each animation
    this.animationFrameCount = [];    // Number of frames per animation
    this.textureIdStart = [];         // animationFrameStart, then each single frame's index (textureMetadata.js textureIdStarts)
    this.atlasUnshaded = false;
    this.atlasMapsSource = null; // DX-MAPS: the atlas's twin page (src/render/spriteMaps.js), when a sheet has maps
    /**
     * SST-19: the atlas sheets' pictures the page posted before the init ('atlasBitmaps'), by sheet name:
     * { imageBitmaps (a page each), mapsBitmap, source, mapsSource }, the sources made and uploaded once the renderer is booted;
     * loadSpritesheets takes them. Empty after it.
     */
    this.earlyAtlas = {};
  }

  /**
   * Load simple textures from transferred ImageBitmaps
   * PixiJS 8: Uses ImageSource instead of BaseTexture
   */
  loadTextures(texturesData) {
    if (!texturesData) return;

    // console.log(
    //   `PIXI WORKER: Loading ${Object.keys(texturesData).length} textures`
    // );

    for (const [name, imageBitmap] of Object.entries(texturesData)) {
      // PixiJS 8: Create TextureSource from ImageBitmap, then create Texture
      const source = new PIXI.ImageSource({
        resource: imageBitmap,
        autoGenerateMipmaps: this.worker.autoGenerateMipmaps,
        scaleMode: this.worker.atlasScaleMode,
        mipmapFilter: this.worker.atlasMipmapFilter,
      });
      // Pixi's scaleMode sets the mip filter too: the atlas's own put back after it (E-595).
      if (source.style) {
        source.style.scaleMode = this.worker.atlasScaleMode;
        source.style.mipmapFilter = this.worker.atlasMipmapFilter;
      }
      this.textures[name] = new PIXI.Texture({ source });

      // console.log(`✅ Loaded texture: ${name}`);
    }
  }

  /**
   * Load spritesheets from JSON + texture data
   * NOTE: PIXI.Spritesheet.parse() doesn't work in workers, so we manually build animations
   */
  loadSpritesheets(spritesheetData, proxySheets = {}) {
    if (!spritesheetData) {
      // console.log("PIXI WORKER: No spritesheets to load");
      return;
    }

    // console.log(
    //   `PIXI WORKER: Loading ${Object.keys(spritesheetData).length} spritesheets`
    // );

    for (const [name, data] of Object.entries(spritesheetData)) {
      try {
        // console.log(`  Loading spritesheet "${name}"...`);

        // SST-19: the pictures the page posted before the init, uploaded already (or made here if not yet).
        const early = this.earlyAtlas[name] || null;
        if ((!data.imageBitmaps && !early) || !data.json) {
          throw new Error(`Missing imageBitmaps or json for ${name}`);
        }
        const source = early !== null
          ? (early.source ?? (early.source = this._atlasSourceOf(early.imageBitmaps)))
          : this._atlasSourceOf(data.imageBitmaps);
        const jsonData = data.json;

        // Manually create textures for each frame. SST-7 step 4: one frame rectangle and one options object for all of
        // them (a Texture copies its frame; orig and trim it keeps, a Rectangle each).
        const frameTextures = {};
        const frameRect = new PIXI.Rectangle();
        const textureOptions = { source, frame: frameRect, orig: undefined, trim: undefined };
        for (const frameName in jsonData.frames) {
          const frameData = jsonData.frames[frameName];
          const frame = frameData.frame;
          const sourceSize = frameData.sourceSize;
          const spriteSourceSize = frameData.spriteSourceSize;
          frameRect.x = frame.x;
          frameRect.y = frame.y;
          frameRect.width = frame.w;
          frameRect.height = frame.h;

          // If frame is trimmed, add orig and trim for proper anchor handling
          // PixiJS uses these to offset the sprite so anchors work relative to original size
          if (sourceSize && spriteSourceSize &&
            (sourceSize.w !== frame.w || sourceSize.h !== frame.h)) {
            textureOptions.orig = new PIXI.Rectangle(0, 0, sourceSize.w, sourceSize.h);
            textureOptions.trim = new PIXI.Rectangle(
              spriteSourceSize.x, spriteSourceSize.y,
              spriteSourceSize.w, spriteSourceSize.h
            );
          } else {
            textureOptions.orig = undefined;
            textureOptions.trim = undefined;
          }

          const texture = new PIXI.Texture(textureOptions);
          // DX-ONEPATH step 5: its page of the atlas (its layer; the texture table keeps it, packTextureLutRgba).
          if (frameData.page > 0) texture.weedPage = frameData.page;
          // DX-SHADOW3D: where the frame stands (frameBase.js); writeLutSlot puts it in the texture table's spare floats.
          // E-378: a built-in drawn solid or empty with its texels, which no scan writes (frameBase.js BUILTIN_FRAME_TEXELS).
          const base = frameBaseWithBuiltinTexels(frameName, frameData.base);
          if (base) texture.weedBase = base;
          // A render drawn for another camera than the scene's: the floor its card's shadow is worked out on.
          texture.weedArtFloor = foreignArtFloor(frameData.base?.artFloor, this.worker.config, cameraFloorScaleY(this.worker.config));
          // E-496: its window in the twin page (the maps table, _buildMapsTable); DX-UNSHADED: its sheet's mark.
          if (frameData.maps) texture.weedMaps = frameData.maps;
          if (frameData.unshaded === true) texture.weedUnshaded = true;
          // A render's footprint: its solid sweeps north to it (_buildFootprintTexture).
          if (frameData.footprint) texture.weedFootprint = frameData.footprint;
          // DX-LATHE: its lathe profile, which a lathe caster casts (_buildLatheTexture).
          if (frameData.lathe && frameData.lathe.length === LATHE_PROFILE_FLOATS) texture.weedLathe = frameData.lathe;
          frameTextures[frameName] = texture;
        }

        // Manually build animation arrays
        const animations = {};
        if (jsonData.animations) {
          for (const [animName, frameNames] of Object.entries(jsonData.animations)) {
            animations[animName] = frameNames.map((frameName) => frameTextures[frameName]);
          }
        }

        // Store as a spritesheet-like object
        this.spritesheets[name] = {
          textures: frameTextures,
          animations: animations,
          source: source, // PixiJS 8: uses source instead of baseTexture
        };

        // BIGATLAST SUPPORT: If this is the bigAtlas, also populate this.textures
        // This allows static textures (like "bunny") to be accessed directly
        if (name === 'bigAtlas') {
          for (const [frameName, texture] of Object.entries(frameTextures)) {
            this.textures[frameName] = texture;
          }
          // DX-MAPS: the atlas's twin page (heights and normals at the same rectangles), data: nearest, no premultiplied
          // alpha, E-596's point-sampled levels (_atlasMapsSourceOf). The G-buffer pass samples it with the colour's UV.
          // DX-UNSHADED: a sheet of the atlas is unshaded (spriteSheetRegistry createBigAtlas's meta.unshaded).
          this.atlasUnshaded = jsonData.meta?.unshaded === true;
          // E-497: the twin page's format (meta.mapsFormat; heightAndNormal without one), before any reader's program is made.
          setTwinFormat(jsonData.meta?.mapsFormat);
          // E-496: a twin page without frame windows is a bake's from before them, laid out as the atlas.
          this.mapsAtlasLayout = jsonData.meta?.maps === true && !Object.values(jsonData.frames).some((f) => f && f.maps);
          const mapsBitmap = data.mapsBitmap || early?.mapsBitmap || null;
          if (mapsBitmap) {
            this.atlasMapsSource = early?.mapsSource ?? this._atlasMapsSourceOf(mapsBitmap);
          }

          const textureKeys = Object.keys(frameTextures);

          debugWorkerLog(
            `✅ BigAtlas loaded: ${Object.keys(frameTextures).length} frames available as textures`
          );

          // DEBUG: Check if _lightGradient texture is available
          if (this.textures['_lightGradient']) {
            debugWorkerLog(`✅ PIXI WORKER: _lightGradient texture found in BigAtlas textures`);
          } else {
            console.warn(`⚠️ PIXI WORKER: _lightGradient texture NOT found in BigAtlas textures`);
            debugWorkerLog(`   Available texture keys (first 20):`, textureKeys.slice(0, 20));
            debugWorkerLog(
              `   Looking for textures with "light" or "gradient" in name:`,
              textureKeys.filter(
                (k) => k.toLowerCase().includes('light') || k.toLowerCase().includes('gradient')
              )
            );
          }

          // ========================================
          // BUILD FLAT TEXTURE LOOKUP ARRAY
          // ========================================
          // Flatten all animation frames into single array for O(1) lookup
          // pre_render writes textureId; pixi uploads via texLut / InstancedSpriteBatch
          this.flatTextures = [];
          this.animationFrameStart = [];
          this.animationFrameCount = [];

          // Get animation names in consistent order (same as SpriteSheetRegistry)
          const animNames = Object.keys(animations);
          for (let animIdx = 0; animIdx < animNames.length; animIdx++) {
            const animName = animNames[animIdx];
            const frames = animations[animName];

            this.animationFrameStart[animIdx] = this.flatTextures.length;
            this.animationFrameCount[animIdx] = frames.length;

            for (let f = 0; f < frames.length; f++) {
              this.flatTextures.push(frames[f]);
            }
          }

          const frameIds = frameTextureIds(jsonData, COLUMN_ANIMATION_INDEX_MAX);
          this.textureIdStart = textureIdStarts(this.animationFrameStart, Object.values(jsonData.animations || {}), frameIds, -1);

          debugWorkerLog(`✅ Built flat texture array: ${this.flatTextures.length} textures, ${animNames.length} animations`);
          loadMark('atlas textures');

          this.worker.rebuildInstancedTextureLut();
          loadMark('texture lut');
        }

        // console.log(
        //   `✅ Loaded spritesheet: ${name} with ${
        //     Object.keys(animations).length
        //   } animations`
        // );
      } catch (error) {
        console.error(`❌ Failed to load spritesheet ${name}:`, error);
      }
    }

    // Create proxy spritesheet entries that redirect to bigAtlas
    if (proxySheets && Object.keys(proxySheets).length > 0) {
      debugWorkerLog(`🔗 Creating ${Object.keys(proxySheets).length} proxy spritesheets...`);

      const bigAtlas = this.spritesheets.bigAtlas;
      if (!bigAtlas) {
        console.error('❌ Cannot create proxy sheets: bigAtlas not loaded!');
        return;
      }

      const texturesByPrefix = proxyTexturesByPrefix(bigAtlas.textures, proxySheets);
      for (const [proxyName, proxyData] of Object.entries(proxySheets)) {
        // Extract animations from bigAtlas that match this proxy's prefix
        const proxyAnimations = {};
        const proxyTextures = texturesByPrefix.get(proxyData.prefix);

        for (const [animName, animInfo] of Object.entries(proxyData.animations)) {
          const prefixedName = animInfo.prefixedName;
          if (bigAtlas.animations[prefixedName]) {
            // Map unprefixed name to bigAtlas animation
            proxyAnimations[animName] = bigAtlas.animations[prefixedName];
          } else {
            console.warn(
              `⚠️ Proxy "${proxyName}": Animation "${animName}" (${prefixedName}) not found in bigAtlas`
            );
          }
        }

        // Create proxy spritesheet entry (for PIXI rendering)
        this.spritesheets[proxyName] = {
          textures: proxyTextures,
          animations: proxyAnimations,
          source: bigAtlas.source, // PixiJS 8: uses source instead of baseTexture
          isProxy: true,
          targetSheet: 'bigAtlas',
        };

        // Also register in SpriteSheetRegistry (for animation lookups)
        SpriteSheetRegistry.registerProxy(proxyName, proxyData);

        debugWorkerLog(`  ✅ Proxy "${proxyName}": ${Object.keys(proxyAnimations).length} animations`);
      }
    }

    // console.log("PIXI WORKER: Finished loading all spritesheets");
    loadMark('proxy sheets');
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
   * every texture made with the atlas's sampling (the loose ones, the scenery's copies of its frames); one made later
   * takes it too (the worker's field). Every atlas reader binds the atlas's style, so WebGL's texture gets its min filter
   * again and WebGPU a sampler of that filter, from the next draw. The twin page keeps its own (data, read nearest).
   * @param {'linear' | 'nearest'} filter
   */
  setAtlasMipmapFilter(filter) {
    this.worker.atlasMipmapFilter = filter;
    const sources = new Set();
    for (const name in this.spritesheets) {
      const source = this.spritesheets[name]?.source;
      if (source) sources.add(source);
    }
    for (const name in this.earlyAtlas) {
      const source = this.earlyAtlas[name].source;
      if (source) sources.add(source);
    }
    for (const name in this.textures) {
      const source = this.textures[name]?.source;
      if (source) sources.add(source);
    }
    for (const copy of this.standaloneTextures.values()) sources.add(copy.source);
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
   * SST-19: the atlas sheets' pictures the page posted as soon as its atlas was in ('atlasBitmaps'), before it built the
   * init data: kept now, made Pixi sources and uploaded once the renderer is booted. loadSpritesheets takes them.
   * @param {Record<string, { imageBitmaps: ImageBitmap[], mapsBitmap: ImageBitmap | null }>} sheets
   */
  takeEarlyAtlas(sheets) {
    for (const name in sheets) {
      const sheet = sheets[name];
      if (!sheet?.imageBitmaps) continue;
      this.earlyAtlas[name] = { imageBitmaps: sheet.imageBitmaps, mapsBitmap: sheet.mapsBitmap || null, source: null, mapsSource: null };
    }
    const booted = this.worker._bootPromise ?? Promise.resolve();
    booted.then(() => this._uploadEarlyAtlas(), () => {});
  }

  /** SST-19: the early atlas sheets' sources made and put on the GPU (the init's _uploadAssetTextures finds them there). */
  _uploadEarlyAtlas() {
    const textures = this.worker.pixiApp?.renderer?.texture;
    for (const name in this.earlyAtlas) {
      const early = this.earlyAtlas[name];
      if (early.source === null) early.source = this._atlasSourceOf(early.imageBitmaps);
      if (early.mapsBitmap && early.mapsSource === null) early.mapsSource = this._atlasMapsSourceOf(early.mapsBitmap);
      if (textures && typeof textures.initSource === 'function') {
        textures.initSource(early.source);
        if (early.mapsSource) textures.initSource(early.mapsSource);
      }
    }
    loadMark('atlas uploaded');
  }

  /**
   * SST-7 step 1: the textures the init message brought (the atlas and its maps page, the loose textures, the tilesets)
   * made and uploaded on the GPU here, through Pixi's texture system as a first draw would (initSource: the GL texture or
   * the GPUTexture, and the image's upload), instead of in the first frame that draws each. Each source once.
   */
  uploadAssetTextures() {
    const textures = this.worker.pixiApp?.renderer?.texture;
    if (!textures || typeof textures.initSource !== 'function') return;
    const sources = new Set();
    for (const name in this.spritesheets) {
      const sheet = this.spritesheets[name];
      if (sheet && sheet.source) sources.add(sheet.source);
    }
    if (this.atlasMapsSource !== null) sources.add(this.atlasMapsSource);
    for (const name in this.textures) {
      const texture = this.textures[name];
      if (texture && texture.source) sources.add(texture.source);
    }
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
    if (this.flatTextures) {
      for (let i = 0; i < this.flatTextures.length; i++) {
        const t = this.flatTextures[i];
        if (t?.source) return t.source;
      }
    }
    return whiteAtlasSource();
  }

  /**
   * A texture for Pixi's own sprites (scenery's static, cover and tiling layers): a frame of the bigAtlas copied once into
   * a picture of its own (its trim and size kept), so a tiling layer repeats its frame without the seams a sub-rectangle
   * of the atlas left (its neighbours' texels in the mip levels at each repeat), and the atlas can be a texture the
   * engine's programs alone read (DX-ONEPATH step 5: its pages' array). Any other texture is itself.
   * @param {string} name
   */
  standaloneTexture(name) {
    const texture = this.textures[name];
    const atlas = this.spritesheets.bigAtlas?.source;
    if (!texture || !atlas || texture.source !== atlas) return texture ?? null;
    const made = this.standaloneTextures.get(name);
    if (made) return made;
    const page = atlas.resource[texture.weedPage | 0];
    const f = texture.frame;
    const w = Math.max(1, f.width);
    const h = Math.max(1, f.height);
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(page, f.x, f.y, f.width, f.height, 0, 0, f.width, f.height);
    const source = new PIXI.ImageSource({
      resource: canvas.transferToImageBitmap(),
      autoGenerateMipmaps: this.worker.autoGenerateMipmaps,
      scaleMode: this.worker.atlasScaleMode,
      mipmapFilter: this.worker.atlasMipmapFilter,
    });
    const copy = new PIXI.Texture({
      source,
      orig: texture.orig ? texture.orig.clone() : undefined,
      trim: texture.trim ? texture.trim.clone() : undefined,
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
    const fallback = this.textures?.['_white'] || PIXI.Texture.WHITE;
    // Before the table: its rows name each render's footprint row.
    this._buildFootprintTexture();
    this._buildLatheTexture();
    // E-496: each frame's window in the twin page.
    this._buildMapsTable();
    this.texLut = buildTextureLut(this.flatTextures || [], fallback);
    this.texLutCount = this.flatTextures?.length || 0;
    // N-317: the tallest frame, which bounds how far a pixel's sun ray lands past the screen (_fitSunMap).
    let tallest = 0;
    const flat = this.flatTextures || [];
    for (let i = 0; i < flat.length; i++) {
      const h = flat[i]?.orig?.height ?? flat[i]?.frame?.height ?? 0;
      if (h > tallest) tallest = h;
    }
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

  /** DX-ONEPATH step 5: each textureId's page of the atlas (its texture's weedPage), or null when every frame is on page 0. */
  _framePages() {
    const flat = this.flatTextures || [];
    let pages = null;
    for (let i = 0; i < flat.length; i++) {
      const page = flat[i]?.weedPage | 0;
      if (page === 0) continue;
      if (pages === null) pages = new Uint8Array(flat.length);
      pages[i] = page;
    }
    return pages;
  }

  /**
   * DX-SHADOW3D: the renders' footprints, a row each (frameBase.js writeFootprintRow), for the solids' columns: a frame
   * with a contact base and a footprint gets a row (texture.weedFootSlot, which writeLutSlot puts in its base's spare
   * float). Made with the texture table, uploaded with it.
   */
  _buildFootprintTexture() {
    const textures = this.flatTextures || [];
    let rows = 0;
    for (let i = 0; i < textures.length; i++) {
      const t = textures[i];
      if (t && t.weedFootprint && t.weedBase && t.weedBase.contact >= 0) t.weedFootSlot = rows++;
    }
    const height = Math.max(1, rows);
    const data = new Float32Array(height * FOOTPRINT_TEXELS * 4);
    for (let i = 0; i < textures.length; i++) {
      const t = textures[i];
      if (t && t.weedFootSlot >= 0) writeFootprintRow(data, t.weedFootSlot, t.weedFootprint);
    }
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
   * DX-LATHE: the frames' lathe profiles (latheProfile.js), row p the profile of textureId p (texture.weedLathe, from the
   * atlas's json), up to the last frame with one, wrapped as latheProfileLayout says. Made with the texture table, uploaded
   * with it; one source while its size holds, a new one re-points the lathe programs and the old one is destroyed.
   */
  _buildLatheTexture() {
    const textures = this.flatTextures || [];
    let count = 0;
    for (let i = 0; i < textures.length; i++) if (textures[i] && textures[i].weedLathe) count = i + 1;
    // 2 048: WebGL 2's smallest MAX_TEXTURE_SIZE.
    const { width, height } = latheProfileLayout(count, 2048);
    const data = new Float32Array(width * height * 4);
    for (let i = 0; i < count; i++) {
      const p = textures[i] ? textures[i].weedLathe : null;
      if (!p) continue;
      for (let f = 0; f < LATHE_PROFILE_FLOATS; f++) data[i * LATHE_PROFILE_FLOATS + f] = p[f];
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
   * E-496: the maps table (src/render/mapsTable.js packMapsTable) of flatTextures: each frame's window in the twin page (its
   * texture's weedMaps, from the atlas's json) and its marks. One source while its size holds, its texels uploaded with the
   * LUT; a new one re-points every program that binds it (uMapsLut), as the footprints do.
   */
  _buildMapsTable() {
    const packed = packMapsTable(this.flatTextures || [], this.mapsAtlasLayout && this.atlasMapsSource !== null);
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
    const halo = sorted ? this.textures?._lightHalo : null;
    const flat = this.flatTextures || [];
    const id = halo ? flat.indexOf(halo) : -1;
    if (id < 0) return null;
    const out = new Uint8Array(flat.length);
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

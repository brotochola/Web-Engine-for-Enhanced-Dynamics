// SST-5: the packed atlas built from the scene's images and spritesheets (createBigAtlas's body, moved out of
// spriteSheetRegistry.js): fetch and decode every source, read each sheet's pixels once (trim, standing base, texels),
// order by declaration, pack, draw, the twin page, the json. It runs in the atlas worker (src/workers/atlasWorker.js) and,
// where there is none, on the page (SpriteSheetRegistry.createBigAtlas, the bake). Its imports stay few (no utils.js, no
// GameObject): the built-in textures come drawn by the page (atlasBuiltins.js), the scene camera's heightScaleY as a
// number, and nothing here registers anything (the page does: SpriteSheetRegistry.installAtlas).

import {
  RELIEF_STRENGTH, artCameraHeightScale, heightMapObjectProblem, maskTwinTexels, opaqueMask, readArtCamera, readHeights,
  twinPageInFormat,
} from '../../render/spriteMaps.js';
import { evenTexels, TWIN_PAD } from '../../render/mapsTable.js';
import {
  FRAME_GLOW, FRAME_HALF, FRAME_SOFT, frameAlphaKinds, frameSolidRect, frameSolidTexels, isRenderDirections, measureHeightPerRow,
  measureLowestContact, measureStandingBase, readFootprint,
} from '../../render/frameBase.js';
import { LATHE_PROFILE_FLOATS, measureLatheProfile } from '../../render/latheProfile.js';
import { ASSETS_DEFAULTS } from '../../util/configDefaults.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { fetchAssetJson, fetchAssetRead, imageLoadError } from '../../util/fetchAsset.js';
import { loadMark } from '../../util/loadMarks.js';
import { MaxRectsPacker } from './maxRectsPacker.js';
import { makeCanvas2d } from './canvas2d.js';
import { cutPixels, decalTexturesOfPages, exportedFrame } from './atlasFrames.js';
import { atlasTablesOf } from './atlasTables.js';
import { hashTexels, insideRegion, markSharedPictures, onWholePixels, sameTexels, texelWords } from './atlasDedup.js';
import { inferPrism, prismMapsFor } from './prismInference.js';

/**
 * Put the atlas inputs back in the order the scene declares its assets. Loads
 * finish in network order, but animation indices and spritesheet ids come from
 * insertion order and are stored in components (saves, hot reload): a load in a
 * different order would make a saved id name another sheet. Built-ins (_empty
 * first) and anything undeclared keep their place after the declared assets.
 * Sorts are stable, so a sheet's frames and animations keep their own order.
 * @param {object} assetsConfig images by name, plus { spritesheets }
 * @param {Array<{ name: string }>} imagesToPack sorted in place
 * @param {Record<string, string[]>} animations reordered in place
 * @param {Record<string, object>} proxySheets reordered in place
 */
export function orderAtlasByDeclaration(assetsConfig, imagesToPack, animations, proxySheets) {
  const declaredImages = Object.keys(assetsConfig).filter(
    (name) => name !== 'spritesheets' && typeof assetsConfig[name] === 'string',
  );
  const declaredSheets = Object.keys(assetsConfig.spritesheets || {});
  const imageRank = new Map(declaredImages.map((name, i) => [name, i]));
  // Longest prefix first, so "car_red_" wins over "car_".
  const sheetsByPrefix = declaredSheets
    .map((name, i) => ({ prefix: `${name}_`, rank: declaredImages.length + i }))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const rankOf = (name) => {
    if (name === '_empty') return -1;
    if (imageRank.has(name)) return imageRank.get(name);
    for (const sheet of sheetsByPrefix) if (name.startsWith(sheet.prefix)) return sheet.rank;
    return Number.MAX_SAFE_INTEGER;
  };
  imagesToPack.sort((a, b) => rankOf(a.name) - rankOf(b.name));
  reorderKeys(animations, Object.keys(animations).sort((a, b) => rankOf(a) - rankOf(b)));
  reorderKeys(proxySheets, declaredSheets);
}

/**
 * B3: a piece character's animations (a compiled .lpc or Adobe asset's sheet, marked `pieces`: drawn by global frame id)
 * after every other one, the built-ins too, so the components' 16-bit texture columns, which name an animation by its
 * index (decorations, bullets, particles, meshes, LiquidFun), hold every animation they can name (frameIds.js
 * assertColumnAnimations), whatever the number of characters. Each group keeps its order.
 * @param {Record<string, object>|undefined} spritesheets the atlas's sheet configs
 * @param {Record<string, string[]>} animations reordered in place
 * @param {Record<string, { animations?: Record<string, { prefixedName?: string }> }>} proxySheets
 */
export function putPiecesLast(spritesheets, animations, proxySheets) {
  const pieceNames = new Set();
  for (const [sheetName, config] of Object.entries(spritesheets || {})) {
    if (!config || !config.pieces) continue;
    for (const a of Object.values(proxySheets[sheetName]?.animations || {})) if (a && a.prefixedName) pieceNames.add(a.prefixedName);
  }
  if (pieceNames.size > 0) reorderKeys(animations, Object.keys(animations).filter((name) => !pieceNames.has(name)));
}

/** Rebuild obj's key order: keys in `order` first (missing ones skipped), then the rest. */
function reorderKeys(obj, order) {
  const copy = { ...obj };
  for (const key of Object.keys(obj)) delete obj[key];
  for (const key of order) if (key in copy && !(key in obj)) obj[key] = copy[key];
  for (const key of Object.keys(copy)) if (!(key in obj)) obj[key] = copy[key];
}

/** Below this share of its bounding box filled by its frames (with their padding), an atlas is packed again (packAtlasImages). */
const PACK_REFILL_FILL = 0.7;
/** The second bin's first size: a square of this many times the frames' padded area. */
const PACK_REFILL_START = 1.25;

/**
 * Places the atlas's images, in their order (largest first), with MaxRectsPacker: in the maxWidth × maxHeight bin; and,
 * when the atlas that gives is under PACK_REFILL_FILL full (many small frames, which the packer spreads over a large bin:
 * a .lpc character's 1 395 pieces came out 714 × 2 028 px, 45 % full), again in a square bin sized to them
 * (PACK_REFILL_START times their padded area, grown 5 % until all fit, within the maximum). The one with fewer texels is
 * kept. An atlas packed well the first time (the Buenos Aires demo's, 83 %) is packed once, as before.
 * DX-ONEPATH step 5: images that do not all fit the bin go on pages, each a maxWidth × maxHeight bin (placeAtlasPages:
 * each image on the first page it fits, a new page when none holds it), the layers of one texture array.
 * @param {Array<{ name: string, width: number, height: number }>} images
 * @param {number} maxWidth a page's
 * @param {number} maxHeight
 * @param {number} padding
 * @returns {{ rects: Array<{ x: number, y: number, width: number, height: number, page: number }>, width: number,
 *   height: number, pages: Array<{ width: number, height: number }> }} width and height: the largest page's (each page's
 *   frames' bounding box in `pages`)
 */
export function packAtlasImages(images, maxWidth, maxHeight, padding) {
  const first = placeAtlasImages(images, maxWidth, maxHeight, padding);
  if (first.failed >= 0) return placeAtlasPages(images, maxWidth, maxHeight, padding);
  let area = 0;
  let widest = 0;
  let tallest = 0;
  for (const d of images) {
    area += (d.width + padding) * (d.height + padding);
    if (d.width > widest) widest = d.width;
    if (d.height > tallest) tallest = d.height;
  }
  if (area >= PACK_REFILL_FILL * first.width * first.height) return first;
  let side = Math.ceil(Math.sqrt(area * PACK_REFILL_START));
  for (;;) {
    const w = Math.min(maxWidth, Math.max(side, widest + padding));
    const h = Math.min(maxHeight, Math.max(side, tallest + padding));
    const next = placeAtlasImages(images, w, h, padding);
    if (next.failed < 0) return next.width * next.height < first.width * first.height ? next : first;
    if (w === maxWidth && h === maxHeight) return first;
    side = Math.ceil(side * 1.05);
  }
}

/**
 * N-488: an atlas's sides are multiples of this (2^6, past its frames' bounding box, transparent), so the GPU's mip
 * levels 1-6 halve it exactly: each texel of a level is the mean of the four under it in the level above, at the same
 * place, wherever a frame sits. With a side that is not (an odd height, say), generateMipmap's floor(size / 2) levels,
 * read through coordinates normalised by the atlas's size, drift against the frames by up to a texel of the level above
 * (most at the far side of the atlas), and a sprite drawn smaller than its frame changed when the atlas only grew a row
 * (light3dCompare ?still=1 at 630 619 px).
 */
export const ATLAS_MIP_ALIGN = 64;

/**
 * N-488: an atlas side of `used` texels (its frames' bounding box) rounded up to ATLAS_MIP_ALIGN, within `max` (a
 * maximum that is not a multiple of it gives the maximum itself).
 * @param {number} used
 * @param {number} max
 * @returns {number}
 */
export function mipAlignedSide(used, max) {
  const aligned = Math.ceil(Math.max(1, used) / ATLAS_MIP_ALIGN) * ATLAS_MIP_ALIGN;
  return aligned <= max ? aligned : Math.max(used, max);
}

/**
 * Every image into a binW × binH bin, in order: the rectangles (page 0) and their bounding box, or the first that did not
 * fit.
 */
function placeAtlasImages(images, binW, binH, padding) {
  const packer = new MaxRectsPacker(binW, binH, padding);
  const rects = new Array(images.length);
  let width = 0;
  let height = 0;
  for (let k = 0; k < images.length; k++) {
    const d = images[k];
    const rect = packer.insert(d.width, d.height);
    if (!rect) return { rects, width, height, failed: k, pages: [{ width, height }] };
    rect.page = 0;
    rects[k] = rect;
    if (rect.x + rect.width > width) width = rect.x + rect.width;
    if (rect.y + rect.height > height) height = rect.y + rect.height;
  }
  return { rects, width, height, failed: -1, pages: [{ width, height }] };
}

/**
 * DX-ONEPATH step 5: the most pages an atlas has: the layers a texture array is sure to hold (WebGL 2's least
 * MAX_ARRAY_TEXTURE_LAYERS, WebGPU's default maxTextureArrayLayers), and what the texture table's page keeps exactly
 * (instancedSpriteBatch.js TEX_LUT_PAGE_STRIDE).
 */
export const ATLAS_MAX_PAGES = 256;

/**
 * DX-ONEPATH step 5: images on pages of binW × binH, in order: each on the first page it fits (a page that refused an
 * image at least as wide and as tall is not asked again: its free space only shrinks), a new page when none holds it.
 * @returns {{ rects: Array<{ x: number, y: number, width: number, height: number, page: number }>, width: number,
 *   height: number, pages: Array<{ width: number, height: number }> }}
 */
export function placeAtlasPages(images, binW, binH, padding) {
  const pages = [];
  const rects = new Array(images.length);
  for (let k = 0; k < images.length; k++) {
    const d = images[k];
    let rect = null;
    for (let p = 0; p < pages.length && rect === null; p++) {
      const page = pages[p];
      if (d.width >= page.refusedW && d.height >= page.refusedH) continue;
      rect = page.packer.insert(d.width, d.height);
      if (rect === null) {
        // The smallest refusal kept: what it refused, anything as large is refused too.
        if (d.width * d.height < page.refusedW * page.refusedH) {
          page.refusedW = d.width;
          page.refusedH = d.height;
        }
      } else {
        rect.page = p;
      }
    }
    if (rect === null) {
      const page = { packer: new MaxRectsPacker(binW, binH, padding), width: 0, height: 0, refusedW: INF_SIDE, refusedH: INF_SIDE };
      rect = page.packer.insert(d.width, d.height);
      if (rect === null) {
        throw new Error(`The atlas cannot hold "${d.name}" (${d.width}x${d.height} px): its pages are ${binW}x${binH} ` +
          '(assets.maxAtlasWidth and maxAtlasHeight, within the GPU\'s largest texture).');
      }
      rect.page = pages.length;
      pages.push(page);
      if (pages.length > ATLAS_MAX_PAGES) {
        throw new Error(`The atlas needs more than ${ATLAS_MAX_PAGES} pages of ${binW}x${binH} px, the most a texture array holds.`);
      }
    }
    rects[k] = rect;
    const page = pages[rect.page];
    if (rect.x + rect.width > page.width) page.width = rect.x + rect.width;
    if (rect.y + rect.height > page.height) page.height = rect.y + rect.height;
  }
  let width = 0;
  let height = 0;
  for (const page of pages) {
    if (page.width > width) width = page.width;
    if (page.height > height) height = page.height;
  }
  return { rects, width, height, pages: pages.map((page) => ({ width: page.width, height: page.height })) };
}

/** A refusal's side before any (placeAtlasPages): larger than any image. */
const INF_SIDE = Infinity;

/**
 * Create a unified BigAtlas from individual images and spritesheets
 * This combines all textures into a single atlas for optimal rendering performance
 *
 * @param {Object} assetsConfig - Asset configuration
 * @param {Object} options - Packing options from config.assets
 * @param {number} options.maxAtlasWidth - Maximum atlas width (default: 4096)
 * @param {number} options.maxAtlasHeight - Maximum atlas height (default: 4096)
 * @param {number} options.atlasPadding - Padding between sprites (default: 2)
 * @param {boolean} options.trimImages - Trim transparent pixels from individual images (default: true)
 * @param {number} options.trimAlphaThreshold - Alpha threshold for trimming (default: 0)
 * @param {boolean} [options.keepMapsTexels] - DX-MAPS: also return the twin page's texels as they are (`mapsTexels`),
 *   for the bake: its canvas stores premultiplied alpha, which loses a height under a low A (default: false)
 * @param {number} [options.sceneHeightScaleY] - DX-MAPCAMERA: the scene camera's heightScaleY (cameraView.js
 *   resolveHeightScaleY of config.camera): a sheet drawn for another camera (its artCamera) has its heights scaled to it
 *   (spriteMaps.js artCameraHeightScale); NaN (no camera), none is
 * @param {number} [options.sceneFloorScaleY] - DX-PRISM: the scene camera's floorScaleY (resolveFloorScaleY), the floor an
 *   isometric sheet without an artCamera was drawn on; NaN (no camera): its prisms are not inferred
 * @param {Array<{ name: string, image: CanvasImageSource & { width: number, height: number }, unshaded?: boolean,
 *   }>} options.builtins - the built-in textures (atlasBuiltins.js drawBuiltinTextures, as canvases
 *   or their ImageBitmaps), in their order; their unshaded marks are DX-GLOWRADIUS's unshadedGlows
 * @param {boolean} [options.decals] - also read every frame's pixels for the decal textures (atlasFrames.js
 *   decalTexturesOfPages), from the atlas drawn here
 * @param {boolean} [options.mapsCanvas] - the twin page as a 2D canvas too (default: true); false returns its texels alone
 *   (with keepMapsTexels), as the renderer's bitmap is made from them
 * @returns {Promise<{ canvases: Array<HTMLCanvasElement | OffscreenCanvas>, mapsCanvas: HTMLCanvasElement | OffscreenCanvas | null,
 *   mapsTexels: Uint8ClampedArray | null, mapsSize: { w: number, h: number } | null, atlas: import('./atlasTables.js').AtlasTables,
 *   json: object, decals: Record<number, object> | null }>} atlas: what the engine reads; json: the same described by name
 *   (TexturePacker's fields), which the tests read
 */
export async function buildBigAtlas(
  assetsConfig,
  options = {}
) {
  // Merge with defaults
  const {
    maxAtlasWidth = ASSETS_DEFAULTS.maxAtlasWidth,
    maxAtlasHeight = ASSETS_DEFAULTS.maxAtlasHeight,
    atlasPadding = ASSETS_DEFAULTS.atlasPadding,
    trimImages = ASSETS_DEFAULTS.trimImages,
    trimAlphaThreshold = ASSETS_DEFAULTS.trimAlphaThreshold,
    keepMapsTexels = false,
    sceneHeightScaleY = NaN,
    sceneFloorScaleY = NaN,
    builtins = [],
    decals = false,
    mapsCanvas: wantMapsCanvas = true,
  } = options;

  debugWorkerLog('🎨 Creating BigAtlas from assets...');
  if (trimImages) {
    debugWorkerLog(`  📐 Trimming enabled (alpha threshold: ${trimAlphaThreshold})`);
  }

  const maxWidth = maxAtlasWidth;
  const maxHeight = maxAtlasHeight;
  const padding = atlasPadding;

  const frames = {};
  const animations = {
    _empty: ['_empty'],
  };
  const imagesToPack = [];
  const proxySheets = {}; // Track proxy sheet metadata

  // Load individual images (these become single-frame "animations")
  const individualImagePromises = [];
  for (const [name, url] of Object.entries(assetsConfig)) {
    if (name === 'spritesheets' || typeof url !== 'string') continue;

    individualImagePromises.push(
      loadImage(url).then((img) => {
        let sourceImg = img;
        let width = img.width;
        let height = img.height;
        let trimInfo = null;
        let trimResult = null;
        // DX-ATLASDEDUP: its texels' hash (atlasDedup.js), from the pixels the trim read; -1 (fully transparent): none.
        let texelHash = -1;

        // Apply trimming to individual images (not spritesheet frames)
        if (trimImages) {
          trimResult = trimImage(img, trimAlphaThreshold);
          if (trimResult) {
            const b = trimResult.bounds;
            texelHash = hashTexels(texelWords(trimResult.pixels), img.width, b.x, b.y, b.width, b.height);
            if (trimResult.wasTrimmed) {
              sourceImg = trimResult.canvas;
              width = trimResult.bounds.width;
              height = trimResult.bounds.height;
              trimInfo = trimResult.bounds;
              debugWorkerLog(
                `  ✅ Loaded image: ${name} (${img.width}x${img.height} → ${width}x${height} trimmed)`
              );
            } else {
              debugWorkerLog(`  ✅ Loaded image: ${name} (${img.width}x${img.height})`);
            }
          } else {
            // Fully transparent image - still add it but warn
            console.warn(`  ⚠️ Image "${name}" is fully transparent`);
          }
        } else {
          debugWorkerLog(`  ✅ Loaded image: ${name} (${img.width}x${img.height})`);
          texelHash = hashTexels(texelWords(readImagePixels(img)), img.width, 0, 0, img.width, img.height);
        }
        // N-530: its base, measured as a sheet frame's is (frameBase.js), over the part drawn (the trimmed rectangle, which
        // its anchor is a fraction of): a light's card stands on the base's edge towards the light, and baseRadius corrects
        // it. Without a trim's pixels (trimImages false, a transparent image) none: the card stands on its lowest row.
        const base = trimResult ? standingBaseOf(trimResult.pixels, trimResult.bounds) : null;
        // DX-LATHE: its lathe profile, from the same pixels and base.
        const lathe = trimResult ? latheProfileOf(rectOpaque(trimResult.pixels, trimResult.bounds.x, trimResult.bounds.y), trimResult.bounds.width, trimResult.bounds.height, base) : null;

        imagesToPack.push({
          name: name,
          sourceImg: sourceImg,     // Trimmed canvas or original image
          sourceRect: null,         // null = use entire source
          width: width,
          height: height,
          // For trimmed images, sourceSize = trimmed size (anchors relative to visible content)
          sourceX: 0,
          sourceY: 0,
          sourceWidth: width,
          sourceHeight: height,
          isSpritesheetFrame: false,
          trimInfo: trimInfo,       // Store trim info for debugging
          // H-EDGE: what its alphas hold (frameBase.js FRAME_SOFT, FRAME_HALF), from the trim's scan; E-448: its solid
          // texels.
          texels: trimImages && trimResult ? trimResult.bounds.kinds : undefined,
          solidTexels: trimImages && trimResult ? trimResult.bounds.solid : undefined,
          // E-576: its largest solid rectangle (the inner draw's, opaquePass.js opaqueInnerWgsl), from the trim's scan.
          solidRect: trimImages && trimResult ? trimResult.bounds.solidRect : undefined,
          // DX-ATLASDEDUP (atlasDedup.js markSharedPictures): its file, its texels' hash, the frame whose rectangle it takes.
          sourceUrl: url,
          texelHash,
          aliasOf: null,
          // N-530: where it stands (DX-SHADOW3D's base, as a sheet frame's).
          base,
          lathe,
        });

        // Create a single-frame "animation" for this image
        animations[name] = [name];
      })
    );
  }

  // Load spritesheets
  const spritesheetPromises = [];
  if (assetsConfig.spritesheets) {
    for (const [sheetName, config] of Object.entries(assetsConfig.spritesheets)) {
      spritesheetPromises.push(
        loadSpritesheet(sheetName, config).then((sheetData) => {
          const { img, jsonData, unshaded = false, artCamera = null } = sheetData;
          let maps = sheetData.maps;
          const excluded = config.excludeAnimations || [];

          // 1. Determine which animations and frames are actually needed
          const requiredFrames = new Set();
          const animationsToProcess = [];

          if (jsonData.animations) {
            for (const [animName, frameList] of Object.entries(jsonData.animations)) {
              if (excluded.includes(animName)) continue;
              animationsToProcess.push({ animName, frameList });
              for (const f of frameList) requiredFrames.add(f);
            }
          } else {
            // If no animations defined, keep all frames
            for (const f of Object.keys(jsonData.frames)) requiredFrames.add(f);
          }

          // Create proxy sheet entry with its own index space
          proxySheets[sheetName] = {
            isProxy: true,
            targetSheet: 'bigAtlas',
            prefix: `${sheetName}_`,
            animations: {},
            indexToName: {},
          };
          // DX-DIRSPRITE: the directions its json declares (an exporter writes them); the scene builds the table.
          const jsonDirections = jsonData.directions ?? jsonData.meta?.directions;
          if (jsonDirections !== undefined) proxySheets[sheetName].directionsSpec = jsonDirections;
          // B3: a character's sheet, whose animations a texture column need not name.
          if (config.pieces) proxySheets[sheetName].pieces = true;
          // DX-MAPCAMERA: the camera its pictures and maps were drawn for, on its proxy (every worker gets the proxies:
          // SpriteSheetRegistry.artCameraOf), and its heights scaled to the scene's camera.
          if (artCamera !== null) {
            proxySheets[sheetName].artCamera = { floorScaleY: artCamera.floorScaleY, heightScaleY: artCamera.heightScaleY };
            const k = maps ? artCameraHeightScale(artCamera, sceneHeightScaleY) : 1;
            if (k !== 1) {
              maps.heightScale = k;
              maps.key += `|${k}`;
            }
          }

          // The sheet's pixels under the frames it keeps, read back once: each frame's trim is found in them, and a trimmed
          // frame is drawn into the atlas straight from the sheet, through its trimmed rectangle. A readback and a canvas a
          // frame cost 0.6 s of main thread for the Buenos Aires demo's 4 386 frames.
          // DX-ATLASDEDUP: with trimming off the same read is made for the frames' hashes alone (hashPixels).
          let sheetPixels = null;
          let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
          for (const [frameName, frameData] of Object.entries(jsonData.frames)) {
            if (!requiredFrames.has(frameName)) continue;
            const fr = frameData.frame;
            if (fr.x < rx0) rx0 = fr.x;
            if (fr.y < ry0) ry0 = fr.y;
            if (fr.x + fr.w > rx1) rx1 = fr.x + fr.w;
            if (fr.y + fr.h > ry1) ry1 = fr.y + fr.h;
          }
          const read = rx1 > rx0 ? readImagePixels(img, rx0, ry0, rx1 - rx0, ry1 - ry0) : null;
          if (trimImages) sheetPixels = read;

          // DX-PRISM: an isometric sheet's frames read as the prisms they show (prismInference.js): their height and normal
          // maps made here, in the same region as the pixels read, then taken as a sheet's own maps are (paintMapsPage).
          const prism = config.isometricPrism === true
            ? prismSheet(sheetName, read, maps, artCamera, sceneFloorScaleY, sceneHeightScaleY)
            : null;
          if (prism !== null) maps = prism.maps;

          // DX-ATLASDEDUP: each frame's texels hashed (atlasDedup.js); two frames of this sheet on one rectangle, or whose
          // texels are equal (compared here, the pixels in hand), share it. A sheet with maps leaves the compare to
          // markSharedPictures, which compares the maps too. A frame past the sheet's edge, or off whole pixels (N-520), is
          // not hashed.
          const hashPixels = read;
          const words = hashPixels !== null ? texelWords(hashPixels) : null;
          const sheetUrl = typeof config.png === 'string' ? config.png : null;
          const onRect = new Map();
          const byHash = new Map();

          // Stats for logging
          let trimmedCount = 0;
          let savedPixels = 0;
          let rotatedFrame = null;

          // DX-SHADOW3D: each frame's footprint (floor px around its anchor), when the sheet's json has them: a render's
          // solid sweeps its cells north to it (sunShadowMap.js), as the light bench's heightmap did.
          const footprints = jsonData.meta?.footprints ?? jsonData.meta?.light3d?.footprints ?? null;
          // How its renders cast the sun's shadow: 'sprite', their card (the frame the sun sees); else their solid.
          const sunCard = (jsonData.meta?.shadowCast?.sun ?? jsonData.meta?.light3d?.cast?.sun) === 'sprite';
          let frameOrdinal = -1;

          // 2. Extract and optionally trim each frame
          for (const [frameName, frameData] of Object.entries(jsonData.frames)) {
            frameOrdinal++;
            if (!requiredFrames.has(frameName)) continue;

            const prefixedName = `${sheetName}_${frameName}`;
            const frame = frameData.frame;
            const originalW = frame.w;
            const originalH = frame.h;
            const whole = exportedFrame(frameData);
            if (frameData.rotated === true) rotatedFrame = frameName;

            // Default: no trimming
            let packedWidth = originalW;
            let packedHeight = originalH;
            let trimOffsetX = 0;
            let trimOffsetY = 0;
            let trimmed = false;

            // DX-SHADOW3D: where the frame stands (frameBase.js), from the pixels the trim reads anyway.
            let base = null;
            // DX-LATHE: its lathe profile, from the same alpha test (a character's pieces cast their card: none).
            let lathe = null;
            if (sheetPixels) {
              const drawn = rectOpaque(sheetPixels, frame.x, frame.y);
              const opaque = whole.w === originalW && whole.h === originalH ? drawn : exportedOpaque(drawn, whole, originalW, originalH);
              base = measureStandingBase(opaque, whole.w, whole.h);
              if (!config.pieces) lathe = latheProfileOf(opaque, whole.w, whole.h, base);
            }

            let trimBounds = null;
            if (sheetPixels) {
              trimBounds = getTrimBoundsInPixels(sheetPixels, frame.x, frame.y, originalW, originalH, trimAlphaThreshold);

              if (trimBounds && (trimBounds.width < originalW || trimBounds.height < originalH)) {
                packedWidth = trimBounds.width;
                packedHeight = trimBounds.height;
                trimOffsetX = trimBounds.x;
                trimOffsetY = trimBounds.y;
                trimmed = true;
                trimmedCount++;
                savedPixels += (originalW * originalH) - (packedWidth * packedHeight);
              }
            }

            // DX-PRISM: its prism around the anchor it is drawn on (its pivot, else the sprites' default, 0.5, 1).
            let prismFootprint = null;
            if (prism !== null) {
              prism.spec.anchorX = ((frameData.pivot ? frameData.pivot.x : 0.5) * whole.w - whole.x) / originalW;
              prism.spec.anchorY = ((frameData.pivot ? frameData.pivot.y : 1) * whole.h - whole.y) / originalH;
              const shown = inferPrism(read, frame, trimBounds, prism.spec, prism.pixels);
              if (shown !== null) prismFootprint = shown.footprint;
            }

            const entry = {
              name: prefixedName,
              // A frame is drawn from the sheet: the trimmed part of it, when it was trimmed
              sourceImg: img,
              sourceRect: trimmed
                ? { x: frame.x + trimOffsetX, y: frame.y + trimOffsetY, w: packedWidth, h: packedHeight }
                : frame,
              width: packedWidth,
              height: packedHeight,
              // PixiJS trim metadata: offset within original frame
              sourceX: trimOffsetX,
              sourceY: trimOffsetY,
              // The frame it was exported from (for anchor calculations), and where its sheet's rectangle lies in it.
              sourceWidth: whole.w,
              sourceHeight: whole.h,
              exportedX: whole.x,
              exportedY: whole.y,
              pivot: frameData.pivot,
              isSpritesheetFrame: true,
              isTrimmed: trimmed,
              // DX-MAPS: the sheet's height and normal maps (one object per sheet), read through the same sourceRect.
              maps,
              // E-496: the frame's rectangle in its sheet, untrimmed: sheets naming the same map files share the twin's
              // rectangle of a frame at the same place (_paintMapsPage).
              frameRect: frame,
              // The sheet's pixels the trim read (null without a trim): the twin page cuts the frame's colour from them
              // instead of reading the sheet back again.
              sheetPixels: maps ? sheetPixels : null,
              // DX-UNSHADED: no light touches the sheet's pixels (its json frame's `unshaded`, the maps table's mark);
              // H-EDGE: its frames may draw their solid pixels in DX-DEPTH's edge pass (FRAME_GLOW).
              unshaded,
              glow: unshaded,
              // DX-SHADOW3D: its base in its own pixels (untrimmed); a render's lowest contact replaces it (_paintMapsPage).
              base,
              lathe,
              // H-EDGE: what the drawn part's alphas hold (frameBase.js FRAME_SOFT, FRAME_HALF), from the pixels the trim read.
              texels: sheetPixels
                ? frameAlphaKinds(sheetPixels, frame.x + trimOffsetX, frame.y + trimOffsetY, packedWidth, packedHeight)
                : undefined,
              // E-448: its solid texels, which the opaque pass's cover counts.
              solidTexels: sheetPixels
                ? frameSolidTexels(sheetPixels, frame.x + trimOffsetX, frame.y + trimOffsetY, packedWidth, packedHeight)
                : undefined,
              // E-576: its largest solid rectangle, the inner draw's (opaquePass.js opaqueInnerWgsl).
              solidRect: sheetPixels
                ? frameSolidRect(sheetPixels, frame.x + trimOffsetX, frame.y + trimOffsetY, packedWidth, packedHeight) ?? undefined
                : undefined,
              footprint: prismFootprint ?? (Array.isArray(footprints) ? readFootprint(footprints[frameOrdinal]) : null),
              // DX-PRISM: a prism was inferred: it stands on its contact as a render does (paintMapsPage).
              prism: prismFootprint !== null,
              sunCard,
              renderDirections: isRenderDirections(config.directions ?? jsonDirections),
              // The floor its picture was drawn on (its art camera's floorScaleY; 0: the scene's own).
              artFloor: artCamera !== null ? artCamera.floorScaleY : 0,
              // DX-ATLASDEDUP (atlasDedup.js markSharedPictures): its sheet's file, its texels' hash, the frame whose
              // rectangle it takes.
              sourceUrl: sheetUrl,
              texelHash: -1,
              aliasOf: null,
            };
            const sx = frame.x + trimOffsetX;
            const sy = frame.y + trimOffsetY;
            if (words !== null && packedWidth > 0 && packedHeight > 0 && onWholePixels(sx, sy, packedWidth, packedHeight)
              && insideRegion(hashPixels, sx, sy, packedWidth, packedHeight)) {
              const rectKey = `${sx},${sy},${packedWidth},${packedHeight}`;
              const same = onRect.get(rectKey);
              if (same !== undefined) {
                entry.texelHash = same.texelHash;
                entry.aliasOf = same;
              } else {
                onRect.set(rectKey, entry);
                const ox = sx - hashPixels.x;
                const oy = sy - hashPixels.y;
                entry.texelHash = hashTexels(words, hashPixels.width, ox, oy, packedWidth, packedHeight);
                if (!maps) {
                  const key = `${packedWidth}x${packedHeight}:${entry.texelHash}`;
                  const list = byHash.get(key);
                  if (list === undefined) byHash.set(key, [entry]);
                  else {
                    for (const c of list) {
                      const cx = c.sourceRect.x - hashPixels.x;
                      const cy = c.sourceRect.y - hashPixels.y;
                      if (sameTexels(words, hashPixels.width, cx, cy, words, hashPixels.width, ox, oy, packedWidth, packedHeight)) {
                        entry.aliasOf = c;
                        break;
                      }
                    }
                    if (entry.aliasOf === null) list.push(entry);
                  }
                }
              }
            }
            imagesToPack.push(entry);
          }

          if (rotatedFrame !== null) {
            console.warn(`[assets] "${sheetName}": ${rotatedFrame} lies turned in the sheet (rotated: true), and frames are drawn as they lie. Export it without rotation.`);
          }

          // 3. Map included animations with prefixed names
          let proxyIndex = 0;
          for (const { animName, frameList } of animationsToProcess) {
            const prefixedAnimName = `${sheetName}_${animName}`;
            animations[prefixedAnimName] = frameList.map((f) => `${sheetName}_${f}`);

            proxySheets[sheetName].animations[animName] = {
              originalName: animName,
              prefixedName: prefixedAnimName,
              index: proxyIndex,
            };
            proxySheets[sheetName].indexToName[proxyIndex] = animName;
            proxyIndex++;
          }

          const totalFrames = requiredFrames.size;
          const savedKB = Math.round(savedPixels * 4 / 1024); // 4 bytes per pixel (RGBA)
          if (trimImages && trimmedCount > 0) {
            debugWorkerLog(
              `  ✅ Loaded spritesheet: ${sheetName} (${totalFrames} frames, ${trimmedCount} trimmed, ~${savedKB}KB saved)`
            );
          } else {
            debugWorkerLog(
              `  ✅ Loaded spritesheet: ${sheetName} (${totalFrames}/${Object.keys(jsonData.frames).length
              } frames, ${animationsToProcess.length} animations)`
            );
          }
        })
      );
    }
  }

  // Wait for all assets to load
  await Promise.all([...individualImagePromises, ...spritesheetPromises]);
  // SST-0: every source fetched, decoded and read back (trim, base, texels).
  loadMark('atlas sources');

  // Loads finish in network order; ids and indices must not (see orderAtlasByDeclaration).
  orderAtlasByDeclaration(assetsConfig, imagesToPack, animations, proxySheets);

  // The built-in textures (atlasBuiltins.js), after the scene's assets: _empty is animation index 0, so an accidental
  // textureId 0 draws nothing; DX-GLOWRADIUS: the glows unshaded where the halos join the entities (unshadedGlows).
  const builtinEntry = (b) => ({
    name: b.name,
    ...(b.unshaded !== undefined ? { unshaded: b.unshaded } : {}),
    sourceImg: b.image,
    sourceRect: null,
    width: b.image.width,
    height: b.image.height,
    sourceX: 0,
    sourceY: 0,
    sourceWidth: b.image.width,
    sourceHeight: b.image.height,
    isSpritesheetFrame: false,
    sourceUrl: null,
    texelHash: -1,
    aliasOf: null,
  });
  for (const b of builtins) {
    imagesToPack.push(builtinEntry(b));
    if (b.name !== '_empty') animations[b.name] = [b.name];
  }
  putPiecesLast(assetsConfig.spritesheets, animations, proxySheets);

  // DX-ATLASDEDUP: frames that show the same picture (atlasDedup.js), grouped in declaration order: each group's first is
  // packed and drawn, the others take its rectangle.
  const shared = markSharedPictures(imagesToPack, readImagePixels);
  if (shared.aliases > 0) {
    debugWorkerLog(`  🧩 Shared pictures: ${shared.aliases} frames show ${shared.pictures} pictures other frames show, ~${Math.round(shared.texels * 4 / 1024)}KB saved`);
  }

  // Sort images by size (largest first) for better packing
  imagesToPack.sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height));
  const packing = shared.aliases > 0 ? imagesToPack.filter((d) => d.aliasOf === null) : imagesToPack;

  // No need to wait for intermediate images anymore!
  // We now store references to source images and draw directly to final atlas.

  debugWorkerLog(`🎨 Packing ${packing.length} images into atlas...`);
  loadMark('atlas pack');

  // Pack all images (packAtlasImages: a second, content-sized bin when the first packs them loosely).
  const placement = packAtlasImages(packing, maxWidth, maxHeight, padding);
  // N-488: its sides at multiples of ATLAS_MIP_ALIGN, so its mip levels do not depend on its size. DX-ONEPATH step 5:
  // each page's own; the texture array's are the largest page's (every frame's UV is over them).
  const pageSizes = placement.pages.map((p) => ({ w: mipAlignedSide(p.width, maxWidth), h: mipAlignedSide(p.height, maxHeight) }));
  const actualWidth = mipAlignedSide(placement.width, maxWidth);
  const actualHeight = mipAlignedSide(placement.height, maxHeight);
  let totalTrimmed = 0;
  let totalPixelsSaved = 0;
  for (let k = 0; k < packing.length; k++) packing[k].rect = placement.rects[k];

  for (let k = 0; k < imagesToPack.length; k++) {
    const imgData = imagesToPack[k];
    // An alias's rectangle is its group's first frame's (its own trim offset, sizes and pivot below).
    const rect = imgData.aliasOf !== null ? imgData.aliasOf.rect : imgData.rect;

    // Determine if this frame was trimmed (packed size differs from original size)
    const isTrimmed = imgData.width !== imgData.sourceWidth || imgData.height !== imgData.sourceHeight;
    if (isTrimmed) {
      totalTrimmed++;
      totalPixelsSaved += (imgData.sourceWidth * imgData.sourceHeight) - (imgData.width * imgData.height);
    }

    frames[imgData.name] = {
      frame: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      // DX-ONEPATH step 5: its page (the texture array's layer), written past the first.
      ...(rect.page > 0 ? { page: rect.page } : {}),
      rotated: false,
      trimmed: isTrimmed,
      spriteSourceSize: {
        x: imgData.sourceX + (imgData.exportedX || 0),
        y: imgData.sourceY + (imgData.exportedY || 0),
        w: imgData.width,
        h: imgData.height,
      },
      sourceSize: { w: imgData.sourceWidth, h: imgData.sourceHeight },
    };

    if (imgData.pivot) {
      frames[imgData.name].pivot = imgData.pivot;
    }

    imgData.rect = rect;
  }

  // An atlas past 4096 a side is only possible when the scene raised maxAtlasWidth/Height past it (the packer stays
  // within them): its own choice, which the keys' docs (ASSETS_DEFAULTS) explain. It warned on every load, so a demo
  // mode packing 8190 px (Predator ?light3d=1) started with a warning.

  // The atlas's pixels: each frame drawn from its source at its rectangle (composeList: what a renderer composing the
  // atlas on the GPU draws). willReadFrequently: the decal textures read it back.
  loadMark('atlas draw');
  const canvases = [];
  const contexts = [];
  for (let p = 0; p < pageSizes.length; p++) {
    const { w, h } = pageSizes[p];
    const compose = atlasComposeList(imagesToPack, w, h, p);
    const canvas = makeCanvas2d(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);
    drawComposeList(ctx, compose);
    canvases.push(canvas);
    contexts.push(ctx);
  }

  // DX-MAPS: the twin page, when a sheet has maps; the bake asks for its texels too (keepMapsTexels). E-496: the page
  // holds the frames with maps alone, each frame's window in its json frame (`maps`), its size in meta.mapsSize.
  const format = twinFormatFor(imagesToPack);
  loadMark('atlas maps');
  const twinPacked = format !== 'heightAndNormal';
  const twinA = paintMapsPage(imagesToPack, maxWidth, maxHeight, keepMapsTexels || twinPacked || !wantMapsCanvas, wantMapsCanvas && !twinPacked);
  // E-497: the page in its format (the windows stay in full-resolution texels; the shaders read through the format).
  const twin = twinA !== null && twinPacked ? twinPageIn(twinA, format, keepMapsTexels || !wantMapsCanvas, wantMapsCanvas) : twinA;
  const mapsCanvas = twin !== null ? twin.canvas : null;
  const mapsTexels = twin !== null ? twin.texels : null;
  if (twin !== null) {
    for (const d of imagesToPack) {
      if (!d.mapsAt || !frames[d.name]) continue;
      // Its marks: heights (a height map), relief (DX-RELIEF: a relief map and no height map).
      const at = { x: d.mapsAt.x, y: d.mapsAt.y };
      if (d.maps.heightImg) at.heights = true;
      else if (d.maps.reliefImg) at.relief = true;
      frames[d.name].maps = at;
    }
  }
  // DX-UNSHADED: an unshaded sheet's frames say so in their json frame (the maps table's mark), without a twin page.
  for (const d of imagesToPack) {
    if (d.unshaded === true && frames[d.name]) frames[d.name].unshaded = true;
  }
  // DX-SHADOW3D: each frame's base travels with its rectangle (the Pixi worker writes it into the texture table).
  for (const d of imagesToPack) {
    const b = d.base;
    if (!b || !frames[d.name]) continue;
    // N-412: a render with no height map (its frames drawn from many directions, a light shown the frame it sees) stands
    // on its lowest opaque row, that far from its anchor towards the light, as a render with one stands on its contact;
    // measured as a picture of one view, its card stood that far towards the camera, and a barn's or a car's shadow
    // came out below it. It casts its card for every light (no heights to build columns from).
    if (b.contact === undefined && d.renderDirections && !d.maps?.heightImg) {
      frames[d.name].base = { contact: b.bottom - 0.5, heightPerRow: -1, card: true, mapless: true };
      if (d.artFloor > 0) frames[d.name].base.artFloor = d.artFloor;
      continue;
    }
    frames[d.name].base = b.contact >= 0
      ? (d.sunCard ? { contact: b.contact, heightPerRow: b.heightPerRow, card: true } : { contact: b.contact, heightPerRow: b.heightPerRow })
      : { cx: b.cx, rx: b.rx, ry: b.ry };
    // A render's card is worked out on the floor its picture was drawn on (the Pixi worker's texture table, pre-render's turn).
    if (b.contact >= 0 && d.artFloor > 0) frames[d.name].base.artFloor = d.artFloor;
    // A render with its footprint casts its solid swept north to it (the Pixi worker's footprint texture).
    if (b.contact >= 0 && d.footprint) frames[d.name].footprint = d.footprint;
  }
  // DX-LATHE: each frame's lathe profile (latheProfile.js), to half a px: the Pixi worker writes it by texture id.
  for (const d of imagesToPack) {
    if (d.lathe && frames[d.name]) frames[d.name].lathe = Array.from(d.lathe, (v) => Math.round(v * 2) / 2);
  }
  // H-EDGE: what each frame's texels hold, in its base too (the texture table keeps them a frame).
  markFrameTexels(frames, imagesToPack);

  // The individual textures' names, which the page registers as spritesheet ids (setSpritesheet("ball") works for a
  // static texture).
  const individualTextures = [];
  for (const [name, url] of Object.entries(assetsConfig)) {
    if (name === 'spritesheets' || typeof url !== 'string') continue;
    individualTextures.push(name);
  }

  const atlasJson = {
    frames: frames,
    animations: animations,
    meta: {
      image: 'bigAtlas.png',
      format: 'RGBA8888',
      // The texture array's size; DX-ONEPATH step 5: each page's (its picture's) in `pages`, a frame's page in its frame.
      size: { w: actualWidth, h: actualHeight },
      pages: pageSizes.map((p) => ({ w: p.w, h: p.h })),
      scale: 1,
      proxySheets,
      individualTextures,
      maps: twin !== null,
      // E-496: the twin page's own size (each frame's window in it: its json frame's `maps`).
      ...(twin !== null ? { mapsSize: { w: twin.width, h: twin.height } } : {}),
      // E-497: the twin page's format, when it is not heightAndNormal (the renderer's setTwinFormat).
      ...(twin !== null && format !== 'heightAndNormal' ? { mapsFormat: format } : {}),
      // DX-UNSHADED: a sheet is unshaded (assets or its json's meta.unshaded): the Pixi worker runs the unshaded pass.
      unshaded: imagesToPack.some((d) => d.unshaded === true),
    },
  };

  // Log creation summary with trim stats
  const frameCount = Object.keys(frames).length;
  const animCount = Object.keys(animations).length;
  const savedKB = Math.round(totalPixelsSaved * 4 / 1024); // 4 bytes per RGBA pixel

  const pagesText = pageSizes.length > 1 ? ` (${pageSizes.length} pages)` : '';
  if (trimImages && totalTrimmed > 0) {
    debugWorkerLog(
      `✅ BigAtlas created: ${actualWidth}x${actualHeight}${pagesText} with ${frameCount} frames (${packing.length} pictures), ${animCount} animations\n` +
      `   📐 Trimming: ${totalTrimmed}/${frameCount} frames trimmed, ~${savedKB}KB saved`
    );
  } else {
    debugWorkerLog(
      `✅ BigAtlas created: ${actualWidth}x${actualHeight}${pagesText} with ${frameCount} frames, ${animCount} animations`
    );
  }
  // The decal textures, from the pages drawn here: every frame read once, from its own page.
  const atlas = atlasTablesOf(atlasJson);
  const decalTextures = decals ? decalTexturesOfPages(atlas, contexts) : null;
  loadMark('atlas built');

  return {
    // DX-ONEPATH step 5: a canvas a page, in page order.
    canvases,
    mapsCanvas,
    mapsTexels: twin !== null ? mapsTexels : null,
    mapsSize: twin !== null ? { w: twin.width, h: twin.height } : null,
    atlas,
    json: atlasJson,
    decals: decalTextures,
  };
}

/**
 * The draws that compose a packed atlas, in pack order: each placed frame's source (an image, a sheet, a canvas or their
 * ImageBitmap) and the rectangle of it drawn at the frame's rectangle, at 1:1; a frame that takes another's rectangle
 * (DX-ATLASDEDUP, `aliasOf`) none. The CPU path draws them into a 2D canvas
 * (drawComposeList); a renderer composing the atlas on the GPU draws the same list into an empty texture of
 * width × height (each source uploaded once, each draw a copy of its rectangle).
 * @param {Array<{ rect?: { x: number, y: number, width: number, height: number }, sourceImg: object,
 *   sourceRect: { x: number, y: number, w: number, h: number } | null, aliasOf?: object | null }>} imagesToPack
 * @param {number} width
 * @param {number} height
 * @param {number} [page] DX-ONEPATH step 5: the page whose frames are drawn (a rect's `page`, 0 without one)
 * @returns {{ width: number, height: number, sources: object[], draws: Int32Array }} draws: 7 ints a draw, (source index,
 *   sx, sy, w, h, dx, dy)
 */
export function atlasComposeList(imagesToPack, width, height, page = 0) {
  const sources = [];
  const index = new Map();
  const draws = [];
  for (const d of imagesToPack) {
    // DX-ATLASDEDUP: an alias's picture is drawn by its group's first frame.
    if (!d.rect || d.aliasOf || (d.rect.page | 0) !== page) continue;
    let i = index.get(d.sourceImg);
    if (i === undefined) {
      i = sources.length;
      sources.push(d.sourceImg);
      index.set(d.sourceImg, i);
    }
    const sr = d.sourceRect;
    draws.push(i, sr ? sr.x : 0, sr ? sr.y : 0, d.rect.width, d.rect.height, d.rect.x, d.rect.y);
  }
  return { width, height, sources, draws: Int32Array.from(draws) };
}

/**
 * Draw a compose list into a 2D context, as createBigAtlas drew the atlas before SST-5: a sheet's frame through its
 * source rectangle, an image or canvas whole.
 * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
 * @param {ReturnType<typeof atlasComposeList>} list
 */
export function drawComposeList(ctx, list) {
  const { sources, draws } = list;
  for (let k = 0; k < draws.length; k += 7) {
    const img = sources[draws[k]];
    const w = draws[k + 3];
    const h = draws[k + 4];
    ctx.drawImage(img, draws[k + 1], draws[k + 2], w, h, draws[k + 5], draws[k + 6], w, h);
  }
}

/**
 * DX-MAPS: the atlas's twin page (spriteMaps.js). E-496: it holds the frames with maps alone, not the atlas's whole size:
 * each frame's heights and normals in a rectangle of the page, which frames of sheets naming the same map files share
 * (the same map pixels, at the same place of their sheets: the untrimmed frameRect), the union of their trims, each
 * frame's window in it its own trim (d.mapsAt, its top left in the page). The opaque pixels a shared rectangle holds maps
 * for are those of every frame in it (a frame's own colour still decides what it draws). The rectangles are TWIN_PAD
 * texels apart from each other and from the page's edges, at even texels and with even sizes (the Sobel's taps read
 * zeros past them; E-497's half resolution splits no rectangle). Each sheet's colour and maps are read back once, each
 * frame cut out of them in memory.
 * @param {Array<object>} imagesToPack the atlas's frames (createBigAtlas), placed (`rect`)
 * @param {number} maxWidth the page's width (the atlas's largest; more when the maps do not fit it: placeMapRects)
 * @param {number} maxHeight
 * @param {boolean} [keep] also return the texels as they are (`texels`: the bake, and the packed page's bitmap; its 2D
 *   canvas keeps premultiplied alpha, which loses a height under a low A)
 * @param {boolean} [withCanvas] the page as a 2D canvas too (default: true); false (with keep) leaves canvas null
 * @returns {{ canvas: HTMLCanvasElement|OffscreenCanvas|null, texels: Uint8ClampedArray|null, width: number, height: number }
 *   | null} null when no sheet has maps
 */
export function paintMapsPage(imagesToPack, maxWidth, maxHeight, keep = false, withCanvas = true) {
  const withMaps = imagesToPack.filter((d) => d.maps && d.rect && d.sourceRect);
  if (withMaps.length === 0) return null;
  const read = new Map();
  const pixelsOf = (img) => {
    if (!img) return null;
    let px = read.get(img);
    if (px === undefined) read.set(img, (px = readImagePixels(img)));
    return px;
  };
  // A rectangle of read pixels, a row at a time; outside them transparent.
  const cut = (px, sr) => cutPixels(px, sr.x, sr.y, sr.w, sr.h);
  // A frame's colour: from the pixels its sheet's trim read (they hold every frame it keeps), else its sheet read back.
  const colourPixelsOf = (d) => d.sheetPixels || pixelsOf(d.sourceImg);
  // A sheet's maps say which files they are (_loadSpritesheet's key); maps without one are their own.
  const ids = new Map();
  const keyOf = (maps) => {
    if (typeof maps.key === 'string') return maps.key;
    let id = ids.get(maps);
    if (id === undefined) ids.set(maps, (id = `#${ids.size}`));
    return id;
  };
  const groups = new Map();
  const colours = new Map();
  for (const d of withMaps) {
    const sr = d.sourceRect;
    const w = sr.w | 0;
    const h = sr.h | 0;
    if (w <= 0 || h <= 0 || w !== d.rect.width || h !== d.rect.height) continue;
    const tx = d.sourceX | 0;
    const ty = d.sourceY | 0;
    const fr = d.frameRect || { x: sr.x - tx, y: sr.y - ty, w: d.sourceWidth | 0, h: d.sourceHeight | 0 };
    const key = `${keyOf(d.maps)}|${fr.x},${fr.y},${fr.w},${fr.h}`;
    let g = groups.get(key);
    if (g === undefined) {
      g = { members: [], fr, maps: d.maps, x0: tx, y0: ty, x1: tx + w, y1: ty + h, texels: null, host: null, x: 0, y: 0 };
      groups.set(key, g);
    }
    g.members.push(d);
    if (tx < g.x0) g.x0 = tx;
    if (ty < g.y0) g.y0 = ty;
    if (tx + w > g.x1) g.x1 = tx + w;
    if (ty + h > g.y1) g.y1 = ty + h;
  }
  const placed = [];
  // N-540: the rectangles placed, by their texels' hash: one that holds the same texels takes its place (characters whose
  // bodies are the same drawings, as the colour atlas shares them). 29 whole .lpc characters did not fit 4096 x 4096.
  const byTexels = new Map();
  for (const g of groups.values()) {
    const gw = g.x1 - g.x0;
    const gh = g.y1 - g.y0;
    // The union of its frames' opaque pixels, in the rectangle's own texels.
    const opaque = new Uint8Array(gw * gh);
    for (const d of g.members) {
      const sr = d.sourceRect;
      const color = cut(colourPixelsOf(d), sr);
      colours.set(d, color);
      const mask = opaqueMask(color, sr.w, sr.h);
      const ox = (d.sourceX | 0) - g.x0;
      const oy = (d.sourceY | 0) - g.y0;
      for (let y = 0; y < sr.h; y++) {
        for (let x = 0; x < sr.w; x++) if (mask[y * sr.w + x] !== 0) opaque[(oy + y) * gw + ox + x] = 1;
      }
    }
    const src = { x: g.fr.x + g.x0, y: g.fr.y + g.y0, w: gw, h: gh };
    g.texels = maskTwinTexels({
      opaque,
      height: g.maps.heightImg ? cut(pixelsOf(g.maps.heightImg), src) : null,
      normal: g.maps.normalImg ? cut(pixelsOf(g.maps.normalImg), src) : null,
      relief: g.maps.reliefImg ? cut(pixelsOf(g.maps.reliefImg), src) : null,
      w: gw,
      h: gh,
      maxHeight: g.maps.maxHeight,
      reliefStrength: g.maps.reliefStrength,
      heightScale: g.maps.heightScale ?? 1,
    });
    if (g.texels === null) continue;
    const words = texelWords({ data: g.texels });
    const key = `${gw}x${gh}:${hashTexels(words, gw, 0, 0, gw, gh)}`;
    const alike = byTexels.get(key);
    g.host = alike?.find((h) => sameTexels(texelWords({ data: h.texels }), gw, 0, 0, words, gw, 0, 0, gw, gh)) ?? null;
    if (g.host !== null) {
      g.texels = null;
      continue;
    }
    if (alike) alike.push(g);
    else byTexels.set(key, [g]);
    placed.push(g);
  }
  // DX-SHADOW3D: a render stands on its contact nearest the light (frameBase.js), in its untrimmed frame's rows: its own
  // colour's opaque pixels, its own trim of the heights.
  for (const g of groups.values()) {
    if (!g.maps.heightImg) continue;
    for (const d of g.members) {
      if (!d.renderDirections && d.prism !== true) continue;
      const sr = d.sourceRect;
      const opaque = opaqueMask(colours.get(d), sr.w, sr.h);
      const heights = readHeights(cut(pixelsOf(g.maps.heightImg), sr), sr.w, sr.h, g.maps.maxHeight);
      const k = g.maps.heightScale ?? 1;
      if (k !== 1) for (let p = 0; p < heights.length; p++) heights[p] *= k;
      const isOpaque = (i, j) => opaque[j * sr.w + i] !== 0;
      const heightAt = (i, j) => heights[j * sr.w + i];
      const lowest = measureLowestContact(isOpaque, heightAt, sr.w, sr.h);
      // N-297: and how much of its picture is height, for the card it casts (frameBase.js measureHeightPerRow).
      if (lowest !== null) {
        d.base = { contact: lowest + (d.sourceY | 0) + d.exportedY, heightPerRow: measureHeightPerRow(isOpaque, heightAt, sr.w, sr.h, lowest) };
      }
    }
  }
  if (placed.length === 0) return null;
  const { right, bottom } = placeMapRects(placed, maxWidth, maxHeight);
  const width = evenTexels(right + TWIN_PAD);
  const height = evenTexels(bottom + TWIN_PAD);
  const page = withCanvas || !keep ? makeCanvas2d(width, height) : null;
  const ctx = page !== null ? page.getContext('2d', { willReadFrequently: true }) : null;
  const texels = keep ? new Uint8ClampedArray(width * height * 4) : null;
  for (const g of placed) {
    const gw = g.x1 - g.x0;
    const gh = g.y1 - g.y0;
    if (ctx !== null) ctx.putImageData(new ImageData(g.texels, gw, gh), g.x, g.y);
    if (texels !== null) {
      for (let y = 0; y < gh; y++) texels.set(g.texels.subarray(y * gw * 4, (y + 1) * gw * 4), ((g.y + y) * width + g.x) * 4);
    }
  }
  for (const g of groups.values()) {
    const at = g.host ?? (g.texels !== null ? g : null);
    if (at === null) continue;
    for (const d of g.members) d.mapsAt = { x: at.x + (d.sourceX | 0) - g.x0, y: at.y + (d.sourceY | 0) - g.y0 };
  }
  return { canvas: page, texels, width, height };
}

/** The twin page's largest side: what every WebGPU device and nearly every WebGL2 one hold (scene.js asks the GPU past 4096). */
const TWIN_MAX_SIDE = 8192;

/**
 * Places the twin page's rectangles (`x`, `y` of each), largest side first, in a page of the atlas's largest size, or
 * N-540: while they do not fit it, in one twice as large by its shorter side: the colour atlas takes another page when it
 * is full, and the twin, one page, refused the scene (29 whole lit .lpc characters).
 * @param {Array<{ x0: number, y0: number, x1: number, y1: number, x: number, y: number }>} rects
 * @returns {{ right: number, bottom: number }} the room they took
 */
function placeMapRects(rects, maxWidth, maxHeight) {
  rects.sort((a, b) => Math.max(b.x1 - b.x0, b.y1 - b.y0) - Math.max(a.x1 - a.x0, a.y1 - a.y0));
  let area = 0;
  for (const g of rects) area += (evenTexels(g.x1 - g.x0) + 2 * TWIN_PAD) * (evenTexels(g.y1 - g.y0) + 2 * TWIN_PAD);
  for (let w = maxWidth, h = maxHeight; ; w > h ? (h *= 2) : (w *= 2)) {
    // What its area alone does not hold is not tried: a pack of 50 000 rectangles takes many seconds.
    const took = area <= w * h ? packMapRects(rects, w, h) : null;
    if (took !== null) return took;
    if (Math.min(w, h) * 2 > TWIN_MAX_SIDE) {
      throw new Error(`The height and normal maps do not fit in one ${w}x${h} page: fewer sheets with maps, or smaller ones (a .lpc character's excludedActions leave actions out).`);
    }
  }
}

/** One try of placeMapRects, in a page of `w` x `h`: null when a rectangle finds no room. */
function packMapRects(rects, w, h) {
  const packer = new MaxRectsPacker(w, h, TWIN_PAD);
  let right = 0;
  let bottom = 0;
  for (const g of rects) {
    const r = packer.insert(evenTexels(g.x1 - g.x0), evenTexels(g.y1 - g.y0));
    if (!r) return null;
    g.x = r.x;
    g.y = r.y;
    if (r.x + r.width > right) right = r.x + r.width;
    if (r.y + r.height > bottom) bottom = r.y + r.height;
  }
  return { right, bottom };
}

/**
 * E-519: whether a frame's maps fit 'normalOnly' (a normal map alone).
 * @param {{ heightImg?: unknown, reliefImg?: unknown, normalImg?: unknown }} maps
 */
const normalsAlone = (maps) => !!maps.normalImg && !maps.heightImg && !maps.reliefImg;

/**
 * E-519: the twin page's format for an atlas, by the maps the sheets bring: 'normalOnly' where every frame with maps fits
 * it (a normal map alone: the same picture as heightAndNormal, half the memory, the same GPU time), else
 * 'heightAndNormal'.
 */
export function twinFormatFor(imagesToPack) {
  let any = false;
  for (const d of imagesToPack) {
    if (!d.maps) continue;
    if (!normalsAlone(d.maps)) return 'heightAndNormal';
    any = true;
  }
  return any ? 'normalOnly' : 'heightAndNormal';
}

/**
 * E-497: a heightAndNormal twin page (_paintMapsPage's, with its texels) in another format, its canvas and (`keep`)
 * texels.
 */
export function twinPageIn(twin, format, keep, withCanvas = true) {
  const page = twinPageInFormat(twin.texels, twin.width, twin.height, format);
  let canvas = null;
  if (withCanvas || !keep) {
    canvas = makeCanvas2d(page.width, page.height);
    canvas.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(page.texels, page.width, page.height), 0, 0);
  }
  return { canvas, texels: keep ? page.texels : null, width: page.width, height: page.height };
}

/**
 * H-EDGE: each packed frame's `base.texels` in the atlas's json (frameBase.js FRAME_SOFT, FRAME_HALF, FRAME_GLOW), for
 * the texture table (instancedSpriteBatch.js buildTextureLut): its alphas as the scans found them (d.texels: the frame's
 * drawn rectangle of its sheet, or its image), and FRAME_GLOW when its sheet is unshaded (d.glow: DX-UNSHADED, the
 * sheet's mark). A frame no scan read keeps no key (FRAME_UNSCANNED in the table).
 * @param {Record<string, { base?: object }>} frames the atlas's json frames
 * @param {Array<{ name: string, texels?: number, glow?: boolean }>} imagesToPack
 */
export function markFrameTexels(frames, imagesToPack) {
  for (const d of imagesToPack) {
    const f = frames[d.name];
    if (!f || typeof d.texels !== 'number') continue;
    f.base = { ...(f.base || {}), texels: d.texels | (d.glow === true ? FRAME_GLOW : 0) };
    // E-448: its solid texels (alpha 255), which the opaque pass's cover counts.
    if (typeof d.solidTexels === 'number') f.base.solidTexels = d.solidTexels;
    // E-576: its largest solid rectangle (texels from the drawn part's corner), WebGPU's inner draw's.
    if (Array.isArray(d.solidRect)) f.base.solidRect = d.solidRect;
  }
}

/**
 * Helper: Load an image from URL
 * @private
 */
export async function loadImage(url) {
  // Workers (and some environments) have no HTMLImageElement — use fetch + ImageBitmap.
  if (typeof Image === 'undefined') {
    const { body } = await fetchAssetRead(url, 'image', (r) => r.blob());
    return createImageBitmap(body);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    // DX-GUARDS C6: an <img> error carries no status; the error names the URL and asks the server for it.
    img.onerror = () => imageLoadError(url).then(reject);
    img.src = url;
  });
}

/**
 * Helper: Find the tight bounding box of non-transparent pixels in an image
 * Returns { x, y, width, height } of the content area, or null if fully transparent
 * @private
 * @param {HTMLImageElement|HTMLCanvasElement} img - Image to analyze
 * @param {number} alphaThreshold - Pixels with alpha <= this are considered transparent (0-255)
 * @returns {{x: number, y: number, width: number, height: number} | null}
 */
/** The trim's reused canvas (getTrimBounds). */
let trimCanvas = null;
let trimCtx = null;

export function getTrimBounds(img, alphaThreshold = 0) {
  // Draw image to canvas to read pixel data
  const w = img.width;
  const h = img.height;
  if (w === 0 || h === 0) return null;

  // Reuse trim canvas if available
  if (!trimCanvas) {
    trimCanvas = makeCanvas2d(w, h);
    trimCtx = trimCanvas.getContext('2d', { willReadFrequently: true });
  }
  const canvas = trimCanvas;
  const ctx = trimCtx;

  // Resize if needed
  if (canvas.width < w || canvas.height < h) {
    canvas.width = w;
    canvas.height = h;
  }

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  let minX = w, minY = h, maxX = -1, maxY = -1;
  // H-EDGE: what its alphas hold (frameBase.js FRAME_SOFT, FRAME_HALF); E-448: how many are solid (255).
  let kinds = 0;
  let solid = 0;

  // Scan for non-transparent pixels
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const alpha = data[(y * w + x) * 4 + 3];
      if (alpha !== 0 && alpha !== 255) kinds |= alpha < 128 ? FRAME_SOFT : FRAME_HALF;
      else if (alpha === 255) solid++;
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Check if any non-transparent pixels were found
  if (maxX < 0 || maxY < 0) {
    return null; // Fully transparent image
  }

  // E-576: the largest solid rectangle, from the trimmed part's corner (what the atlas packs).
  const pixels = { data, x: 0, y: 0, width: w, height: h };
  const rect = frameSolidRect(pixels, 0, 0, w, h);
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    kinds,
    solid,
    solidRect: rect !== null ? [rect[0] - minX, rect[1] - minY, rect[2], rect[3]] : undefined,
    // DX-ATLASDEDUP: the pixels read (the whole image), for its texels' hash (trimImage hands them on, not kept).
    pixels,
  };
}

/**
 * Helper: Get trim bounds from an already-drawn canvas context
 * Avoids redundant drawImage calls when extracting spritesheet frames
 * @private
 * @param {CanvasRenderingContext2D} ctx - Canvas context with image already drawn
 * @param {number} width - Width of drawn area
 * @param {number} height - Height of drawn area
 * @param {number} alphaThreshold - Pixels with alpha <= this are considered transparent
 * @returns {{x: number, y: number, width: number, height: number} | null}
 */
/**
 * An image's RGBA pixels in a rectangle, clamped to the image, read back once: { data, x, y, width, height }, where
 * data holds the rows of the clamped rectangle.
 */
export function readImagePixels(img, rx = 0, ry = 0, rw = img.width, rh = img.height) {
  // DX-PRISM: maps made at build (prismMapsFor) come as pixels already read, a region of their sheet: cutPixels reads
  // any rectangle of it, outside it transparent.
  if (isReadPixels(img)) return img;
  const x = Math.max(0, Math.floor(rx));
  const y = Math.max(0, Math.floor(ry));
  const width = Math.max(1, Math.min(img.width, Math.ceil(rx + rw)) - x);
  const height = Math.max(1, Math.min(img.height, Math.ceil(ry + rh)) - y);
  const canvas = makeCanvas2d(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, x, y, width, height, 0, 0, width, height);
  return { data: ctx.getImageData(0, 0, width, height).data, x, y, width, height };
}

/** Whether `img` is pixels already read ({ data, x, y, width, height }, readImagePixels' shape), not an image. */
function isReadPixels(img) {
  return img.data instanceof Uint8ClampedArray && typeof img.x === 'number' && typeof img.y === 'number';
}

/**
 * DX-PRISM: what an isometric sheet (`isometricPrism: true`) needs to have its frames' prisms inferred: the twin buffers
 * its maps are written into (prismMapsFor, over the pixels read), those buffers as the sheet's maps, and the camera its
 * art was drawn for (its artCamera, else the scene's), whose anchor each frame fills in. Null, warned, when it cannot be:
 * the sheet brings maps of its own (they win), or there is no camera to read the picture with.
 */
function prismSheet(sheetName, read, ownMaps, artCamera, sceneFloorScaleY, sceneHeightScaleY) {
  if (ownMaps) {
    console.warn(`WeedJS: spritesheet "${sheetName}": isometricPrism is left out, the sheet's own height and normal maps are used`);
    return null;
  }
  const floorScaleY = artCamera !== null ? artCamera.floorScaleY : sceneFloorScaleY;
  const heightScaleY = artCamera !== null ? artCamera.heightScaleY : sceneHeightScaleY;
  if (!(floorScaleY > 0) || !(heightScaleY > 0)) {
    console.warn(`WeedJS: spritesheet "${sheetName}": isometricPrism needs a camera that shows height (config.camera, or the sheet's artCamera)`);
    return null;
  }
  if (read === null) return null;
  const pixels = prismMapsFor(read);
  return {
    pixels,
    // Its own key: no other sheet shares these maps' rectangles (paintMapsPage, E-496). The heights are px of height of
    // the art's camera, scaled to the scene's as a sheet's own maps are (artCameraHeightScale).
    maps: {
      heightImg: pixels.heights, normalImg: pixels.normals, reliefImg: null, maxHeight: 0, key: `prism|${sheetName}`,
      heightScale: artCamera !== null ? artCameraHeightScale(artCamera, sceneHeightScaleY) : 1,
    },
    spec: { anchorX: 0.5, anchorY: 1, floorScaleY, heightScaleY },
  };
}

/**
 * The visible part of a frame (alpha above the threshold) in an image's pixels, relative to the frame; outside the
 * image counts as transparent, as a frame drawn on its own canvas would. Null when the frame is all transparent.
 */
export function getTrimBoundsInPixels(pixels, fx, fy, width, height, alphaThreshold = 0) {
  const data = pixels.data;
  const iw = pixels.width;
  // The frame's origin in the read rectangle; what lies outside it lies outside the image.
  const ox = fx - pixels.x;
  const oy = fy - pixels.y;
  const x0 = Math.max(0, -ox);
  const y0 = Math.max(0, -oy);
  const x1 = Math.min(width, iw - ox);
  const y1 = Math.min(height, pixels.height - oy);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = y0; y < y1; y++) {
    const row = ((oy + y) * iw + ox) * 4 + 3;
    for (let x = x0; x < x1; x++) {
      if (data[row + x * 4] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * N-530: a loose texture's standing base (frameBase.js measureStandingBase, as a sheet frame's), over a rectangle of the
 * pixels a trim read (alpha above 127 opaque, as a frame's): in that rectangle's own px, the frame the texture draws.
 * @param {{ data: Uint8ClampedArray|Uint8Array, x: number, y: number, width: number, height: number }} pixels
 * @param {{ x: number, y: number, width: number, height: number }} rect in the image's px
 * @returns {{ bottom: number, cx: number, rx: number, ry: number } | null}
 */
export function standingBaseOf(pixels, rect) {
  return measureStandingBase(rectOpaque(pixels, rect.x, rect.y), rect.width, rect.height);
}

/**
 * The alpha test a frame's base and lathe are measured with: pixel (x0 + i, y0 + j) of the image, in the pixels a trim
 * read, opaque above 127 (outside them, clear).
 * @param {{ data: Uint8ClampedArray|Uint8Array, x: number, y: number, width: number, height: number }} pixels
 * @param {number} x0 the frame's left in the image's px
 * @param {number} y0 its top
 * @returns {(i: number, j: number) => boolean}
 */
function rectOpaque(pixels, x0, y0) {
  const { data, x: px, y: py, width: pw, height: ph } = pixels;
  // Whole pixels: a frame off them (N-520) read another channel of the pixel.
  const left = Math.floor(x0 - px);
  const top = Math.floor(y0 - py);
  return (i, j) => {
    const x = left + i;
    const y = top + j;
    return x >= 0 && y >= 0 && x < pw && y < ph && data[(y * pw + x) * 4 + 3] > 127;
  };
}

/** The same test over the frame the picture was exported from (atlasFrames.js exportedFrame): clear round the picture. */
function exportedOpaque(opaque, whole, w, h) {
  const x0 = Math.round(whole.x);
  const y0 = Math.round(whole.y);
  return (i, j) => i >= x0 && j >= y0 && i < x0 + w && j < y0 + h && opaque(i - x0, j - y0);
}

/**
 * DX-LATHE: a frame's lathe profile (latheProfile.js measureLatheProfile) from its alpha test and base, or null for one
 * that has none (empty, no base).
 * @param {(i: number, j: number) => boolean} opaque
 * @param {number} w the frame's untrimmed size
 * @param {number} h
 * @param {{ bottom: number, ry: number } | null} base
 * @returns {Float32Array | null}
 */
function latheProfileOf(opaque, w, h, base) {
  if (!base) return null;
  const out = new Float32Array(LATHE_PROFILE_FLOATS);
  measureLatheProfile(opaque, w, h, base, out);
  return out[0] > 1.5 ? out : null;
}

/**
 * Helper: Trim transparent pixels from an image
 * Returns a new canvas with trimmed content and the trim bounds
 * @private
 * @param {HTMLImageElement|HTMLCanvasElement} img - Image to trim
 * @param {number} alphaThreshold - Pixels with alpha <= this are trimmed
 * @returns {{canvas: HTMLCanvasElement, bounds: {x, y, width, height}, wasTrimmed: boolean,
 *   pixels: { data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} | null} pixels: the image's,
 *   as the trim read them
 */
export function trimImage(img, alphaThreshold = 0) {
  const read = getTrimBounds(img, alphaThreshold);
  if (!read) return null; // Fully transparent
  // DX-ATLASDEDUP: the pixels the trim read go beside the bounds (the atlas keeps the bounds; the pixels are hashed and
  // let go).
  const { pixels, ...bounds } = read;

  // If no trimming needed (bounds = full image), return original
  if (bounds.x === 0 && bounds.y === 0 &&
    bounds.width === img.width && bounds.height === img.height) {
    return { canvas: img, bounds, wasTrimmed: false, pixels };
  }

  // Create trimmed canvas
  const trimmedCanvas = makeCanvas2d(bounds.width, bounds.height);
  const trimmedCtx = trimmedCanvas.getContext('2d');

  trimmedCtx.drawImage(
    img,
    bounds.x, bounds.y, bounds.width, bounds.height,
    0, 0, bounds.width, bounds.height
  );

  return { canvas: trimmedCanvas, bounds, wasTrimmed: true, pixels };
}

/**
 * Helper: Load a spritesheet (JSON + PNG)
 * @private
 */
export async function loadSpritesheet(name, config) {
  if (config.jsonData && config.img) {
    // N-519: a decoded sheet brings its maps already made (an .lpc character's normal map: pieceAssets.js).
    return { img: config.img, jsonData: config.jsonData, maps: config.maps ?? null };
  }

  if (!config.json || !config.png) {
    throw new Error(`Invalid spritesheet config for "${name}": missing json or png`);
  }

  const heightSpec = config.heightMap;
  // A heightMap written as { png, maxHeight } fails the sheet before anything loads (a plain URL is WeedJS's 16 bits).
  if (heightSpec && typeof heightSpec === 'object') {
    const problem = heightMapObjectProblem(heightSpec);
    if (problem !== null) throw new Error(`WeedJS: assets.spritesheets.${name}.${problem}`);
  }
  // DX-GUARDS C6: a 404 used to reach .json() and read "Unexpected token '<'".
  const heightUrl = typeof heightSpec === 'string' ? heightSpec : heightSpec?.png;
  // DX-RELIEF: a greyscale relief map, `{ png, strength }` (or its url): its normals, its surface's height.
  const reliefSpec = config.reliefMap;
  const reliefUrl = typeof reliefSpec === 'string' ? reliefSpec : reliefSpec?.png;
  const [jsonData, img, heightImg, normalImg, reliefImg] = await Promise.all([
    fetchAssetJson(config.json, `spritesheet "${name}" JSON`),
    loadImage(config.png),
    // DX-MAPS: the sheet's twins, same frames in the same places.
    heightUrl ? loadImage(heightUrl) : null,
    config.normalMap ? loadImage(config.normalMap) : null,
    reliefUrl ? loadImage(reliefUrl) : null,
  ]);
  // DX-UNSHADED: a sheet no light touches (its assets config or its json's meta): a mark a frame in the maps table, no
  // twin page.
  const unshaded = config.unshaded === true || jsonData?.meta?.unshaded === true;
  const maxHeight = Number(heightSpec?.maxHeight) > 0 ? Number(heightSpec.maxHeight) : 0;
  const reliefStrength = Number(reliefSpec?.strength) > 0 ? Number(reliefSpec.strength) : RELIEF_STRENGTH;
  // E-496: which map files these are: sheets with the same key share the twin page's rectangles (_paintMapsPage).
  const key = JSON.stringify([heightUrl || '', config.normalMap || '', maxHeight, reliefUrl || '', reliefUrl ? reliefStrength : 0]);
  const maps = heightImg || normalImg || reliefImg ? { heightImg, normalImg, reliefImg, maxHeight, reliefStrength, key, heightScale: 1 } : null;
  // DX-MAPCAMERA: the camera its art was drawn for: its assets entry's, else its json's (createBigAtlas scales to it).
  const artCamera = readArtCamera(config.artCamera) ?? readArtCamera(jsonData?.meta?.artCamera);
  return { img, jsonData, maps, unshaded, artCamera };
}

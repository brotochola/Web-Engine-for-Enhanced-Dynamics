// SST-5: an atlas packed from a scene's textures and spritesheets: their frames read (sourceFrames.js), equal pictures kept
// once (atlasDedup.js), placed (atlasPlacement.js) and drawn, the height and normal maps' page beside them (twinPage.js), and
// the tables that say what is where (packedTables.js). It runs in the atlas worker (src/workers/atlasWorker.js) and, where
// there is none, on the page. Its imports stay few (no utils.js, no GameObject): the built-in textures come drawn by the page
// (atlasBuiltins.js), the scene camera's scales as numbers, and nothing here registers anything (SpriteSheetRegistry.installAtlas).

import { twinPageInFormat } from '../../render/spriteMaps.js';
import { ASSETS_DEFAULTS } from '../../util/configDefaults.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { loadMark } from '../../util/loadMarks.js';
import { markSharedPictures } from './atlasDedup.js';
import { AtlasSheet, builtinFrame } from './packedFrame.js';
import { decalTexturesOfPages } from './atlasFrames.js';
import { releaseAtlasKernels, takeAtlasKernels } from './atlasKernels.js';
import { mipAlignedSide, packAtlasImages } from './atlasPlacement.js';
import { makeCanvas2d, readImagePixels } from './canvas2d.js';
import { packedTables } from './packedTables.js';
import { shareNormalsAngle } from './sharedNormals.js';
import { readSheet, readTexture } from './sourceFrames.js';
import { paintMapsPage, twinFormatFor } from './twinPage.js';

const DEFAULTS = { ...ASSETS_DEFAULTS, sceneHeightScaleY: NaN, sceneFloorScaleY: NaN, builtins: [], decals: false };

/**
 * Pack an atlas.
 * @param {object} assets textures by name, plus { spritesheets }
 * @param {object} [options] config.assets's keys (each one's default: ASSETS_DEFAULTS), and:
 * @param {number} [options.sceneHeightScaleY] - DX-MAPCAMERA: the scene camera's heightScaleY (cameraView.js
 *   resolveHeightScaleY of config.camera): a sheet drawn for another camera (its artCamera) has its heights scaled to it
 *   (spriteMaps.js artCameraHeightScale); NaN (no camera), none is
 * @param {number} [options.sceneFloorScaleY] - DX-PRISM: the scene camera's floorScaleY (resolveFloorScaleY), the floor an
 *   isometric sheet without an artCamera was drawn on; NaN (no camera): its prisms are not inferred
 * @param {Array<{ name: string, image: CanvasImageSource & { width: number, height: number }, unshaded?: boolean }>}
 *   [options.builtins] the built-in textures (atlasBuiltins.js drawBuiltinTextures, as canvases or their ImageBitmaps), in
 *   their order
 * @param {boolean} [options.decals] also read every frame's pixels for the decal textures (atlasFrames.js)
 * @returns {Promise<{ canvases: Array<HTMLCanvasElement | OffscreenCanvas>, mapsTexels: Uint8ClampedArray | null,
 *   atlas: import('./atlasTables.js').AtlasTables, decals: Record<number, object> | null }>} canvases: a page each
 *   (DX-ONEPATH step 5); mapsTexels: the twin page's (atlas.mapsSize), null when no sheet has maps
 */
export async function buildBigAtlas(assets, options = {}) {
  const given = Object.entries(options).filter(([, value]) => value !== undefined);
  await takeAtlasKernels();
  try {
    return await buildWithKernels(assets, { ...DEFAULTS, ...Object.fromEntries(given) });
  } finally {
    releaseAtlasKernels();
  }
}

async function buildWithKernels(assets, options) {
  const { maxAtlasWidth, maxAtlasHeight, atlasPadding } = options;
  const normalsWithin = shareNormalsAngle(options.shareNormalsWithinDegrees);
  const { sheets, frames, animations, textures } = await readSources(assets, options);
  // SST-0: every source fetched, decoded and read back.
  loadMark('atlas sources');

  // Each picture's first frame is the one packed, the others take its rectangle.
  const shared = markSharedPictures(frames, readImagePixels);
  // Largest first, which packs better.
  frames.sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height));
  const pictures = frames.filter((frame) => frame.aliasOf === null);

  loadMark('atlas pack');
  const placed = packAtlasImages(pictures, maxAtlasWidth, maxAtlasHeight, atlasPadding);
  pictures.forEach((frame, k) => { frame.rect = placed.rects[k]; });
  for (const frame of frames) if (frame.aliasOf !== null) frame.rect = frame.aliasOf.rect;
  // N-488: its sides at multiples of ATLAS_MIP_ALIGN, so its mip levels do not depend on its size. Each page's own; the
  // texture array's are the largest page's (every frame's UV is over them).
  const aligned = ({ width, height }) => ({ w: mipAlignedSide(width, maxAtlasWidth), h: mipAlignedSide(height, maxAtlasHeight) });
  const size = aligned(placed);
  const pages = placed.pages.map(aligned);

  loadMark('atlas draw');
  const contexts = pages.map((page, p) => drawPage(page, pictures.filter((frame) => frame.rect.page === p)));

  loadMark('atlas maps');
  const mapsFormat = twinFormatFor(frames);
  const whole = paintMapsPage(frames, maxAtlasWidth, maxAtlasHeight, normalsWithin);
  // E-497: the page in its format (the windows stay in full-resolution texels; the shaders read through the format).
  const twin = whole !== null ? twinPageInFormat(whole.texels, whole.width, whole.height, mapsFormat) : null;

  const atlas = packedTables({
    sheets,
    animations,
    size,
    pages,
    mapsSize: twin !== null ? { w: twin.width, h: twin.height } : null,
    mapsFormat: twin !== null ? mapsFormat : 'heightAndNormal',
    individualTextures: textures,
  });
  const decals = options.decals ? decalTexturesOfPages(atlas, contexts) : null;
  loadMark('atlas built');
  debugWorkerLog(`✅ BigAtlas: ${size.w}x${size.h}, ${pages.length} pages, ${atlas.animationCount} animations, ${frames.length} frames `
    + `of ${pictures.length} pictures (~${Math.round(shared.texels * 4 / 1024)} KB shared)`);
  return { canvases: contexts.map((context) => context.canvas), mapsTexels: twin !== null ? twin.texels : null, atlas, decals };
}

/**
 * The sources read: the atlas's sheets (its own first: the scene's textures and the built-ins), their frames and their
 * animations. All in the order the scene declares them, whatever the order the loads end in: components store their numbers
 * (saves, hot reload).
 * @returns {Promise<{ sheets: AtlasSheet[], frames: import('./packedFrame.js').AtlasFrame[],
 *   animations: import('./packedFrame.js').AtlasAnimation[], textures: string[] }>}
 */
async function readSources({ spritesheets = {}, ...rest }, options) {
  const own = new AtlasSheet(0, '');
  const sheets = Object.entries(spritesheets).map(([name, config], i) => new AtlasSheet(i + 1, name, config.pieces === true));
  const textures = Object.keys(rest).filter((name) => typeof rest[name] === 'string');
  const [pictures] = await Promise.all([
    Promise.all(textures.map((name) => readTexture(own, name, rest[name], options))),
    ...sheets.map((sheet) => readSheet(sheet, spritesheets[sheet.name], options)),
  ]);
  const builtins = options.builtins.map((builtin) => builtinFrame(own, builtin));
  // _empty is the atlas's first animation, so an accidental texture id 0 draws nothing.
  const first = [...builtins.filter(({ name }) => name === '_empty'), ...pictures];
  const last = builtins.filter(({ name }) => name !== '_empty');
  for (const frame of [...first, ...last]) own.addPicture(frame);
  const animationsOf = (some) => some.flatMap((sheet) => sheet.animations);
  return {
    sheets: [own, ...sheets],
    frames: [...pictures, ...sheets.flatMap((sheet) => sheet.frames), ...builtins],
    // B3: a piece character's after every other one, the built-ins too: they are drawn by global frame id, and the
    // components' 16-bit texture columns, which name an animation by its index, then hold every one they can name
    // (frameIds.js assertColumnAnimations), whatever the number of characters.
    animations: [
      ...own.animations.slice(0, first.length),
      ...animationsOf(sheets.filter((sheet) => !sheet.pieces)),
      ...own.animations.slice(first.length),
      ...animationsOf(sheets.filter((sheet) => sheet.pieces)),
    ],
    textures,
  };
}

/** A page of the atlas: each picture drawn from its source at its rectangle. Its context, which the decal textures read back. */
function drawPage({ w, h }, pictures) {
  const context = makeCanvas2d(w, h).getContext('2d', { willReadFrequently: true });
  for (const { sourceImg, sourceRect, rect } of pictures) {
    // Whole pixels: a sheet exported scaled puts frames on halves (N-520).
    const width = Math.trunc(rect.width);
    const height = Math.trunc(rect.height);
    context.drawImage(sourceImg, Math.trunc(sourceRect.x), Math.trunc(sourceRect.y), width, height, rect.x, rect.y, width, height);
  }
  return context;
}

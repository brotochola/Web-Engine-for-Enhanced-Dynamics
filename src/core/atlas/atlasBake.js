// A scene's atlas baked: packed from what the scene declares, as the scene itself would, into the files it loads instead
// (assets.bigAtlas: { data, image }). The debug UI's Scene tab writes them to a folder (debug/panels/atlasSection.js), and
// scripts/bakeBigAtlas.mjs bakes the demos'. A game's production bundle does not have this module.
//   bigAtlas.bin            what is in the atlas and the characters' tables (atlasFile.js), and the names of:
//   bigAtlas.webp           the first page (a PNG where WebP does not fit, past 16 383 px a side); bigAtlas-<n>.webp, the others
//   bigAtlas_maps.png       the height and normal maps' page, when a sheet has them
//   bigAtlas.sources.json   every file it was baked from with its SHA-256, so a test can tell a bake older than its sources

import { fetchAssetRead } from '../../util/fetchAsset.js';
import { hashAtlasSources } from './atlasCache.js';
import { encodeAtlasFile } from './atlasFile.js';
import { buildAtlas } from './atlasPackJob.js';
import { declarationHash, sourceFiles } from './atlasSources.js';
import { atlasBuiltinsOf, atlasPackOptions } from './packedAtlas.js';
import { encodeRgbaPng } from './rgbaPng.js';

/** A WebP picture's longest side. */
const WEBP_SIDE_MAX = 16383;
/** The rows compared at a time (an 8192 page's pixels are 256 MB). */
const COMPARE_ROWS = 512;

const blobOf = (canvas, type) => new Promise((resolve, reject) => {
  // Quality 1 is Chrome's lossless WebP.
  canvas.toBlob((blob) => (blob?.type === type ? resolve(blob) : reject(new Error(`this browser writes no ${type}`))), type, 1);
});

/** A colour as the renderer's texture holds it: by its alpha. */
const premultiplied = (colour, alpha) => Math.round((colour * alpha) / 255);

/**
 * Whether a picture's file reads back as the canvas it was made from: the same texels for the renderer, whose textures are
 * premultiplied. Chrome's WebP decoder rounds that product its own way: one step of 255 on some see-through texels.
 */
async function readsBackAs(canvas, blob) {
  const bitmap = await createImageBitmap(blob);
  const strip = document.createElement('canvas');
  strip.width = canvas.width;
  strip.height = COMPARE_ROWS;
  const context = strip.getContext('2d', { willReadFrequently: true });
  const rowsOf = (picture, y) => {
    context.clearRect(0, 0, strip.width, COMPARE_ROWS);
    context.drawImage(picture, 0, -y);
    return context.getImageData(0, 0, strip.width, COMPARE_ROWS).data;
  };
  let same = true;
  for (let y = 0; y < canvas.height && same; y += COMPARE_ROWS) {
    const a = rowsOf(bitmap, y);
    const b = rowsOf(canvas, y);
    for (let i = 0; i < a.length && same; i += 4) {
      const alpha = b[i + 3];
      same = a[i + 3] === alpha;
      for (let k = i; k < i + 3 && same; k++) {
        same = a[k] === b[k] || (alpha < 255 && Math.abs(premultiplied(a[k], alpha) - premultiplied(b[k], alpha)) <= 1);
      }
    }
  }
  bitmap.close();
  return same;
}

/** A page of the atlas as a file that loses nothing: WebP, or PNG where WebP cannot hold it. */
async function pictureOf(canvas) {
  if (canvas.width <= WEBP_SIDE_MAX && canvas.height <= WEBP_SIDE_MAX) {
    const webp = await blobOf(canvas, 'image/webp');
    if (await readsBackAs(canvas, webp)) return { extension: 'webp', blob: webp };
    console.warn('[bake] the WebP does not read back as the atlas: this page goes as a PNG');
  }
  return { extension: 'png', blob: await blobOf(canvas, 'image/png') };
}

const bytesOf = async (url, what) => (await fetchAssetRead(url, what, (response) => response.arrayBuffer())).body;

/**
 * @param {object} sources what the scene declares (atlasSources.js atlasSourcesOf)
 * @param {object} config the scene's
 * @returns {Promise<{ files: Array<{ name: string, blob: Blob }>, atlas: import('./atlasTables.js').AtlasTables, characters: number,
 *   packMs: number }>} files: bigAtlas.bin, then the first page's picture, then the rest
 */
export async function bakeAtlas(sources, config) {
  const started = performance.now();
  const { atlas, characters, canvases, mapsTexels, failed } = await buildAtlas({
    sources,
    options: { ...atlasPackOptions(config), decals: false },
    builtins: atlasBuiltinsOf(config),
  });
  const packMs = performance.now() - started;
  if (failed > 0) throw new Error(`${failed} characters did not load: their errors are above`);

  const pictures = [];
  for (const canvas of canvases) {
    const { extension, blob } = await pictureOf(canvas);
    pictures.push({ name: `bigAtlas${pictures.length === 0 ? '' : `-${pictures.length}`}.${extension}`, blob });
  }
  const maps = mapsTexels === null ? null
    : { name: 'bigAtlas_maps.png', blob: await encodeRgbaPng(atlas.mapsSize.w, atlas.mapsSize.h, mapsTexels) };
  const data = await encodeAtlasFile({
    atlas, characters, images: pictures.map(({ name }) => name), maps: maps?.name ?? null, declared: declarationHash(sources),
  });
  const hashes = Object.fromEntries(await hashAtlasSources(sourceFiles(sources), bytesOf));
  return {
    files: [
      { name: 'bigAtlas.bin', blob: new Blob([data]) },
      ...pictures,
      ...(maps ? [maps] : []),
      { name: 'bigAtlas.sources.json', blob: new Blob([`${JSON.stringify(hashes, null, 2)}\n`], { type: 'application/json' }) },
    ],
    atlas,
    characters: Object.keys(characters).length,
    packMs,
  };
}

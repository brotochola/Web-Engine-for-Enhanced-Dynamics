// The page's half of a bake (bakeBigAtlas.mjs): packs a scene's atlas from its sources as the scene itself would, and hands
// the files over one by one.

import { buildAtlas } from '/src/core/atlas/atlasPackJob.js';
import { encodeAtlasFile } from '/src/core/atlas/atlasFile.js';
import { atlasSourcesOf, declarationHash, sourceFiles } from '/src/core/atlas/atlasSources.js';
import { atlasBuiltinsOf, atlasPackOptions } from '/src/core/atlas/packedAtlas.js';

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

/**
 * @param {{ sceneModule: string, sceneExport: string, upload: string }} p upload: the URL the files are posted to, each as
 *   `?file=<name>`; the maps' page as its raw texels, `?file=bigAtlas_maps.png&w=&h=` (a canvas would premultiply them)
 */
export async function bakeScene({ sceneModule, sceneExport, upload }) {
  const SceneClass = (await import(sceneModule))[sceneExport];
  if (!SceneClass) throw new Error(`Scene export "${sceneExport}" not found in ${sceneModule}`);
  const { config } = new SceneClass({ canvas: document.createElement('canvas') });
  const sources = atlasSourcesOf(SceneClass.assets);
  const started = performance.now();
  const packed = await buildAtlas({
    sources,
    options: { ...atlasPackOptions(config), decals: false, keepMapsTexels: true },
    builtins: atlasBuiltinsOf(config),
  });
  const packMs = performance.now() - started;
  if (packed.failed > 0) throw new Error(`${packed.failed} characters did not load: their errors are above`);

  const post = async (file, body, size = '') => {
    const response = await fetch(`${upload}?file=${file}${size}`, { method: 'POST', body });
    if (!response.ok) throw new Error(`${file} was not written: the bake's server answered ${response.status}`);
  };
  const { atlas, characters, canvases, mapsTexels } = packed;
  const images = [];
  for (const canvas of canvases) {
    const { extension, blob } = await pictureOf(canvas);
    const file = `bigAtlas${images.length === 0 ? '' : `-${images.length}`}.${extension}`;
    await post(file, blob);
    images.push(file);
  }
  const maps = mapsTexels ? 'bigAtlas_maps.png' : null;
  if (maps) await post(maps, mapsTexels, `&w=${atlas.mapsSize.w}&h=${atlas.mapsSize.h}`);
  await post('bigAtlas.bin', await encodeAtlasFile({ atlas, characters, images, maps, declared: declarationHash(sources) }));
  return {
    files: ['bigAtlas.bin', ...images, ...(maps ? [maps] : [])],
    sources: sourceFiles(sources),
    size: atlas.size,
    frames: atlas.frameCount,
    sheets: atlas.sheets.length,
    characters: Object.keys(characters).length,
    packMs,
  };
}

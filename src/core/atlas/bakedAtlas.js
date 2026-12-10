// N-566, N-567: a baked atlas (a scene's assets.bigAtlas): its data file (atlasFile.js) and its pictures, and nothing else of
// what it was baked from. The browser decodes the pictures off the page's thread, for the renderer; the decal textures of a
// scene that stamps decals are read from them in the atlas worker (or here, without one).

import { fetchAssetRead } from '../../util/fetchAsset.js';
import { loadMark } from '../../util/loadMarks.js';
import { warnOnce } from '../../util/dxWarn.js';
import { runJobOrHere } from '../assetWorkerClient.js';
import { BAKE_AGAIN, decodeAtlasFile } from './atlasFile.js';
import { missingBuiltins } from './atlasBuiltins.js';
import { decalTexturesOfImages } from './atlasFrames.js';
import { declarationHash } from './atlasSources.js';
import { canvasOf, makeCanvas2d } from './canvas2d.js';

/**
 * A file named beside another asset: `name` in the folder of `url` (its query and hash left out). An absolute URL or a
 * root path is itself.
 * @param {string} url
 * @param {string} name
 */
export function siblingAssetUrl(url, name) {
  if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(name)) return name;
  const s = String(url);
  const cut = s.split(/[?#]/, 1)[0].lastIndexOf('/');
  return cut >= 0 ? s.slice(0, cut + 1) + name : name;
}

/**
 * DBG-6: an ImageBitmap's bytes exactly as decoded (premultiplyAlpha 'none'): a 2D canvas would premultiply and lose the
 * twin page's data where its alpha (an octahedral byte) is low, so the bytes go through a WebGL2 texture and readPixels.
 * @param {ImageBitmap} bitmap
 * @returns {{ texels: Uint8ClampedArray, width: number, height: number } | null}
 */
export function bitmapTexels(bitmap) {
  const width = bitmap.width;
  const height = bitmap.height;
  if (typeof OffscreenCanvas !== 'function') return null;
  const gl = new OffscreenCanvas(width, height).getContext('webgl2', { premultipliedAlpha: false });
  if (!gl) return null;
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const texels = new Uint8ClampedArray(width * height * 4);
  // The texture's first row is the image's top, and readPixels starts at the framebuffer's row 0: no flip.
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, texels);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { texels, width, height };
}

const fetchBlob = async (url, what) => (await fetchAssetRead(url, what, (r) => r.blob())).body;

/** The twin page's bitmap: data, not colour, so no premultiplied alpha and no colour space. */
const decodeMaps = (blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });

/** The data file, read and checked. */
async function atlasFile(url, sceneName) {
  const { body } = await fetchAssetRead(url, 'baked bigAtlas', (r) => r.arrayBuffer());
  const file = await decodeAtlasFile(body, url);
  const missing = missingBuiltins(file.atlas);
  if (missing.length > 0) {
    throw new Error(`${sceneName}: its baked bigAtlas lacks the engine's built-in textures ${missing.join(', ')}. ${BAKE_AGAIN}`);
  }
  loadMark('atlas tables');
  return file;
}

/**
 * Load a baked atlas.
 * @param {{ data: string, image: string }} bake the scene's assets.bigAtlas
 * @param {object} sources what the scene declares beside it (atlasSources.js atlasSourcesOf), which it was baked from
 * @param {{ sceneName: string, decals: boolean, worker: import('../assetWorkerClient.js').AssetWorker | null,
 *   onCharacters: (characters: Record<string, object>) => void }} opts decals: the scene stamps decals
 *   (config.particle.decals), so every frame's pixels are read for them; onCharacters: gets the piece characters before the
 *   pictures are in
 * @returns {Promise<{ atlas: import('./atlasTables.js').AtlasTables, characters: Record<string, object>, imageBitmaps: ImageBitmap[],
 *   mapsBitmap: ImageBitmap | null, decals: Record<number, object> | null,
 *   inspect: () => Promise<Array<HTMLCanvasElement | OffscreenCanvas>>, inspectMaps: () => Promise<object | null> }>}
 *   imageBitmaps and inspect's canvases: a page each
 */
export async function loadBakedAtlas(bake, sources, { sceneName, decals, worker, onCharacters }) {
  if (typeof bake.data !== 'string' || typeof bake.image !== 'string') {
    throw new Error(`${sceneName}: assets.bigAtlas is { data, image }: the .bin and the picture a bake writes. ${BAKE_AGAIN}`);
  }
  const picture = (url) => fetchBlob(url, 'baked bigAtlas picture');
  // The first page's picture and the data file at once; the other pages and the maps when the file names them.
  const firstPage = picture(bake.image);
  firstPage.catch(() => {});
  const { atlas, characters, images, maps, declared } = await atlasFile(bake.data, sceneName);
  onCharacters(characters);
  if (declared !== declarationHash(sources)) {
    warnOnce(sceneName, 'stale-bake', `${sceneName}: its textures, spritesheets or characters changed since its bigAtlas was baked, `
      + `and it draws the baked ones. ${BAKE_AGAIN}`);
  }
  const beside = (name) => picture(siblingAssetUrl(bake.data, name));
  const [mapsBlob, ...blobs] = await Promise.all([maps === null ? null : beside(maps), firstPage, ...images.slice(1).map(beside)]);
  loadMark('atlas fetched');
  const decoded = Promise.all(blobs.map((blob) => createImageBitmap(blob)));
  const decalTextures = decals
    ? runJobOrHere(worker, 'decals', { images: blobs, atlas: atlas.data }, [], async () => decalTexturesOfImages(await decoded, atlas, makeCanvas2d))
    : null;
  const [imageBitmaps, mapsBitmap] = await Promise.all([decoded, mapsBlob === null ? null : decodeMaps(mapsBlob)]);
  loadMark('atlas decoded');
  return {
    atlas,
    characters,
    imageBitmaps,
    mapsBitmap,
    decals: await decalTextures,
    // The inspector and the download, on demand: the bake's pictures decoded again.
    inspect: () => Promise.all(blobs.map((blob) => canvasOf(blob))),
    inspectMaps: async () => (mapsBlob === null ? null : bitmapTexels(await decodeMaps(mapsBlob))),
  };
}

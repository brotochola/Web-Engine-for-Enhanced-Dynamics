// A scene's atlas from its source files: from the atlas cache (SST-6), else its characters compiled, its pictures packed
// and drawn (SST-5). The atlas worker's 'pack' job, and the page's own when it has no worker. A miss hands the atlas over
// first and writes its cache entry after (`background`).

import { debugWorkerLog } from '../../util/debugLog.js';
import { fetchAssetRead } from '../../util/fetchAsset.js';
import { loadMark } from '../../util/loadMarks.js';
import { loadPieceAssets, resolvePieceTextures } from '../pieceAssets.js';
import { buildBigAtlas } from './atlasBuild.js';
import { atlasCacheHere, atlasCacheKey, atlasCacheSlot, readAtlasCacheSlot, writeAtlasCache } from './atlasCache.js';
import { characterFiles } from './atlasSources.js';
import { copiedPageBitmaps, mapsBitmapOf, pageBitmaps } from './packedBitmaps.js';

/** A 2D canvas's PNG, its pixels as they are now (both encoders copy the bitmap when called, then encode in parallel). */
function pngOf(canvas) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob gave nothing'))), 'image/png'));
}

/** A task after this one: the worker posts its answer (or the page takes its atlas) before what waits for it runs. */
function afterHandOver() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A file reader that keeps the bytes of the `kept` files: the cache's key hashes them and, on a miss, the compile reads them. */
function fileReader(kept) {
  const keep = new Set(kept);
  const read = new Map();
  return (url, what) => {
    let bytes = read.get(url);
    if (bytes === undefined) {
      bytes = fetchAssetRead(url, what, (r) => r.arrayBuffer()).then(({ body }) => body);
      if (keep.has(url)) read.set(url, bytes);
    }
    return bytes;
  };
}

/**
 * The atlas of a scene's sources, built on this thread: canvases, tables, and its characters with their textures resolved.
 * @param {{ sources: object, options: object, builtins: Array<object>, read?: (url: string, what: string) => Promise<ArrayBuffer> }} p
 *   sources: atlasSources.js atlasSourcesOf's; options: buildBigAtlas's, and `lit`: the characters' normal maps too
 * @param {(characters: Record<string, object>) => void} [onCharacters] gets them compiled, before the pack
 * @returns {Promise<Awaited<ReturnType<typeof buildBigAtlas>> & { characters: Record<string, object>, failed: number }>}
 *   failed: the characters that did not load
 */
export async function buildAtlas({ sources, options, builtins, read = fileReader([]) }, onCharacters = () => {}) {
  const loaded = await loadPieceAssets(sources, { lit: options.lit === true, read });
  onCharacters(loaded.characters);
  const assets = { ...sources.textures, spritesheets: { ...sources.spritesheets, ...loaded.sheets } };
  const packed = await buildBigAtlas(assets, { ...options, builtins });
  for (const { img, maps } of Object.values(loaded.sheets)) {
    img.close();
    maps?.normalImg.close();
  }
  resolvePieceTextures(loaded, packed.atlas);
  return { ...packed, characters: loaded.characters, failed: loaded.failed };
}

/**
 * A cache entry's pictures as the page gets a packed atlas's: its PNGs decoded for the renderer, the twin page from its
 * texels (data).
 */
async function picturesOf({ atlas, pngs, maps }) {
  const [imageBitmaps, mapsBitmap] = await Promise.all([
    Promise.all(pngs.map((png) => createImageBitmap(png))),
    mapsBitmapOf(maps, atlas.mapsSize),
  ]);
  loadMark('atlas cache decoded');
  return { imageBitmaps, mapsBitmap };
}

/** The pictures of an entry that turned out not to be the atlas asked for, let go. */
function dropPictures(pictures) {
  pictures
    .then(({ imageBitmaps, mapsBitmap }) => {
      for (const bitmap of imageBitmaps) bitmap.close?.();
      mapsBitmap?.close?.();
    })
    .catch(() => {});
}

/**
 * Load a scene's atlas from the atlas cache, or build it.
 * @param {{
 *   sources: object,
 *   options: object,
 *   builtins: Array<{ name: string, image: CanvasImageSource & { width: number, height: number }, unshaded?: boolean }>,
 *   cache: { enabled: boolean, bundle: boolean } | null,
 *   cacheEnv?: { storage: CacheStorage, origin: string } | null,
 *   cacheKeyOptions?: object,
 * }} p sources: resolved (atlasSources.js withSourceUrls); options: buildAtlas's; cache.bundle: the
 *   code is a bundle's (the engine's version names it); cacheEnv, cacheKeyOptions: tests give their own Cache Storage, fetch
 *   and version
 * @param {(characters: Record<string, object>) => void} onCharacters gets the piece characters as soon as they are known,
 *   their texture ids 0 until the atlas is (pieceAssets.js)
 * @returns {Promise<{ result: { atlas: import('./atlasTables.js').AtlasTables, imageBitmaps: ImageBitmap[],
 *   mapsBitmap: ImageBitmap | null, cache: 'hit' | 'miss' | 'off' },
 *   background: Promise<void> | null }>} imageBitmaps: a picture a page of the atlas (DX-ONEPATH step 5)
 */
export async function packAtlas({ sources, options, builtins, cache, cacheEnv, cacheKeyOptions = {} }, onCharacters) {
  const env = cache?.enabled ? (cacheEnv !== undefined ? cacheEnv : atlasCacheHere()) : null;
  const read = cacheKeyOptions.read ?? fileReader(characterFiles(sources));
  let entry = null;
  if (env) {
    try {
      // SST-16: the slot's one entry read and decoded while the key hashes the sources (113 and 145 ms of a warm start,
      // one after the other before), kept only when its key is the key computed.
      const slot = await atlasCacheSlot(sources);
      const guess = slot === null
        ? null
        : readAtlasCacheSlot(env.storage, env.origin, slot)
          .then((found) => (found ? { ...found, pictures: picturesOf(found.hit) } : null))
          // A cache that fails to read is no cache: the error goes to the catch below, after the key.
          .catch((error) => ({ error }));
      entry = await atlasCacheKey({ sources, options, builtins, bundle: cache.bundle === true, read, ...cacheKeyOptions });
      const found = guess ? await guess : null;
      if (found?.error) throw found.error;
      if (entry && found && found.key === entry.key) {
        loadMark('atlas cache hit');
        onCharacters(found.hit.characters);
        return { result: { atlas: found.hit.atlas, ...(await found.pictures), cache: 'hit' }, background: null };
      }
      if (found) dropPictures(found.pictures);
      if (entry) loadMark('atlas cache miss');
    } catch (error) {
      // The cache is a shortcut: a source it could not read, a cache the browser refuses, and the atlas is packed.
      debugWorkerLog(`[atlas cache] not used: ${error?.message ?? error}`);
      entry = null;
    }
  }
  const packed = await buildAtlas({ sources, options, builtins, read }, onCharacters);
  // An atlas that lacks a character is not kept: the next load would miss it without a word.
  if (packed.failed > 0) entry = null;
  const { atlas, characters, mapsTexels: maps, canvases } = packed;
  // E-677: on a miss the pages are handed over as copies and the canvases kept for the cache's PNGs, made after the
  // hand-over: convertToBlob reads a page back when called (250-290 ms of a cold load's atlas worker, before the renderer
  // had its atlas). Without an entry to write, the canvases give their pixels up.
  const [imageBitmaps, mapsBitmap] = await Promise.all([
    entry ? copiedPageBitmaps(canvases) : pageBitmaps(canvases),
    mapsBitmapOf(maps, atlas.mapsSize),
  ]);
  const result = { atlas, imageBitmaps, mapsBitmap, cache: entry ? 'miss' : 'off' };
  const background = entry
    ? (async () => {
      await afterHandOver();
      const pngs = await Promise.all(canvases.map(pngOf));
      await writeAtlasCache(env.storage, env.origin, entry.slot, entry.key, { atlas, characters, pngs, maps });
      loadMark('atlas cache written');
    })().catch((error) => debugWorkerLog(`[atlas cache] not written: ${error?.message ?? error}`))
    : null;
  return { result, background };
}

// SST-6: a packed atlas kept in the browser's Cache Storage, keyed by everything that decides it, so the next load of the
// same scene (the developer reloading, the returning player) loads it as a baked one: nothing packed, no character decoded.
// The key hashes (SHA-256) the format's version, the engine's version, the code that draws and packs it (in a source build
// its modules' text, in a bundle the hash of the sources it was built from), the scene's atlas assets as declared, the
// packer's options as they resolve, and each source file's bytes, a character's .lpc too: a changed byte, option, built-in
// or engine misses. An entry is the atlas's file (atlasFile.js: its tables and its characters'), the atlas as a PNG a page
// (its 2D canvas's own encoding: the pixels getImageData reads, which premultiply back to the canvas's own) and the twin
// page's texels as they are (data: no PNG, no colour space). A load writes its entry after it handed the atlas over, and
// drops the entries of the same atlas under other keys. Works on any thread with `caches` and `crypto.subtle` (the atlas
// worker, the page).

import { VERSION } from '../../version.js';
import { ASSETS_DEFAULTS } from '../../util/configDefaults.js';
import { loadMark } from '../../util/loadMarks.js';
import { decodeAtlasFile, encodeAtlasFile } from './atlasFile.js';
import { sourceFiles } from './atlasSources.js';

/** The entries' format: bump it when what an entry holds, or how it is read, changes. */
export const ATLAS_CACHE_FORMAT = 3;
/** The Cache Storage cache the entries live in. */
export const ATLAS_CACHE_NAME = 'weedjs-atlas';
/** Where an entry's files are keyed, under the page's origin (Cache Storage keys are URLs; nothing fetches them). */
const ENTRY_PATH = '/__weedjs/atlas-cache';
/* global __WEED_BUILD_INPUTS__ */
/**
 * A bundle's build: the hash of the sources it was built from (scripts/distVersion.js bundleInputsHash), which
 * buildBundle.js hands webpack's DefinePlugin; null in a source build (its key hashes the modules' text instead). A
 * bundle built from changed atlas code under the same engine version gets another key.
 */
const BUNDLE_BUILD = typeof __WEED_BUILD_INPUTS__ === 'string' && __WEED_BUILD_INPUTS__ !== '' ? __WEED_BUILD_INPUTS__ : null;
/**
 * This module's URL in a source build; '' in a webpack build (it defines __WEED_BUILD_INPUTS__), whose modules are not
 * files. N-251: webpack wrote a bare import.meta.url as the builder's own file:// path, so every bundle carried the
 * folder it was built in (a worktree's bundle never matched the main folder's) and published it. The test folds at
 * build time, so the bundle holds no import.meta.url.
 */
const MODULE_URL = typeof __WEED_BUILD_INPUTS__ === 'string' ? '' : import.meta.url;

/**
 * The modules whose code decides a packed atlas's pixels and tables, relative to this one: in a source build the key holds
 * their text's hash. A bundle's key holds its build's hash (BUNDLE_BUILD).
 */
export const ATLAS_CODE_MODULES = Object.freeze([
  './atlasBuild.js',
  './sourceFrames.js',
  './packedFrame.js',
  './atlasPlacement.js',
  './packedTables.js',
  './atlasDedup.js',
  './twinPage.js',
  './sharedNormals.js',
  './atlasBuiltins.js',
  './maxRectsPacker.js',
  './frameScan.js',
  './canvas2d.js',
  './atlasFrames.js',
  './atlasCache.js',
  './atlasFile.js',
  './atlasTables.js',
  './prismInference.js',
  '../pieceAssets.js',
  '../pieceTables.js',
  '../animationClips.js',
  '../lpcFile.js',
  '../../render/spriteMaps.js',
  '../../render/frameBase.js',
  '../../render/latheProfile.js',
  '../../render/mapsTable.js',
  '../../util/adobeAnimCompiler.js',
  '../../util/typedTree.js',
  '../../util/streamBytes.js',
  '../../util/utils.js',
  // The kernels that trim and pack (the source files above call them).
  '../../wasm/engine.wasm',
]);

/**
 * Lowercase hex SHA-256 of bytes or a string.
 * @param {ArrayBuffer | ArrayBufferView | string} data
 */
export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
  return hex;
}

/**
 * The packer's options as they decide the atlas, every default resolved (atlasBuild.js buildBigAtlas), the built-ins'
 * unshaded marks, the scene camera's heightScaleY, whether the characters bring their normal maps.
 * @param {object} options buildBigAtlas's options, and `lit` (pieceAssets.js)
 * @param {Array<{ name: string, unshaded?: boolean }>} builtins
 */
export function atlasCacheOptions(options = {}, builtins = []) {
  const pick = (k) => (options[k] !== undefined ? options[k] : ASSETS_DEFAULTS[k]);
  const h = Number(options.sceneHeightScaleY);
  const f = Number(options.sceneFloorScaleY);
  return {
    maxAtlasWidth: pick('maxAtlasWidth'),
    maxAtlasHeight: pick('maxAtlasHeight'),
    atlasPadding: pick('atlasPadding'),
    trimImages: pick('trimImages'),
    trimAlphaThreshold: pick('trimAlphaThreshold'),
    shareNormalsWithinDegrees: pick('shareNormalsWithinDegrees'),
    sceneHeightScaleY: Number.isFinite(h) ? h : null,
    sceneFloorScaleY: Number.isFinite(f) ? f : null,
    lit: options.lit === true,
    builtins: builtins.map((b) => [b.name, b.unshaded === true]),
  };
}

/**
 * The text a key hashes: canonical JSON of what decides the atlas.
 * @param {{ sources: object, options: object, builtins: Array<{ name: string, unshaded?: boolean }>,
 *   files: Array<[string, string]>, version: string, code: string | null }} parts sources: resolved (atlasSources.js
 *   withSourceUrls); files: [url, bytes' hash] sorted by url
 */
export function atlasCacheKeyText({ sources, options, builtins, files, version, code }) {
  return JSON.stringify({
    format: ATLAS_CACHE_FORMAT,
    version,
    code,
    sources,
    options: atlasCacheOptions(options, builtins),
    files,
  });
}

/**
 * The hash of a source build's atlas code (ATLAS_CODE_MODULES' text), or null where the modules are not files (a bundle).
 * @param {string} base this module's URL (import.meta.url; '' in a bundle)
 * @param {(url: string) => Promise<Response>} [fetchFn]
 */
export async function atlasCodeHash(base = MODULE_URL, fetchFn = (u) => fetch(u)) {
  if (!/^(https?|file):/.test(String(base))) return null;
  const texts = await Promise.all(ATLAS_CODE_MODULES.map(async (rel) => {
    const response = await fetchFn(new URL(rel, base).href);
    if (!response.ok) throw new Error(`atlas cache: ${rel} answered HTTP ${response.status}`);
    return response.text();
  }));
  return sha256Hex(texts.join('\u0000'));
}

/**
 * Read every file of an atlas's sources and hash its bytes.
 * @param {string[]} urls
 * @param {(url: string, what: string) => Promise<ArrayBuffer>} read
 * @returns {Promise<Array<[string, string]>>} [url, hash] in urls's order
 */
export function hashAtlasSources(urls, read) {
  return Promise.all(urls.map(async (url) => [url, await sha256Hex(await read(url, 'atlas source'))]));
}

/** The URLs an entry's files are keyed by: its atlas's slot (its sources' identity) and its key; a page's PNG by its index. */
function entryUrls(origin, slot, key) {
  const dir = `${origin}${ENTRY_PATH}/${slot}/${key}`;
  return { file: `${dir}${FILE_NAME}`, png: (page) => `${dir}/atlas-${page}.png`, maps: `${dir}/maps.rgba` };
}
const FILE_NAME = '/atlas.bin';

/**
 * The slot of an atlas: which scene's atlas an entry is (its sources' names and URLs), whatever their bytes, so a new entry
 * replaces the old ones of the same atlas. null for sources that name no file, which the cache leaves alone.
 * @param {object} sources resolved
 */
export async function atlasCacheSlot(sources) {
  const files = sourceFiles(sources);
  if (files.length === 0) return null;
  return (await sha256Hex(JSON.stringify([Object.values(sources).map(Object.keys), files]))).slice(0, 24);
}

/**
 * @typedef {{ atlas: import('./atlasTables.js').AtlasTables, characters: Record<string, object>, pngs: Blob[],
 *   maps: Uint8ClampedArray | null }} AtlasCacheEntry pngs: a page each (DX-ONEPATH step 5)
 */

/**
 * An entry, or null: none, or not one this engine reads.
 * @param {CacheStorage} storage
 * @param {string} origin
 * @param {string} slot
 * @param {string} key
 * @returns {Promise<AtlasCacheEntry | null>}
 */
export async function readAtlasCache(storage, origin, slot, key) {
  const cache = await storage.open(ATLAS_CACHE_NAME);
  const urls = entryUrls(origin, slot, key);
  const [fileResponse, mapsResponse] = await Promise.all([cache.match(urls.file), cache.match(urls.maps)]);
  if (!fileResponse) return null;
  const file = await fileResponse.arrayBuffer().then((bytes) => decodeAtlasFile(bytes, urls.file)).catch(() => null);
  if (file === null || (file.atlas.mapsSize && !mapsResponse)) return null;
  const pngResponses = await Promise.all(file.atlas.pages.map((_, p) => cache.match(urls.png(p))));
  if (pngResponses.some((r) => !r)) return null;
  const [pngs, maps] = await Promise.all([Promise.all(pngResponses.map((r) => r.blob())), mapsResponse ? mapsResponse.arrayBuffer() : null]);
  return { atlas: file.atlas, characters: file.characters, pngs, maps: maps ? new Uint8ClampedArray(maps) : null };
}

/**
 * SST-16: the entry an atlas's slot holds, whatever its key, or null. An atlas has one entry (writeAtlasCache drops the
 * slot's others once it has written its own), so the page can decode it while the key is computed and keep it only when
 * the keys match. Two entries (a write cut short before its clean-up): no guess.
 * @param {CacheStorage} storage
 * @param {string} origin
 * @param {string} slot
 * @returns {Promise<{ key: string, hit: AtlasCacheEntry } | null>}
 */
export async function readAtlasCacheSlot(storage, origin, slot) {
  const cache = await storage.open(ATLAS_CACHE_NAME);
  const prefix = `${origin}${ENTRY_PATH}/${slot}/`;
  let key = null;
  for (const request of await cache.keys()) {
    const url = typeof request === 'string' ? request : request.url;
    if (!url.startsWith(prefix) || !url.endsWith(FILE_NAME)) continue;
    if (key !== null) return null;
    key = url.slice(prefix.length, url.length - FILE_NAME.length);
  }
  if (key === null) return null;
  const hit = await readAtlasCache(storage, origin, slot, key);
  return hit ? { key, hit } : null;
}

/**
 * Write an entry, then drop the entries of the same slot under other keys.
 * @param {CacheStorage} storage
 * @param {string} origin
 * @param {string} slot
 * @param {string} key
 * @param {AtlasCacheEntry} entry
 */
export async function writeAtlasCache(storage, origin, slot, key, { atlas, characters, pngs, maps }) {
  const cache = await storage.open(ATLAS_CACHE_NAME);
  const urls = entryUrls(origin, slot, key);
  const put = (url, body, type) => cache.put(url, new Response(body, { headers: { 'content-type': type } }));
  // The atlas's file last: an entry is read only when it is there, so a write cut short is a miss, not half an atlas.
  if (maps) await put(urls.maps, maps, 'application/octet-stream');
  for (let p = 0; p < pngs.length; p++) await put(urls.png(p), pngs[p], 'image/png');
  await put(urls.file, await encodeAtlasFile({ atlas, characters }), 'application/octet-stream');
  const prefix = `${origin}${ENTRY_PATH}/${slot}/`;
  const mine = `${prefix}${key}/`;
  for (const request of await cache.keys()) {
    const url = typeof request === 'string' ? request : request.url;
    if (url.startsWith(prefix) && !url.startsWith(mine)) await cache.delete(request);
  }
}

/**
 * The cache this thread can use, or null: Cache Storage and crypto.subtle (a secure context: https, or localhost).
 * @returns {{ storage: CacheStorage, origin: string } | null}
 */
export function atlasCacheHere() {
  try {
    const storage = globalThis.caches;
    const origin = globalThis.location?.origin;
    if (!storage || typeof storage.open !== 'function' || !globalThis.crypto?.subtle || !origin || origin === 'null') return null;
    return { storage, origin };
  } catch {
    return null;
  }
}

/**
 * The key and slot of an atlas, or null for sources that name no file.
 * @param {{ sources: object, options: object, builtins: Array<{ name: string, unshaded?: boolean }>, bundle: boolean,
 *   read: (url: string, what: string) => Promise<ArrayBuffer>, version?: string, fetchFn?: (url: string) => Promise<Response>,
 *   codeBase?: string }} p sources: resolved; read: their files' bytes
 * @returns {Promise<{ key: string, slot: string } | null>}
 */
export async function atlasCacheKey({ sources, options, builtins, bundle, read, version = VERSION, fetchFn, codeBase }) {
  const urls = sourceFiles(sources);
  if (urls.length === 0) return null;
  const [files, code, slot] = await Promise.all([
    hashAtlasSources(urls, read),
    bundle ? BUNDLE_BUILD : atlasCodeHash(codeBase, fetchFn),
    atlasCacheSlot(sources),
  ]);
  const key = await sha256Hex(atlasCacheKeyText({ sources, options, builtins, files, version, code }));
  loadMark('atlas cache key');
  return { key, slot };
}

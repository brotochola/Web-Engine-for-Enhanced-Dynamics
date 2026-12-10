// SST-11: a scene's tilemaps loaded off the page's main thread. For each one, in parallel: its JSON fetched as bytes and
// its tileset fetched and decoded (createImageBitmap decodes off this thread), while a tilemap worker starts; the worker
// parses the JSON and lays the tile layers out in a SharedArrayBuffer (TileMap.buffersFromTiled), which is what every
// thread reads; the page then builds its TileMaps over those buffers (TileMap.initializeFromBuffers), as the workers do.
// Without a worker the page parses it itself: the same buffers. DX-FLOORNORMALS: a tilemap whose entry brings a normalMap or
// a heightMap gets its tileset's normal page too (floorNormals.js tilesetNormalPageFromBlobs), made by the same worker.

import { fetchAssetRead, resolvedAssetUrl } from '../util/fetchAsset.js';
import { loadMark } from '../util/loadMarks.js';
import { TileMap, tiledFromBytes } from './tileMap.js';
import { runJobOrHere, startAssetWorker } from './assetWorkerClient.js';
import { floorHeightSpec, tilemapMapsProblem, tilesetNormalPageFromBlobs } from '../render/floorNormals.js';

/**
 * Load a scene's tilemaps (config assets.tilemaps) and initialize TileMap on this thread. A tilemap that fails to load is
 * logged and left out, as before; the others keep their ids in the order the scene declares them.
 * @param {Record<string, { json: string, png: string, normalMap?: string, heightMap?: string | { png: string, maxHeight?: number } }>
 *   | null | undefined} tilemaps
 * @param {{ startWorker?: (script: string) => Promise<import('./assetWorkerClient.js').AssetWorker | null> }} [opts]
 * @returns {Promise<{ loaded: Record<string, { tilesetBitmap: ImageBitmap, normalPage?: { width: number, height: number,
 *   data: Uint8Array } }>, marks: Array<string | number> }>} loaded: the scene's loadedTilemaps (the renderer gets the
 *   tilesets and their normal pages); marks: the workers' load marks, flat
 */
export async function loadTilemaps(tilemaps, { startWorker = (script) => startAssetWorker(script) } = {}) {
  const loaded = {};
  const marks = [];
  if (!tilemaps) return { loaded, marks };
  const entries = Object.entries(tilemaps);
  // DX-FLOORNORMALS: a map written wrong fails the scene, before anything loads.
  for (const [tilemapId, config] of entries) {
    const problem = tilemapMapsProblem(tilemapId, config);
    if (problem !== null) throw new Error(`WeedJS: ${problem}`);
  }
  const results = await Promise.all(entries.map(async ([tilemapId, config], index) => {
    const worker = await startWorker('tilemapWorker');
    try {
      const what = `tilemap "${tilemapId}" JSON`;
      const heightSpec = floorHeightSpec(config);
      const [json, tileset, normalMap, heightMap] = await Promise.all([
        fetchAssetRead(config.json, what, (r) => r.arrayBuffer()),
        fetchAssetRead(config.png, `tilemap "${tilemapId}" tileset`, (r) => r.blob()),
        config.normalMap ? fetchAssetRead(config.normalMap, `tilemap "${tilemapId}" normalMap`, (r) => r.blob()) : null,
        heightSpec ? fetchAssetRead(heightSpec.url, `tilemap "${tilemapId}" heightMap`, (r) => r.blob()) : null,
      ]);
      loadMark('tilemap fetched');
      const bytes = json.body;
      const url = json.response.url || resolvedAssetUrl(config.json);
      const args = { bytes, tilemapId, index, what, url };
      const [built, tilesetBitmap] = await Promise.all([
        // The bytes go to the worker (transferred); a worker that then fails to load leaves the page to fetch them again.
        runJobOrHere(worker, 'tilemap', args, [bytes], async () => {
          const own = bytes.byteLength > 0 ? bytes : (await fetchAssetRead(config.json, what, (r) => r.arrayBuffer())).body;
          return TileMap.buffersFromTiled(tiledFromBytes(own, what, url), tilemapId, index);
        }),
        createImageBitmap(tileset.body),
      ]);
      // Tiled keeps a tileset in a file of its own by default, and the map then only names it: its columns are the
      // picture's. (Taken as 1, every tile past the first row's first came from outside the picture.)
      const drawn = built.meta.tilesets[0];
      if (drawn && !drawn.columns) drawn.columns = Math.floor(tilesetBitmap.width / built.meta.tileWidth) || 1;
      // DX-FLOORNORMALS: the tileset's normals at its texels, a tile the map's tile size (the size its cells draw).
      let normalPage = null;
      if (normalMap || heightMap) {
        const spec = {
          name: tilemapId, color: tileset.body, normalMap: normalMap ? normalMap.body : null, heightMap: heightMap ? heightMap.body : null,
          maxHeight: heightSpec ? heightSpec.maxHeight : 0, tileWidth: built.meta.tileWidth, tileHeight: built.meta.tileHeight,
        };
        normalPage = await runJobOrHere(worker, 'tilemapNormals', spec, [], () => tilesetNormalPageFromBlobs(spec));
        loadMark('tilemap normals');
      }
      return { tilemapId, built, tilesetBitmap, normalPage };
    } catch (error) {
      console.error(`❌ Failed to load tilemap "${tilemapId}":`, error);
      return null;
    } finally {
      if (worker) {
        for (const m of worker.takeMarks()) marks.push(m);
        worker.release();
      }
    }
  }));
  const sabs = {};
  const metadata = {};
  let id = 0;
  for (const r of results) {
    if (r === null) continue;
    loaded[r.tilemapId] = r.normalPage ? { tilesetBitmap: r.tilesetBitmap, normalPage: r.normalPage } : { tilesetBitmap: r.tilesetBitmap };
    sabs[r.tilemapId] = r.built.sab;
    // Ids follow the declared order among the tilemaps that loaded.
    metadata[r.tilemapId] = { ...r.built.meta, id: id++ };
  }
  if (id > 0) TileMap.initializeFromBuffers({ sabs, metadata });
  loadMark('tilemaps built');
  return { loaded, marks };
}

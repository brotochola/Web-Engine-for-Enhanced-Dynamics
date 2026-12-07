// DX-FLOORNORMALS: the floor maps of a scene's tiling and static layers, loaded with its assets. A layer of
// LAYER_KIND.TILING (the picture that repeats) or LAYER_KIND.STATIC (one big picture) brings `normalMap` or `heightMap`
// next to its `texture`, in a tilemap entry's forms. For each one, in parallel: its picture (its assets.textures URL) and
// its maps fetched, and a tilemap worker (the asset workers' protocol) makes its normal page (floorNormals.js
// pictureNormalPageFromBlobs): a TILING picture's Sobel wraps round its edges, so the relief repeats without seams.
// The renderer gets the pages by layer name (sceneWorkerBootstrap.js) and draws them while the layer shows that picture.

import { fetchAssetRead } from '../util/fetchAsset.js';
import { loadMark } from '../util/loadMarks.js';
import { LAYER_KIND } from '../util/configDefaults.js';
import { floorHeightSpec, floorMapsProblem, pictureNormalPageFromBlobs } from '../render/floorNormals.js';
import { runJobOrHere, startAssetWorker } from './assetWorkerClient.js';

/**
 * Whether a layer's config brings floor maps (a normalMap or a heightMap key, set).
 * @param {object|null|undefined} config config.layers.<name>
 */
export function layerBringsFloorMaps(config) {
  return !!config && (config.normalMap !== undefined || config.heightMap !== undefined);
}

/**
 * The checks at load for a layer's floor maps: what is wrong, or null. Only a tiling or static layer brings them, beside
 * the texture whose twins they are, an assets.textures entry (its picture's URL is what the maps are checked against).
 * @param {string} name the layer's
 * @param {object} config config.layers.<name>
 * @param {Record<string, unknown>|null|undefined} textures the scene's assets.textures
 * @returns {string|null}
 */
export function layerFloorMapsProblem(name, config, textures) {
  if (!layerBringsFloorMaps(config)) return null;
  const owner = `layers.${name}`;
  if (config.kind !== LAYER_KIND.TILING && config.kind !== LAYER_KIND.STATIC) {
    return `${owner} brings normalMap or heightMap, which a layer of kind LAYER_KIND.TILING or LAYER_KIND.STATIC takes ` +
      'beside its texture (a tilemap\'s go on its assets.tilemaps entry, a shader floor\'s relief is shader.normalFragment), ' +
      `not one of kind ${JSON.stringify(config.kind)}`;
  }
  const texture = typeof config.texture === 'string' ? config.texture : null;
  if (texture === null || !textures || typeof textures[texture] !== 'string') {
    return `${owner} brings normalMap or heightMap, twins of its texture, which is then the name of an assets.textures ` +
      `entry (the picture's URL), not ${JSON.stringify(config.texture)}`;
  }
  return floorMapsProblem(owner, config, 'picture');
}

/**
 * Load the floor maps of a scene's tiling and static layers (config.layers) into normal pages. A map written wrong
 * fails the scene before anything loads; a layer whose maps do not load (or are not its picture's size) is logged and
 * left out: its page is null, and the renderer then draws nothing of that layer, as a broken tilemap.
 * @param {Record<string, object>|null|undefined} layers config.layers
 * @param {Record<string, unknown>|null|undefined} textures assets.textures
 * @param {{ startWorker?: (script: string) => Promise<import('./assetWorkerClient.js').AssetWorker | null> }} [opts]
 * @returns {Promise<{ loaded: Record<string, { texture: string, wrap: boolean, page: { width: number, height: number,
 *   data: Uint8Array } | null }>, marks: Array<string | number> }>} loaded: by layer name; marks: the workers' load marks
 */
export async function loadFloorPictures(layers, textures, { startWorker = (script) => startAssetWorker(script) } = {}) {
  const loaded = {};
  const marks = [];
  if (!layers) return { loaded, marks };
  const entries = Object.entries(layers).filter(([, config]) => layerBringsFloorMaps(config));
  if (entries.length === 0) return { loaded, marks };
  for (const [name, config] of entries) {
    const problem = layerFloorMapsProblem(name, config, textures);
    if (problem !== null) throw new Error(`WeedJS: ${problem}`);
  }
  await Promise.all(entries.map(async ([name, config]) => {
    const wrap = config.kind === LAYER_KIND.TILING;
    const worker = await startWorker('tilemapWorker');
    try {
      const heightSpec = floorHeightSpec(config);
      const what = `layer "${name}"`;
      const [color, normalMap, heightMap] = await Promise.all([
        fetchAssetRead(textures[config.texture], `${what} texture`, (r) => r.blob()),
        config.normalMap ? fetchAssetRead(config.normalMap, `${what} normalMap`, (r) => r.blob()) : null,
        heightSpec ? fetchAssetRead(heightSpec.url, `${what} heightMap`, (r) => r.blob()) : null,
      ]);
      const spec = {
        name, color: color.body, normalMap: normalMap ? normalMap.body : null, heightMap: heightMap ? heightMap.body : null,
        maxHeight: heightSpec ? heightSpec.maxHeight : 0, wrap,
      };
      const page = await runJobOrHere(worker, 'pictureNormals', spec, [], () => pictureNormalPageFromBlobs(spec));
      loadMark('floor picture normals');
      loaded[name] = { texture: config.texture, wrap, page };
    } catch (error) {
      console.error(`❌ Failed to load the floor maps of layer "${name}" (the layer is left out):`, error);
      loaded[name] = { texture: config.texture, wrap, page: null };
    } finally {
      if (worker) {
        for (const m of worker.takeMarks()) marks.push(m);
        worker.release();
      }
    }
  }));
  return { loaded, marks };
}

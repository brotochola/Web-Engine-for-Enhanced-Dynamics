// SST-5 steps 1-3: a scene's atlas from its source files, off the page's main thread. The atlas worker reads every source,
// compiles the piece characters, packs and draws the atlas (atlasPackJob.js) and hands back its tables, the renderer's
// bitmaps and the decal textures; the page only draws the built-in textures (small canvases, utils.js's). Where there is no
// worker the page does the same on its own thread: the same atlas. SST-6: either loads it from the atlas cache
// (atlasCache.js) when the same scene packed it before (config.assets.atlasCache, on unless false).

import { resolveFloorScaleY, resolveHeightScaleY } from '../../util/cameraView.js';
import { ASSETS_DEFAULTS, unshadedGlowsOf } from '../../util/configDefaults.js';
import { debugWorkerLog } from '../../util/debugLog.js';
import { loadMark } from '../../util/loadMarks.js';
import { compileEngineWasm } from '../../util/sceneWorkerBootstrap.js';
import { runJobOrHere } from '../assetWorkerClient.js';
import { drawBuiltinTextures } from './atlasBuiltins.js';
import { atlasKernelsFrom } from './atlasKernels.js';
import { buildAtlas, packAtlas } from './atlasPackJob.js';
import { withSourceUrls } from './atlasSources.js';
import { AtlasTables } from './atlasTables.js';
import { makeCanvas2d } from './canvas2d.js';

// A pack on this thread (no worker, the inspector, the bake) takes the kernels from the page's compile of engine.wasm.
atlasKernelsFrom(compileEngineWasm);

/**
 * What a scene's config decides of its atlas.
 * @param {object} config the scene's
 * @param {object} [limits] maxAtlasWidth, maxAtlasHeight in place of its own
 */
export function atlasPackOptions({ assets = {}, camera = null, lighting, particle }, limits = {}) {
  return {
    ...assets,
    ...limits,
    // DX-MAPS: the twin page's bitmap is made from its texels as computed, not from a canvas.
    mapsCanvas: false,
    // DX-MAPCAMERA: the scene's heightScaleY, to which a sheet drawn for another camera has its heights scaled.
    sceneHeightScaleY: camera ? resolveHeightScaleY(camera) : NaN,
    // DX-PRISM: and its floorScaleY, the floor an isometric sheet without an artCamera was drawn on.
    sceneFloorScaleY: camera ? resolveFloorScaleY(camera) : NaN,
    // N-519: the lights read the characters' normal maps.
    lit: lighting?.enabled === true,
    decals: Boolean(particle?.decals),
  };
}

/** The built-in textures a scene's atlas holds. DX-GLOWRADIUS: halos that join the entities are unshaded. */
export function atlasBuiltinsOf(config) {
  return drawBuiltinTextures({ unshadedGlows: unshadedGlowsOf(config.lighting) })
    .map(({ name, canvas, unshaded }) => ({ name, image: canvas, unshaded }));
}

/**
 * Load a scene's atlas from its sources.
 * @param {object} sources atlasSources.js atlasSourcesOf's
 * @param {object} config the scene's
 * @param {{ worker: import('../assetWorkerClient.js').AssetWorker | null, limits?: object,
 *   onCharacters: (characters: Record<string, object>) => void }} opts limits: atlasPackOptions'; onCharacters: gets the
 *   piece characters before the atlas is packed (the scene sizes its memory from them)
 * @returns {Promise<{ atlas: AtlasTables, characters: Record<string, object>, imageBitmaps: ImageBitmap[],
 *   mapsBitmap: ImageBitmap | null, decals: Record<number, object> | null, inspect: () => Promise<Array<HTMLCanvasElement | OffscreenCanvas>>,
 *   inspectMaps: () => Promise<object | null> }>} imageBitmaps and inspect's canvases: a page each (DX-ONEPATH step 5)
 */
export async function loadPackedAtlas(sources, config, { worker, limits, onCharacters }) {
  const options = atlasPackOptions(config, limits);
  const builtins = atlasBuiltinsOf(config);
  const job = {
    sources: withSourceUrls(sources),
    options,
    // SST-6: the atlas cache, unless the scene turns it off; a bundle's code is named by the engine's version.
    cache: {
      enabled: (options.atlasCache ?? ASSETS_DEFAULTS.atlasCache) !== false,
      bundle: typeof window !== 'undefined' && window.WEED?.BUNDLE_MODE === true,
    },
  };
  // The last ones heard are the atlas's: a worker that stops half way has the page begin again.
  let characters = {};
  const heard = (loaded) => {
    characters = loaded;
    onCharacters(loaded);
  };
  const bitmaps = worker ? await Promise.all(builtins.map((b) => createImageBitmap(b.image))) : [];
  const packed = await runJobOrHere(
    worker,
    'pack',
    { ...job, builtins: bitmaps.map((image, i) => ({ ...builtins[i], image })) },
    bitmaps,
    // On this thread a miss's cache write runs on after the atlas is handed over.
    async () => {
      const { result } = await packAtlas({ ...job, builtins, makeCanvas: makeCanvas2d }, heard);
      return { ...result, atlas: result.atlas.data };
    },
    heard,
  );
  loadMark(packed.cache === 'hit' ? 'atlas from cache' : 'atlas packed');
  if (packed.cache === 'hit') debugWorkerLog('[Scene] bigAtlas loaded from the atlas cache');
  // The inspector and the download, on demand: the atlas packed again on this thread (a debug view: lazy is allowed).
  const again = () => buildAtlas({ sources, options: { ...options, decals: false, keepMapsTexels: true }, builtins });
  return {
    atlas: new AtlasTables(packed.atlas),
    characters,
    imageBitmaps: packed.imageBitmaps,
    mapsBitmap: packed.mapsBitmap,
    decals: packed.decals,
    inspect: async () => (await again()).canvases,
    // DBG-6: the twin page's texels for the inspector's maps modes (null: no sheet has maps).
    inspectMaps: async () => {
      const { mapsTexels, mapsSize } = await again();
      return mapsTexels ? { texels: mapsTexels, width: mapsSize.w, height: mapsSize.h } : null;
    },
  };
}

// The page's half of scripts/bakeBigAtlas.mjs: bakes a scene's atlas as the debug UI does and posts its files.

// The engine first: it defines the WEED global a scene file reads at its top level (N-657).
import '/src/index.js';
import { bakeAtlas } from '/src/core/atlas/atlasBake.js';
import { atlasSourcesOf } from '/src/core/atlas/atlasSources.js';

/** @param {{ sceneModule: string, sceneExport: string, upload: string }} p upload: where each file is posted, `?file=<name>` */
export async function bakeScene({ sceneModule, sceneExport, upload }) {
  const SceneClass = (await import(sceneModule))[sceneExport];
  if (!SceneClass) throw new Error(`Scene export "${sceneExport}" not found in ${sceneModule}`);
  const { config } = new SceneClass({ canvas: document.createElement('canvas') });
  const { files, atlas, characters, packMs } = await bakeAtlas(atlasSourcesOf(SceneClass.assets), config);
  for (const { name, blob } of files) {
    const response = await fetch(`${upload}?file=${name}`, { method: 'POST', body: blob });
    if (!response.ok) throw new Error(`${name} was not written: the bake's server answered ${response.status}`);
  }
  return { size: atlas.size, frames: atlas.frameCount, sheets: atlas.sheets.length, characters, packMs };
}

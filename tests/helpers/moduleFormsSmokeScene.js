import * as H from './moduleForms/helpers.js';
import { twice as double, EXTRA } from './moduleForms/reexports.js';

const { Scene, GameObject } = WEED;

/**
 * N-657: a scene whose files use the module forms the bundle's old import rewriter broke: a list of exports in one
 * declaration, a destructured export, re-exports (`export { x } from`, `export * from`), a namespace import, and import
 * text inside a string. Every thread imports the files as they are, so a worker computes what the page does.
 * scripts/smokeBundleBrowser.mjs runs it through each ESM bundle: the probe's sum, from a logic worker, reaches the
 * scene's onMessage (window.__moduleFormsSmoke).
 */
export const A = 1, B = 2;
export const { left, right } = { left: 3, right: 4 };
const QUOTED = "import nothing from 'nowhere.js'; export const NOT_EXPORTED = 1;";

/** What every form gives on this thread. */
export function moduleFormsSum() {
  return A + B + left + right + H.twice(H.SEVEN) + H.renamed + double(EXTRA) + QUOTED.length;
}

// Per logic worker (each has its own copy of this module).
let told = false;

export class ModuleFormsProbe extends GameObject {
  static components = [];

  tick() {
    if (told) return;
    told = true;
    ModuleFormsSmokeScene.send({ sum: moduleFormsSum(), url: import.meta.url });
  }
}

export class ModuleFormsSmokeScene extends Scene {
  static config = {
    worldWidth: 640,
    worldHeight: 360,
    seed: 7,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 64 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: 'webgl', maxVisibleRenderables: 64 },
    lighting: { enabled: false },
  };
  static entities = [[ModuleFormsProbe, 1]];

  create() {
    ModuleFormsProbe.spawn({ x: 320, y: 180 });
  }

  onMessage(data) {
    if (typeof window !== 'undefined') {
      window.__moduleFormsSmoke = { worker: data, page: { sum: moduleFormsSum(), url: import.meta.url } };
    }
  }
}

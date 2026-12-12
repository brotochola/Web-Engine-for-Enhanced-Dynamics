// SST-14: what only the page's side of a Scene uses (its init: shared buffers, the workers' start, the atlas, tilemaps,
// floor pictures and files; its memory report; the big atlas inspector). scene.js loads this module from Scene.init, not
// statically: every worker of a source build evaluates scene.js (through the scene module's `import WEED from
// '/src/index.js'`), and these modules and theirs (about 60, 800 KB) are of no use to a worker.
export { BigAtlasInspector } from './bigAtlasInspector.js';
export { atlasJsonOf } from './atlas/atlasJson.js';
export { installSceneAtlas, loadSceneAtlas } from './sceneAtlas.js';
export { loadTilemaps } from './tileMapLoad.js';
export { loadFloorPictures } from './floorPictureLoad.js';
export { buildTextureMetadata } from './atlas/textureMetadata.js';
export {
  buildMemoryUsageSummary,
  buildSceneMemoryUsageReport,
  getSharedBufferSize as getSharedBufferSizeFromBuffers,
} from '../util/sceneBufferMemory.js';
export {
  createSceneSharedBuffers, lightsWanted, resolveMaxLights, sceneEntitySlots, staticsRowsNeeded, teardownSceneSharedState,
} from '../util/sceneSharedBuffers.js';
export { assertSceneLoadLimits } from '../util/sceneLoadLimits.js';
export {
  bootSceneWorkers, createSceneWorkers, emitTexturesBeforeMemory, keyedSunPoolBeforeMemory, reserveBox2dBlock,
} from '../util/sceneWorkerBootstrap.js';
export { loadSceneFiles } from '../util/sceneFiles.js';

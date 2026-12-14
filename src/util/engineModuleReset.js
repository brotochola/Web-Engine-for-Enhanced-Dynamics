// SST-9: the engine's module state of one scene, put back as a realm that never ran a scene has it. The page calls it
// when a scene ends (sceneSharedBuffers.js teardownSceneSharedState, after it cleared the scene's shared flags), and a
// worker kept for the next scene calls it in its reset (AbstractWorker._resetForNextScene): both realms evaluate the
// same modules. It writes no shared memory: the page clears what the scene's memories hold, and a kept worker's old
// memories go with the old scene.
//
// N-666 (F5): each module resets its own state, beside it (sceneReset.js onSceneReset); this runs those resets, and
// does what is no module's: the scene's own classes and its generator.
import { runSceneResets } from './sceneReset.js';
// N-666: decorationPool.js and meshGeometry.js are being changed by another agent this round (F13): their resets move
// beside their state after that merge.
import { DecorationPool } from '../core/decorationPool.js';
import { MeshGeometry } from '../core/meshGeometry.js';

/**
 * The engine's module state of the scene that ends, cleared.
 * @param {Function[]} entityClasses the scene's entity classes (its registered types)
 * @param {Function[]} componentClasses the component classes its pools used
 * @param {object|null} rng the scene's seeded generator: globalThis.rng is cleared when it is that one
 */
export function resetEngineModules(entityClasses, componentClasses, rng) {
  // A game's component class outlives the scene; its id does not: the next scene numbers its own from 0.
  for (const C of componentClasses) C.componentId = null;

  for (const EntityClass of entityClasses) {
    if (EntityClass.instances) EntityClass.instances = [];
    EntityClass.poolSize = 0;
    EntityClass.freeList = null;
    EntityClass.freeListTop = null;
    EntityClass._activeList = null;
    EntityClass.entityIndices = null;
    EntityClass.startIndex = undefined;
    EntityClass.endIndex = undefined;
    EntityClass.entityType = undefined;
    if (EntityClass.sharedBuffer !== undefined) EntityClass.sharedBuffer = null;
  }
  if (rng && globalThis.rng === rng) globalThis.rng = null;

  runSceneResets();
  DecorationPool.reset();
  // N-666: its views of the scene's mesh memory and its warnings (the page put them back only at the next scene's start;
  // a kept worker, never).
  MeshGeometry.reset();
}

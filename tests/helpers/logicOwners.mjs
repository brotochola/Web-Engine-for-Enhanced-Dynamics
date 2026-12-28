// The column that says which logic worker owns each entity (src/util/logicOwner.js), for a world built by hand: a scene
// binds it in GameObject.initializeArrays, for Messages too.
import { GameObject } from '../../src/core/gameObject.js';
import { Messages } from '../../src/core/messages.js';
import * as logicOwner from '../../src/util/logicOwner.js';

/**
 * Binds `owners`, the index of each entity's logic worker (null: worker 0 has them all).
 * @param {ArrayLike<number> | null} owners
 * @returns {() => void} puts back what was bound
 */
export function bindLogicOwners(owners) {
  const before = GameObject._logicOwner;
  GameObject._logicOwner = Messages.owners = owners === null ? null : Uint8Array.from(owners);
  return () => {
    GameObject._logicOwner = Messages.owners = before;
  };
}

/**
 * The owners a scene gives its entities, none of them pinned: each type's ids lie one after another, its pool.
 * @param {ArrayLike<number>} types the type of each entity
 * @param {number} workers
 */
export function sceneOwners(types, workers) {
  const owners = new Uint8Array(types.length);
  for (let start = 0, end = 0; start < types.length; start = end) {
    while (end < types.length && types[end] === types[start]) end++;
    // A kernel may run on an engine from before the column (runKernelsVsRev), which splits by index.
    logicOwner.fillLogicOwners?.(owners, start, end - start, workers);
  }
  return owners;
}

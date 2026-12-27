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

/** The owners a scene gives the `n` entities of its first type, none of them pinned. */
export function blockOwners(n, workers) {
  const owners = new Uint8Array(n);
  // A kernel may run on an engine from before the column (runKernelsVsRev), which splits by index.
  logicOwner.fillLogicOwners?.(owners, 0, 0, n, workers);
  return owners;
}

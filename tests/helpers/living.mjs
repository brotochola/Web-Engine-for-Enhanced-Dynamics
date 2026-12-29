// Who is alive, for a test that starts no worker and no scene.
import { GameObject } from '../../src/core/gameObject.js';
import { bindLivingLists, livingOf, newLivingFrame } from '../../src/core/livingList.js';

/**
 * This thread's lists of these classes' living entities, as the page and each worker bind them at init, and a frame begun:
 * the classes need their entityType, startIndex and poolSize, or `types` gives them.
 * @param {Array<Function>} classes
 * @param {Array<{ entityType: number, startIndex: number, poolSize: number }>} [types]
 * @returns {() => void} takes them away again
 */
export function bindLiving(classes, types = classes.map(({ entityType, startIndex, poolSize }) => ({ entityType, startIndex, poolSize }))) {
  bindLivingLists(types, GameObject._liveOwner === null);
  classes.forEach((EntityClass, k) => {
    EntityClass._living = livingOf(types[k].entityType);
  });
  newLivingFrame();
  return () => {
    bindLivingLists([]);
    for (const EntityClass of classes) EntityClass._living = null;
  };
}

/** Calls `run`, and `look(i)` each time slot i's entity goes active: what another thread finds at that moment. */
export function atEachBirth(look, run) {
  const put = GameObject._putActive;
  GameObject._putActive = (i) => {
    put(i);
    look(i);
  };
  try {
    return run();
  } finally {
    GameObject._putActive = put;
  }
}

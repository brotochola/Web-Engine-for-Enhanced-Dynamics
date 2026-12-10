// The logic worker a spawn's config pinned an entity to (forceProcessOnLogicWorker), across a save.

import { GameObject } from '../gameObject.js';
import { classLogicWorker } from '../../util/logicOwner.js';

/**
 * The saved entities whose pin is not their class's: their spawn's config gave it, or took the class's away (-1). The
 * class gives its own pin again at the load. With one logic worker no entity is pinned, so there are none to save.
 * @param {Array<{ typeName: string, indices: Uint32Array }>} tables the save's entities
 * @param {object} scene
 * @returns {{ indices: Uint32Array, workers: Int32Array }|null} null: every saved entity is where its class puts it
 */
export function packSpawnPins(tables, scene) {
  const live = GameObject.forceProcessOnLogicWorker;
  if (!live) return null;
  const classOf = new Map(scene.registeredClasses.map((r) => [r.class.name, r.class]));
  const indices = [];
  const workers = [];
  for (const { typeName, indices: saved } of tables) {
    const ofClass = classLogicWorker(classOf.get(typeName), scene.numberOfLogicWorkers);
    for (let r = 0; r < saved.length; r++) {
      const worker = live[saved[r]];
      if (worker === ofClass) continue;
      indices.push(saved[r]);
      workers.push(worker);
    }
  }
  return indices.length > 0 ? { indices: Uint32Array.from(indices), workers: Int32Array.from(workers) } : null;
}

/**
 * The saved pins by saved entity index (undefined: none saved, its class decides).
 * @param {{ indices: Uint32Array, workers: Int32Array }|null} pins packSpawnPins'
 * @returns {Map<number, number>}
 */
export function spawnPinsByIndex(pins) {
  const byIndex = new Map();
  if (pins) for (let k = 0; k < pins.indices.length; k++) byIndex.set(pins.indices[k], pins.workers[k]);
  return byIndex;
}

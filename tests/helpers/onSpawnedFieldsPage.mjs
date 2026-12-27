// N-471: the page of the onSpawned-fields tests (tests/node/onSpawnedFields*.test.js): a scene of the classes a test
// names and its real logic workers, each in its own thread (logicThreads.mjs); frames logic0 first. What every onSpawned
// and tick did and read comes back in shared rows, and what the workers warn in `warnings`.
import { logicBlockRange } from '../../src/util/logicOwner.js';
import { startLogicThreads } from './logicThreads.mjs';
import { ROW, SEEN } from './onSpawnedFieldsWorld.mjs';

/**
 * @param {object} options
 * @param {Array<[Function, number]>} options.classes the scene's entity classes and their pool sizes, in order
 * @param {number} [options.logicWorkers] 2 by default
 * @param {object} [options.debug] the scene's config.debug, beside maxDebugDrawEntries
 */
export async function startWorld({ classes, logicWorkers = 2, debug = {} }) {
  const n = classes.reduce((sum, [, poolSize]) => sum + poolSize, 0);
  const seenSab = new SharedArrayBuffer((n * ROW + 1) * 4);
  const rows = new Int32Array(seenSab, 0, n * ROW);
  rows.fill(-1);
  for (let i = 0; i < n; i++) {
    rows[i * ROW + SEEN.TICKS] = 0;
    rows[i * ROW + SEEN.LIFE] = 0;
  }
  const cmd = new Int32Array(seenSab, n * ROW * 4, 1);
  const { scene, frame, warnings, stop } = await startLogicThreads({
    world: new URL('./onSpawnedFieldsWorld.mjs', import.meta.url).href,
    classes,
    logicWorkers,
    config: { debug },
    shared: seenSab,
  });
  const read = (i) => {
    const r = i * ROW;
    return {
      spawnedBy: rows[r + SEEN.SPAWNED_BY],
      tickedBy: rows[r + SEEN.TICKED_BY],
      field: rows[r + SEEN.FIELD],
      late: rows[r + SEEN.LATE],
      column: rows[r + SEEN.COLUMN],
      ticks: rows[r + SEEN.TICKS],
      life: rows[r + SEEN.LIFE],
    };
  };
  /** Class C's live entities in its list's order, each with the worker whose block holds it. */
  const blocks = (C) => {
    const list = C._activeList;
    const count = list[0];
    const owner = new Map();
    for (let w = 0; w < logicWorkers; w++) {
      const { start, end } = logicBlockRange(count, w, logicWorkers);
      for (let k = start; k < end; k++) owner.set(list[1 + k], w);
    }
    return owner;
  };
  return { scene, frame, read, blocks, cmd, warnings, stop };
}

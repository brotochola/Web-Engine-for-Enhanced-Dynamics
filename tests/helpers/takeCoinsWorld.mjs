// E-726: the entity classes of tests/node/despawnClaimed.test.js, imported by the page (the test) and by each logic
// worker's thread (logicThreads.mjs): coins, and a taker on each logic worker that despawns every coin it can.
import { GameObject } from '../../src/core/gameObject.js';

/** Words of the shared memory: whether the takers take, how many are at the line, their ticks, and the coins each took. */
export const [GO, AT_THE_LINE, TICKS, TAKEN, WORDS] = [0, 1, 2, 8, 16];

const here = { worker: -1, workers: 1, shared: new Int32Array(WORDS) };

export function bindWorld(shared, { workerIndex, totalLogicWorkers }) {
  here.worker = workerIndex;
  here.workers = totalLogicWorkers;
  here.shared = new Int32Array(shared);
}

export class Coin extends GameObject {}

/** One on each logic worker: they wait for each other and go over the same coins, in the same order, at once. */
export class Taker extends GameObject {
  tick() {
    const { shared, worker, workers } = here;
    shared[TICKS + worker]++;
    if (shared[GO] === 0) return;
    Atomics.add(shared, AT_THE_LINE, 1);
    const late = performance.now() + 5000;
    while (Atomics.load(shared, AT_THE_LINE) % workers !== 0) {
      if (performance.now() > late) throw new Error('the takers did not meet');
    }
    let taken = 0;
    for (let i = Coin.startIndex; i < Coin.startIndex + Coin.poolSize; i++) if (Coin.despawn(i)) taken++;
    shared[TAKEN + worker] += taken;
  }
}

/** Every class a worker's realm finds by name (the scene module's exports on self). */
export const WORLD_CLASSES = { Coin, Taker };

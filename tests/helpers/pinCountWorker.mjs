// Thread for tests/node/forceProcessOnLogicWorker.test.js: pins and unpins one entity of its own, of the type all the
// threads share, over and over, and leaves it pinned.
import { workerData } from 'node:worker_threads';

import { GameObject } from '../../src/core/gameObject.js';

const { forced, flags, counts, ready, index, threads } = workerData;
GameObject.forceProcessOnLogicWorker = new Int16Array(forced);
GameObject.entityTypeHasForcedLogicWorker = new Uint8Array(flags);
GameObject.entityTypeForcedLogicWorkerCount = new Uint16Array(counts);

const words = new Int32Array(ready);
Atomics.add(words, 0, 1);
while (Atomics.load(words, 0) < threads);

for (let round = 0; round < 100000; round++) {
  GameObject.writeForceProcessOnLogicWorker(index, 0, 1);
  GameObject.writeForceProcessOnLogicWorker(index, 0, -1);
}
GameObject.writeForceProcessOnLogicWorker(index, 0, 1);

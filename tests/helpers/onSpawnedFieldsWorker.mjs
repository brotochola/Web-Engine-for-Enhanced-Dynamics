// N-471: one logic worker of the onSpawned-fields tests (onSpawnedFieldsPage.mjs) in its own thread (its own realm: its
// own GameObject statics and instances, as a browser worker has). The real logicWorker.js, loaded by the harness, takes
// the real 'init' (the scene's shared buffers, built on the page) and then the page's messages as they come: the
// spawn messages, create()'s barrier and drain, 'step' for each frame. What it posts goes back to the page, and so
// does what it warns.
import { parentPort, workerData } from 'node:worker_threads';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { WORLD_CLASSES, bindSeen } from './onSpawnedFieldsWorld.mjs';

const { init, seenSab } = workerData;
console.warn = (...args) => parentPort.postMessage({ msg: 'threadWarn', workerIndex: init.workerIndex, text: args.map(String).join(' ') });
const worker = await loadWorker('logicWorker.js', 'logicWorker');
// The scene module's exports, as a worker's import of the scene puts them on self.
Object.assign(self, WORLD_CLASSES);
bindSeen(seenSab, init.globalEntityCount, init.workerIndex);
self.postMessage = (m) => {
  try {
    parentPort.postMessage(m);
  } catch {
    parentPort.postMessage({ msg: m?.msg ?? 'uncloneable' }); // the page here reads only the name of such a message
  }
};

parentPort.on('message', (data) => {
  quietly(() => worker.handleMessage({ data })).catch((error) => parentPort.postMessage({ msg: 'threadError', error: String(error?.stack || error) }));
});
try {
  await quietly(() => worker.handleMessage({ data: init }));
  parentPort.postMessage({ msg: 'threadReady', workerIndex: init.workerIndex });
} catch (error) {
  parentPort.postMessage({ msg: 'threadError', error: String(error?.stack || error) });
}

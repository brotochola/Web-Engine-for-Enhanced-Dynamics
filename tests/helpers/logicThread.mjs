// One logic worker of logicThreads.mjs in its own thread (its own realm: its own GameObject statics and instances, as a
// browser worker has). The real logicWorker.js, loaded by the harness, takes the real 'init' (the scene's shared buffers,
// built on the page) and then the page's messages as they come: the spawn messages, create()'s barrier and drain, 'step'
// for each frame. What it posts goes back to the page, and so does what it warns.
import { parentPort, workerData } from 'node:worker_threads';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';

const { init, world, shared } = workerData;
const { WORLD_CLASSES, bindWorld } = await import(world);
console.warn = (...args) => parentPort.postMessage({ msg: 'threadWarn', workerIndex: init.workerIndex, text: args.map(String).join(' ') });
const worker = await loadWorker('logicWorker.js', 'logicWorker');
// The scene module's exports, as a worker's import of the scene puts them on self.
Object.assign(self, WORLD_CLASSES);
bindWorld(shared, init);
self.postMessage = (m) => {
  try {
    parentPort.postMessage(m);
  } catch {
    parentPort.postMessage({ msg: m?.msg ?? 'uncloneable' }); // the page here reads only the name of such a message
  }
};

const handle = (data) => {
  quietly(() => worker.handleMessage({ data })).catch((error) => parentPort.postMessage({ msg: 'threadError', error: String(error?.stack || error) }));
};
parentPort.on('message', (data) => {
  // Node reads a port for as long as it finds messages there. A thread that lost its core after one step finds the next
  // one waiting, and would run frame after frame with the other workers' ports unread, their pinned spawns in them. So a
  // frame begins once every port has been read, as in a browser, where frames do not come by message.
  if (data?.msg === 'step') setImmediate(handle, data);
  else handle(data);
});
try {
  await quietly(() => worker.handleMessage({ data: init }));
  parentPort.postMessage({ msg: 'threadReady', workerIndex: init.workerIndex });
} catch (error) {
  parentPort.postMessage({ msg: 'threadError', error: String(error?.stack || error) });
}

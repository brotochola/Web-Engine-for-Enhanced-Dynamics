// F13: one thread of tests/node/seqWriteClaim.test.js, writing through the engine's seqlock writers (src/util/wordLock.js
// claimSeqWrite): a layer texture's change record (writeTextureUpload) or the sim clock (the Time.scale setter, which
// takes the clock's sequence). Roles (workerData.role):
// - upload: `rounds` rectangles into the record (each thread its own column: x = id, y = round);
// - clock: `rounds` scale sets on the bound clock;
// - page: a realm where Atomics.wait throws (a page's main thread), set before the lock's module loads; one rectangle.
// Each thread adds one to READY, waits for GO, writes, adds one to DONE.
import { parentPort, workerData } from 'node:worker_threads';

/** The control words; tests/node/seqWriteClaim.test.js uses the same. */
const CTRL = Object.freeze({ GO: 0, READY: 1, DONE: 2, WORDS: 4 });

const { role, ctrl: ctrlSab, target, rounds = 1, id = 0 } = workerData;
const ctrl = new Int32Array(ctrlSab);

if (role === 'page') {
  Atomics.wait = () => {
    throw new TypeError('Atomics.wait cannot be called in this context');
  };
}

const { writeTextureUpload } = await import('../../src/core/layerTextureUpload.js');
const { Time } = await import('../../src/core/timeScale.js');

function signal(index) {
  Atomics.add(ctrl, index, 1);
  Atomics.notify(ctrl, index);
}

signal(CTRL.READY);
if (role === 'page') {
  while (Atomics.load(ctrl, CTRL.GO) === 0) {}
} else {
  while (Atomics.load(ctrl, CTRL.GO) === 0) Atomics.wait(ctrl, CTRL.GO, 0);
}

if (role === 'clock') {
  Time.bind(target);
  for (let r = 0; r < rounds; r++) Time.scale = r & 1 ? 1 : 0.5;
} else {
  const view = new Int32Array(target);
  for (let r = 0; r < rounds; r++) writeTextureUpload(view, id, r, 1, 1, 4096, 4096, 0, 0);
}
signal(CTRL.DONE);
parentPort.postMessage('done');

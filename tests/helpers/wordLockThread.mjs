// N-669: one thread of tests/node/wordLock.test.js, taking a word lock through the engine's own callers (SharedAtomicPool,
// DecorationSpatial, DecorationPool), all on word 0 of one buffer. Roles (workerData.role):
// - holder: takes it, sleeps `holdMs` holding it (a thread the OS descheduled), notes the word's state, lets go;
// - waiter: once the holder holds it, takes it, adds one to the counter, lets go;
// - hammer: takes it `rounds` times, a plain counter +1 each time, every 64th time held ~150 µs (longer than the spin);
//   counts the releases that found the word CONTENDED (a waiter slept);
// - page: a realm where Atomics.wait throws (a page's main thread), set before the lock's module loads; takes it once.
import { parentPort, workerData } from 'node:worker_threads';

/** The control words; tests/node/wordLock.test.js uses the same. */
const CTRL = Object.freeze({ GO: 0, READY: 1, DONE: 2, COUNTER: 3, HOLDING: 4, HOLDER_SAW: 5, CONTENDED_RELEASES: 6, WORDS: 8 });

const { role, ctrl: ctrlSab, lock: lockSab, holdMs = 0, rounds = 0, id = 0 } = workerData;
const ctrl = new Int32Array(ctrlSab);
const lockView = new Int32Array(lockSab, 0, 1);

if (role === 'page') {
  Atomics.wait = () => {
    throw new TypeError('Atomics.wait cannot be called in this context');
  };
}

const { SharedAtomicPool } = await import('../../src/core/sharedAtomicPool.js');
const { DecorationSpatial } = await import('../../src/core/decorationSpatial.js');
const { DecorationPool } = await import('../../src/core/decorationPool.js');
DecorationSpatial._lock = lockView;
DecorationPool._activeListLock = lockView;

/** The lock through caller `k % 3`: the joints' pool lock, the decoration grid's, the decoration list's. */
function take(k) {
  const by = k % 3;
  if (by === 0) SharedAtomicPool.acquireSpinLock(lockView);
  else if (by === 1) DecorationSpatial._lockSpatial();
  else DecorationPool._lockActiveList();
}

function give(k) {
  const by = k % 3;
  if (by === 0) SharedAtomicPool.releaseSpinLock(lockView);
  else if (by === 1) DecorationSpatial._unlockSpatial();
  else DecorationPool._unlockActiveList();
}

/** Wait for ctrl[index] to become non-zero; a page cannot block, so it spins. */
function awaitWord(index) {
  if (role === 'page') {
    while (Atomics.load(ctrl, index) === 0) {}
    return;
  }
  while (Atomics.load(ctrl, index) === 0) Atomics.wait(ctrl, index, 0);
}

function busyUs(us) {
  const until = performance.now() + us / 1000;
  let n = 0;
  while (performance.now() < until) n++;
  return n;
}

function finish() {
  Atomics.add(ctrl, CTRL.DONE, 1);
  if (role !== 'page') Atomics.notify(ctrl, CTRL.DONE);
  parentPort.postMessage('done');
}

Atomics.add(ctrl, CTRL.READY, 1);
awaitWord(CTRL.GO);
if (role === 'holder') {
  take(id);
  Atomics.store(ctrl, CTRL.HOLDING, 1);
  Atomics.notify(ctrl, CTRL.HOLDING);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const until = performance.now() + holdMs;
  for (let left = holdMs; left > 0; left = until - performance.now()) Atomics.wait(nap, 0, 0, left);
  Atomics.store(ctrl, CTRL.HOLDER_SAW, Atomics.load(lockView, 0));
  give(id);
} else if (role === 'waiter' || role === 'page') {
  awaitWord(CTRL.HOLDING);
  take(id);
  ctrl[CTRL.COUNTER] = ctrl[CTRL.COUNTER] + 1;
  give(id);
} else if (role === 'hammer') {
  for (let r = 0; r < rounds; r++) {
    const k = id + r;
    take(k);
    ctrl[CTRL.COUNTER] = ctrl[CTRL.COUNTER] + 1;
    if ((r & 63) === 63) busyUs(150);
    if (Atomics.load(lockView, 0) === 2) Atomics.add(ctrl, CTRL.CONTENDED_RELEASES, 1);
    give(k);
  }
}
finish();

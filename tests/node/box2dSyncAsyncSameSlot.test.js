import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

/**
 * N-676. A sync query (claimSync) made on a worker whose own `...Async` call of the same slot holds it (claimed,
 * answered, not yet read) waited forever: the slot goes IDLE only when the async continuation reads it, and that needs
 * the event loop the blocked Atomics.wait never yields. The sync claim now throws instead, and once the async call has
 * read its answer the sync claim works again.
 *
 * Run in a worker thread so the old hang fails the test after a timeout instead of blocking the suite.
 */
const WORKER = `
const { parentPort } = require('node:worker_threads');
(async () => {
  await import(${JSON.stringify(new URL('../../src/box2d/box2dSyncSlotImpl.js', import.meta.url).href)});
  const Slot = globalThis.Box2dSyncSlot;
  const i32 = new Int32Array(new SharedArrayBuffer(64));
  await Slot.claimAsync(i32, () => {});
  Slot.post(i32);
  Slot.answer(i32, 2); // physics answered (DONE); the async call has not read it yet
  let threw = null;
  try {
    Slot.claimSync(i32);
  } catch (e) {
    threw = e.message;
  }
  await Slot.waitDoneAsync(i32, () => Slot.release(i32));
  Slot.claimSync(i32); // the async call read and released: the sync claim takes the slot
  Slot.release(i32);
  parentPort.postMessage({ threw });
})().catch((e) => parentPort.postMessage({ error: String(e && e.stack || e) }));
`;

test('N-676: a sync claim beside its own unread async claim throws instead of waiting forever', async () => {
  const worker = new Worker(WORKER, { eval: true });
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the sync claim hung (N-676)')), 3000);
      worker.once('message', (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      worker.once('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    assert.equal(result.error, undefined, result.error);
    assert.ok(result.threw, 'the sync claim returned instead of throwing');
    assert.match(result.threw, /Async/);
  } finally {
    await worker.terminate();
  }
});

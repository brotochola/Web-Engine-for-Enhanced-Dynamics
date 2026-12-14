// N-669: the cross-thread list locks (src/util/wordLock.js) through the engine's own callers, on real threads: a holder
// that sleeps holding the lock puts its waiters to sleep (they burn next to no CPU) and every one of them gets it when it
// lets go; many threads hammering one lock, some holds longer than the spin, lose no update and no wake-up; a realm that
// cannot block (a page's main thread) spins and never calls Atomics.wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { Worker } from 'node:worker_threads';

import { acquireWordLock, releaseWordLock } from '../../src/util/wordLock.js';

/** tests/helpers/wordLockThread.mjs's control words. */
const CTRL = Object.freeze({ GO: 0, READY: 1, DONE: 2, COUNTER: 3, HOLDING: 4, HOLDER_SAW: 5, CONTENDED_RELEASES: 6, WORDS: 8 });
const THREAD = new URL('../helpers/wordLockThread.mjs', import.meta.url);
const CPUS = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
/** A wall-clock deadline for each phase: a lost wake-up hangs, and this turns it into a failure. */
const DEADLINE_MS = 60000;

function shared() {
  return { ctrl: new Int32Array(new SharedArrayBuffer(CTRL.WORDS * 4)), lock: new Int32Array(new SharedArrayBuffer(64)) };
}

function start(role, ctrl, lock, extra = {}) {
  const w = new Worker(THREAD, { workerData: { role, ctrl: ctrl.buffer, lock: lock.buffer, ...extra } });
  w.on('error', (e) => {
    w.failed = e;
  });
  return w;
}

/** Sleep (this is Node: the test's main thread may block) until ctrl[index] reaches `want`, or fail at the deadline. */
function awaitCount(ctrl, index, want, workers) {
  const until = performance.now() + DEADLINE_MS;
  for (let seen = Atomics.load(ctrl, index); seen < want; seen = Atomics.load(ctrl, index)) {
    for (const w of workers) if (w.failed) throw w.failed;
    assert.ok(performance.now() < until, `ctrl[${index}] stuck at ${seen} of ${want}: a waiter was never woken`);
    Atomics.wait(ctrl, index, seen, 100);
  }
}

async function end(workers) {
  await Promise.all(workers.map((w) => w.terminate()));
  for (const w of workers) if (w.failed) throw w.failed;
}

function go(ctrl) {
  Atomics.store(ctrl, CTRL.GO, 1);
  Atomics.notify(ctrl, CTRL.GO);
}

test('a free lock is taken and let go on one thread, its word back to 0', () => {
  const lock = new Int32Array(new SharedArrayBuffer(16));
  acquireWordLock(lock, 2);
  assert.equal(lock[2], 1, 'held');
  releaseWordLock(lock, 2);
  assert.deepEqual(Array.from(lock), [0, 0, 0, 0], 'free, its neighbours untouched');
});

test('waiters on a holder that sleeps holding the lock sleep too, and each gets it when it lets go', async () => {
  const { ctrl, lock } = shared();
  const waiters = 4;
  const holdMs = 300;
  const workers = [start('holder', ctrl, lock, { holdMs, id: 0 })];
  for (let k = 0; k < waiters; k++) workers.push(start('waiter', ctrl, lock, { id: k }));
  awaitCount(ctrl, CTRL.READY, waiters + 1, workers);
  const cpu0 = process.cpuUsage();
  go(ctrl);
  awaitCount(ctrl, CTRL.DONE, waiters + 1, workers);
  const cpu = process.cpuUsage(cpu0);
  await end(workers);
  const cpuMs = (cpu.user + cpu.system) / 1000;
  assert.equal(ctrl[CTRL.HOLDER_SAW], 2, 'a waiter marked the word to sleep on it while the holder slept');
  assert.equal(ctrl[CTRL.COUNTER], waiters, 'every waiter got the lock');
  assert.equal(lock[0], 0, 'free at the end');
  // Spinning waiters would burn about waiters x holdMs (1 200 ms); sleeping ones a few spins each. Windows counts CPU
  // time in 15.6 ms ticks, so the bound is loose.
  assert.ok(cpuMs < (waiters * holdMs) / 4, `the waiters burned ${cpuMs.toFixed(0)} ms of CPU over a ${holdMs} ms hold`);
});

test('many threads hammering one lock, some holds past the spin: no lost update, no lost wake-up', async () => {
  const { ctrl, lock } = shared();
  const threads = Math.min(16, Math.max(8, CPUS * 2));
  const rounds = 2000;
  const workers = [];
  for (let id = 0; id < threads; id++) workers.push(start('hammer', ctrl, lock, { rounds, id }));
  awaitCount(ctrl, CTRL.READY, threads, workers);
  go(ctrl);
  awaitCount(ctrl, CTRL.DONE, threads, workers);
  await end(workers);
  assert.equal(ctrl[CTRL.COUNTER], threads * rounds, 'the plain counter is exact');
  assert.ok(ctrl[CTRL.CONTENDED_RELEASES] > 0, 'some waiters slept on the word (the sleep path ran)');
  assert.equal(lock[0], 0, 'free at the end');
});

test('a realm that cannot block (a page) spins for the lock and never calls Atomics.wait', async () => {
  const { ctrl, lock } = shared();
  const workers = [start('holder', ctrl, lock, { holdMs: 100, id: 1 }), start('page', ctrl, lock, { id: 2 })];
  workers.push(start('waiter', ctrl, lock, { id: 0 }));
  awaitCount(ctrl, CTRL.READY, 3, workers);
  go(ctrl);
  awaitCount(ctrl, CTRL.DONE, 3, workers);
  await end(workers);
  assert.equal(ctrl[CTRL.COUNTER], 2, 'the page and the worker both got the lock');
  assert.equal(lock[0], 0, 'free at the end');
});

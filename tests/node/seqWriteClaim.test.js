// F13: the seqlock writers (src/util/wordLock.js claimSeqWrite / releaseSeqWrite) through the engine's own callers, on
// real threads: writers that find the generation held by a writer the OS descheduled sleep (they burn next to no CPU)
// and each lands its write when it lets go; many writers with a few long holds lose no write and no wake-up; a realm
// that cannot block (a page's main thread) spins and still gets it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { claimSeqWrite, releaseSeqWrite } from '../../src/util/wordLock.js';
import { TEXTURE_UPLOAD_INTS, readTextureUpload } from '../../src/core/layerTextureUpload.js';
import { CLOCK_BYTES } from '../../src/core/timeScale.js';

/** tests/helpers/seqWriteThread.mjs's control words. */
const CTRL = Object.freeze({ GO: 0, READY: 1, DONE: 2, WORDS: 4 });
const THREAD = new URL('../helpers/seqWriteThread.mjs', import.meta.url);
/** A wall-clock deadline for each phase: a lost wake-up hangs, and this turns it into a failure. */
const DEADLINE_MS = 60000;
/** The sim clock's sequence word: Int32 word 1 of the clock buffer (Time.bind). */
const CLOCK_SEQ = 1;

function start(role, ctrl, target, extra = {}) {
  const w = new Worker(THREAD, { workerData: { role, ctrl: ctrl.buffer, target, ...extra } });
  w.on('error', (e) => {
    w.failed = e;
  });
  return w;
}

/** Sleep until ctrl[index] reaches `want`, or fail at the deadline. */
function awaitCount(ctrl, index, want, workers) {
  const until = performance.now() + DEADLINE_MS;
  for (let seen = Atomics.load(ctrl, index); seen < want; seen = Atomics.load(ctrl, index)) {
    for (const w of workers) if (w.failed) throw w.failed;
    assert.ok(performance.now() < until, `ctrl[${index}] stuck at ${seen} of ${want}: a writer was never woken`);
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

/** This thread sleeps `ms` (a writer the OS descheduled while it held a generation). */
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

test('a free generation is claimed even -> odd and let go to the next even value', () => {
  const words = new Int32Array(new SharedArrayBuffer(16));
  words[1] = 6;
  assert.equal(claimSeqWrite(words, 1), 6, 'the even value it held');
  assert.equal(words[1], 7, 'odd while the write runs');
  releaseSeqWrite(words, 1);
  assert.deepEqual(Array.from(words), [0, 8, 0, 0], 'the next even value, its neighbours untouched');
});

test('writers that find the generation held sleep, and each lands its write when the holder lets go', async () => {
  const ctrl = new Int32Array(new SharedArrayBuffer(CTRL.WORDS * 4));
  const upload = new Int32Array(new SharedArrayBuffer(TEXTURE_UPLOAD_INTS * 4));
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  const clockSeq = new Int32Array(clock);
  const perKind = 3;
  const holdMs = 300;
  const workers = [];
  for (let k = 0; k < perKind; k++) {
    workers.push(start('upload', ctrl, upload.buffer, { id: 10 + k }));
    workers.push(start('clock', ctrl, clock));
  }
  awaitCount(ctrl, CTRL.READY, workers.length, workers);
  // This thread is the writer the OS descheduled: it holds both generations through the whole hold.
  assert.equal(claimSeqWrite(upload, 0), 0);
  assert.equal(claimSeqWrite(clockSeq, CLOCK_SEQ), 0);
  const cpu0 = process.cpuUsage();
  go(ctrl);
  sleepMs(holdMs);
  const cpu = process.cpuUsage(cpu0);
  assert.equal(Atomics.load(ctrl, CTRL.DONE), 0, 'no writer wrote while the generation was held');
  // The held write lands its rectangle, then lets go; the sleepers wake and write in turn.
  upload.set([50, 50, 1, 1], 1);
  releaseSeqWrite(upload, 0);
  releaseSeqWrite(clockSeq, CLOCK_SEQ);
  awaitCount(ctrl, CTRL.DONE, workers.length, workers);
  await end(workers);
  assert.equal(upload[0], 2 + 2 * perKind, 'one odd/even pair a write, none lost');
  assert.equal(clockSeq[CLOCK_SEQ], 2 + 2 * perKind, 'the clock: one odd/even pair a scale set');
  const out = {};
  assert.ok(readTextureUpload(upload, out));
  // The union of (50,50,1,1) and each writer's (10 + k, 0, 1, 1).
  assert.deepEqual([out.x, out.y, out.w, out.h], [10, 0, 41, 51]);
  // Spinning writers would burn about 6 x 300 ms; sleeping ones a few spins each. Windows counts CPU time in 15.6 ms
  // ticks, so the bound is loose.
  const cpuMs = (cpu.user + cpu.system) / 1000;
  assert.ok(
    cpuMs < (workers.length * holdMs) / 4,
    `the writers burned ${cpuMs.toFixed(0)} ms of CPU over a ${holdMs} ms hold`,
  );
});

test('many writers, some holds past the spin: no write lost, no wake-up lost', async () => {
  const ctrl = new Int32Array(new SharedArrayBuffer(CTRL.WORDS * 4));
  const upload = new Int32Array(new SharedArrayBuffer(TEXTURE_UPLOAD_INTS * 4));
  const threads = 8;
  const rounds = 2000;
  const workers = [];
  for (let k = 0; k < threads; k++) workers.push(start('upload', ctrl, upload.buffer, { id: k, rounds }));
  awaitCount(ctrl, CTRL.READY, threads, workers);
  go(ctrl);
  // Long holds among the writers' short ones, so some of them sleep and must be woken.
  let holds = 0;
  const until = performance.now() + DEADLINE_MS;
  while (Atomics.load(ctrl, CTRL.DONE) < threads && performance.now() < until) {
    claimSeqWrite(upload, 0);
    sleepMs(2);
    releaseSeqWrite(upload, 0);
    holds++;
    sleepMs(1);
  }
  awaitCount(ctrl, CTRL.DONE, threads, workers);
  await end(workers);
  assert.equal(upload[0], 2 * (threads * rounds + holds), 'every write claimed the generation alone');
  const out = {};
  assert.ok(readTextureUpload(upload, out));
  assert.deepEqual([out.x, out.y, out.w, out.h], [0, 0, threads, rounds], 'every rectangle in the union');
});

test('a realm that cannot block (a page) spins on a held generation and claims it when let go', async () => {
  const ctrl = new Int32Array(new SharedArrayBuffer(CTRL.WORDS * 4));
  const upload = new Int32Array(new SharedArrayBuffer(TEXTURE_UPLOAD_INTS * 4));
  const workers = [start('page', ctrl, upload.buffer, { id: 3 })];
  awaitCount(ctrl, CTRL.READY, 1, workers);
  claimSeqWrite(upload, 0);
  go(ctrl);
  sleepMs(50);
  assert.equal(Atomics.load(ctrl, CTRL.DONE), 0);
  releaseSeqWrite(upload, 0);
  awaitCount(ctrl, CTRL.DONE, 1, workers);
  await end(workers);
  assert.equal(upload[0], 4);
});

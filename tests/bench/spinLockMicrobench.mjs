// Kernel: the engine's cross-thread list locks (N-669), through their own code: SharedAtomicPool.acquireSpinLock /
// releaseSpinLock (the joints' list lock) and DecorationSpatial._lockSpatial / _unlockSpatial (the decoration grid's,
// which the misc worker takes once a row each frame), and the seqlock writers' claims: writeTextureUpload (a layer
// texture's change record, logic workers) and the sim clock's Time._lockSim / _unlockSim (the main frame's step, a
// scale set). Imports src/; patches nothing, so it runs on both sides of a change to the locks.
//
//   node tests/bench/spinLockMicrobench.mjs
//   node tests/bench/spinLockMicrobench.mjs --output tests/results/spin-lock/kernel.json
//   node tests/bench/spinLockMicrobench.mjs --threads 32 --rounds 4000 --hold-ms 200
//
// Cases:
// - uncontended (pool, spatial): one thread takes and lets go of a free lock; ops = pairs a second.
// - uncontended seqlock writers (texture upload, sim clock): one thread's whole write, claim to release.
// - contended: `--threads` worker_threads (default twice the logical CPUs: more threads than cores) each take the pool
//   lock `--rounds` times; inside it a plain (not atomic) counter goes up by one and a little work runs (about a
//   microsecond). The counter must come out exactly threads x rounds. Reports the wall time, the process's CPU time and
//   pairs a second.
// - stuck: one thread takes the lock and sleeps `--hold-ms` holding it (an OS that deschedules a holder), while one
//   waiter a logical CPU asks for it. Reports the CPU time the waiters spent while it slept: a waiter that spins burns
//   the whole hold, one that sleeps on the lock word next to none.
// CPU time is the process's (process.cpuUsage, every thread); on Windows it moves in 15.6 ms ticks.

import os from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { SharedAtomicPool } from '../../src/core/sharedAtomicPool.js';
import { DecorationSpatial } from '../../src/core/decorationSpatial.js';
import { TEXTURE_UPLOAD_INTS, writeTextureUpload } from '../../src/core/layerTextureUpload.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { isCli, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const CPUS = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;

/** Control words: [0] go (round), [1] threads ready, [2] threads done, [3] the counter, [4] holder has the lock. */
const GO = 0;
const READY = 1;
const DONE = 2;
const COUNTER = 3;
const HOLDING = 4;
const CTRL_WORDS = 8;

/** The critical section's work: about a microsecond of integer mixing on the thread's own word. */
const WORK = 40;
function work(seed) {
  let h = seed | 0;
  for (let k = 0; k < WORK; k++) h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) + k;
  return h;
}

function pairsPool(lockView, n) {
  for (let i = 0; i < n; i++) {
    SharedAtomicPool.acquireSpinLock(lockView);
    SharedAtomicPool.releaseSpinLock(lockView);
  }
}

function pairsSpatial(n) {
  for (let i = 0; i < n; i++) {
    DecorationSpatial._lockSpatial();
    DecorationSpatial._unlockSpatial();
  }
}

/** One writer's rectangle into a texture's change record (claim, union, release), as Layer.updateTexture does. */
function writesTextureUpload(view, n) {
  for (let i = 0; i < n; i++) writeTextureUpload(view, i & 63, 3, 4, 5, 256, 256, 0, 0);
}

function pairsSimClock(n) {
  for (let i = 0; i < n; i++) {
    Time._lockSim();
    Time._unlockSim();
  }
}

function cpuMs(since) {
  const u = process.cpuUsage(since);
  return (u.user + u.system) / 1000;
}

// ---------------------------------------------------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------------------------------------------------

function contendedThread() {
  const { ctrl: ctrlSab, lock: lockSab, rounds, id } = workerData;
  const ctrl = new Int32Array(ctrlSab);
  const lock = new Int32Array(lockSab);
  let h = id;
  // Warm the lock's code before the clock starts.
  for (let i = 0; i < 2000; i++) h = work(h);
  Atomics.add(ctrl, READY, 1);
  Atomics.notify(ctrl, READY);
  while (Atomics.load(ctrl, GO) === 0) Atomics.wait(ctrl, GO, 0);
  for (let r = 0; r < rounds; r++) {
    SharedAtomicPool.acquireSpinLock(lock);
    ctrl[COUNTER] = ctrl[COUNTER] + 1;
    h = work(h);
    SharedAtomicPool.releaseSpinLock(lock);
  }
  Atomics.add(ctrl, DONE, 1);
  Atomics.notify(ctrl, DONE);
  parentPort.postMessage(h);
}

function holderThread() {
  const { ctrl: ctrlSab, lock: lockSab, holdMs } = workerData;
  const ctrl = new Int32Array(ctrlSab);
  const lock = new Int32Array(lockSab);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  Atomics.add(ctrl, READY, 1);
  Atomics.notify(ctrl, READY);
  while (Atomics.load(ctrl, GO) === 0) Atomics.wait(ctrl, GO, 0);
  SharedAtomicPool.acquireSpinLock(lock);
  Atomics.store(ctrl, HOLDING, 1);
  Atomics.notify(ctrl, HOLDING);
  // Descheduled while holding: sleep the whole hold, woken by nobody.
  const until = performance.now() + holdMs;
  for (let left = holdMs; left > 0; left = until - performance.now()) Atomics.wait(nap, 0, 0, left);
  SharedAtomicPool.releaseSpinLock(lock);
  Atomics.add(ctrl, DONE, 1);
  Atomics.notify(ctrl, DONE);
  parentPort.postMessage(0);
}

function waiterThread() {
  const { ctrl: ctrlSab, lock: lockSab } = workerData;
  const ctrl = new Int32Array(ctrlSab);
  const lock = new Int32Array(lockSab);
  Atomics.add(ctrl, READY, 1);
  Atomics.notify(ctrl, READY);
  while (Atomics.load(ctrl, HOLDING) === 0) Atomics.wait(ctrl, HOLDING, 0);
  SharedAtomicPool.acquireSpinLock(lock);
  ctrl[COUNTER] = ctrl[COUNTER] + 1;
  SharedAtomicPool.releaseSpinLock(lock);
  Atomics.add(ctrl, DONE, 1);
  Atomics.notify(ctrl, DONE);
  parentPort.postMessage(0);
}

// ---------------------------------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------------------------------

function start(role, data) {
  return new Worker(fileURLToPath(import.meta.url), { workerData: { role, ...data } });
}

function waitCount(ctrl, index, want) {
  for (let seen = Atomics.load(ctrl, index); seen < want; seen = Atomics.load(ctrl, index)) Atomics.wait(ctrl, index, seen, 50);
}

async function finish(threads) {
  await Promise.all(threads.map((t) => new Promise((resolve) => t.once('message', resolve))));
  await Promise.all(threads.map((t) => t.terminate()));
}

async function runContended(threads, rounds) {
  const ctrl = new Int32Array(new SharedArrayBuffer(CTRL_WORDS * 4));
  const lock = new Int32Array(new SharedArrayBuffer(64));
  const workers = [];
  for (let id = 0; id < threads; id++) workers.push(start('contended', { ctrl: ctrl.buffer, lock: lock.buffer, rounds, id }));
  waitCount(ctrl, READY, threads);
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  Atomics.store(ctrl, GO, 1);
  Atomics.notify(ctrl, GO);
  waitCount(ctrl, DONE, threads);
  const ms = performance.now() - t0;
  const cpu = cpuMs(cpu0);
  await finish(workers);
  const total = threads * rounds;
  const counter = ctrl[COUNTER];
  const exact = counter === total;
  console.log(
    `spin-lock contended (${threads} threads on ${CPUS} logical CPUs, ${rounds} rounds each): ${ms.toFixed(1)} ms wall, ` +
      `${cpu.toFixed(0)} ms CPU, ${Math.round((total / ms) * 1000).toLocaleString()} pairs/s, counter ${counter}/${total}` +
      (exact ? '' : ' LOST UPDATES'),
  );
  return { threads, rounds, ms, cpuMs: cpu, iterations: total, opsPerSec: (total / ms) * 1000, counter, exact };
}

async function runStuck(waiters, holdMs) {
  const ctrl = new Int32Array(new SharedArrayBuffer(CTRL_WORDS * 4));
  const lock = new Int32Array(new SharedArrayBuffer(64));
  const workers = [start('holder', { ctrl: ctrl.buffer, lock: lock.buffer, holdMs })];
  for (let id = 0; id < waiters; id++) workers.push(start('waiter', { ctrl: ctrl.buffer, lock: lock.buffer }));
  waitCount(ctrl, READY, waiters + 1);
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  Atomics.store(ctrl, GO, 1);
  Atomics.notify(ctrl, GO);
  waitCount(ctrl, DONE, waiters + 1);
  const ms = performance.now() - t0;
  const cpu = cpuMs(cpu0);
  await finish(workers);
  const perWaiter = cpu / waiters;
  console.log(
    `spin-lock stuck holder (${holdMs} ms asleep holding, ${waiters} waiters): ${ms.toFixed(1)} ms wall, ` +
      `${cpu.toFixed(0)} ms CPU (${perWaiter.toFixed(1)} ms a waiter, ${((perWaiter / holdMs) * 100).toFixed(0)} % of the hold), ` +
      `${ctrl[COUNTER]}/${waiters} got it`,
  );
  return { waiters, holdMs, ms, cpuMs: cpu, cpuMsPerWaiter: perWaiter, holdShare: perWaiter / holdMs, got: ctrl[COUNTER] };
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const threads = Number(args.threads) > 0 ? Number(args.threads) : CPUS * 2;
  const rounds = Number(args.rounds) > 0 ? Number(args.rounds) : 4000;
  const holdMs = Number(args['hold-ms']) > 0 ? Number(args['hold-ms']) : 200;
  const waiters = Number(args.waiters) > 0 ? Number(args.waiters) : CPUS;

  const poolLock = new Int32Array(new SharedArrayBuffer(64));
  DecorationSpatial._lock = new Int32Array(new SharedArrayBuffer(4));
  const cases = {};
  cases.uncontendedPool = timeIt('spin-lock uncontended pool (acquire + release)', (n) => pairsPool(poolLock, n), {
    iterations: 200000,
    warmup: 200000,
    reps: 9,
  });
  cases.uncontendedSpatial = timeIt('spin-lock uncontended spatial (acquire + release)', (n) => pairsSpatial(n), {
    iterations: 200000,
    warmup: 200000,
    reps: 9,
  });
  const uploadView = new Int32Array(new SharedArrayBuffer(TEXTURE_UPLOAD_INTS * 4));
  cases.uncontendedTextureUpload = timeIt(
    'seqlock writer uncontended: writeTextureUpload (claim + union + release)',
    (n) => writesTextureUpload(uploadView, n),
    { iterations: 200000, warmup: 200000, reps: 9 },
  );
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  cases.uncontendedSimClock = timeIt('seqlock writer uncontended: sim clock (_lockSim + _unlockSim)', (n) => pairsSimClock(n), {
    iterations: 200000,
    warmup: 200000,
    reps: 9,
  });
  Time.unbind();
  for (const key of ['uncontendedPool', 'uncontendedSpatial', 'uncontendedTextureUpload', 'uncontendedSimClock']) {
    const c = cases[key];
    c.nsPerPair = (c.ms * 1e6) / c.iterations;
    console.log(`  ${key}: ${c.nsPerPair.toFixed(2)} ns a pair`);
  }
  DecorationSpatial._lock = null;
  cases.contended = await runContended(threads, rounds);
  cases.stuck = await runStuck(waiters, holdMs);
  const report = { feature: 'spin-lock', cpus: CPUS, node: process.version, cases };
  if (args.output) writeReport(String(args.output), report);
  return report;
}

if (!isMainThread) {
  const role = workerData.role;
  if (role === 'contended') contendedThread();
  else if (role === 'holder') holderThread();
  else waiterThread();
} else if (isCli(import.meta.url)) {
  main();
}

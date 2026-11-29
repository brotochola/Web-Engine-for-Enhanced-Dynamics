#!/usr/bin/env node
/**
 * Kernel (E-341, E-442): what a thread spinning in a sub-millisecond Atomics.wait costs the other threads' waits and
 * notifies on this machine. On Windows V8 turns a wait under 1 ms into a loop of zero-millisecond condition-variable
 * sleeps, each one releasing and retaking the futex emulation's one process-wide mutex; every Atomics.wait and
 * Atomics.notify of the process (a worker's, and wasm's memory.atomic.wait/notify on Box2D's pool) takes that mutex.
 * Worker threads on one SharedArrayBuffer, two cases:
 *
 *   bystander  `spinners` threads spin for the whole case while a pair of other threads hands a word back and forth,
 *              each asleep in Atomics.wait (50 ms) until the other notifies: the one-way wake (the notifier's store to
 *              the sleeper running) and the time the Atomics.notify call took, with the spinners in each mode;
 *   publish    `waiters` threads wait for one publish the way logic waits for main's frame (budget 0.95 ms), and a
 *              publisher adds one to the word and notifies 0.1 to 0.6 ms after the wait began: the time from the
 *              publish to each waiter seeing it, and the notify call, with the waiters in each mode.
 *
 * Spin modes: none (bystander only), futex (Atomics.wait with a 0.95 ms timeout: logic's input wait today), load
 * (Atomics.load and spinPause until the word moves or the budget ends; spinPause is Atomics.pause, which Node 22 lacks:
 * a plain load spin here), sleep (Atomics.wait of 2 ms: a sleeping waiter, for reference).
 * Times from process.hrtime (one clock for every thread). The threads are not pinned.
 *
 *   node tests/bench/waitSpinNotifyMicrobench.mjs [--case all|bystander|publish] [--modes futex,load,...]
 *     [--spinners 2] [--waiters 2] [--rounds 3000] [--output path]
 */
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { spinPause } from '../../src/util/spinPause.js';

const SELF = fileURLToPath(import.meta.url);

// Words of the control buffer, each on its own 64-byte line.
const W_STOP = 0;
const W_PING = 16;
const W_PONG = 32;
const W_GEN = 48;
const W_ROUND = 64;
const W_READY = 80;
const W_SPIN = 96;
const WORDS = 128;

const BUDGET_MS = 0.95;
const BUDGET_NS = BUDGET_MS * 1e6;

const hr = () => Number(process.hrtime.bigint());

function busyNs(ns) {
  const end = hr() + ns;
  while (hr() < end) {}
}

/** One spinner of the bystander case: spins on a word nobody moves until stop, in `mode`. */
function spinnerMain(w, mode) {
  Atomics.add(w, W_READY, 1);
  let loops = 0;
  if (mode === 'futex') {
    while (Atomics.load(w, W_STOP) === 0) {
      Atomics.wait(w, W_SPIN, 0, BUDGET_MS);
      loops++;
    }
  } else if (mode === 'load') {
    while (Atomics.load(w, W_STOP) === 0) {
      if (Atomics.load(w, W_SPIN) !== 0) break;
      spinPause();
      loops++;
    }
  } else if (mode === 'sleep') {
    while (Atomics.load(w, W_STOP) === 0) {
      Atomics.wait(w, W_SPIN, 0, 2);
      loops++;
    }
  }
  return loops;
}

/** The bystander pair: `role` 0 pings (and times), 1 answers. Times in ns into `t` (wake, notify call). */
function pairMain(w, t, role, rounds) {
  Atomics.add(w, W_READY, 1);
  for (let r = 1; r <= rounds; r++) {
    if (role === 0) {
      // A gap first, so the answering thread is asleep in its wait again, not still on its way there.
      busyNs(300_000);
      const t0 = hr();
      Atomics.store(w, W_PING, r);
      Atomics.notify(w, W_PING);
      const t1 = hr();
      t[(r - 1) * 3] = t0;
      t[(r - 1) * 3 + 1] = t1 - t0;
      while (Atomics.load(w, W_PONG) !== r) Atomics.wait(w, W_PONG, r - 1, 50);
    } else {
      while (Atomics.load(w, W_PING) !== r) Atomics.wait(w, W_PING, r - 1, 50);
      t[(r - 1) * 3 + 2] = hr();
      Atomics.store(w, W_PONG, r);
      Atomics.notify(w, W_PONG);
    }
  }
}

/** A waiter of the publish case: each round, one wait for the generation to move, in `mode`; the time it saw it. */
function waiterMain(w, t, index, mode, rounds, waiters) {
  Atomics.add(w, W_READY, 1);
  for (let r = 1; r <= rounds; r++) {
    // Asleep until the publisher opens the round (a long wait: it is notified).
    while (Atomics.load(w, W_ROUND) < r) Atomics.wait(w, W_ROUND, r - 1, 50);
    const gen = r - 1;
    const start = hr();
    if (Atomics.load(w, W_GEN) === gen) {
      if (mode === 'futex') {
        Atomics.wait(w, W_GEN, gen, BUDGET_MS);
      } else {
        const end = start + BUDGET_NS;
        let k = 0;
        while (Atomics.load(w, W_GEN) === gen) {
          spinPause();
          if ((++k & 15) === 0 && hr() >= end) break;
        }
      }
    }
    const seen = hr();
    t[((r - 1) * waiters + index) * 2] = Atomics.load(w, W_GEN) === r ? seen : -1;
    t[((r - 1) * waiters + index) * 2 + 1] = start;
  }
}

/** The publisher of the publish case: opens each round, publishes 0.1 to 0.6 ms after it, times the notify. */
function publisherMain(w, t, rounds, waiters) {
  while (Atomics.load(w, W_READY) < waiters + 1) {}
  let seed = 12345;
  for (let r = 1; r <= rounds; r++) {
    busyNs(1_500_000);
    Atomics.store(w, W_ROUND, r);
    Atomics.notify(w, W_ROUND);
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    busyNs(100_000 + (seed % 500_000));
    const t0 = hr();
    Atomics.add(w, W_GEN, 1);
    Atomics.notify(w, W_GEN);
    const t1 = hr();
    t[(r - 1) * 2] = t0;
    t[(r - 1) * 2 + 1] = t1 - t0;
  }
}

if (process.argv[2] === '--worker') {
  const { workerData, parentPort } = await import('node:worker_threads');
  const { role, mode, ctl, times, rounds, index, count } = workerData;
  const w = new Int32Array(ctl);
  const t = new Float64Array(times);
  let out = 0;
  if (role === 'spinner') out = spinnerMain(w, mode);
  else if (role === 'ping' || role === 'pong') pairMain(w, t, role === 'ping' ? 0 : 1, rounds);
  else if (role === 'waiter') waiterMain(w, t, index, mode, rounds, count);
  else if (role === 'publisher') publisherMain(w, t, rounds, count);
  parentPort.postMessage(out);
}

function start(workerData) {
  const w = new Worker(SELF, { argv: ['--worker'], workerData });
  const done = new Promise((resolve, reject) => {
    let out = 0;
    w.on('message', (m) => { out = m; });
    w.on('error', reject);
    w.on('exit', () => resolve(out));
  });
  return done;
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : NaN);
function stats(valuesNs) {
  const s = valuesNs.filter((v) => v >= 0).sort((a, b) => a - b);
  return { n: s.length, p50Us: pct(s, 0.5) / 1e3, p90Us: pct(s, 0.9) / 1e3, p99Us: pct(s, 0.99) / 1e3 };
}

async function runBystander(mode, spinners, rounds) {
  const ctl = new SharedArrayBuffer(WORDS * 4);
  const times = new SharedArrayBuffer(rounds * 3 * 8);
  const w = new Int32Array(ctl);
  const spins = [];
  for (let i = 0; i < (mode === 'none' ? 0 : spinners); i++) spins.push(start({ role: 'spinner', mode, ctl }));
  while (Atomics.load(w, W_READY) < spins.length) await new Promise((r) => setTimeout(r, 1));
  const pair = [start({ role: 'ping', ctl, times, rounds }), start({ role: 'pong', ctl, times, rounds })];
  await Promise.all(pair);
  Atomics.store(w, W_STOP, 1);
  Atomics.store(w, W_SPIN, 1);
  Atomics.notify(w, W_SPIN);
  const loops = await Promise.all(spins);
  const t = new Float64Array(times);
  const wake = [];
  const notify = [];
  for (let r = 0; r < rounds; r++) {
    wake.push(t[r * 3 + 2] - t[r * 3]);
    notify.push(t[r * 3 + 1]);
  }
  return { mode, spinners: spins.length, wake: stats(wake), notifyCall: stats(notify), spinnerLoops: loops };
}

async function runPublish(mode, waiters, rounds) {
  const ctl = new SharedArrayBuffer(WORDS * 4);
  const times = new SharedArrayBuffer(rounds * waiters * 2 * 8);
  const pubTimes = new SharedArrayBuffer(rounds * 2 * 8);
  const all = [];
  for (let i = 0; i < waiters; i++) all.push(start({ role: 'waiter', mode, ctl, times, rounds, index: i, count: waiters }));
  all.push(start({ role: 'publisher', ctl, times: pubTimes, rounds, count: waiters }));
  // The publisher waits for every waiter and itself to be ready: one more for it.
  Atomics.add(new Int32Array(ctl), W_READY, 1);
  await Promise.all(all);
  const t = new Float64Array(times);
  const p = new Float64Array(pubTimes);
  const seen = [];
  const notify = [];
  let misses = 0;
  let lateStarts = 0;
  let checksum = 0;
  for (let r = 0; r < rounds; r++) {
    notify.push(p[r * 2 + 1]);
    for (let i = 0; i < waiters; i++) {
      const at = t[(r * waiters + i) * 2];
      // A waiter that began its wait after the publish (its wake for the round ran late) timed its own wake: left out.
      if (t[(r * waiters + i) * 2 + 1] >= p[r * 2]) {
        lateStarts++;
        continue;
      }
      if (at < 0) {
        misses++;
        continue;
      }
      seen.push(at - p[r * 2]);
      checksum++;
    }
  }
  return { mode, waiters, seen: stats(seen), notifyCall: stats(notify), misses, lateStarts, checksum };
}

export async function runWaitSpinNotify({ cases, modes, spinners, waiters, rounds }) {
  const out = { bystander: [], publish: [] };
  if (cases.includes('bystander')) {
    for (const mode of modes) out.bystander.push(await runBystander(mode, spinners, rounds));
  }
  if (cases.includes('publish')) {
    for (const mode of modes) {
      if (mode === 'futex' || mode === 'load') out.publish.push(await runPublish(mode, waiters, rounds));
    }
  }
  return out;
}

const fmt = (s) => `${s.p50Us.toFixed(1)} / ${s.p90Us.toFixed(1)} / ${s.p99Us.toFixed(1)} µs`;

if (isCli(import.meta.url) && process.argv[2] !== '--worker') {
  const args = parseArgs();
  const which = String(args.case ?? 'all');
  const cases = which === 'all' ? ['bystander', 'publish'] : which.split(',');
  const modes = String(args.modes ?? 'none,futex,load,sleep').split(',');
  const spinners = Number(args.spinners ?? 2);
  const waiters = Number(args.waiters ?? 2);
  const rounds = Number(args.rounds ?? 3000);
  const result = await runWaitSpinNotify({ cases, modes, spinners, waiters, rounds });
  for (const r of result.bystander) {
    console.log(`bystander ${r.mode.padEnd(6)} spinners ${r.spinners}: wake p50/p90/p99 ${fmt(r.wake)}, notify call ${fmt(r.notifyCall)}`);
  }
  for (const r of result.publish) {
    console.log(`publish   ${r.mode.padEnd(6)} waiters ${r.waiters}: seen p50/p90/p99 ${fmt(r.seen)}, notify call ${fmt(r.notifyCall)}, misses ${r.misses}, late starts ${r.lateStarts}, seen ${r.checksum}`);
  }
  if (args.output) writeReport(String(args.output), { kernel: 'waitSpinNotify', spinners, waiters, rounds, result });
}

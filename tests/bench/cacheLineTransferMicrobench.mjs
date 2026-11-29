#!/usr/bin/env node
/**
 * Kernel (E-226's instances E-437, E-439, E-440): what one 64-byte line moving between two cores costs on this machine,
 * so an estimate of line transfers a frame (falseSharingAudit.mjs) can be read in microseconds. Two worker threads on
 * one SharedArrayBuffer:
 *   handoff   the threads take turns on one Int32 word (A waits for an even value and stores the next, B for an odd
 *             one): every turn moves the line once, so the time a turn is one transfer's latency, spin included;
 *   same      each thread Atomics.add's its own word, the two words 4 bytes apart (one line, false sharing);
 *   apart     the same with the words 64 bytes apart (two lines): same - apart is what the sharing adds an add.
 * The threads are not pinned: a run on one CCX and a run across both differ (on the Ryzen 7 4800H about 2x), so each
 * case runs `rounds` times and the report gives every round.
 *
 *   node tests/bench/cacheLineTransferMicrobench.mjs [--case all|handoff|same|apart] [--ops 2000000] [--rounds 5]
 *     [--seconds 0] [--output path]
 *
 * --seconds N keeps running the chosen case for N seconds (for a hardware-counter capture around it, wprNode.sh).
 * It is how the counter that sees lines move was chosen (2026-11-29, Ryzen 7 4800H): WPR's DCRefillFromSystemShared
 * (Zen 2's fills from another core's cache or the L3) took 8 500 samples a thread in 8 s at interval 20 000 on
 * `handoff`, and 59 in the whole process on `apart`; DCRefillFromSystem counts the L2's fills too.
 */
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';

const SELF = fileURLToPath(import.meta.url);

/** Turns on one word: `parity` 0 waits for even values, 1 for odd ones; `ops` turns of this thread. */
function handoffLoop(word, parity, ops) {
  let spins = 0;
  for (let k = 0; k < ops; k++) {
    let v = Atomics.load(word, 0);
    while ((v & 1) !== parity) {
      spins++;
      v = Atomics.load(word, 0);
    }
    Atomics.store(word, 0, v + 1);
  }
  return spins;
}

/** `ops` atomic adds on word `at`. */
function addLoop(words, at, ops) {
  for (let k = 0; k < ops; k++) Atomics.add(words, at, 1);
  return Atomics.load(words, at);
}

function workerMain({ mode, sab, start, index, ops, timesSab }) {
  const words = new Int32Array(sab);
  const go = new Int32Array(start);
  const times = new Float64Array(timesSab);
  // Both threads start together: the second one to arrive releases the first.
  if (Atomics.add(go, 0, 1) === 1) Atomics.notify(go, 0);
  else while (Atomics.load(go, 0) < 2) Atomics.wait(go, 0, 1, 50);
  const t0 = performance.now();
  if (mode === 'handoff') handoffLoop(words, index, ops);
  else addLoop(words, mode === 'same' ? index : index * 16, ops);
  times[index] = performance.now() - t0;
}

if (process.argv[2] === '--worker') {
  const { workerData } = await import('node:worker_threads');
  workerMain(workerData);
}

/** One round of a case: both threads' ns an operation. */
function runRound(mode, ops) {
  return new Promise((resolve, reject) => {
    // A SharedArrayBuffer's data is 16-byte aligned at least, so words 0 and 1 (`same`) are on one line, and word 16,
    // 64 bytes on (`apart`), on another than word 0, wherever the data starts.
    const sab = new SharedArrayBuffer(256);
    const start = new SharedArrayBuffer(4);
    const timesSab = new SharedArrayBuffer(16);
    let done = 0;
    for (const index of [0, 1]) {
      const w = new Worker(SELF, { argv: ['--worker'], workerData: { mode, sab, start, index, ops, timesSab } });
      w.on('error', reject);
      w.on('exit', () => {
        if (++done < 2) return;
        const t = new Float64Array(timesSab);
        resolve({ nsPerOp: [(t[0] * 1e6) / ops, (t[1] * 1e6) / ops] });
      });
    }
  });
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export async function runCacheLineTransfer({ cases, ops, rounds, seconds }) {
  const out = {};
  for (const mode of cases) {
    const each = [];
    // --seconds: one round sized from a first one (both threads must run the same turns, or handoff's waits forever).
    let n = ops;
    if (seconds > 0) {
      const first = await runRound(mode, ops);
      n = Math.max(ops, Math.round((seconds * 1e9) / Math.max(1, (first.nsPerOp[0] + first.nsPerOp[1]) / 2)));
    }
    for (let r = 0; r < rounds; r++) each.push(await runRound(mode, n));
    const perRound = each.map((x) => (x.nsPerOp[0] + x.nsPerOp[1]) / 2);
    out[mode] = { medianNsPerOp: median(perRound), minNsPerOp: Math.min(...perRound), rounds: perRound };
  }
  return out;
}

if (isCli(import.meta.url) && process.argv[2] !== '--worker') {
  const args = parseArgs();
  const which = String(args.case ?? 'all');
  const cases = which === 'all' ? ['handoff', 'same', 'apart'] : which.split(',');
  const ops = Number(args.ops ?? 2_000_000);
  const rounds = Number(args.rounds ?? 5);
  const seconds = Number(args.seconds ?? 0);
  const result = await runCacheLineTransfer({ cases, ops, rounds, seconds });
  for (const [mode, r] of Object.entries(result)) {
    console.log(`${mode.padEnd(8)} median ${r.medianNsPerOp.toFixed(1)} ns an op, min ${r.minNsPerOp.toFixed(1)} (rounds: ${r.rounds.map((x) => x.toFixed(1)).join(' ')})`);
  }
  if (result.same && result.apart) {
    console.log(`sharing adds ${(result.same.medianNsPerOp - result.apart.medianNsPerOp).toFixed(1)} ns an atomic add (median same - apart)`);
  }
  if (args.output) writeReport(String(args.output), { kernel: 'cacheLineTransfer', ops, rounds, result });
}

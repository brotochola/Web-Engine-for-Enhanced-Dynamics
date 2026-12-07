// Kernel: an entity message inbox, pushed and drained, through the engine's own Messages and messageRing.js
// (DX-MESSAGES MSG-1). Imports src/; patches nothing.
//
//   node tests/bench/messageRingMicrobench.mjs
//   node tests/bench/messageRingMicrobench.mjs --output tests/results/message-ring/kernel.json
//
// It runs on both sides of MSG-2 (runKernelsVsRev.mjs runs this script against an older src/):
//   - today's ring (48-byte slots, a name and four numbers): Messages.send(target, name, from, a, b, c, d), drained by
//     drainMessages(i32, f64, deliver); a message of more than four numbers goes as one slot per four;
//   - records of any length: Messages.sendFast(target, numbers) (a number, or a Float64Array reused by the sender),
//     drained by drainMessages(i32, f64, views, deliver).
// Every case counts the game's messages a second, sent and delivered (one batch pushed, then drained). The deliver
// adds every number it gets, in order; the numbers are small integers, so both rings report the same checksum.
//
// Cases: fast1 (one number), fast4 (four), fast16 (sixteen: four slots on today's ring), mixed (lengths 1 to 16
// interleaved, seeded: the reader's views per length and, on the new ring, the skip records at the lap's end), and
// writers4 (four worker_threads sending four numbers each at once into one inbox, the main thread draining).

import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { Messages } from '../../src/core/messages.js';
import * as ring from '../../src/util/messageRing.js';
import { isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

const SEED = 0x6d5347;
const ENTITIES = 4096;
/** Records of any length: Messages.sendFast exists. */
const RECORDS = typeof Messages.sendFast === 'function';
/** The inbox: today's 4096 slots of four numbers, or the same 16 384 numbers. */
const INBOX = RECORDS ? 16384 : 4096;
const MIXED_COUNT = 512;

let sum = 0;

function bindInbox(buffers) {
  if (RECORDS) Messages.bind(buffers, true);
  else Messages.bind(buffers, ['m']);
}

/** Today's deliver: four numbers a slot. */
function deliverSlot(target, from, id, gen, a, b, c, d) {
  sum += a;
  sum += b;
  sum += c;
  sum += d;
}

/** A record's deliver: a number or a view of its length. */
function deliverRecord(target, gen, kind, view) {
  const n = view.length;
  for (let k = 0; k < n; k++) sum += view[k];
}

function drain() {
  if (RECORDS) return ring.drainMessages(Messages.inboxI32[0], Messages.inboxF64[0], Messages.views, deliverRecord);
  return ring.drainMessages(Messages.inboxI32[0], Messages.inboxF64[0], deliverSlot);
}

const four = new Float64Array(4);
const sixteen = new Float64Array(16);
/** The sender's arrays for the mixed case, one per length (made once, as a game would). */
const byLength = Array.from({ length: 17 }, (_, n) => new Float64Array(n));

/** n numbers in four-number slots on today's ring. */
function sendSlots(target, src, n) {
  for (let k = 0; k < n; k += 4) {
    Messages.send(target, 'm', -1, src[k], k + 1 < n ? src[k + 1] : 0, k + 2 < n ? src[k + 2] : 0, k + 3 < n ? src[k + 3] : 0);
  }
}

function batchFast1(count) {
  for (let m = 0; m < count; m++) {
    const target = m & (ENTITIES - 1);
    if (RECORDS) Messages.sendFast(target, m & 1023);
    else Messages.send(target, 'm', -1, m & 1023);
  }
  return drain();
}

function batchFast4(count) {
  for (let m = 0; m < count; m++) {
    const target = m & (ENTITIES - 1);
    if (RECORDS) {
      four[0] = m & 1023;
      four[1] = 7;
      four[2] = target;
      four[3] = 3;
      Messages.sendFast(target, four);
    } else {
      Messages.send(target, 'm', -1, m & 1023, 7, target, 3);
    }
  }
  return drain();
}

function batchFast16(count) {
  for (let m = 0; m < count; m++) {
    const target = m & (ENTITIES - 1);
    for (let k = 0; k < 16; k++) sixteen[k] = (m + k) & 1023;
    if (RECORDS) Messages.sendFast(target, sixteen);
    else sendSlots(target, sixteen, 16);
  }
  return drain();
}

const mixedLengths = (() => {
  const rand = mulberry32(SEED);
  const out = new Uint8Array(MIXED_COUNT);
  for (let i = 0; i < MIXED_COUNT; i++) out[i] = 1 + Math.floor(rand() * 16);
  return out;
})();

function batchMixed(count) {
  for (let m = 0; m < count; m++) {
    const target = m & (ENTITIES - 1);
    const n = mixedLengths[m & (MIXED_COUNT - 1)];
    const src = byLength[n];
    for (let k = 0; k < n; k++) src[k] = (m + k) & 1023;
    if (RECORDS) Messages.sendFast(target, src);
    else sendSlots(target, src, n);
  }
  return drain();
}

/** One timed case: `batch(count)` messages a call, ops = messages a second. */
function runCase(name, batch, count) {
  warmNormalCompile(() => batch(8), 3000);
  sum = 0;
  batch(count);
  const checksum = sum;
  const r = timeIt(`message-ring ${name} (${RECORDS ? 'records' : 'slots'})`, (iters) => {
    for (let i = 0; i < iters; i++) batch(count);
  }, { iterations: 200, warmup: 50, reps: 5 });
  return { ms: r.ms, iterations: r.iterations * count, opsPerSec: r.opsPerSec * count, checksum };
}

// ---------------------------------------------------------------------------------------------------------------------
// writers4: four producers on their own threads.
// ---------------------------------------------------------------------------------------------------------------------

const WRITERS = 4;
const PER_WRITER = 20000;
/** Control words: [0] go (round number), [1] writers done. */
const CTRL_GO = 0;
const CTRL_DONE = 1;

async function writerThread() {
  const { buffers, ctrl: ctrlSab, id, rounds } = workerData;
  const ctrl = new Int32Array(ctrlSab);
  console.warn = () => {}; // a full inbox warns once: the writer retries
  bindInbox(buffers);
  const mine = new Float64Array(4);
  for (let round = 1; round <= rounds; round++) {
    while (Atomics.load(ctrl, CTRL_GO) < round) Atomics.wait(ctrl, CTRL_GO, round - 1, 50);
    for (let m = 0; m < PER_WRITER; m++) {
      const target = (m * WRITERS + id) & (ENTITIES - 1);
      if (RECORDS) {
        mine[0] = m & 1023;
        mine[1] = id;
        mine[2] = 1;
        mine[3] = 2;
        while (!Messages.sendFast(target, mine)) {}
      } else {
        while (!Messages.send(target, 'm', id, m & 1023, id, 1, 2)) {}
      }
    }
    Atomics.add(ctrl, CTRL_DONE, 1);
  }
  parentPort.postMessage('done');
}

async function runWriters(buffers, rounds) {
  const ctrl = new Int32Array(new SharedArrayBuffer(8));
  const self = fileURLToPath(import.meta.url);
  const threads = [];
  for (let id = 0; id < WRITERS; id++) {
    threads.push(new Worker(self, { workerData: { buffers, ctrl: ctrl.buffer, id, rounds } }));
  }
  const total = WRITERS * PER_WRITER;
  const times = [];
  let checksum = 0;
  for (let round = 1; round <= rounds; round++) {
    sum = 0;
    let got = 0;
    const t0 = performance.now();
    Atomics.store(ctrl, CTRL_GO, round);
    Atomics.notify(ctrl, CTRL_GO);
    while (got < total) got += drain();
    times.push(performance.now() - t0);
    while (Atomics.load(ctrl, CTRL_DONE) < round * WRITERS) {}
    checksum = sum;
  }
  await Promise.all(threads.map((t) => new Promise((resolve) => t.once('message', resolve))));
  await Promise.all(threads.map((t) => t.terminate()));
  // The first rounds compile the drain: the median of the last five.
  const timed = times.slice(-5).sort((a, b) => a - b);
  const ms = timed[timed.length >> 1];
  console.log(`message-ring writers4 (${RECORDS ? 'records' : 'slots'}): median ${ms.toFixed(2)} ms for ${total} messages -> ${Math.round((total / ms) * 1000).toLocaleString()} msg/s`);
  return { ms, iterations: total, opsPerSec: (total / ms) * 1000, checksum };
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const buffers = Messages.createBuffers(1, INBOX, ENTITIES);
  bindInbox(buffers);
  const cases = {
    fast1: runCase('fast1', batchFast1, 1024),
    fast4: runCase('fast4', batchFast4, 1024),
    fast16: runCase('fast16', batchFast16, 256),
    mixed: runCase('mixed', batchMixed, MIXED_COUNT),
  };
  cases.writers4 = await runWriters(buffers, 12);
  Messages.unbind();
  const checksum = Object.values(cases).reduce((h, c) => (Math.imul(h ^ (c.checksum >>> 0), 16777619) >>> 0), 2166136261);
  const report = { feature: 'message-ring', ring: RECORDS ? 'records' : 'slots', n: ENTITIES, seed: SEED, checksum, cases };
  if (args.output) writeReport(String(args.output), report);
  return report;
}

if (!isMainThread) {
  writerThread();
} else if (isCli(import.meta.url)) {
  main();
}

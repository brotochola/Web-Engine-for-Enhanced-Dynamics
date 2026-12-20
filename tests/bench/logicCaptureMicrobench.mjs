#!/usr/bin/env node
/**
 * Kernel (N-701): the logic frames' capture, logicCapture.js writeCapture, as the last logic worker to end a frame
 * runs it: Transform's x, y, rotC, rotS, z, life and active of every entity into the next of the three slots, on a
 * memory laid out as the test's (Transform's columns, then the header and the slots, on 8 bytes). The capture's whole
 * cost is its copy, which grows with the entity slots (Predator's 43 625), not with the live entities.
 *
 *   predator  Predator crowd 1's classes as a probe of logic0 read them 15 s into the battle (2026-12-19: pool sizes and
 *             live entities):
 *             each class's live entities at the top of its range (its free list hands out from there), a tenth of them
 *             more as holes (dead since), the rest of the range never spawned
 *   bunny     bunnyMark C: one class of 100 000 bunnies, every one live
 *
 *   node tests/bench/logicCaptureMicrobench.mjs [--case predator|bunny] [--entities N] [--output path]
 *
 * --entities N: one class of N entities, every one live (bunny's shape at another count): a multiple of 1 024 puts
 * the columns and the slots a multiple of 4 KB apart.
 *
 * When the module exports setCaptureRanges, the scene's class ranges are given to it, as logic gives its registered
 * classes; without it (before), writeCapture copies every column whole. No life ended between captures (life kept).
 */
import * as LogicCapture from '../../src/util/logicCapture.js';
import { checksumFloats, isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';

const { CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, bindCapture, captureSlotBytes, captureSources, writeCapture } = LogicCapture;

/** Predator crowd 1 (logic0, 15 s into the battle): [class, range, live]. */
const PREDATOR_CLASSES = [
  ['Flash', 1024, 0], ['House', 2000, 24], ['TallLight', 300, 100], ['Civilian', 15000, 9437], ['Tree', 5000, 1764],
  ['Barrel', 1000, 100], ['Rock', 5000, 151], ['Fire', 100, 0], ['Explosion', 100, 0], ['MySoldier', 10000, 5902],
  ['Destination', 1, 1], ['DropMoney', 1000, 1], ['DropAk47', 1000, 0], ['DropPistol', 1000, 0], ['DropShotgun', 1000, 0],
  ['Trash', 100, 97],
];
const CASES = {
  predator: PREDATOR_CLASSES,
  bunny: [['Bunny', 100000, 100000]],
};

/** A memory like the render-queue one with Transform's columns of `classes`' entities, live ones set, and the ring. */
export function setupCapture(classes, seed = 0x0701) {
  const rng = mulberry32(seed);
  const n = classes.reduce((sum, c) => sum + c[1], 0);
  const f = (n * 4 + 7) & ~7;
  let at = 64;
  const take = (bytes) => {
    const b = at;
    at += (bytes + 7) & ~7;
    return b;
  };
  const cols = { x: take(f), y: take(f), rotC: take(f), rotS: take(f), z: take(f), life: take(f), active: take(n) };
  const header = take(CAPTURE_HEADER_BYTES);
  const slots = [];
  for (let s = 0; s < CAPTURE_SLOTS; s++) slots.push(take(captureSlotBytes(n)));
  const buffer = new SharedArrayBuffer((at + 7) & ~7);
  const T = {
    x: new Float32Array(buffer, cols.x, n),
    y: new Float32Array(buffer, cols.y, n),
    rotC: new Float32Array(buffer, cols.rotC, n),
    rotS: new Float32Array(buffer, cols.rotS, n),
    z: new Float32Array(buffer, cols.z, n),
    life: new Int32Array(buffer, cols.life, n),
    active: new Uint8Array(buffer, cols.active, n),
  };
  const ranges = [];
  let start = 0;
  let live = 0;
  for (const [, size, alive] of classes) {
    ranges.push({ startIndex: start, endIndex: start + size });
    // Live at the top of the range, a tenth more of it holes (despawned since), below them never spawned: the lowest
    // of the used slots live, the holes among the others.
    const used = Math.min(size, alive + Math.ceil(alive / 10));
    const low = start + size - used;
    for (let i = low; i < start + size; i++) T.active[i] = 1;
    for (let holes = used - alive; holes > 0;) {
      const i = low + 1 + Math.floor(rng() * (used - 1));
      if (T.active[i] !== 0) {
        T.active[i] = 0;
        holes--;
      }
    }
    live += Math.min(alive, used);
    start += size;
  }
  for (let i = 0; i < n; i++) {
    T.x[i] = rng() * 4000;
    T.y[i] = rng() * 4000;
    T.rotC[i] = 1;
  }
  const capture = bindCapture(buffer, header, slots, n);
  if (typeof LogicCapture.setCaptureRanges === 'function') LogicCapture.setCaptureRanges(capture, ranges);
  return { n, live, T, capture, sources: captureSources(capture, T), ranges };
}

const clock = Float64Array.of(0);

/** One capture (the slot pre-render holds never in the way: it holds none). */
export function captureOnce(s) {
  writeCapture(s.capture, s.sources, 0, clock, null, null, 0, null, 0, 0);
}

async function main() {
  const args = parseArgs();
  const name = args.entities !== undefined ? 'entities' : String(args.case || 'predator');
  const classes = name === 'entities' ? [['Entity', Number(args.entities), Number(args.entities)]] : CASES[name];
  if (!classes) throw new Error(`--case ${name}: predator or bunny`);
  const s = setupCapture(classes);
  const small = setupCapture([['Warm', 64, 48]]);
  warmNormalCompile(() => captureOnce(small));
  const t = timeIt(`capture ${name} (${s.n} slots, ${s.live} live)`, () => captureOnce(s), { iterations: 50, warmup: 20 });
  // The checksum: every slot's x as the last captures left them.
  let sum = 0;
  for (const slot of s.capture.slots) sum += checksumFloats(slot.x);
  const report = {
    case: name, entities: s.n, live: s.live, ranges: typeof LogicCapture.setCaptureRanges === 'function',
    msPerCapture: t.ms / t.iterations, capturesPerSec: t.opsPerSec, checksum: sum,
  };
  console.log(`  ${(report.msPerCapture * 1000).toFixed(1)} µs a capture | checksum ${sum}`);
  if (args.output) writeReport(String(args.output), report);
}

if (isCli(import.meta.url)) await main();

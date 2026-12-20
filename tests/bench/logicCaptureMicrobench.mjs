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
 *   node tests/bench/logicCaptureMicrobench.mjs [--case predator|bunny] [--entities N] [--moved F]
 *     [--layout scattered|clustered] [--output path]
 *
 * --entities N: one class of N entities, every one live (bunny's shape at another count): a multiple of 1 024 puts
 * the columns and the slots a multiple of 4 KB apart.
 * --moved F (E-692): a fraction F (0..1) of the live entities of the classes without a body moves before every capture
 * (its mark set, as Transform's pose methods set it: a byte store each, in the timed loop); predator's classes with a
 * RigidBody (Barrel, Civilian, MySoldier) are copied whole, as logic gives them. --layout: the movers spread over the
 * live entities at random (scattered, the default) or one run at the top of each class's live ones (clustered).
 *
 * When the module exports setCaptureRanges, the scene's class ranges are given to it, as logic gives its registered
 * classes; without it (before), writeCapture copies every column whole. With --moved, Transform's mark columns (E-692:
 * _poseMoved, _posePending) are handed to captureSources too: a tree whose sources take them (more than seven columns)
 * copies the marked entities, one without copies every live one.
 * No life ended between captures (life kept).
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
/** Predator's classes with a RigidBody: logic copies them whole (physics moves them; E-692). */
const BODY_CLASSES = new Set(['Barrel', 'Civilian', 'MySoldier']);
const CASES = {
  predator: PREDATOR_CLASSES,
  bunny: [['Bunny', 100000, 100000]],
};

/**
 * A memory like the render-queue one with Transform's columns of `classes`' entities, live ones set, and the ring.
 * opts.moved (E-692): the fraction of each body-less class's live entities that moves before every capture, at random
 * or (opts.layout 'clustered') the top run of them.
 */
export function setupCapture(classes, seed = 0x0701, opts = {}) {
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
  // E-692's marks (in the engine, Transform's link region): the moved byte of each entity, the slots' pending bits.
  const markBytes = { moved: take(n), pending: take(n) };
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
    // Without --moved, no marks: captureSources is handed empty ones (a tree with marks then copies every live entity).
    _poseMoved: new Uint8Array(0),
    _posePending: new Uint8Array(0),
  };
  const ranges = [];
  let start = 0;
  let live = 0;
  const movable = [];
  for (const [name, size, alive] of classes) {
    ranges.push({ startIndex: start, endIndex: start + size, copyWhole: BODY_CLASSES.has(name) });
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
    if (!BODY_CLASSES.has(name)) {
      const liveOnes = [];
      for (let i = low; i < start + size; i++) if (T.active[i] !== 0) liveOnes.push(i);
      movable.push(liveOnes);
    }
    start += size;
  }
  for (let i = 0; i < n; i++) {
    T.x[i] = rng() * 4000;
    T.y[i] = rng() * 4000;
    T.rotC[i] = 1;
  }
  const capture = bindCapture(buffer, header, slots, n);
  if (typeof LogicCapture.setCaptureRanges === 'function') LogicCapture.setCaptureRanges(capture, ranges);
  let movers = new Int32Array(0);
  if (opts.moved !== undefined) {
    const fraction = Math.max(0, Math.min(1, Number(opts.moved)));
    const list = [];
    for (const liveOnes of movable) {
      if (opts.layout === 'clustered') {
        const k = Math.round(liveOnes.length * fraction);
        for (let j = liveOnes.length - k; j < liveOnes.length; j++) list.push(liveOnes[j]);
      } else {
        for (const i of liveOnes) if (rng() < fraction) list.push(i);
      }
    }
    movers = Int32Array.from(list.sort((a, b) => a - b));
    T._poseMoved = new Uint8Array(buffer, markBytes.moved, n);
    T._posePending = new Uint8Array(buffer, markBytes.pending, n);
  }
  const sources = captureSources(capture, T);
  const marks = sources !== null && sources.length > 14;
  return { n, live, T, capture, sources, ranges, movers, moved: T._poseMoved, marks };
}

const clock = Float64Array.of(0);

/**
 * One capture (the slot pre-render holds never in the way: it holds none), the movers moved first: x one more and the
 * mark, what Transform's pose methods do (a tree without marks only moves them).
 */
export function captureOnce(s) {
  const movers = s.movers;
  const x = s.T.x;
  const moved = s.moved;
  if (s.marks) {
    for (let k = 0; k < movers.length; k++) {
      const i = movers[k];
      x[i] += 1;
      moved[i] = 1;
    }
  } else {
    for (let k = 0; k < movers.length; k++) x[movers[k]] += 1;
  }
  writeCapture(s.capture, s.sources, 0, clock, null, null, 0, null, 0, 0, 0, false);
}

async function main() {
  const args = parseArgs();
  const name = args.entities !== undefined ? 'entities' : String(args.case || 'predator');
  const classes = name === 'entities' ? [['Entity', Number(args.entities), Number(args.entities)]] : CASES[name];
  if (!classes) throw new Error(`--case ${name}: predator or bunny`);
  const opts = { moved: args.moved, layout: args.layout === 'clustered' ? 'clustered' : 'scattered' };
  const s = setupCapture(classes, 0x0701, opts);
  const small = setupCapture([['Warm', 64, 48]], 0x0701, opts);
  warmNormalCompile(() => captureOnce(small));
  const movedNote = opts.moved !== undefined
    ? `, ${s.movers.length} moved ${opts.layout}${s.marks ? '' : ', no marks in this tree'}` : '';
  const t = timeIt(`capture ${name} (${s.n} slots, ${s.live} live${movedNote})`, () => captureOnce(s),
    { iterations: 50, warmup: 20 });
  // The checksum: every slot's x as the last captures left them.
  let sum = 0;
  for (const slot of s.capture.slots) sum += checksumFloats(slot.x);
  const report = {
    case: name, entities: s.n, live: s.live, ranges: typeof LogicCapture.setCaptureRanges === 'function',
    moved: opts.moved !== undefined ? Number(opts.moved) : null, layout: opts.moved !== undefined ? opts.layout : null,
    movers: s.movers.length, marks: s.marks,
    msPerCapture: t.ms / t.iterations, capturesPerSec: t.opsPerSec, checksum: sum,
  };
  console.log(`  ${(report.msPerCapture * 1000).toFixed(1)} µs a capture | checksum ${sum}`);
  if (args.output) writeReport(String(args.output), report);
}

if (isCli(import.meta.url)) await main();

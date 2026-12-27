#!/usr/bin/env node
/**
 * E-726 kernel: several logic workers that tick at the same moment, each over a list of its own entities, by how a type's
 * ids are dealt to them. Two workers that write entities of one cache line pass it to and fro between their cores.
 *   ranks     today's split of an active list: one run of ids a worker
 *   shipped   src/util/logicOwner.js: the first 256 one by one, by blocks of 16 (a line of floats) up to 4 096, then of 64
 *   1, 16, 64 blocks of that many ids
 * The ticks, on columns as the engine lays them out:
 *   move      x and y, from vx and vy: 16 entities a line
 *   mark      the same, and a byte that says the entity moved (Transform._poseMoved): 64 a line, four blocks of 16
 * One thread a worker. They start each frame together (a word they spin on), and a frame's time is the slowest worker's.
 * A round is new threads, which may land on other cores (they are not pinned), and runs every split in turn, the order
 * reversed in every second round; a split's number is the median over the rounds of its frames' median.
 *   node tests/bench/ownerBlocksMicrobench.mjs [--workers 2,3] [--splits ranks,shipped,1,16,64] [--ticks move,mark]
 *     [--entities 100000] [--frames 200] [--rounds 7] [--output path]
 */
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { fillLogicOwners } from '../../src/util/logicOwner.js';
import { nextColumnByte } from '../../src/util/schemaLayout.js';

const SELF = fileURLToPath(import.meta.url);
const WARM_FRAMES = 60;
/** The words of the barrier, a cache line apart: the frame that may run, and the workers that ended it. */
const GO = 0;
const DONE = 16;
const BARRIER_BYTES = 128;

/** Two floats an entity, and the two they move by. */
function layColumns(n) {
  const at = [];
  let end = 0;
  for (const bytes of [4, 4, 4, 4, 1]) {
    at.push(end === 0 ? 0 : nextColumnByte(end));
    end = at[at.length - 1] + n * bytes;
  }
  return { at, bytes: end };
}

function bindColumns(sab, n) {
  const { at } = layColumns(n);
  return {
    x: new Float32Array(sab, at[0], n),
    y: new Float32Array(sab, at[1], n),
    vx: new Float32Array(sab, at[2], n),
    vy: new Float32Array(sab, at[3], n),
    moved: new Uint8Array(sab, at[4], n),
  };
}

function tickMove(list, count, x, y, vx, vy) {
  for (let k = 0; k < count; k++) {
    const i = list[k];
    x[i] += vx[i];
    y[i] += vy[i];
  }
}

function tickMark(list, count, x, y, vx, vy, moved) {
  for (let k = 0; k < count; k++) {
    const i = list[k];
    x[i] += vx[i];
    y[i] += vy[i];
    moved[i] = 1;
  }
}

/** The ids of worker `me` under a split, ascending. */
function idsOf(split, n, workers, me) {
  const owners = new Uint8Array(n);
  if (split === 'shipped') fillLogicOwners(owners, 0, 0, n, workers);
  else if (split === 'ranks') for (let i = 0; i < n; i++) owners[i] = Math.floor((i * workers) / n);
  else for (let i = 0; i < n; i++) owners[i] = Math.floor(i / Number(split)) % workers;
  const ids = [];
  for (let i = 0; i < n; i++) if (owners[i] === me) ids.push(i);
  return Uint32Array.from(ids);
}

function waitFor(words, at, value) {
  while (Atomics.load(words, at) !== value);
}

function threadMain({ me, workers, n, frames, runs, columns, barrier, times }) {
  const { x, y, vx, vy, moved } = bindColumns(columns, n);
  const words = new Int32Array(barrier);
  const out = new Float64Array(times);
  const perRun = WARM_FRAMES + frames;
  const took = new Float64Array(frames);
  let frame = 0;
  for (let r = 0; r < runs.length; r++) {
    const list = idsOf(runs[r].split, n, workers, me);
    const tick = runs[r].tick === 'mark' ? tickMark : tickMove;
    for (let f = 0; f < perRun; f++) {
      // The last one to end a frame lets the next one go.
      if (Atomics.add(words, DONE, 1) === workers - 1) {
        Atomics.store(words, DONE, 0);
        Atomics.store(words, GO, frame + 1);
      } else waitFor(words, GO, frame + 1);
      frame++;
      const t0 = performance.now();
      tick(list, list.length, x, y, vx, vy, moved);
      const ms = performance.now() - t0;
      if (f >= WARM_FRAMES) took[f - WARM_FRAMES] = ms;
    }
    out.set(took, (r * workers + me) * frames);
  }
}

if (process.argv[2] === '--worker') {
  const { workerData } = await import('node:worker_threads');
  threadMain(workerData);
}

const median = (a) => {
  const s = Float64Array.from(a).sort();
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** New threads, every run in the order given: the median over a run's frames of its slowest worker's ms. */
async function runRound(runs, { workers, n, frames }) {
  const columns = new SharedArrayBuffer(layColumns(n).bytes);
  const { vx, vy } = bindColumns(columns, n);
  for (let i = 0; i < n; i++) {
    vx[i] = 0.5 + (i & 7) * 0.25;
    vy[i] = 0.25 - (i & 3) * 0.125;
  }
  const barrier = new SharedArrayBuffer(BARRIER_BYTES);
  const times = new SharedArrayBuffer(runs.length * workers * frames * 8);
  await Promise.all(Array.from({ length: workers }, (_, me) => new Promise((resolve, reject) => {
    const thread = new Worker(SELF, { argv: ['--worker'], workerData: { me, workers, n, frames, runs, columns, barrier, times } });
    thread.on('error', reject);
    thread.on('exit', resolve);
  })));
  const took = new Float64Array(times);
  return runs.map((run, r) => {
    const slowest = Array.from({ length: frames }, (_, f) => {
      let most = 0;
      for (let w = 0; w < workers; w++) most = Math.max(most, took[(r * workers + w) * frames + f]);
      return most;
    });
    return { ...run, ms: median(slowest) };
  });
}

export async function runOwnerBlocks({ workers, splits, ticks, entities, frames, rounds }) {
  const out = [];
  for (const W of workers) {
    const runs = ticks.flatMap((tick) => splits.map((split) => ({ tick, split })));
    const each = [];
    for (let round = 0; round < rounds; round++) {
      each.push(...await runRound(round % 2 ? [...runs].reverse() : runs, { workers: W, n: entities, frames }));
    }
    for (const { tick, split } of runs) {
      const ms = each.filter((r) => r.tick === tick && r.split === split).map((r) => r.ms);
      let most = 0;
      for (let w = 0; w < W; w++) most = Math.max(most, idsOf(split, entities, W, w).length);
      out.push({ workers: W, tick, split, ms: median(ms), nsPerEntity: (median(ms) * 1e6) / most, rounds: ms });
    }
  }
  return out;
}

if (isCli(import.meta.url) && process.argv[2] !== '--worker') {
  const args = parseArgs();
  const list = (value, fallback) => String(value ?? fallback).split(',');
  const opts = {
    workers: list(args.workers, '2,3').map(Number),
    splits: list(args.splits, 'ranks,shipped,1,16,64'),
    ticks: list(args.ticks, 'move,mark'),
    entities: Number(args.entities ?? 100_000),
    frames: Number(args.frames ?? 200),
    rounds: Number(args.rounds ?? 7),
  };
  const rows = await runOwnerBlocks(opts);
  for (const r of rows) {
    console.log(
      `${r.workers} workers  ${r.tick}  ${String(r.split).padEnd(8)} ${r.ms.toFixed(4)} ms a frame  ${r.nsPerEntity.toFixed(2)} ns an entity` +
        `  (rounds: ${r.rounds.map((ms) => ms.toFixed(4)).join(' ')})`,
    );
  }
  if (args.output) writeReport(String(args.output), { kernel: 'ownerBlocks', ...opts, rows });
}

#!/usr/bin/env node
/**
 * E-726 kernel: several logic workers that tick at the same moment, each over a list of its own entities, by how a type's
 * ids are shared out among them. Two workers that write entities of one cache line pass it to and fro between their cores,
 * and one that reads every other block of a column has the processor fetch ahead lines that are the other's.
 *   shipped   src/util/logicOwner.js: one stretch of ids a worker
 *   1, 16, 64 turns of that many ids (16: a line of floats)
 * The ticks, on columns as the engine lays them out:
 *   move      x and y, from vx and vy: 16 entities a line
 *   mark      the same, and a byte that says the entity moved (Transform._poseMoved): 64 a line, four blocks of 16
 *   person    a dozen columns, as Predator's Person.tickAll and its state machines read them, and a thread that writes
 *             half of them between two frames, as physics does: a block's first lines come from another core
 * With --interval above 1 a frame ticks the ids of its phase (tickInterval), so a block has as many times fewer of them.
 * One thread a worker. They start each frame together (a word they spin on), and a frame's time is the slowest worker's.
 * A round is new threads, which may land on other cores (they are not pinned), and runs every split in turn, the order
 * reversed in every second round; a split's number is the median over the rounds of its frames' median.
 *   node tests/bench/ownerBlocksMicrobench.mjs [--workers 2,3] [--splits shipped,1,16,64,1024] [--ticks move,mark,person]
 *     [--interval 1] [--entities 100000] [--frames 200] [--rounds 7] [--output path]
 */
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { fillLogicOwners, tickBucketPhase } from '../../src/util/logicOwner.js';
import { nextColumnByte } from '../../src/util/schemaLayout.js';

const SELF = fileURLToPath(import.meta.url);
const WARM_FRAMES = 60;
/** The words of the barrier, a cache line apart: the frame that may run, and the workers that ended it. */
const GO = 0;
const DONE = 16;
const BARRIER_BYTES = 128;

/** Where an entity is and what it moves by, its mark, and what a person's tick reads besides. */
const FLOATS = ['x', 'y', 'vx', 'vy', 'speed', 'ax', 'ay', 'health', 'elapsed'];
const BYTES = ['moved', 'dead', 'state'];

function layColumns(n) {
  const at = {};
  let end = 0;
  for (const name of [...FLOATS, ...BYTES]) {
    at[name] = end === 0 ? 0 : nextColumnByte(end);
    end = at[name] + n * (FLOATS.includes(name) ? 4 : 1);
  }
  return { at, bytes: end };
}

function bindColumns(sab, n) {
  const { at } = layColumns(n);
  const columns = {};
  for (const name of FLOATS) columns[name] = new Float32Array(sab, at[name], n);
  for (const name of BYTES) columns[name] = new Uint8Array(sab, at[name], n);
  return columns;
}

function tickMove(list, count, { x, y, vx, vy }) {
  for (let k = 0; k < count; k++) {
    const i = list[k];
    x[i] += vx[i];
    y[i] += vy[i];
  }
}

function tickMark(list, count, { x, y, vx, vy, moved }) {
  for (let k = 0; k < count; k++) {
    const i = list[k];
    x[i] += vx[i];
    y[i] += vy[i];
    moved[i] = 1;
  }
}

/** A person that lives: the clock of its state, the world's edges, a push, and it stops when it is slow. */
function tickPerson(list, count, { x, y, vx, vy, speed, ax, ay, health, elapsed, dead, state }) {
  for (let k = 0; k < count; k++) {
    const i = list[k];
    if (dead[i] !== 0) continue;
    if (health[i] <= 0) dead[i] = 1;
    elapsed[i] += 16;
    if (state[i] === 2) continue;
    const px = x[i];
    const py = y[i];
    let pushX = vx[i] * -0.1;
    let pushY = vy[i] * -0.1;
    if (px < 50) pushX += 360;
    else if (px > 9950) pushX -= 360;
    if (py < 50) pushY += 360;
    else if (py > 9950) pushY -= 360;
    ax[i] = pushX;
    ay[i] = pushY;
    if (speed[i] < 0.1) state[i] = 1;
  }
}

/** What physics writes of every body between two frames of the ticks. */
function writeBodies(n, { x, y, vx, vy, speed }) {
  for (let i = 0; i < n; i++) {
    x[i] += vx[i] * 0.01;
    y[i] += vy[i] * 0.01;
    vx[i] = -vx[i];
    vy[i] = -vy[i];
    speed[i] = 1;
  }
}

const TICKS = { move: tickMove, mark: tickMark, person: tickPerson };

/** The ids of worker `me` under a split, ascending. */
function idsOf(split, n, workers, me) {
  const owners = new Uint8Array(n);
  if (split === 'shipped') fillLogicOwners(owners, 0, n, workers);
  else for (let i = 0; i < n; i++) owners[i] = Math.floor(i / Number(split)) % workers;
  const ids = [];
  for (let i = 0; i < n; i++) if (owners[i] === me) ids.push(i);
  return Uint32Array.from(ids);
}

function waitFor(words, at, value) {
  while (Atomics.load(words, at) !== value);
}

/** A thread's frames, each of two turns: the workers tick, then the last thread writes the bodies of a run that has them. */
function threadMain({ me, workers, n, frames, runs, interval, columns: memory, barrier, times }) {
  const columns = bindColumns(memory, n);
  const words = new Int32Array(barrier);
  const out = new Float64Array(times);
  const perRun = WARM_FRAMES + frames;
  const took = new Float64Array(frames);
  let turn = 0;
  // The last one to end a turn lets the next one go.
  const nextTurn = () => {
    turn++;
    if (Atomics.add(words, DONE, 1) === workers) {
      Atomics.store(words, DONE, 0);
      Atomics.store(words, GO, turn);
    } else waitFor(words, GO, turn);
  };
  for (let r = 0; r < runs.length; r++) {
    const ids = me < workers ? idsOf(runs[r].split, n, workers, me) : [];
    const phases = Array.from({ length: interval }, (_, p) => ids.filter((i) => tickBucketPhase(i, interval) === p));
    const tick = TICKS[runs[r].tick];
    const writes = me === workers && runs[r].tick === 'person';
    for (let f = 0; f < perRun; f++) {
      const list = phases[f % interval];
      nextTurn();
      if (me < workers) {
        const t0 = performance.now();
        tick(list, list.length, columns);
        const ms = performance.now() - t0;
        if (f >= WARM_FRAMES) took[f - WARM_FRAMES] = ms;
      }
      nextTurn();
      if (writes) writeBodies(n, columns);
    }
    if (me < workers) out.set(took, (r * workers + me) * frames);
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
async function runRound(runs, { workers, n, frames, interval }) {
  const columns = new SharedArrayBuffer(layColumns(n).bytes);
  const { x, y, vx, vy, speed, health } = bindColumns(columns, n);
  x.fill(5000);
  y.fill(5000);
  speed.fill(1);
  health.fill(1);
  for (let i = 0; i < n; i++) {
    vx[i] = 0.5 + (i & 7) * 0.25;
    vy[i] = 0.25 - (i & 3) * 0.125;
  }
  const barrier = new SharedArrayBuffer(BARRIER_BYTES);
  const times = new SharedArrayBuffer(runs.length * workers * frames * 8);
  await Promise.all(Array.from({ length: workers + 1 }, (_, me) => new Promise((resolve, reject) => {
    const thread = new Worker(SELF, { argv: ['--worker'], workerData: { me, workers, n, frames, runs, interval, columns, barrier, times } });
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

export async function runOwnerBlocks({ workers, splits, ticks, interval = 1, entities, frames, rounds }) {
  const out = [];
  for (const W of workers) {
    const runs = ticks.flatMap((tick) => splits.map((split) => ({ tick, split })));
    const each = [];
    for (let round = 0; round < rounds; round++) {
      each.push(...await runRound(round % 2 ? [...runs].reverse() : runs, { workers: W, n: entities, frames, interval }));
    }
    for (const { tick, split } of runs) {
      const ms = each.filter((r) => r.tick === tick && r.split === split).map((r) => r.ms);
      let most = 0;
      for (let w = 0; w < W; w++) most = Math.max(most, idsOf(split, entities, W, w).length / interval);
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
    splits: list(args.splits, 'shipped,1,16,64,1024'),
    ticks: list(args.ticks, 'move,mark,person'),
    interval: Number(args.interval ?? 1),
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

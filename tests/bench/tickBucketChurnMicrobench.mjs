/**
 * The interval buckets of a type that is born and dies all the time: a logic worker's update() (workerHarness, the
 * types classified by the shipped createGameObjectInstances) over one tickAll type with a tickInterval. The births and
 * deaths (Transform.active, the owner column and the type's version) come before each frame, outside the timed part. Each
 * frame's time is update() alone: the worker's list of the type, its buckets kept up to date and one of them ticked. The checksum folds every id tickAll got, in order, so two revisions that tick other entities, in another
 * order or split otherwise, print another one.
 *
 * Cases (pool, interval, share alive, births and deaths a frame): plants of an ecosystem at 200 000 and 700 000, on the
 * first and the second of two logic workers; animals; a crowd on a short interval, dense and sparse; a pool almost
 * empty; one change every 20 frames; none.
 * Each case runs in a process of its own. The first frames (a short list) warm the code through short calls.
 *   node tests/bench/tickBucketChurnMicrobench.mjs [--frames 400] [--rounds 5] [--case plants200k] [--output path]
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { isCli, parseArgs, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { loadWorker, quietly } from './workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { fillLogicOwners } from '../../src/util/logicOwner.js';

export const CASES = {
  plants200k: { pool: 200000, interval: 200, alive: 0.95, churn: 40, every: 1, workers: 1, worker: 0 },
  plants700k: { pool: 700000, interval: 200, alive: 0.95, churn: 40, every: 1, workers: 2, worker: 1 },
  halfEmpty: { pool: 200000, interval: 200, alive: 0.5, churn: 40, every: 1, workers: 1, worker: 0 },
  almostEmpty: { pool: 200000, interval: 200, alive: 0.002, churn: 4, every: 1, workers: 1, worker: 0 },
  animals100k: { pool: 100000, interval: 10, alive: 0.95, churn: 20, every: 1, workers: 1, worker: 0 },
  crowd16k: { pool: 16000, interval: 4, alive: 0.95, churn: 8, every: 1, workers: 1, worker: 0 },
  crowdSparse: { pool: 16000, interval: 4, alive: 0.2, churn: 8, every: 1, workers: 1, worker: 0 },
  every20: { pool: 200000, interval: 200, alive: 0.95, churn: 40, every: 20, workers: 1, worker: 0 },
  still: { pool: 200000, interval: 200, alive: 0.95, churn: 0, every: 1, workers: 1, worker: 0 },
};

const RESULT_PREFIX = '@@tickBucketChurn ';
const WARM_ENTITIES = 512;

let fold = 0;
let visits = 0;
let column = new Float32Array(0);

function plantClass(interval) {
  return class Plant extends GameObject {
    static components = [SpriteRenderer];
    static tickInterval = interval;
    static tickAll(list, count, dtRatio) {
      const xs = column;
      let s = fold;
      for (let k = 0; k < count; k++) {
        const i = list[k];
        xs[i] += dtRatio;
        s = (Math.imul(s, 31) + i) | 0;
      }
      fold = s;
      visits += count;
    }
  };
}

/** Numbers in [0, 1) from a seed (xorshift). */
function numbers(seed) {
  let s = seed | 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** One case in this process: update()'s median ms a frame over `rounds` runs of `frames` frames. */
export async function runCase(name, { frames = 400, rounds = 5 } = {}) {
  const c = CASES[name];
  if (!c) throw new Error(`unknown case ${name}; cases: ${Object.keys(CASES).join(', ')}`);
  const { pool } = c;
  const scene = buildPoolScene({ entities: pool });
  column = new Float32Array(pool);
  scene.config.logic = { staggeredUpdates: true };
  GameObject.nextTick = new Uint16Array(pool); // what logic.staggeredUpdates binds
  GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(16));
  const lw = await loadWorker('logicWorker.js', 'logicWorker');
  lw.config = scene.config;
  lw.globalEntityCount = pool;
  lw.gameObjects = new Array(pool).fill(null);
  lw.totalLogicWorkers = c.workers;
  lw.workerIndex = c.worker;
  lw._drainSpawnCommandRing = () => {};
  const Plant = plantClass(c.interval);
  globalThis.self.Plant = Plant;
  // Whose each slot is, and with several workers who lives on which, as a scene binds them.
  GameObject._logicOwner = new Uint8Array(pool);
  fillLogicOwners(GameObject._logicOwner, 0, 0, pool, c.workers, c.interval);
  GameObject._liveOwner = c.workers > 1 ? new Uint8Array(pool) : null;
  lw.registeredClasses = [{ name: 'Plant', poolSize: pool, startIndex: 0, endIndex: pool - 1, entityType: 0 }];
  await quietly(() => lw.createGameObjectInstances());

  const rng = numbers(0x2545f491);
  const active = Transform.active;
  const alive = [];
  const dead = [];
  const birth = (i) => {
    GameObject._putActive(i);
    GameObject._entityBorn(Plant, i);
  };

  /** `churn` living entities die and as many free slots are born into. */
  const change = () => {
    for (let k = 0; k < c.churn; k++) {
      const a = (rng() * alive.length) | 0;
      const d = (rng() * dead.length) | 0;
      const gone = alive[a];
      active[gone] = 0;
      if (GameObject._liveOwner !== null) GameObject._liveOwner[gone] = 0;
      birth(dead[d]);
      alive[a] = dead[d];
      dead[d] = gone;
    }
    Atomics.add(GameObject.typeListVersions, 0, 1);
  };

  let frameNumber = 0;
  const frame = () => {
    lw.frameNumber = ++frameNumber;
    lw.update(16.67, 1, false);
  };
  // Short lists first: normal compiles, not OSR. The version moves each frame, so the buckets are rebuilt too.
  const fill = (count, share) => {
    active.fill(0);
    GameObject._liveOwner?.fill(0);
    alive.length = 0;
    dead.length = 0;
    for (let i = 0; i < pool; i++) {
      if (i < count && rng() < share) {
        alive.push(i);
        birth(i);
      } else dead.push(i);
    }
    Atomics.add(GameObject.typeListVersions, 0, 1);
  };
  fill(WARM_ENTITIES, c.alive < 0.1 ? 0.1 : c.alive);
  await quietly(() => warmNormalCompile(() => {
    if (c.churn > 0) Atomics.add(GameObject.typeListVersions, 0, 1);
    frame();
  }, 3000));
  fill(pool, c.alive);
  for (let f = 0; f < 50; f++) {
    if (c.churn > 0 && f % c.every === 0) change();
    frame();
  }

  fold = 0;
  visits = 0;
  const runs = [];
  for (let r = 0; r < rounds; r++) {
    let ms = 0;
    for (let f = 0; f < frames; f++) {
      if (c.churn > 0 && f % c.every === 0) change();
      const t0 = performance.now();
      frame();
      ms += performance.now() - t0;
    }
    runs.push(ms / frames);
  }
  const ms = [...runs].sort((p, q) => p - q)[runs.length >> 1];
  let bucketBytes = 0;
  for (const bucket of lw.tickAllBucketTypes[0]._buckets) bucketBytes += bucket.byteLength;
  return {
    case: name, ...c, frames, rounds, msPerFrame: ms, opsPerSec: 1000 / ms, bucketBytes,
    n: visits / (frames * rounds), seed: 0x2545f491, checksum: fold >>> 0, visits, runs,
  };
}

/** Every case (or the listed ones), each in a child process; the child's other output passes through. */
export function runAll({ frames = 400, rounds = 5, cases = Object.keys(CASES) } = {}) {
  const file = fileURLToPath(import.meta.url);
  const rows = [];
  for (const name of cases) {
    const child = spawnSync(
      process.execPath,
      [...process.execArgv, file, '--case', name, '--frames', String(frames), '--rounds', String(rounds), '--child'],
      { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    if (child.status !== 0) throw new Error(`case ${name} exited ${child.status}`);
    let row = null;
    for (const line of child.stdout.split('\n')) {
      if (line.startsWith(RESULT_PREFIX)) row = JSON.parse(line.slice(RESULT_PREFIX.length));
      else if (line.length > 0) console.log(line);
    }
    if (!row) throw new Error(`case ${name} printed no result`);
    rows.push(row);
  }
  return { kernel: 'tickBucketChurn', frames, rounds, cases: Object.fromEntries(rows.map((r) => [r.case, r])) };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const opts = { frames: args.frames ?? 400, rounds: args.rounds ?? 5 };
  if (args.child) {
    const row = await runCase(String(args.case), opts);
    console.log(RESULT_PREFIX + JSON.stringify(row));
  } else {
    const res = runAll({ ...opts, cases: args.case ? String(args.case).split(',') : undefined });
    console.log(`${res.frames} frames a round, median of ${res.rounds} rounds`);
    for (const r of Object.values(res.cases)) {
      console.log(
        `  ${r.case.padEnd(12)} ${r.msPerFrame.toFixed(4)} ms a frame  ${r.n.toFixed(0).padStart(6)} ticked  ` +
          `buckets ${(r.bucketBytes / 1048576).toFixed(2)} MB  checksum ${r.checksum}/${r.visits}`,
      );
    }
    if (args.output) writeReport(args.output, res);
  }
}

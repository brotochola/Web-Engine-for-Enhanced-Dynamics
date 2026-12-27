/**
 * E-726 kernel: the news of a frame that each logic worker tells to the entities it owns. Real logic workers
 * (workerHarness), whose one entity type the shipped createGameObjectInstances registered; its hooks are static and add
 * what they hear into a sum per hook.
 *   shots     4 096 bullet impacts (impactRing.js), through _pollImpacts
 *   hits      4 096 hits of two bodies (box2dContactHitRing.js), through _processBox2dHitCallbacks: both sides are told
 *   letters   4 096 sendFast messages of one number, each to the inbox of its target's worker, and drained there
 * Every worker reads every shot and every hit. With two workers a frame runs them one after the other in this thread, so
 * its time is what both spend together, and the sums (the checksum) are those of one worker.
 * Each case runs in a process of its own, so its hook call sites see one class, as in a scene with one listening type.
 * Warm-up: 3 000 frames of 64 events (short calls: normal TurboFan compiles, not OSR).
 *   node tests/bench/logicOwnerMicrobench.mjs [--entities 100000] [--frames 300] [--rounds 9] [--case shots-1] [--output path]
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { isCli, mulberry32, parseArgs, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { logicWorkerClass } from './contactFlowHarness.mjs';
import { quietly } from './workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { bindLogicOwners, blockOwners } from '../helpers/logicOwners.mjs';
import { Transform } from '../../src/components/transform.js';
import { CollisionListener } from '../../src/components/collisionListener.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Messages } from '../../src/core/messages.js';
import { EntityIdArray } from '../../src/util/entityIdWidth.js';
import { IMPACT_FLOATS, bindImpactRing, impactRingBytes, publishImpacts } from '../../src/util/impactRing.js';
import {
  bindContactHitRing,
  closeContactHitBatch,
  createContactHitRingSab,
  openContactHitBatch,
  publishContactHit,
} from '../../src/box2d/box2dContactHitRing.js';
import { drainMessages } from '../../src/util/messageRing.js';

const EVENTS = 4096;
const WARM_EVENTS = 64;
const SEED = 0x5eed0726;
const RESULT_PREFIX = '@@logicOwner ';

export const CASES = {
  'shots-1': { news: 'shots', workers: 1 },
  'shots-2': { news: 'shots', workers: 2 },
  'hits-1': { news: 'hits', workers: 1 },
  'hits-2': { news: 'hits', workers: 2 },
  'letters-1': { news: 'letters', workers: 1 },
  'letters-2': { news: 'letters', workers: 2 },
};

// The hooks' sums (shots, hits, letters): exact doubles, in a typed array (collisionHooksMicrobench says why).
const SUMS = new Float64Array(3);
let calls = 0;

class Crowd extends GameObject {
  static components = [CollisionListener];
  static onGotShot(i, damage) {
    SUMS[0] = SUMS[0] + 3 * i + damage;
    calls++;
  }
  static onCollisionHit(i, other, x, y, nx, ny, speed) {
    SUMS[1] = SUMS[1] + 3 * i + other + speed;
    calls++;
  }
  static onMessage(i, data) {
    SUMS[2] = SUMS[2] + 3 * i + data;
    calls++;
  }
}

/** `workers` logic workers on one scene's columns: `n` living entities of one type, none pinned. */
async function logicWorkers(n, workers) {
  const scene = buildPoolScene({ entities: n });
  const LogicWorker = await logicWorkerClass();
  globalThis.self.Crowd = Crowd;
  Crowd._activeList = new (EntityIdArray())(1 + n); // the active lists' buffer is bound elsewhere in a scene
  const all = [];
  for (let k = 0; k < workers; k++) {
    const lw = await quietly(() => new LogicWorker(globalThis.self));
    lw.config = scene.config;
    lw.globalEntityCount = n;
    lw.gameObjects = new Array(n).fill(null);
    lw.totalLogicWorkers = workers;
    lw.workerIndex = k;
    lw.registeredClasses = [{ name: 'Crowd', poolSize: n, startIndex: 0, endIndex: n - 1, entityType: 0 }];
    await quietly(() => lw.createGameObjectInstances());
    all.push(lw);
  }
  Transform.active.fill(1);
  bindLogicOwners(blockOwners(n, workers));
  return all;
}

/** Each news: its ring filled once, and a frame(count) in which every worker reads its last `count` and tells its own. */
const NEWS = {
  shots(workers, rnd, n) {
    const ring = bindImpactRing(new SharedArrayBuffer(impactRingBytes(EVENTS)), EVENTS);
    const shots = new Float32Array(EVENTS * IMPACT_FLOATS);
    for (let k = 0; k < EVENTS; k++) shots.set([(rnd() * n) | 0, 1 + (k & 7), 10, 20, 0, 0], k * IMPACT_FLOATS);
    publishImpacts(ring, shots, EVENTS, Transform.life);
    for (const lw of workers) {
      lw._impactRing = ring;
      lw._impactData = ring.data;
      lw._impactMask = ring.mask;
    }
    return (count) => {
      for (const lw of workers) {
        lw._impactRead = EVENTS - count;
        lw._pollImpacts();
      }
    };
  },
  hits(workers, rnd, n) {
    const ring = createContactHitRingSab(EVENTS * 2);
    bindContactHitRing(ring);
    openContactHitBatch(EVENTS);
    for (let k = 0; k < EVENTS; k++) {
      const a = (rnd() * n) | 0;
      publishContactHit(a, (a + 1 + ((rnd() * (n - 1)) | 0)) % n, 0, 0, 10, 20, 1, 0, 100 + (k & 7));
    }
    closeContactHitBatch();
    const generation = new Int32Array(new SharedArrayBuffer(n * 4));
    for (const lw of workers) {
      lw.box2dHitRingI32 = new Int32Array(ring);
      lw.bodyGeneration = generation;
    }
    return (count) => {
      for (const lw of workers) {
        lw.box2dHitCursor = EVENTS - count;
        lw._processBox2dHitCallbacks();
      }
    };
  },
  letters(workers, rnd, n) {
    Messages.bind(Messages.createBuffers(workers.length, EVENTS * 8, n), true);
    const targets = Int32Array.from({ length: EVENTS }, () => (rnd() * n) | 0);
    return (count) => {
      for (let k = 0; k < count; k++) Messages.sendFast(targets[k], k & 7);
      for (const lw of workers) {
        const w = lw.workerIndex;
        drainMessages(Messages.inboxI32[w], Messages.inboxF64[w], Messages.views, lw._onMessageEvent);
      }
    };
  },
};

/** One case in this process: the median of `rounds` runs of `frames` frames, and what the hooks summed. */
export async function runCase(name, { entities = 100000, frames = 300, rounds = 9 } = {}) {
  const c = CASES[name];
  if (!c) throw new Error(`unknown case ${name}; cases: ${Object.keys(CASES).join(', ')}`);
  const workers = await logicWorkers(entities, c.workers);
  const frame = NEWS[c.news](workers, mulberry32(SEED), entities);
  warmNormalCompile(() => frame(WARM_EVENTS), 3000);
  for (let f = 0; f < 50; f++) frame(EVENTS);

  const told = c.news === 'hits' ? 2 * EVENTS : EVENTS;
  const runs = [];
  let checksum = 0;
  for (let r = 0; r < rounds; r++) {
    SUMS.fill(0);
    calls = 0;
    const t0 = performance.now();
    for (let f = 0; f < frames; f++) frame(EVENTS);
    runs.push(performance.now() - t0);
    if (calls !== told * frames) throw new Error(`${name}: ${calls} hooks ran, not ${told * frames}`);
    const sum = SUMS[0] + SUMS[1] + SUMS[2];
    if (r > 0 && sum !== checksum) throw new Error(`${name}: the sums moved in round ${r}`);
    checksum = sum;
  }
  const ms = [...runs].sort((p, q) => p - q)[rounds >> 1];
  return {
    case: name,
    ...c,
    entities,
    events: EVENTS,
    frames,
    rounds,
    seed: SEED,
    msPerFrame: ms / frames,
    nsPerEvent: (ms * 1e6) / (frames * EVENTS),
    opsPerSec: (frames * EVENTS * 1000) / ms,
    checksum,
    runs,
  };
}

/** Every case (or the listed ones), each in a child process; the child's other output passes through. */
export function runAll({ entities = 100000, frames = 300, rounds = 9, cases = Object.keys(CASES) } = {}) {
  const file = fileURLToPath(import.meta.url);
  const out = {};
  for (const name of cases) {
    const child = spawnSync(
      process.execPath,
      [...process.execArgv, file, '--case', name, '--entities', String(entities), '--frames', String(frames), '--rounds', String(rounds), '--child'],
      { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    if (child.status !== 0) throw new Error(`case ${name} exited ${child.status}`);
    const line = child.stdout.split('\n').find((l) => l.startsWith(RESULT_PREFIX));
    if (!line) throw new Error(`case ${name} printed no result`);
    out[name] = { n: entities, ...JSON.parse(line.slice(RESULT_PREFIX.length)) };
  }
  return { kernel: 'logicOwner', entities, frames, rounds, seed: SEED, cases: out };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const opts = { entities: args.entities ?? 100000, frames: args.frames ?? 300, rounds: args.rounds ?? 9 };
  const print = (r) => console.log(
    `  ${r.case.padEnd(10)} ${r.nsPerEvent.toFixed(2)} ns an event  ${r.msPerFrame.toFixed(4)} ms a frame  checksum ${r.checksum}`,
  );
  if (args.case && !String(args.case).includes(',')) {
    // In this process (d8 has no other).
    const row = await runCase(String(args.case), opts);
    if (args.child) console.log(RESULT_PREFIX + JSON.stringify(row));
    else print(row);
  } else {
    const res = runAll({ ...opts, cases: args.case ? String(args.case).split(',') : undefined });
    console.log(`${res.entities} entities, ${EVENTS} events a frame, ${res.frames} frames a round, median of ${res.rounds} rounds`);
    for (const r of Object.values(res.cases)) print(r);
    if (args.output) writeReport(args.output, res);
  }
}

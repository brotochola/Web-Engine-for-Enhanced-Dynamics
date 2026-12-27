import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { startLogicThreads } from '../helpers/logicThreads.mjs';
import { Churner, MORTALS, RECORD } from '../helpers/tickOnceWorld.mjs';

// E-726: with one, two and three logic workers, every entity alive through a frame gets exactly one tick in it, and an
// entity's life is one worker's. The real logic workers, each in its own thread, on one scene's shared buffers
// (logicThreads.mjs). A round is one frame of each: one after another in several orders, which gives the same result at
// every run, then all at the same time. In every round entities of every class die and are born, from each worker's game
// code (tickOnceWorld.mjs's Churner) and from the page, some of them pinned to a worker.
//
// A class that ticks every third frame has one tick in each three rounds of an entity's life, by the same rule.

const POOL = 120;
const ALIVE = 90; // of each class, at the start and all along: as many are born as die
const ROUNDS_IN_ORDER = 40;
const ROUNDS_AT_ONCE = 150;

/** Rounds of the world, each checked against the lives the page finds before and after it. */
function roundsOf(world, log) {
  const { scene, step } = world;
  const n = scene.totalEntityCount;
  const every = new Int32Array(n);
  for (const C of MORTALS) every.fill(C.tickInterval ?? 1, C.startIndex, C.endIndex);
  const { active, life } = Transform;
  const aliveBefore = new Uint8Array(n);
  const lifeBefore = new Int32Array(n);
  /** Of each slot: the life the page last saw a tick of, the worker that ran it, and the rounds it lived through since. */
  const tickedLife = new Int32Array(n).fill(-1);
  const tickedBy = new Int32Array(n);
  const waited = new Int32Array(n);
  const ticksNow = new Int32Array(n);
  const wrong = { none: 0, tooMany: 0, movedWorker: 0 };
  let entityRounds = 0;
  let order = 2166136261;

  async function round(groups) {
    log[0] = 0;
    for (let i = 0; i < n; i++) {
      aliveBefore[i] = every[i] > 0 && active[i] === 1 ? 1 : 0;
      if (life[i] !== lifeBefore[i]) waited[i] = 0;
      lifeBefore[i] = life[i];
    }
    for (const workers of groups) await step(workers);
    ticksNow.fill(0);
    for (let k = 0; k < log[0]; k++) {
      const i = log[1 + k * RECORD];
      const itsLife = log[2 + k * RECORD];
      const by = log[3 + k * RECORD];
      // The slot's first life, its second, its third: Transform.life counts them by twos (beginLife, endLife).
      order = Math.imul(Math.imul(order ^ i, 16777619) ^ (itsLife >> 1), 16777619) >>> 0;
      if (tickedLife[i] !== itsLife) ticksNow[i] = 0; // the slot's next life, born in this round
      else if (tickedBy[i] !== by) wrong.movedWorker++;
      // The first tick of a slow class comes at any of its first rounds, the others three apart.
      else if (ticksNow[i] === 0 && aliveBefore[i] === 1 && waited[i] + 1 < every[i]) wrong.tooMany++;
      if (++ticksNow[i] > 1) wrong.tooMany++;
      tickedLife[i] = itsLife;
      tickedBy[i] = by;
    }
    for (let i = 0; i < n; i++) {
      if (aliveBefore[i] === 0 || active[i] !== 1 || life[i] !== lifeBefore[i]) continue;
      entityRounds++;
      if (ticksNow[i] > 0) waited[i] = 0;
      else if (++waited[i] === every[i]) {
        wrong.none++;
        waited[i] = 0;
      }
    }
  }
  return { round, result: () => ({ wrong, entityRounds, order }) };
}

async function play(logicWorkers, orders) {
  const classes = [...MORTALS.map((C) => [C, POOL]), [Churner, logicWorkers]];
  const total = classes.reduce((sum, [, poolSize]) => sum + poolSize, 0);
  const shared = new SharedArrayBuffer((1 + total * 3 * RECORD) * 4);
  const world = await startLogicThreads({
    world: new URL('../helpers/tickOnceWorld.mjs', import.meta.url).href,
    classes,
    logicWorkers,
    config: { logic: { staggeredUpdates: true } },
    shared,
  });
  try {
    const { scene, frame } = world;
    scene._spawnBatchOpen = true;
    for (const C of MORTALS) for (let k = 0; k < ALIVE; k++) scene._spawnFromPage(C, { x: 10, y: 10 });
    for (let w = 0; w < logicWorkers; w++) scene._spawnFromPage(Churner, { x: 0, y: 0, forceProcessOnLogicWorker: w });
    scene._spawnBatchOpen = false;
    await scene._flushCreateSpawns();
    await frame();

    const { round, result } = roundsOf(world, new Int32Array(shared));
    let turn = 0;
    const playRound = async (groups) => {
      // The page's own: some of one class despawned and as many spawned, which logic0 runs at its next frame.
      const C = MORTALS[turn++ % MORTALS.length];
      for (let k = 0; k < 3; k++) {
        const i = C.startIndex + ((turn * 37 + k * 11) % POOL);
        if (Transform.active[i] !== 1) continue;
        scene._despawnFromPage(i);
        scene._spawnFromPage(C, { x: 20, y: 20 });
      }
      await round(groups);
    };
    const results = {};
    for (const order of orders) {
      for (let r = 0; r < ROUNDS_IN_ORDER; r++) await playRound(order.map((w) => [w]));
      results[order.join(' then ')] = structuredClone(result());
    }
    const all = Array.from({ length: logicWorkers }, (_, w) => w);
    for (let r = 0; r < ROUNDS_AT_ONCE; r++) await playRound([all]);
    results['at once'] = structuredClone(result());
    return results;
  } finally {
    await world.stop();
  }
}

const ONE_TICK = 'one tick a frame for every living entity, all its life on one worker';
const RIGHT = { none: 0, tooMany: 0, movedWorker: 0 };

test(`E-726: 1 logic worker: ${ONE_TICK}, and the ticks in their order`, { concurrency: false }, async () => {
  const results = await play(1, [[0]]);
  const last = results['at once'];
  assert.ok(last.entityRounds > 90_000, `${last.entityRounds} entities alive through a round`);
  assert.deepEqual(last.wrong, RIGHT);
  // Which entity ticked after which, in every frame: a game with one logic worker plays the same from run to run and
  // from version to version. A change of these numbers is a change of that order, or of the world above.
  assert.deepEqual([results['0'].order, last.order], [1446666595, 866152800]);
});

for (const [logicWorkers, orders] of [
  [2, [[0, 1], [1, 0]]],
  [3, [[0, 1, 2], [2, 1, 0], [1, 2, 0]]],
]) {
  test(`E-726: ${logicWorkers} logic workers: ${ONE_TICK}`, { concurrency: false }, async () => {
    const results = await play(logicWorkers, orders);
    for (const [frames, { wrong, entityRounds }] of Object.entries(results)) {
      assert.ok(entityRounds > 10_000, `${frames}: ${entityRounds} entities alive through a round`);
      // One worker may end an entity while another is inside its tick, and give its slot to the next one: the record that
      // tick writes has the next one's life. No worker waits for another, so at the same time it happens, once in many
      // thousands; an entity that lives through the round is ticked in it all the same.
      const seldom = frames === 'at once' ? entityRounds / 2000 : 0;
      assert.equal(wrong.none, 0, `frames ${frames}: ${wrong.none} ticks missed`);
      assert.ok(wrong.movedWorker <= seldom && wrong.tooMany <= seldom, `frames ${frames}, ${entityRounds} entities: ${JSON.stringify(wrong)}`);
    }
  });
}

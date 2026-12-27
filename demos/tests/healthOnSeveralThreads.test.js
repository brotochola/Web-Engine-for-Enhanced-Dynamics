// Two logic workers hurt the same cop in the same instant (a rocket of one, a flame of the other). With a plain
// `health[i] -= damage` both read the same health and one of the two hits is lost, so the games that have a crowd keep it in
// whole hundredths and take it off with Atomics. Here two real threads do it as fast as they can, with the games' own
// function, to the same one: not a single hit may be missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, workerData } from 'node:worker_threads';

import '../../tests/helpers/registerWebRoot.mjs';

const { Transform } = WEED;
const crops = await import('../survivorsScene/cops.js');
const barn = await import('../towerDefenseScene/cops.js');

const THREADS = 2;
const TIMES = 100_000;
/** Plenty: nobody dies of it. */
const HEALTH = 1e9;
/** Entity 0 is hit by both threads; on 1 the test sees what one hit takes. */
const ENTITIES = 2;
const ALONE = 1;

/** What thread `me` does to entity `i`, over and over. */
const JOBS = [
  { name: 'Cops & Crops', of: crops.CopState, i: 0, does: (me, i) => crops.hurtCop(i, 0.25, 1, 1, crops.CAUSE.SHOT) },
  { name: 'Hold the Barn', of: barn.CopState, i: 0, does: (me, i) => barn.hurtCop(i, 0.25, 1, 1, barn.CAUSE.SHOT) },
];

const COLUMNS = [crops.CopState, barn.CopState];
function bind({ columns }) {
  COLUMNS.forEach((component, k) => component.initializeArrays(columns[k], ENTITIES));
  Transform.x = Transform.y = new Float32Array(ENTITIES);
}

if (!isMainThread) {
  bind(workerData);
  const turn = new Int32Array(workerData.turn);
  JOBS.forEach(({ i, does }, k) => {
    // Both start each job together.
    Atomics.add(turn, 0, 1);
    while (Atomics.load(turn, 0) < (k + 1) * THREADS);
    for (let n = 0; n < TIMES; n++) does(workerData.me, i);
  });
} else {
  test('no hit is lost when two logic workers hurt the same one at once', async () => {
    const shared = {
      columns: COLUMNS.map((component) => new SharedArrayBuffer(component.getBufferSize(ENTITIES))),
      turn: new SharedArrayBuffer(4),
    };
    bind(shared);
    for (const { of } of JOBS) {
      of.alive.fill(1);
      of.health.fill(HEALTH);
    }
    const threads = Array.from({ length: THREADS }, (_, me) => new Worker(new URL(import.meta.url), { workerData: { ...shared, me } }));
    await Promise.all(threads.map((thread) => new Promise((resolve, reject) => {
      thread.on('error', reject);
      thread.on('exit', resolve);
    })));
    for (const { name, of, i, does } of JOBS) {
      let all = 0;
      for (let me = 0; me < THREADS; me++) {
        const before = of.health[ALONE];
        does(me, ALONE);
        assert.notEqual(of.health[ALONE], before, `${name}: a hit of thread ${me} does nothing`);
        all += (of.health[ALONE] - before) * TIMES;
      }
      assert.equal(of.health[i] - HEALTH, all, name);
    }
  });
}

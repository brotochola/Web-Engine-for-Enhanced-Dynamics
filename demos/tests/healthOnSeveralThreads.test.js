// Two logic workers hurt the same cop in the same instant (a rocket of one, a flame of the other), or one hurts a soldier
// while the other mends it. With a plain `health[i] -= damage` both read the same health and one of the two is lost, so
// the games that have a crowd keep it in whole hundredths and change it with Atomics. Here two real threads do it as fast
// as they can, with the games' own functions, to the same one: not a single hit may be missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, workerData } from 'node:worker_threads';

import '../../tests/helpers/registerWebRoot.mjs';

const { SharedResource, Transform } = WEED;
const crops = await import('../survivorsScene/cops.js');
const barn = await import('../towerDefenseScene/cops.js');
const war = await import('../warScene/unit.js');
const { War } = await import('../warScene/war.js');
const { ARM } = await import('../warScene/units.js');
const { takeHealth } = await import('../buenosAiresGame/vida.js');

const THREADS = 2;
const TIMES = 100_000;
/** Plenty: nobody dies of it, and nobody is as good as new. */
const HEALTH = 1e9;
/** Entity 0 and 1 are hit by both threads; on 2 the test sees what one hit takes. */
const ENTITIES = 3;
const ALONE = 2;

/** Buenos Aires' people, cars and player share takeHealth: any column does. */
class SomeoneState extends WEED.Component {
  static ARRAY_SCHEMA = { alive: Uint8Array, health: Int32Array };
}

/** What thread `me` does to entity `i`, over and over. */
const JOBS = [
  { name: 'Cops & Crops', of: crops.CopState, i: 0, does: (me, i) => crops.hurtCop(i, 0.25, 1, 1, crops.CAUSE.SHOT) },
  { name: 'Hold the Barn', of: barn.CopState, i: 0, does: (me, i) => barn.hurtCop(i, 0.25, 1, 1, barn.CAUSE.SHOT) },
  { name: 'Red Harvest', of: war.Unit, i: 0, does: (me, i) => war.hurt(i, 0.25, ARM.GUN, 1, 1, war.CAUSE.SHOT) },
  {
    name: 'Red Harvest, one hurts and the other mends', of: war.Unit, i: 1,
    does: (me, i) => (me === 0 ? war.hurt(i, 0.25, ARM.GUN, 1, 1, war.CAUSE.SHOT) : war.mend(i, 0.4)),
  },
  { name: 'Buenos Aires', of: SomeoneState, i: 0, does: (me, i) => takeHealth(SomeoneState.health, i, 0.0004) },
];

const COLUMNS = [crops.CopState, barn.CopState, war.Unit, SomeoneState];
function bind({ columns, warNumbers }) {
  COLUMNS.forEach((component, k) => component.initializeArrays(columns[k], ENTITIES));
  War.initialize(warNumbers, War.schema);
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
  test('no hit is lost when two logic workers hurt, or mend, the same one at once', async () => {
    const shared = {
      columns: COLUMNS.map((component) => new SharedArrayBuffer(component.getBufferSize(ENTITIES))),
      warNumbers: new SharedArrayBuffer(SharedResource.getBufferSize(War.schema)),
      turn: new SharedArrayBuffer(4),
    };
    bind(shared);
    War.takes.fill(1);
    for (const { of } of JOBS) {
      of.alive.fill(1);
      of.health.fill(HEALTH);
    }
    war.Unit.full.fill(2 * HEALTH);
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

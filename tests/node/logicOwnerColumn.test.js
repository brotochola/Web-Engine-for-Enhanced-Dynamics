import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { unpinnedLogicWorker } from '../../src/util/logicOwner.js';
import { startLogicThreads } from '../helpers/logicThreads.mjs';
import { Churner, MORTALS, RECORD } from '../helpers/tickOnceWorld.mjs';

// E-726: GameObject._logicOwner, the logic worker that owns each entity, in a scene whose logic workers and page spawn
// and despawn at the same time, half of the spawns pinned to a worker (tickOnceWorld.mjs): a pinned entity's owner is its
// pin's worker, and every other slot's, live or free, is the one its type and index say. So a pin does not outlive its entity.

const POOL = 200;
const ALIVE = 150;

for (const logicWorkers of [1, 3]) {
  test(`E-726: every slot's owner is its pin's worker, or the one its index says, with ${logicWorkers} logic worker${logicWorkers === 1 ? '' : 's'}`, { concurrency: false }, async () => {
    const log = new Int32Array(new SharedArrayBuffer(4 * (1 + RECORD * 3 * MORTALS.length * POOL)));
    const world = await startLogicThreads({
      world: new URL('../helpers/tickOnceWorld.mjs', import.meta.url).href,
      classes: [...MORTALS.map((C) => [C, POOL]), [Churner, logicWorkers]],
      logicWorkers,
      shared: log.buffer,
    });
    try {
      const { scene, frame, step } = world;
      const owner = GameObject._logicOwner;
      const pins = GameObject.forceProcessOnLogicWorker;
      const unpinned = (i) => {
        const type = Transform.entityType[i];
        const { startIndex, poolSize, tickInterval } = GameObject.classByType[type];
        return unpinnedLogicWorker(i, type, startIndex + poolSize - 1, logicWorkers, tickInterval);
      };
      /**
       * The slots now: how many have another owner than theirs, how many are pinned, how many of those are not alive (on
       * their way from the worker that spawned them to theirs, or a pin left behind), and each worker's live ones.
       */
      const look = () => {
        const seen = { wrong: 0, pinned: 0, pinnedNotAlive: 0, live: new Array(logicWorkers).fill(0) };
        for (let i = 0; i < scene.totalEntityCount; i++) {
          if (owner[i] !== (pins[i] >= 0 ? pins[i] : unpinned(i))) seen.wrong++;
          if (pins[i] >= 0) {
            seen.pinned++;
            if (Transform.active[i] !== 1) seen.pinnedNotAlive++;
          }
          if (Transform.active[i] === 1) seen.live[owner[i]]++;
        }
        return seen;
      };

      scene._spawnBatchOpen = true;
      for (const C of MORTALS) for (let k = 0; k < ALIVE; k++) scene._spawnFromPage(C, { x: 10, y: 10 });
      for (let w = 0; w < logicWorkers; w++) scene._spawnFromPage(Churner, { x: 0, y: 0, forceProcessOnLogicWorker: w });
      scene._spawnBatchOpen = false;
      await scene._flushCreateSpawns();
      await frame();
      assert.equal(look().wrong, 0);

      const all = Array.from({ length: logicWorkers }, (_, w) => w);
      for (let round = 0; round < 60; round++) {
        log[0] = 0;
        await step(all);
      }
      // No churn any more: the last spawns the workers handed each other are set up in the next frames.
      for (let i = Churner.startIndex; i < Churner.endIndex; i++) scene._despawnFromPage(i);
      for (let k = 0; k < 3; k++) {
        log[0] = 0;
        await frame();
      }
      const { wrong, pinned, pinnedNotAlive, live } = look();
      assert.equal(wrong, 0);
      assert.equal(pinnedNotAlive, 0, 'a pin outlived its entity');
      if (logicWorkers === 1) assert.equal(pinned, 0, 'one worker: nothing to pin');
      else assert.ok(pinned > 100, `${pinned} pinned entities alive`);
      assert.ok(live.every((n) => n > 0), `${live} alive on each`);
    } finally {
      await world.stop();
    }
  });
}

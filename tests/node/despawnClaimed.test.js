import test from 'node:test';
import assert from 'node:assert/strict';

import { startLogicThreads } from '../helpers/logicThreads.mjs';
import { Coin, GO, TAKEN, TICKS, Taker, WORDS } from '../helpers/takeCoinsWorld.mjs';

// E-726: Coin.despawn(coin) answers whether this call ended it. Two players on two logic workers that touch one coin both
// call it, and `if (Coin.despawn(coin)) this.score++` has to count that coin once. Real logic workers, each in its thread.

const COINS = 2000;
const FRAMES = 30;

test('of the workers that despawn a coin at once, one is told that it did', { concurrency: false, timeout: 60_000 }, async () => {
  const workers = 3;
  const shared = new Int32Array(new SharedArrayBuffer(4 * WORDS));
  const world = await startLogicThreads({
    world: new URL('../helpers/takeCoinsWorld.mjs', import.meta.url).href,
    classes: [[Coin, COINS], [Taker, workers]],
    logicWorkers: workers,
    shared: shared.buffer,
  });
  try {
    const { scene, step, frame } = world;
    const all = Array.from({ length: workers }, (_, w) => w);
    for (const w of all) scene._spawnFromPage(Taker, { x: 0, y: 0, forceProcessOnLogicWorker: w });
    for (let f = 0; f < 5; f++) await frame();
    assert.ok(all.every((w) => shared[TICKS + w] > 0), 'every taker ticks');
    let spawned = 0;
    for (let f = 0; f < FRAMES; f++) {
      for (let k = 0; k < COINS; k++) if (scene._spawnFromPage(Coin, { x: 0, y: 0 }) >= 0) spawned++;
      shared[GO] = 0;
      await step([0]); // logic0 sets up what the page spawned
      shared[GO] = 1;
      await step(all);
    }
    const taken = all.map((w) => shared[TAKEN + w]);
    assert.ok(spawned > COINS && taken.every((n) => n > 0), `each worker took some of ${spawned}: ${taken}`);
    assert.equal(taken.reduce((sum, n) => sum + n, 0), spawned, `coins each worker was told it took: ${taken}`);
  } finally {
    await world.stop();
  }
});

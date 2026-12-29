import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import {
  bindEntityPool,
  fillEntityPool,
  freeSlots,
  giveSlot,
  giveSlots,
  newEntityPoolBuffers,
  takeSlot,
} from '../../src/core/entityPool.js';
import { GameObject } from '../../src/core/gameObject.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { stretchSlots, tickBucketPhase, unpinnedLogicWorker } from '../../src/util/logicOwner.js';
import { mulberry32 } from '../bench/benchMath.js';

// E-726: an entity's slot says which logic worker runs it, a stretch of its type's pool each, and a birth takes a slot of
// the stretch with the fewest alive: so the workers have as many each, and each one's lie together in the columns.

const START = 100;

/** A class with a pool of its own, every slot free. */
function pool(poolSize, logicWorkers, entityType = 0) {
  class Mob {}
  Object.assign(Mob, { startIndex: START, poolSize, entityType });
  const { links, heads } = newEntityPoolBuffers(poolSize, logicWorkers);
  bindEntityPool(Mob, links, heads);
  fillEntityPool(Mob);
  return Mob;
}
const ownerOf = (Mob, i, workers) => unpinnedLogicWorker(i - START, Mob.poolSize, workers);

for (const width of [16, 32]) {
  const inIds = (run) => () => {
    bindEntityIdWidth(width);
    try {
      run();
    } finally {
      bindEntityIdWidth(16);
    }
  };

  test(`E-726: one logic worker, ${width}-bit ids: slots go from the pool's last one down, and the last given back is the next one taken`, inIds(() => {
    const Mob = pool(10, 1);
    assert.equal(Mob.freeListTops, null);
    assert.deepEqual(Array.from({ length: 11 }, () => takeSlot(Mob, -1)), [109, 108, 107, 106, 105, 104, 103, 102, 101, 100, -1]);
    for (const i of [103, 107]) giveSlot(Mob, i);
    assert.equal(freeSlots(Mob), 2);
    assert.deepEqual([takeSlot(Mob, -1), takeSlot(Mob, -1), takeSlot(Mob, -1)], [107, 103, -1]);
  }));

  test(`E-726: however many are born of a pool, ${width}-bit ids, each logic worker has as many, to within one, one after another at its stretch's end`, inIds(() => {
    for (const workers of [2, 3, 4]) {
      for (const poolSize of [1, 2, 5, 30, 1000, 3001]) {
        for (const type of [0, 1, 5]) {
          const Mob = pool(poolSize, workers, type);
          const where = `${poolSize} slots, ${workers} workers, type ${type}`;
          const stretch = stretchSlots(poolSize, workers);
          const had = new Array(workers).fill(0);
          for (let born = 1; born <= poolSize; born++) {
            const i = takeSlot(Mob, -1);
            const w = ownerOf(Mob, i, workers);
            if (born === 1 && poolSize > workers) assert.equal(w, type % workers, `${where}: each type's first is another worker's`);
            const end = Math.min(poolSize, (w + 1) * stretch);
            assert.equal(i - START, end - 1 - had[w], `${where}: birth ${born}`);
            had[w]++;
            const roomy = had.filter((n, k) => n < Math.min(stretch, poolSize - k * stretch));
            assert.ok(Math.max(...had) - Math.min(...had, ...roomy) <= 1 || roomy.every((n) => Math.max(...had) - n <= 1), `${where}, ${born} born: ${had}`);
          }
          assert.equal(takeSlot(Mob, -1), -1, `${where}: full`);
          assert.equal(freeSlots(Mob), 0);
        }
      }
    }
  }));

  test(`E-726: after deaths, ${width}-bit ids, those that are born go to the workers with fewer alive`, inIds(() => {
    const workers = 3;
    const Mob = pool(900, workers);
    const random = mulberry32(7);
    const alive = [];
    const had = new Array(workers).fill(0);
    const birth = () => {
      const i = takeSlot(Mob, -1);
      assert.ok(i >= 0 && !alive.includes(i));
      alive.push(i);
      had[ownerOf(Mob, i, workers)]++;
    };
    const death = (at) => {
      const [i] = alive.splice(at, 1);
      had[ownerOf(Mob, i, workers)]--;
      giveSlot(Mob, i);
    };
    for (let k = 0; k < 600; k++) birth();
    for (let round = 0; round < 40; round++) {
      const deaths = 20 + Math.floor(random() * 100);
      for (let k = 0; k < deaths; k++) death(Math.floor(random() * alive.length));
      const apart = Math.max(...had) - Math.min(...had);
      for (let k = 0; k < deaths; k++) birth();
      assert.ok(Math.max(...had) - Math.min(...had) <= Math.max(1, apart - deaths), `round ${round}: ${had}, ${apart} apart after ${deaths} deaths`);
    }
    // Every entity of one worker dies: the next births are all its own.
    for (let at = alive.length - 1; at >= 0; at--) if (ownerOf(Mob, alive[at], workers) === 1) death(at);
    const others = had[0];
    for (let k = 0; k < others; k++) birth();
    assert.ok(Math.max(...had) - Math.min(...had) <= 1, `${had}`);
  }));

  test(`E-726: despawnAll's slots go back each to its own stretch, ${width}-bit ids, and are taken as from a new pool`, inIds(() => {
    for (const workers of [1, 3]) {
      const Mob = pool(20, workers);
      const first = Array.from({ length: 20 }, () => takeSlot(Mob, -1));
      giveSlots(Mob, new Set(first));
      assert.equal(freeSlots(Mob), 20);
      assert.deepEqual(Array.from({ length: 20 }, () => takeSlot(Mob, -1)), first);
      giveSlots(Mob, new Set([101, 103])); // of one stretch only
      assert.equal(freeSlots(Mob), 2);
      assert.deepEqual([takeSlot(Mob, -1), takeSlot(Mob, -1), takeSlot(Mob, -1)], [103, 101, -1]);
    }
  }));
}

test('E-726: a pinned entity takes a slot of its worker\'s stretch while there is one, then any other', () => {
  const Mob = pool(30, 3);
  const pinned = Array.from({ length: 30 }, () => takeSlot(Mob, 1));
  assert.deepEqual(pinned.slice(0, 10), [119, 118, 117, 116, 115, 114, 113, 112, 111, 110]);
  assert.equal(new Set(pinned).size, 30);
  assert.equal(takeSlot(Mob, 1), -1);
});

test('E-726: of a type that ticks every N frames, those that tick on the same frame are as many on each worker, to within one', () => {
  for (const workers of [2, 3, 4]) {
    for (const interval of [2, 3, 4, 6, 8, 30, 60, 128]) {
      for (const born of [30, 100, 1000, 7000]) {
        const Mob = pool(10_000, workers);
        const onFrame = Array.from({ length: interval }, () => new Array(workers).fill(0));
        for (let k = 0; k < born; k++) {
          const i = takeSlot(Mob, -1);
          onFrame[tickBucketPhase(i, interval)][ownerOf(Mob, i, workers)]++;
        }
        for (const had of onFrame) assert.ok(Math.max(...had) - Math.min(...had) <= 1, `${workers} workers, ${born} born, every ${interval} frames: ${had}`);
      }
    }
  }
});

test('E-726: one player, one boss, one of each of ten types: they are not all one worker\'s', () => {
  const had = [0, 0];
  for (let type = 0; type < 10; type++) {
    const Mob = pool(4, 2, type);
    had[ownerOf(Mob, takeSlot(Mob, -1), 2)]++;
  }
  assert.deepEqual(had, [5, 5]);
});

test('a hot reload takes exact slots out of every stretch, and the others keep their order', () => {
  const Mob = pool(9, 3);
  const taken = GameObject._takeFreeIndices(Mob, new Set([102, 104, 999]));
  assert.deepEqual([...taken].sort(), [102, 104]);
  assert.equal(freeSlots(Mob), 7);
  assert.deepEqual(Array.from({ length: 8 }, () => takeSlot(Mob, 0)), [101, 100, 108, 105, 107, 103, 106, -1]);
});

const THREAD = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { url, links, heads, held, poolSize, turns, pinned } = workerData;
  const { bindEntityPool, giveSlot, takeSlot } = await import(url);
  class Mob {}
  Object.assign(Mob, { startIndex: 0, poolSize, entityType: 1 });
  bindEntityPool(Mob, links, heads);
  const mine = new Uint8Array(held);
  const has = [];
  let twice = 0;
  let took = 0;
  for (let turn = 0; turn < turns; turn++) {
    const i = takeSlot(Mob, turn % 3 === 0 ? pinned : -1);
    if (i >= 0) {
      took++;
      if (Atomics.compareExchange(mine, i, 0, 1) !== 0) twice++;
      has.push(i);
    }
    if (i < 0 || has.length > 5) {
      const back = has.splice((turn * 7) % has.length, 1)[0];
      if (back === undefined) continue;
      Atomics.store(mine, back, 0);
      giveSlot(Mob, back);
    }
  }
  for (const i of has) {
    Atomics.store(mine, i, 0);
    giveSlot(Mob, i);
  }
  parentPort.postMessage({ twice, took });
})().catch((error) => parentPort.postMessage({ error: String(error?.stack ?? error) }));
`;

test('E-726: three threads take and give slots of three stretches at once: none is two threads\' and none is lost', async () => {
  for (const poolSize of [4, 60]) { // of 4 the threads find it full all the time
    const Mob = pool(poolSize, 3, 1);
    Mob.startIndex = 0;
    const links = Mob.freeList.buffer;
    const heads = Mob.freeListTop.buffer;
    const held = new SharedArrayBuffer(poolSize);
    const url = new URL('../../src/core/entityPool.js', import.meta.url).href;
    const told = await Promise.all([0, 1, 2].map((pinned) => new Promise((resolve, reject) => {
      const thread = new Worker(THREAD, { eval: true, workerData: { url, links, heads, held, poolSize, turns: 60_000, pinned } });
      thread.once('message', resolve);
      thread.once('error', reject);
    })));
    for (const { error, twice, took } of told) {
      assert.equal(error, undefined);
      assert.equal(twice, 0, `a slot of ${poolSize} was two threads'`);
      assert.ok(took > 0);
    }
    assert.equal(freeSlots(Mob), poolSize);
    const all = Array.from({ length: poolSize }, () => takeSlot(Mob, -1));
    assert.deepEqual([...all].sort((a, b) => a - b), Array.from({ length: poolSize }, (_, i) => i));
    assert.equal(takeSlot(Mob, -1), -1);
  }
});

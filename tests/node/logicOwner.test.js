import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORCE_PROCESS_ON_LOGIC_WORKER_NONE,
  resolveForceProcessOnLogicWorker,
  logicBlockRange,
  tickBucketPhase,
  fillTickBucket,
  unpinnedLogicWorker,
  fillLogicOwners,
} from '../../src/util/logicOwner.js';

const POOLS = [1, 2, 30, 1000, 100000];
const WORKERS = [1, 2, 3, 4, 7];
/** Where a pool starts: the first ids, the start of a cache line and inside one. */
const STARTS = [0, 1, 37, 64, 1000];

test('E-726: every entity has one owner; a pool goes one by one from its last id down, past 256 by blocks of 16, past 4 096 by 64', () => {
  const NOBODY = 255;
  for (const workers of WORKERS) {
    for (const pool of POOLS) {
      STARTS.forEach((start, type) => {
        const where = `${pool} ids from ${start}, type ${type}, ${workers} workers`;
        const last = start + pool - 1;
        const owners = new Uint8Array(last + 4).fill(NOBODY);
        fillLogicOwners(owners, type, start, pool, workers);
        const others = owners.subarray(0, start).every((w) => w === NOBODY) && owners.subarray(last + 1).every((w) => w === NOBODY);
        assert.ok(others, `${where}: only the pool's ids`);
        assert.equal(owners[last], type % workers, `${where}: the first one handed out`);
        // The first `alive` that a pool hands out, however many: as many on each worker, to within one or a block. The blocks
        // are counted from the end of the last id's line, up to 63 past it.
        const had = new Array(workers).fill(0);
        for (let alive = 1; alive <= pool; alive++) {
          const i = last - alive + 1;
          assert.equal(owners[i], unpinnedLogicWorker(i, type, last, workers));
          had[owners[i]]++;
          const before = alive - 1 + (63 - (last % 64));
          const block = before < 256 ? 1 : before < 4096 ? 16 : 64;
          // No line of a float column is two workers' past 256, and none of a byte column past 4 096.
          if (i % block !== block - 1 && i < last) assert.equal(owners[i], owners[i + 1], `${where}: ${i} is of another worker than its block`);
          if (alive > 5000 && alive < pool && alive % 61 !== 0) continue;
          const gap = Math.max(...had) - Math.min(...had);
          assert.ok(gap <= block, `${where}, ${alive} alive: ${had}`);
        }
        assert.equal(had.reduce((sum, n) => sum + n, 0), pool);
      });
    }
  }
});

test('E-726: of a type that ticks every N frames, those that tick on the same frame are dealt evenly too', () => {
  for (const workers of [2, 3, 4]) {
    for (const interval of [2, 3, 4, 6, 8, 12, 16, 30, 32, 48, 60, 64, 128, 300]) {
      for (const pool of [30, 100, 256, 1000, 3000, 10_000]) {
        const last = 100 + pool - 1;
        const owners = new Uint8Array(last + 1);
        fillLogicOwners(owners, 1, 100, pool, workers, interval);
        const onFrame = Array.from({ length: interval }, () => new Array(workers).fill(0));
        for (let i = 100; i <= last; i++) onFrame[tickBucketPhase(i, interval)][owners[i]]++;
        // Dealt as if they ticked every frame, one of four workers had 61 of 64 (256 ids, every 4 frames).
        for (const had of onFrame) {
          const even = had.reduce((sum, n) => sum + n, 0) / workers;
          assert.ok(Math.max(...had) <= even * 1.25 + 2, `${workers} workers, ${pool} ids every ${interval} frames: ${had} on one frame`);
        }
      }
    }
  }
});

test('E-726: ten types, each with room for a thousand and twenty alive: every worker has its share of them, or one of a type more', () => {
  const [types, pool, alive] = [10, 1000, 20];
  for (const workers of [2, 3]) {
    const owners = new Uint8Array(types * pool);
    const had = new Array(workers).fill(0);
    for (let type = 0; type < types; type++) {
      fillLogicOwners(owners, type, type * pool, pool, workers);
      const last = (type + 1) * pool - 1;
      for (let i = last; i > last - alive; i--) had[owners[i]]++;
    }
    assert.ok(Math.max(...had) - Math.min(...had) <= types, `${workers} workers: ${had}`);
  }
});

test('E-726: one player, one boss, one of each of ten types: they are not all one worker\'s', () => {
  const owners = new Uint8Array(10);
  for (let type = 0; type < 10; type++) fillLogicOwners(owners, type, type, 1, 2);
  assert.equal(owners.reduce((sum, worker) => sum + worker, 0), 5);
});

test('resolveForceProcessOnLogicWorker ignores force when only one worker', () => {
  assert.equal(resolveForceProcessOnLogicWorker(1, 1), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
  assert.equal(resolveForceProcessOnLogicWorker(0, 1), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
  assert.equal(resolveForceProcessOnLogicWorker(-1, 4), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
});

test('resolveForceProcessOnLogicWorker wraps into worker count', () => {
  assert.equal(resolveForceProcessOnLogicWorker(0, 2), 0);
  assert.equal(resolveForceProcessOnLogicWorker(1, 2), 1);
  assert.equal(resolveForceProcessOnLogicWorker(3, 2), 1);
  assert.equal(resolveForceProcessOnLogicWorker(4, 3), 1);
});

test('tickBucketPhase matches the countdown schedule', () => {
  function countdownFrames(id, interval, frames) {
    let next = (id % interval) + 1;
    const hit = [];
    for (let frame = 1; frame <= frames; frame++) {
      if (--next > 0) continue;
      hit.push(frame);
      next = interval;
    }
    return hit;
  }
  for (const interval of [2, 4, 6]) {
    for (let id = 0; id < interval * 3; id++) {
      const phase = tickBucketPhase(id, interval);
      const fromCountdown = countdownFrames(id, interval, interval * 4);
      const fromBucket = [];
      for (let frame = 1; frame <= interval * 4; frame++) {
        if (frame % interval === phase) fromBucket.push(frame);
      }
      assert.deepEqual(fromBucket, fromCountdown);
    }
  }
});

test('logicBlockRange covers every slot once', () => {
  const count = 60000;
  const seen = new Uint8Array(count);
  for (const w of [1, 2, 4]) {
    seen.fill(0);
    for (let i = 0; i < w; i++) {
      const { start, end } = logicBlockRange(count, i, w);
      for (let s = start; s < end; s++) seen[s]++;
    }
    for (let s = 0; s < count; s++) assert.equal(seen[s], 1);
  }
  assert.deepEqual(logicBlockRange(10, 0, 1), { start: 0, end: 10 });
});

test('fillTickBucket finds the ids of a phase that a walk of the whole list finds', () => {
  let s = 0x9e3779b1 | 0;
  const rng = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  let found = 0;
  for (let round = 0; round < 400; round++) {
    const pool = 1 + Math.floor(rng() * 900);
    const start = Math.floor(rng() * 500);
    const interval = 2 + Math.floor(rng() * (round % 2 ? 12 : 250));
    const share = [1, 0.95, 0.5, 0.05, 0][round % 5];
    const clumps = round % 3 === 0; // the free slots in stretches
    const list = new Uint16Array(1 + pool).fill(65535); // rows past the count hold anything
    let n = 0;
    let lives = true;
    for (let i = 0; i < pool; i++) {
      if (!clumps || rng() < 0.03) lives = rng() < share;
      if (lives) list[1 + n++] = start + i;
    }
    list[0] = n;
    const bucket = new Uint16Array(Math.ceil(pool / interval));
    for (let phase = 0; phase < interval; phase++) {
      const want = Array.from(list.subarray(1, 1 + n)).filter((id) => tickBucketPhase(id, interval) === phase);
      const got = fillTickBucket(bucket, list, n, interval, phase);
      assert.deepEqual(Array.from(bucket.subarray(0, got)), want, `pool ${pool} at ${start}, interval ${interval}, phase ${phase}`);
      found += got;
    }
  }
  assert.ok(found > 10000);
});

test('fillTickBucket ends inside the bucket on a list another worker is moving', () => {
  // Rows met twice, missed or out of order, as a reader meets them in the middle of an edit.
  let s = 12345;
  const rng = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const pool = 600;
  for (let round = 0; round < 500; round++) {
    const interval = 2 + Math.floor(rng() * 200);
    const list = new Uint16Array(1 + pool);
    list[0] = pool;
    for (let i = 0; i < pool; i++) list[1 + i] = 40 + i;
    for (let k = 0; k < 20; k++) list[1 + Math.floor(rng() * pool)] = 40 + Math.floor(rng() * pool);
    const bucket = new Uint16Array(Math.ceil(pool / interval));
    const phase = Math.floor(rng() * interval);
    const got = fillTickBucket(bucket, list, pool, interval, phase);
    assert.ok(got <= bucket.length);
    let before = -1;
    for (const id of bucket.subarray(0, got)) {
      assert.equal(tickBucketPhase(id, interval), phase, 'only ids of the phase');
      assert.ok(id > before, 'each once, ascending');
      before = id;
    }
  }
});

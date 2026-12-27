import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORCE_PROCESS_ON_LOGIC_WORKER_NONE,
  resolveForceProcessOnLogicWorker,
  logicWorkerThatShouldTick,
  logicBlockRange,
  tickBucketPhase,
  fillTickBucket,
  ownerBlockShift,
  blockLogicWorker,
  fillLogicOwners,
} from '../../src/util/logicOwner.js';

const POOLS = [1, 2, 30, 1000, 100000];
const WORKERS = [1, 2, 3, 4, 7];
/** Where a pool starts: the first ids, the start of a block and inside one. */
const STARTS = [0, 1, 37, 64, 1000];

test("E-726: a type's pool goes to the logic workers by blocks of up to 64 ids, and a small one id by id", () => {
  assert.deepEqual([1, 30, 31, 32, 64, 1000, 1024, 100000].map((pool) => 1 << ownerBlockShift(pool, 2)), [1, 1, 1, 2, 4, 32, 64, 64]);
  assert.deepEqual([30, 1000, 100000].map((pool) => 1 << ownerBlockShift(pool, 7)), [1, 16, 64]);
});

test('E-726: every entity has one owner, and each pool is shared out even to within a block', () => {
  for (const workers of WORKERS) {
    for (const pool of POOLS) {
      const block = 1 << ownerBlockShift(pool, workers);
      for (const start of STARTS) {
        const where = `${pool} from ${start} with ${workers} workers`;
        const NOBODY = 255;
        const owners = new Uint8Array(start + pool + 3).fill(NOBODY);
        fillLogicOwners(owners, start, pool, workers);
        const had = new Array(workers).fill(0);
        for (let i = 0; i < owners.length; i++) {
          if (i < start || i >= start + pool) {
            assert.equal(owners[i], NOBODY, `${where}: id ${i} is not the pool's`);
            continue;
          }
          assert.ok(owners[i] < workers, `${where}: ${i} has worker ${owners[i]}`);
          assert.equal(owners[i], blockLogicWorker(i, start, ownerBlockShift(pool, workers), workers));
          // Two workers never have ids of one aligned block, so none of a line-aligned column's lines is written by two.
          if (i % block !== 0 && i > start) assert.equal(owners[i], owners[i - 1], `${where}: ${i} left its block`);
          had[owners[i]]++;
        }
        assert.equal(had.reduce((sum, n) => sum + n, 0), pool);
        assert.ok(Math.max(...had) - Math.min(...had) <= block, `${where}: ${had}, blocks of ${block}`);
        assert.equal(owners[start], 0, "the first id is worker 0's");
      }
    }
  }
});

test('E-726: thirty tanks and two workers are fifteen and fifteen, wherever their ids start', () => {
  for (const start of STARTS) {
    const owners = new Uint8Array(start + 30);
    fillLogicOwners(owners, start, 30, 2);
    assert.equal(owners.subarray(start).reduce((sum, worker) => sum + worker, 0), 15);
  }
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

test('logicWorkerThatShouldTick uses forced worker when set, else slot modulo', () => {
  const forceProcessOnLogicWorker = new Int16Array([-1, 1, -1, 0]);
  assert.equal(logicWorkerThatShouldTick(0, 0, 2, forceProcessOnLogicWorker), 0);
  assert.equal(logicWorkerThatShouldTick(0, 1, 2, forceProcessOnLogicWorker), 1);
  assert.equal(logicWorkerThatShouldTick(1, 2, 2, forceProcessOnLogicWorker), 1);
  assert.equal(logicWorkerThatShouldTick(3, 3, 2, forceProcessOnLogicWorker), 0);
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

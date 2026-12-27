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
  spawnLogicWorker,
  stretchSlots,
} from '../../src/util/logicOwner.js';

test('E-726: every slot of a pool is a logic worker\'s: a stretch each, as long but for the last', () => {
  const NOBODY = 255;
  for (const workers of [1, 2, 3, 4, 7]) {
    for (const pool of [1, 2, 5, 30, 1000, 100_000]) {
      for (const start of [0, 37, 1000]) {
        const where = `${pool} slots from ${start}, ${workers} workers`;
        const owners = new Uint8Array(start + pool + 3).fill(NOBODY);
        fillLogicOwners(owners, start, pool, workers);
        const others = owners.subarray(0, start).every((w) => w === NOBODY) && owners.subarray(start + pool).every((w) => w === NOBODY);
        assert.ok(others, `${where}: only the pool's`);
        const had = new Array(workers).fill(0);
        for (let slot = 0; slot < pool; slot++) {
          const w = owners[start + slot];
          assert.equal(w, unpinnedLogicWorker(slot, pool, workers), where);
          if (slot > 0) assert.ok(w === owners[start + slot - 1] || w === owners[start + slot - 1] + 1, `${where}: one stretch each`);
          had[w]++;
        }
        const whole = stretchSlots(pool, workers);
        assert.ok(had.every((n, w) => n === Math.max(0, Math.min(whole, pool - w * whole))), `${where}: ${had}`);
      }
    }
  }
});

test('a spawn is pinned to its config\'s logic worker, else to its class\'s, else to none', () => {
  class Free {}
  class Pinned { static forceProcessOnLogicWorker = 2; }
  assert.equal(spawnLogicWorker(Free, { x: 1 }, 3), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
  assert.equal(spawnLogicWorker(Free, undefined, 3), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
  assert.equal(spawnLogicWorker(Free, { forceProcessOnLogicWorker: 1 }, 3), 1);
  assert.equal(spawnLogicWorker(Pinned, { x: 1 }, 3), 2);
  assert.equal(spawnLogicWorker(Pinned, { forceProcessOnLogicWorker: 0 }, 3), 0);
  assert.equal(spawnLogicWorker(Pinned, { forceProcessOnLogicWorker: -1 }, 3), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
  assert.equal(spawnLogicWorker(Pinned, { forceProcessOnLogicWorker: 1 }, 1), FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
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

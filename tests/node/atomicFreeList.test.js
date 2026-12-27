import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import {
  getFreeListCount, pushFl4, pushIndicesFl4, pushIndicesU16, pushU16, resetFreeList,
} from '../../src/util/atomicFreeList.js';
import { popFreeIndex, popFreeIndices, pushFreeIndex } from '../helpers/freeList.mjs';

function makeList(count) {
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(new SharedArrayBuffer(count * 2));
  return { top, links };
}

test('a fresh list hands out its slots one after another, the highest first', () => {
  const { top, links } = makeList(4);
  resetFreeList(top, links, 4);

  assert.equal(getFreeListCount(top), 4);
  assert.deepEqual(
    [0, 1, 2, 3].map(() => popFreeIndex(top, links)),
    [3, 2, 1, 0]
  );
  assert.equal(popFreeIndex(top, links), -1); // exhausted
  assert.equal(getFreeListCount(top), 0);
});

test('what a large pool has handed out fills whole cache lines, both list widths (E-722)', () => {
  const n = 1024;
  for (const [top, links] of [[new Int32Array(2), new Uint16Array(n)], [new Int32Array(4), new Uint32Array(n)]]) {
    resetFreeList(top, links, n);
    const lines = new Set();
    for (let k = 0; k < 160; k++) lines.add(popFreeIndex(top, links) >> 4); // 16 4-byte values a line
    assert.equal(lines.size, 10, '160 entities in 10 lines of each column');
  }
});

test('push/pop are LIFO and maintain the free count', () => {
  const { top, links } = makeList(8);
  resetFreeList(top, links, 8);

  const a = popFreeIndex(top, links);
  const b = popFreeIndex(top, links);
  assert.equal(getFreeListCount(top), 6);

  pushFreeIndex(top, links, b);
  pushFreeIndex(top, links, a);
  assert.equal(getFreeListCount(top), 8);

  assert.equal(popFreeIndex(top, links), a);
  assert.equal(popFreeIndex(top, links), b);
});

test('many pushed at once leave the list as pushing each in order does, both list widths', () => {
  const n = 64;
  const start = 100; // an entity pool's slots start past 0
  for (const [words, Links, one, many] of [[2, Uint16Array, pushU16, pushIndicesU16], [4, Uint32Array, pushFl4, pushIndicesFl4]]) {
    const fresh = () => {
      const [top, links] = [new Int32Array(words), new Links(n)];
      resetFreeList(top, links, n);
      const taken = Array.from({ length: 40 }, () => popFreeIndex(top, links, start));
      return { top, links, taken };
    };
    for (const count of [1, 2, 40]) {
      const [a, b] = [fresh(), fresh()];
      const back = [...a.taken.slice(0, count)].sort((x, y) => (x * 7) % 11 - (y * 7) % 11);
      for (const i of back) one(a.top, a.links, i, start);
      many(b.top, b.links, Uint32Array.from([...back, 9999]), count, start);
      assert.equal(getFreeListCount(b.top), n - 40 + count);
      const all = (list) => Array.from({ length: n - 40 + count }, () => popFreeIndex(list.top, list.links, start));
      assert.deepEqual(all(b), all(a), `${count} of them`);
    }
  }
});

test('popFreeIndices batch matches sequential pops and one CAS', () => {
  const { top, links } = makeList(8);
  resetFreeList(top, links, 8);

  const sequential = [];
  for (let i = 0; i < 3; i++) sequential.push(popFreeIndex(top, links));

  resetFreeList(top, links, 8);
  const batched = new Int32Array(3);
  const n = popFreeIndices(top, links, 3, batched, 0, 0);
  assert.equal(n, 3);
  assert.deepEqual(Array.from(batched), sequential);
  assert.equal(getFreeListCount(top), 5);
  assert.equal(popFreeIndices(top, links, 0, batched), 0);

  const rest = new Int32Array(16);
  const leftover = popFreeIndices(top, links, 16, rest);
  assert.equal(leftover, 5);
  assert.equal(getFreeListCount(top), 0);
  assert.equal(popFreeIndices(top, links, 4, rest), 0);
});

function makeListU32(count) {
  const top = new Int32Array(new SharedArrayBuffer(16));
  const links = new Uint32Array(new SharedArrayBuffer(count * 4));
  return { top, links };
}

test('u16 Treiber wraps local+1 at pool 70000; u32 does not', () => {
  const n = 70000;
  const u16 = makeList(n);
  resetFreeList(u16.top, u16.links, n);
  const first16 = popFreeIndex(u16.top, u16.links);
  assert.notEqual(first16, n - 1, 'FL0 must not pop 69999 from a u16 link/head');

  const u32 = makeListU32(n);
  resetFreeList(u32.top, u32.links, n);
  const first32 = popFreeIndex(u32.top, u32.links);
  assert.equal(first32, n - 1);
  pushFreeIndex(u32.top, u32.links, first32);
  assert.equal(getFreeListCount(u32.top), n);
  assert.equal(popFreeIndex(u32.top, u32.links), n - 1);
});

test('u32 Treiber pop/push/batch at 500000 (the 32-bit entity ceiling)', () => {
  const n = 500000;
  const { top, links } = makeListU32(n);
  resetFreeList(top, links, n);
  const batch = new Int32Array(5);
  assert.equal(popFreeIndices(top, links, 5, batch), 5);
  assert.deepEqual(Array.from(batch), [499999, 499998, 499997, 499996, 499995]);
  for (let i = 4; i >= 0; i--) pushFreeIndex(top, links, batch[i]);
  assert.equal(popFreeIndex(top, links), 499999);
});

test('startIndex offsets pops and pushes (entity pools)', () => {
  const { top, links } = makeList(4);
  resetFreeList(top, links, 4);

  const startIndex = 100;
  const got = popFreeIndex(top, links, startIndex);
  assert.equal(got, 103);

  pushFreeIndex(top, links, got, startIndex);
  assert.equal(popFreeIndex(top, links, startIndex), 103);
});

// ---------------------------------------------------------------------------
// Multi-threaded stress: N workers hammer pop/push on a tiny pool.
// Regression test for the old counter+array free list, where a pop's payload
// read raced a concurrent push's payload write: indices were handed out twice
// (two live entities on one slot) and others leaked. The `owned` flags array
// detects double-handouts via CAS; chain integrity is verified at the end.
// ---------------------------------------------------------------------------

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');

(async () => {
  const { moduleUrl, topBuf, linksBuf, ownedBuf, iterations } = workerData;
  const { popFreeIndex, pushFreeIndex } = await import(moduleUrl);

  const top = new Int32Array(topBuf);
  const links = new Uint16Array(linksBuf);
  const owned = new Uint8Array(ownedBuf);

  let doubleHandouts = 0;
  let pops = 0;

  for (let iter = 0; iter < iterations; iter++) {
    const idx = popFreeIndex(top, links);
    if (idx < 0) continue; // exhausted - fine under contention

    pops++;
    // Claim the slot; if someone else already holds it, the free list
    // handed the same index to two threads (the race we fixed).
    if (Atomics.compareExchange(owned, idx, 0, 1) !== 0) {
      doubleHandouts++;
      continue; // do not push back a corrupted slot twice
    }

    // Tiny variable hold time to vary interleavings
    if ((iter & 7) === 0) {
      for (let spin = 0; spin < (iter & 63); spin++);
    }

    Atomics.store(owned, idx, 0);
    pushFreeIndex(top, links, idx);
  }

  parentPort.postMessage({ doubleHandouts, pops });
})().catch((err) => {
  parentPort.postMessage({ error: String(err && err.stack ? err.stack : err) });
});
`;

async function runStress({ capacity, workers, iterations }) {
  const topBuf = new SharedArrayBuffer(8);
  const linksBuf = new SharedArrayBuffer(capacity * 2);
  const ownedBuf = new SharedArrayBuffer(capacity);

  resetFreeList(new Int32Array(topBuf), new Uint16Array(linksBuf), capacity);

  const moduleUrl = new URL('../helpers/freeList.mjs', import.meta.url).href;

  const results = await Promise.all(
    Array.from({ length: workers }, () => {
      return new Promise((resolve, reject) => {
        const worker = new Worker(WORKER_SOURCE, {
          eval: true,
          workerData: { moduleUrl, topBuf, linksBuf, ownedBuf, iterations },
        });
        worker.once('message', (msg) => {
          worker.terminate();
          if (msg.error) reject(new Error(msg.error));
          else resolve(msg);
        });
        worker.once('error', reject);
      });
    })
  );

  const top = new Int32Array(topBuf);
  const links = new Uint16Array(linksBuf);
  const owned = new Uint8Array(ownedBuf);

  // Walk the final chain: must contain every index exactly once, no cycles.
  const seen = new Set();
  let cursor = top[0] & 0xffff;
  while (cursor !== 0) {
    const idx = cursor - 1;
    assert.ok(!seen.has(idx), `free list chain contains index ${idx} twice (corruption)`);
    seen.add(idx);
    cursor = links[idx];
  }

  return { results, top, owned, chainSize: seen.size };
}

test('MPMC stress: no double-handouts, no lost indices (ample capacity)', async () => {
  const capacity = 64;
  const { results, top, owned, chainSize } = await runStress({
    capacity,
    workers: 4,
    iterations: 50000,
  });

  let totalPops = 0;
  for (const r of results) {
    assert.equal(r.doubleHandouts, 0, 'same index handed to two threads concurrently');
    totalPops += r.pops;
  }
  assert.ok(totalPops > 0, 'stress did no work');
  assert.deepEqual(Array.from(owned), new Array(capacity).fill(0));
  assert.equal(chainSize, capacity, `free list lost ${capacity - chainSize} indices`);
  assert.equal(getFreeListCount(top), capacity);
});

test('MPMC stress: exhaustion churn (more threads than slots)', async () => {
  // Tiny pool forces constant empty-pops interleaved with pushes - the old
  // implementation corrupted its counter (negative top) in exactly this case.
  const capacity = 2;
  const { results, top, owned, chainSize } = await runStress({
    capacity,
    workers: 4,
    iterations: 50000,
  });

  for (const r of results) {
    assert.equal(r.doubleHandouts, 0, 'same index handed to two threads concurrently');
  }
  assert.deepEqual(Array.from(owned), [0, 0]);
  assert.equal(chainSize, capacity, `free list lost ${capacity - chainSize} indices`);
  assert.equal(getFreeListCount(top), capacity);
});

test('the u16 head stays a Smi through full tag wraps (E-87)', () => {
  // Chrome runs Atomics as builtins: a head outside [-2^30, 2^30) came back as a heap number from
  // every load and exchange. 140 000 pops and pushes wrap the 15-bit tag four times.
  const { top, links } = makeList(4);
  resetFreeList(top, links, 4);
  const tags = new Set();
  const check = () => {
    const head = top[0];
    assert.ok(head >= -(2 ** 30) && head < 2 ** 30, `head ${head} is not a Smi`);
    assert.equal((head >> 30) & 1, (head >>> 31) & 1, 'bit 31 copies bit 30');
    tags.add((head >>> 16) & 0x7fff);
  };
  for (let k = 0; k < 70000; k++) {
    const i = popFreeIndex(top, links);
    assert.ok(i >= 0 && i < 4);
    check();
    pushFreeIndex(top, links, i);
    check();
  }
  assert.equal(tags.size, 32768, 'every 15-bit tag is used');
  assert.equal(getFreeListCount(top), 4);
  const seen = new Set([popFreeIndex(top, links), popFreeIndex(top, links), popFreeIndex(top, links), popFreeIndex(top, links)]);
  assert.equal(seen.size, 4);
  assert.equal(popFreeIndex(top, links), -1);
});

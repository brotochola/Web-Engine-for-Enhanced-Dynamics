import test from 'node:test';
import assert from 'node:assert/strict';

import { listLive, wordsOf } from '../../src/util/liveList.js';

// E-726: the scan that lists who is alive (src/util/liveList.js), four slots a step, against its definition: the ids of a
// stretch of slots whose byte has the value, going up, after those the list has, and nothing written past its room.

function numbers(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A column as a pool leaves it: runs of one value, stretches of any, and bytes next to the value looked for. */
function column(rng, n, value) {
  const bytes = new Uint8Array(new SharedArrayBuffer(64 + ((n + 3) & ~3)), 64, n);
  const others = [0, 1, 2, 3, value, value, value ^ 0x80, value + 1, value - 1, 255];
  for (let i = 0; i < n;) {
    const run = 1 + Math.floor(rng() * (rng() < 0.3 ? 40 : 3));
    const v = others[Math.floor(rng() * others.length)];
    for (let k = 0; k < run && i < n; k++) bytes[i++] = v;
  }
  return bytes;
}

for (const Ids of [Uint16Array, Uint32Array]) {
  test(`the ids whose byte is the value, going up (${Ids.name})`, () => {
    const rng = numbers(0x726);
    const NOTHING = 0xffff;
    for (let round = 0; round < 3000; round++) {
      const n = 1 + Math.floor(rng() * 130);
      const value = 1 + Math.floor(rng() * 8);
      const bytes = column(rng, n, value);
      const from = Math.floor(rng() * n);
      const to = from + Math.floor(rng() * (n - from + 1));
      const want = [];
      for (let i = from; i < to; i++) if (bytes[i] === value) want.push(i);
      const had = round % 3;
      const memory = new Ids(1 + had + (to - from) + 2).fill(NOTHING);
      const ids = memory.subarray(0, 1 + had + (to - from));
      const count = listLive(bytes, wordsOf(bytes), value, from, to, ids, had);
      assert.equal(count, had + want.length);
      assert.deepEqual([...ids.subarray(0, 1 + had)], new Array(1 + had).fill(NOTHING), 'what it had, as it was');
      assert.deepEqual([...ids.subarray(1 + had, 1 + count)], want, `${from}..${to} of ${n}, value ${value}`);
      assert.deepEqual([...memory.subarray(ids.length)], [NOTHING, NOTHING], 'nothing past its room');
    }
  });
}

test('a pool all alive, one empty, one with a free slot every so often', () => {
  const n = 4099;
  const bytes = new Uint8Array(new SharedArrayBuffer((n + 3) & ~3), 0, n).fill(1);
  const ids = new Uint32Array(1 + n);
  assert.equal(listLive(bytes, wordsOf(bytes), 1, 0, n, ids, 0), n);
  assert.ok(ids.subarray(1).every((id, k) => id === k));
  for (let i = 0; i < n; i += 97) bytes[i] = 0;
  assert.equal(listLive(bytes, wordsOf(bytes), 1, 3, n, ids, 0), n - 3 - Math.floor((n - 1) / 97));
  bytes.fill(0);
  assert.equal(listLive(bytes, wordsOf(bytes), 1, 0, n, ids, 0), 0);
});

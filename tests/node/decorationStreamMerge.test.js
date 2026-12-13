// E-203: the decorations put into a frame's keyed instance stream (src/render/decorationStreamMerge.js) land where one
// stable sort of every row by its float32 key would put them, the entities first at an equal key (they are collected
// first); an unsorted stream gets them at its end; the cap leaves out the last ones; G-buffer words move with their rows,
// a decoration's are its owner's, and the bands are counted again as the keyed pack counts them.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decorationPlaces, placeOpaqueRows, writeMergedGbuf, writeMergedStream,
} from '../../src/render/decorationStreamMerge.js';
import { DECO_ROW_MARK } from '../../src/render/decorationGpuSway.js';
import { GBUF_FOOT_NONE, GBUF_MAX_BANDS } from '../../src/render/gbufWord.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const KEY_BASE = 5000;
const ENTITIES = 5000;

/**
 * The merge as the batch runs it (places, then the stream and the words written apart), written back over `rows`,
 * `slots` and gbuf.words (room for the merged stream), at most `cap` instances. Returns the count.
 */
function mergeDecorationStream(rows, slots, n, sortKey, decoSlots, decoKeys, m, keyBase, cap, sorted, gbuf) {
  if (m > cap - n) m = cap - n > 0 ? cap - n : 0;
  const places = new Int32Array(n).fill(-1);
  decorationPlaces(rows, n, sortKey, decoKeys, m, sorted, places);
  const outRows = new Uint32Array(n + m);
  const outSlots = new Float32Array(n + m);
  const total = writeMergedStream(rows, slots, n, decoSlots, m, places, keyBase, outRows, outSlots);
  if (gbuf !== null) {
    const out = new Float32Array(total * 3);
    writeMergedGbuf(n, decoSlots, m, places, outRows, { ...gbuf, out });
    gbuf.words.set(out);
  }
  rows.set(outRows);
  slots.set(outSlots);
  return total;
}

/** A stream of n entity rows in painter order (a stable sort of their keys), piece layers among them. */
function makeStream(rnd, n, cap, keys) {
  const order = [];
  for (let r = 0; r < n; r++) order.push(r);
  order.sort((a, b) => keys[a] - keys[b] || a - b);
  const rows = new Uint32Array(cap);
  const slots = new Float32Array(cap);
  for (let k = 0; k < n; k++) {
    const r = order[k];
    rows[k] = (r | ((rnd() < 0.1 ? 1 + Math.floor(rnd() * 3) : 0) << 24)) >>> 0;
    slots[k] = r + 0.0;
  }
  return { rows, slots };
}

/** What one stable sort of the entities (first) and the decorations by key gives. */
function expected(rows, slots, n, sortKey, decoSlots, decoKeys, m, sorted) {
  const all = [];
  for (let k = 0; k < n; k++) all.push({ key: sortKey[rows[k] & 0xffffff], row: rows[k], slot: slots[k], at: k });
  for (let j = 0; j < m; j++) {
    all.push({ key: decoKeys[j], row: (DECO_ROW_MARK | decoSlots[j]) >>> 0, slot: KEY_BASE + decoSlots[j], at: n + j });
  }
  if (sorted) all.sort((a, b) => a.key - b.key || a.at - b.at);
  return all;
}

function randomCase(rnd, n, m) {
  const sortKey = new Float32Array(n);
  for (let r = 0; r < n; r++) sortKey[r] = Math.fround(Math.floor(rnd() * 200) * 128 + Math.floor(rnd() * 3));
  const dk = [];
  for (let j = 0; j < m; j++) dk.push({ slot: Math.floor(rnd() * 4000), key: Math.floor(rnd() * 200) * 128 + Math.floor(rnd() * 3) });
  dk.sort((a, b) => a.key - b.key || a.slot - b.slot);
  const decoSlots = new Uint32Array(m);
  const decoKeys = new Float32Array(m);
  dk.forEach((d, j) => {
    decoSlots[j] = d.slot;
    decoKeys[j] = d.key;
  });
  return { sortKey, decoSlots, decoKeys };
}

test('decorations merge into the stream where one stable sort puts them, entities first at a tie', () => {
  const rnd = mulberry32(203);
  for (let round = 0; round < 200; round++) {
    const n = Math.floor(rnd() * 300);
    const m = Math.floor(rnd() * 300);
    const { sortKey, decoSlots, decoKeys } = randomCase(rnd, n, m);
    const { rows, slots } = makeStream(rnd, n, n + m, sortKey);
    const sorted = rnd() < 0.8;
    const want = expected(rows, slots, n, sortKey, decoSlots, decoKeys, m, sorted);
    const got = mergeDecorationStream(rows, slots, n, sortKey, decoSlots, decoKeys, m, KEY_BASE, n + m, sorted, null);
    assert.equal(got, n + m);
    for (let k = 0; k < got; k++) {
      assert.equal(rows[k], want[k].row, `round ${round} row at ${k}`);
      assert.equal(slots[k], want[k].slot, `round ${round} slot at ${k}`);
    }
  }
});

test('the cap leaves out the last decorations', () => {
  const rnd = mulberry32(7);
  const n = 50;
  const m = 80;
  const cap = 100;
  const { sortKey, decoSlots, decoKeys } = randomCase(rnd, n, m);
  const { rows, slots } = makeStream(rnd, n, cap, sortKey);
  const want = expected(rows, slots, n, sortKey, decoSlots, decoKeys, cap - n, true);
  assert.equal(mergeDecorationStream(rows, slots, n, sortKey, decoSlots, decoKeys, m, KEY_BASE, cap, true, null), cap);
  for (let k = 0; k < cap; k++) assert.equal(rows[k], want[k].row);
  const full = makeStream(rnd, n, n, sortKey);
  assert.equal(mergeDecorationStream(full.rows, full.slots, n, sortKey, decoSlots, decoKeys, m, KEY_BASE, n, true, null), n);
});

test('G-buffer words move with their rows, a decoration takes its owner\'s, bands counted as the pack does', () => {
  const rnd = mulberry32(11);
  for (let round = 0; round < 100; round++) {
    const n = 1 + Math.floor(rnd() * 200);
    const m = 1 + Math.floor(rnd() * 200);
    const { sortKey, decoSlots, decoKeys } = randomCase(rnd, n, m);
    const { rows, slots } = makeStream(rnd, n, n + m, sortKey);
    // Queue row r's key: an entity (with the pack's flag bits now and then), or none.
    const key = new Uint32Array(n);
    for (let r = 0; r < n; r++) {
      key[r] = rnd() < 0.1 ? 0xffffffff : ((Math.floor(rnd() * ENTITIES)) | (rnd() < 0.3 ? 0x80000000 : 0)) >>> 0;
    }
    const zIndex = new Int16Array(ENTITIES);
    const withBands = rnd() < 0.6;
    if (withBands) for (let e = 0; e < ENTITIES; e++) zIndex[e] = rnd() < 0.2 ? Math.floor(rnd() * 4) - 2 : 0;
    const owner = new Uint32Array(4000);
    for (let s = 0; s < owner.length; s++) owner[s] = rnd() < 0.3 ? 1 + Math.floor(rnd() * 200000) : 0;
    const words = new Float32Array((n + m) * 3);
    for (let k = 0; k < n; k++) {
      words[k * 3] = 1 + k;
      words[k * 3 + 1] = Math.floor(rnd() * 3) * 256 + (k % GBUF_MAX_BANDS);
      words[k * 3 + 2] = -k;
    }
    const sorted = rnd() < 0.8;
    const want = expected(rows, slots, n, sortKey, decoSlots, decoKeys, m, sorted);
    const before = words.slice();
    const gbuf = { words, owner, entities: ENTITIES, zIndex: withBands ? zIndex : new Int16Array(0), key };
    const got = mergeDecorationStream(rows, slots, n, sortKey, decoSlots, decoKeys, m, KEY_BASE, n + m, sorted, gbuf);
    assert.equal(got, n + m);
    let band = 0;
    let lastZ = -32769;
    for (let k = 0; k < got; k++) {
      const w = want[k];
      assert.equal(rows[k], w.row);
      const deco = w.at >= n;
      let word;
      let high;
      let foot;
      let z = 0;
      if (deco) {
        const o = owner[w.row & 0xffffff];
        word = o !== 0 && o <= ENTITIES ? (o - 1) % 65535 + 1 : 0;
        high = o !== 0 && o <= ENTITIES ? Math.floor((o - 1) / 65535) : 0;
        foot = GBUF_FOOT_NONE;
      } else {
        word = before[w.at * 3];
        high = Math.floor(before[w.at * 3 + 1] / 256);
        foot = before[w.at * 3 + 2];
        const raw = key[w.row & 0xffffff];
        const e = (raw & ~0xc0000000) >>> 0;
        if (raw !== 0xffffffff && e < ENTITIES) z = zIndex[e];
      }
      let b = Math.floor(before[w.at * 3 + 1]) % 256;
      if (withBands) {
        if (z !== lastZ) {
          if (lastZ !== -32769 && band < GBUF_MAX_BANDS - 1) band++;
          lastZ = z;
        }
        b = band;
      } else if (deco) {
        b = 0;
      }
      assert.equal(words[k * 3], word, `round ${round} word at ${k}`);
      assert.equal(words[k * 3 + 1], b + high * 256, `round ${round} band at ${k}`);
      assert.equal(words[k * 3 + 2], foot, `round ${round} foot at ${k}`);
    }
  }
});

test('places say whether they moved; the opaque rows take their place in the merged stream', () => {
  const sortKey = new Float32Array([10, 20, 30]);
  const rows = new Uint32Array([0, 1, 2]);
  const decoKeys = new Float32Array([5, 20, 25, 40]);
  const places = new Int32Array(3);
  assert.equal(decorationPlaces(rows, 3, sortKey, decoKeys, 4, true, places), true);
  assert.deepEqual([...places], [1, 1, 3]);
  assert.equal(decorationPlaces(rows, 3, sortKey, decoKeys, 4, true, places), false);
  sortKey[1] = 21;
  assert.equal(decorationPlaces(rows, 3, sortKey, decoKeys, 4, true, places), true);
  assert.deepEqual([...places], [1, 2, 3]);
  assert.equal(decorationPlaces(rows, 3, sortKey, decoKeys, 4, false, places), true);
  assert.deepEqual([...places], [0, 0, 0]);
  // Rows of three floats, the instance number last: pack rows 0 and 2 at 1 + 0 and 3 + 2.
  const opaque = new Float32Array([7, 8, 2, 7, 8, 0]);
  placeOpaqueRows(opaque, 2, 3, 2, new Int32Array([1, 2, 3]));
  assert.deepEqual([...opaque], [7, 8, 5, 7, 8, 1]);
});

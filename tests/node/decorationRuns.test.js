// DX-GPUDECO (src/render/decorationRuns.js): the attached decorations' runs, kept from marks. Through a random game of
// files (a slot attached, moved to another parent, its rel changed, detached) each entity's run holds exactly its slots
// in (rel, slot) order; the parents sort by their float32 keys as one stable sort does; a frame's runs laid end to end
// and put in place give one stable sort of the laid-out list by key (the cap keeps the first laid out); and the merge
// with the world's list gives one stable merge, an attached one first at an equal key, at most the cap.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DecorationRuns, expandRuns, mergeDecorationLists, parentSortScratch, sortParents,
} from '../../src/render/decorationRuns.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

const NONE = -1;

/** Entity e's run as a list of slots, walked from its head, checked against prev and tail as it goes. */
function walk(runs, e) {
  const out = [];
  let p = NONE;
  for (let s = runs.head[e]; s !== NONE; s = runs.next[s]) {
    assert.equal(runs.prev[s], p, `slot ${s}'s prev`);
    assert.equal(runs.parentOf[s], e, `slot ${s}'s parent`);
    out.push(s);
    p = s;
  }
  assert.equal(runs.tail[e], p, `entity ${e}'s tail`);
  return out;
}

test('a run holds its parent\'s slots in (rel, slot) order through a random game of files', () => {
  const SLOTS = 300;
  const ENTITIES = 12;
  const runs = new DecorationRuns(SLOTS, ENTITIES);
  const parent = new Int32Array(SLOTS).fill(NONE);
  const rel = new Float64Array(SLOTS);
  const rnd = mulberry32(0x6dec);
  for (let step = 0; step < 6000; step++) {
    const s = Math.floor(rnd() * SLOTS);
    const r = rnd();
    let p = parent[s];
    let v = rel[s];
    if (r < 0.15) p = NONE;
    else if (r < 0.55) p = Math.floor(rnd() * ENTITIES);
    if (r >= 0.4) v = (Math.floor(rnd() * 5) - 2) * 128 + Math.floor(rnd() * 5) - 2;
    const moved = p !== parent[s] || (p !== NONE && v !== rel[s]);
    assert.equal(runs.file(s, p, v), moved, `step ${step}`);
    parent[s] = p;
    if (p !== NONE) rel[s] = v;
    if (step % 500 !== 0) continue;
    let count = 0;
    for (let e = 0; e < ENTITIES; e++) {
      const want = [];
      for (let i = 0; i < SLOTS; i++) if (parent[i] === e) want.push(i);
      want.sort((a, b) => rel[a] - rel[b] || a - b);
      assert.deepEqual(walk(runs, e), want, `entity ${e} at step ${step}`);
      count += want.length;
    }
    assert.equal(runs.count, count);
  }
  runs.clear();
  assert.equal(runs.count, 0);
  for (let e = 0; e < ENTITIES; e++) assert.deepEqual(walk(runs, e), []);
  assert.equal(runs.file(0, 3, 5), true);
  assert.deepEqual(walk(runs, 3), [0]);
});

// The places each run's slots hold in it (the attach texels' RUN words, pixel depth's painter step for an entity's attached
// decorations): after each takeRanks every attached slot's word is its index in its run | the run's length << 16, and only
// the runs that changed since the last call are walked.
test('takeRanks gives each slot of a changed run its index and the run\'s length; an unchanged run is not walked', () => {
  const SLOTS = 200;
  const ENTITIES = 10;
  const runs = new DecorationRuns(SLOTS, ENTITIES);
  const words = new Uint32Array(SLOTS);
  const parent = new Int32Array(SLOTS).fill(NONE);
  let writes = 0;
  const write = (slot, word) => { words[slot] = word; writes++; };
  const rnd = mulberry32(0x7a11);
  for (let step = 0; step < 4000; step++) {
    const slot = Math.floor(rnd() * SLOTS);
    const p = rnd() < 0.2 ? NONE : Math.floor(rnd() * ENTITIES);
    // A slot that leaves every run has its texel cleared with its row (decorationCopy.js _clearAttach).
    if (p === NONE) words[slot] = 0;
    runs.file(slot, p, Math.floor(rnd() * 4) * 128 + Math.floor(rnd() * 3));
    parent[slot] = p;
    if (step % 50 !== 0) continue;
    runs.takeRanks(write, 16);
    for (let e = 0; e < ENTITIES; e++) {
      const run = walk(runs, e);
      run.forEach((member, index) => assert.equal(words[member], (index | (run.length << 16)) >>> 0, `entity ${e}'s slot ${member} at step ${step}`));
    }
    for (let i = 0; i < SLOTS; i++) if (parent[i] === NONE) assert.equal(words[i], 0, `slot ${i} in no run`);
  }
  // Nothing filed since the last call: no run walked.
  runs.takeRanks(write, 16);
  writes = 0;
  assert.equal(runs.takeRanks(write, 16), 0);
  assert.equal(writes, 0);
  // One slot moved from one parent to another: both runs walked, no other.
  const moved = walk(runs, 2)[0];
  runs.file(moved, 7, 999);
  assert.equal(runs.takeRanks(write, 16), 2);
  assert.equal(writes, walk(runs, 2).length + walk(runs, 7).length);
  // clear() forgets what was owed: the runs are filed again from their rows, and owed then.
  runs.file(0, 4, 1);
  runs.clear();
  assert.equal(runs.takeRanks(write, 16), 0);
});

test('parents sort by their float32 keys as one stable sort does', () => {
  const rnd = mulberry32(0x50a7);
  const CAP = 600;
  const scratch = parentSortScratch(CAP);
  const order = new Int32Array(CAP);
  const keys = new Float32Array(CAP);
  const bits = new Uint32Array(keys.buffer);
  for (let round = 0; round < 60; round++) {
    const n = Math.floor(rnd() * CAP);
    const spread = round % 3 === 0 ? 4 : 1e6;
    for (let i = 0; i < n; i++) {
      // Negative keys (a zIndex below 0), repeated ones (two parents on one line), fractions.
      keys[i] = Math.floor((rnd() - 0.3) * spread) * 128 + (rnd() < 0.2 ? 0.5 : 0);
    }
    if (round === 1) for (let i = 0; i < n; i++) keys[i] = 7;
    sortParents(bits, n, order, scratch);
    const want = [];
    for (let i = 0; i < n; i++) want.push(i);
    want.sort((a, b) => keys[a] - keys[b] || a - b);
    assert.deepEqual([...order.subarray(0, n)], want, `round ${round}`);
  }
});

/** A random set of runs over `entities` parents and the list pre-render would hand: some parents, keys. */
function randomFrame(rnd, slots, entities, listed) {
  const runs = new DecorationRuns(slots, entities);
  const mask = new Uint32Array(slots);
  for (let s = 0; s < slots; s++) {
    mask[s] = rnd() < 0.8 ? 1 : 2;
    if (rnd() < 0.7) runs.file(s, Math.floor(rnd() * entities), (Math.floor(rnd() * 3) - 1) * 128 + Math.floor(rnd() * 5) - 2);
  }
  const entity = new Int32Array(listed);
  const keys = new Float32Array(listed);
  const used = new Set();
  for (let k = 0; k < listed; k++) {
    let e;
    do e = Math.floor(rnd() * entities); while (used.has(e));
    used.add(e);
    entity[k] = e;
    keys[k] = Math.floor(rnd() * 40) * 128 + (rnd() < 0.3 ? 0 : Math.floor(rnd() * 3) * 256);
  }
  const order = new Int32Array(listed);
  sortParents(new Uint32Array(keys.buffer), listed, order, parentSortScratch(listed));
  return { runs, mask, entity, keys, order };
}

test('runs laid end to end and put in place give one stable sort of the laid-out list; the cap keeps the first', () => {
  const rnd = mulberry32(0xe4a9);
  for (let round = 0; round < 80; round++) {
    const slots = 1 + Math.floor(rnd() * 400);
    const entities = 2 + Math.floor(rnd() * 60);
    const listed = 1 + Math.floor(rnd() * (entities - 1));
    const { runs, mask, entity, keys, order } = randomFrame(rnd, slots, entities, listed);
    const bit = round % 2 === 0 ? 1 : 2;
    const laid = [];
    for (let k = 0; k < listed; k++) {
      const p = order[k];
      for (let s = runs.head[entity[p]]; s !== NONE; s = runs.next[s]) {
        if ((mask[s] & bit) !== 0) laid.push({ s, key: Math.fround(keys[p] + runs.rel[s]), at: laid.length });
      }
    }
    const cap = round % 4 === 3 ? Math.floor(laid.length / 2) : slots;
    const want = laid.slice(0, cap).sort((a, b) => a.key - b.key || a.at - b.at);
    const outSlots = new Uint32Array(slots);
    const outKeys = new Float32Array(slots);
    const n = expandRuns(runs, mask, bit, entity, keys, order, listed, outSlots, outKeys, cap);
    assert.equal(n, want.length, `round ${round}`);
    for (let j = 0; j < n; j++) {
      assert.equal(outSlots[j], want[j].s, `round ${round} slot at ${j}`);
      assert.equal(outKeys[j], want[j].key, `round ${round} key at ${j}`);
    }
  }
});

test('many parents on few pixel rows, their decorations at spread rels: the whole-list sort gives the insertion pass\'s order', () => {
  // A crowd on a handful of rows (one key a row), 4 to 12 decorations each at innerZ -8..8: the laid-out list is far
  // from sorted, the insertion pass passes its budget and expandRuns sorts the whole list. A key of -0 (a parent at
  // y -0.3) is kept as it was, and sorts as 0. Each round is checked against one stable sort of the laid-out list.
  const rnd = mulberry32(0x5017);
  for (let round = 0; round < 12; round++) {
    const parents = 150 + Math.floor(rnd() * 300);
    const rows = 1 + Math.floor(rnd() * 4);
    const runs = new DecorationRuns(parents * 12, parents);
    const mask = new Uint32Array(parents * 12).fill(1);
    let slot = 0;
    for (let e = 0; e < parents; e++) {
      const many = 4 + Math.floor(rnd() * 9);
      for (let d = 0; d < many; d++) runs.file(slot++, e, Math.floor(rnd() * 17) - 8);
    }
    const entity = new Int32Array(parents);
    const keys = new Float32Array(parents);
    for (let k = 0; k < parents; k++) {
      entity[k] = k;
      const row = Math.floor(rnd() * rows);
      keys[k] = row === 0 && round % 3 === 0 ? -0 : row * 128;
    }
    const order = new Int32Array(parents);
    sortParents(new Uint32Array(keys.buffer), parents, order, parentSortScratch(parents));
    const laid = [];
    for (let k = 0; k < parents; k++) {
      const p = order[k];
      for (let s = runs.head[entity[p]]; s !== NONE; s = runs.next[s]) {
        laid.push({ s, key: Math.fround(keys[p] + runs.rel[s]), at: laid.length });
      }
    }
    const want = laid.slice().sort((a, b) => a.key - b.key || a.at - b.at);
    const outSlots = new Uint32Array(slot);
    const outKeys = new Float32Array(slot);
    const n = expandRuns(runs, mask, 1, entity, keys, order, parents, outSlots, outKeys, slot);
    assert.ok(runs.wholeOrder.length >= n, 'the insertion pass passed its budget: the whole list was sorted');
    assert.equal(n, want.length, `round ${round}`);
    for (let j = 0; j < n; j++) {
      assert.equal(outSlots[j], want[j].s, `round ${round} slot at ${j}`);
      assert.ok(Object.is(outKeys[j], want[j].key), `round ${round} key at ${j}: ${outKeys[j]} for ${want[j].key}`);
    }
  }
});

test('a crowd on one row at the list\'s start, the rest on rows of their own: the insertion pass sorts it in place', () => {
  // 12 parents of 8 on one key (2 058 moves, past 12 a decoration for the 96 passed) and 2 000 parents after it, one key
  // each: the pass spends ahead of its share up to MOVES_AHEAD and never sorts the whole list.
  const crowd = 12;
  const parents = crowd + 2000;
  const runs = new DecorationRuns(parents * 8, parents);
  const mask = new Uint32Array(parents * 8).fill(1);
  const rnd = mulberry32(0x61a7);
  let slot = 0;
  for (let e = 0; e < parents; e++) {
    for (let d = 0; d < 8; d++) runs.file(slot++, e, e < crowd ? Math.floor(rnd() * 17) - 8 : d);
  }
  const entity = new Int32Array(parents);
  const keys = new Float32Array(parents);
  for (let k = 0; k < parents; k++) {
    entity[k] = k;
    keys[k] = k < crowd ? 0 : (k - crowd + 1) * 128;
  }
  const order = new Int32Array(parents);
  sortParents(new Uint32Array(keys.buffer), parents, order, parentSortScratch(parents));
  const outSlots = new Uint32Array(slot);
  const outKeys = new Float32Array(slot);
  const n = expandRuns(runs, mask, 1, entity, keys, order, parents, outSlots, outKeys, slot);
  assert.equal(n, slot);
  assert.equal(runs.wholeOrder.length, 0, 'the insertion pass kept within its share and its moves ahead');
  for (let j = 1; j < n; j++) assert.ok(outKeys[j - 1] <= outKeys[j], `sorted at ${j}`);
});

test('the merge with the world\'s list is one stable merge, an attached one first at an equal key, at most the cap', () => {
  const rnd = mulberry32(0x3e6e);
  for (let round = 0; round < 200; round++) {
    const cap = 1 + Math.floor(rnd() * 300);
    const w = Math.floor(rnd() * (cap + 1));
    const a = Math.floor(rnd() * 200);
    const range = round % 5 === 0 ? 3 : 60;
    const slotsBuf = new Uint32Array(2 * cap);
    const keysBuf = new Float32Array(2 * cap);
    const worldKeys = [];
    for (let i = 0; i < w; i++) worldKeys.push(Math.floor(rnd() * range));
    worldKeys.sort((x, y) => x - y);
    for (let i = 0; i < w; i++) {
      slotsBuf[i] = 1000 + i;
      keysBuf[i] = worldKeys[i];
    }
    const att = new Uint32Array(a);
    const attKeys = new Float32Array(a);
    const ak = [];
    for (let j = 0; j < a; j++) ak.push(Math.floor(rnd() * range));
    ak.sort((x, y) => x - y);
    for (let j = 0; j < a; j++) {
      att[j] = j;
      attKeys[j] = ak[j];
    }
    const all = [];
    for (let j = 0; j < a; j++) all.push({ s: j, key: ak[j], tie: 0, at: j });
    for (let i = 0; i < w; i++) all.push({ s: 1000 + i, key: worldKeys[i], tie: 1, at: i });
    all.sort((x, y) => x.key - y.key || x.tie - y.tie || x.at - y.at);
    const want = all.slice(0, cap);
    const n = mergeDecorationLists(slotsBuf, keysBuf, cap, w, att, attKeys, a);
    assert.equal(n, want.length, `round ${round}`);
    for (let k = 0; k < n; k++) {
      assert.equal(slotsBuf[cap + k], want[k].s, `round ${round} slot at ${k}`);
      assert.equal(keysBuf[cap + k], want[k].key, `round ${round} key at ${k}`);
    }
  }
});

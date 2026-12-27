// E-203: the decorations put into a frame's keyed instance stream (src/render/decorationStreamMerge.js) land where one
// stable sort of every row by its float32 key would put them, the entities first at an equal key (they are collected
// first); an unsorted stream gets them at its end; the cap leaves out the last ones; G-buffer words move with their rows,
// a decoration's are its owner's, and the bands are counted again as the keyed pack counts them.
// DX-GPUDECO: the attached decorations too, laid out from their parents' runs (decorationGpuDraw.js): a frame's stream is
// today's queue order (attached rows sorted with the entities', the world's merged after them), a mark moves a slot in
// and out of the runs, a frame with nothing changed keeps its list, entityZones and the G-buffer words read them as they
// read their queue rows, each sprite-queue layer gets its own, and the parents' rows go into the copy with the frame the
// entities draw.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decorationPlaces, placeOpaqueRows, writeMergedGbuf, writeMergedStream,
} from '../../src/render/decorationStreamMerge.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationGpuDraw } from '../../src/render/decorationGpuDraw.js';
import {
  DECO_ATTACH, DECO_ATTACHED, DECO_COPY, DECO_COPY_HEAD, DECO_COPY_WORDS, DECO_HEAD, DECO_ROW_MARK, DECO_RUN_COUNT_SHIFT,
} from '../../src/render/decorationGpuSway.js';
import { GBUF_FOOT_NONE, GBUF_MAX_BANDS } from '../../src/render/gbufWord.js';
import { entityZones } from '../../src/render/placeMark.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { PARENT_POSE, PARENT_POSE_FLOATS } from '../../src/util/parentPoseList.js';
import { zSortBand } from '../../src/util/sortIndexByKey.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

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

// DX-GPUDECO: every decoration drawn from its copy, the attached ones laid out from their parents' runs
// (decorationGpuDraw.js) and merged with the world's into one list a layer's keyed frame merges into its stream.

const W = 4000;
const H = 3000;
const D = DecorationComponent;
/** The entities' layer and a custom sprite layer (their sprite-queue bits). */
const ENTITIES_LAYER = 0;
const CUSTOM_LAYER = 3;
const QUEUE_BITS = (1 << ENTITIES_LAYER) | (1 << CUSTOM_LAYER);
const Y_SORT = DECORATION_Y_SORT_SCALE;

/**
 * The copy's words DecorationGpuDraw reads (contract C1): each slot's FLAGS (DECO_ATTACHED) and attach texel (its parent +
 * 1), the frame's marks (`changed`), and the parents' rows written (writeParent: whether a word changed).
 */
class CopyRows {
  constructor(slots, entities) {
    this.slots = slots;
    const attachAt = Math.ceil(((slots + DECO_COPY_HEAD) * DECO_COPY_WORDS) / 4);
    this.u = new Uint32Array((attachAt + slots) * 4);
    this.u[DECO_HEAD.ATTACH_AT] = attachAt;
    this.changed = new Uint32Array(slots);
    this.changedCount = 0;
    this.parents = new Float32Array(entities * 8);
    this.parentWrites = 0;
    this.uploads = 0;
  }

  /** Slot s's row: attached to `parent`, or world-owned or empty (-1). */
  row(s, parent) {
    const at = (this.u[DECO_HEAD.ATTACH_AT] + s) * 4;
    this.u[(s + DECO_COPY_HEAD) * DECO_COPY_WORDS + DECO_COPY.FLAGS] = parent >= 0 ? DECO_ATTACHED : 0;
    this.u[at] = parent >= 0 ? parent + 1 : 0;
  }

  mark(list) {
    this.changed.set(list);
    this.changedCount = list.length;
  }

  writeParent(e, x, y, c, s, lift, foot, sx, sy) {
    const words = [x, y, c, s, lift, foot, sx, sy];
    let changed = false;
    for (let k = 0; k < 8; k++) {
      if (this.parents[e * 8 + k] !== Math.fround(words[k])) changed = true;
      this.parents[e * 8 + k] = words[k];
    }
    if (changed) this.parentWrites++;
    return changed;
  }

  /** Slot s's run word (DECO_ATTACH.RUN: its index in its parent's run and the run's length). */
  setRunWord(s, word) {
    this.u[(this.u[DECO_HEAD.ATTACH_AT] + s) * 4 + DECO_ATTACH.RUN] = word;
  }

  upload() {
    this.uploads++;
  }
}

/** A scene of `slots` decorations and `entities` entities, every column empty, its copy and the renderer's draw. */
function decoScene(slots, entities) {
  buildPoolScene({ decorations: slots, entities, maxAttached: 16, world: [W, H] });
  const copy = new CopyRows(slots, entities);
  const draw = new DecorationGpuDraw(copy, W, H, entities, QUEUE_BITS, ENTITIES_LAYER);
  return { copy, draw };
}

/** Slot s live: world-owned at (x, y), or attached to `parent` (its place the parent's: x and y do not order it). */
function spawn(copy, s, { x = 100, y = 100, parent = -1, innerZ = 0, sortOffsetY = 0, layerMask = 0 } = {}) {
  D.active[s] = 1;
  D.x[s] = x;
  D.y[s] = y;
  D.innerZ[s] = innerZ;
  D.sortOffsetY[s] = sortOffsetY;
  D.layerMask[s] = layerMask;
  D.owner[s] = parent >= 0 ? parent + 1 : 0;
  copy.row(s, parent);
}

/** Pre-render's parents' list (parentPoseList.js): each one's entity and key, the rest of its pose `x`. */
function parentList(capacity, parents) {
  const list = {
    capacity,
    count: new Int32Array([parents.length]),
    entity: new Int32Array(capacity),
    pose: new Float32Array(capacity * PARENT_POSE_FLOATS),
  };
  parents.forEach((p, k) => {
    list.entity[k] = p.e;
    const o = k * PARENT_POSE_FLOATS;
    list.pose[o + PARENT_POSE.KEY] = p.key;
    list.pose[o + PARENT_POSE.X] = p.x ?? 0;
    list.pose[o + PARENT_POSE.SCALE_X] = 1;
    list.pose[o + PARENT_POSE.SCALE_Y] = 1;
  });
  return list;
}

/**
 * Today's queue order: the entities' rows (`spriteKeys`, by entity; NaN: no sprite) and the attached decorations' rows
 * (collected after them, in slot order, each at its parent's key + sortOffsetY · 128 + innerZ in float32) in one stable
 * sort by key, then the world decorations (by key) merged after each row whose key is at most theirs. Labels: 'e3', 'd5'.
 */
function todayOrder(spriteKeys, parentKey, slots, layerBit) {
  const rows = [];
  spriteKeys.forEach((key, e) => {
    if (!Number.isNaN(key)) rows.push({ id: `e${e}`, key: Math.fround(key) });
  });
  const world = [];
  for (let s = 0; s < slots; s++) {
    if (D.active[s] === 0) continue;
    const m = D.layerMask[s] & QUEUE_BITS;
    if (((m === 0 ? 1 << ENTITIES_LAYER : m) & layerBit) === 0) continue;
    const p = D.owner[s] - 1;
    if (p >= 0) rows.push({ id: `d${s}`, key: Math.fround(parentKey.get(p) + D.sortOffsetY[s] * Y_SORT + D.innerZ[s]) });
    else world.push({ id: `d${s}`, key: Math.fround((D.y[s] + D.sortOffsetY[s]) * Y_SORT + D.innerZ[s]), s });
  }
  rows.sort((a, b) => a.key - b.key);
  world.sort((a, b) => a.key - b.key || a.s - b.s);
  const out = [];
  let i = 0;
  for (const w of world) {
    while (i < rows.length && rows[i].key <= w.key) out.push(rows[i++].id);
    out.push(w.id);
  }
  while (i < rows.length) out.push(rows[i++].id);
  return out;
}

/** This frame's stream as the keyed batch merges it: the entities' rows (queue row = entity) and `layer`'s list. */
function drawnOrder(spriteKeys, layer) {
  const sortKey = new Float32Array(spriteKeys.length);
  const order = [];
  spriteKeys.forEach((key, e) => {
    sortKey[e] = key;
    if (!Number.isNaN(key)) order.push(e);
  });
  order.sort((a, b) => sortKey[a] - sortKey[b] || a - b);
  const n = order.length;
  const m = layer.count;
  const rows = new Uint32Array(n + m);
  const slots = new Float32Array(n + m);
  order.forEach((e, k) => {
    rows[k] = e;
    slots[k] = e;
  });
  const total = mergeDecorationStream(rows, slots, n, sortKey, layer.gathered, layer.gatheredKeys, m, KEY_BASE, n + m,
    true, null);
  const out = [];
  for (let k = 0; k < total; k++) out.push(rows[k] >>> 24 === 0xff ? `d${rows[k] & 0xffffff}` : `e${rows[k]}`);
  return { out, rows, sortKey, total };
}

/** The parents taken (null: the last ones kept) and layer `id` gathered over the whole world. */
function frame(draw, list, id = ENTITIES_LAYER) {
  if (list !== null) draw.takeParents(list);
  const layer = draw.layer(id);
  layer.gather(-1, -1, W + 1, H + 1, 256);
  return layer;
}

test('a frame\'s order is today\'s queue order: innerZ -1, 0 and 2, sortOffsetY, two parents on one key', () => {
  const { copy, draw } = decoScene(16, 6);
  // Entities 0 and 1 on one line (two parents on one key), 2 lower down, 3 an anchor without a sprite (its key its y's),
  // 4 and 5 sprites with no decoration, just above and just below the line.
  const spriteKeys = [100 * Y_SORT, 100 * Y_SORT, 200 * Y_SORT, NaN, 99 * Y_SORT, 100 * Y_SORT + 2];
  const parentKey = new Map([[0, 100 * Y_SORT], [1, 100 * Y_SORT], [2, 200 * Y_SORT], [3, 150 * Y_SORT]]);
  spawn(copy, 0, { parent: 0, innerZ: -1 });
  spawn(copy, 1, { parent: 0, innerZ: 0 });
  spawn(copy, 2, { parent: 0, innerZ: 2 });
  spawn(copy, 3, { parent: 1, innerZ: 0 });
  spawn(copy, 4, { parent: 1, innerZ: -1 });
  spawn(copy, 5, { parent: 1, sortOffsetY: 1 });
  spawn(copy, 6, { parent: 2, sortOffsetY: -0.5 });
  spawn(copy, 7, { parent: 3 });
  spawn(copy, 10, { y: 100 });
  spawn(copy, 11, { y: 100, innerZ: 2 });
  spawn(copy, 12, { y: 150, innerZ: -1 });
  draw.takeAll();
  const list = parentList(8, [...parentKey].map(([e, key]) => ({ e, key })));
  const layer = frame(draw, list);
  const want = todayOrder(spriteKeys, parentKey, 16, 1 << ENTITIES_LAYER);
  assert.deepEqual(want, ['e4', 'd0', 'd4', 'e0', 'e1', 'd1', 'd3', 'd10', 'e5', 'd2', 'd11', 'd5', 'd12', 'd7', 'd6', 'e2']);
  assert.deepEqual(drawnOrder(spriteKeys, layer).out, want);
});

test('random frames: the drawn order is today\'s queue order', () => {
  const rnd = mulberry32(0x6dec0);
  for (let round = 0; round < 40; round++) {
    const SLOTS = 200;
    const ENT = 30;
    const { copy, draw } = decoScene(SLOTS, ENT);
    const spriteKeys = [];
    const parentKey = new Map();
    for (let e = 0; e < ENT; e++) {
      const y = 50 + Math.floor(rnd() * 20) * 10;
      spriteKeys.push(rnd() < 0.15 ? NaN : y * Y_SORT);
      if (rnd() < 0.6) parentKey.set(e, Number.isNaN(spriteKeys[e]) ? y * Y_SORT : spriteKeys[e]);
    }
    // Today's order breaks a tie among attached ones by slot: slots go to the parents in the order the runs lay them
    // out (by key, then the list's order), so one stable sort of today's keys is what the runs give.
    const parents = [...parentKey].sort((a, b) => a[1] - b[1] || a[0] - b[0]).map(([e]) => e);
    let s = 0;
    for (const e of parents) {
      const k = Math.floor(rnd() * 6);
      for (let j = 0; j < k && s < SLOTS / 2; j++) {
        spawn(copy, s++, { parent: e, innerZ: Math.floor(rnd() * 5) - 2, sortOffsetY: [0, 0, 0.5, -0.5, 1, -3][Math.floor(rnd() * 6)] });
      }
    }
    // World ones, each on a line of its own (the chunks' order at a tie is theirs, not the queue's).
    const ys = new Set();
    for (let j = 0; j < 40; j++) {
      let y;
      do y = 40 + Math.floor(rnd() * 240) + 0.5; while (ys.has(y));
      ys.add(y);
      spawn(copy, SLOTS / 2 + j, { x: Math.floor(rnd() * W), y, innerZ: Math.floor(rnd() * 5) - 2 });
    }
    draw.takeAll();
    const list = parentList(ENT, [...parentKey].map(([e, key]) => ({ e, key })));
    const layer = frame(draw, list);
    const drawn = drawnOrder(spriteKeys, layer).out;
    assert.deepEqual(drawn, todayOrder(spriteKeys, parentKey, SLOTS, 1 << ENTITIES_LAYER), `round ${round}`);
    // Each attached slot's run word: its place among its parent's, in the order they are drawn, and how many there are.
    const runs = new Map();
    for (const id of drawn) {
      const slot = Number(id.slice(1));
      if (id[0] !== 'd' || D.owner[slot] === 0) continue;
      if (!runs.has(D.owner[slot])) runs.set(D.owner[slot], []);
      runs.get(D.owner[slot]).push(slot);
    }
    for (const run of runs.values()) {
      const words = run.map((slot) => copy.u[(copy.u[DECO_HEAD.ATTACH_AT] + slot) * 4 + DECO_ATTACH.RUN]);
      assert.deepEqual(words, run.map((_, k) => (k | (run.length << DECO_RUN_COUNT_SHIFT)) >>> 0), `round ${round}`);
    }
  }
});

test('marks file a slot in and out of the runs; a frame with nothing changed keeps its list', () => {
  const { copy, draw } = decoScene(8, 4);
  spawn(copy, 0, { parent: 1 });
  spawn(copy, 1, { parent: 1, innerZ: 2 });
  spawn(copy, 2, { y: 100 });
  draw.takeAll();
  const keys = [[1, 100 * Y_SORT]];
  const ids = (layer) => [...layer.gathered.subarray(0, layer.count)];
  let layer = frame(draw, parentList(4, keys.map(([e, key]) => ({ e, key }))));
  assert.deepEqual(ids(layer), [0, 2, 1]);
  // Nothing changed: the same list, its version kept (the batch keeps its merged stream).
  const version = layer.version;
  const parentsVersion = draw.parentsVersion;
  layer = frame(draw, parentList(4, [{ e: 1, key: 100 * Y_SORT, x: 50 }]));
  assert.equal(draw.parentsVersion, parentsVersion, 'a parent that moved along its line keeps the layout');
  assert.equal(layer.changed, false);
  assert.equal(layer.version, version);
  // innerZ -1: before its parent's key, so before the world one on the same line.
  D.innerZ[1] = -1;
  copy.mark([1]);
  draw.takeChanged();
  layer = frame(draw, null);
  assert.equal(layer.changed, true);
  assert.deepEqual(ids(layer), [1, 0, 2]);
  const place = (s) => copy.u[(copy.u[DECO_HEAD.ATTACH_AT] + s) * 4 + DECO_ATTACH.RUN];
  assert.deepEqual([place(1), place(0)], [0, 1].map((k) => (k | (2 << DECO_RUN_COUNT_SHIFT)) >>> 0), 'their places in the run went into the copy');
  // Put on another layer: out of this one's list, and back.
  for (const [mask, list] of [[QUEUE_BITS & ~(1 << ENTITIES_LAYER), [0, 2]], [0, [1, 0, 2]]]) {
    D.layerMask[1] = mask;
    copy.mark([1]);
    draw.takeChanged();
    assert.deepEqual(ids(frame(draw, null)), list, `on the layers ${mask}`);
  }
  // Detached: drawn from the chunks at its own line; attached: out of them, into its parent's run.
  spawn(copy, 1, { y: 90 });
  spawn(copy, 2, { parent: 1, innerZ: 1 });
  copy.mark([1, 2]);
  draw.takeChanged();
  layer = frame(draw, null);
  assert.deepEqual(ids(layer), [1, 0, 2]);
  assert.deepEqual([...layer.gatheredKeys.subarray(0, 3)], [90 * Y_SORT, 100 * Y_SORT, 100 * Y_SORT + 1]);
  // Despawned: its row emptied, gone from both.
  D.active[0] = 0;
  copy.row(0, -1);
  copy.mark([0]);
  draw.takeChanged();
  layer = frame(draw, null);
  assert.deepEqual(ids(layer), [1, 2]);
  // Its parent moved down a line: laid out again; and left out of the list: none of its decorations is drawn.
  layer = frame(draw, parentList(4, [{ e: 1, key: 80 * Y_SORT }]));
  assert.deepEqual(ids(layer), [2, 1]);
  layer = frame(draw, parentList(4, []));
  assert.deepEqual(ids(layer), [1]);
});

test('entityZones reads an attached decoration\'s key where the merge put it', () => {
  const { copy, draw } = decoScene(8, 4);
  const band = zSortBand(H);
  // Entity 0 at zIndex -1 holds two decorations; entity 1 at zIndex 0, one; a world one between.
  const spriteKeys = [-band + 100 * Y_SORT, 120 * Y_SORT, NaN, NaN];
  spawn(copy, 0, { parent: 0, innerZ: -1 });
  spawn(copy, 1, { parent: 0, innerZ: 1 });
  spawn(copy, 2, { parent: 1, innerZ: 1 });
  spawn(copy, 3, { y: 110 });
  draw.takeAll();
  const layer = frame(draw, parentList(4, [{ e: 0, key: spriteKeys[0] }, { e: 1, key: spriteKeys[1] }]));
  const { rows, sortKey, total } = drawnOrder(spriteKeys, layer);
  for (let j = 0; j < layer.count; j++) {
    assert.equal(Math.fround(draw.chunks.keyOf[layer.gathered[j]]), layer.gatheredKeys[j], `slot ${layer.gathered[j]}`);
  }
  const zones = new Float32Array(3);
  entityZones(zones, rows, total, sortKey, band, draw.chunks.keyOf);
  // Under zIndex 0: entity 0 and its two decorations, one band; then the world one, entity 1 and its decoration.
  assert.deepEqual([...zones], [3, total, 1]);
});

test('G-buffer words: an attached decoration takes its owner\'s id and stands in zIndex 0\'s band, as its queue row did', () => {
  const { copy, draw } = decoScene(4, 3);
  const band = zSortBand(H);
  // Entity 1 at zIndex 1 between two at 0; its decoration (innerZ 0) right after it, in band 0's terms a row of zIndex 0.
  const spriteKeys = [100 * Y_SORT, band + 100 * Y_SORT, 2 * Y_SORT];
  spawn(copy, 0, { parent: 1 });
  draw.takeAll();
  const layer = frame(draw, parentList(4, [{ e: 1, key: spriteKeys[1] }]));
  const order = [2, 0, 1];
  const n = 3;
  const rows = new Uint32Array(n + 1);
  const slots = new Float32Array(n + 1);
  order.forEach((e, k) => {
    rows[k] = e;
    slots[k] = e;
  });
  const words = new Float32Array((n + 1) * 3);
  for (let k = 0; k < n; k++) words[k * 3] = 1 + order[k];
  const zIndex = new Int16Array([0, 1, 0]);
  const gbuf = { words, owner: D.owner, entities: 3, zIndex, key: new Uint32Array([0, 1, 2]) };
  const sortKey = new Float32Array(spriteKeys);
  const total = mergeDecorationStream(rows, slots, n, sortKey, layer.gathered, layer.gatheredKeys, layer.count,
    KEY_BASE, n + 1, true, gbuf);
  assert.equal(total, 4);
  assert.deepEqual([...rows], [2, 0, 1, (DECO_ROW_MARK | 0) >>> 0]);
  // The words: entity ids; the decoration its owner's (entity 1 + 1) and no foot. Bands: z 0, 0, 1, then 0 again.
  assert.deepEqual([0, 1, 2, 3].map((k) => words[k * 3]), [3, 1, 2, 2]);
  assert.deepEqual([0, 1, 2, 3].map((k) => words[k * 3 + 1]), [0, 0, 1, 2]);
  assert.equal(words[3 * 3 + 2], GBUF_FOOT_NONE);
});

test('custom layers: one decoration on two layers, a mask without a sprite-queue bit on the entities\', attached on its parent\'s', () => {
  const { copy, draw } = decoScene(8, 4);
  const both = (1 << ENTITIES_LAYER) | (1 << CUSTOM_LAYER);
  spawn(copy, 0, { y: 100, layerMask: both });
  spawn(copy, 1, { y: 110, layerMask: 1 << 5 });
  spawn(copy, 2, { y: 120, layerMask: 1 << CUSTOM_LAYER });
  // Attached on the custom layer, as addDecoration masks it with its parent's sprite layer.
  spawn(copy, 3, { parent: 2, innerZ: 1, layerMask: 1 << CUSTOM_LAYER });
  draw.takeAll();
  assert.equal(draw.layer(5), null, 'a layer without a sprite queue gets no list');
  const list = parentList(4, [{ e: 2, key: 105 * Y_SORT }]);
  const ids = (layer) => [...layer.gathered.subarray(0, layer.count)];
  const main = frame(draw, list, ENTITIES_LAYER);
  const custom = frame(draw, null, CUSTOM_LAYER);
  assert.deepEqual(ids(main), [0, 1]);
  assert.deepEqual(ids(custom), [0, 3, 2]);
  const parentKey = new Map([[2, 105 * Y_SORT]]);
  assert.deepEqual(drawnOrder([NaN, NaN, NaN, NaN], custom).out, todayOrder([NaN, NaN, NaN, NaN], parentKey, 8, 1 << CUSTOM_LAYER));
  // A decoration moved onto the custom layer alone leaves the entities' list.
  D.layerMask[1] = 1 << CUSTOM_LAYER;
  copy.mark([1]);
  draw.takeChanged();
  assert.deepEqual(ids(frame(draw, null, ENTITIES_LAYER)), [0]);
  assert.deepEqual(ids(frame(draw, null, CUSTOM_LAYER)), [0, 3, 1, 2]);
});

test('the parents\' rows go into the copy with the frame the entities draw: a held frame sends none, a kept one its own', async () => {
  const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const px = cloneWorker(shared);
  const { copy, draw } = decoScene(4, 4);
  spawn(copy, 0, { parent: 2 });
  draw.takeAll();
  px._decoDraw = draw;
  px._decoCopy = copy;
  px.collectDetailedStats = false;
  const batch = { keyed: false, poses: { lift: 0.5 }, keyedCounts: { framesHeld: 0 } };
  px.entitiesBatch = batch;
  let hold = false;
  px.keyedFrames.updateSpritesFromRenderQueue = () => {
    if (hold) batch.keyedCounts.framesHeld++;
  };
  const xOf = () => copy.parents[2 * 8];
  // What consumeNextRenderQueue does with a frame's parents: taken, owed to the copy.
  const take = (x) => {
    draw.takeParents(parentList(4, [{ e: 2, key: 100 * Y_SORT, x }]));
    px._parentsOwed = true;
  };
  take(10);
  px.drawFrameSprites();
  assert.equal(xOf(), 10);
  assert.equal(copy.uploads, 1);
  // A held frame: the frame before stays on screen, and so do its parents' rows.
  take(20);
  hold = true;
  px.drawFrameSprites();
  assert.equal(xOf(), 10);
  assert.equal(copy.uploads, 1);
  // The next frame drawn sends its own.
  take(30);
  hold = false;
  px.drawFrameSprites();
  assert.equal(xOf(), 30);
  assert.equal(copy.uploads, 2);
  // A frame the batch keeps (SAME) is drawn, with a moving parent too: its rows go.
  take(40);
  px.drawFrameSprites();
  assert.equal(xOf(), 40);
  // Nothing moved, or no frame taken: nothing written, nothing uploaded.
  take(40);
  px.drawFrameSprites();
  px.drawFrameSprites();
  assert.equal(copy.uploads, 3);
  assert.equal(copy.parentWrites, 3);
  // The lift: z · poseLift, as the entities' batch lifts its row.
  const list = parentList(4, [{ e: 2, key: 100 * Y_SORT, x: 40 }]);
  list.pose[PARENT_POSE.Z] = 6;
  draw.takeParents(list);
  px._parentsOwed = true;
  px.drawFrameSprites();
  assert.equal(copy.parents[2 * 8 + 4], 3);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_GBUF_FLOATS, GPU_INDEXED_SLOT_FLOATS, GPU_SPACE_WORLD, makePackContext } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_HELD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, bindGpuPack,
  keyedMarksBytes, packKeyedRowsByRowWasm as packHeld, resetKeyedHeld,
} from '../../src/render/gpuPackClient.js';
import { GBUF_MAX_BANDS, writeGbufWords } from '../../src/render/gbufWord.js';
import { run as runKeyedMicrobench } from '../bench/gpuPackKeyedMicrobench.mjs';

// E-387: given the columns, the keyed pack writes each drawn instance's G-buffer words at its draw slot, bit for bit the
// words gbufWord.js writeGbufWords writes from the queue's key column (Pixi's frame before it): the entity's id, its
// gbufFlags and selfShadow (none past a shorter selfShadow column), 0 for a row that is no entity (no key, a key past the
// entities: a decoration's, a slot's past keyBase), whatever flag bits the key carries; and with a zIndex column the
// bands along the draw order. The rest of the pack's output is what it is without them. A column it cannot read
// declines the words alone: the pack runs, and says it wrote none.

const N = 4000;
// Past 65535, so the id wraps (entity % 65535 + 1).
const ENTITIES = 70000;
// Keys past the entities and under keyBase: E-188's keyed decorations.
const DECORATIONS = 300;
const KEY_BASE = ENTITIES + DECORATIONS;
const KEY_NONE = 0xffffffff;
const KEY_FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
const Z_VALUES = [-32768, -5, 0, 0, 0, 3, 7, 32767];
// E-492: the held words' keys (keyBase and a slot a row). Every pack here starts from held words no row matches
// (resetKeyedHeld's unknown), so each sends what it would without them: what these tests compare is the words.
const HELD_KEYS = KEY_BASE + N;
const fromUnknown = (pack) => (b, q, ctx, at, slots, keyed, cap) => {
  resetKeyedHeld(b.buffer, keyed, true);
  return pack(b, q, ctx, at, slots, keyed, cap);
};
const packKeyed = fromUnknown(packHeld);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function setup(seed) {
  const memory = new WebAssembly.Memory({ initial: 160, maximum: 8192, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const rng = mulberry32(seed);
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint32Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.rotC[i] = rng() * 2 - 1;
    q.rotS[i] = rng() * 2 - 1;
    q.scaleX[i] = rng() * 3;
    q.scaleY[i] = rng() * 3;
    q.alpha[i] = rng();
    q.tint[i] = (rng() * 0xffffffff) >>> 0;
    q.textureId[i] = (rng() * 65535) | 0;
    q.anchorX[i] = rng();
    q.anchorY[i] = rng();
    q.shadowH[i] = rng() < 0.3 ? 0 : rng() * 2;
    q.shadowOffX[i] = rng() * 4 - 2;
    q.shadowOffY[i] = rng() * 4 - 2;
    q.type[i] = (rng() * 5) | 0;
    // Entities with every mix of the flag bits, rows without a key, keys past the entities (a decoration's) and past
    // keyBase.
    const r = rng();
    const e = (rng() * ENTITIES) | 0;
    const flagBits = [0, GPU_KEYED_CHANGED, KEY_FLAGS, GPU_KEYED_TEX_ONLY][(rng() * 4) | 0];
    q.key[i] = r < 0.05 ? KEY_NONE
      : r < 0.08 ? (ENTITIES + ((rng() * DECORATIONS) | 0) | flagBits) >>> 0
        : r < 0.1 ? KEY_BASE + ((rng() * 100) | 0)
          : (e | flagBits) >>> 0;
  }
  // The first and last entities, and the ids either side of the wrap.
  q.key[0] = 0;
  q.key[1] = ENTITIES - 1;
  q.key[2] = 65534;
  q.key[3] = (65535 | GPU_KEYED_CHANGED) >>> 0;
  q.key[4] = 65536;
  const order = alloc(Uint32Array, N);
  for (let i = 0; i < N; i++) order[i] = i;
  for (let i = N - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const t = order[i];
    order[i] = order[j];
    order[j] = t;
  }
  // The entity columns, every bit set somewhere (the words take 6 bits of the flags and 2 of selfShadow).
  const flags = alloc(Uint8Array, ENTITIES);
  const selfShadow = alloc(Uint8Array, ENTITIES);
  const zIndex = alloc(Int16Array, ENTITIES);
  for (let e = 0; e < ENTITIES; e++) {
    flags[e] = (rng() * 256) | 0;
    selfShadow[e] = (rng() * 256) | 0;
    zIndex[e] = Z_VALUES[(rng() * Z_VALUES.length) | 0];
  }
  // N-505: the keyed decorations' owners (an entity + 1): none, an entity either side of the wrap, past the entities.
  const decoOwner = alloc(Uint32Array, DECORATIONS);
  for (let d = 0; d < DECORATIONS; d++) {
    const r = rng();
    decoOwner[d] = r < 0.3 ? 0 : r < 0.35 ? ENTITIES + 1 + ((rng() * 9) | 0) : 1 + ((rng() * ENTITIES) | 0);
  }
  decoOwner[0] = ENTITIES;
  decoOwner[1] = 65536;
  // The painter's order zIndex first (a row that is no entity at 0), then the shuffle: a few bands, not the most.
  const zOf = (i) => {
    const ke = (q.key[i] & ~KEY_FLAGS) >>> 0;
    return q.key[i] !== KEY_NONE && ke < ENTITIES ? zIndex[ke] : 0;
  };
  const zOrder = alloc(Uint32Array, N);
  zOrder.set(Array.from(order).sort((a, b) => zOf(a) - zOf(b)));
  const rows = alloc(Float32Array, N);
  const slots = alloc(Float32Array, N * GPU_INDEXED_SLOT_FLOATS);
  const updates = alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS);
  const texUpdates = alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS);
  const gbufOut = alloc(Float32Array, N * GPU_GBUF_FLOATS);
  const held = alloc(Uint32Array, HELD_KEYS * GPU_KEYED_HELD_WORDS);
  // E-193: the pack's marks, a bit a queue row.
  const marks = alloc(Uint32Array, keyedMarksBytes(N) / 4);
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const b = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  return {
    rng, q, b, order, zOrder, flags, selfShadow, zIndex, decoOwner, rows, slots, updates, texUpdates, gbufOut,
    held: { heldByte: held.byteOffset, heldKeys: HELD_KEYS, marksByte: marks.byteOffset, markRows: N },
  };
}

const u32 = (a, n) => new Uint32Array(a.buffer, a.byteOffset, n);

/** Everything a keyed pack writes but the words, copied: what a pack with the words must write too. */
function packOutput(s, n, keyed) {
  return {
    rows: Uint32Array.from(u32(s.rows, n)),
    slots: Uint32Array.from(u32(s.slots, n * GPU_INDEXED_SLOT_FLOATS)),
    updates: Uint32Array.from(s.updates.subarray(0, keyed.updates * GPU_KEYED_ROW_WORDS)),
    texUpdates: Uint32Array.from(s.texUpdates.subarray(0, (keyed.texUpdates | 0) * GPU_KEYED_TEX_WORDS)),
    counts: [keyed.updates, keyed.texUpdates | 0],
  };
}

/**
 * One frame packed without the words, then with them: the same output, and the words writeGbufWords writes for the
 * frame's rows. `cols`: the selfShadow column and the zIndex column (null for none) the pack and writeGbufWords take;
 * `kernelZ`, what the pack is handed for no bands (null or an empty column), or the zIndex column; `owner`, the
 * decorations' owners (N-505; null: none).
 */
function checkWords(s, label, { opts, cap = N, texUpdates = false, self, z, kernelZ = z, owner = null }) {
  const keyed = {
    keyBase: KEY_BASE, updatesByte: s.updates.byteOffset, updates: 0,
    texUpdatesByte: texUpdates ? s.texUpdates.byteOffset : 0, texUpdates: 0, ...s.held,
  };
  const n = packKeyed(s.b, s.q, makePackContext(s.q, opts, cap, {}), s.rows, s.slots, keyed, cap);
  assert.equal(n, Math.min(opts.indices ? opts.indexCount : N, cap), `${label}: rows`);
  assert.equal(keyed.gbufWritten, false, `${label}: no columns, no words`);
  assert.equal(keyed.gbufChanged, true, `${label}: no words, none to keep (E-455)`);
  const plain = packOutput(s, n, keyed);
  s.gbufOut.fill(-7);
  keyed.gbufOut = s.gbufOut;
  keyed.gbufFlags = s.flags;
  keyed.gbufSelf = self;
  keyed.gbufZ = kernelZ;
  keyed.gbufOwner = owner;
  s.wordSelf = self && self.length > 0 ? self : null;
  s.wordOwner = owner;
  assert.equal(packKeyed(s.b, s.q, makePackContext(s.q, opts, cap, {}), s.rows, s.slots, keyed, cap), n, `${label}: rows with the words`);
  assert.equal(keyed.gbufWritten, true, `${label}: the pack wrote the words`);
  const withWords = packOutput(s, n, keyed);
  // E-455 step 3: each update's third texel's last lane holds its slot's word (its key's entity, as writeGbufWords makes
  // it; 0 for a row that is no entity), where the plain pack leaves a zero; every other word as without them.
  checkUpdateWords(s, withWords.updates, label);
  for (let u = 0; u < withWords.updates.length; u += GPU_KEYED_ROW_WORDS) withWords.updates[u + 11] = 0;
  assert.deepEqual(withWords, plain, `${label}: the rest of the output as without them`);
  const want = new Float32Array(n * GPU_GBUF_FLOATS);
  writeGbufWords(want, n, opts.indices || null, s.q.key, s.flags.length, s.flags, self, z, owner);
  const got = u32(s.gbufOut, n * GPU_GBUF_FLOATS);
  const wantBits = u32(want, n * GPU_GBUF_FLOATS);
  for (let w = 0; w < n * GPU_GBUF_FLOATS; w++) {
    if (got[w] !== wantBits[w]) {
      const k = w >> 1;
      const row = opts.indices ? opts.indices[k] : k;
      assert.fail(`${label}: slot ${k} (row ${row}, key 0x${s.q.key[row].toString(16)}) ${w & 1 ? 'band' : 'word'}: `
        + `${s.gbufOut[w]}, not ${want[w]}`);
    }
  }
  if (n < N) assert.equal(s.gbufOut[n * GPU_GBUF_FLOATS], -7, `${label}: nothing past the rows packed`);
  // E-455: over the -7s the words changed; the same frame again finds every slot's in place, and one slot's word
  // touched in between is found.
  assert.equal(keyed.gbufChanged, n === 0 ? false : true, `${label}: the words changed`);
  packKeyed(s.b, s.q, makePackContext(s.q, opts, cap, {}), s.rows, s.slots, keyed, cap);
  assert.equal(keyed.gbufChanged, false, `${label}: the same words again`);
  if (n > 0) {
    s.gbufOut[(n - 1) * GPU_GBUF_FLOATS + 1] += 1;
    packKeyed(s.b, s.q, makePackContext(s.q, opts, cap, {}), s.rows, s.slots, keyed, cap);
    assert.equal(keyed.gbufChanged, true, `${label}: a band touched in place`);
    assert.deepEqual(Array.from(u32(s.gbufOut, n * GPU_GBUF_FLOATS)), Array.from(wantBits), `${label}: and written again`);
  }
  let entityRows = 0;
  let maxBand = 0;
  for (let k = 0; k < n; k++) {
    if (want[3 * k] !== 0) entityRows++;
    // N-185: the band is y mod 256 (its high bits are the id's high part).
    if (want[3 * k + 1] % 256 > maxBand) maxBand = want[3 * k + 1] % 256;
  }
  return { n, entityRows, maxBand };
}

const selfShort = (s) => new Uint8Array(s.selfShadow.buffer, s.selfShadow.byteOffset, ENTITIES >> 1);

/**
 * E-455 step 3: the word an update's slot carries, for the key it was sent for (writeGbufWords' formula, no bands); N-185:
 * a u32, the word | its id's high part << 24 (gbufWord.js GBUF_STATICS_HIGH_SHIFT).
 */
function slotWordOf(s, slot, self) {
  if (slot >= ENTITIES) {
    // N-505: an owned decoration's slot carries its owner's id.
    const o = s.wordOwner && slot - ENTITIES < s.wordOwner.length ? s.wordOwner[slot - ENTITIES] : 0;
    return o !== 0 && o <= ENTITIES ? ((o - 1) % 65535 + 1 + Math.floor((o - 1) / 65535) * 2 ** 24) >>> 0 : 0;
  }
  const selfN = self ? self.length : 0;
  return ((slot % 65535) + 1 + ((s.flags[slot] & 63) << 16) + (slot < selfN ? (self[slot] & 3) << 22 : 0)
    + Math.floor(slot / 65535) * 2 ** 24) >>> 0;
}

/** E-455 step 3: every listed update's lane 11 is its slot's word (N-185: a u32). */
function checkUpdateWords(s, updates, label) {
  for (let u = 0; u < updates.length; u += GPU_KEYED_ROW_WORDS) {
    const slot = updates[u + 12];
    const want = slotWordOf(s, slot, s.wordSelf);
    if (updates[u + 11] !== want) assert.fail(`${label}: update for slot ${slot}: word ${updates[u + 11]}, not ${want}`);
  }
}

test('the keyed pack writes writeGbufWords\' words and bands, bit for bit, with every column', async () => {
  for (const seed of [387, 388]) {
    const s = await setup(seed);
    const painter = { space: GPU_SPACE_WORLD, indices: s.order, indexCount: N, type: s.q.type };
    const zFirst = { space: GPU_SPACE_WORLD, indices: s.zOrder, indexCount: N, type: s.q.type };
    const c = (label, o) => checkWords(s, label, o);
    const all = c('painter order, no bands', { opts: painter, self: s.selfShadow, z: null });
    assert.ok(all.entityRows > N * 0.8 && all.entityRows < N, `entities and rows that are none (${all.entityRows})`);
    assert.equal(all.maxBand, 0, 'no bands without a zIndex column');
    c('no bands, an empty zIndex column', { opts: painter, self: s.selfShadow, z: null, kernelZ: new Int16Array(0) });
    const sat = c('painter order, bands', { opts: painter, self: s.selfShadow, z: s.zIndex });
    assert.equal(sat.maxBand, GBUF_MAX_BANDS - 1, 'a zIndex that changes every few rows reaches the most bands');
    const few = c('zIndex first, bands', { opts: zFirst, self: s.selfShadow, z: s.zIndex });
    assert.ok(few.maxBand > 0 && few.maxBand < GBUF_MAX_BANDS - 1, `bands below the most (${few.maxBand})`);
    c('selfShadow shorter than the flags', { opts: painter, self: selfShort(s), z: s.zIndex });
    c('no selfShadow', { opts: painter, self: null, z: s.zIndex });
    c('an empty selfShadow', { opts: painter, self: new Uint8Array(0), z: null });
    c('texture updates', { opts: painter, self: s.selfShadow, z: s.zIndex, texUpdates: true });
    c('no bands, a short selfShadow column', { opts: zFirst, self: selfShort(s), z: null });
    const owned = c('N-505: owned decorations, no bands', { opts: painter, self: s.selfShadow, z: null, owner: s.decoOwner });
    assert.ok(owned.entityRows > all.entityRows, `owned decorations carry a word (${owned.entityRows} > ${all.entityRows})`);
    c('N-505: owned decorations, bands', { opts: zFirst, self: s.selfShadow, z: s.zIndex, owner: s.decoOwner });
    c('N-505: an empty owner column', { opts: painter, self: s.selfShadow, z: null, owner: new Uint32Array(0) });
    c('capacity under count', { opts: painter, cap: 3210, self: s.selfShadow, z: s.zIndex });
    c('capacity under count, no bands', { opts: zFirst, cap: 1777, self: s.selfShadow, z: null });
    c('no list', { opts: { space: GPU_SPACE_WORLD, type: s.q.type }, self: s.selfShadow, z: s.zIndex });
    c('no type column', { opts: { space: GPU_SPACE_WORLD, indices: s.order, indexCount: N }, self: s.selfShadow, z: s.zIndex });
    c('indices copied', {
      opts: { space: GPU_SPACE_WORLD, indices: Uint32Array.from(s.zOrder), indexCount: N, type: s.q.type },
      self: s.selfShadow, z: s.zIndex,
    });
    c('a short list', { opts: { space: GPU_SPACE_WORLD, indices: s.zOrder, indexCount: 999, type: s.q.type }, self: s.selfShadow, z: s.zIndex });
  }
});

// What the pack cannot read declines the words alone: the frame is packed as without them, the destination untouched.
test('a G-buffer column the pack cannot read declines the words, not the frame', async () => {
  const s = await setup(389);
  const opts = { space: GPU_SPACE_WORLD, indices: s.order, indexCount: N, type: s.q.type };
  const base = { keyBase: KEY_BASE, updatesByte: s.updates.byteOffset, updates: 0, ...s.held };
  const pack = (cols) => {
    const keyed = { ...base, ...cols };
    s.gbufOut.fill(-7);
    const n = packKeyed(s.b, s.q, makePackContext(s.q, opts, N, {}), s.rows, s.slots, keyed, N);
    return { n, keyed, out: packOutput(s, n, keyed) };
  };
  const plain = pack({});
  assert.equal(plain.n, N);
  assert.equal(plain.keyed.gbufWritten, false);
  const cols = { gbufOut: s.gbufOut, gbufFlags: s.flags, gbufSelf: s.selfShadow, gbufZ: s.zIndex };
  assert.equal(pack(cols).keyed.gbufWritten, true, 'every column readable: the words');
  for (const [label, bad] of [
    ['no destination', { gbufOut: null }],
    ['a destination outside the memory', { gbufOut: new Float32Array(N * GPU_GBUF_FLOATS) }],
    ['a destination without room for the rows', { gbufOut: s.gbufOut.subarray(0, N * GPU_GBUF_FLOATS - 1) }],
    ['no flags', { gbufFlags: null }],
    ['empty flags', { gbufFlags: new Uint8Array(0) }],
    ['flags outside the memory', { gbufFlags: new Uint8Array(ENTITIES) }],
    ['selfShadow outside the memory', { gbufSelf: new Uint8Array(ENTITIES) }],
    ['zIndex outside the memory', { gbufZ: new Int16Array(ENTITIES) }],
    ['zIndex shorter than the flags', { gbufZ: s.zIndex.subarray(0, ENTITIES - 1) }],
  ]) {
    const r = pack({ ...cols, ...bad });
    assert.equal(r.n, N, `${label}: the frame packed`);
    assert.equal(r.keyed.gbufWritten, false, `${label}: no words`);
    assert.deepEqual(r.out, plain.out, `${label}: the frame as without them`);
    assert.ok(s.gbufOut.every((v) => v === -7), `${label}: the destination untouched`);
  }
});

// The kernel's measurement tool on a small frame: its two G-buffer cases (the words in JavaScript after the pack, and the
// pack's own) agree, with bands and without (it throws when a float differs).
test('gpuPackKeyedMicrobench\'s G-buffer cases agree on a small frame', async () => {
  for (const gbuf of [true, 'bands']) {
    const report = await runKeyedMicrobench({ rows: 300, entities: 1000, frames: 1, gbuf });
    const { keyedWords, keyedGbuf } = report.cases;
    assert.ok(keyedWords && keyedGbuf, `${gbuf}: both cases ran`);
    assert.equal(keyedGbuf.check, keyedWords.check, `${gbuf}: the same words`);
  }
});

// E-455 step 3: asked for the words in the statics (keyed.gbufStatics) and with no bands, the pack writes each slot's word
// into its statics update and none a drawn instance; the rest of its output is the plain pack's. With bands it keeps the
// words a drawn instance (each band depends on the draw order).
test('the words in the statics: each sent slot carries its word, no drawn instance writes any, bands keep theirs', async () => {
  const s = await setup(455);
  const opts = { space: GPU_SPACE_WORLD, indices: s.order, indexCount: N, type: s.q.type };
  const base = {
    keyBase: KEY_BASE, updatesByte: s.updates.byteOffset, updates: 0, texUpdatesByte: s.texUpdates.byteOffset, texUpdates: 0,
    ...s.held,
  };
  const plainKeyed = { ...base };
  const n = packKeyed(s.b, s.q, makePackContext(s.q, opts, N, {}), s.rows, s.slots, plainKeyed, N);
  const plain = packOutput(s, n, plainKeyed);
  s.gbufOut.fill(-7);
  s.wordSelf = s.selfShadow;
  const keyed = { ...base, gbufOut: s.gbufOut, gbufFlags: s.flags, gbufSelf: s.selfShadow, gbufZ: null, gbufStatics: true };
  assert.equal(packKeyed(s.b, s.q, makePackContext(s.q, opts, N, {}), s.rows, s.slots, keyed, N), n);
  assert.equal(keyed.gbufInStatics, true, 'the words went to the statics');
  assert.equal(keyed.gbufWritten, false, 'no drawn instance\'s words');
  assert.equal(keyed.gbufChanged, false, 'nothing for the renderer to copy');
  assert.ok(s.gbufOut.every((v) => v === -7), 'the destination untouched');
  const out = packOutput(s, n, keyed);
  assert.ok(out.updates.length > 0, 'some slots sent');
  checkUpdateWords(s, out.updates, 'in the statics');
  for (let u = 0; u < out.updates.length; u += GPU_KEYED_ROW_WORDS) out.updates[u + 11] = 0;
  assert.deepEqual(out, plain, 'the rest as the plain pack');
  // With bands: the words a drawn instance, as before.
  const banded = { ...keyed, gbufZ: s.zIndex };
  packKeyed(s.b, s.q, makePackContext(s.q, opts, N, {}), s.rows, s.slots, banded, N);
  assert.equal(banded.gbufInStatics, false);
  assert.equal(banded.gbufWritten, true);
});

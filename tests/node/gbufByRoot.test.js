// N-719 item 2: pre-render's keyed pack (gpuPackClient.packKeyedAllByRowWasm, the GPU queue's spriteGbuf) writes a drawn
// piece root's G-buffer words once, the roots in draw order, not each of its instances' (a root's layers carry the same
// words), so the region holds GPU_GBUF_FLOATS a queue row at most; Pixi gives each instance its root's (sharedCopy.js
// expand12 through ArenaCopy.expandRoots, gbufWord.js expandGbufWordsByRoot without an arena, and with decorations
// merged decorationStreamMerge.js writeMergedGbuf). The words each instance gets are the ones writeGbufWords writes for
// its row, bit for bit.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GPU_FLAG_GBUF, GPU_FLAG_GBUF_BY_ROOT, GPU_FLAG_GBUF_STATICS, GPU_FLAG_KEYED, GPU_FLAG_SORTED, GPU_HDR_FLAGS, GPU_HDR_SPRITE,
  computeGpuQueueBufferSize, createGpuQueueViews, gpuQueueCaps, makePackContext,
} from '../../src/render/gpuQueueLayout.js';
import { bindGpuPack, keyedMarksBytes, packKeyedAllByRowWasm } from '../../src/render/gpuPackClient.js';
import { expandGbufWordsByRoot, writeGbufWords } from '../../src/render/gbufWord.js';
import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { ArenaCopy } from '../../src/render/batch/arenaCopy.js';
import { decorationPlaces, writeMergedGbuf, writeMergedStream } from '../../src/render/decorationStreamMerge.js';
import { ROW_LAYER_SHIFT } from '../../src/render/spriteIndexed.js';
import { GpuSpritePack } from '../../src/workers/preRender/gpuSpritePack.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';

const KEY_NONE = 0xffffffff;
const SENTINEL = 0x7fc0dead;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bits of a float array's first `n` floats, to compare words bit for bit. */
const bitsOf = (f, n = f.length) => Array.from(new Uint32Array(f.buffer, f.byteOffset, n));

/**
 * A queue of R rows in a shared memory, each a piece root of 0 to 16 layers (0: one instance), keyed by an entity of E
 * (a few keyless, a few keyed decorations of D, past the entities: N-505, their words their owner's where they have one),
 * with the G-buffer columns in the memory, drawn in the painter's order (zIndex first; `flat`: one zIndex, so one band).
 */
async function frame(R, E, seed, flat = false) {
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 4096, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const rng = mulberry32(seed);
  const f32 = () => alloc(Float32Array, R);
  const q = {
    count: R, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, R), textureId: alloc(Uint32Array, R), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, R), repeatY: alloc(Uint16Array, R), tileMode: alloc(Uint8Array, R),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, R), tileOffsetV: alloc(Uint32Array, R),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, R), key: alloc(Uint32Array, R),
    pieces: alloc(Uint8Array, R),
  };
  const D = 50;
  let instances = 0;
  for (let i = 0; i < R; i++) {
    q.key[i] = i % 13 === 4 ? KEY_NONE : i % 17 === 9 ? E + (i % D) : (i * 7) % E;
    q.pieces[i] = (rng() * 17) | 0;
    instances += q.pieces[i] || 1;
    q.scaleX[i] = 1;
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = 1;
  }
  const flags = alloc(Uint8Array, E);
  const self = alloc(Uint8Array, E);
  const zIndex = alloc(Int16Array, E);
  for (let e = 0; e < E; e++) {
    flags[e] = (rng() * 64) | 0;
    self[e] = (rng() * 3) | 0;
    zIndex[e] = flat ? 0 : (rng() * 4) | 0;
  }
  // DecorationComponent.owner: a third without one (their words 0), the rest an entity's (entity + 1).
  const owner = alloc(Uint32Array, D);
  for (let d = 0; d < D; d++) owner[d] = d % 3 === 0 ? 0 : 1 + ((d * 11) % E);
  const zOf = (i) => (q.key[i] < E ? zIndex[q.key[i]] : 0);
  const sortKey = Float64Array.from({ length: R }, (_, i) => zOf(i) * 2 + rng());
  const order = alloc(Uint32Array, R);
  Array.from({ length: R }, (_, i) => i).sort((a, c) => sortKey[a] - sortKey[c]).forEach((i, k) => { order[k] = i; });
  const caps = gpuQueueCaps(instances, { enabled: true }, true, true, false, R);
  const dst = createGpuQueueViews(buf, caps, alloc(Uint8Array, computeGpuQueueBufferSize(caps)).byteOffset);
  // The words' region as the layout lays it (a queue row's words, no more), with sentinels after it.
  const area = alloc(Float32Array, R * 3 + 4096);
  new Uint32Array(area.buffer, area.byteOffset, area.length).fill(SENTINEL);
  const marks = alloc(Uint8Array, keyedMarksBytes(R));
  const b = await bindGpuPack(memory, {
    tableByte: alloc(Uint32Array, 4 * 64).byteOffset, tableSlots: 4, indexByte: alloc(Uint32Array, R).byteOffset, indexCap: R,
    resultsByte: alloc(Uint32Array, 64).byteOffset,
  });
  const keyed = {
    keyBase: E, recordKeys: E, updatesByte: dst.spriteIxUpdates.byteOffset, texUpdatesByte: 0, updates: 0, texUpdates: 0,
    marksByte: marks.byteOffset, markRows: R, gbufOut: area.subarray(0, R * 3), gbufFlags: flags, gbufSelf: self,
    gbufZ: zIndex, gbufOwner: owner, gbufStatics: true, pieces: true,
  };
  const ctx = makePackContext(q, {
    space: 0, indices: order, indexCount: R, depthDenom: R, includeType: -1, excludeType0: -1, excludeType1: -1,
  }, instances, {});
  const pack = (capacity = instances) => packKeyedAllByRowWasm(b, q, ctx, dst.spriteRows, dst.spriteSlots, keyed, capacity);
  // The reference: each drawn row's words in draw order (writeGbufWords, which gpuPackKeyedGbuf.test.js holds equal to
  // the kernel's an instance).
  const ref = new Float32Array(R * 3);
  writeGbufWords(ref, R, order, q.key, E, flags, self, zIndex, owner);
  assert.ok(Array.from(order).some((i) => q.key[i] >= E && owner[q.key[i] - E] !== 0), 'owned decorations among the rows');
  return { memory, alloc, q, order, caps, dst, area, keyed, pack, ref, instances, R, b, ctx };
}

/** The words each of a pack's `n` instances takes: its root's (the reference's, by its place in the draw order). */
function instanceWords(f, n) {
  const want = new Float32Array(n * 3);
  const rows = new Uint32Array(f.dst.spriteRows.buffer, f.dst.spriteRows.byteOffset, n);
  let m = 0;
  for (let k = 0; k < f.R; k++) {
    const width = f.q.pieces[f.order[k]] || 1;
    for (let j = 0; j < width; j++, m++) {
      assert.equal(rows[m], (f.order[k] | (j << ROW_LAYER_SHIFT)) >>> 0, `instance ${m}: its row word`);
      want.set(f.ref.subarray(k * 3, k * 3 + 3), m * 3);
    }
  }
  assert.equal(m, n);
  return want;
}

test('pre-render\'s keyed pack writes a drawn root\'s words once, in draw order: a region of a queue row\'s words holds them', async () => {
  const f = await frame(400, 520, 719);
  assert.equal(f.caps.maxGbuf, f.R, 'the GPU queue\'s words: a queue row\'s');
  assert.equal(f.dst.spriteGbuf.length, f.R * 3);
  assert.ok(f.instances > 6 * f.R, `piece roots of many layers (${f.instances} instances)`);
  const n = f.pack();
  assert.equal(n, f.instances, 'every layer of every root');
  assert.equal(f.keyed.gbufWritten, true, 'the words written');
  assert.equal(f.keyed.gbufInStatics, false, 'with bands, not in the statics');
  // Each drawn root's words after the other, writeGbufWords' for its place in the draw order.
  assert.deepEqual(bitsOf(f.area, f.R * 3), bitsOf(f.ref));
  // Nothing past the region (an instance's words, 12 bytes a layer, would run far past it).
  const after = new Uint32Array(f.area.buffer, f.area.byteOffset + f.R * 12, f.area.length - f.R * 3);
  assert.ok(after.every((v) => v === SENTINEL), 'nothing written past a queue row\'s words');
});

test('Pixi gives each instance its root\'s words, every layer, bit for bit: in JS and in the arena', async () => {
  const f = await frame(300, 410, 7190);
  const n = f.pack();
  const want = bitsOf(instanceWords(f, n));
  const rows = Uint32Array.from(new Uint32Array(f.dst.spriteRows.buffer, f.dst.spriteRows.byteOffset, n));
  const out = new Float32Array(n * 3).fill(-1);
  expandGbufWordsByRoot(rows, n, f.area, out);
  assert.deepEqual(bitsOf(out), want, 'gbufWord.js expandGbufWordsByRoot');
  // The batch's way: its row stream and words' copy in its arena (the rows copied in), the words in the shared memory.
  const arena = createPrivateArena(f.memory, n * 16 + 65536);
  assert.ok(arena !== null && typeof arena.expand === 'function', 'an arena with expand12 (multi-memory)');
  const copies = new ArenaCopy(arena);
  const stream = arena.f32(n);
  copies.copyIn(stream, f.dst.spriteRows, n);
  const streamU32 = new Uint32Array(stream.buffer, stream.byteOffset, n);
  // Every count's tail (the vector stores four instances at a time, the rest one by one) and nothing past it.
  for (const count of [n, n - 1, n - 2, n - 3, 1, 0]) {
    const at = arena.f32(count * 3 + 64);
    new Uint32Array(at.buffer, at.byteOffset, at.length).fill(SENTINEL);
    copies.expandRoots(at, streamU32, count, f.area);
    assert.deepEqual(bitsOf(at, count * 3), want.slice(0, count * 3), `expand12, ${count} instances`);
    assert.ok(new Uint32Array(at.buffer, at.byteOffset + count * 12, 64).every((v) => v === SENTINEL), `nothing past ${count}`);
  }
  // Outside the arena: the JS loop, the same words.
  const plain = new Float32Array(n * 3);
  copies.expandRoots(plain, rows, n, f.area);
  assert.deepEqual(bitsOf(plain), want, 'ArenaCopy.expandRoots without the arena');
});

test('a root the capacity has no room for writes no words: the roots after it take the next', async () => {
  // One zIndex: the bands are the same whichever rows the pack drops, so writeGbufWords' words are each root's.
  const f = await frame(240, 300, 7191, true);
  const capacity = f.instances - 40;
  const n = f.pack(capacity);
  assert.ok(n < f.instances && n <= capacity, `some roots dropped (${n} of ${f.instances})`);
  // The roots drawn, in draw order: the ones whose layers fitted when the pack reached them.
  const kept = [];
  let m = 0;
  for (let k = 0; k < f.R; k++) {
    const width = f.q.pieces[f.order[k]] || 1;
    if (m + width > capacity) continue;
    kept.push(k);
    m += width;
  }
  assert.equal(m, n);
  const want = new Float32Array(kept.length * 3);
  kept.forEach((k, g) => want.set(f.ref.subarray(k * 3, k * 3 + 3), g * 3));
  assert.deepEqual(bitsOf(f.area, kept.length * 3), bitsOf(want));
  assert.ok(new Uint32Array(f.area.buffer, f.area.byteOffset + kept.length * 12, f.R * 3 - kept.length * 3 + 64)
    .every((v) => v === SENTINEL), 'none past the drawn roots\' words');
  // Pixi's expansion by the drawn stream's row words gives each instance its root's.
  const rows = new Uint32Array(f.dst.spriteRows.buffer, f.dst.spriteRows.byteOffset, n);
  const out = new Float32Array(n * 3);
  expandGbufWordsByRoot(rows, n, f.area, out);
  for (let i = 0, g = -1; i < n; i++) {
    if ((rows[i] >>> ROW_LAYER_SHIFT) === 0) g++;
    const r = rows[i] & 0xffffff;
    assert.equal(f.order[kept[g]], r, `instance ${i}: its root`);
    for (let c = 0; c < 3; c++) if (out[i * 3 + c] !== want[g * 3 + c]) assert.fail(`instance ${i}: word ${c}`);
  }
});

test('a words region short of the rows the pack scans takes no words: the frame packs without them', async () => {
  const f = await frame(200, 260, 71);
  f.keyed.gbufOut = f.area.subarray(0, (f.R - 1) * 3);
  assert.equal(f.pack(), f.instances);
  assert.equal(f.keyed.gbufWritten, false);
  assert.ok(new Uint32Array(f.area.buffer, f.area.byteOffset, f.area.length).every((v) => v === SENTINEL), 'none written');
});

test('with decorations merged, the stream\'s rows take their root\'s words as an instance\'s words gave them', () => {
  const rng = mulberry32(1203);
  const R = 120;
  const E = 150;
  // A stream of piece roots in draw order (row words row | layer << 24), their words a root's in draw order.
  const rows = [];
  const sortKey = Float64Array.from({ length: R }, () => rng());
  const order = Array.from({ length: R }, (_, i) => i).sort((a, c) => sortKey[a] - sortKey[c]);
  for (const r of order) {
    const width = 1 + ((rng() * 5) | 0);
    for (let j = 0; j < width; j++) rows.push((r | (j << ROW_LAYER_SHIFT)) >>> 0);
  }
  const n = rows.length;
  const rootWords = new Float32Array(R * 3);
  for (let i = 0; i < R * 3; i++) rootWords[i] = (rng() * 1e6) | 0;
  const streamRows = Uint32Array.from(rows);
  const perInstance = new Float32Array(n * 3);
  expandGbufWordsByRoot(streamRows, n, rootWords, perInstance);
  // Decorations among them, at the places their keys give (ascending sort keys), some owned by an entity.
  const m = 40;
  const decoSlots = Uint32Array.from({ length: m }, (_, j) => j);
  const decoKeys = Float64Array.from({ length: m }, () => rng()).sort();
  const places = new Int32Array(n);
  decorationPlaces(streamRows, n, sortKey, decoKeys, m, true, places);
  assert.ok(places[n - 1] > 0 && places[0] < m, 'decorations among the rows');
  const owner = Uint32Array.from({ length: m }, (_, j) => (j % 3 === 0 ? 1 + j : 0));
  const key = Uint32Array.from({ length: R }, (_, i) => (i * 7) % E);
  const zIndex = Int16Array.from({ length: E }, () => (rng() * 3) | 0);
  const merged = (words, byRoot) => {
    const outRows = new Uint32Array(n + m);
    writeMergedStream(streamRows, new Float32Array(n), n, decoSlots, m, places, E, outRows, new Float32Array(n + m));
    const out = new Float32Array((n + m) * 3);
    writeMergedGbuf(n, decoSlots, m, places, outRows, { words, out, owner, entities: E, zIndex, key, byRoot });
    return out;
  };
  assert.deepEqual(bitsOf(merged(rootWords, true)), bitsOf(merged(perInstance, false)));
});

test('without pieces each row is a root: the words are each instance\'s, as they were', async () => {
  const f = await frame(300, 400, 77);
  f.keyed.pieces = false;
  const n = f.pack(f.R);
  assert.equal(n, f.R);
  assert.equal(f.keyed.gbufWritten, true);
  assert.deepEqual(bitsOf(f.area, f.R * 3), bitsOf(f.ref));
  const rows = new Uint32Array(f.dst.spriteRows.buffer, f.dst.spriteRows.byteOffset, n);
  assert.ok(rows.every((r, k) => r === f.order[k]), 'a row word an instance, layer 0');
  const out = new Float32Array(n * 3);
  expandGbufWordsByRoot(rows, n, f.area, out);
  assert.deepEqual(bitsOf(out), bitsOf(f.ref));
});

// The flag Pixi reads to tell the two apart: pre-render's header (GpuSpritePack.pack) carries GPU_FLAG_GBUF_BY_ROOT for a
// frame whose keyed pack expanded piece roots and wrote the words in the GPU queue, and only then: Pixi expands those and
// copies the others, and each instance gets its words either way.
test('pre-render flags the frames whose words are a root\'s: pieces expanded, the words in the GPU queue', async () => {
  const saved = [SpriteRenderer.gbufFlags, SpriteRenderer.zIndex, SpriteRenderer._zIndexUsers, ShadowCaster.selfShadow,
    DecorationComponent.owner];
  try {
    for (const [pieces, bands] of [[true, true], [false, true], [true, false]]) {
      const label = `pieces ${pieces}, bands ${bands}`;
      const f = await frame(220, 300, 7193);
      // The columns pre-render's pack reads, the frame's (in the memory the kernel runs on).
      SpriteRenderer.gbufFlags = f.keyed.gbufFlags;
      SpriteRenderer.zIndex = f.keyed.gbufZ;
      SpriteRenderer._zIndexUsers = Int32Array.of(bands ? 1 : 0);
      ShadowCaster.selfShadow = f.keyed.gbufSelf;
      DecorationComponent.owner = f.keyed.gbufOwner;
      const sp = new GpuSpritePack({
        gpuQueueCaps: f.caps, _keyedTexUpdates: false, _emitPieceInstances: pieces ? f.instances : 0,
        collectDetailedStats: false, _emitWriteCount: 0, sortTimeThisFrame: 0,
      });
      sp._gpuPackWasm = f.b;
      sp._keyedPackSpec = f.keyed;
      sp.gbufOn = true;
      // The frame's layer split (packSpriteLayer) as it goes for these rows: in the painter's order, keyed.
      sp._gpuSoAFromBound = () => f.q;
      sp._packGpuSprites = (dst, q) => {
        sp._packKeyedUsed = false;
        sp._packOrdered = true;
        const n = sp._packSpritesKeyed(q, f.ctx, dst, f.instances);
        return { sprite: n, glow: 0, flags: GPU_FLAG_SORTED | (sp._packKeyedUsed ? GPU_FLAG_KEYED : 0) };
      };
      sp.pack(f.dst);
      const flags = f.dst.header[GPU_HDR_FLAGS];
      const n = f.dst.header[GPU_HDR_SPRITE];
      assert.equal(n, pieces ? f.instances : f.R, `${label}: the instances`);
      assert.equal((flags & GPU_FLAG_KEYED) !== 0, true, label);
      assert.equal((flags & GPU_FLAG_GBUF) !== 0, bands, `${label}: the words in the GPU queue`);
      assert.equal((flags & GPU_FLAG_GBUF_STATICS) !== 0, !bands, `${label}: the words in the statics`);
      assert.equal((flags & GPU_FLAG_GBUF_BY_ROOT) !== 0, pieces && bands, `${label}: a root's words`);
      if (!bands) continue;
      // Pixi's read as keyedFrames.js chooses it, against each instance's words.
      const rows = new Uint32Array(f.dst.spriteRows.buffer, f.dst.spriteRows.byteOffset, n);
      const got = new Float32Array(n * 3);
      if ((flags & GPU_FLAG_GBUF_BY_ROOT) !== 0) expandGbufWordsByRoot(rows, n, f.dst.spriteGbuf, got);
      else got.set(f.dst.spriteGbuf.subarray(0, n * 3));
      assert.deepEqual(bitsOf(got), bitsOf(pieces ? instanceWords(f, n) : f.ref), `${label}: each instance's words`);
    }
  } finally {
    [SpriteRenderer.gbufFlags, SpriteRenderer.zIndex, SpriteRenderer._zIndexUsers, ShadowCaster.selfShadow,
      DecorationComponent.owner] = saved;
  }
});

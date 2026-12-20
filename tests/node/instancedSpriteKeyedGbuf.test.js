// E-387: a keyed batch handed the G-buffer columns (setGbufColumns) has its keyed pack write each instance's words, the
// words gbufWord.js writeGbufWords writes from the queue's key column bit for bit, says so (gbufPacked) and commits them
// from the render-queue memory (packedGbuf); a frame it draws otherwise, or a batch without the columns or without a
// G-buffer, leaves the words to the caller. On both keyed forms: by pose and by queue row (E-201).
import test from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { BATCH_SPACE, INSTANCED_SPRITE_FLOATS, InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { GPU_GBUF_FLOATS, gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_CHANGED, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, bindGpuPack, resetKeyedHeld } from '../../src/render/gpuPackClient.js';
import { writeGbufWords } from '../../src/render/gbufWord.js';
import { spriteGlslShaders } from './engineShaderSources.mjs';
import { GBUF_STATICS_MARK } from '../../src/render/spriteIndexed.js';

/** Runs `fn` with console.warn silenced (a declined pack says so once); returns what it returns and the warnings. */
function quietly(fn) {
  const said = [];
  const warn = console.warn;
  console.warn = (m) => said.push(String(m));
  try {
    return { value: fn(), said };
  } finally {
    console.warn = warn;
  }
}

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shaders = spriteGlslShaders();

const N = 2500;
const ENTITIES = 6000;
// Keys past the entities and under keyBase (E-188's decorations).
const DECORATIONS = 50;
const KEY_NONE = 0xffffffff;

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
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 8192, shared: true });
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
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMode: alloc(Uint8Array, N),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    q.rotC[i] = 1;
    q.scaleX[i] = q.scaleY[i] = 1;
    q.alpha[i] = 1;
    q.textureId[i] = (rng() * 400) | 0;
    q.type[i] = rng() < 0.1 ? 1 : 0;
    // Sprites keyed by entity, some marked changed; the particles without a key; a few keys past the entities.
    const e = (rng() * ENTITIES) | 0;
    q.key[i] = q.type[i] === 1 ? KEY_NONE
      : rng() < 0.03 ? ENTITIES + ((rng() * DECORATIONS) | 0)
        : (e | (rng() < 0.2 ? GPU_KEYED_CHANGED : 0)) >>> 0;
  }
  const flags = alloc(Uint8Array, ENTITIES);
  const selfShadow = alloc(Uint8Array, ENTITIES);
  const zIndex = alloc(Int16Array, ENTITIES);
  for (let e = 0; e < ENTITIES; e++) {
    flags[e] = (rng() * 256) | 0;
    selfShadow[e] = (rng() * 3) | 0;
    zIndex[e] = (rng() * 3) | 0;
  }
  const rows = alloc(Float32Array, N * INSTANCED_SPRITE_FLOATS);
  const header = alloc(Uint32Array, 16);
  const keyed = {
    keyBase: ENTITIES + DECORATIONS,
    keyRows: gpuIndexedStaticRows(ENTITIES + DECORATIONS + N),
    updatesByte: alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS).byteOffset,
    // E-492: the words the statics hold (12 u32 a key).
    heldByte: alloc(Uint32Array, gpuIndexedStaticRows(ENTITIES + DECORATIONS + N) * 12).byteOffset,
    // E-193: the pack's marks, a bit a queue row.
    marksByte: alloc(Uint32Array, (N + 31) >>> 5).byteOffset,
    markRows: N,
    headerByte: header.byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS).byteOffset,
  };
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  // A statics helper that keeps nothing but the last scatter's updates: this test reads the words alone (E-455 step 3:
  // a keyed frame without bands carries them in its slots' statics updates).
  const scattered = { updates: new Uint32Array(0) };
  const statics = {
    maxSize: 16384,
    make: (bits, width, height, label) => new TextureSource({ width, height, label }),
    upload() {},
    scatter(source, updates, count) {
      scattered.updates = Uint32Array.from(updates.subarray(0, count * GPU_KEYED_ROW_WORDS));
    },
  };
  const make = (extra) => {
    const b = new InstancedSpriteBatch({
      capacity: N, label: 'e387', useWebGpu: false, shaders, gpuPack: pack, split: true, data: rows, statics, keyed, ...extra,
    });
    for (const x of [...b.ring.rows, ...b.ring.slots, ...(b._gbufBuffers || [])]) {
      x.update = () => {};
    }
    // E-492: each upload from held words no row matches, so every marked and keyless row goes up as it did before them
    // (the random queue repeats keys with other textures: those would go up as texture updates alone).
    const upload = b.upload.bind(b);
    b.upload = (queue, o) => {
      resetKeyedHeld(buf, { heldByte: keyed.heldByte, heldKeys: keyed.keyRows }, true);
      return upload(queue, o);
    };
    // Queue frame 1, buffer 0, whose marks count from no frame (the header's SINCE0 is 0): drawn keyed.
    b.keyedFrame = 1;
    b.keyedBuffer = 0;
    return b;
  };
  return { rng, q, flags, selfShadow, zIndex, pack, make, scattered };
}

/** E-455 step 3: each statics update's lane 11 is its slot's word (writeGbufWords' formula, no bands), N-185: a u32 with the id's high part << 24. */
function assertStaticsWords(label, updates, flags, self) {
  assert.ok(updates.length > 0, `${label}: some slots sent`);
  const f = updates;
  const selfN = self ? self.length : 0;
  for (let u = 0; u < updates.length; u += GPU_KEYED_ROW_WORDS) {
    const slot = updates[u + 12];
    const want = slot >= flags.length ? 0 : (slot % 65535) + 1 + ((flags[slot] & 63) << 16) + (slot < selfN ? (self[slot] & 3) << 22 : 0) + Math.floor(slot / 65535) * 2 ** 24;
    if (f[u + 11] !== want) assert.fail(`${label}: slot ${slot}'s statics word ${f[u + 11]}, not ${want}`);
  }
}

/** The batch's committed words against writeGbufWords' for the same rows, bit for bit; the entity rows and top band. */
function assertWords(label, got, n, order, keys, flags, self, z) {
  const want = new Float32Array(n * GPU_GBUF_FLOATS);
  writeGbufWords(want, n, order, keys, flags.length, flags, self, z);
  const g = new Uint32Array(got.buffer, got.byteOffset, n * GPU_GBUF_FLOATS);
  const w = new Uint32Array(want.buffer, 0, n * GPU_GBUF_FLOATS);
  for (let i = 0; i < w.length; i++) {
    if (g[i] !== w[i]) assert.fail(`${label}: slot ${i >> 1} ${i & 1 ? 'band' : 'word'} ${got[i]}, not ${want[i]}`);
  }
  let words = 0;
  let bands = 0;
  for (let k = 0; k < n; k++) {
    if (want[3 * k] !== 0) words++;
    if (want[3 * k + 1] > bands) bands = want[3 * k + 1];
  }
  return { words, bands };
}

test('a keyed batch handed the G-buffer columns commits its pack\'s words, writeGbufWords\' bit for bit', async () => {
  const s = await setup(387);
  const order = Uint32Array.from({ length: N }, (_, i) => i).sort(() => s.rng() - 0.5);
  const opts = {
    space: BATCH_SPACE.WORLD, type: s.q.type, indices: order, indexCount: N, depthDenom: N, includeType: -1,
    excludeType0: -1, excludeType1: -1,
  };
  for (const [form, extra] of [['by queue row', { gbuf: true }]]) {
    const batch = s.make(extra);
    assert.equal(batch.keyed, true, `${form}: keyed`);
    assert.equal(batch.packedGbuf.length, N * GPU_GBUF_FLOATS, `${form}: room for every instance's words`);
    assert.equal(batch.packedGbuf.buffer, s.pack.buffer, `${form}: in the render-queue memory`);
    // Not handed the columns: drawn keyed, the words left to the caller.
    assert.equal(batch.upload(s.q, { ...opts }), N, `${form}: drawn`);
    assert.notEqual(batch.mesh.shader, batch.shader, `${form}: keyed`);
    assert.equal(batch.gbufPacked, false, `${form}: no columns, no words`);
    for (const [label, self, z] of [
      ['with bands', s.selfShadow, s.zIndex],
      ['no bands', s.selfShadow, null],
      ['no selfShadow', null, s.zIndex],
    ]) {
      batch.setGbufColumns(s.flags, self, z);
      batch.packedGbuf.fill(-7);
      batch.gbufData.fill(-9);
      const n = batch.upload(s.q, { ...opts });
      assert.equal(n, N, `${form}, ${label}: drawn`);
      assert.notEqual(batch.mesh.shader, batch.shader, `${form}, ${label}: keyed`);
      if (z === null) {
        // E-455 step 3: no bands, the words in the slots' statics: none a drawn instance, the instances carry the mark.
        assert.equal(batch.gbufInStatics, true, `${form}, ${label}: the words in the statics`);
        assert.equal(batch.gbufPacked, false, `${form}, ${label}: none a drawn instance`);
        assert.ok(batch.packedGbuf.every((v) => v === -7), `${form}, ${label}: the pack's words untouched`);
        assertStaticsWords(`${form}, ${label}`, s.scattered.updates, s.flags, self);
        batch.commitGbufFromStatics(n);
        for (let k = 0; k < n; k++) {
          if (batch.gbufData[3 * k] !== GBUF_STATICS_MARK || batch.gbufData[3 * k + 1] !== 0) assert.fail(`${form}, ${label}: instance ${k} not marked`);
        }
        continue;
      }
      assert.equal(batch.gbufInStatics, false, `${form}, ${label}: bands keep the words a drawn instance`);
      assert.equal(batch.gbufPacked, true, `${form}, ${label}: the pack wrote the words`);
      batch.commitGbuf(batch.packedGbuf, n);
      const seen = assertWords(`${form}, ${label}`, batch.gbufData, n, order, s.q.key, s.flags, self, z);
      assert.ok(seen.words > N * 0.8 && seen.words < N, `${form}, ${label}: entities and rows that are none (${seen.words})`);
      assert.equal(seen.bands > 0, z !== null, `${form}, ${label}: bands only with a zIndex column`);
    }
    // A frame the kernel declines (no key column) keeps the frame before (DX-ONEPATH step 2: never split), its word forms
    // with it; the frame after it is packed, its words the pack's.
    const key = s.q.key;
    s.q.key = null;
    const kept = quietly(() => batch.upload(s.q, { ...opts }));
    assert.equal(kept.value, N, `${form}: the frame before's instances`);
    assert.equal(kept.said.length, 1, `${form}: the declined pack said once`);
    assert.notEqual(batch.mesh.shader, batch.shader, `${form}: not split`);
    assert.equal(batch.pieceFrameRows, -1, `${form}: kept`);
    assert.equal(batch.gbufPacked, true, `${form}: the frame before's words, from the pack`);
    s.q.key = key;
    assert.equal(batch.upload(s.q, { ...opts }), N);
    assert.equal(batch.pieceFrameRows, 0, `${form}: packed again`);
    assert.equal(batch.gbufPacked, true, `${form}: keyed again, the words again`);
  }
  // A keyed batch without a G-buffer, handed the columns: nowhere to write them.
  const plain = s.make({});
  assert.equal(plain.packedGbuf.length, 0);
  plain.setGbufColumns(s.flags, s.selfShadow, s.zIndex);
  assert.equal(plain.upload(s.q, { ...opts }), N);
  assert.equal(plain.gbufPacked, false, 'no G-buffer, no words');
});

// E-455: a keyed frame whose pack finds every slot's words as the frame before's (drawn keyed with them, committed
// whole) leaves the CPU copy as it is, and each ring slot's buffer, once it holds them, is not sent them again; a word
// that changes or fewer rows send them again. A frame kept from before (a declined pack) keeps them.
test('a keyed batch sends unchanged words to each ring slot once, and changed ones again (E-455)', async () => {
  const s = await setup(455);
  const order = Uint32Array.from({ length: N }, (_, i) => i).sort(() => s.rng() - 0.5);
  const opts = {
    space: BATCH_SPACE.WORLD, type: s.q.type, indices: order, indexCount: N, depthDenom: N, includeType: -1,
    excludeType0: -1, excludeType1: -1,
  };
  const row = order.find((r) => s.q.key[r] !== KEY_NONE && (s.q.key[r] & 0x3fffffff) < ENTITIES);
  const entity = s.q.key[row] & 0x3fffffff;
  for (const [form, extra] of [['by queue row', { gbuf: true }]]) {
    const batch = s.make(extra);
    const sent = [0, 0];
    batch._gbufBuffers.forEach((b, r) => {
      b.update = () => {
        sent[r]++;
      };
    });
    batch.setGbufColumns(s.flags, s.selfShadow, s.zIndex);
    const frame = (indexCount = N) => {
      const n = batch.upload(s.q, { ...opts, indexCount });
      assert.equal(batch.gbufPacked, true, `${form}: keyed with the words`);
      batch.commitGbuf(batch.packedGbuf, n);
      return n;
    };
    const check = (label, n = N) => assertWords(`${form}, ${label}`, batch.gbufData, n, order, s.q.key, s.flags, s.selfShadow, s.zIndex);
    frame();
    frame();
    assert.deepEqual(sent, [1, 1], `${form}: each ring slot sent the words once`);
    for (let f = 0; f < 4; f++) frame();
    assert.equal(batch.keyedStatics.pack.gbufChanged, false, `${form}: the pack found the words in place`);
    assert.deepEqual(sent, [1, 1], `${form}: unchanged words are not sent again`);
    check('unchanged');
    // A drawn entity's flags change: its word does, and each slot is sent the words again.
    s.flags[entity] ^= 1;
    frame();
    assert.equal(batch.keyedStatics.pack.gbufChanged, true, `${form}: a flag changed`);
    frame();
    assert.deepEqual(sent, [2, 2], `${form}: a changed word goes to both slots`);
    check('a flag changed');
    s.flags[entity] ^= 1;
    frame();
    frame();
    assert.deepEqual(sent, [3, 3], `${form}: and back`);
    // A frame the kernel declines (no key column) keeps the frame before, its words with it (DX-ONEPATH step 2); the
    // keyed frames after it find them in place.
    const key = s.q.key;
    s.q.key = null;
    const m = quietly(() => batch.upload(s.q, { ...opts })).value;
    assert.equal(batch.pieceFrameRows, -1, `${form}: kept`);
    assert.equal(batch.gbufPacked, true, `${form}: the frame before's words`);
    batch.commitGbuf(batch.packedGbuf, m);
    s.q.key = key;
    check('the frame kept');
    frame();
    frame();
    check('keyed after a frame kept');
    const afterKept = sent[0] + sent[1];
    frame();
    frame();
    assert.equal(sent[0] + sent[1], afterKept, `${form}: then kept again`);
    // Fewer rows: a commit of another count copies and sends them.
    const before = sent[0] + sent[1];
    const n = frame(N - 100);
    assert.equal(n, N - 100);
    assert.ok(sent[0] + sent[1] > before, `${form}: fewer rows are sent`);
    check('fewer rows', N - 100);
  }
});

// N-719 item 2: pre-render's words are a drawn root's (the GPU queue's spriteGbuf: a piece root's once, the roots in draw
// order): commitGbufByRoot gives each instance its root's, by the row words the frame's stream holds (a root's first of
// layer 0, its layers after it), and sends them as commitGbuf sends an instance's words.
test('a keyed batch gives each instance its root\'s words, the roots\' in draw order (N-719 item 2)', async () => {
  const s = await setup(719);
  const order = Uint32Array.from({ length: N }, (_, i) => i).sort(() => s.rng() - 0.5);
  const opts = {
    space: BATCH_SPACE.WORLD, type: s.q.type, indices: order, indexCount: N, depthDenom: N, includeType: -1,
    excludeType0: -1, excludeType1: -1,
  };
  const batch = s.make({ gbuf: true });
  const sent = [0, 0];
  batch._gbufBuffers.forEach((b, r) => {
    b.update = () => {
      sent[r]++;
    };
  });
  batch.setGbufColumns(s.flags, s.selfShadow, s.zIndex);
  const n = batch.upload(s.q, { ...opts });
  assert.equal(n, N);
  assert.equal(batch.gbufPacked, true);
  // No pieces: each instance a root, the roots' words the pack's an instance.
  const roots = Float32Array.from(batch.packedGbuf.subarray(0, n * GPU_GBUF_FLOATS));
  batch.gbufData.fill(-9);
  batch.commitGbufByRoot(roots, n);
  assertWords('a root an instance', batch.gbufData, n, order, s.q.key, s.flags, s.selfShadow, s.zIndex);
  assert.equal(sent[0] + sent[1], 1, 'sent once');
  // Roots of three layers each (the row words of layers 1 and 2 as a piece root's): each layer takes its root's words.
  const packed = Float32Array.from(roots);
  for (let k = 0; k < n; k++) {
    if (k % 3 !== 0) batch.dataU32[k] = ((batch.dataU32[k] & 0xffffff) | ((k % 3) << 24)) >>> 0;
  }
  const words = new Float32Array(Math.ceil(n / 3) * GPU_GBUF_FLOATS).fill(-3);
  for (let g = 0; g * 3 < n; g++) words.set(packed.subarray(g * 3 * GPU_GBUF_FLOATS, (g * 3 + 1) * GPU_GBUF_FLOATS), g * GPU_GBUF_FLOATS);
  batch.commitGbufByRoot(words, n);
  for (let k = 0; k < n; k++) {
    const want = packed.subarray((k - (k % 3)) * GPU_GBUF_FLOATS, (k - (k % 3) + 1) * GPU_GBUF_FLOATS);
    const got = batch.gbufData.subarray(k * GPU_GBUF_FLOATS, (k + 1) * GPU_GBUF_FLOATS);
    if (got[0] !== want[0] || got[1] !== want[1] || got[2] !== want[2]) assert.fail(`instance ${k}: its root's words`);
  }
  assert.equal(sent[0] + sent[1], 2, 'the changed words sent');
  // None: the instances' words zeroed, as commitGbuf(null) does.
  batch.commitGbufByRoot(null, n);
  assert.ok(batch.gbufData.subarray(0, n * GPU_GBUF_FLOATS).every((v) => v === 0));
});

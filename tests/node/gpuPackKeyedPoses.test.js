// DX-ONEPATH step 1 (docs/internal/ONE_PATH_REVIEW.md, "The plan"): what the keyed kernels tell Pixi so a still frame
// sends nothing and a churn frame rewrites its statics densely. Checked on the real kernel (gpuPack.wasm):
// - keyed_pose_diff: the queue's pose columns and (DX-WORLD3D 1b) their lifts, z times the camera's heightScaleY as an
//   f32, against the poses the GPU holds (POSE_BLOCKS blocks of a pose block's floats), by bits a quad of four rows at a
//   time: the quads that changed taken into the held poses and listed as records (the quad, then its four rows' words of
//   each block), their least and greatest, the records stopping at the limit while the held poses take every change; a
//   last quad's rows past the count keep their held words;
// - the by-row keyed pack's extra results: whether the row words and slots it wrote differ from the ones their places
//   held (the pack before's), and the least and greatest key it sent;
// - keyed_held_merge: the held words' texture words put back from the held texture words over a range.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GPU_INDEXED_SLOT_FLOATS, POSE_BLOCKS, makePackContext } from '../../src/render/gpuQueueLayout.js';
import {
  GPU_KEYED_CHANGED, GPU_KEYED_EXTRA_POSES_WORD, GPU_KEYED_EXTRA_STALE_WORD, GPU_KEYED_HELD_WORDS, GPU_KEYED_KEY_WORD,
  GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_ONLY, GPU_KEYED_TEX_WORDS, bindGpuPack, keyedExtraWords,
  keyedHeldMergeWasm, keyedMarksBytes, keyedPoseDiffWasm, keyedPoseTakeWasm, packKeyedRowsByRowWasm, poseBlockWasm, poseZAnyWasm,
  resetKeyedHeld,
} from '../../src/render/gpuPackClient.js';
import { POSE_ROW_FLOATS, poseBlockFloats } from '../../src/render/spriteIndexed.js';

const N = 4097 * 2 + 1; // past two texture rows of a block, its last quad three rows
const ENTITIES = 20000;
const KEY_BASE = ENTITIES;
const HELD_KEYS = KEY_BASE + N;
const KEY_NONE = 0xffffffff;
// DX-WORLD3D 1b: the lift's factor (a heightScaleY that is no power of two, so the f32 product rounds).
const LIFT = Math.fround(0.7071);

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
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N), key: alloc(Uint32Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = (rng() - 0.5) * 9000;
    q.y[i] = (rng() - 0.5) * 9000;
    const a = rng() * 6.283;
    q.rotC[i] = Math.cos(a);
    q.rotS[i] = Math.sin(a);
    q.scaleX[i] = q.scaleY[i] = 1 + rng();
    q.alpha[i] = 1;
    q.tint[i] = (rng() * 0xffffff) >>> 0;
    q.textureId[i] = (rng() * 400) | 0;
    q.anchorX[i] = q.anchorY[i] = 0.5;
    // Sprites keyed by entity (distinct), a twentieth without a key.
    q.key[i] = rng() < 0.05 ? KEY_NONE : i * 2;
    // DX-WORLD3D 1b: a third of the rows above the floor.
    q.z[i] = rng() < 0.33 ? rng() * 300 : 0;
  }
  const block = poseBlockFloats(N);
  const heldPoses = alloc(Float32Array, block * POSE_BLOCKS);
  const records = alloc(Uint32Array, ((N + 3) >>> 2) * GPU_KEYED_POSE_RECORD_WORDS);
  const extra = alloc(Uint32Array, keyedExtraWords(HELD_KEYS));
  const rows = alloc(Uint32Array, N);
  const slots = alloc(Float32Array, N * GPU_INDEXED_SLOT_FLOATS);
  const updates = alloc(Uint32Array, N * GPU_KEYED_ROW_WORDS);
  const texUpdates = alloc(Uint32Array, N * GPU_KEYED_TEX_WORDS);
  const held = alloc(Uint32Array, HELD_KEYS * GPU_KEYED_HELD_WORDS);
  const heldTex = alloc(Uint32Array, HELD_KEYS * 2);
  const marks = alloc(Uint32Array, keyedMarksBytes(N) / 4);
  const order = alloc(Uint32Array, N);
  for (let i = 0; i < N; i++) order[i] = i;
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const resultsByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const b = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, resultsByte });
  const poses = {
    heldByte: heldPoses.byteOffset, block, recordsByte: records.byteOffset, recordCap: (N + 3) >>> 2,
    outByte: extra.byteOffset + GPU_KEYED_EXTRA_POSES_WORD * 4, lift: LIFT, changed: 0, quadMin: 4294967295, quadMax: 0,
    written: 0,
  };
  const keyed = {
    keyBase: KEY_BASE, updatesByte: updates.byteOffset, updates: 0, texUpdatesByte: texUpdates.byteOffset, texUpdates: 0,
    heldByte: held.byteOffset, heldKeys: HELD_KEYS, heldTexByte: heldTex.byteOffset, marksByte: marks.byteOffset,
    markRows: N, extraByte: extra.byteOffset, recordLimit: 4294967295,
  };
  return { rng, q, b, block, heldPoses, records, extra, poses, rows, slots, updates, texUpdates, held, heldTex, order, keyed };
}

const bitsOf = (f) => new Uint32Array(new Float32Array([f]).buffer)[0];

/** The held poses' words of row i in block b. */
function heldWord(s, b, i) {
  return new Uint32Array(s.heldPoses.buffer, s.heldPoses.byteOffset, s.block * POSE_BLOCKS)[b * s.block + i];
}

const COLUMNS = ['x', 'y', 'rotC', 'rotS'];

/** Row i's word in block c as the GPU must hold it: a pose column's bits, or (block 4) its lift, f32(z) times f32(LIFT). */
function queueWord(s, c, i) {
  return c < 4 ? bitsOf(s.q[COLUMNS[c]][i]) : bitsOf(Math.fround(s.q.z[i] * s.poses.lift));
}

test('keyed_pose_diff: every quad from zeros, then none, then only the quads whose rows moved, in order', async () => {
  const s = await setup(1);
  assert.equal(s.block % POSE_ROW_FLOATS, 0, 'a block is whole texture rows');
  assert.ok(keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30));
  const quads = (N + 3) >>> 2;
  assert.equal(s.poses.changed, quads, 'from zeros every quad differs');
  assert.equal(s.poses.written, quads);
  assert.deepEqual([s.poses.quadMin, s.poses.quadMax], [0, quads - 1]);
  for (let i = 0; i < N; i++) {
    for (let c = 0; c < POSE_BLOCKS; c++) {
      if (heldWord(s, c, i) !== queueWord(s, c, i)) assert.fail(`row ${i}: held block ${c} is not the queue's`);
    }
  }
  // The last quad's rows past N keep their held words (zeros).
  for (let i = N; i < quads * 4; i++) for (let c = 0; c < POSE_BLOCKS; c++) assert.equal(heldWord(s, c, i), 0, `row ${i} past the count`);
  // Each record: its quad, three zeros, then each block's four words.
  for (let r = 0; r < quads; r++) {
    const w = s.records.subarray(r * GPU_KEYED_POSE_RECORD_WORDS, (r + 1) * GPU_KEYED_POSE_RECORD_WORDS);
    assert.deepEqual([w[0], w[1], w[2], w[3]], [r, 0, 0, 0], `record ${r}: its quad`);
    for (let c = 0; c < POSE_BLOCKS; c++) {
      for (let j = 0; j < 4; j++) {
        const i = r * 4 + j;
        if (w[4 + c * 4 + j] !== heldWord(s, c, i)) assert.fail(`record ${r}: block ${c} row ${i}`);
      }
    }
  }
  // Nothing moved: nothing changed.
  assert.ok(keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30));
  assert.deepEqual([s.poses.changed, s.poses.written], [0, 0]);
  assert.ok(s.poses.quadMin > s.poses.quadMax, 'no quad');
  // A few rows move (one of them past the second texture row, the last one in the last quad).
  const moved = [5, 6, 400, 4100, N - 1];
  for (const i of moved) s.q.y[i] += 1;
  s.q.rotS[4100] = -s.q.rotS[4100];
  assert.ok(keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30));
  const want = [...new Set(moved.map((i) => i >> 2))].sort((a, b) => a - b);
  assert.equal(s.poses.changed, want.length);
  assert.deepEqual(Array.from({ length: s.poses.written }, (_, r) => s.records[r * GPU_KEYED_POSE_RECORD_WORDS]), want);
  assert.deepEqual([s.poses.quadMin, s.poses.quadMax], [want[0], want[want.length - 1]]);
  for (const i of moved) assert.equal(heldWord(s, 1, i), bitsOf(s.q.y[i]), `row ${i}: its new y held`);
  // DX-WORLD3D 1b: a row that only rises changes its quad, its lift held and sent.
  s.q.z[5001] += 40;
  assert.ok(keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30));
  assert.deepEqual([s.poses.changed, s.poses.written, s.records[0]], [1, 1, 5001 >> 2]);
  assert.equal(heldWord(s, 4, 5001), queueWord(s, 4, 5001));
  assert.equal(s.records[4 + 4 * 4 + (5001 & 3)], queueWord(s, 4, 5001), 'its lift in the record\'s fifth block');
});

test('keyed_pose_diff compares bits: -0 against 0 changes, a NaN that stays does not; the records stop at the limit', async () => {
  const s = await setup(2);
  s.q.x[8] = 0;
  s.q.y[12] = NaN;
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30);
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30);
  assert.equal(s.poses.changed, 0, 'a NaN the queue keeps is held as its bits');
  s.q.x[8] = -0;
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30);
  assert.deepEqual([s.poses.changed, s.records[0]], [1, 2], '-0 is not 0 to the GPU');
  // Ten quads move, three records: every move held all the same.
  for (let r = 0; r < 10; r++) s.q.x[r * 40] += 3;
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 3);
  assert.deepEqual([s.poses.changed, s.poses.written, s.poses.quadMin, s.poses.quadMax], [10, 3, 0, 90]);
  for (let r = 0; r < 10; r++) assert.equal(heldWord(s, 0, r * 40), bitsOf(s.q.x[r * 40]));
});

/** A by-row keyed pack of the queue in `order`'s first n rows (the extra results in s.keyed). */
function packByRow(s, n) {
  const opts = { space: 0, indices: s.order, indexCount: n, depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1 };
  const ctx = makePackContext(s.q, opts, N, {});
  return packKeyedRowsByRowWasm(s.b, s.q, ctx, s.rows, s.slots, s.keyed, N);
}

test('the by-row keyed pack says whether its row words and slots changed, and the keys it sent', async () => {
  const s = await setup(3);
  resetKeyedHeld(s.b.buffer, s.keyed);
  // Every sprite marked (as the emit marks a new one): every row's statics go up from zeros.
  const FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
  for (let i = 0; i < N; i++) if (s.q.key[i] !== KEY_NONE) s.q.key[i] = (s.q.key[i] | GPU_KEYED_CHANGED) >>> 0;
  assert.equal(packByRow(s, N), N);
  for (let i = 0; i < N; i++) if (s.q.key[i] !== KEY_NONE) s.q.key[i] = (s.q.key[i] & ~FLAGS) >>> 0;
  // The keys' extremes are the lists'.
  let lo = 0xffffffff;
  let hi = 0;
  for (let u = 0; u < s.keyed.updates; u++) {
    const key = s.updates[u * GPU_KEYED_ROW_WORDS + GPU_KEYED_KEY_WORD];
    lo = Math.min(lo, key);
    hi = Math.max(hi, key);
  }
  assert.ok(s.keyed.updates > N * 0.9);
  assert.deepEqual([s.keyed.keyMin, s.keyed.keyMax], [lo, hi]);
  // The same queue again: the stream is the one its places hold, and nothing was sent.
  assert.equal(packByRow(s, N), N);
  assert.equal(s.keyed.streamChanged, false, 'the same rows and slots');
  assert.equal(s.keyed.updates, 0);
  assert.ok(s.keyed.keyMin > s.keyed.keyMax, 'no key sent');
  // A texture-only mark on a sprite: one texture update, its key the range.
  let r = 77;
  while (s.q.key[r] === KEY_NONE) r++;
  s.q.key[r] = (s.q.key[r] | GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
  s.q.textureId[r] = 401;
  packByRow(s, N);
  assert.equal(s.keyed.streamChanged, false, 'a mark is not the stream');
  assert.deepEqual([s.keyed.updates, s.keyed.texUpdates, s.keyed.keyMin, s.keyed.keyMax], [0, 1, r * 2, r * 2]);
  // Two rows swap places in the order: the stream changed.
  s.order[10] = 11;
  s.order[11] = 10;
  packByRow(s, N);
  assert.equal(s.keyed.streamChanged, true, 'the row words moved');
  packByRow(s, N);
  assert.equal(s.keyed.streamChanged, false);
  // A row takes another key: its slot changed.
  s.q.key[300] = 7;
  packByRow(s, N);
  assert.equal(s.keyed.streamChanged, true, 'a slot moved');
  // Without the results' region it says nothing: changed, every key.
  s.keyed.extraByte = 0;
  packByRow(s, N);
  assert.deepEqual([s.keyed.streamChanged, s.keyed.keyMin, s.keyed.keyMax], [true, 0, HELD_KEYS - 1]);
});

test('E-PACKSTILL: the plain rows write nothing while their places hold them, then all: the words and the stream bit as always', async () => {
  for (const byQueue of [false, true]) {
    const s = await setup(byQueue ? 11 : 12);
    resetKeyedHeld(s.b.buffer, s.keyed);
    const pack = () => {
      const opts = byQueue
        ? { space: 0, depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1 }
        : { space: 0, indices: s.order, indexCount: N, depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1 };
      return packKeyedRowsByRowWasm(s.b, s.q, makePackContext(s.q, opts, N, {}), s.rows, s.slots, s.keyed, N);
    };
    const slotBits = new Uint32Array(s.slots.buffer, s.slots.byteOffset, N);
    // What the pack must leave: each place's queue row and its key as a float (a keyless row's: keyBase + its place).
    const expected = () => {
      const rows = [];
      const slots = [];
      for (let k = 0; k < N; k++) {
        const i = byQueue ? k : s.order[k];
        const key = s.q.key[i] & 0x3fffffff;
        rows.push(i);
        slots.push(bitsOf(key >= KEY_BASE ? KEY_BASE + k : key));
      }
      return [rows, slots];
    };
    // Whole quads from the start, past a keyless row, the last whole quad, the last row alone (N % 4 is 1), both ends.
    let keyless = N >> 1;
    while (s.q.key[byQueue ? keyless : s.order[keyless]] !== KEY_NONE) keyless++;
    const change = (k) => {
      if (byQueue) s.q.key[k] = s.q.key[k] === 19999 ? 19998 : 19999;
      else {
        const j = k === N - 1 ? k - 1 : k + 1;
        const t = s.order[k];
        s.order[k] = s.order[j];
        s.order[j] = t;
      }
    };
    const steps = [[], [1], [], [keyless + 5], [], [(N & ~3) - 2], [N - 1], [], [0, N - 1], [keyless - 1, keyless + 1]];
    assert.equal(pack(), N);
    for (const at of steps) {
      for (const k of at) change(k);
      const before = [Array.from(s.rows), Array.from(slotBits)];
      const [rows, slots] = expected();
      assert.equal(pack(), N);
      const name = `${byQueue ? 'queue order' : 'index list'}, changed at ${at.join(' ') || 'none'}`;
      assert.deepEqual(Array.from(s.rows), rows, `${name}: the row words`);
      assert.deepEqual(Array.from(slotBits), slots, `${name}: the slots`);
      const moved = rows.some((w, k) => w !== before[0][k]) || slots.some((w, k) => w !== before[1][k]);
      assert.equal(s.keyed.streamChanged, moved, `${name}: the stream bit`);
      assert.equal(moved, at.length > 0, `${name}: the step moves the stream or not`);
    }
  }
});

test('E-686: a stream that keeps moving, stops and starts again, marked rows among it: each frame\'s words and stream bit', async () => {
  for (const byQueue of [false, true]) {
    const s = await setup(byQueue ? 13 : 14);
    resetKeyedHeld(s.b.buffer, s.keyed);
    const rng = mulberry32(686);
    const pack = () => {
      const opts = byQueue
        ? { space: 0, depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1 }
        : { space: 0, indices: s.order, indexCount: N, depthDenom: N, includeType: -1, excludeType0: -1, excludeType1: -1 };
      return packKeyedRowsByRowWasm(s.b, s.q, makePackContext(s.q, opts, N, {}), s.rows, s.slots, s.keyed, N);
    };
    const slotBits = new Uint32Array(s.slots.buffer, s.slots.byteOffset, N);
    const rowAt = (k) => (byQueue ? k : s.order[k]);
    const expected = () => {
      const rows = [];
      const slots = [];
      for (let k = 0; k < N; k++) {
        const key = s.q.key[rowAt(k)] & 0x3fffffff;
        rows.push(rowAt(k));
        slots.push(bitsOf(key >= KEY_BASE ? KEY_BASE + k : key));
      }
      return [rows, slots];
    };
    // Place k's words change: its key (queue order), or it and place k + 1 swap rows (index list).
    const move = (k) => {
      if (byQueue) s.q.key[k] = (s.q.key[k] & 0x3fffffff) === 19999 ? 19998 : 19999;
      else {
        const t = s.order[k];
        s.order[k] = s.order[k + 1];
        s.order[k + 1] = t;
      }
    };
    // A keyless row's place whose block's next place is in the same block: moving that next place makes the frame's first
    // difference in a block the pack takes a row at a time, before any plain block.
    let keylessAt = 4;
    while (s.q.key[rowAt(keylessAt)] !== KEY_NONE || (keylessAt & 3) === 3) keylessAt++;
    // Each frame's kind: m moves places across the stream (one in the first block), k moves only the place after a keyless
    // row, e only the last place, s nothing. Every frame marks a few rows (their blocks go a row at a time), the frame
    // after unmarks them: neither moves the stream.
    let marked = [];
    assert.equal(pack(), N);
    for (const [f, kind] of [...'ssmmmmmsmsskmkseemmmss'].entries()) {
      for (const i of marked) s.q.key[i] = (s.q.key[i] & ~GPU_KEYED_CHANGED) >>> 0;
      marked = [];
      const used = new Set();
      const at = kind === 'm' ? [1] : kind === 'k' ? [keylessAt + 1] : kind === 'e' ? [N - 2] : [];
      if (kind === 'm') {
        for (let c = 0; c < 6; c++) {
          const k = 4 + ((rng() * (N - 8)) | 0);
          if (!used.has(k - 1) && !used.has(k) && !used.has(k + 1)) at.push(k);
          used.add(k);
        }
      }
      // The last place alone, queue order: its key; index list: it and the place before swap.
      if (kind === 'e' && byQueue) at[0] = N - 1;
      const before = [Array.from(s.rows), Array.from(slotBits)];
      for (const k of at) move(k);
      for (let c = 0; c < 5; c++) {
        const i = (rng() * N) | 0;
        if (s.q.key[i] === KEY_NONE || (s.q.key[i] & GPU_KEYED_CHANGED) !== 0) continue;
        s.q.key[i] = (s.q.key[i] | GPU_KEYED_CHANGED) >>> 0;
        marked.push(i);
      }
      const [rows, slots] = expected();
      assert.equal(pack(), N);
      const name = `${byQueue ? 'queue order' : 'index list'}, frame ${f} (${kind})`;
      assert.deepEqual(Array.from(s.rows), rows, `${name}: the row words`);
      assert.deepEqual(Array.from(slotBits), slots, `${name}: the slots`);
      const moved = rows.some((w, k) => w !== before[0][k]) || slots.some((w, k) => w !== before[1][k]);
      assert.equal(moved, kind !== 's', `${name}: the frame moves the stream or not`);
      assert.equal(s.keyed.streamChanged, moved, `${name}: the stream bit`);
    }
  }
});

test('keyed_held_merge puts the held texture words back over a range, and only there', async () => {
  const s = await setup(4);
  const rng = mulberry32(44);
  for (let i = 0; i < s.held.length; i++) s.held[i] = (rng() * 0xffffffff) >>> 0;
  for (let i = 0; i < s.heldTex.length; i++) s.heldTex[i] = (rng() * 0xffffffff) >>> 0;
  const before = Uint32Array.from(s.held);
  // Without the stale rows (no results' region): every key of the range.
  keyedHeldMergeWasm(s.b, { ...s.keyed, extraByte: 0 }, 1024, 3072);
  for (let k = 0; k < HELD_KEYS; k++) {
    for (let w = 0; w < GPU_KEYED_HELD_WORDS; w++) {
      const inRange = k >= 1024 && k < 3072;
      const want = inRange && w === 6 ? s.heldTex[k * 2] : inRange && w === 4 ? s.heldTex[k * 2 + 1] : before[k * GPU_KEYED_HELD_WORDS + w];
      if (s.held[k * GPU_KEYED_HELD_WORDS + w] !== want) assert.fail(`key ${k} word ${w}`);
    }
  }
  // Without held texture words there is nothing to put back.
  const kept = Uint32Array.from(s.held);
  keyedHeldMergeWasm(s.b, { ...s.keyed, heldTexByte: 0 }, 0, HELD_KEYS);
  assert.deepEqual(s.held, kept);
});

test('keyed_held_merge with the stale rows merges only the texture rows a texture word went stale in, and clears them', async () => {
  const s = await setup(5);
  const rng = mulberry32(55);
  for (let i = 0; i < s.held.length; i++) s.held[i] = (rng() * 0xffffffff) >>> 0;
  for (let i = 0; i < s.heldTex.length; i++) s.heldTex[i] = (rng() * 0xffffffff) >>> 0;
  const before = Uint32Array.from(s.held);
  const stale = s.extra.subarray(GPU_KEYED_EXTRA_STALE_WORD);
  stale.fill(0);
  stale[0] = 1 << 2; // texture row 2: keys 2048..3071
  keyedHeldMergeWasm(s.b, s.keyed, 0, 4096);
  for (let key = 0; key < 4096; key++) {
    const inRow = key >= 2048 && key < 3072;
    for (let w = 0; w < GPU_KEYED_HELD_WORDS; w++) {
      const want = inRow && w === 6 ? s.heldTex[key * 2] : inRow && w === 4 ? s.heldTex[key * 2 + 1] : before[key * GPU_KEYED_HELD_WORDS + w];
      if (s.held[key * GPU_KEYED_HELD_WORDS + w] !== want) assert.fail(`key ${key} word ${w}`);
    }
  }
  assert.equal(stale[0], 0, 'the row is no longer stale');
});

test('the keyed pack lists records up to its limit, sends the rest into the held words alone, and marks stale rows', async () => {
  const s = await setup(6);
  resetKeyedHeld(s.b.buffer, s.keyed);
  s.extra.fill(0);
  const FLAGS = (GPU_KEYED_CHANGED | GPU_KEYED_TEX_ONLY) >>> 0;
  for (let i = 0; i < N; i++) if (s.q.key[i] !== KEY_NONE) s.q.key[i] = (s.q.key[i] | GPU_KEYED_CHANGED) >>> 0;
  // Every row sends (from zeros); the records stop at 100.
  s.keyed.recordLimit = 100;
  packByRow(s, N);
  assert.equal(s.keyed.updates + s.keyed.texUpdates, 100, 'the records listed');
  assert.ok(s.keyed.over > N * 0.9, `the rest past them (${s.keyed.over})`);
  // The held words hold every row's statics all the same: the same pack again, unlimited, sends nothing.
  for (let i = 0; i < N; i++) if (s.q.key[i] !== KEY_NONE) s.q.key[i] = (s.q.key[i] & ~FLAGS) >>> 0;
  s.keyed.recordLimit = 4294967295;
  packByRow(s, N);
  assert.deepEqual([s.keyed.updates, s.keyed.texUpdates, s.keyed.over], [0, 0, 0], 'the held words took every send');
  // Texture-only marks: listed ones and one past the limit go stale in their rows; a full update does not.
  const stale = s.extra.subarray(GPU_KEYED_EXTRA_STALE_WORD);
  stale.fill(0);
  const sprites = [];
  for (let i = 0; i < N && sprites.length < 3; i += 997) {
    if (s.q.key[i] === KEY_NONE) continue;
    sprites.push(i);
    s.q.key[i] = (s.q.key[i] | FLAGS) >>> 0;
    s.q.textureId[i] = 500 + sprites.length;
  }
  s.keyed.recordLimit = 2;
  packByRow(s, N);
  assert.deepEqual([s.keyed.texUpdates, s.keyed.over], [2, 1], 'two listed, one past the limit');
  const rowsOf = sprites.map((i) => (s.q.key[i] & ~FLAGS) >>> 10);
  for (const r of rowsOf) assert.equal((stale[r >> 5] >>> (r & 31)) & 1, 1, `row ${r} stale`);
  // Merged, the held words carry the new texture words.
  keyedHeldMergeWasm(s.b, s.keyed, 0, HELD_KEYS & ~1023);
  for (const i of sprites) {
    const key = (s.q.key[i] & ~FLAGS) >>> 0;
    assert.equal(s.held[key * GPU_KEYED_HELD_WORDS + 6], bitsOf(s.q.textureId[i]), `key ${key}'s texture word`);
  }
});

test('keyed_pose_take copies the queue\'s poses into the held poses and reports every quad', async () => {
  const s = await setup(7);
  assert.ok(keyedPoseTakeWasm(s.b, s.q, N, s.poses));
  const quads = (N + 3) >>> 2;
  assert.deepEqual([s.poses.changed, s.poses.quadMin, s.poses.quadMax, s.poses.written], [quads, 0, quads - 1, 0]);
  for (let i = 0; i < N; i++) {
    for (let c = 0; c < POSE_BLOCKS; c++) {
      if (heldWord(s, c, i) !== queueWord(s, c, i)) assert.fail(`row ${i}: held block ${c}`);
    }
  }
  // The diff after it finds nothing.
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30);
  assert.equal(s.poses.changed, 0);
});

// N-536: a frame whose rows all stand on the floor, onto lifts the GPU holds as zeros, compares and sends four blocks.
test('pose_z_any finds a z anywhere (a -0 too); keyed_pose_diff_flat and keyed_pose_take_flat are the five-block kernels on the floor', async () => {
  const floor = await setup(4);
  const lifted = await setup(4);
  for (const s of [floor, lifted]) s.q.z.fill(0);
  assert.equal(poseZAnyWasm(floor.b, floor.q, N), false);
  for (const i of [0, 17, N - 1]) {
    floor.q.z[i] = -0;
    assert.equal(poseZAnyWasm(floor.b, floor.q, N), true, `a -0 at row ${i}`);
    assert.equal(poseZAnyWasm(floor.b, floor.q, i), false, `rows before ${i}`);
    floor.q.z[i] = 0;
  }
  const flatSnapshot = (s) => ({
    out: [s.poses.changed, s.poses.quadMin, s.poses.quadMax, s.poses.written],
    held: Array.from(new Uint32Array(s.heldPoses.buffer, s.heldPoses.byteOffset, s.block * POSE_BLOCKS)),
    records: Array.from(s.records.subarray(0, s.poses.written * GPU_KEYED_POSE_RECORD_WORDS)),
  });
  // From zeros, then a still frame, then a few rows moved: the same results, held poses and records as the five-block diff.
  const steps = [() => {}, () => {}, () => { for (const i of [3, 900, 4100, N - 1]) { floor.q.x[i] += 2; lifted.q.x[i] += 2; } }];
  for (const [k, step] of steps.entries()) {
    step();
    assert.ok(keyedPoseDiffWasm(floor.b, floor.q, N, floor.poses, 1 << 30, true));
    assert.ok(keyedPoseDiffWasm(lifted.b, lifted.q, N, lifted.poses, 1 << 30, false));
    assert.deepEqual(flatSnapshot(floor), flatSnapshot(lifted), `diff step ${k}`);
  }
  // A frame whose rows shifted: the same held poses as keyed_pose_take, the lift block untouched (zeros).
  for (const s of [floor, lifted]) s.q.y.reverse();
  assert.ok(keyedPoseTakeWasm(floor.b, floor.q, N, floor.poses, true));
  assert.ok(keyedPoseTakeWasm(lifted.b, lifted.q, N, lifted.poses, false));
  assert.deepEqual(flatSnapshot(floor), flatSnapshot(lifted), 'take');
});

// E-684: the blocks a frame changed, and the blocks one at a time while some of them move.
test('E-684: the diffs name the blocks their quads changed; a block alone, compared or taken, leaves what the four at once leave', async () => {
  const s = await setup(9);
  s.q.z.fill(0);
  assert.ok(keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30, true));
  assert.equal(s.poses.blocks, 0b1111, 'from zeros: the four');
  for (const i of [5, 4001, N - 1]) s.q.y[i] += 1;
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30, true);
  assert.deepEqual([s.poses.changed, s.poses.blocks], [3, 0b10], 'y alone');
  keyedPoseDiffWasm(s.b, s.q, N, s.poses, 1 << 30, true);
  assert.deepEqual([s.poses.changed, s.poses.blocks], [0, 0], 'still');
  // The five-block diff names the lift too, and a take names every block it took.
  const l = await setup(9);
  keyedPoseDiffWasm(l.b, l.q, N, l.poses, 1 << 30, false);
  assert.equal(l.poses.blocks, 0b11111);
  l.q.z[8] += 1;
  keyedPoseDiffWasm(l.b, l.q, N, l.poses, 1 << 30, false);
  assert.deepEqual([l.poses.changed, l.poses.blocks], [1, 0b10000], 'a lift alone');
  keyedPoseTakeWasm(l.b, l.q, N, l.poses, false);
  assert.equal(l.poses.blocks, 0b11111);
  keyedPoseTakeWasm(s.b, s.q, N, s.poses, true);
  assert.equal(s.poses.blocks, 0b1111);
  // One block at a time against the four at once: the same held poses each step; each block's quads that changed, the
  // least and the greatest, as a reference counts them (a take reports every quad).
  const one = await setup(5);
  const four = await setup(5);
  for (const t of [one, four]) t.q.z.fill(0);
  const quads = (N + 3) >>> 2;
  const heldOf = (t) => Array.from(new Uint32Array(t.heldPoses.buffer, t.heldPoses.byteOffset, t.block * 4));
  const steps = [
    ['from zeros', () => {}],
    ['a run of x', (t) => { for (let i = 300; i < 2900; i++) t.q.x[i] += 0.5; }],
    ['a few turn', (t) => { for (const i of [0, 1, 4097, N - 1]) { t.q.rotC[i] = -t.q.rotC[i]; t.q.rotS[i] = 0.25; } }],
    ['every x and y', (t) => { for (let i = 0; i < N; i++) { t.q.x[i] += 1; t.q.y[i] -= 1; } }],
    ['still', () => {}],
  ];
  for (const [name, step] of steps) {
    const before = heldOf(one);
    step(one);
    step(four);
    assert.ok(keyedPoseDiffWasm(four.b, four.q, N, four.poses, 1 << 30, true));
    for (let b = 0; b < 4; b++) {
      // x is taken whenever it changed in the step before (as a moving block would be); the others compared.
      const take = b === 0 && name === 'every x and y';
      assert.ok(poseBlockWasm(one.b, one.q, b, N, one.poses, take), `${name}: block ${b}`);
      let changed = 0;
      let lo = 4294967295;
      let hi = 0;
      for (let g = 0; g < quads; g++) {
        let differs = take;
        for (let j = 0; j < 4 && g * 4 + j < N; j++) differs ||= before[b * one.block + g * 4 + j] !== bitsOf(one.q[COLUMNS[b]][g * 4 + j]);
        if (!differs) continue;
        changed++;
        lo = Math.min(lo, g);
        hi = g;
      }
      assert.deepEqual([one.poses.changed, one.poses.quadMin, one.poses.quadMax, one.poses.written, one.poses.blocks],
        [changed, lo, hi, 0, changed ? 1 << b : 0], `${name}: block ${b}'s quads`);
    }
    assert.deepEqual(heldOf(one), heldOf(four), `${name}: the held poses`);
  }
  // The lift is no block of these: refused, nothing done.
  assert.equal(poseBlockWasm(one.b, one.q, 4, N, one.poses, false), false);
});

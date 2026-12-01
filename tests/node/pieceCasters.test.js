// DX-GPUANIM phase 6: the pieces the CPU expands cast as the GPU path casts a root's layers (preRenderEmit.c
// piece_casters, the emit's half, is tested in preRenderEmitPieceRoots.test.js). The full sun rows' half:
// - gpuPack.c pack_piece_casters: a listed piece (a character's first, the one caster the lists count) stands on its
//   root's ground (x, y less its shadow offsets) with the piece cast code; its character's other pieces (the queue rows
//   after it whose height is negated) are packed after the listed rows, on the ground, their height positive, and the
//   first names them in its tile offsets; GPU roots and plain rows stay as the pack wrote them; the capacity cuts;
// - gpuShadowCasters.js expandPieceStampRows: a lamp's stamp row of such a character takes its other pieces' sun rows,
//   each under the stamp row's light, whole characters up to the capacity.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAST_CODE_PIECE, GPU_CASTER_FLOATS, GPU_CASTER_LIGHT_FLOAT, PIECE_ROW_COUNT, PIECE_ROW_FIRST, makePackContext,
} from '../../src/render/gpuQueueLayout.js';
import { bindGpuPack, packInstancedRowsWasm, packPieceCastersWasm } from '../../src/render/gpuPackClient.js';
import { compactShadowCasterIndices, expandPieceStampRows } from '../../src/render/gpuShadowCasters.js';

const N = 48;
const F = GPU_CASTER_FLOATS;
const PIECE_DEPTH = -((CAST_CODE_PIECE | (255 << 7)) + 1);

/**
 * A queue of N rows: sprites, characters the emit expanded (a first row with the height, the rest with it negated,
 * offsets from the ground), a GPU root (texture 0xffff) and a character that does not cast.
 * @returns the kernel, the columns and the characters ({ first, rows, h, gx, gy })
 */
async function setup() {
  const memory = new WebAssembly.Memory({ initial: 32, maximum: 256, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return v;
  };
  const f32 = () => alloc(Float32Array, N);
  const q = {
    count: N, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), alpha: f32(),
    tint: alloc(Uint32Array, N), textureId: alloc(Uint16Array, N), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, N), repeatY: alloc(Uint16Array, N), tileMulX: f32(), tileMulY: f32(),
    tileOffsetU: alloc(Uint32Array, N), tileOffsetV: alloc(Uint32Array, N),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, N),
  };
  for (let i = 0; i < N; i++) {
    q.x[i] = 10 + i * 7.25;
    q.y[i] = 400 - i * 3.5;
    q.scaleX[i] = i % 4 === 0 ? -0.5 : 0.75;
    q.scaleY[i] = 0.5;
    q.rotC[i] = Math.cos(i * 0.4);
    q.rotS[i] = Math.sin(i * 0.4);
    q.alpha[i] = 1;
    q.tint[i] = 0x123456;
    q.textureId[i] = 200 + i;
    q.anchorX[i] = 0.25;
    q.anchorY[i] = 0.75;
    q.shadowH[i] = i % 3 === 0 ? 0 : 1.5;
    q.shadowOffX[i] = 0.125;
    q.shadowOffY[i] = -0.25;
  }
  // The characters, each a run of type-6 rows from `first`.
  const chars = [
    { first: 4, rows: 5, h: 2, gx: 50.5, gy: 300.25 },
    { first: 9, rows: 1, h: 0.5, gx: -20, gy: 30 },
    { first: 12, rows: 4, h: 1.25, gx: 200, gy: 100 },
    { first: 20, rows: 3, h: 0, gx: 0, gy: 0 }, // does not cast
    { first: 30, rows: 6, h: 3, gx: 75, gy: 260 },
  ];
  for (const c of chars) {
    for (let r = c.first; r < c.first + c.rows; r++) {
      q.type[r] = 6;
      q.shadowH[r] = c.h > 0 ? (r === c.first ? c.h : -c.h) : 0;
      q.shadowOffX[r] = c.h > 0 ? Math.fround(q.x[r] - c.gx) : 0;
      q.shadowOffY[r] = c.h > 0 ? Math.fround(q.y[r] - c.gy) : 0;
    }
  }
  // A GPU root among them: one row, texture 0xffff (it casts from keyed rows only).
  q.type[25] = 6;
  q.textureId[25] = 0xffff;
  q.shadowH[25] = 1;
  const sun = alloc(Float32Array, N * F);
  const idx = new Uint32Array(N);
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = (top = (top + 63) & ~63);
  top += N * 4;
  const particlesByte = (top = (top + 63) & ~63);
  top += 16 + 16 * 8;
  const b = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: N, particlesByte, inverseByte: 0 });
  /** The sun rows as pre-render packs them: the casters listed, packed, then the pieces (at most `cap` rows). */
  const pack = (cap = N) => {
    sun.fill(-7);
    const n = compactShadowCasterIndices(q.shadowH, q.type, N, idx);
    const ctx = makePackContext(q, { indices: idx, indexCount: n, type: q.type, depthDenom: N }, cap, {});
    const listed = packInstancedRowsWasm(b, q, ctx, sun, F, cap, true);
    const plain = sun.slice(0, listed * F);
    const more = packPieceCastersWasm(b, q, ctx, sun, listed, cap);
    return { listed, more, plain, idx: idx.slice(0, n) };
  };
  return { q, chars, sun, pack };
}

const row = (rows, k) => [...rows.subarray(k * F, (k + 1) * F)];

test('the listed casters count each character once; its first piece stands on the ground with the piece code', async () => {
  const { q, chars, sun, pack } = await setup();
  const { listed, idx, plain } = pack();
  const casting = chars.filter((c) => c.h > 0);
  for (const c of casting) {
    assert.deepEqual([...idx].filter((i) => i >= c.first && i < c.first + c.rows), [c.first], `character at ${c.first}: one caster`);
  }
  for (const c of chars.filter((c) => c.h === 0)) assert.ok(![...idx].some((i) => i >= c.first && i < c.first + c.rows));
  for (let k = 0; k < listed; k++) {
    const i = idx[k];
    const c = casting.find((x) => x.first === i);
    const got = row(sun, k);
    const want = row(plain, k);
    if (c === undefined) {
      assert.deepEqual(got, want, `row ${i} (type ${q.type[i]}, texture ${q.textureId[i]}): as the pack wrote it`);
      continue;
    }
    assert.equal(got[0], Math.fround(q.x[i] - q.shadowOffX[i]), `character at ${i}: x on the ground`);
    assert.equal(got[1], Math.fround(q.y[i] - q.shadowOffY[i]), `character at ${i}: y on the ground`);
    assert.ok(Math.abs(got[0] - c.gx) < 1e-3 && Math.abs(got[1] - c.gy) < 1e-3);
    assert.equal(got[8], PIECE_DEPTH, 'the piece cast code, full opacity');
    assert.equal(got[15], c.h);
    assert.deepEqual(got.slice(16, 18), [q.shadowOffX[i], q.shadowOffY[i]], 'its offset from the ground');
    for (const f of [2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 18, 19, 20, 21]) assert.equal(got[f], want[f], `float ${f} as packed`);
  }
});

test('a character\'s other pieces go after the listed rows, on the ground, named by its first', async () => {
  const { q, chars, sun, pack } = await setup();
  const { listed, more, idx } = pack();
  const casting = chars.filter((c) => c.h > 0);
  assert.equal(more, casting.reduce((sum, c) => sum + c.rows - 1, 0), 'every other piece of the casting characters');
  let at = listed;
  for (const c of casting) {
    const k = [...idx].indexOf(c.first);
    const lead = row(sun, k);
    assert.deepEqual([lead[PIECE_ROW_FIRST], lead[PIECE_ROW_COUNT]], [at, c.rows - 1], `character at ${c.first}: its rows`);
    for (let j = 1; j < c.rows; j++, at++) {
      const r = c.first + j;
      const got = row(sun, at);
      assert.equal(got[0], Math.fround(q.x[r] - q.shadowOffX[r]), `piece ${r}: x on the ground`);
      assert.equal(got[1], Math.fround(q.y[r] - q.shadowOffY[r]), `piece ${r}: y on the ground`);
      assert.deepEqual(got.slice(2, 8), [q.scaleX[r], q.scaleY[r], q.anchorX[r], q.anchorY[r], q.rotC[r], q.rotS[r]].map(Math.fround));
      assert.equal(got[8], PIECE_DEPTH);
      assert.equal(got[10], q.textureId[r], `piece ${r}: its frame`);
      assert.equal(got[15], c.h, `piece ${r}: the height, positive`);
      assert.deepEqual(got.slice(16), [q.shadowOffX[r], q.shadowOffY[r], 0, 0, 0, 0]);
    }
  }
  assert.ok(sun.subarray(at * F).every((v) => v === -7), 'nothing past them');
});

test('a hidden piece (alpha byte 0) casts nothing, as the GPU skips such a layer; a hidden first one still counts', async () => {
  const { q, chars, sun, pack } = await setup();
  const [, , c, , e] = chars;
  q.alpha[c.first] = 0; // the first piece: its row stays, with no size
  q.alpha[e.first + 1] = 0.001; // rounds to a byte of 0
  q.alpha[e.first + 3] = 0;
  q.alpha[e.first + 4] = 0.003; // a byte of 1: it casts
  const { listed, more, idx } = pack();
  const kc = [...idx].indexOf(c.first);
  assert.ok(kc >= 0, 'the hidden first piece is still its character\'s caster');
  const first = row(sun, kc);
  assert.deepEqual(first.slice(2, 4), [0, 0], 'no size: it draws nothing');
  assert.equal(first[PIECE_ROW_COUNT], c.rows - 1, 'its other pieces cast');
  const ke = [...idx].indexOf(e.first);
  const head = row(sun, ke);
  assert.equal(head[PIECE_ROW_COUNT], e.rows - 1 - 2, 'two hidden pieces left out');
  const taken = [];
  for (let j = 0; j < head[PIECE_ROW_COUNT]; j++) taken.push(row(sun, head[PIECE_ROW_FIRST] + j)[10] - 200);
  assert.deepEqual(taken, [e.first + 2, e.first + 4, e.first + 5], 'the visible ones, in order');
  assert.equal(more, chars.filter((x) => x.h > 0).reduce((sum, x) => sum + x.rows - 1, 0) - 2);
  assert.ok(sun.subarray((listed + more) * F).every((v) => v === -7), 'nothing written past them');
});

test('the capacity cuts a character\'s other pieces, and its first says how many went', async () => {
  const { chars, sun, pack } = await setup();
  const full = pack();
  const cap = full.listed + 6;
  const { listed, more, idx } = pack(cap);
  assert.equal(listed, full.listed);
  assert.equal(more, 6);
  const [a, b, c] = chars.filter((x) => x.h > 0);
  const counts = [a, b, c].map((x) => row(sun, [...idx].indexOf(x.first))[PIECE_ROW_COUNT]);
  // In the queue's order: a's 4, b's none, c's 3 (2 fit), the last one's none.
  assert.deepEqual(counts, [a.rows - 1, 0, 2]);
  assert.ok(sun.subarray(cap * F).every((v) => v === -7), 'nothing past the capacity');
});

test('a lamp\'s stamp row of a character takes its other pieces under its light; whole characters up to the capacity', () => {
  // Sun rows: 2 listed (a sprite, a character's first piece) and the character's 3 other pieces after them.
  const sun = new Float32Array(8 * F);
  for (let k = 0; k < 5; k++) for (let f = 0; f < F; f++) sun[k * F + f] = 100 * k + f;
  sun[1 * F + 8] = PIECE_DEPTH;
  sun[1 * F + PIECE_ROW_FIRST] = 2;
  sun[1 * F + PIECE_ROW_COUNT] = 3;
  // Stamp rows: the sprite and the character under lamp A, the character under lamp B, a row with no pieces.
  const stamp = new Float32Array(4 * F);
  const copyRow = (k, from, light) => {
    for (let f = 0; f < GPU_CASTER_LIGHT_FLOAT; f++) stamp[k * F + f] = sun[from * F + f];
    stamp.set(light, k * F + GPU_CASTER_LIGHT_FLOAT);
  };
  copyRow(0, 0, [1, 2, 3, 0.5]);
  copyRow(1, 1, [1, 2, 3, 0.75]);
  copyRow(2, 1, [7, 8, 9, 1]);
  copyRow(3, 0, [7, 8, 9, 1]);
  const tiles = [0, 0, 4, 4];
  const out = new Float32Array(16 * F);
  const n = expandPieceStampRows(out, stamp, 4, sun, tiles, 16);
  assert.equal(n, 1 + 4 + 4 + 1);
  const at = (k) => [...out.subarray(k * F, (k + 1) * F)];
  const lit = (from, light) => [...sun.subarray(from * F, from * F + GPU_CASTER_LIGHT_FLOAT), ...light];
  assert.deepEqual(at(0), lit(0, [1, 2, 1, 0.5]), 'a plain row, its tile + 1 in the light\'s z');
  assert.deepEqual(at(1), [...stamp.subarray(F, F + GPU_CASTER_LIGHT_FLOAT), 1, 2, 1, 0.75], 'the character\'s stamp row');
  for (let j = 0; j < 3; j++) assert.deepEqual(at(2 + j), lit(2 + j, [1, 2, 1, 0.75]), `its piece ${j} under lamp A`);
  for (let j = 0; j < 3; j++) assert.deepEqual(at(6 + j), lit(2 + j, [7, 8, 5, 1]), `its piece ${j} under lamp B`);
  assert.deepEqual(at(9), lit(0, [7, 8, 5, 1]));
  // A capacity that cuts the second character: it goes whole or not at all, and the rows after it with it.
  assert.equal(expandPieceStampRows(out, stamp, 4, sun, tiles, 8), 5);
  // Counts that name rows past the sun rows are read as none.
  stamp[2 * F + PIECE_ROW_FIRST] = 6;
  assert.equal(expandPieceStampRows(out, stamp, 4, sun, tiles, 16), 1 + 4 + 1 + 1);
});

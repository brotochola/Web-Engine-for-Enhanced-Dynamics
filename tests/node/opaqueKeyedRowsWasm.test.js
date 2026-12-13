// E-479: the opaque pass's rows of a by-row keyed frame, from the kernel (gpuPack.c opaque_keyed_rows): the rows the
// JavaScript it replaced wrote (tests/reference/opaqueKeyedRowsJs.mjs), bit for bit, whatever is opaque, and their cover.
import test from 'node:test';
import assert from 'node:assert/strict';

import { opaqueKeyedRowsWasm, opaqueKeyedSlotsWasm } from '../../src/render/gpuPackClient.js';
import { OPAQUE_FRAME_MASK } from '../../src/render/opaquePass.js';
import { runOpaqueRowsJs, runOpaqueSlotsJs, setupOpaqueRows } from '../bench/opaqueKeyedRowsMicrobench.mjs';
import { buildOpaqueKeyedSlots } from '../reference/opaqueKeyedRowsJs.mjs';

const bits = (a, n) => Array.from(new Uint32Array(a.buffer, a.byteOffset, n));

/** Both builders on `s`'s first `n` slots: the same count and rows; the covers within the kernel's float32 sums. */
function same(s, n, what) {
  const m = runOpaqueRowsJs(s, n);
  const cover = s.cover[0];
  const rows = bits(s.out, m * 3);
  s.outShared.fill(-7);
  s.cover[0] = -1;
  const got = opaqueKeyedRowsWasm(s.pack, s.q, s.rows, s.slots, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.outShared, s.cover);
  assert.equal(got, m, `${what}: rows`);
  assert.deepEqual(bits(s.outShared, m * 3), rows, `${what}: the rows`);
  assert.ok(Math.abs(s.cover[0] - cover) <= 1e-6 * Math.max(1, cover), `${what}: cover ${s.cover[0]} against ${cover}`);
  // Without a cover asked for: the same rows, the cover left alone.
  s.outShared.fill(-7);
  s.cover[0] = -1;
  assert.equal(opaqueKeyedRowsWasm(s.pack, s.q, s.rows, s.slots, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.outShared, null), m);
  assert.deepEqual(bits(s.outShared, m * 3), rows, `${what}: the rows without a cover`);
  assert.equal(s.cover[0], -1);
  return m;
}

test('the kernel writes the rows the JavaScript did, at every count of slots', async () => {
  for (const kind of ['bunny', 'mixed', 'none']) {
    const s = await setupOpaqueRows({ n: 2000, kind, seed: 0x91 });
    for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 63, 64, 65, 1999, 2000]) same(s, n, `${kind} ${n}`);
  }
});

test('an alpha at the packed 255 line, past 1, below 0 and NaN', async () => {
  const s = await setupOpaqueRows({ n: 64, kind: 'bunny', seed: 3 });
  const line = new Float32Array([254.5 / 255]);
  const u = new Uint32Array(line.buffer);
  const around = [];
  for (let d = -6; d <= 6; d++) {
    const v = new Uint32Array([u[0] + d]);
    around.push(new Float32Array(v.buffer)[0]);
  }
  const values = [...around, 0, 1, 1.5, 3, -1, NaN, Infinity, -Infinity, 254 / 255, 0.999];
  for (let i = 0; i < 64; i++) s.q.alpha[i] = values[i % values.length];
  const m = same(s, 64, 'alphas');
  assert.ok(m > 0 && m < 64);
});

test('a texture past the frames, a frame of each kind of texels and an area table shorter than the frames', async () => {
  const s = await setupOpaqueRows({ n: 500, kind: 'mixed', seed: 11, frames: 40 });
  for (let t = 0; t < 40; t++) s.texels[t] = t % 16;
  for (let i = 0; i < 500; i++) {
    s.q.alpha[i] = 1;
    s.q.textureId[i] = i % 7 === 0 ? 0xffffff : i % 45;
    s.q.scaleX[i] = (i % 5) - 2;
  }
  s.area = s.area.subarray(0, 20);
  assert.ok(same(s, 500, 'frames') > 0);
  s.texels = s.texels.subarray(0, 0);
  assert.equal(same(s, 500, 'no frames'), 0);
});

test('views outside the memory and tables that do not fit are refused, nothing written', async () => {
  const s = await setupOpaqueRows({ n: 32, kind: 'bunny', seed: 5 });
  const call = (o) => opaqueKeyedRowsWasm(s.pack, s.q, o.rows ?? s.rows, o.slots ?? s.slots, 32, o.texels ?? s.texels, s.area,
    OPAQUE_FRAME_MASK, o.tables ?? s.tables, o.out ?? s.outShared, null);
  s.outShared.fill(-7);
  assert.equal(call({ rows: new Float32Array(32) }), -1);
  assert.equal(call({ out: new Float32Array(96) }), -1);
  assert.equal(call({ out: s.outShared.subarray(0, 95) }), -1);
  assert.equal(call({ tables: s.tables.subarray(0, s.area.length) }), -1);
  assert.ok(s.outShared.every((v) => v === -7));
  assert.equal(call({}), 32);
});

// E-569: a keyed frame on WebGPU: its rows are the draw slots alone (gpuPack.c opaque_keyed_slots), each slot's queue row
// read from its row word.

/** Both builders of the slot rows on `s`'s first `n` slots: the same count and rows; the covers as `same`'s. */
function sameSlots(s, n, what) {
  const m = runOpaqueSlotsJs(s, n);
  const cover = s.cover[0];
  const rows = bits(s.out, m);
  for (const asked of [s.cover, null]) {
    s.slotsShared.fill(-7);
    s.cover[0] = -1;
    const got = opaqueKeyedSlotsWasm(s.pack, s.q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.slotsShared, asked);
    assert.equal(got, m, `${what}: rows`);
    assert.deepEqual(bits(s.slotsShared, m), rows, `${what}: the rows`);
    if (asked !== null) assert.ok(Math.abs(s.cover[0] - cover) <= 1e-6 * Math.max(1, cover), `${what}: cover ${s.cover[0]} against ${cover}`);
    else assert.equal(s.cover[0], -1, `${what}: no cover asked`);
  }
  return m;
}

test('the slot rows are the by-row rows\' slots, at every count of slots', async () => {
  for (const kind of ['bunny', 'mixed', 'none']) {
    const s = await setupOpaqueRows({ n: 2000, kind, seed: 0x569 });
    for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 63, 64, 65, 1999, 2000]) {
      const m = sameSlots(s, n, `${kind} ${n}`);
      // The by-row kernel over the same queue rows takes the same slots, in the same order.
      const byRow = runOpaqueRowsJs(s, n);
      assert.equal(byRow, m, `${kind} ${n}: as many as by row`);
      for (let e = 0; e < m; e++) assert.equal(s.slotsShared[e], s.out[e * 3 + 2], `${kind} ${n}: row ${e}`);
    }
  }
});

test('the slot rows at the packed 255 line, a texture past the frames and a short area table', async () => {
  const s = await setupOpaqueRows({ n: 500, kind: 'mixed', seed: 13, frames: 40 });
  const values = [254.5 / 255, Math.fround(254.5 / 255), 0.998, 1, 1.5, -1, NaN, Infinity, 254 / 255];
  for (let t = 0; t < 40; t++) s.texels[t] = t % 16;
  for (let i = 0; i < 500; i++) {
    s.q.alpha[i] = values[i % values.length];
    s.q.textureId[i] = i % 7 === 0 ? 0xffffff : i % 45;
    s.q.scaleX[i] = (i % 5) - 2;
  }
  s.area = s.area.subarray(0, 20);
  assert.ok(sameSlots(s, 500, 'mixed') > 0);
  const b = await setupOpaqueRows({ n: 500, kind: 'bunny', seed: 13, frames: 40 });
  for (let i = 0; i < 500; i++) b.q.alpha[i] = values[i % values.length];
  assert.ok(sameSlots(b, 500, 'bunny') > 0);
});

test("DX-GPUANIM phase 6: by row, each slot's queue row comes from its row word, the layer above it left out", async () => {
  for (const kind of ['bunny', 'mixed', 'none']) {
    const s = await setupOpaqueRows({ n: 2000, kind, seed: 0x606, frames: 40 });
    // A piece root's row: no frame (preRenderEmit.c PIECE_ROOT_TEXTURE), so none of its instances is opaque.
    for (let i = 0; i < 2000; i += 11) s.q.textureId[i] = 0xffffff;
    assert.equal(kind === 'mixed', s.ownRows.some((w) => w >>> 24 !== 0), `${kind}: layers above some rows`);
    const q = s.q;
    for (const n of [0, 1, 3, 4, 5, 64, 65, 1999, 2000]) {
      const m = buildOpaqueKeyedSlots(s.ownRows, n, q.alpha, q.textureId, q.scaleX, q.scaleY, s.texels, s.area, s.out, s.cover);
      const cover = s.cover[0];
      const want = bits(s.out, m);
      s.slotsShared.fill(-7);
      s.cover[0] = -1;
      const got = opaqueKeyedSlotsWasm(s.pack, q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.slotsShared, s.cover);
      assert.equal(got, m, `${kind} ${n}: rows`);
      assert.deepEqual(bits(s.slotsShared, m), want, `${kind} ${n}: the rows`);
      assert.ok(Math.abs(s.cover[0] - cover) <= 1e-6 * Math.max(1, cover), `${kind} ${n}: cover`);
      // The by-row kernel takes the same slots from the same words.
      assert.equal(runOpaqueRowsJs(s, n), m, `${kind} ${n}: as many as by row`);
    }
  }
});

test('slot rows or row words outside the memory, too few row words and tables that do not fit are refused, nothing written', async () => {
  const s = await setupOpaqueRows({ n: 32, kind: 'mixed', seed: 5 });
  const call = (o) => opaqueKeyedSlotsWasm(s.pack, s.q, o.rows ?? s.rows, 32, s.texels, s.area,
    OPAQUE_FRAME_MASK, o.tables ?? s.tables, o.out ?? s.slotsShared, null);
  s.slotsShared.fill(-7);
  assert.equal(call({ out: new Float32Array(32) }), -1);
  assert.equal(call({ out: s.slotsShared.subarray(0, 31) }), -1);
  assert.equal(call({ tables: s.tables.subarray(0, s.area.length) }), -1);
  assert.equal(call({ rows: new Float32Array(32) }), -1, 'row words outside the memory');
  assert.equal(call({ rows: s.rows.subarray(0, 31) }), -1, 'too few row words');
  assert.ok(s.slotsShared.every((v) => v === -7));
  assert.ok(call({}) > 0);
});

test('E-203: a decoration\'s instance (row word 255 << 24 | slot) is left out by row and by slot, whatever its slot', async () => {
  const s = await setupOpaqueRows({ n: 2000, kind: 'bunny', seed: 0xdec0, frames: 40 });
  const words = new Uint32Array(s.rows.buffer, s.rows.byteOffset, 2000);
  // Slots far past the queue's rows (a million planted): a read there would be outside every column.
  for (let k = 0; k < 2000; k += 3) {
    const w = (0xff000000 | (0xffffff - k)) >>> 0;
    words[k] = w;
    s.ownRows[k] = w;
  }
  const q = s.q;
  for (const n of [1, 3, 4, 5, 64, 65, 1999, 2000]) {
    const m = same(s, n, `${n} slots`);
    for (let r = 0; r < m; r++) assert.notEqual(bits(s.out, m * 3)[r * 3] >>> 24, 255, `${n}: row ${r} is no decoration`);
    const want = buildOpaqueKeyedSlots(s.ownRows, n, q.alpha, q.textureId, q.scaleX, q.scaleY, s.texels, s.area, s.out, s.cover);
    const got = opaqueKeyedSlotsWasm(s.pack, q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.slotsShared, null);
    assert.equal(got, want, `${n}: slot rows`);
    assert.ok(n < 4 || want > 0, `${n}: some rows stay`);
  }
});

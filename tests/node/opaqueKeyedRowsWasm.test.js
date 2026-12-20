// E-479: the opaque pass's rows of a by-row keyed frame, from the kernel (gpuPack.c opaque_keyed_rows): the rows the
// JavaScript it replaced wrote (tests/reference/opaqueKeyedRowsJs.mjs), bit for bit, whatever is opaque, and their cover
// (E-690: by slices, which add up to it).
import test from 'node:test';
import assert from 'node:assert/strict';

import { OPAQUE_COVER_SLICES, opaqueKeyedCoverWasm, opaqueKeyedRowsWasm, opaqueKeyedSlotsWasm } from '../../src/render/gpuPackClient.js';
import { OPAQUE_FRAME_MASK } from '../../src/render/opaquePass.js';
import {
  coverSlice, runOpaqueCoverWasm, runOpaqueRowsJs, runOpaqueRowsWasm, runOpaqueSlotsJs, runOpaqueSlotsWasm, setupOpaqueRows,
} from '../bench/opaqueKeyedRowsMicrobench.mjs';
import { buildOpaqueKeyedSlots, opaqueCoverSlices } from '../reference/opaqueKeyedRowsJs.mjs';

const bits = (a, n) => Array.from(new Uint32Array(a.buffer, a.byteOffset, n));
/** E-690: the whole cover from a frame's slices, added from the top. */
const wholeOf = (parts) => parts.reduce((sum, p) => sum + p, 0);

/** Both builders on `s`'s first `n` slots: the same count and rows; the covers within the kernel's float32 sums. */
function same(s, n, what) {
  const m = runOpaqueRowsJs(s, n);
  const cover = s.cover[0];
  const rows = bits(s.out, m * 3);
  s.outShared.fill(-7);
  s.parts.fill(-1);
  const got = opaqueKeyedRowsWasm(s.pack, s.q, s.rows, s.slots, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.outShared,
    s.parts, 0, s.parts.length);
  assert.equal(got, m, `${what}: rows`);
  assert.deepEqual(bits(s.outShared, m * 3), rows, `${what}: the rows`);
  const whole = wholeOf(s.parts);
  assert.ok(Math.abs(whole - cover) <= 1e-6 * Math.max(1, cover), `${what}: cover ${whole} against ${cover}`);
  // Without a cover asked for: the same rows, the slices left alone.
  s.outShared.fill(-7);
  s.parts.fill(-1);
  assert.equal(opaqueKeyedRowsWasm(s.pack, s.q, s.rows, s.slots, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.outShared), m);
  assert.deepEqual(bits(s.outShared, m * 3), rows, `${what}: the rows without a cover`);
  assert.ok(s.parts.every((p) => p === -1));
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
    OPAQUE_FRAME_MASK, o.tables ?? s.tables, o.out ?? s.outShared, o.parts ?? null, o.first ?? 0, o.count ?? 0);
  s.outShared.fill(-7);
  assert.equal(call({ rows: new Float32Array(32) }), -1);
  assert.equal(call({ out: new Float32Array(96) }), -1);
  assert.equal(call({ out: s.outShared.subarray(0, 95) }), -1);
  assert.equal(call({ tables: s.tables.subarray(0, s.area.length) }), -1);
  // E-690: slices past the results' doubles, or past the slices asked for.
  assert.equal(call({ parts: new Float64Array(OPAQUE_COVER_SLICES + 1), count: 1 }), -1);
  assert.equal(call({ parts: new Float64Array(0) }), -1);
  assert.equal(call({ parts: new Float64Array(4), first: 3, count: 2 }), -1);
  assert.equal(call({ parts: new Float64Array(4), first: -1, count: 1 }), -1);
  assert.ok(s.outShared.every((v) => v === -7));
  assert.equal(call({}), 32);
  assert.equal(call({ parts: new Float64Array(4), first: 3, count: 1 }), 32);
});

// E-569: a keyed frame on WebGPU: its rows are the draw slots alone (gpuPack.c opaque_keyed_slots), each slot's queue row
// read from its row word.

/** Both builders of the slot rows on `s`'s first `n` slots: the same count and rows; the covers as `same`'s. */
function sameSlots(s, n, what) {
  const m = runOpaqueSlotsJs(s, n);
  const cover = s.cover[0];
  const rows = bits(s.out, m);
  for (const asked of [s.parts, null]) {
    s.slotsShared.fill(-7);
    s.parts.fill(-1);
    const got = opaqueKeyedSlotsWasm(s.pack, s.q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.slotsShared, asked, 0,
      s.parts.length);
    assert.equal(got, m, `${what}: rows`);
    assert.deepEqual(bits(s.slotsShared, m), rows, `${what}: the rows`);
    const whole = wholeOf(s.parts);
    if (asked !== null) assert.ok(Math.abs(whole - cover) <= 1e-6 * Math.max(1, cover), `${what}: cover ${whole} against ${cover}`);
    else assert.ok(s.parts.every((p) => p === -1), `${what}: no cover asked`);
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
      s.parts.fill(-1);
      const got = opaqueKeyedSlotsWasm(s.pack, q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.slotsShared, s.parts,
        0, s.parts.length);
      assert.equal(got, m, `${kind} ${n}: rows`);
      assert.deepEqual(bits(s.slotsShared, m), want, `${kind} ${n}: the rows`);
      assert.ok(Math.abs(wholeOf(s.parts) - cover) <= 1e-6 * Math.max(1, cover), `${kind} ${n}: cover`);
      // The by-row kernel takes the same slots from the same words.
      assert.equal(runOpaqueRowsJs(s, n), m, `${kind} ${n}: as many as by row`);
    }
  }
});

test('slot rows or row words outside the memory, too few row words and tables that do not fit are refused, nothing written', async () => {
  const s = await setupOpaqueRows({ n: 32, kind: 'mixed', seed: 5 });
  const call = (o) => opaqueKeyedSlotsWasm(s.pack, s.q, o.rows ?? s.rows, 32, s.texels, s.area,
    OPAQUE_FRAME_MASK, o.tables ?? s.tables, o.out ?? s.slotsShared, o.parts ?? null, 0, o.count ?? 0);
  s.slotsShared.fill(-7);
  assert.equal(call({ out: new Float32Array(32) }), -1);
  assert.equal(call({ out: s.slotsShared.subarray(0, 31) }), -1);
  assert.equal(call({ tables: s.tables.subarray(0, s.area.length) }), -1);
  assert.equal(call({ rows: new Float32Array(32) }), -1, 'row words outside the memory');
  assert.equal(call({ rows: s.rows.subarray(0, 31) }), -1, 'too few row words');
  assert.equal(call({ parts: new Float64Array(2), count: 3 }), -1, 'more slices than the parts hold');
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
    const got = opaqueKeyedSlotsWasm(s.pack, q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, s.slotsShared);
    assert.equal(got, want, `${n}: slot rows`);
    // E-690: and the cover alone reads none of them (their slots far past the queue's rows).
    assert.equal(runOpaqueCoverWasm(s, n), OPAQUE_COVER_SLICES);
    const parts = new Float64Array(OPAQUE_COVER_SLICES);
    opaqueCoverSlices(s.ownRows, n, q.alpha, q.textureId, q.scaleX, q.scaleY, s.texels, s.area, parts);
    assert.deepEqual(Array.from(s.parts), Array.from(parts), `${n}: the cover's slices`);
    assert.ok(n < 4 || want > 0, `${n}: some rows stay`);
  }
});

// E-690: the cover by slices (gpuPack.c opaque_walk): the batch works one out a frame instead of the whole cover one frame
// in sixteen. A slice is the same double whichever kernel works it out and whatever else it works out with it, the
// kernels' arithmetic as tests/reference's opaqueCoverSlices does it, and a frame's slices tile its slots.

test('E-690: each slice of the cover is the same double from every kernel, alone or with the others, and the rows stay', async () => {
  for (const kind of ['bunny', 'mixed', 'none']) {
    const s = await setupOpaqueRows({ n: 2000, kind, seed: 0x690, frames: 40 });
    const q = s.q;
    // Some rows' textures past the area table, a piece root's, scales of 0 and negative.
    s.area = s.area.subarray(0, 30);
    for (let i = 0; i < 2000; i += 37) q.textureId[i] = i % 74 === 0 ? 0xffffff : 35;
    for (let i = 5; i < 2000; i += 41) q.scaleX[i] = i % 82 === 5 ? 0 : -3.5;
    for (const n of [0, 1, 2, 3, 4, 5, 7, 8, 9, 63, 64, 65, 67, 1999, 2000]) {
      const m = runOpaqueRowsWasm(s, n);
      const rows = bits(s.outShared, m * 3);
      const mSlots = runOpaqueSlotsWasm(s, n);
      const slotRows = bits(s.slotsShared, mSlots);
      for (const slices of [1, 2, 3, 7, OPAQUE_COVER_SLICES]) {
        const what = `${kind} ${n} slots, ${slices} slices`;
        const want = new Float64Array(slices);
        opaqueCoverSlices(s.ownRows, n, q.alpha, q.textureId, q.scaleX, q.scaleY, s.texels, s.area, want);
        const parts = new Float64Array(slices);
        // Every slice at once, by each kernel.
        parts.fill(-1);
        assert.equal(runOpaqueRowsWasm(s, n, parts, 0, slices), m, what);
        assert.deepEqual(bits(s.outShared, m * 3), rows, `${what}: the rows`);
        assert.deepEqual(Array.from(parts), Array.from(want), `${what}: every slice by row`);
        parts.fill(-1);
        assert.equal(runOpaqueSlotsWasm(s, n, parts, 0, slices), mSlots, what);
        assert.deepEqual(bits(s.slotsShared, mSlots), slotRows, `${what}: the slot rows`);
        assert.deepEqual(Array.from(parts), Array.from(want), `${what}: every slice by slot`);
        parts.fill(-1);
        assert.equal(opaqueKeyedCoverWasm(s.pack, q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, parts, 0, slices), slices);
        assert.deepEqual(Array.from(parts), Array.from(want), `${what}: every slice alone`);
        // One slice at a time: that double alone written.
        for (let j = 0; j < slices; j++) {
          const one = (p) => Array.from(p).map((v, i) => (i === j ? v : -1));
          parts.fill(-1);
          assert.equal(runOpaqueRowsWasm(s, n, parts, j, 1), m);
          assert.deepEqual(bits(s.outShared, m * 3), rows, `${what}: the rows with slice ${j}`);
          assert.deepEqual(Array.from(parts), one(want), `${what}: slice ${j} by row`);
          parts.fill(-1);
          assert.equal(runOpaqueSlotsWasm(s, n, parts, j, 1), mSlots);
          assert.deepEqual(Array.from(parts), one(want), `${what}: slice ${j} by slot`);
          parts.fill(-1);
          assert.equal(opaqueKeyedCoverWasm(s.pack, q, s.rows, n, s.texels, s.area, OPAQUE_FRAME_MASK, s.tables, parts, j, 1), 1);
          assert.deepEqual(Array.from(parts), one(want), `${what}: slice ${j} alone`);
        }
      }
    }
  }
});

test('E-690: a frame\'s slices tile its slots, and add up to the cover summed whole', async () => {
  // The bench's slice bounds (the kernel's): disjoint, in order from the top, every slot in one.
  for (const n of [0, 1, 3, 4, 5, 15, 16, 17, 63, 64, 65, 595000]) {
    for (const slices of [1, 2, 3, 7, OPAQUE_COVER_SLICES]) {
      let top = n;
      for (let j = 0; j < slices; j++) {
        const { lo, hi } = coverSlice(n, j, slices);
        assert.equal(hi, top, `${n} / ${slices}: slice ${j} starts where the one above ends`);
        assert.ok(lo <= hi && (j === slices - 1 ? lo === 0 : (n - lo) % 4 === 0), `${n} / ${slices}: slice ${j} [${lo}, ${hi})`);
        top = lo;
      }
      assert.equal(top, 0, `${n} / ${slices}: down to slot 0`);
    }
  }
  // Areas whole pixels and scales eighths: every sum exact, so the slices add up to the whole cover bit for bit.
  const s = await setupOpaqueRows({ n: 2000, kind: 'mixed', seed: 0x6901 });
  const q = s.q;
  for (let t = 0; t < s.area.length; t++) s.area[t] = 100 + t;
  for (let i = 0; i < 2000; i++) {
    q.scaleX[i] = ((i % 17) - 8) / 8;
    q.scaleY[i] = 1 + (i % 9) / 8;
  }
  for (const n of [5, 64, 1999, 2000]) {
    for (const slices of [2, 7, OPAQUE_COVER_SLICES]) {
      const parts = new Float64Array(slices);
      const whole = opaqueCoverSlices(s.ownRows, n, q.alpha, q.textureId, q.scaleX, q.scaleY, s.texels, s.area, parts);
      const got = new Float64Array(slices);
      runOpaqueRowsWasm(s, n, got, 0, slices);
      assert.equal(wholeOf(got), whole, `${n} / ${slices}`);
      assert.ok(whole > 0);
    }
  }
  // Any areas and scales: within the doubles' last places.
  const r = await setupOpaqueRows({ n: 2000, kind: 'bunny', seed: 0x6902 });
  const parts = new Float64Array(OPAQUE_COVER_SLICES);
  const whole = opaqueCoverSlices(r.ownRows, 2000, r.q.alpha, r.q.textureId, r.q.scaleX, r.q.scaleY, r.texels, r.area, parts);
  runOpaqueRowsWasm(r, 2000, parts, 0, OPAQUE_COVER_SLICES);
  assert.ok(Math.abs(wholeOf(parts) - whole) <= 1e-12 * whole);
});

test('E-690: the cover alone refuses views outside the memory and slices that do not fit, nothing worked out', async () => {
  const s = await setupOpaqueRows({ n: 32, kind: 'bunny', seed: 7 });
  const parts = new Float64Array(4).fill(-1);
  const call = (o) => opaqueKeyedCoverWasm(s.pack, s.q, o.rows ?? s.rows, o.n ?? 32, s.texels, s.area, OPAQUE_FRAME_MASK,
    o.tables ?? s.tables, o.parts === undefined ? parts : o.parts, o.first ?? 0, o.count ?? 4);
  assert.equal(call({ rows: new Float32Array(32) }), -1);
  assert.equal(call({ rows: s.rows.subarray(0, 31) }), -1);
  assert.equal(call({ tables: s.tables.subarray(0, s.area.length) }), -1);
  assert.equal(call({ parts: null }), -1);
  assert.equal(call({ parts: new Float64Array(OPAQUE_COVER_SLICES + 1) }), -1);
  assert.equal(call({ first: 2, count: 3 }), -1);
  assert.ok(parts.every((p) => p === -1));
  assert.equal(call({ count: 0 }), 0);
  assert.ok(parts.every((p) => p === -1));
  assert.equal(call({}), 4);
  assert.ok(parts.every((p) => p > 0));
});

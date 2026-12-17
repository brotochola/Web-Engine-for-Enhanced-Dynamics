// DX-ONEPATH item 4: a keyed caster's own way by key. A full caster row carried it in its own floats (DX-CASTER's code in
// its depth, ShadowCaster.baseRadius in its tile offset, N-188's frame of its own in its texture, scale and anchor); the
// keyed scan works out each caster's record (gpuPack.c caster_way), holds it by key and lists the ones that moved since
// Pixi last took them, which Pixi keeps in a table its keyed programs read (casterWays.js, spriteIndexed.js). These tests
// hold the kernel's records to pre-render's JS as it was (computeCasterCodes, copied here as refCasterCodes since
// DX-ONEPATH 4b took it out with the full rows; the full rows' own frames and bases), the list to its
// rule (every record that moved after `since`, a full list carried to the next frame), and the CPU's pick of the keyed
// rows that cast columns to the full rows' pick.
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadWorker } from '../bench/workerHarness.mjs';
import {
  CASTER_WAY_ANCHOR_X, CASTER_WAY_ANCHOR_Y, CASTER_WAY_FRAME, CASTER_WAY_FRAME_BITS, CASTER_WAY_LATHE,
  CASTER_WAY_LATHE_ALPHA, CASTER_WAY_RADIUS,
  CASTER_WAY_RADIUS_LOW_SHIFT, CASTER_WAY_RECORD_WORDS, CASTER_WAY_SCALE_X,
  CASTER_WAY_SCALE_Y, CASTER_WAY_SET, CASTER_WAY_VIEW, GPU_CASTER_WAY_UPDATE_WORDS, GPU_KEYED_CASTER_FLOATS, PIECE_CAST_LAYER0,
  PIECE_CAST_ROOT_STEP, frameWordFloat,
} from '../../src/render/gpuQueueLayout.js';
import { keyedFrameWord } from '../reference/gpuPackJs.mjs';
import {
  CASTER_WAYS, KEYED_SUN_SHEET, KEYED_SUN_SHEET_WORDS, bindGpuPack, casterWaysRegionBytes, keyedSunRegionBytes, packKeyedCastersScanWasm,
} from '../../src/render/gpuPackClient.js';
import { CasterWayTable, halfToFloat } from '../../src/render/casterWays.js';
import { PIXI_KEYED_HEADER, PIXI_KEYED_HEADER_WORDS } from '../../src/util/wasmMemoryMap.js';
import { mulberry32 } from '../bench/benchMath.js';
import { GPU_PACK_COLUMNS } from '../../src/wasm/kernelTables.js';

const N = 700; // entities
const ROWS = 600;
const KEY_BASE = 1 << 20;
const DS_N = 650; // DirectionalSprite's slots: the last entities have none

let mod = null;
async function worker() {
  if (mod === null) {
    await loadWorker('preRenderWorker.js', 'preRenderWorker');
    mod = await import('../../src/render/shadowPack.js');
  }
  return mod;
}

/**
 * The memory the scan reads: the queue's columns, ShadowCaster's, DirectionalSprite's and the sheets, the regions.
 * `pieceColumns`: the texture and pieces columns typed as the render queue's (renderQueueLayout.js: a u32 texture, a u8
 * pieces count), so a row can be a piece root's (N-487).
 */
async function waysMemory({ ways = true, pieceColumns = false } = {}) {
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const place = (bytes) => {
    top = (top + 63) & ~63;
    const at = top;
    top += bytes;
    return at;
  };
  const alloc = (Ctor, len) => new Ctor(buf, place(len * Ctor.BYTES_PER_ELEMENT), len);
  const u16 = new Set(['textureId', 'tileOffsetU', 'tileOffsetV']);
  const q = { count: ROWS, key: alloc(Uint32Array, ROWS), type: alloc(Uint8Array, ROWS) };
  const typed = (c) => {
    if (c === 'tint' || (pieceColumns && c === 'textureId')) return Uint32Array;
    if (pieceColumns && c === 'pieces') return Uint8Array;
    return u16.has(c) ? Uint16Array : Float32Array;
  };
  for (const c of GPU_PACK_COLUMNS) q[c] = alloc(typed(c), ROWS);
  const cols = {
    active: alloc(Uint8Array, N),
    sunKind: alloc(Uint8Array, N),
    lampKind: alloc(Uint8Array, N),
    orient: alloc(Uint8Array, N),
    opacity: alloc(Float32Array, N),
    baseRadius: alloc(Float32Array, N),
    textureId: alloc(Uint32Array, N),
    textureScaleX: alloc(Float32Array, N),
    textureScaleY: alloc(Float32Array, N),
    textureAnchorX: alloc(Float32Array, N),
    textureAnchorY: alloc(Float32Array, N),
    dsActive: alloc(Uint8Array, DS_N),
    dsFacing: alloc(Float32Array, DS_N),
    dsDirection: alloc(Uint16Array, DS_N),
    sheets: alloc(Uint16Array, N),
    latheAlphaCut: alloc(Uint8Array, N),
    view: alloc(Uint8Array, N),
  };
  const rows = alloc(Float32Array, ROWS * GPU_KEYED_CASTER_FLOATS);
  const updates = alloc(Uint32Array, ROWS * GPU_CASTER_WAY_UPDATE_WORDS);
  const tableByte = place(4 * GPU_PACK_COLUMNS.length * 4);
  const indexByte = place(ROWS * 4);
  const resultsByte = place(144);
  // DX-ONEPATH decision 1: the region with a light table and a pool as the scene sizes them.
  const keyedSunByte = place(keyedSunRegionBytes(16, 4096));
  const casterWaysByte = ways ? place(casterWaysRegionBytes(N)) : -1;
  if (top > buf.byteLength) throw new Error('the test memory is too small');
  const b = await bindGpuPack(memory, {
    tableByte, tableSlots: 4, indexByte, indexCap: ROWS, resultsByte, keyedSunByte, casterWaysByte,
    casterWaysEntities: N, keyedSunLights: 16, keyedSunPoolByte: keyedSunByte + keyedSunRegionBytes(16), keyedSunPoolWords: 4096,
  });
  return { q, cols, rows, updates, b };
}

/**
 * DX-CASTER: each caster's code in entity order, 0 for every other slot: pre-render's computeCasterCodes at 3f86b388
 * (DX-ONEPATH 4b took it out of the worker with the full rows), verbatim but for its name. A fixed card's axis (its
 * facing turned a quarter) in 64 steps from bit 15; N-209: f is the angle of the direction drawn (its sheet's table at
 * directionIndex), the facing only without a table.
 */
function refCasterCodes(out, active, sunKind, lampKind, orient, opacity, dsActive, facing, n, tables = null,
  sheets = null, dirs = null) {
  for (let e = 0; e < n; e++) {
    let v = 0;
    if (active[e] === 1) {
      const o = opacity[e];
      const a = o >= 1 ? 255 : o <= 0 ? 0 : Math.round(o * 255);
      v = (sunKind[e] & 7) | ((lampKind[e] & 7) << 3) | ((orient[e] & 1) << 6) | (a << 7);
      if (orient[e] === 1) {
        let f = Math.PI / 2;
        if (dsActive !== null && dsActive[e] === 1) {
          const t = tables !== null && sheets !== null ? tables[sheets[e]] : undefined;
          const d = dirs !== null ? dirs[e] : 65535;
          f = t !== undefined && d < t.count ? t.angles[d] : facing[e];
        }
        let q = (f - Math.PI / 2) / (2 * Math.PI);
        q -= Math.floor(q);
        v |= (Math.round(q * 64) & 63) << 15;
      }
    }
    if (out[e] !== v) out[e] = v;
  }
}

/**
 * Direction tables by sheet id, as sunFrameTables makes them as far as syncKeyedSunTables and refCasterCodes read
 * them: sheet 0 none, 1 sixteen directions a little off even steps, 2 eight, 3 five (fewer than some casters' index).
 */
function tables(r) {
  const out = [];
  for (const [sheet, count] of [[1, 16], [2, 8], [3, 5]]) {
    const angles = new Float64Array(count);
    for (let d = 0; d < count; d++) angles[d] = -Math.PI + (d + 0.5 + (r() - 0.5) * 0.3) * ((2 * Math.PI) / count);
    out[sheet] = {
      count, groups: 1, maxFrames: 1, front: 0, uniform: false, solid: false, contact: false, frameShift: 0,
      frameAt: new Int32Array(count), frameOf: new Int32Array(count), lampQuarter: 0, lampGeo: [], angles,
      start: angles[0], step: (2 * Math.PI) / count, facingScaleY: 1, floorRatio: 1, turn: new Float64Array(1),
    };
  }
  return out;
}

/** ShadowCaster's and DirectionalSprite's columns at random, the edges among them (NaN, 0, past 1, huge, tiny). */
function fillColumns(cols, r) {
  const pick = (list) => list[(r() * list.length) | 0];
  for (let e = 0; e < N; e++) {
    cols.active[e] = r() < 0.9 ? 1 : 0;
    const plain = r() < 0.4; // the default way: nothing to send
    cols.sunKind[e] = plain ? 0 : pick([0, 0, 1, 2, 3, 6, CASTER_WAY_LATHE]);
    cols.lampKind[e] = plain ? 0 : pick([0, 0, 1, 2, 4, CASTER_WAY_LATHE]);
    // DX-LATHE: the cut asked on lathes and on other kinds alike; only a lathe's record carries it.
    cols.latheAlphaCut[e] = r() < 0.5 ? 1 : 0;
    // setSprite({ view }) for the sun and the lamps, 0 to 2 each (auto, fromLight, fromCamera); a plain caster asks none.
    // N-492: and a foot length in bits 4-7 (ShadowCaster.footLength).
    cols.view[e] = plain ? 0 : pick([0, 0, 0, 1, 2]) | (pick([0, 0, 0, 1, 2]) << 2) | (pick([0, 0, 3, 15]) << 4);
    cols.orient[e] = plain ? 0 : r() < 0.3 ? 1 : 0;
    cols.opacity[e] = plain ? 1 : pick([1, 1, 0.5, 0.25, 0, -1, 2, NaN, 0.999, 0.002]);
    cols.baseRadius[e] = plain ? 0 : pick([0, 0, 12, 7.3, -4, 1e6]);
    const own = !plain && r() < 0.35;
    // B3: frames past 16 bits too, up to the record's 20 (the atlas's ATLAS_FRAME_IDS_MAX).
    cols.textureId[e] = own ? 1 + ((r() < 0.5 ? r() * 3000 : r() * (CASTER_WAY_FRAME - 1)) | 0) : 0;
    cols.textureScaleX[e] = own ? pick([0, 1, 1.5, -0.75, 3.3]) : pick([0, 2]);
    cols.textureScaleY[e] = own ? pick([0, 1, 0.3, 2.25]) : 0;
    cols.textureAnchorX[e] = own ? pick([NaN, 0.5, 0.125, 0.9]) : NaN;
    cols.textureAnchorY[e] = own ? pick([NaN, 1, 0.8, 0.33]) : NaN;
    cols.sheets[e] = pick([0, 1, 2, 3]);
    if (e < DS_N) {
      cols.dsActive[e] = r() < 0.8 ? 1 : 0;
      cols.dsFacing[e] = (r() - 0.5) * 8;
      cols.dsDirection[e] = pick([0, 1, 3, 4, 6, 7, 12, 15, 255, 65535]);
    }
  }
}

/** The queue: rows of entities at random (some keyless, some casting nothing, some type 3). */
function fillQueue(q, r) {
  for (let i = 0; i < ROWS; i++) {
    q.type[i] = r() < 0.05 ? 3 : 0;
    q.shadowH[i] = r() < 0.1 ? 0 : 0.5 + r();
    q.x[i] = r() * 1000;
    q.y[i] = r() * 1000;
    q.key[i] = (Math.floor(r() * N) | (r() < 0.1 ? 0x80000000 : 0)) >>> 0;
    q.textureId[i] = 5;
    q.scaleX[i] = 1;
  }
  q.count = ROWS;
}

const HALF_F = new Float32Array(1);
const HALF_U = new Uint32Array(HALF_F.buffer);
/** gpuPack.c way_half: a float's f16 bits, its magnitude truncated. */
function half(v) {
  HALF_F[0] = v;
  const x = HALF_U[0];
  const sign = (x >>> 16) & 0x8000;
  const e8 = (x >>> 23) & 0xff;
  const m = x & 0x7fffff;
  if (e8 === 0xff) return sign | (m ? 0x7e00 : 0x7c00);
  const ex = e8 - 127 + 15;
  if (ex >= 31) return sign | 0x7bff;
  if (ex <= 0) return ex < -10 ? sign : sign | ((m | 0x800000) >>> (14 - ex));
  return sign | (ex << 10) | (m >>> 13);
}

/**
 * Entity e's record as pre-render's JS gave the full rows its ways: refCasterCodes' code (`codes`), the frame of its
 * own (_applyShadowTextures: texture, the scale it sets, the anchor that is not NaN), the corrected base
 * (_tagCasterRows: above 0) and DX-LATHE's alpha cut on a lathe; all zeros for the default way.
 */
function refRecord(e, cols, codes) {
  if (cols.active[e] !== 1) return [0, 0, 0, 0];
  const code = codes[e];
  let flags = 0;
  let w1 = 0;
  let w2 = 0;
  let w3 = 0;
  const tex = cols.textureId[e];
  if (tex !== 0) {
    w1 = tex & CASTER_WAY_FRAME;
    if (cols.textureScaleX[e] !== 0) { flags |= CASTER_WAY_SCALE_X; w2 |= half(cols.textureScaleX[e]); }
    if (cols.textureScaleY[e] !== 0) { flags |= CASTER_WAY_SCALE_Y; w2 |= half(cols.textureScaleY[e]) << 16; }
    if (cols.textureAnchorX[e] === cols.textureAnchorX[e]) { flags |= CASTER_WAY_ANCHOR_X; w3 |= half(cols.textureAnchorX[e]); }
    if (cols.textureAnchorY[e] === cols.textureAnchorY[e]) { flags |= CASTER_WAY_ANCHOR_Y; w3 |= half(cols.textureAnchorY[e]) << 16; }
  }
  if (cols.latheAlphaCut[e] !== 0 && ((code & 7) === CASTER_WAY_LATHE || ((code >> 3) & 7) === CASTER_WAY_LATHE)) {
    flags |= CASTER_WAY_LATHE_ALPHA;
  }
  let low = 0;
  if (cols.baseRadius[e] > 0) {
    flags |= CASTER_WAY_RADIUS;
    const h = half(cols.baseRadius[e]);
    w1 |= (h >>> 4) << CASTER_WAY_FRAME_BITS;
    low = (h & 15) << CASTER_WAY_RADIUS_LOW_SHIFT;
  }
  // setSprite({ view }): a record with no frame of its own carries it in its third word (a frame of its own is one picture).
  if (tex === 0) w2 = cols.view[e] & CASTER_WAY_VIEW;
  if (code === 255 << 7 && tex === 0 && flags === 0 && w2 === 0) return [0, 0, 0, 0];
  return [(CASTER_WAY_SET | flags | code | low) >>> 0, w1 >>> 0, w2 >>> 0, w3 >>> 0];
}

/** The scan's `ways` (preRenderWorker _casterWaysFor's) over the memory's columns. */
function waysOf(sm, frame, since, sheetsByte, cap = ROWS, sheetCount = 0) {
  return {
    ...sm.cols, sheetsByte, sheetCount, frame, since, updates: sm.updates.subarray(0, cap * GPU_CASTER_WAY_UPDATE_WORDS),
    updated: 0,
  };
}

/** The keys a scan writes rows for: casting rows (not type 3, a height above 0) with a key, in queue order. */
function scannedKeys(q) {
  const keys = new Set();
  for (let i = 0; i < q.count; i++) if (q.type[i] !== 3 && q.shadowH[i] > 0) keys.add((q.key[i] & 0x7fffffff) >>> 0);
  return keys;
}

function listed(sm, n) {
  const out = new Map();
  for (let k = 0; k < n; k++) {
    const u = k * GPU_CASTER_WAY_UPDATE_WORDS;
    out.set(sm.updates[u], Array.from(sm.updates.subarray(u + 1, u + 5)));
  }
  return out;
}

test('a keyed caster\'s record is the code, own frame and base the full rows carried', async () => {
  const m = await worker();
  const r = mulberry32(4401);
  const sm = await waysMemory();
  const { q, cols, b } = sm;
  const t = tables(r);
  m.syncKeyedSunTables(b.keyedSun, t);
  for (const sheet of [1, 2, 3]) {
    assert.ok(b.keyedSun.sheets[sheet * KEYED_SUN_SHEET_WORDS + KEYED_SUN_SHEET.AXES] > 0, `sheet ${sheet}: its axes`);
  }
  const codes = new Int32Array(N);
  for (let round = 0; round < 4; round++) {
    fillColumns(cols, r);
    fillQueue(q, r);
    // Without the sheet table (round 0: the facing gives a fixed card's axis), then with it.
    const withTable = round > 0;
    const ways = waysOf(sm, round + 1, round, withTable ? b.keyedSun.sheetsByte : 0, ROWS, b.keyedSun.sheetCount);
    const n = packKeyedCastersScanWasm(b, q, ROWS, sm.rows, KEY_BASE, ROWS, null, null, ways);
    assert.ok(n > 0, `round ${round}: rows`);
    assert.ok(ways.updated >= 0, `round ${round}: records worked out`);
    refCasterCodes(codes, cols.active, cols.sunKind, cols.lampKind, cols.orient, cols.opacity, cols.dsActive,
      cols.dsFacing, N, withTable ? t : null, cols.sheets, cols.dsDirection);
    let set = 0;
    for (const s of scannedKeys(q)) {
      const want = refRecord(s, cols, codes);
      const got = Array.from(b.casterWays.held.subarray(s * CASTER_WAY_RECORD_WORDS, (s + 1) * CASTER_WAY_RECORD_WORDS));
      assert.deepEqual(got, want, `round ${round}, entity ${s}`);
      if (want[0] !== 0) set++;
    }
    assert.ok(set > 50, `round ${round}: ${set} casters with a way of their own`);
  }
});

// N-209 (was fixedCardAxis.test.js, on the JS codes): a fixed card's axis (bits 15..20 of its record's code) follows the
// direction drawn, not the facing: a fence at facing 15 is drawn with its 11.25 degree frame, and its silhouette must lie
// along that picture.
const DEG = Math.PI / 180;
// A prop's table as the fence's json gives it: 32 directions from 90 degrees, counter-clockwise.
const FENCE = {
  count: 32, uniform: true, start: 90 * DEG, step: (360 / 32) * DEG,
  angles: Array.from({ length: 32 }, (_, i) => (90 - i * 11.25) * DEG),
  anim: Array.from({ length: 32 }, (_, i) => i), flip: new Array(32).fill(0), groups: ['stand'], solid: false,
};
/** The axis bits the shader reads for a card whose picture faces `deg`. */
const axisBits = (deg) => {
  let q = (deg * DEG - Math.PI / 2) / (2 * Math.PI);
  q -= Math.floor(q);
  return Math.round(q * 64) & 63;
};

/** The axis bits of the record the scan works out for one fixed card facing `facingDeg`, direction `drawn` drawn. */
async function fixedCardAxis(facingDeg, drawn, withTable) {
  const m = await worker();
  const sm = await waysMemory();
  const { q, cols, b } = sm;
  for (const c of Object.values(cols)) c.fill(0);
  cols.textureAnchorX.fill(NaN);
  cols.textureAnchorY.fill(NaN);
  cols.active[0] = 1;
  cols.sunKind[0] = 1;
  cols.lampKind[0] = 1;
  cols.orient[0] = 1;
  cols.opacity[0] = 1;
  cols.dsActive[0] = 1;
  cols.dsFacing[0] = facingDeg * DEG;
  cols.dsDirection[0] = drawn;
  cols.sheets[0] = 1;
  q.type.fill(0);
  q.shadowH.fill(0);
  q.shadowH[0] = 1;
  q.key.fill(0);
  q.textureId[0] = 5;
  q.scaleX[0] = 1;
  if (withTable) {
    // Its slots and frames built, as the frame passes build them before the sync (no animations here: none).
    const tables = m.sunFrameTables({ 1: FENCE });
    m.prepareSunFrames(tables, {}, [], [], new Int16Array(2), new Float64Array(2).fill(NaN), 0);
    m.syncKeyedSunTables(b.keyedSun, tables);
  }
  const ways = waysOf(sm, 1, 0, withTable ? b.keyedSun.sheetsByte : 0, ROWS, b.keyedSun.sheetCount);
  assert.equal(packKeyedCastersScanWasm(b, q, 1, sm.rows, KEY_BASE, ROWS, null, null, ways), 1);
  assert.ok(ways.updated >= 0, 'records worked out');
  return (b.casterWays.held[0] >>> 15) & 63;
}

test('N-209: a fixed card lies along the direction drawn', async () => {
  // Facing 15: the frame drawn is direction 7, 90 - 7 x 11.25 = 11.25 degrees.
  assert.equal(await fixedCardAxis(15, 7, true), axisBits(11.25));
  assert.notEqual(axisBits(11.25), axisBits(15), 'the facing alone would stand it off the picture');
  // Facing 188: direction 23, 90 - 23 x 11.25 = -168.75 (191.25) degrees.
  assert.equal(await fixedCardAxis(188, 23, true), axisBits(191.25));
});

test('N-209: without a direction table the facing gives the axis', async () => {
  assert.equal(await fixedCardAxis(15, 7, false), axisBits(15));
});

// N-487: a piece root's caster row (a .lpc or Adobe character: preRenderEmit.c adobe_root's type 6, PIECE_ROOT_TEXTURE,
// its layers in the pieces column) gets its record by key as a sprite's row does, so the keyed programs give its layers
// its kinds, opacity and base (spriteIndexed.js CASTER_WAY_GLSL).
test('N-487: a piece root\'s caster row gets its record by key, as a sprite\'s row does', async () => {
  await worker();
  const sm = await waysMemory({ pieceColumns: true });
  const { q, cols, b } = sm;
  for (const c of Object.values(cols)) c.fill(0);
  cols.textureAnchorX.fill(NaN);
  cols.textureAnchorY.fill(NaN);
  // Entity 3 a character, entity 5 a sprite, with the same ways: no sun shadow, opacity 0.4, a base of 9 px.
  const ROOT = 3;
  const SPRITE = 5;
  for (const e of [ROOT, SPRITE]) {
    cols.active[e] = 1;
    cols.sunKind[e] = 6;
    cols.lampKind[e] = 1;
    cols.opacity[e] = 0.4;
    cols.baseRadius[e] = 9;
  }
  q.type.fill(0);
  q.shadowH.fill(0);
  q.key.fill(0);
  q.pieces.fill(0);
  const LAYERS = 4;
  q.type[0] = 6;
  q.key[0] = ROOT;
  q.shadowH[0] = 1;
  q.textureId[0] = 0xffffff;
  q.pieces[0] = LAYERS;
  q.rotC[0] = 1;
  q.rotS[0] = 0;
  q.key[1] = SPRITE;
  q.shadowH[1] = 1;
  q.textureId[1] = 7;
  q.scaleX[1] = 1;
  const ways = waysOf(sm, 1, 0, 0);
  assert.equal(packKeyedCastersScanWasm(b, q, 2, sm.rows, KEY_BASE, ROWS, null, null, ways), 2);
  const words = new Uint32Array(sm.rows.buffer, sm.rows.byteOffset, 2 * GPU_KEYED_CASTER_FLOATS);
  assert.equal(words[3], (PIECE_CAST_LAYER0 + PIECE_CAST_ROOT_STEP * LAYERS) >>> 0, 'the root\'s row: its layers\' cast code');
  assert.equal(words[GPU_KEYED_CASTER_FLOATS + 3], 8, 'the sprite\'s row: its frame');
  const codes = new Int32Array(N);
  refCasterCodes(codes, cols.active, cols.sunKind, cols.lampKind, cols.orient, cols.opacity, cols.dsActive, cols.dsFacing, N);
  const held = (s) => Array.from(b.casterWays.held.subarray(s * CASTER_WAY_RECORD_WORDS, (s + 1) * CASTER_WAY_RECORD_WORDS));
  assert.deepEqual(held(ROOT), refRecord(ROOT, cols, codes), 'the root\'s record');
  assert.ok((held(ROOT)[0] & CASTER_WAY_SET) !== 0 && (held(ROOT)[0] & CASTER_WAY_RADIUS) !== 0, 'set, with its base');
  assert.deepEqual(held(ROOT), held(SPRITE), 'the sprite\'s record');
  const list = listed(sm, ways.updated);
  assert.deepEqual(list.get(ROOT), held(ROOT), 'listed for Pixi\'s table');
});

test('the halves a record carries read back within an f16 step', () => {
  for (const v of [1, 1.5, -0.75, 0.3, 2.25, 0.125, 0.9, 0.33, 7.3, 12, 1e-3, 5e-6, 65504, -2]) {
    const back = halfToFloat(half(v));
    assert.ok(Math.abs(back - v) <= Math.abs(v) * 2 ** -10 + 6e-8, `${v} → ${back}`);
  }
  assert.equal(halfToFloat(half(1e6)), 65504, 'past the largest finite: the largest');
  assert.ok(Number.isNaN(halfToFloat(half(NaN))));
  assert.equal(halfToFloat(half(-Infinity)), -Infinity);
});

test('the list: every record that moved after `since`, carried to the next frame past its room', async () => {
  const r = mulberry32(4402);
  const sm = await waysMemory();
  const { q, cols, b } = sm;
  fillColumns(cols, r);
  fillQueue(q, r);
  // A key a row (an entity's rows: a key written twice in a frame is listed twice, the same record).
  for (let i = 0; i < ROWS; i++) q.key[i] = i;
  const keys = [...scannedKeys(q)];
  const scan = (frame, since, cap = ROWS) => {
    const ways = waysOf(sm, frame, since, 0, cap);
    assert.ok(packKeyedCastersScanWasm(b, q, ROWS, sm.rows, KEY_BASE, ROWS, null, null, ways) > 0);
    return listed(sm, ways.updated);
  };
  const held = (s) => Array.from(b.casterWays.held.subarray(s * 4, s * 4 + 4));
  // Frame 1, Pixi's table new (since 0): every record that is not the default, with the record.
  const first = scan(1, 0);
  const set = keys.filter((s) => held(s)[0] !== 0);
  assert.ok(set.length > 50);
  assert.deepEqual([...first.keys()].sort((a, c) => a - c), set.sort((a, c) => a - c), 'the records not the default');
  for (const [s, rec] of first) assert.deepEqual(rec, held(s), `entity ${s}: its record`);
  // Pixi took frame 1: nothing moved, nothing listed.
  assert.equal(scan(2, 1).size, 0, 'still: nothing');
  // One caster's opacity changes: listed once Pixi's since is before it, until Pixi takes a frame after it.
  const a = set[0];
  cols.opacity[a] = cols.opacity[a] === 0.5 ? 0.25 : 0.5;
  cols.active[a] = 1;
  assert.deepEqual([...scan(3, 2).keys()], [a], 'the one that moved');
  assert.deepEqual([...scan(4, 2).keys()], [a], 'Pixi skipped frame 3: listed again');
  const c = set[1];
  cols.sunKind[c] = cols.sunKind[c] === 3 ? 6 : 3;
  assert.deepEqual([...scan(5, 2).keys()].sort((x, y) => x - y), [a, c].sort((x, y) => x - y), 'both since 2');
  assert.deepEqual([...scan(6, 5).keys()], [], 'Pixi took 5');
  // Back to the default: listed as zeros (the table forgets its way).
  cols.active[c] = 0;
  const gone = scan(7, 6);
  assert.deepEqual([...gone.entries()], [[c, [0, 0, 0, 0]]], 'a caster no longer casting its way: a default record');
  // A list with room for 4, Pixi's table new again: 4 listed, the rest marked for the next frame, which lists them (and
  // the one that went back to the default, which moved after 0 too).
  const want = keys.filter((s) => held(s)[0] !== 0 || s === c).sort((x, y) => x - y);
  const some = scan(8, 0, 4);
  assert.equal(some.size, 4);
  const rest = scan(9, 8);
  const all = new Set([...some.keys(), ...rest.keys()]);
  assert.equal(some.size + rest.size, all.size, 'none twice');
  assert.deepEqual([...all].sort((x, y) => x - y), want, 'every record that moved after 0, in 8 or 9');
});

// The block's counts kept from one scan to the next: how many held records are not the default (pre-render stops the
// records once none is and Pixi took the frame the last one moved in) and that frame; `defaults` works every record out
// as the default, the way back when no caster asks for one.
test('the held records that are not the default, counted; `defaults` takes them all back', async () => {
  const r = mulberry32(4404);
  const sm = await waysMemory();
  const { q, cols, b } = sm;
  fillColumns(cols, r);
  fillQueue(q, r);
  for (let i = 0; i < ROWS; i++) q.key[i] = i;
  const keys = [...scannedKeys(q)];
  const B = b.casterWays.block;
  const held = (s) => Array.from(b.casterWays.held.subarray(s * 4, s * 4 + 4));
  const setHeld = () => keys.filter((s) => held(s)[0] !== 0).length;
  const scan = (frame, since, defaults = false) => {
    const ways = { ...waysOf(sm, frame, since, 0), defaults };
    assert.ok(packKeyedCastersScanWasm(b, q, ROWS, sm.rows, KEY_BASE, ROWS, null, null, ways) > 0);
    return listed(sm, ways.updated);
  };
  assert.equal(B[CASTER_WAYS.SET_COUNT], 0, 'a new region: none');
  assert.equal(B[CASTER_WAYS.MOVED], 0);
  scan(1, 0);
  const count = setHeld();
  assert.ok(count > 50);
  assert.equal(B[CASTER_WAYS.SET_COUNT], count, 'the records not the default');
  assert.equal(B[CASTER_WAYS.MOVED], 1, 'moved in frame 1');
  scan(2, 1);
  assert.equal(B[CASTER_WAYS.MOVED], 1, 'still: kept');
  // One goes back to the default, one comes to a way of its own.
  const a = keys.find((s) => held(s)[0] !== 0);
  const c = keys.find((s) => held(s)[0] === 0 && s < N);
  cols.active[a] = 0;
  cols.active[c] = 1;
  cols.orient[c] = 1;
  scan(3, 2);
  assert.equal(B[CASTER_WAYS.SET_COUNT], count, 'one less, one more');
  assert.equal(B[CASTER_WAYS.MOVED], 3);
  // Every record as the default: all of them listed as zeros, none held, and nothing more after.
  const back = scan(4, 3, true);
  assert.equal(back.size, count, 'each one that was not the default');
  for (const [s, rec] of back) assert.deepEqual(rec, [0, 0, 0, 0], `entity ${s}`);
  assert.equal(B[CASTER_WAYS.SET_COUNT], 0, 'none held');
  assert.equal(setHeld(), 0);
  assert.equal(scan(5, 4, true).size, 0, 'nothing more to send');
  assert.equal(B[CASTER_WAYS.MOVED], 4, 'the frame Pixi has to take before the records stop');
});

test('no records: a keyless row fails the scan, no region or a column outside the memory writes the rows without them', async () => {
  const r = mulberry32(4403);
  const sm = await waysMemory();
  const { q, cols, b } = sm;
  fillColumns(cols, r);
  fillQueue(q, r);
  const keyless = q.key[0];
  q.shadowH[0] = 1;
  q.type[0] = 0;
  q.key[0] = KEY_BASE + 3;
  let ways = waysOf(sm, 1, 0, 0);
  assert.equal(packKeyedCastersScanWasm(b, q, ROWS, sm.rows, KEY_BASE, ROWS, null, null, ways), -1, 'a keyless caster');
  assert.equal(ways.updated, 0);
  q.key[0] = keyless;
  ways = waysOf(sm, 2, 0, 0);
  ways.opacity = new Float32Array(N); // outside the memory
  const n = packKeyedCastersScanWasm(b, q, ROWS, sm.rows, KEY_BASE, ROWS, null, null, ways);
  assert.ok(n > 0, 'the rows');
  assert.equal(ways.updated, -1, 'said: no record worked out');
  const bare = await waysMemory({ ways: false });
  fillColumns(bare.cols, mulberry32(4403));
  fillQueue(bare.q, mulberry32(4404));
  const w = waysOf(bare, 1, 0, 0);
  assert.ok(packKeyedCastersScanWasm(bare.b, bare.q, ROWS, bare.rows, KEY_BASE, ROWS, null, null, w) > 0);
  assert.equal(w.updated, -1, 'no region');
});

test('Pixi\'s table takes a scan\'s list once, the keys it changed for the upload', () => {
  const t = new CasterWayTable(3000);
  assert.equal(t.textureRows, 3);
  assert.equal(t.records.length, 3 * 1024 * 4);
  const list = new Uint32Array([5, 0x80000001, 2, 3, 4, 2050, 0x80000002, 6, 7, 8, 9999, 1, 1, 1, 1]);
  assert.equal(t.take(0, list, 3), false, 'scan 0: none');
  assert.equal(t.take(7, list, 3), true);
  assert.deepEqual([t.keyMin, t.keyMax], [5, 2050], 'the key past the table left out');
  assert.deepEqual(Array.from(t.records.subarray(20, 24)), [0x80000001, 2, 3, 4]);
  assert.equal(t.take(7, list, 3), false, 'the same scan again (a buffer read twice)');
  assert.ok(t.keyMin > t.keyMax, 'nothing to upload');
  assert.equal(t.take(8, list, 0), true, 'a scan with no update is taken');
  assert.ok(t.keyMin > t.keyMax);
  assert.equal(t.take(3, list, 1), true, 'a scan number below (pre-render counting again) is taken too');
});

// DX-LATHE: the table counts the lathes' records (a kind of 7 for the sun or the lamps), so Pixi picks lathe rows only
// while some caster is one.
test('Pixi\'s table counts the records that are a lathe\'s, as records come and go', () => {
  const t = new CasterWayTable(64);
  const set = (key, w0) => [key, (CASTER_WAY_SET | w0) >>> 0, 0, 0, 0];
  t.take(1, new Uint32Array([...set(3, CASTER_WAY_LATHE), ...set(4, CASTER_WAY_LATHE << 3), ...set(5, 1 | (2 << 3))]), 3);
  assert.equal(t.lathes, 2, 'a sun lathe and a lamps lathe');
  t.take(2, new Uint32Array([...set(3, CASTER_WAY_LATHE | (CASTER_WAY_LATHE << 3)), ...set(5, CASTER_WAY_LATHE)]), 2);
  assert.equal(t.lathes, 3, 'a lathe for both lights counts once; a card turned lathe counts');
  t.take(3, new Uint32Array([3, 0, 0, 0, 0, ...set(4, 1)]), 2);
  assert.equal(t.lathes, 1, 'a record back to the default way, a lathe back to a card');
  t.take(4, new Uint32Array([5, CASTER_WAY_LATHE, 0, 0, 0]), 1);
  assert.equal(t.lathes, 0, 'an unset record is no lathe, whatever its bits');
});

/**
 * The columns' pick over the full caster rows (22 floats: the scale at 2, the caster code in the depth at 8, the texture at
 * 10), as Pixi's full columns pass made it until DX-ONEPATH 4b's leftovers: the oracle the keyed pick is held to.
 */
function compactFullColumnRows(src, rows, rowFloats, lut, lutFloats, light, out, blocks, span, maxBlocks, mapless) {
  const ids = (lut.length / lutFloats) | 0;
  const cap = Math.min((out.length / rowFloats) | 0, (blocks.length / 4) | 0);
  let n = 0;
  for (let r = 0; r < rows; r++) {
    const at = r * rowFloats;
    const depth = src[at + 8];
    const code = depth < -0.5 ? (-depth - 0.5) | 0 : 0;
    const kind = light === 0 ? code & 7 : (code >> 3) & 7;
    if (kind !== 0 && kind !== 2) continue;
    const id = src[at + 10] | 0;
    if (id < 0 || id >= ids) continue;
    const l = id * lutFloats;
    if (kind === 0 && !(lut[l + 10] < 0 && !mapless(lut[l + 10]) && (light === 1 || lut[l + 11] >= 0))) continue;
    const w = lut[l + 8] * src[at + 2];
    const h = lut[l + 9] * src[at + 3];
    const side = Math.max(w < 0 ? -w : w, h < 0 ? -h : h);
    let k = Math.ceil(side / span);
    if (!(k >= 1)) k = 1;
    else if (k > maxBlocks) k = maxBlocks;
    for (let by = 0; by < k; by++) {
      for (let bx = 0; bx < k; bx++) {
        if (n < cap) {
          const to = n * rowFloats;
          for (let f = 0; f < rowFloats; f++) out[to + f] = src[at + f];
          blocks.set([bx, by, k, 0], n * 4);
        }
        n++;
      }
    }
  }
  return n;
}

test('the keyed rows that cast columns are the ones the full rows with the same ways cast', async () => {
  const { COLUMN_CELL_PX, COLUMN_MAX_BLOCKS, SUN_MAP_COLUMNS, compactKeyedColumnRows } = await import('../../src/render/sunShadowMap.js');
  const { baseIsMapless } = await import('../../src/render/frameBase.js');
  const L = 12;
  // The texture table: 0 a card, 1 a small render, 2 a barn-sized render, 3 a render that casts its card for the sun.
  const lut = new Float32Array(4 * L);
  const frame = (id, w, h, bx, by) => lut.set([w, h, 0, 0, 1, 1, 0, 0, w, h, bx, by], id * L);
  frame(0, 64, 64, 33, 6);
  frame(1, 100, 80, -11, 0);
  frame(2, 442, 442, -40, 0);
  frame(3, 90, 70, -9, -0.5);
  const F = 22;
  const K = GPU_KEYED_CASTER_FLOATS;
  // Each case: the sprite's texture and scale, its kinds, a frame of its own (texture + 1, scales) and the frame a light
  // sees (the keyed row's fourth float).
  const cases = [
    { tex: 0 }, { tex: 1 }, { tex: 2 }, { tex: 1, sun: 1 }, { tex: 0, sun: 2 }, { tex: 3 }, { tex: 1, sun: 3 },
    { tex: 0, own: 2, sx: 0.5, sy: 0.5 }, { tex: 1, own: 1 }, { tex: 0, seen: 3 }, { tex: 0, seen: -2 }, { tex: 2, lamp: 6 },
    { tex: 0, own: 3, sun: 2 }, { tex: 1, sun: 6, lamp: 2 },
  ];
  const statics = new Float32Array(cases.length * 3);
  const ways = new Uint32Array(cases.length * CASTER_WAY_RECORD_WORDS);
  const full = new Float32Array(cases.length * F);
  const keyed = new Float32Array(cases.length * K);
  cases.forEach((c, k) => {
    const code = (c.sun | 0) | ((c.lamp | 0) << 3) | (255 << 7);
    statics.set([c.tex, 1, 1], k * 3);
    keyed[k * K] = k;
    keyed[k * K + 2] = k; // the key
    keyed[k * K + 3] = frameWordFloat(keyedFrameWord(c.seen | 0, 0));
    let flags = 0;
    let w2 = 0;
    if (c.sx) { flags |= CASTER_WAY_SCALE_X; w2 |= half(c.sx); }
    if (c.sy) { flags |= CASTER_WAY_SCALE_Y; w2 |= half(c.sy) << 16; }
    if (c.sun || c.lamp || c.own) ways.set([(CASTER_WAY_SET | flags | code) >>> 0, c.own ? c.own + 1 : 0, w2, 0], k * 4);
    // The full row as pre-render wrote it: its frame (its own, else the frame seen, else the sprite's), scale, code.
    const tex = c.own ? c.own : c.seen ? Math.abs(c.seen) - 1 : c.tex;
    full[k * F] = k;
    full[k * F + 2] = c.sx || (c.seen < 0 && !c.own ? -1 : 1);
    full[k * F + 3] = c.sy || 1;
    full[k * F + 8] = c.sun || c.lamp || c.own ? -(code + 1) : 0;
    full[k * F + 10] = tex;
  });
  for (const light of [0, 1]) {
    const outF = new Float32Array(64 * F);
    const outK = new Float32Array(64 * K);
    const bF = new Float32Array(64 * 4);
    const bK = new Float32Array(64 * 4);
    const nF = compactFullColumnRows(full, cases.length, F, lut, L, light, outF, bF, SUN_MAP_COLUMNS * COLUMN_CELL_PX, COLUMN_MAX_BLOCKS, baseIsMapless);
    const nK = compactKeyedColumnRows(keyed, cases.length, K, statics, lut, L, light, outK, bK, ways);
    assert.equal(nK, nF, `light ${light}: as many instances`);
    assert.deepEqual([...Array(nK).keys()].map((i) => outK[i * K]), [...Array(nF).keys()].map((i) => outF[i * F]),
      `light ${light}: the same rows`);
    assert.deepEqual(Array.from(bK.subarray(0, 4 * nK)), Array.from(bF.subarray(0, 4 * nF)), `light ${light}: blocks`);
  }
  // Without records every keyed row casts its sheet's way, as before.
  const out = new Float32Array(64 * K);
  const blocks = new Float32Array(64 * 4);
  const plain = compactKeyedColumnRows(keyed, cases.length, K, statics, lut, L, 0, out, blocks);
  assert.ok(plain > 0);
});

// The shadows' pack (pre-render's until LW-6, the lighting worker's since) asks the scan for records only while the kinds
// and frames scan finds a caster asking for its own way (main's keyed rows carried no record and its full rows every
// one), or while Pixi still holds records to take back to the default: some held one is not the default, or one moved
// after the frame Pixi took.
test('the shadows\' pack works out records while a caster asks for a way, or until Pixi holds every one as the default', async () => {
  // LW-2: the records are the shadows' pack's (since LW-6 the lighting worker's ShadowPack).
  const pre = (await loadWorker('lightingWorker.js', 'lightingWorker'))._shadowPack;
  const sm = await waysMemory();
  const B = sm.b.casterWays.block;
  const header = new Uint32Array(PIXI_KEYED_HEADER_WORDS);
  const saved = {
    header: pre._keyedHeader, pack: pre._gpuPackWasm, kinds: pre._casterKindsOn, frames: pre._shadowFramesOn,
    frame: pre._casterWaysFrame,
  };
  Object.assign(pre, { _keyedHeader: header, _gpuPackWasm: sm.b, _casterKindsOn: false, _shadowFramesOn: false });
  const dst = { sunWaysFrame: new Uint32Array(1), sunWays: sm.updates };
  try {
    const frame0 = pre._casterWaysFrame;
    assert.equal(pre._casterWaysFor(dst), null, 'none asks, none held: no records');
    assert.equal(pre._casterWaysFrame, frame0, 'and no scan number');
    pre._casterKindsOn = true;
    let w = pre._casterWaysFor(dst);
    assert.ok(w !== null && w.defaults === false, 'a kind, a fixed card, an opacity or a base: the records');
    assert.equal(w.frame, frame0 + 1);
    pre._casterKindsOn = false;
    pre._shadowFramesOn = true;
    assert.equal(pre._casterWaysFor(dst).defaults, false, 'a frame of its own: the records');
    pre._shadowFramesOn = false;
    B[CASTER_WAYS.SET_COUNT] = 3;
    w = pre._casterWaysFor(dst);
    assert.ok(w !== null && w.defaults === true, 'none asks, three held: every record back to the default');
    B[CASTER_WAYS.SET_COUNT] = 0;
    B[CASTER_WAYS.MOVED] = 9;
    header[PIXI_KEYED_HEADER.WAYS_DRAWN] = 8;
    assert.equal(pre._casterWaysFor(dst).defaults, true, 'the last back moved in a frame Pixi has not taken');
    header[PIXI_KEYED_HEADER.WAYS_DRAWN] = 9;
    assert.equal(pre._casterWaysFor(dst), null, 'Pixi took it: no records');
  } finally {
    Object.assign(pre, {
      _keyedHeader: saved.header, _gpuPackWasm: saved.pack, _casterKindsOn: saved.kinds, _shadowFramesOn: saved.frames,
      _casterWaysFrame: saved.frame,
    });
  }
});

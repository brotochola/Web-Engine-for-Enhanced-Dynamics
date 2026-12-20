/**
 * The GPU rows' pack (wasm/gpuPack.c) under ASan, every export through the product's own client (gpuPackClient.js,
 * the revision's when the harness runs a branch). Each case builds its queue with every column in its own malloc'd
 * block of exactly the queue's rows (the tests' setups, which lay them out back to back in one memory), binds the client
 * on the ASan module's memory with its tables, index scratch and results malloc'd at the product's sizes, and
 * gives each call outputs of exactly the rows it may write (min(count, capacity): the rows, slots, updates, texture
 * updates, G-buffer words, keyed caster rows). Each call runs on the ASan build, then on the shipped kernel: the same
 * return, counts and outputs.
 * Groups: gpuPackKeyed.test.js's keyed pack (painter order, capacity under count, no list, no type column, indices
 * copied, a short list; texture updates on and off; by queue row, the one form since E-201), gpuPackKeyedGbuf's
 * G-buffer words (every column variant, bands, ids past the wrap), the keyed caster scan
 * (gpuPackKeyed's cases, plus outputs exactly as long as the casters, caps of 0 and 1), edge cases (one-row queues, keys
 * at keyBase, every key missing, keyBase 0, entity ids at the
 * G-buffer columns' ends), and on a revision whose scan writes the sun frames (E-372), the scan with them: tables of
 * every shape synced by the revision's own syncKeyedSunTables, in the product's one region and each sub-table and frame
 * table in a block of its own, entities and directions past every table's ends, lists that overflow their capacity.
 * E-331: the scan that also writes the stamp's x,
 * y and bounds (x and y of exactly the rows written; odd x and y; with the sun frames too). E-393: lamp_frames on keyed
 * stamp rows (tables made by the revision's sunFrameTables with the lamps' border geometry; the lamps' block,
 * quarter turns, light table, list, frame tables and geometries each in a block of exactly its size; lists that run out,
 * light counts past or under the lights, lights missing or at NaN, light indices past the table, entity floats that are
 * no int32, rays along the borders). Every case of these checks that the ASan build ran its export (ranExports).
 * DX-GPUANIM phase 6: the by-row keyed packs (pack_sprites_keyed_rows and its G-buffer forms) with `pieces` and the queue's
 * pieces column (roots of 0 to 255 layers, the instances' streams in blocks of exactly what the expansion writes, capacities
 * under, at and over the instances so the drop path runs), and opaque_keyed_rows / opaque_keyed_slots over u32 row words
 * (row | layer << 24); E-690: with the cover's slices, and opaque_keyed_cover (the slices alone).
 * DX-ONEPATH item 4: the keyed caster scan with the casters' records (casterWaysGroup): ShadowCaster's, DirectionalSprite's
 * and the sheets' columns each in a block of exactly its entities (DirectionalSprite's fewer), the records' region at its
 * product size, the update list a block of exactly the room the case gives it (0 to every caster), keys past the records
 * (under keyBase), directions past every table and sheets with none, the sheet table synced or not, `since` 0 and later.
 * DX-ONEPATH 4b took out the full rows' packs (the gather, the scatter, the slow path, E-394's framed forms) and
 * lamp_frames' full rows, and their groups with them.
 */
import fs from 'node:fs';
import path from 'node:path';

import { bytesOf, firstDifference, rng, snapshot } from '../asanCases.mjs';

const FNS = {
  spritesKeyedRows: 'pack_sprites_keyed_rows',
  // E-387: the keyed pack's form with the G-buffer words, an export of its own (gbufGroup's and edgeGroup's calls).
  spritesKeyedRowsGbuf: 'pack_sprites_keyed_rows_gbuf',
  // E-455 step 3: the by-row keyed pack with each slot's G-buffer word in its statics update.
  spritesKeyedRowsGbufStatics: 'pack_sprites_keyed_rows_gbuf_statics',
  // E-479, E-569, DX-GPUANIM phase 6: the opaque pass's rows of a keyed frame (u32 row words), with their keys or the slots alone.
  opaqueKeyedRows: 'opaque_keyed_rows',
  opaqueKeyedSlots: 'opaque_keyed_slots',
  // E-690: the opaque rows' cover alone, some of its slices.
  opaqueKeyedCover: 'opaque_keyed_cover',
  castersKeyedScan: 'pack_casters_keyed_scan',
  // E-331: the keyed caster scan that also writes the stamp's x, y and bounds.
  castersKeyedScanXy: 'pack_casters_keyed_scan_xy',
  // E-393: the lamps' frames of the stamp rows.
  lampFrames: 'lamp_frames',
};
const KEY_NONE = 0xffffffff;
// DX-GPUANIM phase 4 and 6: the animation records' words (u32), the frame ids (u32: B3) and a piece root's layer count (u8),
// as renderQueueLayout has them.
const U32_COLUMNS = new Set(['tint', 'textureId', 'animStart', 'animWord']);
const U8_COLUMNS = new Set(['pieces']);

async function imports(ctx) {
  const [client, gql, tables] = await Promise.all([
    ctx.importRepo('src/render/gpuPackClient.js'), ctx.importRepo('src/render/gpuQueueLayout.js'), ctx.importRepo('src/wasm/kernelTables.js'),
  ]);
  return { client, gql, tables, ctx };
}

/** The queue's columns, each its own block of `rows` (the kernel's column table points at each). */
function queueColumns(session, S, rows) {
  const q = { count: rows };
  for (const c of S.tables.GPU_PACK_COLUMNS) {
    const Ctor = U32_COLUMNS.has(c) ? Uint32Array : U8_COLUMNS.has(c) ? Uint8Array : Float32Array;
    q[c] = session.alloc(Ctor, rows, `q.${c}`);
  }
  // The optional columns start at zero (no record, no piece root), as a fresh queue's do; fillQueue leaves them.
  for (const c of ['animStart', 'animWord', 'pieces']) if (q[c]) q[c].fill(0);
  q.type = session.alloc(Uint8Array, rows, 'q.type');
  q.key = session.alloc(Uint32Array, rows, 'q.key');
  return q;
}

/**
 * The tests' random rows. keys: { entities, keyBase, decorations } as gpuPackKeyed (decorations 0) and gpuPackKeyedGbuf
 * set them: entities with the changed and texture-only bits, rows without a key, keys past the entities and past keyBase.
 */
function fillQueue(q, r, keys) {
  const n = q.count;
  const KC = 0x80000000;
  const KT = 0x40000000;
  for (let i = 0; i < n; i++) {
    q.x[i] = (r() - 0.5) * 9000;
    q.y[i] = (r() - 0.5) * 9000;
    q.rotC[i] = r() * 2 - 1;
    q.rotS[i] = r() * 2 - 1;
    q.scaleX[i] = r() * 3;
    q.scaleY[i] = r() * 3;
    const a = r();
    q.alpha[i] = a < 0.05 ? NaN : a < 0.1 ? -0.5 : a < 0.15 ? 1.7 : r();
    q.tint[i] = (r() * 0xffffffff) >>> 0;
    q.textureId[i] = (r() * 65535) | 0;
    q.anchorX[i] = r();
    q.anchorY[i] = r();
    q.tileMulX[i] = r() < 0.5 ? 0 : r() * 4;
    q.tileMulY[i] = r() < 0.5 ? 0 : r() * 4;
    q.tileOffsetU[i] = (r() * 65535) | 0;
    q.tileOffsetV[i] = (r() * 65535) | 0;
    const h = r();
    q.shadowH[i] = h < 0.1 ? 0 : h < 0.12 ? NaN : h < 0.14 ? -1 : h < 0.3 ? 0 : r() * 2;
    q.shadowOffX[i] = r() * 4 - 2;
    q.shadowOffY[i] = r() * 4 - 2;
    q.type[i] = (r() * 7) | 0;
    const k = r();
    const e = (r() * keys.entities) | 0;
    const flags = [0, KC, KC | KT, KT][(r() * 4) | 0];
    q.key[i] = k < 0.05 ? KEY_NONE
      : k < 0.08 && keys.decorations > 0 ? (keys.entities + ((r() * keys.decorations) | 0) | flags) >>> 0
        : k < 0.1 ? keys.keyBase + ((r() * 100) | 0)
          : (e | flags) >>> 0;
  }
}

/** A shuffled list of the queue's rows, in its own block. */
function shuffledRows(session, r, n, name = 'indices') {
  const order = session.alloc(Uint32Array, n, name);
  for (let i = 0; i < n; i++) order[i] = i;
  for (let i = n - 1; i > 0; i--) {
    const j = (r() * (i + 1)) | 0;
    const t = order[i];
    order[i] = order[j];
    order[j] = t;
  }
  return order;
}

/**
 * DX-ONEPATH decision 1: the sun frames' region's light table and pool, as a scene sizes them (the 1 024 lights and 65 536
 * words the region held before), for a revision that sizes them (keyedSunPoolWords); an older one's own constants.
 */
const SUN_LIGHTS = 1024;
const SUN_POOL = 65536;
const sunLights = (C) => C.LAMP_FRAMES_LIGHTS ?? SUN_LIGHTS;
const sunPoolWords = (C) => C.KEYED_SUN_POOL_WORDS ?? SUN_POOL;
function sunRegionLayout(session, C) {
  if (typeof C.keyedSunPoolWords !== 'function') return { keyedSunByte: session.malloc(C.keyedSunRegionBytes(), 'keyedSun') };
  const byte = session.malloc(C.keyedSunRegionBytes(SUN_LIGHTS, SUN_POOL), 'keyedSun');
  return {
    keyedSunByte: byte, keyedSunLights: SUN_LIGHTS, keyedSunPoolByte: byte + C.keyedSunRegionBytes(SUN_LIGHTS),
    keyedSunPoolWords: SUN_POOL,
  };
}

/**
 * The client bound on the ASan module's memory: its column tables, index scratch (indexCap u32) and results (144 bytes,
 * the packResults region) each malloc'd; and the revision's sun frames' region when keyedSunByte is asked for. The shipped kernel's exports, and the ASan build's.
 */
async function bindPack(session, S, { rows, indexCap = rows, keyedSun = false, ways = 0 }) {
  const cols = S.tables.GPU_PACK_COLUMNS.length;
  const layout = {
    tableByte: session.malloc(4 * cols * 4, 'packTables'),
    tableSlots: 4,
    indexByte: session.malloc(indexCap * 4, 'packIndices'),
    indexCap,
    resultsByte: session.malloc(144, 'packResults'),
  };
  if (keyedSun) Object.assign(layout, sunRegionLayout(session, S.client));
  // DX-ONEPATH item 4: the casters' records' region for `ways` entities.
  if (ways > 0) {
    layout.casterWaysByte = session.malloc(S.client.casterWaysRegionBytes(ways), 'casterWays');
    layout.casterWaysEntities = ways;
  }
  const b = await S.client.bindGpuPack(session.memory, layout);
  const shipped = {};
  const asan = {};
  // The ASan exports counted: a case whose client declined (-1, no kernel call) would compare two untouched outputs.
  // By export too (ranExports): a case whose client took another export would test that one, not its own.
  const counter = { n: 0, by: {} };
  for (const [field, name] of Object.entries(FNS)) {
    if (typeof b[field] !== 'function') continue;
    shipped[field] = b[field];
    const fn = session.fn(name);
    counter.by[field] = 0;
    asan[field] = (...args) => {
      counter.n++;
      counter.by[field]++;
      return fn(...args);
    };
  }
  return { b, shipped, asan, counter };
}

/**
 * One call on the ASan build, then on the shipped kernel: `call` makes it (a fresh context each time) and returns what
 * the client handed back; outs, the arrays it writes ([name, view]). Null, or how the two differ (or that the client
 * called no kernel).
 */
function dual(session, P, outs, call) {
  const res = new Uint8Array(session.buffer, P.b.resultsByte, 16);
  const once = (fns) => {
    for (const [, v] of outs) bytesOf(v).fill(0xa5);
    res.fill(0xa5);
    Object.assign(P.b, fns);
    const state = JSON.stringify(call());
    return { state, outs: outs.map(([, v]) => snapshot(v)), res: snapshot(res) };
  };
  const before = P.counter.n;
  const got = once(P.asan);
  if (P.counter.n === before) return `the client called no kernel (it returned ${got.state})`;
  const want = once(P.shipped);
  if (got.state !== want.state) return `returned ${got.state}; the shipped kernel ${want.state}`;
  for (let i = 0; i < outs.length; i++) {
    const at = firstDifference(got.outs[i], want.outs[i]);
    if (at >= 0) return `${outs[i][0]} differs from the shipped kernel's at byte ${at}`;
  }
  if (firstDifference(got.res, want.res) >= 0) return 'the results words differ from the shipped kernel\'s';
  return null;
}

/** Several dual calls of one case: the first difference. */
function firstMismatch(list) {
  return list.find((m) => m) || null;
}

/**
 * Null when the case's calls ran every export of `want` on the ASan build (bindPack's counts) and none of `not`; else
 * which ran. A case whose client took another form (a column it declined, a path it did not take) would test that one.
 */
function ranExports(P, want, not = []) {
  const by = P.counter.by;
  const missing = want.filter((f) => !(by[f] > 0));
  const extra = not.filter((f) => by[f] > 0);
  if (!missing.length && !extra.length) return null;
  const ran = Object.keys(by).filter((f) => by[f] > 0).map((f) => `${FNS[f]} x${by[f]}`).join(', ') || 'none';
  const what = missing.length ? `${missing.map((f) => FNS[f]).join(', ')} did not run` : `${extra.map((f) => FNS[f]).join(', ')} ran`;
  return `${what} (ran: ${ran})`;
}

/**
 * The group with its first case on a fresh module (the session's own reset). ASan's allocator keeps the regions it carved
 * for each size class, so the quarantine's churn over a full run's groups grew the shared memory past its first size in
 * the E-394 group (the harness refuses a grown memory: the clients compare buffers); each of the groups added with it
 * starts from an empty heap. Not counted as an instance a report or a trap started (runAsan's note at the end).
 */
function onFreshModule(group) {
  const [first, ...rest] = group.cases;
  if (!first) return group;
  const run = async (ctx) => {
    await ctx.session.reset();
    ctx.session.instances--;
    return first.run(ctx);
  };
  return { ...group, cases: [{ ...first, run }, ...rest] };
}

/** wasmMemoryMap.js STAMP_SCAN_BOUNDS_DOUBLES: the bounds pack_casters_keyed_scan_xy writes (minX, minY, maxX, maxY, NaN, n). */
const SCAN_BOUNDS_DOUBLES = 6;

/**
 * E-331: where the scan writes the stamp's x, y and bounds (shadowStampClient.js stampScanTarget's shape): x and y of
 * exactly the `n` rows the call writes (the product's regions hold maxSun, which the capacity may not pass), the bounds,
 * and maxSun the call's capacity.
 */
function scanTarget(session, n, cap) {
  const xs = session.alloc(Float32Array, n, 'stamp scan x', cap);
  const ys = session.alloc(Float32Array, n, 'stamp scan y', cap);
  const bounds = session.alloc(Float64Array, SCAN_BOUNDS_DOUBLES, 'stamp scan bounds');
  return { xs, ys, bounds, scan: { xByte: xs.byteOffset, yByte: ys.byteOffset, boundsByte: bounds.byteOffset, maxSun: cap } };
}

const nOf = (opts, rows, cap) => Math.min(opts.indices ? opts.indexCount : rows, cap);

/** E-492: the keyed pack's held words for `keys` keys (gpuPackClient.js GPU_KEYED_HELD_WORDS u32 each; 12 before it). */
const heldWords = (session, S, keys) => session.alloc(Uint32Array, keys * (S.client.GPU_KEYED_HELD_WORDS ?? 12), 'held words');

/** E-193: the keyed pack's marks for `rows` queue rows (a bit a row, whole u32), a block of exactly that. */
const markWords = (session, rows) => session.alloc(Uint32Array, (rows + 31) >>> 5, 'marks');

// --- gpuPackKeyed.test.js: the keyed pack ----------------------------------------------------------------------------

function keyedCase(S, seed, variant, { tex }) {
  return async (ctx) => {
    const { session } = ctx;
    const N = 5000;
    const ENTITIES = 12000;
    const r = rng(seed);
    const q = queueColumns(session, S, N);
    fillQueue(q, r, { entities: ENTITIES, keyBase: ENTITIES, decorations: 0 });
    const order = shuffledRows(session, r, N);
    const P = await bindPack(session, S, { rows: N });
    const { opts, cap } = variant(q, order, N);
    const n = nOf(opts, N, cap);
    const G = S.gql;
    const rowsOut = session.alloc(Uint32Array, n, 'rows');
    const slots = session.alloc(Float32Array, n * G.GPU_INDEXED_SLOT_FLOATS, 'slots');
    const updates = session.alloc(Uint32Array, n * S.client.GPU_KEYED_ROW_WORDS, 'updates');
    const texUpdates = tex ? session.alloc(Uint32Array, n * S.client.GPU_KEYED_TEX_WORDS, 'texture updates') : null;
    // E-492: the held words, keyBase and a slot a row (each call starts from the fill dual writes: no row's words).
    const held = heldWords(session, S, ENTITIES + n);
    const marks = markWords(session, N);
    const outs = [['rows', rowsOut], ['slots', slots], ['updates', updates], ['held words', held]];
    if (texUpdates) outs.push(['texture updates', texUpdates]);
    const m2 = dual(session, P, outs, () => {
      const keyed = {
        keyBase: ENTITIES, updatesByte: updates.byteOffset, updates: 0,
        texUpdatesByte: texUpdates ? texUpdates.byteOffset : 0, texUpdates: 0,
        heldByte: held.byteOffset, heldKeys: ENTITIES + n, marksByte: marks.byteOffset, markRows: N,
      };
      const c = G.makePackContext(q, opts, cap, {});
      const got = S.client.packKeyedRowsByRowWasm(P.b, q, c, rowsOut, slots, keyed, cap);
      return [got, keyed.updates, keyed.texUpdates];
    });
    return { calls: P.counter.n, rows: n, mismatch: firstMismatch([m2]) };
  };
}

function keyedGroup(S, quick) {
  const W = S.gql.GPU_SPACE_WORLD;
  const variants = [
    ['painter order', (q, o, N) => ({ opts: { space: W, indices: o, indexCount: N, type: q.type }, cap: N })],
    ['capacity under count', (q, o, N) => ({ opts: { space: W, indices: o, indexCount: N, type: q.type }, cap: 3210 })],
    ['no list', (q, o, N) => ({ opts: { space: W, type: q.type }, cap: N })],
    ['no type column', (q, o, N) => ({ opts: { space: W, indices: o, indexCount: N }, cap: N })],
    ['indices copied', (q, o, N) => ({ opts: { space: W, indices: Uint32Array.from(o), indexCount: N, type: q.type }, cap: N })],
    ['a short list', (q, o) => ({ opts: { space: W, indices: o, indexCount: 999, type: q.type }, cap: 5000 })],
  ];
  const cases = [];
  for (const seed of quick ? [177] : [177, 178]) {
    for (const [label, v] of variants) {
      for (const tex of [false, true]) {
        cases.push({ label: `seed ${seed}, ${label}${tex ? ', texture updates' : ''}`, run: keyedCase(S, seed, v, { tex }) });
      }
    }
  }
  return { label: 'gpuPackKeyed: the keyed pack', cases };
}

// --- gpuPackKeyedGbuf.test.js: the G-buffer words ----------------------------------------------------------------------

function gbufCase(S, seed, variant) {
  return async (ctx) => {
    const { session } = ctx;
    const N = 4000;
    const ENTITIES = 70000;
    const DECORATIONS = 300;
    const KEY_BASE = ENTITIES + DECORATIONS;
    const Z_VALUES = [-32768, -5, 0, 0, 0, 3, 7, 32767];
    const r = rng(seed);
    const q = queueColumns(session, S, N);
    fillQueue(q, r, { entities: ENTITIES, keyBase: KEY_BASE, decorations: DECORATIONS });
    q.key[0] = 0;
    q.key[1] = ENTITIES - 1;
    q.key[2] = 65534;
    q.key[3] = (65535 | 0x80000000) >>> 0;
    q.key[4] = 65536;
    const order = shuffledRows(session, r, N);
    const flags = session.alloc(Uint8Array, ENTITIES, 'gbufFlags');
    const selfShadow = session.alloc(Uint8Array, ENTITIES, 'selfShadow');
    const zIndex = session.alloc(Int16Array, ENTITIES, 'zIndex');
    for (let e = 0; e < ENTITIES; e++) {
      flags[e] = (r() * 256) | 0;
      selfShadow[e] = (r() * 256) | 0;
      zIndex[e] = Z_VALUES[(r() * Z_VALUES.length) | 0];
    }
    const zOf = (i) => {
      const ke = (q.key[i] & ~0xc0000000) >>> 0;
      return q.key[i] !== KEY_NONE && ke < ENTITIES ? zIndex[ke] : 0;
    };
    const zOrder = session.alloc(Uint32Array, N, 'zIndex order');
    zOrder.set(Array.from(order).sort((a, b) => zOf(a) - zOf(b)));
    // A selfShadow column shorter than the flags: in a block of its own, so the kernel's bound is what ASan checks.
    const selfShort = session.alloc(Uint8Array, ENTITIES >> 1, 'selfShadow (short)');
    selfShort.set(selfShadow.subarray(0, ENTITIES >> 1));
    const P = await bindPack(session, S, { rows: N });
    const v = variant({ q, order, zOrder, flags, selfShadow, selfShort, zIndex, N });
    const cap = v.cap ?? N;
    const n = nOf(v.opts, N, cap);
    const G = S.gql;
    const rowsOut = session.alloc(Uint32Array, n, 'rows');
    const slots = session.alloc(Float32Array, n, 'slots');
    const updates = session.alloc(Uint32Array, n * S.client.GPU_KEYED_ROW_WORDS, 'updates');
    const texUpdates = v.texUpdates ? session.alloc(Uint32Array, n * S.client.GPU_KEYED_TEX_WORDS, 'texture updates') : null;
    const gbufOut = session.alloc(Float32Array, n * G.GPU_GBUF_FLOATS, 'G-buffer words');
    // E-492: the held words, as keyedCase's.
    const held = heldWords(session, S, KEY_BASE + n);
    const marks = markWords(session, N);
    const outs = [['rows', rowsOut], ['slots', slots], ['updates', updates], ['G-buffer words', gbufOut], ['held words', held]];
    if (texUpdates) outs.push(['texture updates', texUpdates]);
    let mismatch = dual(session, P, outs, () => {
      const keyed = {
        keyBase: KEY_BASE, updatesByte: updates.byteOffset, updates: 0,
        texUpdatesByte: texUpdates ? texUpdates.byteOffset : 0, texUpdates: 0,
        heldByte: held.byteOffset, heldKeys: KEY_BASE + n, marksByte: marks.byteOffset, markRows: N,
        gbufOut, gbufFlags: flags, gbufSelf: v.self, gbufZ: v.z,
      };
      const c = G.makePackContext(q, v.opts, cap, {});
      const got = S.client.packKeyedRowsByRowWasm(P.b, q, c, rowsOut, slots, keyed, cap);
      return [got, keyed.updates, keyed.texUpdates, keyed.gbufWritten];
    });
    // E-387: the words' own export ran (a pack that declined the words would run the plain one).
    if (!mismatch) mismatch = ranExports(P, ['spritesKeyedRowsGbuf'], ['spritesKeyedRows']);
    return { calls: P.counter.n, rows: n, mismatch };
  };
}

function gbufGroup(S, quick) {
  const W = S.gql.GPU_SPACE_WORLD;
  const painter = (s) => ({ space: W, indices: s.order, indexCount: s.N, type: s.q.type });
  const zFirst = (s) => ({ space: W, indices: s.zOrder, indexCount: s.N, type: s.q.type });
  const variants = [
    ['painter order, no bands', (s) => ({ opts: painter(s), self: s.selfShadow, z: null })],
    ['no bands, an empty zIndex column', (s) => ({ opts: painter(s), self: s.selfShadow, z: new Int16Array(0) })],
    ['painter order, bands', (s) => ({ opts: painter(s), self: s.selfShadow, z: s.zIndex })],
    ['zIndex first, bands', (s) => ({ opts: zFirst(s), self: s.selfShadow, z: s.zIndex })],
    ['selfShadow shorter than the flags', (s) => ({ opts: painter(s), self: s.selfShort, z: s.zIndex })],
    ['no selfShadow', (s) => ({ opts: painter(s), self: null, z: s.zIndex })],
    ['an empty selfShadow', (s) => ({ opts: painter(s), self: new Uint8Array(0), z: null })],
    ['texture updates', (s) => ({ opts: painter(s), self: s.selfShadow, z: s.zIndex, texUpdates: true })],
    ['no bands, a short selfShadow', (s) => ({ opts: zFirst(s), self: s.selfShort, z: null })],
    ['capacity under count', (s) => ({ opts: painter(s), cap: 3210, self: s.selfShadow, z: s.zIndex })],
    ['capacity under count, no bands', (s) => ({ opts: zFirst(s), cap: 1777, self: s.selfShadow, z: null })],
    ['no list', (s) => ({ opts: { space: W, type: s.q.type }, self: s.selfShadow, z: s.zIndex })],
    ['no type column', (s) => ({ opts: { space: W, indices: s.order, indexCount: s.N }, self: s.selfShadow, z: s.zIndex })],
    ['indices copied', (s) => ({ opts: { space: W, indices: Uint32Array.from(s.zOrder), indexCount: s.N, type: s.q.type }, self: s.selfShadow, z: s.zIndex })],
    ['a short list', (s) => ({ opts: { space: W, indices: s.zOrder, indexCount: 999, type: s.q.type }, self: s.selfShadow, z: s.zIndex })],
  ];
  const cases = [];
  for (const seed of quick ? [387] : [387, 388]) {
    for (const [label, v] of variants) cases.push({ label: `seed ${seed}, ${label}`, run: gbufCase(S, seed, v) });
  }
  return { label: 'gpuPackKeyedGbuf: the G-buffer words', cases };
}

// --- the keyed caster scan ----------------------------------------------------------------------

/** The scan's casters among the first `count` rows (compactShadowCasterIndices' test), in order. */
function castersOf(q, count, typed) {
  const out = [];
  for (let i = 0; i < count; i++) {
    if (typed && q.type[i] === 3) continue;
    if (!(q.shadowH[i] > 0)) continue;
    out.push(i);
  }
  return out;
}

function castersCase(S, seed, what) {
  return async (ctx) => {
    const { session } = ctx;
    const N = 5000;
    const ENTITIES = 12000;
    const KEY_BASE = ENTITIES;
    const r = rng(seed);
    const q = queueColumns(session, S, N);
    fillQueue(q, r, { entities: ENTITIES, keyBase: KEY_BASE, decorations: 0 });
    // As gpuPackKeyed: the rows without a key cast nothing, but the one a case points at.
    let keyless = -1;
    for (let i = 0; i < N; i++) {
      if (((q.key[i] & ~0xc0000000) >>> 0) < KEY_BASE) continue;
      if (keyless < 0) keyless = i;
      q.shadowH[i] = 0;
    }
    const P = await bindPack(session, S, { rows: N });
    const G = S.gql;
    const KF = G.GPU_KEYED_CASTER_FLOATS;
    if (what.keylessCasts) q.shadowH[keyless] = 1;
    // The xy scan's caster without a key is one (a glow's row is none): the scan stops there and writes no bounds.
    if (what.keylessCasts && what.xy) q.type[keyless] = 0;
    if (what.oddXY) {
      // E-331's bounds: an x or y NaN (the flag), infinite, -0 or the float range's ends now and then.
      const odd = [NaN, Infinity, -Infinity, -0, 3.4e38, -3.4e38];
      for (let i = 0; i < N; i++) {
        if (r() < 0.03) q.x[i] = odd[(r() * odd.length) | 0];
        if (r() < 0.03) q.y[i] = odd[(r() * odd.length) | 0];
      }
    }
    if (what.roots) {
      // DX-GPUANIM phase 6 step 7: piece roots (PIECE_ROOT_TEXTURE, 0 to 255 layers) among rows whose pieces byte is
      // stale: the scan reads the byte at a root's row only.
      for (let i = 0; i < N; i++) {
        q.pieces[i] = (r() * 256) | 0;
        if (r() < 0.2) q.textureId[i] = 0xffffff;
      }
    }
    const count = what.count ?? N;
    const cap = what.cap ?? N;
    const typed = !what.noType;
    const base = what.noPieces ? { ...q, pieces: undefined } : q;
    const qq = typed ? base : { ...base, type: null };
    // Exactly as many rows as the scan writes (every caster of the rows, at most cap).
    const n = Math.min(castersOf(q, count, typed).length, cap);
    const dst = session.alloc(Float32Array, n * KF, 'keyed caster rows');
    if (what.xy) {
      // E-331: the scan that also writes the stamp's x, y and bounds (no sun frames: sunFramesCase has those).
      const T = scanTarget(session, n, cap);
      const outs = [['keyed caster rows', dst], ['scan x', T.xs], ['scan y', T.ys], ['scan bounds', T.bounds]];
      let got = 0;
      let mismatch = dual(session, P, outs, () => {
        got = S.client.packKeyedCastersScanWasm(P.b, qq, count, dst, KEY_BASE, cap, null, T.scan);
        return [got];
      });
      if (!mismatch) mismatch = ranExports(P, ['castersKeyedScanXy'], ['castersKeyedScan']);
      // The bounds came with the rows (the shipped kernel's run is the one left): their count is the rows returned.
      if (!mismatch && got >= 0 && T.bounds[5] !== got) mismatch = `the bounds count ${T.bounds[5]} rows, the scan returned ${got}`;
      return { calls: P.counter.n, rows: n, mismatch };
    }
    const mismatch = dual(session, P, [['keyed caster rows', dst]], () => [S.client.packKeyedCastersScanWasm(P.b, qq, count, dst, KEY_BASE, cap)]);
    return { calls: P.counter.n, rows: n, mismatch };
  };
}

function castersGroup(S) {
  const cases = [];
  const add = (label, what) => cases.push({ label, run: castersCase(S, label.length * 7919 + 192, what) });
  add('the scan, every row', {});
  add('the scan, a cap under the casters', { cap: 1000 });
  add('the scan, a prefix of the queue', { count: 1777 });
  add('the scan, no type column', { noType: true });
  add('the scan, a caster without a key', { keylessCasts: true });
  add('the scan, no rows', { count: 0 });
  add('the scan, capacity 0', { cap: 0 });
  add('the scan, capacity 1', { cap: 1 });
  add('the scan, one row', { count: 1 });
  add('the scan, piece roots among stale pieces bytes', { roots: true });
  add('the scan, piece roots, a cap under the casters', { roots: true, cap: 777 });
  add('the scan, piece roots, a queue without the pieces column', { roots: true, noPieces: true });
  add('the scan with x and y, piece roots', { roots: true, xy: true });
  return { label: 'the keyed caster scan', cases };
}

// --- edge cases ------------------------------------------------------------------------------------------------------

function edgeGroup(S) {
  const cases = [];
  const W = S.gql.GPU_SPACE_WORLD;
  const add = (label, run) => cases.push({ label, run });
  /** A keyed pack on a queue of `rows` with `keyOf(i)` for keys, entity columns of `entities`. */
  const keyedEdge = (label, { rows, cap, keyBase, keyOf, entities = 64, selfN = entities, zN = entities, listed = true }) => add(label, async (ctx) => {
    const { session } = ctx;
    const r = rng(rows * 31 + cap);
    const q = queueColumns(session, S, rows);
    fillQueue(q, r, { entities, keyBase, decorations: 0 });
    for (let i = 0; i < rows; i++) q.key[i] = keyOf(i, rows) >>> 0;
    const order = shuffledRows(session, r, rows);
    const flags = session.alloc(Uint8Array, entities, 'gbufFlags');
    const self = selfN > 0 ? session.alloc(Uint8Array, selfN, 'selfShadow') : null;
    const z = zN > 0 ? session.alloc(Int16Array, zN, 'zIndex') : null;
    for (let e = 0; e < entities; e++) flags[e] = (r() * 256) | 0;
    if (self) for (let e = 0; e < selfN; e++) self[e] = (r() * 256) | 0;
    if (z) for (let e = 0; e < zN; e++) z[e] = (r() * 9) | 0;
    const P = await bindPack(session, S, { rows });
    const opts = listed ? { space: W, indices: order, indexCount: rows, type: q.type } : { space: W, type: q.type };
    const n = nOf(opts, rows, cap);
    const G = S.gql;
    const rowsOut = session.alloc(Uint32Array, n, 'rows');
    const slots = session.alloc(Float32Array, n, 'slots');
    const updates = session.alloc(Uint32Array, n * S.client.GPU_KEYED_ROW_WORDS, 'updates');
    const texUpdates = session.alloc(Uint32Array, n * S.client.GPU_KEYED_TEX_WORDS, 'texture updates');
    const gbufOut = session.alloc(Float32Array, n * G.GPU_GBUF_FLOATS, 'G-buffer words');
    // E-492 and E-193: the held words (keyBase and a slot a row) and the marks, which the client asks for since; without
    // them it declined every case here and called no kernel.
    const held = heldWords(session, S, keyBase + n);
    const marks = markWords(session, rows);
    const outs = [['rows', rowsOut], ['slots', slots], ['updates', updates], ['texture updates', texUpdates], ['G-buffer words', gbufOut],
      ['held words', held]];
    let mismatch = dual(session, P, outs, () => {
      const keyed = {
        keyBase, updatesByte: updates.byteOffset, updates: 0,
        texUpdatesByte: texUpdates.byteOffset, texUpdates: 0, gbufOut, gbufFlags: flags, gbufSelf: self, gbufZ: z,
        heldByte: held.byteOffset, heldKeys: keyBase + n, marksByte: marks.byteOffset, markRows: rows,
      };
      const c = G.makePackContext(q, opts, cap, {});
      return [S.client.packKeyedRowsByRowWasm(P.b, q, c, rowsOut, slots, keyed, cap), keyed.updates, keyed.texUpdates,
        keyed.gbufWritten];
    });
    if (!mismatch) mismatch = ranExports(P, ['spritesKeyedRowsGbuf'], ['spritesKeyedRows']);
    return { calls: P.counter.n, rows: n, mismatch };
  });
  const KC = 0x80000000;
  const KT = 0x40000000;
  keyedEdge('one row, capacity 1', { rows: 1, cap: 1, keyBase: 64, keyOf: () => 5 | KC });
  keyedEdge('one row, capacity 0', { rows: 1, cap: 0, keyBase: 64, keyOf: () => 5 });
  keyedEdge('one row, no list', { rows: 1, cap: 1, keyBase: 64, keyOf: () => 63 | KC | KT, listed: false });
  keyedEdge('every key missing', { rows: 300, cap: 300, keyBase: 64, keyOf: () => KEY_NONE });
  keyedEdge('every key at keyBase', { rows: 300, cap: 300, keyBase: 64, keyOf: () => 64 });
  keyedEdge('every key at keyBase - 1, changed and texture-only', { rows: 300, cap: 300, keyBase: 64, keyOf: (i) => 63 | KC | (i & 1 ? KT : 0) });
  keyedEdge('keyBase 0', { rows: 300, cap: 300, keyBase: 0, keyOf: (i) => i });
  keyedEdge('keys at the entities\' end and past it, selfShadow one short', {
    rows: 300, cap: 300, keyBase: 1000, entities: 64, selfN: 63, keyOf: (i) => [63, 64, 62 | KC, 65 | KT, 0, 999, 1000][i % 7],
  });
  keyedEdge('the zIndex column exactly the entities, every key an entity at its end', { rows: 200, cap: 200, keyBase: 64, entities: 64, zN: 64, keyOf: () => 63 });
  keyedEdge('capacity one under the rows', { rows: 257, cap: 256, keyBase: 64, keyOf: (i) => i % 70 });
  // The scan where only the queue's last row casts, and its output exactly one row.
  add('the scan: only the last row casts', async (ctx) => {
    const { session } = ctx;
    const rows = 777;
    const q = queueColumns(session, S, rows);
    fillQueue(q, rng(777), { entities: 64, keyBase: 64, decorations: 0 });
    for (let i = 0; i < rows; i++) {
      q.shadowH[i] = i === rows - 1 ? 1.5 : 0;
      q.key[i] = i % 64;
    }
    q.type[rows - 1] = 0;
    const P = await bindPack(session, S, { rows });
    const dst = session.alloc(Float32Array, S.gql.GPU_KEYED_CASTER_FLOATS, 'keyed caster rows');
    const mismatch = dual(session, P, [['keyed caster rows', dst]], () => [S.client.packKeyedCastersScanWasm(P.b, q, rows, dst, 64, rows)]);
    return { calls: P.counter.n, rows: 1, mismatch };
  });
  return { label: 'edge cases', cases };
}

// --- E-372: the keyed caster scan writing the sun frames (a revision whose scan has them) --------------------------------

/**
 * Direction tables by sheet id, as sunFrameTables makes them (count, groups, maxFrames, front, uniform, solid, frameAt,
 * frameOf, frameShift), of every shape: one direction, one group, one frame, fronts at the last direction, and frames
 * ±(texture + 1). DX-ONEPATH 4b: on a contact now and then, on another floor (its facingScaleY, its floorRatio), with the
 * sun's turn, and a frameShift of -1 (none resolved) for some. With `deferring` (a revision that leaves a sheet's casters
 * to the JS: KEYED_SUN_DEFER), a front past its directions and a table without frames too; DX-ONEPATH decision 1 made
 * those errors.
 */
function sunTables(r, deferring = true) {
  const shapes = [
    [1, 1, 1, true], [4, 1, 1, true], [8, 2, 4, true], [16, 3, 7, true], [5, 2, 3, false], [8, 1, 6, false],
    [3, 4, 2, true], [2, 1, 1, false], [12, 2, 5, true], [8, 3, 1, true],
  ];
  const tables = [];
  shapes.forEach(([count, groups, maxFrames, uniform], k) => {
    const size = count * groups * maxFrames;
    const frame = () => (r() < 0.5 ? 1 : -1) * (1 + ((r() * 60000) | 0));
    const frameAt = new Int32Array(size).map(frame);
    const frameOf = uniform ? new Int32Array(size).map(frame) : new Int32Array(0);
    const angles = Float64Array.from({ length: count }, (_, d) => -Math.PI + (d + 0.5) * ((2 * Math.PI) / count) + (r() - 0.5) * 0.1);
    tables[k * 3] = {
      count, groups, maxFrames, uniform, solid: k % 4 === 3, contact: k % 3 === 1,
      angles, start: count > 0 ? angles[0] : 0, step: (2 * Math.PI) / count,
      facingScaleY: k % 5 === 2 ? 0.6 : 1, floorRatio: k % 4 === 1 ? 1.3 : 1, turn: Float64Array.of(r() * 16 - 8),
      // A fixed card's front: its last direction for some, past its directions for one (left to the JS).
      front: k === 6 && deferring ? count : k % 2 ? count - 1 : 0,
      frameAt, frameOf, frameShift: uniform ? (k % 3) - 1 : -1,
    };
  });
  // A table with no frames (left to the JS).
  if (deferring) tables[40] = {
    count: 0, groups: 1, maxFrames: 1, uniform: true, solid: false, contact: false, front: 0, frameAt: new Int32Array(0),
    frameOf: new Int32Array(0), frameShift: 0, angles: new Float64Array(0), start: 0, step: 1, facingScaleY: 1, floorRatio: 1,
    turn: new Float64Array(1),
  };
  return tables;
}

/**
 * The sheet table's part of a separate region (keyedSunViews'): before DX-ONEPATH decision 2, a block of the fixed
 * KEYED_SUN_SHEETS descriptors; since, none until syncKeyedSunTables lays the table at the pool's start (isolateSheetTable
 * then moves it into a block of exactly its descriptors).
 */
function sheetTablePart(session, C) {
  if (C.KEYED_SUN_SHEETS === undefined) {
    return { sheets: new Uint32Array(0), sheetsByte: 0, sheetCount: 0, frameOf: [], frameAt: [], frameShift: new Int32Array(0) };
  }
  const sheets = session.alloc(Uint32Array, C.KEYED_SUN_SHEETS * C.KEYED_SUN_SHEET_WORDS, 'keyedSun sheets');
  return {
    sheets, sheetsByte: sheets.byteOffset, frameOf: new Array(C.KEYED_SUN_SHEETS).fill(null),
    frameAt: new Array(C.KEYED_SUN_SHEETS).fill(null), frameShift: new Int32Array(C.KEYED_SUN_SHEETS).fill(-2),
  };
}

/** The sheet ids a region's sheet table holds: decision 2's descriptors (sheetCount), the fixed 256 before. */
const sheetSlots = (C, region) => (C.KEYED_SUN_SHEETS ?? region.sheetCount) | 0;

/**
 * DX-ONEPATH decision 2: the synced sheet table (at the pool's start) moved into a block of exactly its descriptors, so a
 * sheet id read past them reports; nothing before decision 2 (a block of its own already).
 */
function isolateSheetTable(session, C, region) {
  if (C.KEYED_SUN_SHEETS !== undefined || !(region.sheetCount > 0)) return;
  const own = session.alloc(Uint32Array, region.sheets.length, `keyedSun sheets (${region.sheetCount} ids)`);
  own.set(region.sheets);
  region.sheets = own;
  region.sheetsByte = own.byteOffset;
}

/** The sun frames' region with each sub-table in a block of its own (keyedSunViews' shape, one block a part). */
function separateRegion(session, C, listCap) {
  const block = session.alloc(Uint32Array, C.KEYED_SUN_BLOCK_WORDS, 'keyedSun block');
  const sheetTable = sheetTablePart(session, C);
  const list = session.alloc(Uint32Array, 2 * listCap, `keyedSun list (${listCap} pairs)`);
  const pool = session.alloc(Int32Array, sunPoolWords(C), 'keyedSun pool');
  return {
    byte: block.byteOffset, block, ...sheetTable, list, listByte: list.byteOffset, listCap,
    pool, poolByte: pool.byteOffset, tables: null,
  };
}

/**
 * Each synced sheet's frame tables moved out of the pool into blocks of exactly their size (DX-ONEPATH 4b: its angles and
 * its four doubles too); the descriptors repointed.
 */
function isolateFrameTables(session, C, region) {
  const SW = C.KEYED_SUN_SHEET_WORDS;
  const D = C.KEYED_SUN_SHEET;
  isolateSheetTable(session, C, region);
  for (let sheet = 0; sheet < sheetSlots(C, region); sheet++) {
    const w = sheet * SW;
    const flags = region.sheets[w + D.FLAGS];
    if (!(flags & C.KEYED_SUN_TABLE) || (flags & C.KEYED_SUN_DEFER)) continue;
    const size = region.sheets[w + D.COUNT] * region.sheets[w + D.GROUPS] * region.sheets[w + D.MAX_FRAMES];
    for (const [word, uniformOnly] of [[D.FRAME_AT, false], [D.FRAME_OF, true]]) {
      if (uniformOnly && !(flags & C.KEYED_SUN_UNIFORM)) continue;
      const from = region.sheets[w + word];
      const own = session.alloc(Int32Array, size, `frame table (sheet ${sheet}, ${word === D.FRAME_AT ? 'frameAt' : 'frameOf'}, ${size} entries)`);
      own.set(new Int32Array(session.buffer, from, size));
      region.sheets[w + word] = own.byteOffset;
    }
    for (const [word, doubles] of [[D.ANGLES, region.sheets[w + D.COUNT]], [D.DOUBLES, 4]]) {
      const own = session.alloc(Float64Array, doubles, `${word === D.ANGLES ? 'angles' : 'doubles'} (sheet ${sheet}, ${doubles})`);
      own.set(new Float64Array(session.buffer, region.sheets[w + word], doubles));
      region.sheets[w + word] = own.byteOffset;
    }
  }
}

/** Facings at their edges: NaN, past a turn, huge, a whole turn, negative; aims of 0 and not. */
const FACINGS = [NaN, 7.5, -13.1, 1e30, -1e30, 2 * Math.PI, -2 * Math.PI, 0, -0.5, 1e7];

/** DX-ONEPATH 4b: DirectionalSprite's facing columns (aimX, aimY, facingFrom, facing), each a block of n. */
function facingColumns(session, r, n) {
  const c = {
    aimX: session.alloc(Float32Array, n, 'DirectionalSprite.aimX'),
    aimY: session.alloc(Float32Array, n, 'DirectionalSprite.aimY'),
    facingFrom: session.alloc(Uint8Array, n, 'DirectionalSprite.facingFrom'),
    facing: session.alloc(Float32Array, n, 'DirectionalSprite.facing'),
  };
  for (let i = 0; i < n; i++) {
    c.aimX[i] = r() < 0.3 ? 0 : (r() - 0.5) * 200;
    c.aimY[i] = r() < 0.3 ? 0 : (r() - 0.5) * 200;
    c.facingFrom[i] = r() < 0.6 ? 0 : r() < 0.8 ? 1 : 2;
    c.facing[i] = r() < 0.1 ? FACINGS[(r() * FACINGS.length) | 0] : (r() - 0.5) * 4 * Math.PI;
  }
  return c;
}

/** A sheet id without a table: past the tables' ids, to the column's top (DX-ONEPATH decision 2: u16 ids). */
function pastSheet(r, dir) {
  return dir.idTop > 255 && r() < 0.5 ? 256 + ((r() * (dir.idTop - 255)) | 0) : 200 + ((r() * 56) | 0);
}

/**
 * The entity columns sunFrameFor reads, and the collector's row types and entities for `rows` queue rows, each in a block
 * of its own; values past every end now and then. `tables` by sheet id, `sheetIds` the ids that have one.
 */
function sunEntityColumns(session, r, tables, sheetIds, rows, n, dir) {
  const u8 = (name) => session.alloc(Uint8Array, n, name);
  const e = {
    types: session.alloc(Uint8Array, rows, 'row types'),
    entities: session.alloc(Int32Array, rows, 'row entities'),
    active: u8('DirectionalSprite.active'), mode: u8('DirectionalSprite.mode'), casts: u8('ShadowCaster.active'),
    sheets: session.alloc(dir.Sheet, n, 'spritesheetId'), kinds: u8('ShadowCaster.sunKind'), orients: u8('ShadowCaster.orient'),
    dirs: session.alloc(dir.Ctor, n, 'directionIndex'), anims: session.alloc(dir.Anim, n, 'animation'),
    frames: session.alloc(Uint16Array, n, 'entity frames'), ...facingColumns(session, r, n),
  };
  for (let i = 0; i < n; i++) {
    const id = r() < 0.1 ? pastSheet(r, dir) : sheetIds[(r() * sheetIds.length) | 0];
    const t = tables[id];
    e.active[i] = r() < 0.05 ? 0 : r() < 0.02 ? 2 : 1;
    e.mode[i] = r() < 0.05 ? 0 : 1;
    e.casts[i] = r() < 0.05 ? 0 : 1;
    e.sheets[i] = id;
    e.kinds[i] = r() < 0.7 ? 0 : r() < 0.6 ? 1 : 2;
    e.orients[i] = r() < 0.2 ? 1 : 0;
    const count = t ? t.count : 4;
    const x = r();
    e.dirs[i] = x < 0.05 ? count : x < 0.08 ? dir.none : x < 0.2 ? Math.max(0, count - 1) : (r() * Math.max(1, count)) | 0;
    const groups = t ? t.groups : 1;
    e.anims[i] = r() < 0.05 ? groups : r() < 0.03 ? (dir.Anim === Uint16Array ? 65535 : 255) : (r() * groups) | 0;
    const most = t ? t.maxFrames : 1;
    e.frames[i] = r() < 0.05 ? most : r() < 0.02 ? 65535 : (r() * most) | 0;
  }
  for (let i = 0; i < rows; i++) {
    e.types[i] = r() < 0.9 ? 0 : (r() * 3) | 0;
    const x = r();
    e.entities[i] = x < 0.01 ? -1 : x < 0.02 ? n + ((r() * 40) | 0) : x < 0.03 ? n - 1 : (r() * n) | 0;
  }
  return e;
}

/**
 * A case's sun frames' region: the product's one region (bindPack's keyedSun), its list's capacity `listCap` pairs, or
 * each sub-table in a block of its own (separateRegion), the frame tables apart too with `isolate`; `tables` synced
 * into it by the revision's syncKeyedSunTables.
 */
function placeSunRegion(session, S, P, tables, { separate, isolate, listCap }) {
  const C = S.client;
  if (separate) P.b.keyedSun = separateRegion(session, C, listCap);
  else if (listCap !== C.KEYED_SUN_LIST_CAP) P.b.keyedSun.listCap = listCap;
  const region = P.b.keyedSun;
  S.worker.syncKeyedSunTables(region, tables);
  if (isolate) isolateFrameTables(session, C, region);
  return region;
}

/** The scan's and the full rows' `sun` columns for a variant: casts (1), frames (2), orients (4) or kinds (8) null. */
function sunColumnsOf(e, variant) {
  return {
    types: e.types, entities: e.entities, active: e.active, mode: e.mode, dirs: e.dirs, anims: e.anims,
    casts: variant & 1 ? null : e.casts, orients: variant & 4 ? null : e.orients, kinds: variant & 8 ? null : e.kinds,
    sheets: e.sheets, frames: variant & 2 ? null : e.frames, aimX: e.aimX, aimY: e.aimY, facingFrom: e.facingFrom,
    facing: e.facing, framed: false, listed: 0,
  };
}

/** sunFramesCase's options; `xy` (E-331): the scan also writes the stamp's x, y and bounds (pack_casters_keyed_scan_xy). */
function sunFramesCase(S, seed, { separate, isolate, listCap, cap, variant, xy = false }) {
  return async (ctx) => {
    const { session } = ctx;
    const C = S.client;
    const G = S.gql;
    const rows = 1500;
    const n = 1500;
    const KEY_BASE = 1 << 20;
    const r = rng(seed);
    const q = queueColumns(session, S, rows);
    fillQueue(q, r, { entities: n, keyBase: KEY_BASE, decorations: 0 });
    for (let i = 0; i < rows; i++) {
      q.key[i] = (((r() * n) | 0) | (r() < 0.1 ? 0x80000000 : 0)) >>> 0;
      q.shadowH[i] = r() < 0.15 ? 0 : r() * 2;
    }
    const deferring = C.KEYED_SUN_DEFER !== undefined;
    const tables = sunTables(r, deferring);
    const sheetIds = tables.map((t, id) => (t ? id : -1)).filter((id) => id >= 0);
    // The entity columns sunFrameFor reads, and the collector's row types and entities; values past every end now and then.
    const e = sunEntityColumns(session, r, tables, sheetIds, rows, n, S.dir);
    const P = await bindPack(session, S, { rows, keyedSun: !separate });
    const region = placeSunRegion(session, S, P, tables, { separate, isolate, listCap });
    const sun = sunColumnsOf(e, variant);
    const typed = !(variant & 16);
    const qq = typed ? q : { ...q, type: null };
    const out = Math.min(castersOf(q, rows, typed).length, cap);
    const dst = session.alloc(Float32Array, out * G.GPU_KEYED_CASTER_FLOATS, 'keyed caster rows');
    const listView = new Uint8Array(session.buffer, region.listByte, 2 * listCap * 4);
    const outs = [['keyed caster rows', dst], ['the list', listView], ['the block', region.block]];
    // E-331: pre-render's scan when the stamp kernel takes its casters' x and y (its stampScanTarget).
    const T = xy ? scanTarget(session, out, cap) : null;
    if (T) outs.push(['scan x', T.xs], ['scan y', T.ys], ['scan bounds', T.bounds]);
    let mismatch = dual(session, P, outs, () => {
      const got = C.packKeyedCastersScanWasm(P.b, qq, rows, dst, KEY_BASE, cap, sun, T ? T.scan : null);
      return [got, sun.framed, sun.listed];
    });
    // The scan took its framed copy (else it wrote the rows of the plain one, and the frames went untested) and wrote
    // frames (the shipped kernel's run is the one left in dst), and, on a revision that defers, the tables left it rows
    // for the JS (a front past its directions, a table without frames: sheets the region does not hold).
    let framed = 0;
    for (let k = 0; k < out; k++) if (dst[k * G.GPU_KEYED_CASTER_FLOATS + 3] !== 0) framed++;
    if (!mismatch && !sun.framed) mismatch = 'the client handed the scan no sun frames (sun.framed false)';
    else if (!mismatch && out > 100 && (framed === 0 || (deferring && sun.listed === 0))) mismatch = `the scan wrote ${framed} frames and listed ${sun.listed} rows`;
    if (!mismatch && xy) mismatch = ranExports(P, ['castersKeyedScanXy'], ['castersKeyedScan']);
    return { calls: P.counter.n, rows: out, mismatch };
  };
}

function sunFramesGroup(S, quick) {
  const cases = [];
  let seed = 372;
  for (const separate of [false, true]) {
    for (const isolate of [false, true]) {
      if (!separate && isolate) continue;
      for (const listCap of [S.client.KEYED_SUN_LIST_CAP, 3, 1, 0]) {
        for (const variant of quick ? [0, 31] : [0, 1, 2, 4, 8, 16, 31]) {
          for (const cap of [1500, 600]) {
            const label = `${separate ? (isolate ? 'own blocks, frame tables apart' : 'own blocks') : 'one region'}, list of ${listCap}, columns ${variant}, cap ${cap}`;
            cases.push({ label, run: sunFramesCase(S, seed++, { separate, isolate, listCap, cap, variant }) });
          }
        }
      }
    }
  }
  return { label: 'E-372: the keyed caster scan writing the sun frames', cases };
}

// --- E-331: the keyed caster scan writing the stamp's x, y and bounds (pack_casters_keyed_scan_xy) -------------------------

/**
 * castersCase's scans and sunFramesCase's with the stamp's scan target (pre-render's _packGpuSun when the stamp kernel takes
 * the casters' x and y: capacity maxSun, the stamp's regions of maxSun): x and y of exactly the rows written, the bounds;
 * odd x and y for the bounds (NaN, infinities, -0), no rows, a scan that ends at a caster without a key (no bounds).
 */
function scanXyGroup(S, quick) {
  const cases = [];
  let seed = 331;
  const add = (label, what) => cases.push({ label: `the scan: ${label}`, run: castersCase(S, 7919 * seed++, { ...what, xy: true }) });
  add('every row', {});
  add('a cap under the casters', { cap: 1000 });
  add('a prefix of the queue', { count: 1777 });
  add('no type column', { noType: true });
  add('a caster without a key (no bounds written)', { keylessCasts: true });
  add('no rows', { count: 0 });
  add('capacity 0', { cap: 0 });
  add('capacity 1', { cap: 1 });
  add('one row', { count: 1 });
  add('x and y NaN, infinite or -0 now and then', { oddXY: true });
  add('odd x and y, a cap under the casters', { oddXY: true, cap: 777 });
  add('odd x and y, no type column', { oddXY: true, noType: true });
  const layouts = [
    ['one region', { separate: false, isolate: false }],
    ['own blocks', { separate: true, isolate: false }],
    ['own blocks, frame tables apart', { separate: true, isolate: true }],
  ];
  for (const [label, layout] of layouts) {
    for (const listCap of [S.client.KEYED_SUN_LIST_CAP, 3, 1, 0]) {
      for (const variant of quick ? [0, 31] : [0, 2, 8, 16, 31]) {
        for (const cap of quick ? [1500] : [1500, 600]) {
          cases.push({
            label: `with the sun frames: ${label}, list of ${listCap}, columns ${variant}, cap ${cap}`,
            run: sunFramesCase(S, 3310 + cases.length, { ...layout, listCap, cap, variant, xy: true }),
          });
        }
      }
    }
  }
  return { label: 'E-331: the keyed caster scan writing the stamp\'s x, y and bounds', cases };
}

// --- direction tables as the scene sends them (castFramesParity.test.js), made by the revision's own sunFrameTables --------

const TWO_PI = Math.PI * 2;
/** Uniform tables of 4 to 32 directions, one whose count is no multiple of four, one direction, an uneven table, a step
 * that is no whole turn's share: the lamps' border geometry (lampTurnGeometry) only for the first kind. */
const TABLE_KINDS = [
  { count: 4 }, { count: 32 }, { count: 8 }, { count: 16 }, { count: 12 }, { count: 6 }, { count: 3 }, { count: 1 },
  { count: 5, uneven: true }, { count: 8, oddStep: true }, { count: 4 },
];

/** A direction table as the scene sends it (spriteDirections.js buildDirectionTable's fields). */
function tableSource(r, kind) {
  const { count } = kind;
  const groups = 1 + ((r() * 3) | 0);
  let uniform = true;
  let step = TWO_PI / count;
  let start = r() < 0.5 ? 0 : r() * step;
  let angles = Array.from({ length: count }, (_, k) => start + k * step);
  if (kind.uneven) {
    uniform = false;
    angles = Array.from({ length: count }, () => r() * TWO_PI).sort((a, b) => a - b);
    start = angles[0];
  } else if (kind.oddStep) {
    step = (TWO_PI / count) * (1.5 + r());
  }
  const slots = groups * count;
  const flips = r() < 0.4 ? 0 : r() < 0.5 ? 0.5 : 1;
  // DX-ONEPATH 4b: drawn on another floor now and then (its own angles and height, a floor ratio).
  const scaleY = 0.45 + r();
  const floor = r() < 0.3 ? { uniform, start, angles: angles.map((a) => a + 0.05), scaleY } : undefined;
  const floorRatio = r() < 0.2 ? 1.3 : undefined;
  return {
    count, uniform, start, step, angles, floor, floorRatio,
    // Slots share an animation now and then (a mirrored side, a group that lacks a direction).
    anim: Array.from({ length: slots }, (_, s) => (r() < 0.8 ? s : (r() * slots) | 0)),
    flip: Array.from({ length: slots }, () => (r() < flips ? 1 : 0)),
    groups: Array.from({ length: groups }, (_, g) => `g${g}`),
    solid: r() < 0.25,
    contact: r() < 0.4,
  };
}

/**
 * The tables of a scene by sheet id (the revision's sunFrameTables: fronts, the lamps' border geometry) and the atlas
 * they name: proxyToGlobalAnim (some animations missing), animationFrameStart and animationFrameCount.
 */
function sceneTables(S, r) {
  const sources = {};
  const ids = [];
  for (let id = 1; id <= TABLE_KINDS.length; id++) {
    if (ids.length && r() < 0.1) continue;
    sources[id] = tableSource(r, TABLE_KINDS[id - 1]);
    ids.push(id);
  }
  const proxy = {};
  const starts = [];
  const counts = [];
  let global = 0;
  let offset = 0;
  for (const id of ids) {
    const map = []; // a state's array, as buildTextureMetadata makes it: the holes are the animations missing
    for (let a = 0; a < sources[id].anim.length; a++) {
      if (r() < 0.06) continue;
      map[a] = global;
      starts[global] = offset;
      counts[global] = 1 + ((r() * 6) | 0);
      offset += counts[global];
      global++;
    }
    proxy[id] = map;
  }
  return { tables: S.worker.sunFrameTables(sources), ids, proxy, starts, counts };
}

// --- E-393: the lamps' frames of the stamp rows (lamp_frames) ------------------------------------------------------------

const LAMP_LIGHTS = 12;
/** Directions of the tables a ray is stressed against (the borders between two of them). */
const STRESS_COUNTS = [4, 8, 16, 32, 12];
/**
 * Entity floats that are no int32 or at its ends, read as JS's `| 0` reads them (before DX-ONEPATH decision 1 the kernel
 * left the first to the JS): ±2^32, 2^40 and 2^60 wrap to entity 0.
 */
const ODD_ENTITY = [NaN, Infinity, -Infinity, 3e9, -3e9, -2147483648, 2147483520, -0.75, 2 ** 32, -(2 ** 32), 2 ** 40, 2 ** 60];
/** A lamp all around a caster of each table: rays a table. */
const AROUND_PER = 400;

/** sceneTables' slots and absolute frames, as applyLampFramesWasm's prepareLampFrames builds them. */
function lampSceneTables(S, r) {
  const T = sceneTables(S, r);
  for (let sheet = 0; sheet < T.tables.length; sheet++) {
    const t = T.tables[sheet];
    if (t !== undefined && t.slotsOf !== T.proxy) S.worker.sunFrameSlotsOf(t, T.proxy[sheet], T.starts, T.counts, T.proxy);
  }
  return T;
}

/**
 * The columns _applyLampFrames binds, each a block of exactly the entities: DirectionalSprite's active, mode,
 * directionIndex and animation, spritesheetId (sheets without a table now and then), ShadowCaster's orient and lampKind,
 * the entities' frames; directions, groups and frames past their table's now and then.
 */
function lampEntityColumns(session, r, T, n, dir) {
  const u8 = (name) => session.alloc(Uint8Array, n, name);
  const e = {
    active: u8('DirectionalSprite.active'), mode: u8('DirectionalSprite.mode'), dirs: session.alloc(dir.Ctor, n, 'directionIndex'),
    anims: session.alloc(dir.Anim, n, 'animation'), sheets: session.alloc(dir.Sheet, n, 'spritesheetId'), orients: u8('ShadowCaster.orient'),
    kinds: u8('ShadowCaster.lampKind'), frames: session.alloc(Uint16Array, n, 'entity frames'),
    ...facingColumns(session, r, n),
  };
  const pick = (weights) => {
    let x = r();
    for (let k = 0; k < weights.length; k++) {
      if (x < weights[k]) return k;
      x -= weights[k];
    }
    return weights.length - 1;
  };
  for (let i = 0; i < n; i++) {
    const id = r() < 0.9 ? T.ids[(r() * T.ids.length) | 0] : (r() * (dir.idTop + 1)) | 0;
    const t = T.tables[id];
    e.active[i] = pick([0.1, 0.85, 0.05]);
    e.mode[i] = pick([0.08, 0.87, 0.05]);
    e.sheets[i] = id;
    e.kinds[i] = pick([0.6, 0.25, 0.1, 0.05]);
    e.orients[i] = pick([0.85, 0.12, 0.03]);
    const count = t ? t.count : 8;
    const x = r();
    e.dirs[i] = x < 0.05 ? dir.none : x < 0.08 ? count : (r() * count) | 0;
    const groups = t ? t.groups : 1;
    e.anims[i] = r() < 0.05 ? groups + ((r() * 3) | 0) : (r() * groups) | 0;
    const most = t ? t.maxFrames : 1;
    e.frames[i] = r() < 0.05 ? most : r() < 0.02 ? 65535 : (r() * most) | 0;
  }
  return e;
}

/** Lamps (castFramesParity's): half of them an entity's own (a car's headlights), at whole pixels most of the time. */
function makeLamps(r, n, count) {
  const lights = [];
  for (let i = 0; i < count; i++) {
    const x = r() < 0.7 ? Math.round(r() * 1500) : r() * 1500;
    const y = r() < 0.7 ? Math.round(r() * 1500) : r() * 1500;
    lights.push({ id: r() < 0.5 ? (r() * n) | 0 : 100000 + i, x, y });
  }
  return lights;
}

/** A row's float: zeros, negative zeros and NaN among them. */
function rowFloat(r) {
  const x = r();
  if (x < 0.03) return 0;
  if (x < 0.06) return -0;
  if (x < 0.07) return NaN;
  return (r() - 0.5) * 400;
}

/**
 * A ray from lamp to caster on the floor (dy times invG): anywhere, within 3e-4 rad of a border between two directions of
 * a table of STRESS_COUNTS (the borders' margin), along an axis, or none (the caster on its lamp).
 */
function lampRay(r) {
  const x = r();
  const len = 1 + r() * 300;
  if (x < 0.02) return [0, 0];
  if (x < 0.06) {
    const a = ((r() * 4) | 0) * (Math.PI / 2);
    return [Math.round(Math.cos(a)) * len, Math.round(Math.sin(a)) * len];
  }
  if (x < 0.5) {
    const count = STRESS_COUNTS[(r() * STRESS_COUNTS.length) | 0];
    const step = TWO_PI / count;
    const j = (r() * count) | 0;
    const off = (r() - 0.5) * 6e-4 * (r() < 0.5 ? 1 : 0.05);
    const phi = (j + 0.5) * step + off;
    return [-Math.sin(phi) * len, -Math.cos(phi) * len];
  }
  const a = r() * TWO_PI;
  return [Math.cos(a) * len, Math.sin(a) * len];
}

/**
 * Stamp rows as the stamp leaves them (castFramesParity's stampRows and oddStampRows): runs of a light's rows (indices up
 * to `lightSpan`, past the lights now and then), each a caster near its lamp, its entity in its entity float (none, out of
 * range, not a whole number, no int32, the lamp's own now and then), keyed frames (NaN, ±0 among them), random floats
 * elsewhere.
 */
function fillStampRows(r, rows, lightIdx, stampN, floats, lights, lightSpan, invG, n) {
  const entityFloat = 2;
  for (let i = 0; i < stampN * floats; i++) rows[i] = rowFloat(r);
  let l = 0;
  for (let k = 0; k < stampN; k++) {
    if (r() < 0.05) l = (r() * lightSpan) | 0;
    lightIdx[k] = l;
    const at = k * floats;
    const x = r();
    const ent = (r() * n) | 0;
    rows[at + entityFloat] = x < 0.02 ? -1 : x < 0.04 ? n + ((r() * 50) | 0) : x < 0.06 ? ent + 0.5 : ent;
    const L = lights[l];
    if (L && r() < 0.05) rows[at + entityFloat] = L.id;
    if (L) {
      const [dx, dy] = lampRay(r);
      rows[at] = L.x + dx;
      rows[at + 1] = L.y + dy / invG;
    }
    rows[at + 3] = r() < 0.5 ? 0 : (r() < 0.5 ? -1 : 1) * Math.floor(1 + r() * 300);
    if (r() < 0.01) rows[at + entityFloat] = ODD_ENTITY[(r() * ODD_ENTITY.length) | 0];
    const y = r();
    if (y < 0.02) rows[at + 3] = y < 0.01 ? NaN : -0;
  }
}

/**
 * castFramesParity's lamp all around a caster of each table: entity i an active card of table ids[i] drawn in direction
 * i, one lamp at the origin, AROUND_PER rays a caster, half of them sweeping the whole turn, half within 2e-4 rad of a
 * border.
 */
function aroundRows(T, e, rows, lightIdx, floats, invG) {
  rows.fill(0);
  for (let i = 0; i < T.ids.length; i++) {
    const count = T.tables[T.ids[i]].count;
    e.active[i] = 1;
    e.mode[i] = 1;
    e.sheets[i] = T.ids[i];
    e.kinds[i] = 1;
    e.orients[i] = 0;
    e.dirs[i] = i % count;
    e.anims[i] = 0;
    const step = TWO_PI / count;
    for (let k = 0; k < AROUND_PER; k++) {
      const at = (i * AROUND_PER + k) * floats;
      const phi = k & 1 ? (k / AROUND_PER) * TWO_PI : (Math.floor((k / AROUND_PER) * count) + 0.5) * step + ((k % 97) - 48) * 4e-6;
      rows[at] = -Math.sin(phi) * 250;
      rows[at + 1] = (-Math.cos(phi) * 250) / invG;
      rows[at + 2] = i;
    }
  }
  lightIdx.fill(0);
}

/**
 * The sun frames' region for the lamps with each part in a block of its own (keyedSunViews' parts): the sheet table, the
 * pool, a list of `listWords` rows, the lamps' block, the quarter turns' table and a light table of exactly the
 * `lightSlots` lights lampFramesWasm writes (the call's light count, at most the lights and the light table's).
 */
function separateLampRegion(session, C, listWords, lightSlots) {
  const sheetTable = sheetTablePart(session, C);
  const list = session.alloc(Uint32Array, listWords, `lamp list (${listWords} rows)`);
  const pool = session.alloc(Int32Array, sunPoolWords(C), 'keyedSun pool');
  const lampBlock = session.alloc(Uint32Array, C.LAMP_FRAMES_BLOCK_WORDS, 'lamp block');
  const quarter = session.alloc(Float64Array, C.LAMP_QUARTER_DOUBLES, 'quarter turns');
  const lights = session.alloc(Float64Array, lightSlots * C.LAMP_LIGHT_DOUBLES, `light table (${lightSlots} lights)`,
    sunLights(C) * C.LAMP_LIGHT_DOUBLES);
  return {
    ...sheetTable, list, listByte: list.byteOffset, listCap: listWords >> 1, pool,
    poolByte: pool.byteOffset, lampBlock, lampByte: lampBlock.byteOffset, quarter, quarterByte: quarter.byteOffset, lights,
    lightsByte: lights.byteOffset, lightCap: lightSlots, tables: null,
  };
}

/** Each synced sheet's border geometry for the lamps moved out of the pool into a block of exactly its doubles. */
function isolateLampGeometry(session, C, region) {
  const SW = C.KEYED_SUN_SHEET_WORDS;
  const D = C.KEYED_SUN_SHEET;
  for (let sheet = 0; sheet < sheetSlots(C, region); sheet++) {
    const w = sheet * SW;
    if (!(region.sheets[w + D.FLAGS] & C.KEYED_SUN_LAMP_GEO)) continue;
    const size = 4 + 2 * (region.sheets[w + D.COUNT] >> 2);
    const own = session.alloc(Float64Array, size, `lamp geometry (sheet ${sheet}, ${size} doubles)`);
    own.set(new Float64Array(session.buffer, region.sheets[w + D.LAMP_GEO], size));
    region.sheets[w + D.LAMP_GEO] = own.byteOffset;
  }
}

/**
 * applyLampFramesWasm's kernel call (pre-render's _applyLampFrames): the tables' slots and frames (prepareLampFrames) and
 * the tables synced into the region, then lampFramesWasm on `stampN` keyed stamp rows (GPU_KEYED_STAMP_FLOATS), their
 * u16 light index, the lights (the call's light count of them in the light table) and the
 * columns _applyLampFrames binds, each in a block of exactly its length. The rows are the kernel's input and its output:
 * each run starts from the same rows.
 */
function lampCase(S, seed, o) {
  return async (ctx) => {
    const { session } = ctx;
    const C = S.client;
    const G = S.gql;
    const floats = G.GPU_KEYED_STAMP_FLOATS;
    const invG = o.invG ?? 1;
    const r = rng(seed);
    const T = lampSceneTables(S, r);
    // A fixed card's front past its table's directions (left to the JS): every other table's.
    if (o.frontPast) T.ids.forEach((id, k) => { if (k % 2 === 0) T.tables[id].front = T.tables[id].count; });
    const n = o.around ? T.ids.length : o.entities ?? 1500;
    const stampN = o.around ? T.ids.length * AROUND_PER : o.stampN ?? 3000;
    const e = lampEntityColumns(session, r, T, n, S.dir);
    let lights = makeLamps(r, n, o.lights ?? LAMP_LIGHTS);
    if (o.nullLights) for (let i = 0; i < lights.length; i += o.nullLights) lights[i] = null;
    if (o.nanLamp) {
      lights[1].x = NaN;
      lights[2].id = NaN;
      lights[3].y = -Infinity;
    }
    const rows = session.alloc(Float32Array, stampN * floats, 'keyed stamp rows');
    const lightIdx = session.alloc(Uint16Array, stampN, 'stamp light index');
    if (o.around) {
      lights = [{ id: -5, x: 0, y: 0 }];
      aroundRows(T, e, rows, lightIdx, floats, invG);
    } else {
      fillStampRows(r, rows, lightIdx, stampN, floats, lights, o.lightSpan ?? lights.length + 2, invG, n);
    }
    if (o.ownRows) {
      for (let k = 0; k < stampN; k++) {
        const L = lights[lightIdx[k]];
        if (L) rows[k * floats + 2] = L.id;
      }
    }
    const lightCount = o.lightCount ?? lights.length;
    const lightSlots = Math.max(0, Math.min(lightCount | 0, lights.length, sunLights(C)));
    const P = await bindPack(session, S, { rows: 16, keyedSun: !o.separate });
    const region = o.separate ? separateLampRegion(session, C, o.listWords, lightSlots) : P.b.keyedSun;
    if (!o.separate && o.listWords !== undefined) region.list = region.list.subarray(0, o.listWords);
    if (o.pool !== undefined) region.pool = region.pool.subarray(0, o.pool);
    P.b.keyedSun = region;
    S.worker.syncKeyedSunTables(region, T.tables);
    if (o.isolate) {
      isolateFrameTables(session, C, region);
      isolateLampGeometry(session, C, region);
    }
    const cols = {
      active: e.active, mode: e.mode, dirs: e.dirs, anims: e.anims, sheets: e.sheets,
      orients: o.variant & 4 ? null : e.orients, kinds: o.variant & 8 ? null : e.kinds, frames: o.variant & 2 ? null : e.frames,
      aimX: e.aimX, aimY: e.aimY, facingFrom: e.facingFrom, facing: e.facing, listed: 0,
    };
    const input = rows.slice();
    const outs = [['keyed stamp rows', rows], ['the list', region.list], ['the lamp block', region.lampBlock]];
    let mismatch = dual(session, P, outs, () => {
      rows.set(input);
      cols.listed = -1;
      // (The last argument is the keyed flag older revisions take.)
      const done = C.lampFramesWasm(P.b, rows, stampN, lightIdx, lights, lightCount, invG, cols, true);
      return [done, cols.listed];
    });
    if (!mismatch) mismatch = ranExports(P, ['lampFrames']);
    if (!mismatch && o.expect) {
      // The kernel wrote rows (a frame, or its lamp's own row dropped; the shipped kernel's run is the one left in rows)
      // and, on a revision that defers, but for a lamp all around (DX-ONEPATH 4b: its rays near a border are the
      // kernel's), left rows to the JS: those of lights past its table.
      const frameFloat = 3;
      const dropFloat = 4;
      let written = 0;
      for (let k = 0; k < stampN; k++) {
        const at = k * floats;
        if (!Object.is(rows[at + frameFloat], input[at + frameFloat]) || !Object.is(rows[at + dropFloat], input[at + dropFloat])) written++;
      }
      if (written === 0 || (C.KEYED_SUN_DEFER !== undefined && !o.around && cols.listed === 0)) mismatch = `the kernel wrote ${written} rows and listed ${cols.listed}`;
    }
    return { calls: P.counter.n, rows: stampN, mismatch };
  };
}

function lampFramesGroup(S, quick) {
  const LIST = 2 * S.client.KEYED_SUN_LIST_CAP;
  const layouts = [
    { label: 'one region', separate: false },
    { label: 'one region, a list of 7', separate: false, listWords: 7 },
    { label: 'own blocks', separate: true, listWords: LIST },
    { label: 'own blocks, tables apart, a list of 3', separate: true, isolate: true, listWords: 3 },
    { label: 'own blocks, tables apart, a list of 1', separate: true, isolate: true, listWords: 1 },
    { label: 'own blocks, tables apart, no list', separate: true, isolate: true, listWords: 0 },
  ];
  // The lights a call names (pre-render's: the stamp's, the first min(stampLightCount, maxShadowCastingLights)).
  const lightModes = [
    ['every light', {}],
    ['fewer lights than the rows name', { lightCount: 8 }],
    ['a light count past the lights', { lightCount: 40 }],
    ['lights missing', { nullLights: 4 }],
    ['lamps at NaN and infinity', { nanLamp: true }],
  ];
  const cases = [];
  let seed = 393;
  layouts.forEach((layout, li) => {
    for (const variant of quick ? [0, 14] : [0, 2, 4, 8, 14]) {
      const [mode, lights] = lightModes[(li + variant) % lightModes.length];
      const invG = seed & 1 ? 1 / 0.7364 : 1;
      cases.push({
        label: `keyed rows, ${layout.label}, columns ${variant}, ${mode}`,
        run: lampCase(S, seed++, { ...layout, variant, invG, ...lights, expect: !(layout.listWords < 4096) }),
      });
    }
  });
  const edges = [
    ['no rows', { stampN: 0 }],
    ['one row', { stampN: 1 }],
    ['a light count of 0: every row listed', { lightCount: 0, stampN: 300 }],
    ['a negative light count', { lightCount: -3, stampN: 300 }],
    ['every row listed, a list of exactly the rows', { lightCount: 0, stampN: 200, listWords: 200 }],
    ['every row listed, a list one row short', { lightCount: 0, stampN: 200, listWords: 199 }],
    ['1100 lights, past the light table\'s 1024', { lights: 1100, lightSpan: 1100, expect: true }],
    ['every light missing', { nullLights: 1 }],
    ['every row its lamp\'s own entity', { ownRows: true }],
    // A revision that defers (KEYED_SUN_DEFER) only: DX-ONEPATH decision 1 made these errors.
    ['a pool that holds few sheets', { pool: 300, deferring: true }],
    ['fronts past their tables\' directions', { frontPast: true, deferring: true }],
    ['a lamp all around a caster of each table, rays along the borders', { around: true, expect: true }],
    ['a lamp all around, the floor scaled', { around: true, invG: 1 / 0.7364, expect: true }],
    ['one entity', { entities: 1 }],
  ];
  for (const [label, o] of edges) {
    if (o.deferring && S.client.KEYED_SUN_DEFER === undefined) continue;
    for (const separate of [true, false]) {
      if (quick && !separate) continue;
      const layout = separate ? { separate, isolate: true, listWords: o.listWords ?? 4096 } : { separate, listWords: o.listWords };
      cases.push({
        label: `keyed rows, ${separate ? 'own blocks, tables apart' : 'one region'}: ${label}`,
        run: lampCase(S, seed++, { variant: 0, ...o, ...layout }),
      });
    }
  }
  return { label: 'E-393: the lamps\' frames of the stamp rows', cases };
}

// --- DX-GPUANIM phase 6: piece roots expanded by the by-row keyed packs ---------------------------------------------------

/**
 * What pack_keyed's pieces form writes for a queue (gpuPack.c): the first min(count, cap) rows of the list (or the queue),
 * a row with pieces byte L > 0 L instances (row | layer << 24), any other row one, a row whose instances pass `cap` left
 * out (and `dropped` says so), the rows after it still packed. Without `usePieces` a row is one instance.
 */
function pieceStream(q, order, count, cap, usePieces) {
  const n = Math.min(count, cap);
  const rows = [];
  let dropped = false;
  for (let k = 0; k < n; k++) {
    const i = order ? order[k] : k;
    const width = usePieces && q.pieces[i] > 0 ? q.pieces[i] : 1;
    if (rows.length + width > cap) {
      dropped = true;
      continue;
    }
    for (let j = 0; j < width; j++) rows.push(((i | (j << 24)) >>> 0));
  }
  return { n, rows, dropped };
}

/**
 * The by-row keyed pack with the queue's pieces column (o.form: plain, gbuf, bands, statics = the G-buffer word in the
 * statics). Rows of 0 to 255 layers, the instances' streams (row words, slots, G-buffer words) in blocks of exactly what
 * the expansion writes, `cap` under, at and over the instances. The ASan and shipped calls must agree on every byte and
 * on the dropped flag, and the row words must be the expansion's (pieceStream).
 */
function piecesCase(S, seed, o) {
  return async (ctx) => {
    const { session } = ctx;
    const C = S.client;
    const G = S.gql;
    const W = G.GPU_SPACE_WORLD;
    const N = 3000;
    const ENTITIES = 12000;
    const r = rng(seed);
    const q = queueColumns(session, S, N);
    fillQueue(q, r, { entities: ENTITIES, keyBase: ENTITIES, decorations: 0 });
    for (let i = 0; i < N; i++) {
      const x = r();
      q.pieces[i] = x < 0.6 ? 0 : x < 0.7 ? 1 : x < 0.9 ? 2 + ((r() * 30) | 0) : x < 0.95 ? 255 : 1 + ((r() * 8) | 0);
      // A record on a third of the rows (the roots' have one), up as the statics' words 4 and 6.
      if (r() < 0.3) {
        q.animStart[i] = (0x40000000 | ((r() * 0xfffff) | 0)) >>> 0;
        q.animWord[i] = (((r() * 0xffffffff) >>> 0) | 1) >>> 0;
      }
    }
    if (o.edit) o.edit(q);
    const usePieces = o.column !== false && o.pieces !== false;
    const total = pieceStream(q, null, N, 1e9, true).rows.length;
    const cap = o.cap(total);
    const order = o.listed ? shuffledRows(session, r, N) : null;
    const count = o.listed ? (o.indexCount ?? N) : N;
    const sim = pieceStream(q, order, count, cap, usePieces);
    if (o.column === false) q.pieces = null;
    const flagsCol = session.alloc(Uint8Array, ENTITIES, 'gbufFlags');
    const selfShadow = session.alloc(Uint8Array, ENTITIES, 'selfShadow');
    const zIndex = session.alloc(Int16Array, ENTITIES, 'zIndex');
    for (let e = 0; e < ENTITIES; e++) {
      flagsCol[e] = (r() * 256) | 0;
      selfShadow[e] = (r() * 256) | 0;
      zIndex[e] = [-3, 0, 0, 2, 5, 9][(r() * 6) | 0];
    }
    const P = await bindPack(session, S, { rows: N });
    const opts = o.listed
      ? { space: W, indices: o.copied ? Uint32Array.from(order) : order, indexCount: count, type: q.type }
      : { space: W, type: q.type };
    const m = sim.rows.length;
    const rowsOut = session.alloc(Uint32Array, m, 'instance row words');
    const slots = session.alloc(Float32Array, m * G.GPU_INDEXED_SLOT_FLOATS, 'slots');
    const updates = session.alloc(Uint32Array, sim.n * C.GPU_KEYED_ROW_WORDS, 'updates');
    const texUpdates = o.tex === false ? null : session.alloc(Uint32Array, sim.n * C.GPU_KEYED_TEX_WORDS, 'texture updates');
    const heldKeys = ENTITIES + sim.n;
    const held = heldWords(session, S, heldKeys);
    const heldTex = o.heldTex ? session.alloc(Uint32Array, heldKeys * C.GPU_KEYED_HELD_TEX_WORDS, 'held texture words') : null;
    const marks = markWords(session, N);
    const withGbuf = o.form !== 'plain';
    // The client wants room for min(count, cap) rows of words; the expansion writes at most `cap` instances.
    const gbufOut = withGbuf ? session.alloc(Float32Array, Math.max(m, sim.n) * G.GPU_GBUF_FLOATS, 'G-buffer words') : null;
    const outs = [['instance row words', rowsOut], ['slots', slots], ['updates', updates], ['held words', held]];
    if (texUpdates) outs.push(['texture updates', texUpdates]);
    if (heldTex) outs.push(['held texture words', heldTex]);
    if (gbufOut) outs.push(['G-buffer words', gbufOut]);
    let last = null;
    let mismatch = dual(session, P, outs, () => {
      const keyed = {
        keyBase: ENTITIES, updatesByte: updates.byteOffset, updates: 0,
        texUpdatesByte: texUpdates ? texUpdates.byteOffset : 0, texUpdates: 0,
        heldByte: held.byteOffset, heldKeys, heldTexByte: heldTex ? heldTex.byteOffset : 0,
        marksByte: marks.byteOffset, markRows: N, recordKeys: ENTITIES, pieces: o.pieces !== false,
      };
      if (withGbuf) {
        keyed.gbufOut = gbufOut;
        keyed.gbufFlags = flagsCol;
        keyed.gbufSelf = selfShadow;
        keyed.gbufZ = o.form === 'bands' ? zIndex : null;
        keyed.gbufStatics = o.form === 'statics';
      }
      const c = G.makePackContext(q, opts, cap, {});
      const got = C.packKeyedRowsByRowWasm(P.b, q, c, rowsOut, slots, keyed, cap);
      last = { got, dropped: keyed.piecesDropped };
      return [got, keyed.updates, keyed.texUpdates, keyed.gbufWritten, keyed.gbufInStatics, keyed.piecesDropped,
        keyed.gbufChanged];
    });
    const want = { plain: 'spritesKeyedRows', gbuf: 'spritesKeyedRowsGbuf', bands: 'spritesKeyedRowsGbuf', statics: 'spritesKeyedRowsGbufStatics' }[o.form];
    const others = ['spritesKeyedRows', 'spritesKeyedRowsGbuf', 'spritesKeyedRowsGbufStatics'].filter((f) => f !== want);
    if (!mismatch) mismatch = ranExports(P, [want], others);
    if (!mismatch && last.got !== m) mismatch = `the pack wrote ${last.got} instances, the expansion's ${m}`;
    if (!mismatch && last.dropped !== sim.dropped) mismatch = `piecesDropped ${last.dropped}, the expansion's ${sim.dropped}`;
    if (!mismatch) {
      const at = sim.rows.findIndex((w, k) => rowsOut[k] !== w);
      if (at >= 0) mismatch = `instance ${at}: row word ${rowsOut[at]}, the expansion's ${sim.rows[at]}`;
    }
    if (!mismatch && usePieces && o.expectDrop !== undefined && sim.dropped !== o.expectDrop) {
      mismatch = `the case meant ${o.expectDrop ? 'a dropped root' : 'no dropped root'} and the expansion says ${sim.dropped}`;
    }
    return { calls: P.counter.n, rows: m, mismatch };
  };
}

function piecesGroup(S, quick) {
  const caps = [
    ['every root fits', (t) => t, false],
    ['capacity under the instances', (t) => Math.floor(t / 3), true],
    ['capacity under the rows', () => 1500, true],
    ['capacity one under the instances', (t) => t - 1, true],
    ['capacity 1', () => 1, undefined],
  ];
  const forms = ['plain', 'gbuf', 'bands', 'statics'];
  const cases = [];
  let seed = 0x606;
  for (const form of forms) {
    caps.forEach(([label, cap, expectDrop], c) => {
      for (const listed of [false, true]) {
        if (quick && (c > 1 || (listed !== (form === 'gbuf' || form === 'statics')))) continue;
        cases.push({
          label: `${form}, ${listed ? 'a list' : 'no list'}, ${label}`,
          run: piecesCase(S, seed++, { form, cap, listed, expectDrop, heldTex: c % 2 === 1, tex: c !== 2 }),
        });
      }
    });
  }
  const add = (label, o) => cases.push({ label, run: piecesCase(S, seed++, { cap: (t) => t, ...o }) });
  // Roots of the widest kind at the capacity's edge: an exact fit, one short.
  add('a root of 255 layers first, capacity 255 (an exact fit)', { form: 'gbuf', edit: (q) => { q.pieces[0] = 255; }, cap: () => 255 });
  add('a root of 255 layers first, capacity 254 (dropped)', { form: 'gbuf', edit: (q) => { q.pieces[0] = 255; }, cap: () => 254, expectDrop: true });
  add('a root of 255 layers first, capacity 254, statics', { form: 'statics', edit: (q) => { q.pieces[0] = 255; }, cap: () => 254 });
  add('every row a root of 255 layers', { form: 'plain', edit: (q) => q.pieces.fill(255), cap: (t) => Math.floor(t / 4), expectDrop: true });
  add('no roots in the column', { form: 'gbuf', edit: (q) => q.pieces.fill(0) });
  add('a short list', { form: 'gbuf', listed: true, indexCount: 999 });
  add('a short list, capacity under its instances', { form: 'bands', listed: true, indexCount: 999, cap: (t) => Math.floor(t / 8) });
  add('indices copied into the scratch', { form: 'plain', listed: true, copied: true });
  add('indices copied, capacity under the instances', { form: 'statics', listed: true, copied: true, cap: (t) => Math.floor(t / 2) });
  add('the pieces flag off, a column present (the plain by-row pack)', { form: 'plain', pieces: false });
  add('the pieces flag off, with G-buffer words', { form: 'bands', pieces: false, listed: true });
  add('the pieces flag on, no column in the queue', { form: 'plain', column: false });
  add('the pieces flag on, no column, with G-buffer words', { form: 'gbuf', column: false, listed: true });
  return { label: 'DX-GPUANIM phase 6: the by-row keyed packs\' piece roots (pieces column, instances past the capacity)', cases };
}

// --- DX-GPUANIM phase 6: the opaque rows of a by-row frame (u32 row words) and of a draw-slot frame ------------------------

const OPAQUE_MASK = 3;

/**
 * opaque_keyed_rows and opaque_keyed_slots over `slots` instances of a queue of fewer rows (several instances a row, a
 * layer above bit 24 on most): each form at counts of 1 to all the slots, its inputs and outputs in blocks of exactly the
 * count (the row words, the slot keys, the rows written: 3 floats an opaque instance, the slots 1), with the cover asked
 * for on alternate counts (E-690: every slice of 16, then one slice of 3, 7 or 16 in turn, the results' doubles written up
 * to their end). Forms: the rows kernel (each row's word, key and slot), the slot kernel (the slots alone), both from the
 * same row words, and E-690's cover alone (opaque_keyed_cover, a slice or all of them on every count).
 */
function opaqueCase(S, seed, o) {
  return async (ctx) => {
    const { session } = ctx;
    const C = S.client;
    const Q = o.queueRows ?? 700;
    const SLOTS = o.slots ?? 1500;
    const frames = o.frames ?? 40;
    const areas = o.areas ?? frames - 7;
    const r = rng(seed);
    const q = queueColumns(session, S, Q);
    fillQueue(q, r, { entities: 12000, keyBase: 12000, decorations: 0 });
    const odd = [254.5 / 255, Math.fround(254.5 / 255), 0.998, 1.5, -1, NaN, Infinity, 254 / 255];
    for (let i = 0; i < Q; i++) {
      const x = r();
      q.alpha[i] = o.kind === 'opaque' ? 1 : o.kind === 'none' ? 0.5 * r() : x < 0.5 ? 1 : x < 0.6 ? odd[(r() * odd.length) | 0] : r();
      const t = r();
      // A piece root's row has the texture 0xffffff (no frame); some rows have one past the frames.
      q.textureId[i] = t < 0.05 ? 0xffffff : t < 0.1 ? frames + ((r() * 20) | 0) : (r() * frames) | 0;
      q.scaleX[i] = r() * 4 - 2;
      q.scaleY[i] = r() * 4 - 2;
    }
    const texels = new Uint8Array(frames);
    for (let t = 0; t < frames; t++) texels[t] = o.kind === 'opaque' ? 0 : r() < 0.75 ? 0 : (r() * 8) | 0;
    const area = new Float32Array(areas);
    for (let t = 0; t < areas; t++) area[t] = r() * 100;
    const words = new Uint32Array(SLOTS);
    const keys = new Float32Array(SLOTS);
    for (let k = 0; k < SLOTS; k++) {
      const row = (r() * Q) | 0;
      const layer = r() < 0.4 ? 0 : (r() * 256) | 0;
      words[k] = (row | (layer << 24)) >>> 0;
      keys[k] = r() * 50000;
    }
    const P = await bindPack(session, S, { rows: Q });
    const tables = session.alloc(Float32Array, areas + ((frames + 3) >> 2), 'opaque tables');
    const counts = (quick) => [1, 2, 3, 4, 5, 6, 7, 8, 9, 63, 64, 65, 257, SLOTS].filter((n, j) => !quick || j % 3 === 0);
    const inMemory = (Ctor, source, n, name) => {
      const v = session.alloc(Ctor, n, name);
      v.set(source.subarray(0, n));
      return v;
    };
    let rows = 0;
    const forms = o.forms ?? ['rows', 'slots', 'cover'];
    for (const form of forms) {
      let j = 0;
      for (const n of counts(ctx.quick)) {
        // E-690: every slice, none, one slice of 3, none, one of 7, none, one of 16 (the last), ...
        const turn = j++;
        const asked = form === 'cover' || (turn & 1) === 0;
        const slices = turn % 8 === 0 ? 16 : [3, 7, 16][(turn >> 1) % 3];
        const parts = asked ? new Float64Array(slices) : null;
        const first = turn % 8 === 0 ? 0 : (turn * 5) % slices;
        const count = turn % 8 === 0 ? slices : 1;
        const outs = parts ? [['cover slices', parts]] : [];
        let call;
        if (form === 'rows') {
          const w = inMemory(Uint32Array, words, n, 'row words');
          const s = inMemory(Float32Array, keys, n, 'slot keys');
          const out = session.alloc(Float32Array, n * 3, 'opaque rows');
          outs.push(['opaque rows', out]);
          call = () => [C.opaqueKeyedRowsWasm(P.b, q, w, s, n, texels, area, OPAQUE_MASK, tables, out, parts, first, count)];
        } else if (form === 'slots') {
          const w = inMemory(Uint32Array, words, n, 'row words');
          const out = session.alloc(Float32Array, n, 'opaque slots');
          outs.push(['opaque slots', out]);
          call = () => [C.opaqueKeyedSlotsWasm(P.b, q, w, n, texels, area, OPAQUE_MASK, tables, out, parts, first, count)];
        } else {
          const w = inMemory(Uint32Array, words, n, 'row words');
          call = () => [C.opaqueKeyedCoverWasm(P.b, q, w, n, texels, area, OPAQUE_MASK, tables, parts, first, count)];
        }
        const mismatch = dual(session, P, outs, call);
        if (mismatch) return { calls: P.counter.n, rows, mismatch: `${form}, ${n} slots: ${mismatch}` };
        rows += n;
      }
    }
    const want = forms.map((f) => ({ rows: 'opaqueKeyedRows', slots: 'opaqueKeyedSlots', cover: 'opaqueKeyedCover' })[f]);
    return { calls: P.counter.n, rows, mismatch: ranExports(P, want) };
  };
}

function opaqueGroup(S, quick) {
  const cases = [];
  let seed = 0x6070;
  const add = (label, o) => cases.push({ label, run: opaqueCase(S, seed++, o) });
  add('mixed alphas and frames', { kind: 'mixed' });
  add('every instance opaque (whole blocks)', { kind: 'opaque' });
  add('nothing opaque', { kind: 'none' });
  add('more instances than rows, a short area table', { kind: 'mixed', queueRows: 64, slots: 600, areas: 5 });
  add('a one-row queue, instances all of it', { kind: 'opaque', queueRows: 1, slots: 300, frames: 1, areas: 1 });
  if (!quick) {
    add('mixed, again', { kind: 'mixed', queueRows: 2000, slots: 2000, frames: 100, areas: 100 });
    add('a frame table of 3 frames', { kind: 'mixed', frames: 3, areas: 2 });
  }
  return { label: 'DX-GPUANIM phase 6: opaque_keyed_rows and opaque_keyed_slots (u32 row words); E-690: opaque_keyed_cover', cases };
}

// --- DX-ONEPATH item 4: the keyed caster scan with the casters' records ----------------------------------------------

/**
 * ShadowCaster's columns and the sheets for `n` entities, DirectionalSprite's for `dsN`, each a block of exactly that,
 * at random with their edges: kinds past 7, NaN and negative opacities and scales, frames of their own, bases above and
 * below 0, directions past every table (and 255), sheets without a table.
 */
function wayColumns(session, r, n, dsN, sheetIds, dir) {
  const u8 = (name, len = n) => session.alloc(Uint8Array, len, name);
  const f32 = (name, len = n) => session.alloc(Float32Array, len, name);
  const c = {
    active: u8('ShadowCaster.active'), sunKind: u8('ShadowCaster.sunKind'), lampKind: u8('ShadowCaster.lampKind'),
    orient: u8('ShadowCaster.orient'), opacity: f32('ShadowCaster.opacity'), baseRadius: f32('ShadowCaster.baseRadius'),
    textureId: session.alloc(Uint32Array, n, 'ShadowCaster.textureId'), textureScaleX: f32('ShadowCaster.textureScaleX'),
    textureScaleY: f32('ShadowCaster.textureScaleY'), textureAnchorX: f32('ShadowCaster.textureAnchorX'),
    textureAnchorY: f32('ShadowCaster.textureAnchorY'), dsActive: u8('DirectionalSprite.active', dsN),
    dsFacing: f32('DirectionalSprite.facing', dsN), dsDirection: session.alloc(dir.Ctor, dsN, 'DirectionalSprite.directionIndex'),
    sheets: session.alloc(dir.Sheet, n, 'spritesheetId'),
  };
  const odd = [NaN, -1, 0, 0.5, 1, 2, 1e9, -0];
  for (let e = 0; e < n; e++) {
    c.active[e] = r() < 0.05 ? 0 : r() < 0.02 ? 2 : 1;
    c.sunKind[e] = r() < 0.5 ? 0 : (r() * 256) | 0;
    c.lampKind[e] = r() < 0.5 ? 0 : (r() * 256) | 0;
    c.orient[e] = r() < 0.6 ? 0 : r() < 0.8 ? 1 : (r() * 256) | 0;
    c.opacity[e] = r() < 0.5 ? 1 : odd[(r() * odd.length) | 0];
    c.baseRadius[e] = r() < 0.6 ? 0 : odd[(r() * odd.length) | 0] * 10;
    c.textureId[e] = r() < 0.6 ? 0 : r() < 0.9 ? (r() * 0x100000) | 0 : (r() * 0x100000000) >>> 0;
    c.textureScaleX[e] = r() < 0.4 ? 0 : odd[(r() * odd.length) | 0];
    c.textureScaleY[e] = r() < 0.4 ? 0 : odd[(r() * odd.length) | 0];
    c.textureAnchorX[e] = odd[(r() * odd.length) | 0];
    c.textureAnchorY[e] = odd[(r() * odd.length) | 0];
    c.sheets[e] = r() < 0.1 ? (r() * (dir.idTop + 1)) | 0 : sheetIds[(r() * sheetIds.length) | 0];
  }
  for (let e = 0; e < dsN; e++) {
    c.dsActive[e] = r() < 0.1 ? 0 : r() < 0.02 ? 3 : 1;
    c.dsFacing[e] = r() < 0.02 ? NaN : (r() - 0.5) * 20;
    c.dsDirection[e] = r() < 0.05 ? dir.none : (r() * 20) | 0;
  }
  return c;
}

function waysCase(S, seed, { cap, table, since, ds, xy, defaults = false }) {
  return async (ctx) => {
    const { session } = ctx;
    const C = S.client;
    const G = S.gql;
    const rows = 1500;
    const n = 1200;
    const dsN = ds ? 900 : 0;
    const KEY_BASE = n + 64;
    const r = rng(seed);
    const q = queueColumns(session, S, rows);
    fillQueue(q, r, { entities: n, keyBase: KEY_BASE, decorations: 0 });
    // Every row keyed (a keyless caster stops the scan): an entity's, or past the records under keyBase now and then.
    for (let i = 0; i < rows; i++) {
      const key = r() < 0.05 ? n + ((r() * 64) | 0) : (r() * n) | 0;
      q.key[i] = (key | (r() < 0.1 ? 0x80000000 : 0)) >>> 0;
      q.shadowH[i] = r() < 0.15 ? 0 : r() * 2;
    }
    const tables = sunTables(r, C.KEYED_SUN_DEFER !== undefined);
    const sheetIds = tables.map((t, id) => (t ? id : -1)).filter((id) => id >= 0);
    const P = await bindPack(session, S, { rows, keyedSun: true, ways: n });
    if (table) S.worker.syncKeyedSunTables(P.b.keyedSun, tables);
    const cols = wayColumns(session, r, n, Math.max(dsN, 1), sheetIds, S.dir);
    // 'none': every caster's rows, no room for an update (each record moved goes unlisted: its frame past the scan's).
    const capRows = cap === 'none' ? rows : cap;
    const out = Math.min(castersOf(q, rows, true).length, capRows);
    const dst = session.alloc(Float32Array, out * G.GPU_KEYED_CASTER_FLOATS, 'keyed caster rows');
    const room = cap === 'none' ? 0 : out;
    const updates = session.alloc(Uint32Array, room * G.GPU_CASTER_WAY_UPDATE_WORDS, `update list (${room})`);
    const region = P.b.casterWays;
    const outs = [['keyed caster rows', dst], ['update list', updates], ['held records', region.held],
      ['moved frames', region.changed], ['set bits', region.setBits], ['the block', region.block]];
    // E-331's scan, which also writes the stamp's x, y and bounds, with the records.
    const T = xy ? scanTarget(session, out, capRows) : null;
    if (T) outs.push(['scan x', T.xs], ['scan y', T.ys], ['scan bounds', T.bounds]);
    let updated = 0;
    let mismatch = dual(session, P, outs, () => {
      // The held records and their frames start from dual's fill: every record moved, from a frame far past (since).
      const ways = {
        ...cols, dsActive: ds ? cols.dsActive : null, dsFacing: ds ? cols.dsFacing : null,
        dsDirection: ds ? cols.dsDirection : null, sheetsByte: table ? P.b.keyedSun.sheetsByte : 0, frame: 7,
        since, updates, updated: 0, defaults,
      };
      const got = C.packKeyedCastersScanWasm(P.b, q, rows, dst, KEY_BASE, capRows, null, T ? T.scan : null, ways);
      updated = ways.updated;
      return [got, ways.updated];
    });
    // The client handed the kernel the records (else the rows alone were tested), and from dual's fill every record
    // moved: some listed while there is room and `since` is under the scan's frame.
    if (!mismatch && updated < 0) mismatch = 'the client worked out no record';
    else if (!mismatch && room > 0 && since === 0 && updated === 0) mismatch = 'no record listed';
    if (!mismatch) mismatch = ranExports(P, [xy ? 'castersKeyedScanXy' : 'castersKeyedScan'], [xy ? 'castersKeyedScan' : 'castersKeyedScanXy']);
    return { calls: P.counter.n, rows: out, mismatch };
  };
}

function casterWaysGroup(S, quick) {
  const cases = [];
  let seed = 4400;
  for (const table of [true, false]) {
    for (const ds of [true, false]) {
      for (const since of [0, 0xa5a5a5a4, 0xffffffff]) {
        for (const cap of quick ? [1500] : [1500, 400, 1, 'none']) {
          if (quick && (!ds || since === 0xffffffff)) continue;
          const xy = cap === 400 || (quick && !table);
          const label = `${table ? 'the sheet table' : 'no sheet table'}, ${ds ? 'DirectionalSprite' : 'none'}, since ${since}, cap ${cap}${xy ? ', with x and y' : ''}`;
          cases.push({ label, run: waysCase(S, seed++, { cap, table, since, ds, xy }) });
          // Every record worked out as the default (pre-render's way back when no caster asks for one).
          if (cap === 1500 && since !== 0xffffffff) {
            cases.push({ label: `${label}, every record the default`, run: waysCase(S, seed++, { cap, table, since, ds, xy, defaults: true }) });
          }
        }
      }
    }
  }
  return { label: 'DX-ONEPATH item 4: the keyed caster scan with the casters\' records', cases };
}

export default {
  name: 'gpuPack',
  sources: ['wasm/gpuPack.c'],
  // DX-ONEPATH 4b: the frames the uniform path does not give take fdlibm's atan2, sin and cos.
  exports: Object.values(FNS),

  async groups(ctx) {
    const S = await imports(ctx);
    const groups = [
      keyedGroup(S, ctx.quick), gbufGroup(S, ctx.quick), castersGroup(S), edgeGroup(S),
    ];
    if (typeof S.client.keyedSunViews === 'function') {
      // The revision's syncKeyedSunTables, from its pre-render worker (loaded as the tests load it).
      const { loadWorker } = await ctx.importRepo('tests/bench/workerHarness.mjs');
      await loadWorker('preRenderWorker.js', 'preRenderWorker');
      const workerModule = await ctx.importRepo('src/workers/preRenderWorker.js');
      // LW-2 moved the sun frames' tables to the shadows' pack (src/render/shadowPack.js): the revision's, where it has one.
      S.worker = fs.existsSync(path.join(ctx.root, 'src/render/shadowPack.js'))
        ? { ...workerModule, ...(await ctx.importRepo('src/render/shadowPack.js')) }
        : workerModule;
      // DirectionalSprite's direction column as the revision has it: u8 with 255 for none, or (DX-ONEPATH decision 1) u16
      // with 65535.
      const { DirectionalSprite } = await ctx.importRepo('src/components/directionalSprite.js');
      S.dir = DirectionalSprite.ARRAY_SCHEMA.directionIndex === Uint16Array
        ? { Ctor: Uint16Array, none: 65535 }
        : { Ctor: Uint8Array, none: 255 };
      // SpriteRenderer.spritesheetId and DirectionalSprite.animation as the revision has them: u8, or (DX-ONEPATH decision 2)
      // u16; `idTop`, a sheet id's top value.
      const { SpriteRenderer } = await ctx.importRepo('src/components/spriteRenderer.js');
      S.dir.Sheet = SpriteRenderer.ARRAY_SCHEMA.spritesheetId;
      S.dir.Anim = DirectionalSprite.ARRAY_SCHEMA.animation;
      S.dir.idTop = S.dir.Sheet === Uint16Array ? 65535 : 255;
      groups.push(sunFramesGroup(S, ctx.quick), onFreshModule(scanXyGroup(S, ctx.quick)));
      if (typeof S.client.lampFramesWasm === 'function') groups.push(onFreshModule(lampFramesGroup(S, ctx.quick)));
      if (typeof S.client.casterWaysRegionBytes === 'function') groups.push(onFreshModule(casterWaysGroup(S, ctx.quick)));
    }
    // DX-GPUANIM phase 6 (a revision without the pieces column or the slots' kernel has no such cases).
    if (S.tables.GPU_PACK_COLUMNS.includes('pieces')) groups.push(onFreshModule(piecesGroup(S, ctx.quick)));
    if (typeof S.client.opaqueKeyedSlotsWasm === 'function') groups.push(onFreshModule(opaqueGroup(S, ctx.quick)));
    return groups;
  },
};

#!/usr/bin/env node
/**
 * N-719 item 2: pre-render's keyed pack of a lit frame drawn in the painter's order with zIndex bands (packGpuSprites
 * 'preRender': gpuPackClient.packKeyedAllByRowWasm with keyed.gbufZ, the one form that writes the G-buffer words into
 * the GPU queue's spriteGbuf rather than the slots' statics), its rows piece roots of `layers` layers each, then Pixi's
 * read of the words into its words' CPU copy (keyedFrames.js, InstancedSpriteBatch.commitGbuf), with the batch's row
 * stream in its private arena (sharedCopy.createPrivateArena) as commitKeyed copies it there. Where the tree's ArenaCopy
 * has expandRoots, the pack writes a drawn root's words once, in draw order, and Pixi expands them into a copy in its
 * arena by the row stream (each root's instances follow each other, the first of layer 0); else the pack writes each
 * instance's and Pixi copies them as they are (ArenaCopy.copyIn into a plain array: TypedArray.set). The GPU queue's
 * regions are the tree's (gpuQueueCaps, createGpuQueueViews), so the words' region is the size the tree lays out.
 * `--layers 1` is a scene without piece characters: the pack expands none (keyed.pieces false, as pre-render's emit
 * says), and where the tree flags a frame whose words are a root's (GPU_FLAG_GBUF_BY_ROOT) Pixi copies them as they are.
 *
 *   node tests/bench/gbufByRowMicrobench.mjs [--rows 20000] [--layers 16] [--entities 24000] [--frames 41] [--output path]
 *
 * Reports the median ms of a pack and of a read, the words' region's bytes, and a checksum of the words each instance
 * reads (the same in both trees: the words do not depend on where the pack put them).
 */
import * as queueLayout from '../../src/render/gpuQueueLayout.js';
import { computeGpuQueueBufferSize, createGpuQueueViews, gpuQueueCaps, makePackContext } from '../../src/render/gpuQueueLayout.js';
import * as client from '../../src/render/gpuPackClient.js';
import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { ArenaCopy } from '../../src/render/batch/arenaCopy.js';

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

/** The median ms of `fn` over `frames` calls, after `warm` calls. */
function medianMs(fn, frames, warm = 10) {
  for (let f = 0; f < warm; f++) fn();
  const times = [];
  for (let f = 0; f < frames; f++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, c) => a - c);
  return times[(times.length / 2) | 0];
}

export async function run({ rows = 20000, layers = 16, entities = 24000, frames = 41 } = {}) {
  const R = rows | 0;
  const L = Math.max(1, Math.min(255, layers | 0));
  const E = Math.max(R, entities | 0);
  const cap = R * L;
  const caps = gpuQueueCaps(cap, { enabled: true }, true, true, false, R);
  const gpuBytes = computeGpuQueueBufferSize(caps);
  const bytes = R * 160 + E * 8 + gpuBytes + R * 4 + (4 << 20);
  const memory = new WebAssembly.Memory({ initial: Math.ceil(bytes / 65536) + 16, maximum: 32768, shared: true });
  const buf = memory.buffer;
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const v = new Ctor(buf, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    if (top > buf.byteLength) throw new Error('gbufByRowMicrobench: the memory is too small');
    return v;
  };
  const rng = mulberry32(719);
  const f32 = () => alloc(Float32Array, R);
  const q = {
    count: R, x: f32(), y: f32(), scaleX: f32(), scaleY: f32(), rotC: f32(), rotS: f32(), z: f32(), alpha: f32(),
    tint: alloc(Uint32Array, R), textureId: alloc(Uint32Array, R), anchorX: f32(), anchorY: f32(),
    repeatX: alloc(Uint16Array, R), repeatY: alloc(Uint16Array, R), tileMode: alloc(Uint8Array, R),
    tileMulX: f32(), tileMulY: f32(), tileOffsetU: alloc(Uint32Array, R), tileOffsetV: alloc(Uint32Array, R),
    shadowH: f32(), shadowOffX: f32(), shadowOffY: f32(), type: alloc(Uint8Array, R), key: alloc(Uint32Array, R),
    pieces: alloc(Uint8Array, R),
  };
  // Each row an entity of its own (a few keyless), a piece root of L layers.
  for (let i = 0; i < R; i++) {
    q.key[i] = i % 97 === 5 ? KEY_NONE : (i * 7) % E;
    q.pieces[i] = L;
    q.scaleX[i] = 1;
    q.scaleY[i] = 1;
    q.rotC[i] = 1;
    q.alpha[i] = 1;
    q.textureId[i] = i % 300;
  }
  const gbufFlags = alloc(Uint8Array, E);
  const selfShadow = alloc(Uint8Array, E);
  const zIndex = alloc(Int16Array, E);
  for (let e = 0; e < E; e++) {
    gbufFlags[e] = (rng() * 64) | 0;
    selfShadow[e] = (rng() * 3) | 0;
    zIndex[e] = (rng() * 4) | 0;
  }
  // The painter's order: zIndex first, then at random.
  const zOf = (i) => (q.key[i] === KEY_NONE ? 0 : zIndex[q.key[i]]);
  const sortKey = new Float64Array(R);
  for (let i = 0; i < R; i++) sortKey[i] = zOf(i) * 2 + rng();
  const order = alloc(Uint32Array, R);
  Array.from({ length: R }, (_, i) => i).sort((a, c) => sortKey[a] - sortKey[c]).forEach((i, k) => { order[k] = i; });
  const dst = createGpuQueueViews(buf, caps, alloc(Uint8Array, gpuBytes).byteOffset);
  const marks = alloc(Uint8Array, client.keyedMarksBytes(R));
  const tableByte = alloc(Uint32Array, 4 * 64).byteOffset;
  const indexByte = alloc(Uint32Array, R).byteOffset;
  const resultsByte = alloc(Uint32Array, 64).byteOffset;
  const b = await client.bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: R, resultsByte });
  const keyed = {
    keyBase: E, recordKeys: E, updatesByte: dst.spriteIxUpdates.byteOffset, texUpdatesByte: 0, updates: 0, texUpdates: 0,
    marksByte: marks.byteOffset, markRows: R, gbufOut: dst.spriteGbuf, gbufFlags, gbufSelf: selfShadow, gbufZ: zIndex,
    gbufOwner: new Uint32Array(0), gbufStatics: true, pieces: L > 1,
  };
  const opts = { space: 0, indices: order, indexCount: R, depthDenom: R, includeType: -1, excludeType0: -1, excludeType1: -1 };
  const ctx = makePackContext(q, opts, cap, {});
  let n = 0;
  const pack = () => {
    n = client.packKeyedAllByRowWasm(b, q, ctx, dst.spriteRows, dst.spriteSlots, keyed, cap);
  };
  pack();
  if (n !== cap || keyed.gbufWritten !== true) throw new Error(`gbufByRowMicrobench: the pack wrote ${n} instances, words ${keyed.gbufWritten}`);
  // Pixi's copies: the row stream in the batch's arena (as commitKeyed takes it, outside the timed read) and the words'
  // CPU copy, in the arena where the tree expands the words there.
  const arena = createPrivateArena(memory, cap * 16 + (1 << 16));
  if (arena === null) throw new Error('gbufByRowMicrobench: no multi-memory, no arena');
  const copies = new ArenaCopy(arena);
  const rowStream = arena.f32(cap);
  copies.copyIn(rowStream, dst.spriteRows, n);
  const data = new Uint32Array(rowStream.buffer, rowStream.byteOffset, cap);
  // Where the tree says which frames' words are a root's (pre-render's flag), only a frame that expanded pieces is.
  const byRow = typeof copies.expandRoots === 'function'
    && (queueLayout.GPU_FLAG_GBUF_BY_ROOT === undefined || keyed.pieces);
  const out = byRow ? arena.f32(cap * 3) : new Float32Array(cap * 3);
  const read = byRow
    ? () => copies.expandRoots(out, data, n, dst.spriteGbuf)
    : () => copies.copyIn(out, dst.spriteGbuf, n * 3);
  const packMs = medianMs(pack, frames);
  const readMs = medianMs(read, frames);
  read();
  const u = new Uint32Array(out.buffer, out.byteOffset, n * 3);
  let check = 0;
  for (let k = 0; k < u.length; k++) check = (Math.imul(check, 31) + u[k]) >>> 0;
  return {
    feature: 'gbuf-by-row', rows: R, layers: L, entities: E, frames, byRow, instances: n,
    gbufRegionBytes: dst.spriteGbuf.byteLength, packMs, readMs, check,
  };
}

const fromCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (fromCli) {
  const { parseArgs, writeReport } = await import('./microbenchHelpers.mjs');
  const args = parseArgs();
  const report = await run({
    rows: Number(args.rows ?? 20000),
    layers: Number(args.layers ?? 16),
    entities: Number(args.entities ?? 24000),
    frames: Number(args.frames ?? 41),
  });
  console.log(`words ${report.byRow ? 'a root\'s' : 'an instance\'s'}: region ${(report.gbufRegionBytes / 1048576).toFixed(2)} MB, `
    + `pack ${report.packMs.toFixed(3)} ms, read ${report.readMs.toFixed(3)} ms (${report.instances} instances, check ${report.check})`);
  if (args.output) writeReport(String(args.output), report);
}

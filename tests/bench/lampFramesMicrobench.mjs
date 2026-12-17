/**
 * E-369: pre-render's applyKeyedLampFramesInto (DX-SHADOW3D), the frame each lamp sees of a directional caster in its
 * keyed stamp rows, on rows shaped as Predator crowd 2.5's: 48 shadow-casting lamps, `--stamps` rows (default 20 000;
 * each caster in up to three lamps' reach), the casters of six LPC sheets (four directions, three groups, eight frames).
 * Between calls a share of the casters walk a frame or turn (`--change`, default 0.25).
 *
 *   node tests/bench/lampFramesMicrobench.mjs [--stamps 20000] [--casters 38000] [--change 0.25] [--reps 7] [--output f]
 *     [--path keyed|wasm]
 *
 * --path wasm (E-393): the same keyed rows with every column the pass reads in one shared memory, as the render-queue
 * memory holds them (the stamp rows, their u16 light index, DirectionalSprite's and SpriteRenderer's columns, the
 * entities' frames), and the pass as _applyLampFrames runs it: on a tree with E-393's kernel (preRenderWorker.js
 * applyLampFramesWasm, gpuPack.wasm lamp_frames on the sun frames' region), the kernel and the JS for the rows it lists
 * (DX-ONEPATH decision 1: the kernel alone); before, applyKeyedLampFramesInto on the same memory. (--path full and
 * wasm-full, the full stamp rows, went with them: DX-ONEPATH 4b. --path keyed times a JS pass that left pre-render with
 * DX-ONEPATH decision 1: a tree before it only.)
 *
 * Calls the shipped functions (preRenderWorker.js exports; shadowPack.js since LW-2) with the arguments _applyLampFrames hands them; the checksum
 * is the rows' floats after a fixed warm-up (two versions that write the same frames checksum the same).
 */
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

import { GPU_KEYED_STAMP_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { checksumFloats, isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { loadWorker } from './workerHarness.mjs';

const SHEETS = 6;
const DIRS = 4;
const GROUPS = ['walk', 'idle', 'shoot'];
const FRAMES = 8;
const LAMPS = 48;

function directionTables() {
  const out = {};
  for (let s = 1; s <= SHEETS; s++) {
    out[s] = {
      count: DIRS,
      uniform: true,
      start: 0,
      step: Math.PI / 2,
      angles: [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2],
      anim: Array.from({ length: GROUPS.length * DIRS }, (_, k) => k),
      flip: new Array(GROUPS.length * DIRS).fill(0),
      groups: GROUPS,
      solid: false,
    };
  }
  return out;
}

function animationTables() {
  const proxy = {};
  const starts = [];
  const counts = [];
  let offset = 0;
  for (let s = 1; s <= SHEETS; s++) {
    proxy[s] = {};
    for (let local = 0; local < GROUPS.length * DIRS; local++) {
      const global = (s - 1) * GROUPS.length * DIRS + local;
      proxy[s][local] = global;
      starts[global] = offset;
      counts[global] = FRAMES;
      offset += FRAMES;
    }
  }
  return { proxy: JSON.parse(JSON.stringify(proxy)), starts, counts };
}

/**
 * --path wasm: one shared memory for the stamp rows and the columns, and the tree's gpuPackClient.js: an allocator on it,
 * and the bytes of the sun frames' region where the tree has one (laid last: every column sits at the same byte on both
 * trees).
 */
async function lampMemory(stamps, floats, slots) {
  const client = await import(pathToFileURL(path.resolve('src/render/gpuPackClient.js')).href);
  const { GPU_PACK_COLUMNS } = await import(pathToFileURL(path.resolve('src/wasm/kernelTables.js')).href);
  const { proxy, counts } = animationTables();
  const sun = sunRegionOf(client, [directionTables(), proxy, counts]);
  const region = sun.bytes;
  const pages = Math.ceil((stamps * (floats * 4 + 2) + slots * 24 + region + (1 << 20)) / 65536);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let top = 64;
  const place = (bytes) => {
    top = (top + 63) & ~63;
    const at = top;
    top += bytes;
    if (top > memory.buffer.byteLength) throw new Error('lampFramesMicrobench: the memory is too small');
    return at;
  };
  const alloc = (Ctor, n) => new Ctor(memory.buffer, place(n * Ctor.BYTES_PER_ELEMENT), n);
  return { memory, client, columns: GPU_PACK_COLUMNS, region, sun, place, alloc };
}

/**
 * The tree's sun frames' region: its bytes and the layout bindGpuPack takes for it at a byte. DX-ONEPATH decision 1: a
 * tree that sizes it (keyedSunPoolWords) gets a light table of 1 024 lights (the old region's) and the pool its tables
 * take (`sizes`, keyedSunTableSizes' arguments); an older tree its fixed region; none before E-372. DX-ONEPATH decision 2:
 * the pool holds the sheet descriptors too, one a sheet id of the scene's (the bench's SHEETS and id 0); an older tree
 * takes no count.
 */
function sunRegionOf(client, sizes) {
  if (typeof client.keyedSunRegionBytes !== 'function') return { bytes: 0, layout: () => ({ keyedSunByte: -1 }) };
  if (typeof client.keyedSunPoolWords !== 'function') {
    return { bytes: client.keyedSunRegionBytes(), layout: (byte) => ({ keyedSunByte: byte }) };
  }
  const words = client.keyedSunPoolWords(client.keyedSunTableSizes(...sizes), SHEETS + 1);
  return {
    bytes: client.keyedSunRegionBytes(1024, words),
    layout: (byte) => ({
      keyedSunByte: byte, keyedSunLights: 1024, keyedSunPoolByte: byte + client.keyedSunRegionBytes(1024), keyedSunPoolWords: words,
      keyedSunSheets: SHEETS + 1,
    }),
  };
}

export async function setup({ stamps = 20000, casters = 38000, change = 0.25, seed = 0x1a4f, path: mode = 'keyed' } = {}) {
  await loadWorker('preRenderWorker.js', 'preRenderWorker');
  // LW-2 moved the shadows' pack and its module functions to src/render/shadowPack.js: the tree's, where it has one.
  const packFile = path.resolve('src/render/shadowPack.js');
  const mod = fs.existsSync(packFile)
    ? { ...(await import(pathToFileURL(path.resolve('src/workers/preRenderWorker.js')).href)), ...(await import(pathToFileURL(packFile).href)) }
    : await import(pathToFileURL(path.resolve('src/workers/preRenderWorker.js')).href);
  const { applyKeyedLampFramesInto, applyLampFramesWasm, sunFrameTables } = mod;
  if (mode !== 'wasm' && typeof applyKeyedLampFramesInto !== 'function') {
    throw new Error('lampFramesMicrobench: this tree has no JS lamp pass (DX-ONEPATH decision 1): --path wasm only');
  }
  const inMemory = mode === 'wasm';
  const floats = GPU_KEYED_STAMP_FLOATS;
  const slots = casters + 1000;
  const mem = inMemory ? await lampMemory(stamps, floats, slots) : null;
  const column = (Ctor, n) => (mem !== null ? mem.alloc(Ctor, n) : new Ctor(n));
  const rng = mulberry32(seed);
  const tables = sunFrameTables(directionTables());
  const { proxy, starts, counts } = animationTables();
  const dsActive = column(Uint8Array, slots);
  const dsMode = column(Uint8Array, slots);
  // SpriteRenderer's sheet column and DirectionalSprite's direction and animation columns as the tree has them
  // (DX-ONEPATH decision 1: the direction u16; decision 2: the sheet and the animation u16; u8 before).
  const { SpriteRenderer } = await import(pathToFileURL(path.resolve('src/components/spriteRenderer.js')).href);
  const { DirectionalSprite } = await import(pathToFileURL(path.resolve('src/components/directionalSprite.js')).href);
  const sheets = column(SpriteRenderer.ARRAY_SCHEMA.spritesheetId, slots);
  const dirs = column(DirectionalSprite.ARRAY_SCHEMA.directionIndex === Uint16Array ? Uint16Array : Uint8Array, slots);
  const anims = column(DirectionalSprite.ARRAY_SCHEMA.animation, slots);
  const frames = column(Uint16Array, slots);
  // DirectionalSprite's facing columns (DX-ONEPATH 4b: the kernel reads them for a caster with no direction drawn; each
  // caster faces somewhere, none from its aim).
  const aimX = column(Float32Array, slots);
  const aimY = column(Float32Array, slots);
  const facingFrom = column(Uint8Array, slots);
  const facing = column(Float32Array, slots);
  for (let e = 0; e < casters; e++) {
    dsActive[e] = 1;
    dsMode[e] = 1;
    sheets[e] = 1 + Math.floor(rng() * SHEETS);
    dirs[e] = Math.floor(rng() * DIRS);
    anims[e] = Math.floor(rng() * GROUPS.length);
    frames[e] = Math.floor(rng() * FRAMES);
    facing[e] = rng() * Math.PI * 2;
  }
  // The lamps, as pre-render's _stampLights records (the same fields, doubles from the start).
  const lights = [];
  for (let i = 0; i < LAMPS; i++) {
    lights.push({
      id: 100000 + i, x: rng() * 3000, y: rng() * 2000, intensity: 1.4, rangeSq: 300 * 300, sqrtI: 1.18, distSq: 0.5,
      maxShadows: 512, coneDirX: NaN, coneDirYW: NaN, coneCos: -2.5, coneInvSpan: 0.5, invG2: 1.8, shade: 1.0,
    });
  }
  // The rows: a caster near its lamp, in the lamps' order (as the stamp lists come), its entity in its key.
  const rows = column(Float32Array, stamps * floats);
  const lightIdx = mem !== null ? column(Uint16Array, stamps) : new Uint8Array(stamps);
  for (let k = 0; k < stamps; k++) {
    const l = Math.floor((k * LAMPS) / stamps);
    const L = lights[l];
    const a = rng() * Math.PI * 2;
    const r = 20 + rng() * 260;
    const at = k * floats;
    rows[at] = L.x + Math.cos(a) * r;
    rows[at + 1] = L.y + Math.sin(a) * r * 0.74;
    const e = Math.floor(rng() * casters);
    rows[at + 2] = e;
    rows[at + 4] = 30;
    lightIdx[k] = l;
  }
  const invG = 1 / 0.7364;
  // E-393: the shipped kernel path where the tree has it (the region and the columns in the memory, the kernel bound).
  let wasm = null;
  if (mem !== null && typeof applyLampFramesWasm === 'function') {
    const tableByte = mem.place(4 * mem.columns.length * 4);
    const indexByte = mem.place(64);
    const resultsByte = mem.place(144);
    const keyedSunByte = mem.region > 0 ? mem.place(mem.region) : -1;
    const b = await mem.client.bindGpuPack(mem.memory, {
      tableByte, tableSlots: 4, indexByte, indexCap: 16, resultsByte, ...mem.sun.layout(keyedSunByte),
    });
    const cols = {
      active: dsActive, mode: dsMode, dirs, anims, sheets, orients: null, kinds: null, frames, aimX, aimY, facingFrom, facing,
      listed: 0,
    };
    wasm = { b, cols };
  }
  const moving = Math.round(casters * change);
  let cursor = 0;
  let calls = 0;
  let listed = 0;
  const frame = () => {
    for (let k = 0; k < moving; k++) {
      const e = cursor;
      cursor = cursor + 1 === casters ? 0 : cursor + 1;
      frames[e] = (frames[e] + 1) % FRAMES;
      if ((k & 15) === 0) dirs[e] = (dirs[e] + 1) % DIRS;
    }
    // The pack wrote each keyed row's frame float as 0.
    for (let k = 0; k < stamps; k++) rows[k * GPU_KEYED_STAMP_FLOATS + 3] = 0;
    calls++;
    if (wasm !== null) {
      // (The last argument is the keyed flag older trees take.)
      const ran = applyLampFramesWasm(wasm.b, rows, stamps, lightIdx, lights, LAMPS, invG, tables, proxy, starts, counts,
        wasm.cols, true);
      if (!ran) throw new Error('lampFramesMicrobench: the kernel did not take the call');
      // (A tree before DX-ONEPATH decision 1 says how many rows it left to the JS; none since.)
      listed += wasm.cols.listed;
      return;
    }
    applyKeyedLampFramesInto(rows, stamps, lightIdx, lights, invG, tables, proxy, starts, counts, frames, dsActive, dsMode, dirs, anims, sheets,
      null);
  };
  const checksum = () => checksumFloats(rows);
  const listedPerCall = () => (calls > 0 ? listed / calls : 0);
  return { frame, checksum, stamps, casters, kernel: wasm !== null, listedPerCall };
}

export async function run(opts = {}) {
  const s = await setup(opts);
  warmNormalCompile(s.frame, opts.warm ?? 400);
  const before = s.checksum();
  const what = s.kernel ? 'keyed rows: lamp_frames (E-393), the JS the rows it lists' : 'applyKeyedLampFramesInto';
  const where = opts.path === 'wasm' ? ', the columns in a shared memory' : '';
  const timed = timeIt(`${what} (${s.stamps} keyed stamp rows, ${LAMPS} lamps${where})`, s.frame, {
    iterations: 50,
    warmup: 10,
    reps: opts.reps ?? 7,
  });
  return { timed, checksumAfterWarm: before, checksum: s.checksum(), kernel: s.kernel, listedPerCall: s.listedPerCall() };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const result = await run({ stamps: args.stamps, casters: args.casters, change: args.change, reps: args.reps, path: args.path });
  console.log(`checksum after warm-up ${result.checksumAfterWarm}, after timing ${result.checksum}`);
  if (result.kernel) console.log(`rows left to the JS: ${result.listedPerCall.toFixed(2)} a call`);
  if (args.output) writeReport(args.output, { kernel: 'lampFrames', ...result });
}

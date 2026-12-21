/**
 * Kernel: E-672, the atlas bake's pixel loops (src/render/spriteMaps.js opaqueMask, addOpaqueMask, readHeights,
 * fixOutline, normalsFromHeight, readNormals, twinTexels; src/core/atlas/twinPage.js peakHeightUnits) against the loops
 * they replaced (tests/reference/bakeLoopsJs.mjs). Node, no browser. Two ways:
 *
 * - cold: a scene's whole bake, as a page runs it once at load: every frame of its sheets (trimmed to its pixels with any
 *   alpha, as the atlas trims it) through paintMapsPage's steps, each side in a module copy of its own made for the rep
 *   (interpreter, OSR and the first compiles in the time). Sets: `lightBench` (its ten sheets with height and normal
 *   maps) and `heights` (the barrio's sheets with a height map alone: the 54 cars and three people, normals from the
 *   heights). ms per function summed over the frames, median of the reps.
 * - warm: one function on one frame, square, of each size (an opaque blob with holes, plateaus 3 and 10 px high, a
 *   normal map), after a normal compile; ms a call, median of the reps, the sides alternated. fixOutline's input is
 *   restored before each call, out of the time.
 *
 * Each case says whether the two sides gave the same bytes.
 *
 * The cold bake's sides (--sides, two of them): old (the reference), new (src/ in JavaScript) and wasm (WS-9: src/ with
 * fixOutline and normalsFromHeight in C, src/core/atlas/bakeLoops.js, as twinPage.js gives them to maskTwinTexels; each rep
 * on an engine.wasm compiled anew, so Liftoff's code and the wait for V8's optimized code are in the time, as at a
 * page's load; the instance's making is not, as the atlas makes it once for a build).
 *
 *   node tests/bench/bakeLoopsMicrobench.mjs [--mode cold|warm|both] [--sets lightBench,heights] [--sides old,new|new,wasm]
 *     [--sizes 256,512,1024,2048] [--reps 7] [--sample-ms 20] [--output path]
 */
import { readFileSync, readdirSync } from 'node:fs';

import { checksumInts, isCli, mulberry32, parseArgs, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { decodePng } from '../../demos/lightBenchScene/tools/png.mjs';

const REFERENCE = new URL('../reference/bakeLoopsJs.mjs', import.meta.url).href;
const SPRITE_MAPS = new URL('../../src/render/spriteMaps.js', import.meta.url).href;
const TWIN_PAGE = new URL('../../src/core/atlas/twinPage.js', import.meta.url).href;
const BAKE_LOOPS = new URL('../../src/core/atlas/bakeLoops.js', import.meta.url).href;
const ATLAS_KERNELS = new URL('../../src/core/atlas/atlasKernels.js', import.meta.url).href;
const ENGINE_WASM = new URL('../../src/wasm/engine.wasm', import.meta.url);
const STEPS = ['opaqueMask', 'addOpaqueMask', 'readHeights', 'fixOutline', 'normalsFromHeight', 'readNormals', 'twinTexels', 'peakHeightUnits'];

/** Both sides' functions, from module copies of their own when `fresh` names one (a query makes a new module). */
async function sides(fresh) {
  const q = fresh ? `?cold=${fresh}` : '';
  const old = await import(`${REFERENCE}${q}`);
  const maps = await import(`${SPRITE_MAPS}${q}`);
  const twin = await import(`${TWIN_PAGE}${q}`);
  return {
    old: { ...old },
    new: {
      // Before E-672's rewrite src/ had no addOpaqueMask (paintMapsPage's own loop): the old one on both sides.
      opaqueMask: maps.opaqueMask, addOpaqueMask: maps.addOpaqueMask ?? old.addOpaqueMask, readHeights: maps.readHeights, fixOutline: maps.fixOutline,
      normalsFromHeight: maps.normalsFromHeight, readNormals: maps.readNormals, twinTexels: maps.twinTexels,
      peakHeightUnits: twin.peakHeightUnits,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------- cold

/** A rectangle of an RGBA picture. */
function cut(px, width, x, y, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) out.set(px.subarray(((y + j) * width + x) * 4, ((y + j) * width + x + w) * 4), j * w * 4);
  return out;
}

/** The box of a frame's pixels with any alpha (what the atlas keeps of it); null when it has none. */
function trimOf(px, width, f) {
  let x0 = f.w;
  let y0 = f.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      if (px[((f.y + y) * width + f.x + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: f.x + x0, y: f.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** A sheet's frames, trimmed, each with its colour, height and normal pixels (normal null for `withNormals` false). */
function sheetFrames(dir, name, jsonName, withNormals) {
  const png = (file) => decodePng(readFileSync(new URL(file, dir)));
  const color = png(`${name}.png`);
  const height = png(`${name}_h.png`);
  const normal = withNormals ? png(`${name}_n.png`) : null;
  const json = JSON.parse(readFileSync(new URL(`${jsonName}.json`, dir), 'utf8'));
  const frames = [];
  for (const { frame } of Object.values(json.frames)) {
    if (frame.x + frame.w > color.width || frame.y + frame.h > color.height) continue;
    const t = trimOf(color.data, color.width, frame);
    if (t === null) continue;
    frames.push({
      w: t.w,
      h: t.h,
      color: cut(color.data, color.width, t.x, t.y, t.w, t.h),
      height: cut(height.data, color.width, t.x, t.y, t.w, t.h),
      normal: normal !== null ? cut(normal.data, color.width, t.x, t.y, t.w, t.h) : null,
    });
  }
  return frames;
}

const LIGHT_BENCH = new URL('../../demos/lightBenchScene/assets/', import.meta.url);
const DEMO_IMG = new URL('../../demos/img/', import.meta.url);
const CARS = new URL('../../demos/img/autos/', import.meta.url);

/** The frames of a set (see the header); bakeLoopsKernelMicrobench.mjs reads them too. */
export function loadSet(set) {
  if (set === 'lightBench') {
    const names = readdirSync(LIGHT_BENCH).filter((f) => f.endsWith('_n.png')).map((f) => f.slice(0, -6));
    return names.flatMap((name) => sheetFrames(LIGHT_BENCH, name, name, true));
  }
  if (set === 'heights') {
    const cars = readdirSync(CARS).filter((f) => f.endsWith('_h.png')).map((f) => f.slice(0, -6));
    return [
      ...cars.flatMap((name) => sheetFrames(CARS, name, name, false)),
      ...['civil1', 'civil2', 'civil3'].flatMap((name) => sheetFrames(DEMO_IMG, name, 'civil1', false)),
    ];
  }
  throw new Error(`bakeLoops: no set ${set}`);
}

/** One bake of `frames` with `fn`'s functions: ms per step, and a checksum of every frame's twin texels. */
function bake(fn, frames) {
  const ms = Object.fromEntries(STEPS.map((s) => [s, 0]));
  let sum = 0;
  let t;
  for (const f of frames) {
    const { w, h } = f;
    const union = new Uint8Array(w * h);
    t = performance.now();
    fn.addOpaqueMask(f.color, w, h, union, w, 0, 0);
    ms.addOpaqueMask += performance.now() - t;
    t = performance.now();
    const opaque = fn.opaqueMask(f.color, w, h);
    ms.opaqueMask += performance.now() - t;
    t = performance.now();
    const heights = fn.readHeights(f.height, w, h, 0);
    ms.readHeights += performance.now() - t;
    t = performance.now();
    fn.fixOutline(heights, union, w, h);
    ms.fixOutline += performance.now() - t;
    let normals;
    if (f.normal !== null) {
      t = performance.now();
      normals = fn.readNormals(f.normal, w, h);
      ms.readNormals += performance.now() - t;
    } else {
      t = performance.now();
      normals = fn.normalsFromHeight(heights, union, w, h, 1);
      ms.normalsFromHeight += performance.now() - t;
    }
    t = performance.now();
    const texels = fn.twinTexels(heights, normals, union, w, h);
    ms.twinTexels += performance.now() - t;
    t = performance.now();
    const peak = fn.peakHeightUnits(texels, w, 0, 0, w, h);
    ms.peakHeightUnits += performance.now() - t;
    sum = (Math.imul(sum, 31) + checksumInts(new Uint32Array(texels.buffer)) + peak + opaque[(w * h) >> 1]) | 0;
  }
  return { ms, checksum: sum >>> 0 };
}

const median = (v) => v.slice().sort((a, b) => a - b)[v.length >> 1];

/** engine.wasm compiled anew: a custom section of its own (`tag`) keeps V8 from handing back a module it compiled
 * before, whose code is optimized already. */
async function freshEngine(tag) {
  const name = new TextEncoder().encode(`ws9-${tag}`);
  const bytes = readFileSync(ENGINE_WASM);
  const section = new Uint8Array([0, name.length + 1, name.length, ...name]);
  const all = new Uint8Array(bytes.length + section.length);
  all.set(bytes);
  all.set(section, bytes.length);
  return WebAssembly.compile(all);
}

/** The wasm side: the new one with the kernel's fixOutline and normalsFromHeight, its kernels made from `module`. */
async function wasmSide(neu, module) {
  const kernels = await import(ATLAS_KERNELS);
  const { fixOutlineInKernel, normalsFromHeightInKernel } = await import(BAKE_LOOPS);
  kernels.atlasKernelsFrom(module);
  await kernels.takeAtlasKernels();
  return {
    ...neu,
    fixOutline: (height, opaque, w, h) => fixOutlineInKernel(height, opaque, w, h, 3),
    normalsFromHeight: normalsFromHeightInKernel,
    release: kernels.releaseAtlasKernels,
  };
}

async function runCold(set, reps, pair = ['old', 'new']) {
  const frames = loadSet(set);
  let px = 0;
  for (const f of frames) px += f.w * f.h;
  const times = Object.fromEntries(pair.map((side) => [side, Object.fromEntries(STEPS.map((s) => [s, []]))]));
  const totals = Object.fromEntries(pair.map((side) => [side, []]));
  const sums = Object.fromEntries(pair.map((side) => [side, new Set()]));
  for (let r = 0; r < reps; r++) {
    const all = await sides(`${set}-${r}`);
    if (pair.includes('wasm')) all.wasm = await wasmSide(all.new, await freshEngine(`${set}-${r}`));
    for (const side of r % 2 === 0 ? pair : [...pair].reverse()) {
      const { ms, checksum } = bake(all[side], frames);
      let total = 0;
      for (const s of STEPS) {
        times[side][s].push(ms[s]);
        total += ms[s];
      }
      totals[side].push(total);
      sums[side].add(checksum);
    }
    all.wasm?.release();
  }
  const [a, b] = pair;
  const same = sums[a].size === 1 && sums[b].size === 1 && [...sums[a]][0] === [...sums[b]][0];
  console.log(`\ncold bake, ${set}: ${frames.length} frames, ${(px / 1e6).toFixed(2)} M px, ${reps} reps, ${a} -> ${b}, ${same ? 'same bytes' : 'BYTES DIFFER'}`);
  const rows = [];
  for (const s of STEPS) {
    const o = median(times[a][s]);
    const n = median(times[b][s]);
    if (o === 0 && n === 0) continue;
    rows.push({ step: s, [`${a}Ms`]: o, [`${b}Ms`]: n });
    console.log(`  ${s.padEnd(18)} ${o.toFixed(1).padStart(7)} -> ${n.toFixed(1).padStart(7)} ms  (${((n / o - 1) * 100).toFixed(0)} %)`);
  }
  const o = median(totals[a]);
  const n = median(totals[b]);
  console.log(`  ${'all'.padEnd(18)} ${o.toFixed(1).padStart(7)} -> ${n.toFixed(1).padStart(7)} ms  (${((n / o - 1) * 100).toFixed(0)} %)`);
  return { set, frames: frames.length, megaPixels: px / 1e6, sides: pair, same, steps: rows, [`${a}Ms`]: o, [`${b}Ms`]: n };
}

// ---------------------------------------------------------------------------------------------------------------- warm

/** A square frame of `size` px: an opaque blob with holes, plateaus 3 and 10 px high with noise on them, a normal map. */
function blobFrame(size, seed) {
  const rand = mulberry32(seed);
  const n = size * size;
  const color = new Uint8ClampedArray(n * 4);
  const height = new Uint8ClampedArray(n * 4);
  const normal = new Uint8ClampedArray(n * 4);
  const c = size / 2;
  const r2 = (size * 0.45) ** 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = y * size + x;
      const q = p * 4;
      const d2 = (x - c) * (x - c) + (y - c) * 0.8 * (y - c) * 0.8;
      const inside = d2 < r2 && rand() > 0.02;
      color[q + 3] = inside ? 255 : 0;
      const ring = Math.floor((Math.sqrt(d2) / size) * 12);
      const z = Math.min(65535, (ring % 3) * 3 * 64 + (ring >> 1) * 10 * 64 + Math.floor(rand() * 40));
      height[q] = z >> 8;
      height[q + 1] = z & 255;
      height[q + 3] = 255;
      normal[q] = 128 + ((x * 7) % 60) - 30;
      normal[q + 1] = 128 + ((y * 5) % 60) - 30;
      normal[q + 2] = 200 + Math.floor(rand() * 55);
      normal[q + 3] = 255;
    }
  }
  return { size, color, height, normal };
}

/** The cases: per function, its call on a frame's prepared inputs (`prep` made by `inputs`, both sides the same ones). */
function inputs(ref, f) {
  const { size: w, color, height, normal } = f;
  const opaque = ref.opaqueMask(color, w, w);
  const heights = ref.readHeights(height, w, w, 0);
  ref.fixOutline(heights, opaque, w, w);
  const normals = ref.readNormals(normal, w, w);
  const texels = ref.twinTexels(heights, normals, opaque, w, w);
  return { w, color, height, normal, opaque, heights, normals, texels, work: new Float32Array(w * w), union: new Uint8Array(w * w) };
}

const CASES = {
  opaqueMask: { call: (fn, a) => fn.opaqueMask(a.color, a.w, a.w) },
  addOpaqueMask: { reset: (a) => a.union.fill(0), call: (fn, a) => fn.addOpaqueMask(a.color, a.w, a.w, a.union, a.w, 0, 0), out: (a) => a.union },
  readHeights: { call: (fn, a) => fn.readHeights(a.height, a.w, a.w, 0) },
  fixOutline: { reset: (a) => a.work.set(a.readHeightsRaw), call: (fn, a) => fn.fixOutline(a.work, a.opaque, a.w, a.w), out: (a) => a.work },
  normalsFromHeight: { call: (fn, a) => fn.normalsFromHeight(a.heights, a.opaque, a.w, a.w, 1) },
  readNormals: { call: (fn, a) => fn.readNormals(a.normal, a.w, a.w) },
  twinTexels: { call: (fn, a) => fn.twinTexels(a.heights, a.normals, a.opaque, a.w, a.w) },
  peakHeightUnits: { call: (fn, a) => fn.peakHeightUnits(a.texels, a.w, 0, 0, a.w, a.w) },
};

/** A result's bytes, for the sides' comparison. */
function digest(v) {
  if (typeof v === 'number') return v;
  return checksumInts(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
}

/** ms a call: the mean of the calls in one sample (each timed alone, its reset out of the time) of at least `sampleMs`. */
function sample(c, fn, a, sampleMs) {
  let total = 0;
  let calls = 0;
  let last;
  while (calls === 0 || total < sampleMs) {
    if (c.reset) c.reset(a);
    const t = performance.now();
    last = c.call(fn, a);
    total += performance.now() - t;
    calls++;
  }
  return { ms: total / calls, out: c.out ? c.out(a) : last };
}

async function runWarm(sizes, reps, sampleMs) {
  const { old, new: neu } = await sides(null);
  const small = inputs(old, blobFrame(24, 1));
  small.readHeightsRaw = old.readHeights(small.height, 24, 24, 0);
  const rows = [];
  console.log(`\nwarm, ms a call (median of ${reps}, samples of ${sampleMs} ms or one call)`);
  console.log(`  ${'function'.padEnd(18)} ${sizes.map((s) => `${s}x${s}`.padStart(22)).join('')}`);
  const frames = sizes.map((size) => {
    const a = inputs(old, blobFrame(size, size));
    a.readHeightsRaw = old.readHeights(a.height, size, size, 0);
    return a;
  });
  for (const [name, c] of Object.entries(CASES)) {
    for (const fn of [old, neu]) warmNormalCompile(() => { if (c.reset) c.reset(small); c.call(fn, small); }, 3000);
    const cells = [];
    for (const a of frames) {
      const t = { old: [], new: [] };
      const d = { old: 0, new: 0 };
      for (let r = 0; r < reps; r++) {
        for (const side of r % 2 === 0 ? ['old', 'new'] : ['new', 'old']) {
          const s = sample(c, side === 'old' ? old : neu, a, sampleMs);
          t[side].push(s.ms);
          d[side] = digest(s.out);
        }
      }
      const cell = { size: a.w, oldMs: median(t.old), newMs: median(t.new), same: d.old === d.new };
      cells.push(cell);
      rows.push({ fn: name, ...cell });
    }
    console.log(`  ${name.padEnd(18)} ${cells.map((x) => `${x.oldMs.toFixed(2)} -> ${x.newMs.toFixed(2)}${x.same ? '' : ' DIFF'}`.padStart(22)).join('')}`);
  }
  return rows;
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const mode = args.mode ?? 'both';
  const reps = args.reps ?? 7;
  const report = { kernel: 'bakeLoops', mode };
  if (mode === 'cold' || mode === 'both') {
    report.cold = [];
    const pair = String(args.sides ?? 'old,new').split(',');
    if (pair.length !== 2 || !pair.every((s) => ['old', 'new', 'wasm'].includes(s))) throw new Error(`bakeLoops: --sides ${args.sides}`);
    for (const set of String(args.sets ?? 'lightBench,heights').split(',')) report.cold.push(await runCold(set, reps, pair));
  }
  if (mode === 'warm' || mode === 'both') {
    const sizes = String(args.sizes ?? '256,512,1024,2048').split(',').map(Number);
    report.warm = await runWarm(sizes, reps, args['sample-ms'] ?? 20);
  }
  if (args.output) writeReport(args.output, report);
}

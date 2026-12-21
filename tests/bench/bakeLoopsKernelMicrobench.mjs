/**
 * Kernel: WS-9, the atlas bake's fixOutline and normalsFromHeight in C (wasm/bakeLoops.c, four pixels of a row at a time)
 * against spriteMaps.js's JavaScript and the same C a pixel at a time (wasm/test/bakeLoopsVariants.c, built into
 * tests/fixtures/wasm/bakeLoops.wasm), on every frame of a bake set (bakeLoopsMicrobench.mjs's sets: the frames trimmed
 * as the atlas trims them, their opaque masks, their heights as readHeights gives them; normalsFromHeight on the heights
 * fixOutline gave, its normals made into twin texels at once as maskTwinTexels does). A C side's call is what its client
 * does: the frame's arrays copied into the kernel's memory, fixOutline's heights copied out, the normals read where
 * the kernel wrote them, all in the time. ms a pass over the set's frames, warm (a pass first), the median of the rounds, the
 * sides alternated; every side's bytes against the JavaScript's.
 *
 *   node tests/bench/bakeLoopsKernelMicrobench.mjs [--set heights|lightBench] [--rounds 7] [--output path]
 *   node tests/bench/bakeLoopsKernelMicrobench.mjs --snapshot tests/results/bake-snapshot   (both sets' frames, for Chrome)
 *   node tests/bench/chromeKernel.mjs --module /tests/bench/bakeLoopsKernelMicrobench.mjs
 *     --args '{"snapshot":"/tests/results/bake-snapshot/heights.bin"}'
 */
import { fixOutline, normalsFromHeight, twinTexels } from '../../src/render/spriteMaps.js';

const MODULE_URL = new URL('../fixtures/wasm/bakeLoops.wasm', import.meta.url);
export const SIDES = ['js', 'simd', 'scalar'];
const EXPORTS = {
  simd: { fix: 'bake_fix_outline', normals: 'bake_normals_from_height' },
  scalar: { fix: 'bake_fix_outline_scalar', normals: 'bake_normals_from_height_scalar' },
};
const PAGE_BYTES = 65536;
/** Where the first array is in the kernel's memory. */
const FIRST_BYTE = 64;
const align16 = (n) => (n + 15) & ~15;
const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);

/** Frames as bytes: their count, then each one's w and h, heights (w·h float32) and opaque bytes (w·h, padded to 4). */
export function encodeFrames(frames) {
  let bytes = 4;
  for (const f of frames) bytes += 8 + f.w * f.h * 4 + ((f.w * f.h + 3) & ~3);
  const out = new Uint8Array(bytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, frames.length, true);
  let at = 4;
  for (const f of frames) {
    const n = f.w * f.h;
    view.setUint32(at, f.w, true);
    view.setUint32(at + 4, f.h, true);
    at += 8;
    out.set(new Uint8Array(f.heights.buffer, f.heights.byteOffset, n * 4), at);
    at += n * 4;
    out.set(f.opaque, at);
    at += (n + 3) & ~3;
  }
  return out;
}

/** encodeFrames' frames back. */
export function decodeFrames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  const frames = [];
  let at = 4;
  for (let k = 0; k < count; k++) {
    const w = view.getUint32(at, true);
    const h = view.getUint32(at + 4, true);
    const n = w * h;
    at += 8;
    const heights = new Float32Array(bytes.slice(at, at + n * 4).buffer);
    at += n * 4;
    const opaque = bytes.slice(at, at + n);
    at += (n + 3) & ~3;
    frames.push({ w, h, heights, opaque });
  }
  return frames;
}

/** The kernel's memory bytes a frame of n pixels takes (fixOutline: heights, their copy, opaque; normals: heights, opaque,
 * x y z). */
const bytesFor = (n) => FIRST_BYTE + Math.max(align16(n * 4) * 2 + align16(n), align16(n * 4) + align16(n) + n * 12) + 64;

/** The memory's buffer, grown to hold `bytes`. */
function bufferOf(memory, bytes) {
  const missing = bytes - memory.buffer.byteLength;
  if (missing > 0) memory.grow(Math.ceil(missing / PAGE_BYTES));
  return memory.buffer;
}

/** fixOutline through a C export, as its client: `height` raised in place; how many pixels it raised. */
export function fixOutlineIn(memory, fn, height, opaque, w, h, step = 3) {
  const n = w * h;
  const srcByte = FIRST_BYTE + align16(n * 4);
  const opaqueByte = srcByte + align16(n * 4);
  const buffer = bufferOf(memory, opaqueByte + n);
  new Float32Array(buffer, FIRST_BYTE, n).set(height);
  new Uint8Array(buffer, opaqueByte, n).set(opaque);
  const raised = fn(FIRST_BYTE, srcByte, opaqueByte, w, h, step);
  height.set(new Float32Array(buffer, FIRST_BYTE, n));
  return raised;
}

/** normalsFromHeight through a C export, as its client: x, y, z a pixel, a view of the kernel's memory that its next call
 * overwrites. */
export function normalsFromHeightIn(memory, fn, height, opaque, w, h, strength = 1) {
  const n = w * h;
  const opaqueByte = FIRST_BYTE + align16(n * 4);
  const outByte = opaqueByte + align16(n);
  const buffer = bufferOf(memory, outByte + n * 12);
  new Float32Array(buffer, FIRST_BYTE, n).set(height);
  new Uint8Array(buffer, opaqueByte, n).set(opaque);
  fn(FIRST_BYTE, opaqueByte, outByte, w, h, strength);
  return new Float32Array(buffer, outByte, n * 3);
}

/** The test module's exports on a memory of its own big enough for `largest` pixels. */
export async function loadBakeVariants(largest = 1) {
  const bytes = isNode ? new Uint8Array(await (await import('node:fs/promises')).readFile(MODULE_URL)) : await (await fetch(MODULE_URL)).arrayBuffer();
  const pages = Math.ceil(bytesFor(largest) / PAGE_BYTES);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: 32768, shared: true });
  const { instance } = await WebAssembly.instantiate(bytes, { env: { memory } });
  return { memory, exports: instance.exports };
}

/** FNV-1a of typed arrays' 32-bit words. */
function hashOf(arrays) {
  let hash = 2166136261;
  for (const a of arrays) {
    const words = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2);
    for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 16777619);
  }
  return hash >>> 0;
}

const median = (v) => v.slice().sort((a, b) => a - b)[v.length >> 1];

/** The passes: a side's call on every frame. */
function passes(kernel, frames, fixed) {
  const side = (name) => {
    if (name === 'js') {
      return {
        fix: (work) => { for (let k = 0; k < frames.length; k++) fixOutline(work[k], frames[k].opaque, frames[k].w, frames[k].h); },
        normals: (out) => {
          for (let k = 0; k < frames.length; k++) {
            const { w, h, opaque } = frames[k];
            out[k] = twinTexels(fixed[k], normalsFromHeight(fixed[k], opaque, w, h, 1), opaque, w, h);
          }
        },
      };
    }
    const fix = kernel.exports[EXPORTS[name].fix];
    const normals = kernel.exports[EXPORTS[name].normals];
    return {
      fix: (work) => { for (let k = 0; k < frames.length; k++) fixOutlineIn(kernel.memory, fix, work[k], frames[k].opaque, frames[k].w, frames[k].h); },
      normals: (out) => {
        for (let k = 0; k < frames.length; k++) {
          const { w, h, opaque } = frames[k];
          out[k] = twinTexels(fixed[k], normalsFromHeightIn(kernel.memory, normals, fixed[k], opaque, w, h, 1), opaque, w, h);
        }
      },
    };
  };
  return Object.fromEntries(SIDES.map((s) => [s, side(s)]));
}

/** chromeKernel.mjs entry, and Node's: `frames` given, or read from `snapshot` (encodeFrames' bytes). */
export async function run(args = {}) {
  let frames = args.frames;
  if (!frames) {
    const bytes = isNode ? new Uint8Array(await (await import('node:fs/promises')).readFile(args.snapshot)) : new Uint8Array(await (await fetch(args.snapshot)).arrayBuffer());
    frames = decodeFrames(bytes);
  }
  const rounds = Number(args.rounds ?? 7);
  let largest = 1;
  let px = 0;
  for (const f of frames) {
    largest = Math.max(largest, f.w * f.h);
    px += f.w * f.h;
  }
  const kernel = await loadBakeVariants(largest);
  const fixed = frames.map((f) => {
    const work = f.heights.slice();
    fixOutline(work, f.opaque, f.w, f.h);
    return work;
  });
  const sides = passes(kernel, frames, fixed);
  const ms = { fixOutline: {}, normalsAndTwin: {} };
  const hashes = { fixOutline: {}, normalsAndTwin: {} };
  for (const s of SIDES) {
    ms.fixOutline[s] = [];
    ms.normalsAndTwin[s] = [];
  }
  for (let r = -1; r < rounds; r++) {
    const order = r % 2 === 0 ? SIDES : [...SIDES].reverse();
    for (const s of order) {
      const work = frames.map((f) => f.heights.slice());
      let t = performance.now();
      sides[s].fix(work);
      const fixMs = performance.now() - t;
      const out = new Array(frames.length);
      t = performance.now();
      sides[s].normals(out);
      const normalsMs = performance.now() - t;
      if (r < 0) {
        hashes.fixOutline[s] = hashOf(work);
        hashes.normalsAndTwin[s] = hashOf(out);
        continue;
      }
      ms.fixOutline[s].push(fixMs);
      ms.normalsAndTwin[s].push(normalsMs);
    }
  }
  const result = {};
  for (const fn of ['fixOutline', 'normalsAndTwin']) {
    const base = median(ms[fn].js);
    result[fn] = Object.fromEntries(SIDES.map((s) => {
      const m = median(ms[fn][s]);
      return [s, { ms: m, speedup: base / m, sameBytes: hashes[fn][s] === hashes[fn].js, samples: ms[fn][s] }];
    }));
  }
  return { feature: 'bake-loops-kernel', frames: frames.length, megaPixels: px / 1e6, rounds, functions: result };
}

// ---- Node ----

if (isNode) {
  const { isCli, parseArgs, writeReport } = await import('./microbenchHelpers.mjs');
  if (isCli(import.meta.url)) {
    const { loadSet } = await import('./bakeLoopsMicrobench.mjs');
    const { opaqueMask, readHeights } = await import('../../src/render/spriteMaps.js');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const path = await import('node:path');
    const args = parseArgs();
    // The set's frames as the bake gives them to the two functions (bakeLoopsMicrobench.mjs bake).
    const framesOf = (set) => loadSet(set).map((f) => ({
      w: f.w, h: f.h, heights: readHeights(f.height, f.w, f.h, 0), opaque: opaqueMask(f.color, f.w, f.h),
    }));
    if (args.snapshot) {
      const dir = String(args.snapshot);
      mkdirSync(dir, { recursive: true });
      for (const set of ['heights', 'lightBench']) {
        const file = path.join(dir, `${set}.bin`);
        writeFileSync(file, encodeFrames(framesOf(set)));
        console.log(`${set}: ${file}`);
      }
    } else {
      const set = String(args.set || 'heights');
      const report = { set, ...(await run({ frames: framesOf(set), rounds: args.rounds })) };
      console.log(`bake loops' kernel, ${set}: ${report.frames} frames, ${report.megaPixels.toFixed(2)} M px, ${report.rounds} rounds (ms a pass)`);
      for (const [fn, sides] of Object.entries(report.functions)) {
        console.log(`  ${fn.padEnd(18)} ${SIDES.map((s) => `${s} ${sides[s].ms.toFixed(2)}${s === 'js' ? '' : ` (x${sides[s].speedup.toFixed(2)})`}${sides[s].sameBytes ? '' : ' BYTES DIFFER'}`).join('   ')}`);
      }
      writeReport(args.output, report);
    }
  }
}

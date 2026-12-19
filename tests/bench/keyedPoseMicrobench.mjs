#!/usr/bin/env node
/**
 * Kernel (DX-ONEPATH, E-684): a by-row keyed frame's poses as Pixi sends them, on n queue rows on the floor (595 000:
 * bunnyMark's edge), each frame after the queue's poses moved: the pose kernels against the held poses, then the copy of
 * what goes up into the batch's private array (E-123), as _commitPoseRows does (the GPU upload itself is not timed).
 *
 *   four    keyed_pose_diff_flat: the four blocks compared at once, the changed quads' span of all four copied (as Pixi
 *           sent them before E-684)
 *   named   the same, the span copied only for the blocks the diff names (E-684's frames off the moving path)
 *   blocks  E-684: a block at a time, x and y (moving) taken as they are (pose_block_take), rotC and rotS
 *           compared (pose_block_diff); the span of each block that changed copied
 *   take    keyed_pose_take_flat (a pan's frame): the four taken, every block copied
 *
 *   node tests/bench/keyedPoseMicrobench.mjs [--variant four|named|blocks|take] [--n 595000] [--case move|turn|still] [--output path]
 *
 * move: every row's x and y change, none turns (bunnyMark). turn: every row moves and turns (rotC and rotS change too).
 * still: nothing changes.
 */
import {
  GPU_KEYED_POSE_RECORD_WORDS, bindGpuPack, keyedPoseDiffWasm, keyedPoseTakeWasm, poseBlockWasm,
} from '../../src/render/gpuPackClient.js';
import { GPU_PACK_COLUMNS } from '../../src/wasm/kernelTables.js';
import { KEYED_SCATTER_COST } from '../../src/render/instancedSpriteBatch.js';
import { POSE_BLOCKS } from '../../src/render/gpuQueueLayout.js';
import { POSE_ROW_FLOATS, POSE_TEX_TEXELS, poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { isCli, mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';
import { warmWasm } from './wasmKernelHelpers.mjs';

/** A queue's pose columns, the held poses and the kernel on one memory, and the batch's private copy of the blocks. */
export async function setupPoses({ n = 595000, seed = 0x0683 } = {}) {
  const rng = mulberry32(seed);
  const block = poseBlockFloats(n);
  const quads = (n + 3) >>> 2;
  // The records stop where a dense upload costs less, as _commitPoseRows's limit on WebGL.
  const limit = Math.ceil(Math.ceil(quads / POSE_TEX_TEXELS) * POSE_TEX_TEXELS / KEYED_SCATTER_COST);
  const bytes = n * 4 * GPU_PACK_COLUMNS.length + block * 4 * POSE_BLOCKS + limit * GPU_KEYED_POSE_RECORD_WORDS * 4 + (1 << 20);
  const pages = Math.ceil(bytes / 65536) + 2;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  let top = 64;
  const alloc = (Ctor, length) => {
    top = (top + 63) & ~63;
    const view = new Ctor(memory.buffer, top, length);
    top += length * Ctor.BYTES_PER_ELEMENT;
    return view;
  };
  const q = { count: n };
  // Every column the pack's table names (the optional ones left out); z is read by no kernel timed here.
  for (const name of GPU_PACK_COLUMNS) if (name !== 'animStart' && name !== 'animWord' && name !== 'pieces') q[name] = alloc(Float32Array, n);
  for (let i = 0; i < n; i++) {
    q.x[i] = rng() * 1920;
    q.y[i] = rng() * 1080;
    q.rotC[i] = 1;
  }
  const held = alloc(Float32Array, block * POSE_BLOCKS);
  const records = alloc(Uint32Array, limit * GPU_KEYED_POSE_RECORD_WORDS);
  const out = alloc(Uint32Array, 16);
  const tableByte = (top = (top + 63) & ~63);
  top += 4 * 32 * 4;
  const indexByte = top;
  top += 64;
  const resultsByte = (top = (top + 63) & ~63);
  const pack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: 4, resultsByte });
  const poses = {
    heldByte: held.byteOffset, block, recordsByte: records.byteOffset, recordCap: limit, outByte: out.byteOffset, lift: 1,
    changed: 0, quadMin: 4294967295, quadMax: 0, written: 0, blocks: 0,
  };
  return { n, q, pack, held, poses, block, limit, copy: new Float32Array(block * POSE_BLOCKS), rng, frame: 0 };
}

/** The queue's poses of the next frame: `kind` says which columns move. */
export function stepPoses(s, kind) {
  if (kind === 'still') return;
  const { q, n } = s;
  const d = (s.frame++ & 1) === 0 ? 0.5 : -0.5;
  for (let i = 0; i < n; i++) {
    q.x[i] += d;
    q.y[i] -= d;
  }
  if (kind === 'turn') {
    const a = s.frame * 0.01;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    q.rotC.fill(c);
    q.rotS.fill(sn);
  }
}

/** Block b's changed quads [quadMin, quadMax] from the held poses into the private copy, as the WebGL batch sends them. */
function copySpan(s, b) {
  const { poses, block } = s;
  const y0 = Math.floor(poses.quadMin / POSE_TEX_TEXELS);
  const rows = Math.floor(poses.quadMax / POSE_TEX_TEXELS) - y0 + 1;
  const from = b * block + y0 * POSE_ROW_FLOATS;
  s.copy.set(s.held.subarray(from, from + rows * POSE_ROW_FLOATS), from);
}

export function runFour(s) {
  keyedPoseDiffWasm(s.pack, s.q, s.n, s.poses, s.limit, true);
  if (s.poses.changed === 0) return 0;
  for (let b = 0; b < 4; b++) copySpan(s, b);
  return s.poses.changed;
}

export function runNamed(s) {
  keyedPoseDiffWasm(s.pack, s.q, s.n, s.poses, s.limit, true);
  if (s.poses.changed === 0) return 0;
  for (let b = 0; b < 4; b++) if ((s.poses.blocks & (1 << b)) !== 0) copySpan(s, b);
  return s.poses.changed;
}

export function runBlocks(s) {
  let changed = 0;
  for (let b = 0; b < 4; b++) {
    poseBlockWasm(s.pack, s.q, b, s.n, s.poses, b < 2);
    if (s.poses.changed === 0) continue;
    changed += s.poses.changed;
    copySpan(s, b);
  }
  return changed;
}

export function runTake(s) {
  keyedPoseTakeWasm(s.pack, s.q, s.n, s.poses, true);
  for (let b = 0; b < 4; b++) copySpan(s, b);
  return s.poses.changed;
}

async function main() {
  const args = parseArgs();
  const n = Number(args.n ?? 595000);
  const variant = String(args.variant ?? 'blocks');
  const run = { four: runFour, named: runNamed, blocks: runBlocks, take: runTake }[variant];
  if (!run) throw new Error(`unknown variant ${variant}`);
  const cases = {};
  for (const name of args.case ? [String(args.case)] : ['move', 'turn', 'still']) {
    const s = await setupPoses({ n });
    run(s);
    // Warmed on this instance's own exports (a second instance's tier-up need not be this one's: N-226), on its first
    // 4000 rows; every kernel the variant calls checked.
    const kernels = { four: ['keyedPoseDiffFlat'], named: ['keyedPoseDiffFlat'], blocks: ['poseBlockTake', 'poseBlockDiff'], take: ['keyedPoseTakeFlat'] }[variant];
    s.n = 4000;
    let tier = '';
    for (const k of kernels) {
      tier = await warmWasm(s.pack[k], () => {
        stepPoses(s, 'turn');
        run(s);
      });
    }
    s.n = n;
    run(s);
    const t = timeIt(`poses ${variant} ${name} (${n} rows)`, () => {
      stepPoses(s, name);
      return run(s);
    }, { iterations: 20, warmup: 5 });
    // The step's own cost (the columns written in JS), timed alone and taken out.
    const step = timeIt(`poses step ${name}`, () => stepPoses(s, name), { iterations: 20, warmup: 5 });
    const ms = 1e3 / t.opsPerSec - 1e3 / step.opsPerSec;
    cases[name] = { ...t, tier, msPerFrame: ms };
    console.log(`  ${variant} ${name}: ${ms.toFixed(3)} ms a frame (the queue's step taken out)`);
  }
  const report = { feature: 'keyed-poses', variant, n, cases };
  if (args.output) writeReport(String(args.output), report);
}

if (isCli(import.meta.url)) await main();

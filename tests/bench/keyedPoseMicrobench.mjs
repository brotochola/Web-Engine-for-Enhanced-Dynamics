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
 *   zany    pose_z_any alone (N-536: whether a row has a z), the scan the frame's poses start with
 *   commit  the frame through the shipped KeyedPoses.commit (batch/keyedPoses.js), its pose copy in a private arena as
 *           Pixi's batch keeps it (copies by memory.copy), the GPU's uploads stubbed; the keyed header's pose word
 *           (E-687, E-688: no row has a z, no row is turned) passed as the case's queue has it, which a commit that
 *           reads none leaves aside
 *
 *   node tests/bench/keyedPoseMicrobench.mjs [--variant four|named|blocks|take|zany|commit] [--n 595000] [--case move|turn|still] [--output path]
 *
 * move: every row's x and y change, none turns (bunnyMark). turn: every row moves and turns (rotC and rotS change too).
 * still: nothing changes. A frame's queue is one of two precomputed ones, copied in (the step, timed alone and taken out).
 */
import {
  GPU_KEYED_POSE_RECORD_WORDS, bindGpuPack, keyedPoseDiffWasm, keyedPoseTakeWasm, poseBlockWasm, poseZAnyWasm,
} from '../../src/render/gpuPackClient.js';
import { GPU_PACK_COLUMNS } from '../../src/wasm/kernelTables.js';
import { KEYED_SCATTER_COST } from '../../src/render/batch/keyedScatter.js';
import { ArenaCopy } from '../../src/render/batch/arenaCopy.js';
import { KeyedPoses } from '../../src/render/batch/keyedPoses.js';
import { POSE_BLOCKS } from '../../src/render/gpuQueueLayout.js';
import { createPrivateArena } from '../../src/render/sharedCopy.js';
import { POSE_ROW_FLOATS, POSE_TEX_TEXELS, poseBlockFloats } from '../../src/render/spriteIndexed.js';
import { isCli, mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';
import { warmWasm } from './wasmKernelHelpers.mjs';

/** The keyed header's pose word (wasmMemoryMap.js PIXI_KEYED_POSE): no row has a z (1), no row is turned (2). */
const POSE_FLAT = 1;
const POSE_UPRIGHT = 2;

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
  // The pose diff's further results (gpuPack.c: the pose out words after the keyed pack's), for KeyedPoses.
  const extra = alloc(Uint32Array, 64);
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
  // Two frames of the queue's moving columns, a step copies one in: x and y half a px apart, rotC and rotS turned 0.01.
  const frames = [0, 1].map((f) => {
    const x = Float32Array.from(q.x.subarray(0, n), (v) => v + 0.5 * f);
    const y = Float32Array.from(q.y.subarray(0, n), (v) => v - 0.5 * f);
    return { x, y, rotC: new Float32Array(n).fill(Math.cos(0.01 * (f + 1))), rotS: new Float32Array(n).fill(Math.sin(0.01 * (f + 1))) };
  });
  return {
    n, q, memory, pack, held, poses, block, limit, copy: new Float32Array(block * POSE_BLOCKS), rng, frame: 0, frames,
    keyed: { posesByte: held.byteOffset, posesBlock: block, poseRecordsByte: records.byteOffset, poseRecordCap: limit },
    extraByte: extra.byteOffset, committer: null,
  };
}

/** The queue's poses of the next frame: `kind` says which columns move. */
export function stepPoses(s, kind) {
  if (kind === 'still') return;
  const { q, n } = s;
  const f = s.frames[s.frame++ & 1];
  q.x.set(f.x);
  q.y.set(f.y);
  if (kind === 'turn') {
    q.rotC.set(f.rotC);
    q.rotS.set(f.rotS);
  }
}

/**
 * The shipped KeyedPoses on the setup's memory (WebGL's path: texture rows), its CPU copy in a private arena as Pixi's
 * batch keeps it, the GPU stubbed. Its commit is passed the keyed header's pose word the case's queue has.
 */
function committer(s) {
  const floats = s.block * POSE_BLOCKS;
  const records = s.limit * GPU_KEYED_POSE_RECORD_WORDS;
  const arena = createPrivateArena(s.memory, (floats + records) * 4 + 4096);
  if (!arena) throw new Error('no private arena (the copy module did not compile)');
  const rows = arena.f32(floats);
  const statics = { make: () => ({}), upload() {}, scatterPoses() {} };
  const counts = { posesKept: 0, posesScattered: 0, posesDense: 0, posesTaken: 0, posesBlocks: 0 };
  const poses = new KeyedPoses({
    block: s.block, heightScaleY: 1, rows, keyed: s.keyed, extraByte: s.extraByte, buffer: s.memory.buffer, statics,
    useWebGpu: false, gpuPack: s.pack, arena, copy: new ArenaCopy(arena), counts,
  });
  poses.makeTexture('bench');
  return { poses, counts };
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

export function runZAny(s) {
  return poseZAnyWasm(s.pack, s.q, s.n) ? 1 : 0;
}

/** The case's frame through KeyedPoses.commit, with the pose word its queue has (no z; no turn but in 'turn'). */
export function runCommit(s) {
  if (s.committer === null) s.committer = committer(s);
  const words = s.kind === 'turn' ? POSE_FLAT : POSE_FLAT | POSE_UPRIGHT;
  return s.committer.poses.commit(s.q, s.n, false, ++s.committed, words) ? 0 : 1;
}

async function main() {
  const args = parseArgs();
  const n = Number(args.n ?? 595000);
  const variant = String(args.variant ?? 'blocks');
  const run = { four: runFour, named: runNamed, blocks: runBlocks, take: runTake, zany: runZAny, commit: runCommit }[variant];
  if (!run) throw new Error(`unknown variant ${variant}`);
  const cases = {};
  for (const name of args.case ? [String(args.case)] : ['move', 'turn', 'still']) {
    const s = await setupPoses({ n });
    s.kind = name;
    s.committed = 0;
    run(s);
    // Warmed on this instance's own exports (a second instance's tier-up need not be this one's: N-226), on its first
    // 4000 rows; every kernel the variant calls checked (commit: its kernels depend on the frame and on the commit's
    // version, so its 3000 frames are not checked).
    const kernels = {
      four: ['keyedPoseDiffFlat'], named: ['keyedPoseDiffFlat'], blocks: ['poseBlockTake', 'poseBlockDiff'],
      take: ['keyedPoseTakeFlat'], zany: ['poseZAny'], commit: [],
    }[variant];
    s.n = 4000;
    const short = () => {
      stepPoses(s, name === 'still' ? 'move' : name);
      run(s);
    };
    let tier = kernels.length === 0 ? 'unchecked' : '';
    for (let i = 0; kernels.length === 0 && i < 3000; i++) short();
    for (const k of kernels) tier = await warmWasm(s.pack[k], short);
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

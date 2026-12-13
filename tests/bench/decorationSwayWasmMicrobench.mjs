#!/usr/bin/env node
/**
 * Kernel (E-76 W22, E-505): the particle worker's decoration sway in WASM (wasm/decorationSway.c's sway_free_f32x4, in
 * src/wasm/engine.wasm, and its double-precision form sway_free, wasm/test/decorationSwayDouble.c) against the JS sway
 * it replaced (tests/reference/decorationSwayJs.mjs), on a real particle worker with Predator's grass.
 *
 *   js          the JS sway on the worker (updateDecorationSwayJs), as update() called it every frame
 *   wasm        ParticleWorker.updateDecorationSway with the double-precision kernel bound (worker._swayWasm, as its
 *               initialize binds the shipped one on the render-queue memory): the column table and one sway_free
 *               call, every sine in the kernel. swayFrameWasm below is the same around a fixed table, for the
 *               parity tests.
 *   wasm-f32x4  the shipped sway: the same call with sway_free_f32x4, what the worker binds: a loop or skew
 *               decoration's sine and its small-angle rotation in float32, four decorations per f32x4.
 *
 * Predator's decorations: 20 000 grass blades spawned through the shipped DecorationPool.spawn (what
 * Decoration.spawn calls) with predatorScene.js's spawnGrass config: SWAY_LOOP_SKEW, amplitude 0.05–0.08,
 * frequency 1–3. The scene's free list is sequential, so the snapshot holds 0, 1, 2, … The blades stand at random
 * points of Predator's 10 000 × 5 000 world (the scene picks random tiles of its grass layer; the texture is left
 * out, sway does not read it) and the view takes the left 51 % of it: 10 200 of 20 000 blades on screen, the emit
 * bench's count, with the on-screen flags in snapshot order as random as the positions. --branches puts the barrio's
 * tree branches in their place: loop decorations (three in ten skew), amplitudes 0.01 to 0.05, frequencies 0.4 to 0.9.
 *
 * The sway reads DecorationComponent columns and the particle worker's snapshot; the kernel needs them in the memory
 * it imports. DecorationComponent is a region of the render-queue memory in the product (E-112). The bench builds
 * one shared memory, gives the worker's init the component block at a region of it (componentDataByte, the product's
 * path) and moves the worker's snapshot after it, so the JS and the kernel read and write the same bytes.
 *
 * One variant per process, through runKernelVariants.mjs, which rejects a variant whose checksum differs.
 * The checksum covers rotC, rotS, sway and swayPhase after each of the first 8 frames. --check runs those frames only
 * and prints the checksum: no warm-up, no timing. js and wasm hash their own state. A float32 variant runs those
 * frames in lock-step with the double kernel: each frame the double kernel sways from its own state and gives the
 * hash, then the variant sways the same frame from the same bytes and compareSwayStates checks it (everything exact
 * but rotC and rotS, which take swayF32Slack), and the run goes on from the double kernel's state. The checksum is
 * the double kernel's (wasm's) when every frame passes, and a string naming the first difference when one does not.
 *
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/decorationSwayWasmMicrobench.mjs --variants wasm,wasm-f32x4 --rounds 5
 *   node tests/bench/decorationSwayWasmMicrobench.mjs --variant wasm [--on-screen 1] [--n 20000] [--branches] [--check] [--output path]
 *
 * --on-screen is the share of the world's width in view (1: every blade on screen).
 */
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';
import { SWAY_ANGLE_PER_MS, SWAY_LOOP } from '../../src/util/decorationSway.js';
import { bindDoubleSway } from '../helpers/doubleKernels.mjs';
import { updateDecorationSwayJs } from '../reference/decorationSwayJs.mjs';
import { bindDecorationSway, SWAY_SLOTS } from '../../src/workers/decorationSwayClient.js';
import { layoutRegions, NULL_GUARD_BYTES } from '../../src/util/wasmMemoryMap.js';
import { poolFreeListTopBytes, poolSlotBytes } from '../../src/util/poolSlotWidth.js';
import { isCli, mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import { initWorker, loadWorker } from './workerHarness.mjs';
import { machineState, warmWasm } from './wasmKernelHelpers.mjs';

/** The float32 sway of the shipped module (wasm/decorationSway.c), by variant name. */
export const SWAY_F32_MODULE = 'decorationSway';
export const SWAY_F32_EXPORTS = Object.freeze({ 'wasm-f32x4': 'sway_free_f32x4' });


/** Away from 0.08 rad by at most this, a float32 angle can take the other side of the JS's small-angle step. */
const SWAY_STEP_COS = 1 - Math.cos(0.08) + (0.08 - Math.sin(0.08));

/**
 * How far a float32 sway may put a decoration's rotC or rotS from the double kernel's: a few float32
 * roundings of the angle (relative to the amplitude) carried through the rotation,
 * 2^-21 · (1 + |amplitude|) · (1 + |baseRotC| + |baseRotS|): 1.2e-6 for Predator's grass.
 */
export function swayF32Slack(amplitude, baseRotC, baseRotS) {
  // A NaN input gives NaN on both sides (or does not enter: a skew decoration ignores its base rotation).
  const mag = (v) => (Number.isNaN(v) ? 0 : Math.abs(v));
  return 2 ** -21 * (1 + mag(amplitude)) * (1 + mag(baseRotC) + mag(baseRotS));
}

/**
 * An infinite or NaN amplitude or base rotation, or a loop decoration's amplitude past 6.6e6 rad (where a
 * float32 rounding of the angle passes pi): the double rotation is then Math.cos / Math.sin of an angle no
 * rounding defines, or infinities whose NaN-ness follows its sign, so nothing holds the variant to it. Not a
 * value a scene sways by; the parity frames reach it with amplitudes of 3e38 and infinite bases.
 */
export function swayF32Free(mode, amplitude, baseRotC, baseRotS) {
  if (!(Math.abs(amplitude) < Infinity && Math.abs(baseRotC) < Infinity && Math.abs(baseRotS) < Infinity)) return true;
  return mode === SWAY_LOOP && Math.abs(amplitude) >= 6.6e6;
}

/** Two values of a float column agree: both NaN (any payload), the same, or within `slack`. */
function close(a, b, slack) {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b);
  return a === b || Math.abs(a - b) <= slack;
}

/**
 * A float32 sway frame against the double kernel's on the same bytes. `views` is the [name, view] list of
 * every array the sway reads or writes (the DecorationComponent columns by their names, the worker's
 * snapshot), all in one buffer; `ref` and `got` are copies of that buffer after each kernel's frame. Every array
 * must be the same (a float as Object.is sees it, any NaN for a NaN) but rotC and rotS, which take swayF32Slack,
 * except a loop decoration whose double angle (sin(baseAngle · frequency + i · 0.1) · amplitude, `baseAngle` the
 * frame's) is within 2^-21 · (1 + |amplitude|) of 0.08 rad: its float32 angle can take the other side of the JS's
 * step there (cos 0.08 against 1), and its rotation takes that step's size too. A decoration whose inputs leave
 * nothing to compare (swayF32Free) may differ in both. Counts the step crossings in stats.stepFlips, the free
 * decorations that differ in stats.free, the largest rotation error as a share of its slack in stats.worst and
 * absolute, for amplitudes up to 1 rad, in stats.worstAbs; returns the first difference, or null.
 */
export function compareSwayStates(views, ref, got, baseAngle, stats = { stepFlips: 0, worst: 0 }) {
  const at = (bytes, name) => {
    const v = views.find(([n]) => n === name)[1];
    return new v.constructor(bytes.buffer, v.byteOffset, v.length);
  };
  const amp = at(ref, 'swayAmplitude');
  const freq = at(ref, 'swayFrequency');
  const bc = at(ref, 'baseRotC');
  const bs = at(ref, 'baseRotS');
  const mode = at(ref, 'sway');
  /** A loop decoration at the small-angle step this frame. */
  const atStep = (i) => {
    if (mode[i] !== SWAY_LOOP) return false;
    const delta = Math.sin(baseAngle * freq[i] + i * 0.1) * amp[i];
    return Math.abs(Math.abs(delta) - 0.08) <= 2 ** -21 * (1 + Math.abs(amp[i]));
  };
  for (const [name, view] of views) {
    const a = new view.constructor(ref.buffer, view.byteOffset, view.length);
    const b = new view.constructor(got.buffer, view.byteOffset, view.length);
    const rot = name === 'rotC' || name === 'rotS';
    for (let i = 0; i < a.length; i++) {
      if (rot) {
        if (swayF32Free(mode[i], amp[i], bc[i], bs[i])) {
          if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) stats.free = (stats.free ?? 0) + 1;
          continue;
        }
        const slack = swayF32Slack(amp[i], bc[i], bs[i]);
        if (!close(a[i], b[i], slack)) {
          const stepSlack = slack + SWAY_STEP_COS * (Math.abs(bc[i]) + Math.abs(bs[i]));
          if (atStep(i) && close(a[i], b[i], stepSlack)) {
            if (name === 'rotC') stats.stepFlips++;
            continue;
          }
          return `${name}[${i}]: double ${a[i]}, variant ${b[i]} (slack ${slack}; mode ${mode[i]}, amplitude ${amp[i]}, base ${bc[i]}, ${bs[i]})`;
        }
        const err = Math.abs(a[i] - b[i]);
        if (err > 0 && err / slack > stats.worst) stats.worst = err / slack;
        if (Math.abs(amp[i]) <= 1 && err > (stats.worstAbs ?? 0)) stats.worstAbs = err;
      } else if (a instanceof Float32Array ? !(Object.is(a[i], b[i]) || (Number.isNaN(a[i]) && Number.isNaN(b[i]))) : a[i] !== b[i]) {
        return `${name}[${i}]: double ${a[i]}, variant ${b[i]}`;
      }
    }
  }
  return null;
}


export { SWAY_SLOTS };
const SLOT = Object.fromEntries(SWAY_SLOTS.map((name, k) => [name, k]));
/** The decorations the kernel lets through its early continues at a time: the list region's length. */
export const SWAY_LIST_CAP = 1024;

const DT = 1000 / 60;
/** predatorScene.js: decoration.maxDecorations, the world. */
const GRASS = 20000;
const WORLD_W = 10000;
const WORLD_H = 5000;
const ON_SCREEN = 10200 / 20000;
const CHECK_FRAMES = 8;
/** The scene clock at the first frame (the Predator fixture's 12 s warm-up). */
const START_MS = 12000;

/**
 * A real particle worker whose snapshot lives in one shared memory with DecorationComponent, Predator's grass (or
 * the barrio's branches) spawned and the double kernel bound. `slotBytes` 4 lays the snapshot and the chunk list out
 * as u32 and binds the u32 sway (E-129). `listCounters` gives the pool's list header room for E-179c's change counts,
 * as a scene's has (without them nothing skips).
 * @param {{ n?: number, listCap?: number, onScreen?: number, seed?: number, slotBytes?: number, listCounters?: boolean, branches?: boolean }} [opts]
 */
export async function setupSwayKernel(opts = {}) {
  const n = opts.n ?? GRASS;
  const listCap = opts.listCap ?? SWAY_LIST_CAP;
  // The pool's own width (E-129: 4 past 65 535 decorations), or 4 for a 16-bit pool to run the u32 sway on.
  const slotBytes = opts.slotBytes ?? poolSlotBytes(n);
  const layout = layoutRegions([
    { name: 'guard', bytes: NULL_GUARD_BYTES },
    { name: 'decorations', bytes: DecorationComponent.getBufferSize(n) },
    { name: 'snapshot', bytes: n * slotBytes },
    { name: 'list', bytes: listCap * slotBytes },
    // The parent column as entityIdWidth 32 lays it out, for the parity test.
    { name: 'parent32', bytes: n * 4 },
    { name: 'table', bytes: SWAY_SLOTS.length * 4 },
  ].map((r) => ({ ...r, owner: 'particle' })));
  const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
  const buffer = memory.buffer;
  const R = layout.regions;

  const worker = await loadWorker('particleWorker.js', 'particleWorker');
  await initWorker(worker, {
    config: { decoration: { maxDecorations: n } },
    globalEntityCount: 16,
    buffers: {
      componentData: { DecorationComponent: buffer },
      componentDataByte: { DecorationComponent: R.decorations.byte },
    },
    extra: {
      maxDecorations: n,
      decorationFreeList: new SharedArrayBuffer(n * poolSlotBytes(n)),
      decorationFreeListTop: new SharedArrayBuffer(poolFreeListTopBytes(n)),
      activeDecorationsData: new SharedArrayBuffer((1 + n) * poolSlotBytes(n)),
      activeDecorationsLock: new SharedArrayBuffer(opts.listCounters ? 64 : 4),
    },
  });
  if (DecorationComponent.rotC.buffer !== buffer) throw new Error('DecorationComponent is not in the kernel memory');

  // The worker's snapshot, moved into the memory.
  const SnapshotArray = slotBytes === 4 ? Uint32Array : worker._activeDecorationSnapshot.constructor;
  const snapshot = new SnapshotArray(buffer, R.snapshot.byte, n);
  snapshot.set(worker._activeDecorationSnapshot);
  worker._activeDecorationSnapshot = snapshot;

  // Predator's grass (predatorScene.js spawnGrass), from the scene's sequential free list; or the barrio's branches.
  resetFreeList(DecorationPool.freeListTop, DecorationPool.freeList, n, 1);
  const rng = mulberry32(opts.seed ?? 0x9a55);
  for (let s = 0; s < n; s++) {
    const x = rng() * WORLD_W;
    const y = rng() * WORLD_H;
    if (opts.branches) {
      const i = DecorationPool.spawn({
        x,
        y,
        anchorX: 0.5,
        anchorY: 1.0,
        sway: true,
        swaySkew: rng() < 0.3,
        swayAmplitude: 0.01 + rng() * 0.04,
        swayFrequency: 0.4 + rng() * 0.5,
      });
      if (i < 0) throw new Error('the decoration pool filled up');
      continue;
    }
    const scale = 0.2 + rng() * 0.1;
    rng(); // the grass texture
    const i = DecorationPool.spawn({
      x,
      y,
      scaleX: scale,
      scaleY: scale,
      alpha: 0.7 + rng() * 0.3,
      anchorX: 0.5,
      anchorY: 1.0,
      sway: true,
      swaySkew: true,
      swayAmplitude: 0.05 + rng() * 0.03,
      swayFrequency: 1 + rng() * 2,
    });
    if (i < 0) throw new Error('the decoration pool filled up');
  }
  // What updateDecorationScreenVisibility leaves for a view over the left part of the world.
  const D = DecorationComponent;
  const viewRight = WORLD_W * (opts.onScreen ?? ON_SCREEN);
  let onScreen = 0;
  for (let i = 0; i < n; i++) {
    const on = D.x[i] < viewRight ? 1 : 0;
    D.isItOnScreen[i] = on;
    onScreen += on;
  }
  worker.refreshActiveDecorationSnapshot();
  if (worker._activeDecorationSnapshotCount !== n) throw new Error(`the snapshot holds ${worker._activeDecorationSnapshotCount} of ${n}`);
  worker.accumulatedTime = START_MS;

  const b = await bindSwayKernel(memory, R, worker, listCap, { slotBytes });
  return { worker, memory, buffer, layout, regions: R, b, n, onScreen, slotBytes };
}

/**
 * Load the kernel onto `memory` through the client, on a layout of the bench's regions, and write its table.
 * `f32`: the sway the engine ships; off by default here, the double one (doubleKernels.mjs). `slotBytes` 4: the
 * u32 sway on a u32 snapshot and list (E-129).
 */
export async function bindSwayKernel(memory, regions, worker, listCap = SWAY_LIST_CAP, { f32 = false, slotBytes = 2 } = {}) {
  if (!(listCap >= 1 && listCap * slotBytes <= regions.list.bytes)) throw new Error(`sway: a list of ${listCap} does not fit its region`);
  const layout = {
    decorations: worker.maxDecorations,
    listCap,
    listByte: regions.list.byte,
    tableByte: regions.table.byte,
    // The client binds the sway of this width (the _u32 one for 4).
    slotBytes,
  };
  const b = f32 ? await bindDecorationSway(memory, layout) : await bindDoubleSway(memory, layout);
  writeSwayTable(b, worker);
  return b;
}

/** The table from DecorationComponent's and the worker's views, which must all be in the memory. */
export function writeSwayTable(b, worker) {
  const D = DecorationComponent;
  const t = b.table;
  const at = (slot, view) => {
    if (!view || view.buffer !== b.buffer) throw new Error(`sway: ${slot} is not in the kernel memory`);
    t[SLOT[slot]] = view.byteOffset;
  };
  at('snapshot', worker._activeDecorationSnapshot);
  at('active', D.active);
  at('parent', D.parentEntityIndex);
  t[SLOT.parentWide] = D.parentEntityIndex.BYTES_PER_ELEMENT === 4 ? 1 : 0;
  t[SLOT.noParent] = worker._noParent;
  at('onScreen', D.isItOnScreen);
  at('sway', D.sway);
  at('amplitude', D.swayAmplitude);
  at('frequency', D.swayFrequency);
  at('phase', D.swayPhase);
  at('rotC', D.rotC);
  at('rotS', D.rotS);
  at('baseRotC', D.baseRotC);
  at('baseRotS', D.baseRotS);
  t[SLOT.list] = b.listByte;
  t[SLOT.listCap] = b.listCap;
}

/**
 * ParticleWorker.updateDecorationSway's kernel call over the whole snapshot, around the table writeSwayTable wrote.
 * Returns what the kernel returns (0), or -1 when it was not called.
 */
export function swayFrameWasm(b, worker, deltaTime = 0) {
  if (!worker.maxDecorations || worker.maxDecorations === 0 || !DecorationComponent.active) return -1;
  const activeCount = worker._activeDecorationSnapshotCount;
  if (activeCount === 0) return -1;
  return b.free(b.tableByte, activeCount, deltaTime, worker.accumulatedTime * SWAY_ANGLE_PER_MS);
}

function hashBytes(h, view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619) >>> 0;
  return h;
}

/** FNV-1a over what a sway frame writes: the rotations and the impulse state. */
export function hashSwayState(h) {
  const D = DecorationComponent;
  for (const view of [D.rotC, D.rotS, D.sway, D.swayPhase]) h = hashBytes(h, view);
  return h;
}

/** Every array the sway reads or writes, by name: the DecorationComponent columns and the worker's snapshot. */
export function swayStateViews(worker) {
  const D = DecorationComponent;
  const out = Object.keys(D.ARRAY_SCHEMA).map((name) => [name, D[name]]);
  out.push(['snapshot', worker._activeDecorationSnapshot]);
  return out;
}

async function main() {
  const args = parseArgs();
  const variant = String(args.variant || 'js');
  if (!['js', 'wasm', ...Object.keys(SWAY_F32_EXPORTS)].includes(variant)) throw new Error(`unknown variant ${variant}`);
  const f32 = variant in SWAY_F32_EXPORTS;
  const s = await setupSwayKernel({
    n: Number(args.n ?? GRASS),
    onScreen: Number(args['on-screen'] ?? ON_SCREEN),
    branches: Boolean(args.branches),
  });
  const { worker, b } = s;
  // js: the JS sway; else the worker's path with the kernel bound.
  worker._swayWasm = variant === 'js' ? null : b;
  const double = b.free;
  // wasm-f32x4: the function the worker binds.
  const kernel = f32 ? (await bindSwayKernel(s.memory, s.regions, worker, b.listCap, { f32: true })).free : double;
  b.free = kernel;
  const sway = variant === 'js' ? () => updateDecorationSwayJs(worker, DT) : () => worker.updateDecorationSway(DT);
  const frame = () => {
    worker.accumulatedTime += DT;
    sway();
  };
  const bytes = new Uint8Array(s.buffer, 0, s.layout.bytes);
  const views = swayStateViews(worker);
  const flips = { stepFlips: 0, worst: 0 };
  let violation = null;

  let checksum = 2166136261;
  for (let f = 0; f < CHECK_FRAMES; f++) {
    if (!f32) {
      frame();
      checksum = hashSwayState(checksum);
      continue;
    }
    // The double kernel from its own state, then the variant from the same bytes; on from the former.
    worker.accumulatedTime += DT;
    const before = bytes.slice();
    b.free = double;
    sway();
    checksum = hashSwayState(checksum);
    const ref = bytes.slice();
    bytes.set(before);
    b.free = kernel;
    sway();
    const bad = compareSwayStates(views, ref, bytes.slice(), worker.accumulatedTime * SWAY_ANGLE_PER_MS, flips);
    if (bad && !violation) violation = `tolerance: frame ${f}: ${bad}`;
    bytes.set(ref);
  }
  b.free = kernel;
  if (violation) checksum = violation;
  const line = `checksum ${checksum} (${CHECK_FRAMES} frames, ${s.n} decorations, ${s.onScreen} on screen)`;
  if (args.check) {
    console.log(line);
    return;
  }

  // Normal compiles, not OSR: short calls over the first 64 decorations of the snapshot.
  const count = worker._activeDecorationSnapshotCount;
  const short = () => {
    worker._activeDecorationSnapshotCount = 64;
    frame();
  };
  let tier = null;
  if (variant !== 'js') tier = await warmWasm(b.free, short);
  else warmNormalCompile(short);
  worker._activeDecorationSnapshotCount = count;
  const cases = {
    sway: timeIt(`decoration sway ${variant} (${s.n} decorations, ${s.onScreen} on screen)`, frame, { iterations: 50, warmup: 20 }),
  };
  const report = {
    feature: 'decoration-sway-wasm',
    variant,
    functions: variant === 'js'
      ? ['updateDecorationSwayJs']
      : ['ParticleWorker.updateDecorationSway', `${SWAY_F32_MODULE}.${f32 ? SWAY_F32_EXPORTS[variant] : 'sway_free'}`],
    branches: Boolean(args.branches),
    n: s.n,
    onScreen: s.onScreen,
    listCap: b.listCap,
    checksum,
    // Float32 variants: decorations on the other side of the 0.08 rad step, and the largest rotation error
    // as a share of its slack, over the checksum frames.
    flips: f32 ? flips : null,
    wasmTier: tier,
    machine: machineState(),
    cases,
  };
  if (violation) console.error(violation);
  if (args.output) writeReport(String(args.output), report);
  else console.log(`${line}${tier ? ` tier ${tier}` : ''} sway ${cases.sway.opsPerSec.toFixed(1)} ops/s`);
}

if (isCli(import.meta.url)) await main();

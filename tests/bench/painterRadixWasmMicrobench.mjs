#!/usr/bin/env node
/**
 * Kernel (E-76 W10, N-740): the painter's order of one frame, as packSpriteLayer asks for it: orderPainterSlotsWasm
 * (src/render/painterRadixClient.js) on wasm/painterRadix.c, against the JS orderPainterSlots
 * (tests/reference/painterJs.mjs). The float32 sort key columns live in one shared WebAssembly.Memory (as in the
 * render-queue memory, where pre-render writes them); the JS keeps its createPainterState arrays, the kernel its state
 * in the memory.
 *
 * Cases, one op each: a frame's order, the frames in turn. What changes from a frame to the next:
 *   predator-joins   a row more, then a row less: every row is sorted
 *   predator-moves   the walkers' keys (about 8 200 rows): the camera still, Predator's people walking
 *   predator-one     one row's key
 *   predator-still   nothing
 *   stress-moves     every tenth row's key (about 29 000): painterMoveStressScene, whose rows swing 24 px on
 *                    sin(phase + 0.35 a frame), here a period of 18 frames (0.349 a frame) so the frames repeat
 *   stress-still     nothing: painterSortStressScene's steady state
 *   roam             nearly every key, as many rows as before: the camera moves along a world of sprites on 1 080 foot
 *                    lines, each slot three sprites further on; about 90 rows share each line
 * Keys are spriteYSortKey(foot y, 128) as pre-render writes them. predator-*: the first 13 000 active entities of the
 * Predator fixture in slot order, a glow row after each light, left out of the list of rows as the main queue's glow
 * split leaves them. The fixture is one frame, so the motion is a model: the Person classes (Civilian and MySoldier,
 * entity types 5 and 11) walk a periodic path of 16 frames, 2 to 6 px from their pose, 0.8 to 2.4 px a frame; the rest
 * stands still. stress-*: 300 000 rows in 400 columns, rows 22 px apart, five scales of the 14 px ball anchored at its
 * centre. roam: 100 000 rows. stress-* and roam have no glow rows: pre-render's pack lists every row for the painter.
 *
 * Variants, one per process (runKernelVariants.mjs rejects a variant whose checksum differs from base's):
 *   base       the JS
 *   shipped    what the workers bind (PAINTER_VARIANT), from engine.wasm
 *   scalar, kv8, kv11, adaptive, simd, inplace, simd_inplace   the kernel's variants (wasm/test/painterRadixVariants.c)
 * The checksum: each case from a fresh state, its frames once round and one more, the order after each. JS warms with
 * warmNormalCompile, WASM with warmWasm, both through short calls on the first 64 rows of each case. --check prints the
 * checksum and exits.
 *
 *   node tests/bench/runKernelVariants.mjs --script tests/bench/painterRadixWasmMicrobench.mjs --variants base,scalar,kv8,kv11,adaptive,simd,inplace,simd_inplace --rounds 5
 *   node tests/bench/painterRadixWasmMicrobench.mjs --variant shipped [--check] [--cases a,b] [--stress-rows N] [--output path]
 *   node tests/bench/chromeKernel.mjs --module /tests/bench/painterRadixWasmMicrobench.mjs [--args '{"rounds":7}']
 *
 * In Chrome (`run(args)`, browser-safe) every variant runs in one page, alternating rounds, each sample at
 * least `minMs` (default 20); args: variants, cases, rounds, minMs, stressRows.
 */
import { spriteYSortKey } from '../../src/util/sortIndexByKey.js';
import { layoutRegions, NULL_GUARD_BYTES, painterStateLayout, painterStateRegions } from '../../src/util/wasmMemoryMap.js';
import { mulberry32 } from './benchMath.js';
import {
  PAINTER_VARIANT, loadPainterRadix, orderPainterSlotsWasm, painterRadixVariant as shippedShape, wasmPainterState,
} from '../../src/render/painterRadixClient.js';
import { VARIANTS, loadPainterVariants, painterRadixVariant } from '../reference/painterVariants.mjs';
import { createPainterState, orderPainterSlots } from '../reference/painterJs.mjs';

export const SEED = 0x9a1e7;
export const PREDATOR_ROWS = 13000;
export const STRESS_ROWS = 300000;
const PREDATOR_FRAMES = 16;
const MOVE_FRAMES = 18;
const ROAM_ROWS = 100000;
const ROAM_FRAMES = 16;
const WARM_ROWS = 64;
const WARM_CAP = 1024;
/** The memory's largest size, as the engine's modules import it. */
const ENGINE_PAGES = 32768;
export const CASES = ['predator-joins', 'predator-moves', 'predator-one', 'predator-still', 'stress-moves', 'stress-still', 'roam'];
export const SIDES = ['base', 'shipped', ...VARIANTS];
/** Civilian and MySoldier in the Predator fixture (Scene registers each Person class after its parents). */
const PREDATOR_MOVERS = new Set([5, 11]);

/** The Predator fixture's bytes as tests/bench/predatorFixture.mjs writes them: u32 header length, JSON, arrays. */
export function parsePredatorFixture(bytes) {
  // A plain view, whose slice copies (a Node Buffer's slice is a view on the whole file).
  const u8 = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const headerLen = dv.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + headerLen)).replace(/\0+$/, ''));
  const types = { Float32Array, Uint8Array, Uint16Array, Uint32Array, Int32Array };
  const arrays = {};
  for (const a of header.arrays) {
    const T = types[a.type];
    const start = 4 + headerLen + a.offset;
    arrays[a.name] = new T(u8.slice(start, start + a.length * T.BYTES_PER_ELEMENT).buffer);
  }
  const { arrays: _layout, ...meta } = header;
  return { meta, arrays };
}

/**
 * Predator's queue: rows, the slot list without the glow rows, and each frame's keys (Float32Array per frame).
 */
export function predatorQueue(fx, spriteRows, frames, seed) {
  const { y, active, lightActive, entityType } = fx.arrays;
  const entity = [];
  const glow = [];
  let sprites = 0;
  for (let i = 0; i < fx.meta.n && sprites < spriteRows; i++) {
    if (!active[i]) continue;
    entity.push(i);
    glow.push(false);
    sprites++;
    if (lightActive[i]) {
      entity.push(i);
      glow.push(true);
    }
  }
  const rows = entity.length;
  const idxE = [];
  for (let r = 0; r < rows; r++) if (!glow[r]) idxE.push(r);
  const rng = mulberry32(seed);
  const amp = new Float64Array(fx.meta.n);
  const phase = new Float64Array(fx.meta.n);
  for (const e of entity) {
    if (!PREDATOR_MOVERS.has(entityType[e]) || amp[e]) continue;
    amp[e] = 2 + 4 * rng();
    phase[e] = 2 * Math.PI * rng();
  }
  const keys = [];
  for (let f = 0; f < frames; f++) {
    const k = new Float32Array(rows);
    for (let r = 0; r < rows; r++) {
      const e = entity[r];
      k[r] = spriteYSortKey(y[e] + amp[e] * Math.sin((2 * Math.PI * f) / frames + phase[e]), 128);
    }
    keys.push(k);
  }
  return { rows, idxE: Uint32Array.from(idxE), keys };
}

/** painterSortStressScene's / painterMoveStressScene's grid: the foot of a centre-anchored 14 px ball. */
const gridFoot = (i, y) => y + 0.5 * 14 * (0.75 + (i % 5) * 0.06);
const gridY = (i) => 40 + Math.floor(i / 400) * 22;

export function stressKeys(rows) {
  const k = new Float32Array(rows);
  for (let i = 0; i < rows; i++) k[i] = spriteYSortKey(gridFoot(i, gridY(i)), 128);
  return k;
}

/** painterMoveStressScene: every tenth row swings 24 px, phase (index % 17) * 0.4, one period of `frames`. */
export function moveKeys(rows, frames) {
  const keys = [];
  for (let f = 0; f < frames; f++) {
    const k = new Float32Array(rows);
    const t = (2 * Math.PI * f) / frames;
    for (let i = 0; i < rows; i++) {
      const y = i % 10 === 0 ? gridY(i) + Math.sin((i % 17) * 0.4 + t) * 24 : gridY(i);
      k[i] = spriteYSortKey(gridFoot(i, y), 128);
    }
    keys.push(k);
  }
  return keys;
}

/** The camera moves along a world of sprites on 1 080 foot lines: each frame's queue starts three sprites further on. */
export function roamKeys(rows, frames, seed) {
  const rng = mulberry32(seed);
  const world = Float32Array.from({ length: rows + 3 * frames }, () => spriteYSortKey(1080 * rng(), 128));
  return Array.from({ length: frames }, (_, f) => world.slice(3 * f, 3 * f + rows));
}

/** A painter state (either side's) as createPainterState leaves it: every array 0, cold. */
function resetState(st) {
  for (const value of Object.values(st)) if (ArrayBuffer.isView(value)) value.fill(0);
  st.ready = false;
  st.n = 0;
  st.gen = 0;
  st.frame = 0;
}

function fnv(h, v) {
  return Math.imul(h ^ (v >>> 0), 16777619) >>> 0;
}

function hashOrder(h, order, n) {
  for (let i = 0; i < n; i++) h = Math.imul(h ^ order[i], 16777619) >>> 0;
  return h;
}

/**
 * Every case's data in one memory, both sides' states, and the kernel. `side(name)` gives each case's
 * prepare (a fresh state, on its first frame), op (the next frame's order), short (the same on 64 rows, the
 * warm-up call), checksum and the exports it times.
 */
export async function setupPainterBench({ fixtureBytes, stressRows = STRESS_ROWS, predatorRows = PREDATOR_ROWS, cases = CASES, url } = {}) {
  for (const c of cases) if (!CASES.includes(c)) throw new Error(`painterRadix bench: no case ${c}`);
  const fx = parsePredatorFixture(fixtureBytes);
  const pred = predatorQueue(fx, predatorRows, PREDATOR_FRAMES, SEED);
  const first = pred.keys[0];
  // One row, in the middle of the list, a foot line lower.
  const one = first.slice();
  one[pred.idxE[pred.idxE.length >> 1]] += 128;
  const wants = (prefix) => cases.some((c) => c.startsWith(prefix));
  const stress = wants('stress') ? stressKeys(stressRows) : null;
  const move = cases.includes('stress-moves') ? moveKeys(stressRows, MOVE_FRAMES) : [];
  const roam = wants('roam') ? roamKeys(ROAM_ROWS, ROAM_FRAMES, SEED) : [];
  const everyRow = (rows) => Uint32Array.from({ length: rows }, (_, i) => i);

  /** Per case: the queue's rows, the list of them the pack hands over (null: none, every row), each frame's keys, and how
   * many rows the frame leaves out at the end. */
  const spec = {
    'predator-joins': { rows: pred.rows, list: pred.idxE, frames: pred.keys, out: (f) => f % 2 },
    'predator-moves': { rows: pred.rows, list: pred.idxE, frames: pred.keys },
    'predator-one': { rows: pred.rows, list: pred.idxE, frames: [first, one] },
    'predator-still': { rows: pred.rows, list: pred.idxE, frames: [first] },
    'stress-moves': { rows: stressRows, list: everyRow(stressRows), frames: move },
    'stress-still': { rows: stressRows, list: everyRow(stressRows), frames: [stress] },
    roam: { rows: ROAM_ROWS, list: everyRow(ROAM_ROWS), frames: roam },
  };
  const regions = [{ name: 'guard', owner: 'nobody: offset 0 is null', bytes: NULL_GUARD_BYTES }];
  for (const c of cases) {
    const s = spec[c];
    regions.push({ name: `${c}.keys`, owner: 'pre-render writes the sort keys', bytes: s.frames.length * s.rows * 4 });
    regions.push({ name: `${c}.list`, owner: 'the type-filtered slot list', bytes: Math.max(4, (s.list ? s.list.length : 0) * 4) });
    regions.push(...painterStateRegions(`${c}.`, s.rows, 'the case\'s kernel state'));
  }
  regions.push(...painterStateRegions('warm.', WARM_CAP, 'the warm-up calls\' kernel state'));
  const layout = layoutRegions(regions);
  const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: ENGINE_PAGES, shared: true });
  const buffer = memory.buffer;
  const R = layout.regions;
  // Every variant: the test module (N-303 CR-11), unless the caller names one; what ships, from engine.wasm.
  const kernel = await loadPainterVariants(memory, url);
  const shipped = shippedShape(await loadPainterRadix(memory), PAINTER_VARIANT, buffer);

  const data = {};
  for (const c of cases) {
    const s = spec[c];
    const keyViews = s.frames.map((k, f) => {
      const v = new Uint32Array(buffer, R[`${c}.keys`].byte + f * s.rows * 4, s.rows);
      v.set(new Uint32Array(k.buffer, k.byteOffset, s.rows));
      return v;
    });
    let list = null;
    if (s.list) {
      list = new Uint32Array(buffer, R[`${c}.list`].byte, s.list.length);
      list.set(s.list);
      for (let i = 0; i < WARM_ROWS; i++) if (s.list[i] >= WARM_CAP) throw new Error(`${c}: warm slot ${s.list[i]}`);
    }
    data[c] = {
      frames: s.frames.length,
      rows: s.rows,
      listed: s.list !== null,
      keyViews,
      counts: s.frames.map((_, f) => (s.list ? s.list.length : s.rows) - (s.out ? s.out(f) : 0)),
      list,
      listJs: s.list,
      // Shared by every WASM variant, and the JS's own.
      wasmState: wasmPainterState(buffer, painterStateLayout(R, `${c}.`, s.rows)),
      jsState: null,
    };
  }
  const warmWasmState = wasmPainterState(buffer, painterStateLayout(R, 'warm.', WARM_CAP));
  const warmJsState = createPainterState(WARM_CAP);

  /** A case on one side: `order(state, list, rows, keys)` is the side's function, `v` its kernel (null: the JS). */
  function makeCase(d, order, v) {
    const st = v ? d.wasmState : (d.jsState ??= createPainterState(d.rows));
    const warm = v ? warmWasmState : warmJsState;
    const list = v ? d.list : d.listJs;
    const last = d.frames - 1;
    const { keyViews, counts } = d;
    let f = 0;
    let w = 0;
    return {
      frame: () => f,
      state: () => st,
      prepare() {
        resetState(st);
        st.kernel = v;
        f = 0;
        order(st, list, counts[0], keyViews[0]);
      },
      op() {
        f = f === last ? 0 : f + 1;
        return order(st, list, counts[f], keyViews[f]);
      },
      warmPrepare() {
        resetState(warm);
        warm.kernel = v;
        w = 0;
      },
      // Another number of rows now and then, so that both of the kernel's functions are called whatever the case does.
      short() {
        w = w >= last ? 0 : w + 1;
        order(warm, list, WARM_ROWS, keyViews[w]);
        order(warm, list, WARM_ROWS, keyViews[w]);
        order(warm, list, WARM_ROWS - 1, keyViews[w]);
      },
      fns: v ? [v.order, v.reinsert] : [],
    };
  }

  /** One side's cases. */
  function side(name) {
    if (!SIDES.includes(name)) throw new Error(`painterRadix bench: no variant ${name}`);
    const v = name === 'base' ? null : name === 'shipped' ? shipped : painterRadixVariant(kernel, name, buffer);
    const out = {};
    for (const c of cases) {
      const d = data[c];
      const k = makeCase(d, v ? orderPainterSlotsWasm : orderPainterSlots, v);
      /** From a fresh state, the case's frames once round and one more: the order after each. */
      k.checksum = () => {
        k.prepare();
        let h = hashOrder(2166136261, k.state().order, d.counts[0]);
        for (let i = 0; i <= d.frames; i++) h = hashOrder(h, k.op(), d.counts[k.frame()]);
        k.prepare();
        return h;
      };
      out[c] = k;
    }
    return out;
  }

  const regimes = {};
  for (const c of cases) {
    const d = data[c];
    // The rows whose key a frame changes, over the case's frames.
    let changed = 0;
    for (let f = 0; f < d.frames; f++) {
      const a = d.keyViews[f];
      const b = d.keyViews[f === 0 ? d.frames - 1 : f - 1];
      for (let i = 0; i < d.rows; i++) if (a[i] !== b[i]) changed++;
    }
    regimes[c] = { rows: d.rows, drawn: d.counts[0], listed: d.listed, frames: d.frames, changedRows: Math.round(changed / d.frames) };
  }
  return { cases, regimes, side, memoryPages: layout.pages };
}

/** Every case's checksum into one. */
function combinedChecksum(sideCases, cases) {
  let h = 2166136261;
  for (const c of cases) h = fnv(h, sideCases[c].checksum());
  return h;
}

// ---- Chrome: every variant in one page, alternating ----

function timeOps(op, iterations) {
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) op();
  return (iterations / (performance.now() - t0)) * 1000;
}

function calibrate(op, minMs) {
  let n = 1;
  for (;;) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) op();
    const ms = performance.now() - t0;
    if (ms >= minMs) return n;
    n = Math.max(n + 1, Math.ceil((n * minMs * 1.2) / Math.max(ms, 0.01)));
  }
}

function medianOf(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** chromeKernel.mjs entry. */
export async function run(args = {}) {
  const fixtureBytes = new Uint8Array(await (await fetch(new URL('../fixtures/predator-frame.bin', import.meta.url))).arrayBuffer());
  const cases = args.cases || CASES;
  const sides = args.variants || SIDES;
  const rounds = Number(args.rounds ?? 7);
  const minMs = Number(args.minMs ?? 20);
  const bench = await setupPainterBench({ fixtureBytes, stressRows: Number(args.stressRows ?? STRESS_ROWS), cases });
  const all = Object.fromEntries(sides.map((s) => [s, bench.side(s)]));
  const checksums = Object.fromEntries(sides.map((s) => [s, combinedChecksum(all[s], cases)]));
  const base = sides[0];
  for (const s of sides) {
    for (const c of cases) {
      all[s][c].warmPrepare();
      for (let i = 0; i < 3000; i++) all[s][c].short();
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  const iterations = {};
  for (const s of sides) {
    iterations[s] = {};
    for (const c of cases) {
      all[s][c].prepare();
      iterations[s][c] = calibrate(all[s][c].op, minMs);
    }
  }
  const samples = Object.fromEntries(cases.map((c) => [c, Object.fromEntries(sides.map((s) => [s, []]))]));
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? sides : [...sides].reverse();
    for (const s of order) for (const c of cases) samples[c][s].push(timeOps(all[s][c].op, iterations[s][c]));
  }
  const result = {};
  for (const c of cases) {
    result[c] = {};
    const baseMed = medianOf(samples[c][base]);
    for (const s of sides) {
      const med = medianOf(samples[c][s]);
      let wins = 0;
      for (let r = 0; r < rounds; r++) if (samples[c][s][r] > samples[c][base][r]) wins++;
      result[c][s] = {
        opsPerSec: med,
        deltaPct: ((med - baseMed) / baseMed) * 100,
        pairedWins: s === base ? null : wins,
        samples: samples[c][s],
      };
    }
  }
  return {
    feature: 'painter-radix-wasm',
    seed: SEED,
    rounds,
    minMs,
    regimes: bench.regimes,
    checksums,
    checksumsOk: sides.every((s) => checksums[s] === checksums[base]),
    cases: result,
  };
}

// ---- Node: one variant per process ----

if (typeof process !== 'undefined' && process.versions?.node) {
  const { isCli, parseArgs, timeIt, warmNormalCompile, writeReport } = await import('./microbenchHelpers.mjs');
  if (isCli(import.meta.url)) {
    const fs = await import('node:fs');
    const { PREDATOR_FIXTURE_PATH } = await import('./predatorFixture.mjs');
    const { machineState, TIMING_MARKER, warmWasm } = await import('./wasmKernelHelpers.mjs');
    const args = parseArgs();
    const variant = String(args.variant || 'base');
    const cases = args.cases ? String(args.cases).split(',').map((s) => s.trim()).filter(Boolean) : CASES;
    const stressRows = Number(args['stress-rows'] ?? STRESS_ROWS);
    if (!fs.existsSync(PREDATOR_FIXTURE_PATH)) throw new Error('missing tests/fixtures/predator-frame.bin (run capturePredatorFixture.mjs)');
    const bench = await setupPainterBench({ fixtureBytes: fs.readFileSync(PREDATOR_FIXTURE_PATH), stressRows, cases });
    const side = bench.side(variant);
    const checksum = combinedChecksum(side, cases);
    if (args.check) {
      console.log(`checksum ${checksum} variant ${variant} cases ${cases.join(',')} stress rows ${stressRows}`);
      for (const c of cases) console.log(`  ${c}: ${JSON.stringify(bench.regimes[c])}`);
    } else {
      // Normal compiles, not OSR: short calls on each case's first 64 rows.
      const tiers = {};
      for (const c of cases) {
        side[c].warmPrepare();
        if (variant === 'base') warmNormalCompile(side[c].short);
        else tiers[c] = (await Promise.all(side[c].fns.map((fn) => warmWasm(fn, side[c].short)))).join(' ');
      }
      console.log(TIMING_MARKER);
      const out = {};
      for (const c of cases) {
        side[c].prepare();
        const heavy = bench.regimes[c].rows > 50000;
        out[c] = timeIt(`painter ${variant} ${c} (${bench.regimes[c].rows} rows)`, side[c].op, { warmup: heavy ? 3 : 20 });
      }
      const report = {
        feature: 'painter-radix-wasm',
        variant,
        functions: ['orderPainterSlots', 'orderPainterSlotsWasm', 'painterRadix.painter_order_*', 'painterRadix.reinsert_*'],
        n: stressRows,
        seed: SEED,
        checksum,
        regimes: bench.regimes,
        wasmTier: variant === 'base' ? null : tiers,
        machine: machineState(),
        cases: out,
      };
      if (args.output) writeReport(String(args.output), report);
      else console.log(`checksum ${checksum} variant ${variant}`);
    }
  }
}

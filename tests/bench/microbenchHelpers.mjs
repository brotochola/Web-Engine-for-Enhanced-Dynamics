// Shared helpers for L1 isolated microbenches (Node, no workers).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { KERNEL_SAMPLE_MS } from './benchmarkDefaults.mjs';

const TIMEIT_MAX_ITERATIONS = 50_000_000;

/**
 * True when this module is the script node was started with. Compares resolved
 * paths, not hrefs: on Windows argv[1] and import.meta.url differ in slashes
 * and drive-letter case.
 */
export function isCli(importMetaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  const norm = (p) => {
    const abs = path.resolve(p);
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
  };
  return norm(fileURLToPath(importMetaUrl)) === norm(entry);
}

/** FNV-1a over the first `n` integers of an array (ids, orders, u32 bits). */
export function checksumInts(arr, n = arr.length) {
  let h = 2166136261;
  for (let i = 0; i < n; i++) h = Math.imul(h ^ (arr[i] >>> 0), 16777619) >>> 0;
  return h >>> 0;
}

/** FNV-1a over float32 bit patterns: exact, so a reordering or rounding change shows. */
const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
export function checksumFloats(arr, n = arr.length) {
  let h = 2166136261;
  for (let i = 0; i < n; i++) {
    _f32[0] = arr[i];
    h = Math.imul(h ^ _u32[0], 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * What --only or --scenes names (a comma list, or an array), or everything without it. A name nobody has is an error: a
 * run of nothing reads as a good one.
 * @template T
 * @param {T[]} items
 * @param {string | string[] | null | undefined | true} only
 * @param {(item: T) => string} [nameOf]
 * @returns {T[]}
 */
export function pickNamed(items, only, nameOf = String) {
  if (!only || only.length === 0) return items;
  const names = (Array.isArray(only) ? only : String(only).split(',')).map((name) => name.trim()).filter(Boolean);
  const nobody = names.filter((name) => !items.some((item) => nameOf(item) === name));
  if (nobody.length) throw new Error(`nothing here is named ${nobody.join(', ')}`);
  return items.filter((item) => names.includes(nameOf(item)));
}

/** Deterministic PRNG so before/after runs see identical scenarios. */
export { mulberry32 } from './benchMath.js';

/**
 * Call `short` many times before timing a function that runs a long loop per
 * call (review N-28). A handful of long calls leave V8 with only OSR code for
 * it, which a game reaches only in its first frames and which can measure
 * differently (no folded module consts; CLite was 46 % slower). Short calls get
 * it a normal TurboFan compile first. `short` should run the timed function on a
 * small slice of the same data. `kernelTierAudit.mjs` finds the kernels that
 * need it.
 * @param {() => void} short
 * @param {number} [calls]
 */
export function warmNormalCompile(short, calls = 3000) {
  for (let i = 0; i < calls; i++) short();
}

/**
 * Time `fn(iterations)` over `reps` runs; return median ms and ops/s.
 * Each sample must last at least `KERNEL_SAMPLE_MS` ms (3 ms; the scene floor was the same 3 ms until 2026-11-13, as
 * stress STEP_MS). If the median is cheaper, iterations grow up to
 * TIMEIT_MAX_ITERATIONS. Arity-0 `fn` is invoked that many times per sample.
 * Pass `minMs: 0` to skip the floor (unit tests / one-shot probes).
 * @param {string} label
 * @param {(iterations: number) => void} fn
 * @param {{ iterations?: number, warmup?: number, reps?: number, silent?: boolean, minMs?: number, maxIterations?: number }} [opts]
 */
export function timeIt(label, fn, opts = {}) {
  const minMs = opts.minMs === undefined ? KERNEL_SAMPLE_MS : Number(opts.minMs);
  const maxIterations = opts.maxIterations ?? TIMEIT_MAX_ITERATIONS;
  const reps = opts.reps ?? 5;
  const loopArity0 = fn.length === 0;
  let iterations = opts.iterations ?? (loopArity0 ? 1 : 100000);
  const startIterations = iterations;
  const invoke = (n) => {
    if (loopArity0) {
      for (let i = 0; i < n; i++) fn();
    } else {
      fn(n);
    }
  };

  const runReps = (n) => {
    const warmup = opts.warmup ?? Math.min(2000, n);
    invoke(warmup);
    const times = [];
    for (let r = 0; r < reps; r++) {
      const t0 = performance.now();
      invoke(n);
      times.push(performance.now() - t0);
    }
    times.sort((x, y) => x - y);
    return times[(times.length / 2) | 0];
  };

  let ms = runReps(iterations);
  while (minMs > 0 && ms < minMs && iterations < maxIterations) {
    const next = Math.min(
      maxIterations,
      Math.max(iterations + 1, Math.ceil((iterations * minMs) / Math.max(ms, 1e-6) * 1.15))
    );
    if (next === iterations) break;
    if (!opts.silent) {
      console.log(
        `${label}: sample ${ms.toFixed(3)} ms < ${minMs} ms floor; iterations ${iterations} → ${next}`
      );
    }
    iterations = next;
    ms = runReps(iterations);
  }
  if (minMs > 0 && ms < minMs) {
    throw new Error(
      `${label}: timeIt sample still ${ms.toFixed(3)} ms after ${iterations} iterations (floor ${minMs} ms)`
    );
  }
  const opsPerSec = (iterations / ms) * 1000;
  if (!opts.silent) {
    const scaled = iterations !== startIterations ? ` (scaled from ${startIterations})` : '';
    console.log(
      `${label}: median ${ms.toFixed(1)} ms for ${iterations} ops${scaled} -> ${Math.round(opsPerSec).toLocaleString()} ops/s`
    );
  }
  return { label, ms, opsPerSec, iterations, reps, startIterations };
}

/**
 * Minimal argv parser: `--key value`, `--key=value` (the form for a value that starts with `--`), `--flag`, positional
 * ignored.
 * Numbers coerced when the string is purely numeric.
 * A query key given more than once (--query, --query-a, --query-b: a scene's k=v pairs) keeps every value, joined
 * with &; any other key keeps its last. This process's own command line is watched (watchOptions).
 */
const QUERY_KEYS = new Set(['query', 'query-a', 'query-b']);

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    const key = eq < 0 ? a.slice(2) : a.slice(2, eq);
    const next = eq < 0 ? argv[i + 1] : a.slice(eq + 1);
    if (next === undefined || (eq < 0 && next.startsWith('--'))) {
      out[key] = true;
      continue;
    }
    if (eq < 0) i++;
    // 2026-12-19: `--query a=1 --query b=2` ran the scene with b=2 alone (the runner and the heap sampler took the
    // last): a parentStress sitting asked for parents=6000 ran 3 000.
    if (QUERY_KEYS.has(key) && typeof out[key] === 'string' && out[key] !== '') {
      out[key] = `${out[key]}&${next}`;
      continue;
    }
    // N-231: a value with a leading zero (an all-digit git sha, 09443713) stays a string: as a number it lost the zero
    // and named another revision.
    if (/^-?\d+(\.\d+)?$/.test(next) && !/^-?0\d/.test(next)) {
      out[key] = Number(next);
    } else {
      out[key] = next;
    }
  }
  const own = process.argv.slice(2);
  return argv.length === own.length && argv.every((a, i) => a === own[i]) ? watchOptions(out) : out;
}

/** The comment that opens the script node was started with: how it is used. */
function openingComment() {
  const text = fs.readFileSync(process.argv[1], 'utf8').replace(/^#!.*\r?\n/, '');
  const block = /^\s*\/\*\*([\s\S]*?)\*\//.exec(text);
  return (block ? block[1].replace(/^ *\* ?/gm, '') : /^(\/\/.*\r?\n)*/.exec(text)[0].replace(/^\/\/ ?/gm, '')).trim();
}

/** This command line's options that nothing has read yet: some scripts ask for them twice. */
let unreadOptions = null;

/**
 * A command line's options, by name. `--help` tells how the script is used and runs nothing, and a script that ends well says
 * which options nothing read: a name mistyped was left out in silence, and something else was measured than was asked for.
 * @template {object} T
 * @param {T} options
 * @returns {T}
 */
export function watchOptions(options) {
  // A kernel's own thread has its command line too.
  if (process.getBuiltinModule?.('worker_threads')?.isMainThread === false) return options;
  if (options.help === true) {
    console.log(openingComment());
    process.exit(0);
  }
  if (unreadOptions === null) {
    unreadOptions = new Set(Object.keys(options));
    process.on('exit', (code) => {
      if (code !== 0 || unreadOptions.size === 0) return;
      console.error(`WARNING: nothing here read ${[...unreadOptions].map((name) => `--${name}`).join(', ')} (--help)`);
    });
  }
  for (const name of Object.keys(options)) {
    let value = options[name];
    // A plain field again from its first use on: a timed loop may read it.
    const settle = () => {
      unreadOptions.delete(name);
      Object.defineProperty(options, name, { value, writable: true, enumerable: true, configurable: true });
      return value;
    };
    Object.defineProperty(options, name, { get: settle, set: (v) => { value = v; settle(); }, enumerable: true, configurable: true });
  }
  return options;
}

/** The last word of a reader that knows its options one by one: `--help`, or an error for one that it does not know. */
export function refuseOption(arg) {
  if (arg !== '--help') throw new Error(`unknown option ${arg} (--help)`);
  console.log(openingComment());
  process.exit(0);
}

/** Write a JSON report under tests/results/ (or absolute path). */
// Relative report paths resolve against this tree's root, not the cwd: a kernel
// run from tests/bench used to write tests/bench/tests/results/... (review M9).
const REPORT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function writeReport(outputPath, payload) {
  const resolved = path.isAbsolute(outputPath)
    ? outputPath
    : path.resolve(REPORT_ROOT, outputPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const body = {
    ...payload,
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(resolved, JSON.stringify(body, null, 2) + '\n');
  console.log(`Wrote ${resolved}`);
  return resolved;
}

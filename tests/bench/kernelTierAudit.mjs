/**
 * Which tier does each kernel time? (review N-28)
 *
 * Runs kernels under `--trace-opt` and lists the shipped functions (defined in
 * src/) whose only TurboFan code was an OSR compile. Such a kernel times code
 * entered mid-loop, which a per-frame call never runs: OSR code does not fold
 * module-level consts and was 46 % slower on colliderFillPackMicrobench's
 * CLite case. A per-frame function should warm up through short calls so a
 * normal compile exists before the timed loop.
 *
 *   node tests/bench/kernelTierAudit.mjs                     # every *Microbench.mjs
 *   node tests/bench/kernelTierAudit.mjs angularSweep compoundSolid   # names containing these
 *   node tests/bench/kernelTierAudit.mjs --jobs 4 --shard 1/4 --output audit.json   # one kernel in four
 *
 * Reported: a function some src/ file defines, that the bench does not define
 * itself, whose TurboFan code was only ever OSR, and that no normally compiled
 * function inlined. A setup helper called once with a loop inside still shows
 * up (it is not timed); check the bench before changing it. Timings are
 * meaningless here: the traces print during the run.
 *
 * WASM kernels (E-76 T4): the run also prints `--trace-wasm-compilation-times`.
 * A bench on wasmKernelHelpers.mjs prints a marker when timing starts; a WASM
 * function compiled with Liftoff whose TurboFan code was not installed before
 * that marker was timed (in part or all) in Liftoff, which Chrome leaves after
 * the first frames. Those are reported as `wasm Liftoff`.
 *
 * It reads what V8 prints for people, which changes with V8 (TURBOFAN became
 * TURBOFAN_JS, and every kernel read as ok): it starts with a script whose
 * tiers are known (stressScenes/toolTruth/knownTiers.mjs), and stops when it reads them wrong.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const benchDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(benchDir, '../..');

const argv = process.argv.slice(2);
let jobs = 4;
let output = null;
let shard = [1, 1];
const filters = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--jobs') jobs = Math.max(1, Number(argv[++i]) || 1);
  else if (argv[i] === '--output') output = argv[++i];
  else if (argv[i] === '--shard') shard = argv[++i].split('/').map(Number);
  else filters.push(argv[i]);
}

/** Names of functions and methods defined anywhere in src/. */
function srcFunctionNames() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'vendor') walk(p);
      } else if (e.name.endsWith('.js')) {
        const s = fs.readFileSync(p, 'utf8');
        for (const m of s.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) names.add(m[1]);
        for (const m of s.matchAll(/^\s*(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)) {
          if (!['if', 'for', 'while', 'switch', 'catch', 'function'].includes(m[1])) names.add(m[1]);
        }
      }
    }
  };
  walk(path.join(repoRoot, 'src'));
  return names;
}

const COMPILE_RE = /\[compiling method [^<]*<JSFunction (?!\(sfi)([^ >]+)[^>]*> \(target (TURBOFAN|MAGLEV)(?:_JS)?\)( OSR)?/;
const INLINE_RE = /^Inlining .*<SharedFunctionInfo ([^>]+)>.* into .*<SharedFunctionInfo ([^>]+)>/;
// "Compiled function 000002E35EAE0730#0 using TurboFan, …": native module address (0x… but on Windows), function index.
const WASM_COMPILE_RE = /^Compiled function ((?:0x)?[0-9A-Fa-f]+#\d+) using (Liftoff|TurboFan)/;
const WASM_TIMING_MARKER = '[wasm-kernel] timing starts';

// V8 writes through C's buffer and console.log goes past it: the marker came out ahead of what V8 had written before it,
// and a line of V8's came out cut in two. In the audited process only V8 writes: the marker through it, the rest nowhere.
const ONLY_V8_WRITES = `data:text/javascript,${encodeURIComponent(`
  const print = new Function('text', '%DebugPrint(text)');
  process.stdout.write = (text) => {
    if (String(text).startsWith('${WASM_TIMING_MARKER}')) print('${WASM_TIMING_MARKER}');
    return true;
  };`)}`;

/** Names the bench file defines itself: they shadow any src function of that name. */
function benchLocalNames(file) {
  const s = fs.readFileSync(file, 'utf8');
  const names = new Set();
  for (const m of s.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) names.add(m[1]);
  for (const m of s.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) names.add(m[1]);
  return names;
}

function auditOne(file) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `kernel-tier-${process.pid}-${path.basename(file)}.json`);
    const child = spawn(process.execPath, ['--allow-natives-syntax', '--import', ONLY_V8_WRITES,
      '--trace-opt', '--trace-turbo-inlining', '--trace-wasm-compilation-times', file, '--output', out], { cwd: repoRoot });
    const tiers = new Map();
    // Inlined into a normal (non-OSR) TurboFan compile: the timed code may well be that one.
    const inlinedNormal = new Set();
    let compiling = null;
    // WASM functions: compiled with Liftoff, and whether TurboFan code existed before timing.
    const wasm = new Map();
    let timing = false;
    let buf = '';
    const onData = (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.includes(WASM_TIMING_MARKER)) {
          timing = true;
          continue;
        }
        const w = line.match(WASM_COMPILE_RE);
        if (w) {
          const f = wasm.get(w[1]) || { liftoff: false, turbofanBeforeTiming: false };
          if (w[2] === 'Liftoff') f.liftoff = true;
          else if (!timing) f.turbofanBeforeTiming = true;
          wasm.set(w[1], f);
          continue;
        }
        const inl = line.match(INLINE_RE);
        if (inl) {
          if (compiling && !compiling.osr && compiling.name === inl[2]) inlinedNormal.add(inl[1]);
          continue;
        }
        const m = line.match(COMPILE_RE);
        if (!m) continue;
        compiling = { name: m[1], osr: Boolean(m[3]) };
        if (m[2] !== 'TURBOFAN') continue;
        const t = tiers.get(m[1]) || { normal: 0, osr: 0 };
        if (m[3]) t.osr++;
        else t.normal++;
        tiers.set(m[1], t);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', () => {});
    const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.rmSync(out, { force: true });
      resolve({ file, code, tiers, inlinedNormal, wasm, timing });
    });
  });
}

/** What a run says of the known script; throws when it is not what the script did. */
async function checkOwnReading() {
  const r = await auditOne(path.join(benchDir, 'stressScenes', 'toolTruth', 'knownTiers.mjs'));
  const told = {
    exit: r.code,
    calledOften: r.tiers.get('calledOften'),
    calledOnce: r.tiers.get('calledOnce'),
    inlined: r.inlinedNormal.has('goesInside'),
    // warm (#1) has its TurboFan code when the timing starts, late (#0) has none.
    timing: r.timing,
    wasm: Object.fromEntries([...r.wasm].map(([id, f]) => [id.split('#')[1], f.liftoff && !f.turbofanBeforeTiming ? 'liftoff' : 'turbofan'])),
  };
  const right = told.exit === 0 && told.calledOften?.normal > 0 && told.calledOnce?.osr > 0 && told.calledOnce.normal === 0 && told.inlined &&
    told.timing && told.wasm[0] === 'liftoff' && told.wasm[1] === 'turbofan';
  if (!right) throw new Error(`kernelTierAudit reads V8 ${process.versions.v8} wrong: ${JSON.stringify(told)} of knownTiers.mjs`);
}

await checkOwnReading();
const srcNames = srcFunctionNames();
const files = fs.readdirSync(benchDir)
  .filter((f) => f.endsWith('Microbench.mjs'))
  .filter((f) => filters.length === 0 || filters.some((x) => f.includes(x)))
  .sort()
  .filter((f, i) => i % shard[1] === shard[0] - 1)
  .map((f) => path.join(benchDir, f));

const results = [];
let next = 0;
async function worker() {
  while (next < files.length) {
    const file = files[next++];
    const r = await auditOne(file);
    const local = benchLocalNames(r.file);
    const osrOnly = [...r.tiers]
      .filter(([name, t]) => t.osr > 0 && t.normal === 0 && srcNames.has(name) && !local.has(name) && !r.inlinedNormal.has(name))
      .map(([name]) => name)
      .sort();
    // Only benches that print the timing marker say which WASM code they time.
    const wasmLiftoff = r.timing
      ? [...r.wasm].filter(([, f]) => f.liftoff && !f.turbofanBeforeTiming).map(([id]) => id).sort()
      : [];
    results.push({ bench: path.basename(r.file), exit: r.code, osrOnly, wasmLiftoff });
    const problems = [];
    if (osrOnly.length) problems.push('OSR only: ' + osrOnly.join(', '));
    if (wasmLiftoff.length) problems.push('wasm Liftoff: ' + wasmLiftoff.join(', '));
    console.log(`${path.basename(r.file)}${r.code ? ` (exit ${r.code})` : ''}: ${problems.length ? problems.join('; ') : 'ok'}`);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));
results.sort((a, b) => a.bench.localeCompare(b.bench));
if (output) fs.writeFileSync(output, JSON.stringify(results, null, 2));
const flagged = results.filter((r) => r.osrOnly.length);
console.log(`\n${flagged.length} of ${results.length} kernels time a src function only through OSR code.`);
const wasmFlagged = results.filter((r) => r.wasmLiftoff.length);
if (wasmFlagged.length) console.log(`${wasmFlagged.length} kernels time WASM code that was still Liftoff when timing started.`);

#!/usr/bin/env node
/**
 * Profile many scenes the way E-76 Q1 profiled four, one scene at a time, in three passes:
 *
 *   cpu    one headed CPU trace per scene (source, detailed stats off), a warm-up, then a window
 *          summarized per thread by summarizeChromeCpuTrace.mjs (self time, GC ms)
 *   deopt  the same run with V8's deopt and IC logs, summarized by summarizeV8Deopt.mjs: the places left in the
 *          measured window, the most repeated first, with their function's self ms; megamorphic ICs
 *   heap   a sampling heap profile of every worker the page starts, the Box2D worker (box2dWasm.js)
 *          included (heapSampleWorkers.mjs): KB/s
 *          allocated per worker and the sites that allocate it
 *   code   the run with V8's code log (bytecode, tiers, inlining), summarized by summarizeV8Code.mjs against
 *          the cpu pass's summary: calls TurboFan left out of hot code and why, hot functions below
 *          TurboFan, recompiles, allocating bytecodes; each hot function's bytecode, with its source lines,
 *          goes to <out>/<name>/code/bytecode/<worker>/
 *
 * For each scene, <out>/<name>/ gets the cpu pass's stress.json, cpu-summary.json, hot-lines.md and
 * summary.txt, <out>/<name>/deopt/deopt.json, <out>/<name>/heap/heap.json and <out>/<name>/code/code.json
 * (run the cpu pass first: the code and deopt passes read it). N-246: they and the inventory read the cpu pass's files
 * (<dir>/results.json, <dir>/<name>/cpu-summary.json) from --cpu-from <dir>, by default --out: a pass run into its
 * own folder names the cpu pass's with --cpu-from, and says so when it finds none. <out>/inventory.md then
 * lists, per scene, every busy worker's ms/s, GC ms/s and hottest engine functions (src/ and the
 * engine's own wasm://), with game and bench code (demos/, tests/) added up apart since that code
 * stays in JS, and the engine's steady-state deopts and allocation rates when those passes ran.
 *
 *   node tests/bench/profileSceneSweep.mjs [--pass cpu|deopt|heap|code|boot, or some of them: cpu,code] [--set demos|stress|all]
 *        [--only name,name] [--warmup-ms 6000] [--duration-ms 8000] [--out tests/results/wasm-q1b]
 *        [--inventory-only] [--keep-traces] [--browser firefox] [--dist] [--query k=v&k=v] [--cpu-from <dir>]
 *        [--channel chrome|chromium] [--headless] [--game] [--no-bytecode]
 *
 * --only takes any scene, those no sweep runs too (NOT_SWEPT). --headless: Chromium without a window, nothing drawn (a
 * machine without a screen or a GPU). --game: the code pass counts the scene's own functions with the engine's.
 * --no-bytecode: the code pass keeps its summary alone (many scenes on GitHub's machines).
 * --query goes to every scene of the run, after its own SCENE_ARGS (with --only, one scene's knob: Predator's crowd=2.5).
 * --channel goes to the runner of the cpu, deopt and code passes: chrome (its default, the installed Chrome) draws on the
 * GTX 1650 here, chromium (Playwright's) on the Radeon iGPU.
 *
 * The boot pass only starts each scene and checks it ran (exit status, page errors), in --browser's browser; with
 * --dist on the dist/ bundle (weed.bundle.esm.min.js, which must be fresh), not the source.
 *
 * A scene that fails or hangs (--timeout-ms, default 180 000) is recorded as failed; the sweep
 * goes on. CPU samples are not STEP_MS: this says where a worker spends its busy time.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isCli, parseArgs, pickNamed } from './microbenchHelpers.mjs';
import { repoRoot } from './measureLib.mjs';

/** A scene class a module exports: named …Scene…, or any that extends Scene (LpcCrowdDemo was in no sweep until 2026-12-28). */
export const SCENE_CLASS = /export\s+class\s+(\w*Scene\w*(?=\s+extends\b)|\w+(?=\s+extends\s+(?:\w+\.)?Scene\b))/;

/** Every module in `dir` that exports a scene class, as a path from the repository's root. */
function scenesIn(dir) {
  return fs.readdirSync(path.join(repoRoot, dir))
    .filter((f) => f.endsWith('.js') && SCENE_CLASS.test(fs.readFileSync(path.join(repoRoot, dir, f), 'utf8')))
    .map((f) => `${dir}/${f}`);
}

/** Demo scenes: every module of a folder of demos/ with a scene class, read from the disk, so a new demo is in every sweep. */
export const DEMOS = fs.readdirSync(path.join(repoRoot, 'demos'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).flatMap((d) => scenesIn(`/demos/${d.name}`));

const stressPath = (n) => `/tests/bench/stressScenes/${n}.js`;

/** Stress scenes: Q1's own and W8b's 70 000 entities, then the engine processes Q1 did not profile (its gap list). */
export const STRESS = [
  'visPolyStressScene', 'compoundVisPolyStressScene', 'stationarySpatialWideScene',
  'spawnStormScene', 'contactDrainStressScene', 'bulletStressScene', 'bulletStormScene', 'bulletVolleyStressScene',
  'painterSortStressScene',
  'painterMoveStressScene', 'painterAdobeStressScene', 'decalStampStressScene', 'decalBlitStressScene',
  'meshApiStressScene', 'decorationSwayStressScene', 'decoChurnStressScene', 'liquidFunStressScene',
  'liquidFunManyShapesStressScene', 'liquidFunBodyCoupleStressScene', 'liquidFunQueryStressScene', 'tilemapStressScene', 'tilemapCullStressScene', 'navStressScene', 'rayStressScene', 'neighborAggregatesStressScene',
  'queryAabbStressScene', 'renderQueueStressScene', 'spritePackStressScene', 'bunnyMarkStressScene',
  'ballsHeavyStressScene', 'tweenStressScene', 'audioStormScene', 'steadyCombatScene', 'textureUploadStressScene',
  'sceneryCamStressScene', 'particleEmitStressScene', 'movedBodiesMixedScene', 'freeBodiesStressScene', 'computeStressScene',
  'cmdSamePoseStressScene', 'bigWorldCullStressScene', 'decorationReachStressScene',
  // The map of edges' sprite and particle scenes (BACKLOG_END_PLAN.md stage 1.1): bunnyMark's bunnies under a moving
  // camera, animated sprites, GPU particles.
  'bunnyMarkRoamStressScene', 'animatedSpriteStressScene', 'gpuParticlesStressScene',
  // The lights' and shadows' scenes (DX-LIGHT3D and before).
  'lampShadowStressScene', 'sunShadowMapStressScene', 'selfShadowStressScene', 'depthSortStressScene',
  'unshadedStressScene', 'spriteMapsStressScene', 'directionalSpriteStressScene', 'volumeStressScene',
  'flashlightStressScene', 'spotLightStressScene', 'lightGalleryScene', 'lightMotionScene', 'sunMeshParityScene',
  'dxCaptureScene', 'light3dCompareScene', 'keyedPackStressScene',
  // Characters of layers (.lpc).
  'lpcCrowdScene',
  // Children under bodies (DX-PARENT): logic's walk, pre-render's children passes (WS-7).
  'parentStressScene',
  // Ticks, shots, contacts, letters and list reads with births and deaths, on several logic workers (E-726).
  'fixedOwnerStressScene',
  // Searches, messages, queries and ticks: the nearest enemy, A*, circles over decorations, rays, tick buckets.
  'nearestEnemyStressScene', 'astarStressScene', 'decoQueryCircleStressScene', 'rayVsBox2dStressScene',
  'messageStormScene', 'queryChurnScene', 'tickBucketChurnScene', 'minimalTickScene', 'screenEdgeStressScene',
  // The spatial grid's and the moved bodies' own loads.
  'slowMoversStressScene', 'movedBodiesStillScene', 'compoundFixtureSpatialScene', 'compoundGeometryDirtyScene',
  // What the renderer draws besides sprites: custom layers, full-screen passes, meshes, halos, decorations, soft smoke.
  'customLayerStressScene', 'screenPassStressScene', 'meshFillMovingScene', 'meshUploadStressScene', 'sunMeshStressScene',
  'glowStressScene', 'particleLightsStressScene', 'decoFixedStressScene', 'decoSkewStressScene', 'smokeCrowdScene',
].map(stressPath);

/** The stress scenes no sweep runs, by why. ciScenes.test.js asks for every scene to be here or in STRESS. */
export const NOT_SWEPT = {
  'a picture or a film to look at': [
    'adobePieceCaptureScene', 'casterRimScene', 'decalCaptureScene', 'decalCapWalkScene', 'depthPairScene', 'faceLightScene',
    'flippedTreesSunScene', 'flyerCaptureScene', 'gpuYSortProbeScene', 'houseLightScene', 'keyedStaticsProbeScene',
    'landingDecalsScene', 'lpcDeathScene', 'meshBodyMotionScene', 'meshLayerOrderScene', 'parentFollowScene',
    'pieceSpriteScene', 'roofDecorationScene', 'snapSeamScene', 'sortedFacesScene', 'unshadedParticleDepthScene',
    'volumeReceiveScene', 'wallShadowScene', 'ySortOverlayScene',
  ].map(stressPath),
  'a check with its own runner': [
    'bootFailureScene', 'colliderRotationScene', 'inputsTogetherScene', 'lightingLimitStressScene', 'sunOverrideScene',
    'toolTruthScene',
  ].map(stressPath),
  'the load of a scene in STRESS, at another size or setting': [
    'ballsEntityIdWidth32Scene', 'bunnyMarkEntityIdWidth32Scene', 'bunnyMarkFpsHuntScene', 'bunnyMarkN1HuntScene',
    'contactDrainHuntScene', 'meshFillLookPanScene', 'meshFillMixedScene', 'meshFillPanScene', 'meshFillStaticScene',
    'minimalTickAllScene', 'minimalTickIntervalScene', 'minimalTickWorkersScene', 'stationarySpatial30kScene',
    'stationarySpatial32Scene', 'stationarySpatialHuntScene', 'stationarySpatialScene',
  ].map(stressPath),
};

/** Runner flags a scene needs to show its load. */
const SCENE_ARGS = {
  // 10 000 animated characters, all of them in view only at the minimum zoom (the owner's setting); the crowd where the
  // sweeps before 2026-12-10 had it.
  adobeAnimateScene: ['--camera-zoom', 'min', '--query', 'adobeCrowd=corner'],
  // Q1's setting: the compound outlines W1 rasters.
  compoundVisPolyStressScene: ['--query', 'ringSegments=64'],
};

/** A scene's runner flags: its SCENE_ARGS, then --query when the sweep has one. */
function sceneArgs(name, opts) {
  return [...(SCENE_ARGS[name] || []), ...(opts.query ? ['--query', opts.query] : [])];
}

/** Modules that export more than one scene: the one the sweep runs (the heaviest variant). */
export const SCENE_EXPORTS = {
  bunnyMarkStressScene: 'BunnyMarkStressCScene',
  bulletStormScene: 'BulletStormScene3W',
  painterMoveStressScene: 'PainterMoveReinsertScene',
  painterAdobeStressScene: 'PainterAdobe1WReinsertScene',
  decoChurnStressScene: 'DecoChurnStressScene3W',
  particleEmitStressScene: 'ParticleEmitStressScene3W',
};

const PASSES = ['cpu', 'deopt', 'heap', 'code', 'boot'];

/** The scene class a module exports: SCENE_EXPORTS's, or the first exported class named …Scene…. */
export function sceneExport(file) {
  const pinned = SCENE_EXPORTS[path.basename(file, '.js')];
  if (pinned) return pinned;
  const src = fs.readFileSync(path.join(repoRoot, file), 'utf8');
  const m = src.match(SCENE_CLASS);
  if (!m) throw new Error(`${file}: no exported scene class`);
  return m[1];
}

const sceneName = (file) => path.basename(file, '.js');
const bench = (script) => path.join(repoRoot, 'tests/bench', script);

function spawn(args, opts) {
  return spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', timeout: opts.timeoutMs, maxBuffer: 64 * 1024 * 1024 });
}

function failed(run) {
  return run.error ? run.error.message : `exit ${run.status}`;
}

/**
 * The benchmark runner on one scene, with a CPU trace (unless `traceCpu` is false) and any extra flags. V8 stops writing
 * its log (--log-deopt, --log-ic) once the CPU profiler starts, so the deopt pass runs without the trace.
 */
function runScene(file, dir, opts, extra = [], { traceCpu = true } = {}) {
  const name = sceneName(file);
  const run = spawn([
    bench('runIntegratedWorkerBenchmark.mjs'), '--src', opts.headless ? '--no-draw' : '--headed', ...(traceCpu ? ['--trace-cpu'] : []), '--no-collect-detailed-stats',
    '--scene', file, '--scene-export', sceneExport(file), '--warmup-ms', String(opts.warmupMs),
    '--duration-ms', String(opts.durationMs), '--output', path.join(dir, 'stress.json'),
    ...(opts.channel ? ['--channel', opts.channel] : []), ...sceneArgs(name, opts), ...extra,
  ], opts);
  fs.writeFileSync(path.join(dir, 'run.log'), `${run.stdout || ''}\n${run.stderr || ''}`);
  return run;
}

function cpuPass(file, dir, opts) {
  const run = runScene(file, dir, opts);
  const trace = path.join(dir, 'engine_trace.json');
  if (run.status !== 0 || !fs.existsSync(trace)) return failed(run);
  const sum = spawn([bench('summarizeChromeCpuTrace.mjs'), trace, '--warmup-ms', String(opts.warmupMs)], opts);
  fs.writeFileSync(path.join(dir, 'summary.txt'), sum.stdout || sum.stderr || '');
  // The trace is large and the summary holds what the inventory reads.
  if (!opts.keepTraces) fs.rmSync(trace, { force: true });
  return sum.status === 0 ? '' : 'summary failed';
}

function deoptPass(file, dir, opts) {
  const logs = path.join(dir, 'v8');
  fs.rmSync(logs, { recursive: true, force: true });
  const run = runScene(file, dir, opts, ['--js-flags', '--log-deopt --log-ic', '--v8-log-dir', logs], { traceCpu: false });
  if (run.status !== 0 || !fs.existsSync(logs)) return failed(run);
  const cpu = cpuSummaryFor(dir, opts, 'ranks the deopts');
  const sum = spawn([bench('summarizeV8Deopt.mjs'), logs, ...(cpu ? ['--cpu', cpu] : [])], opts);
  fs.writeFileSync(path.join(dir, 'deopt.txt'), sum.stdout || sum.stderr || '');
  const summary = path.join(logs, 'summary.json');
  if (sum.status !== 0 || !fs.existsSync(summary)) return 'summary failed';
  fs.copyFileSync(summary, path.join(dir, 'deopt.json'));
  // The logs run to hundreds of MB.
  if (!opts.keepTraces) fs.rmSync(logs, { recursive: true, force: true });
  return '';
}

/**
 * N-246: where the cpu pass's files are, under `cpuFrom` (--cpu-from, else --out): its index, and scene `name`'s summary.
 * @param {string} cpuFrom
 * @param {string} [name]
 */
export function cpuPassPaths(cpuFrom, name) {
  return { index: path.join(cpuFrom, 'results.json'), summary: name ? path.join(cpuFrom, name, 'cpu-summary.json') : null };
}

/** The cpu pass's summary of the scene whose other pass writes to `dir`, or '' with a warning. */
function cpuSummaryFor(dir, opts, does) {
  const cpu = cpuPassPaths(opts.cpuFrom || path.dirname(path.dirname(dir)), path.basename(path.dirname(dir))).summary;
  if (fs.existsSync(cpu)) return cpu;
  console.warn(`[sweep]   no cpu summary at ${cpu}: nothing ${does} (run the cpu pass, or --cpu-from its --out)`);
  return '';
}

/** Like the deopt pass, the code log stops once the CPU profiler starts: no trace here, the cpu pass's summary ranks. */
function codePass(file, dir, opts) {
  const logs = path.join(dir, 'v8');
  const bytecode = path.join(dir, 'bytecode');
  fs.rmSync(logs, { recursive: true, force: true });
  fs.rmSync(bytecode, { recursive: true, force: true });
  const run = runScene(file, dir, opts, ['--js-flags', '--log-code --log-code-disassemble', '--v8-log-dir', logs], { traceCpu: false });
  if (run.status !== 0 || !fs.existsSync(logs)) return failed(run);
  const cpu = cpuSummaryFor(dir, opts, 'ranks the code');
  const sum = spawn([
    bench('summarizeV8Code.mjs'), logs, '--output', path.join(dir, 'code.json'), ...(opts.bytecode ? ['--dump', bytecode] : []),
    ...(cpu ? ['--cpu', cpu] : []), ...(opts.game ? ['--game'] : []),
  ], opts);
  fs.writeFileSync(path.join(dir, 'code.md'), sum.stdout || sum.stderr || '');
  if (sum.status !== 0) return 'summary failed';
  // About 70 MB a scene.
  if (!opts.keepTraces) fs.rmSync(logs, { recursive: true, force: true });
  return '';
}

function heapPass(file, dir, opts) {
  const name = sceneName(file);
  const run = spawn([
    bench('heapSampleWorkers.mjs'), '--scene', file, '--scene-export', sceneExport(file), '--workers', 'Worker,box2d',
    '--warmup-ms', String(opts.warmupMs), '--sample-ms', String(opts.durationMs), '--output', path.join(dir, 'heap.json'),
    ...(opts.channel ? ['--channel', opts.channel] : []), ...(opts.headless ? ['--no-draw'] : []), ...sceneArgs(name, opts),
  ], opts);
  fs.writeFileSync(path.join(dir, 'run.log'), `${run.stdout || ''}\n${run.stderr || ''}`);
  return run.status === 0 && fs.existsSync(path.join(dir, 'heap.json')) ? '' : failed(run);
}

/**
 * boot: the scene runs a short window (no trace) in --browser's browser (Chrome by default, `firefox` for
 * the installed Firefox), and fails on a nonzero exit or a page error: the check that every scene still starts where
 * no JS fallback is left (WASM_HYPOTHESES L7).
 */
function bootPass(file, dir, opts) {
  const name = sceneName(file);
  const run = spawn([
    bench('runIntegratedWorkerBenchmark.mjs'), ...(opts.dist ? [] : ['--src']), '--headed', '--no-collect-detailed-stats',
    ...(opts.browser ? ['--browser', opts.browser] : []),
    '--scene', file, '--scene-export', sceneExport(file), '--warmup-ms', String(opts.warmupMs),
    '--duration-ms', String(opts.durationMs), '--output', path.join(dir, 'boot.json'),
    ...sceneArgs(name, opts),
  ], opts);
  const out = `${run.stdout || ''}\n${run.stderr || ''}`;
  fs.writeFileSync(path.join(dir, 'run.log'), out);
  const error = out.split('\n').find((l) => /\[(benchmark )?page error\]|Fatal engine error/.test(l));
  if (error) return error.trim().slice(0, 240);
  return run.status === 0 ? '' : failed(run);
}

function profileScene(file, opts) {
  const name = sceneName(file);
  const dir = opts.pass === 'cpu' ? path.join(opts.out, name) : path.join(opts.out, name, opts.pass);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const why = opts.pass === 'deopt' ? deoptPass(file, dir, opts)
    : opts.pass === 'heap' ? heapPass(file, dir, opts)
    : opts.pass === 'code' ? codePass(file, dir, opts)
    : opts.pass === 'boot' ? bootPass(file, dir, opts)
    : cpuPass(file, dir, opts);
  return { name, file, ok: !why, why, seconds: (Date.now() - t0) / 1000 };
}

// Engine code: src/ (Pixi's vendor build apart) and the engine's own kernels, which load as wasm://.
const isEngine = (key) => (/\s\/src\//.test(key) && !/\/src\/vendor\//.test(key)) || /\swasm:\/\//.test(key);
const isGame = (key) => /\s\/(demos|tests)\//.test(key);

/** One scene's rows: busy workers, their GC time, top engine functions, and the game-code share. */
export function sceneInventory(summary, { minBusy = 50, minPct = 2, top = 8 } = {}) {
  const rows = [];
  for (const t of Object.values(summary.threads || {})) {
    if (!(t.busyMsPerS >= minBusy)) continue;
    const self = t.self || [];
    const engine = self.filter((f) => isEngine(f.key) && f.pct >= minPct).slice(0, top);
    const game = self.filter((f) => isGame(f.key)).reduce((s, f) => s + f.pct, 0);
    const vendor = self.filter((f) => /\/src\/vendor\//.test(f.key)).reduce((s, f) => s + f.pct, 0);
    const gcPerS = t.windowMs > 0 ? (t.gcMs || 0) / (t.windowMs / 1000) : 0;
    rows.push({ label: t.label, kind: t.kind, busy: t.busyMsPerS, gcPerS, engine, game, vendor });
  }
  rows.sort((a, b) => b.busy - a.busy);
  return rows;
}

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const shortKey = (key) => key.replace(/ \/src\//, ' ').replace(/^(\S+) (\S+?):(\d+)$/, '`$1` ($2:$3)');

/** Steady-state engine deopts (count ≥ 10) and megamorphic engine ICs from a deopt pass. */
export function deoptRows(report, { minCount = 10, top = 6 } = {}) {
  const deopts = (report?.rankedSteadyDeopts || []).filter((r) => r.steadyCount >= minCount && /\/src\//.test(r.pair)).slice(0, top);
  const mega = Object.entries(report?.megaIc || {}).filter(([k]) => /\/src\//.test(k)).slice(0, top);
  return { deopts, mega };
}

/** Per worker, the KB/s it allocated and its top engine allocation sites from a heap pass. */
export function heapRows(report, { top = 4 } = {}) {
  return Object.entries(report || {})
    .map(([worker, r]) => ({ worker: worker.split(' ')[0], kbPerS: r.totalKbPerS, sites: (r.top || []).filter((s) => /^\S+ src\//.test(s.site)).slice(0, top) }))
    .filter((w) => w.kbPerS > 0)
    .sort((a, b) => b.kbPerS - a.kbPerS);
}

/** Per worker, from a code pass: calls left out of hot optimized code, hot functions below TurboFan, recompiles. */
export function codeRows(report, { top = 3 } = {}) {
  const short = (key) => key.replace(/ \/src\//, ' ');
  return (report?.kinds || [])
    .map((k) => ({
      kind: k.kind,
      calls: k.calls.filter((c) => !c.maybeBuiltin && c.file.startsWith('/src/')).slice(0, top)
        .map((c) => `\`${short(c.caller)}\` → \`${c.callee}\` L${c.line} (${c.reason})`),
      stuck: k.stuck.filter((s) => s.selfMs != null).slice(0, top)
        .map((s) => `\`${short(s.key)}\` ${s.inside.length > 0 ? `inside \`${s.inside.map(short).join('`, `')}\` (Maglev)` : s.top} ${s.bytecode} B`),
      reopt: k.reopt.filter((r) => r.compiles >= 3).slice(0, top).map((r) => `\`${short(r.key)}\` ×${r.compiles}`),
    }))
    .filter((k) => k.calls.length || k.stuck.length || k.reopt.length);
}

/**
 * <out>/inventory.md from the cpu pass's results; each scene's cpu summary from `cpuFrom` (N-246), the other passes'
 * files from `out`.
 */
export function writeInventory(out, results, cpuFrom = out) {
  const lines = [
    '# Scene profile inventory (E-76 Q1b)',
    '',
    'Per scene, every worker busy at least 50 ms/s, its GC time, its self time by function (engine',
    'code under `src/` and the engine\'s own `wasm://` kernels, at least 2 % of that worker), and the',
    'share of game or bench code (`demos/`, `tests/`) and of Pixi\'s vendor code. Shares are of the',
    'worker\'s busy time in the window. Where the deopt and heap passes ran: engine deopts in steady',
    'state (at least 10), megamorphic engine ICs, and each worker\'s allocation rate with its top sites.',
    '',
  ];
  for (const r of results) {
    const extra = SCENE_ARGS[r.name] ? ` with \`${SCENE_ARGS[r.name].join(' ')}\`` : '';
    lines.push(`## ${r.name}`, '', `\`${r.file}\`${extra}`, '');
    const cpu = readJson(cpuPassPaths(cpuFrom, r.name).summary);
    if (!r.ok || !cpu) {
      lines.push(`Failed: ${r.why || 'no summary'}.`, '');
      continue;
    }
    lines.push('| worker | busy ms/s | GC ms/s | engine functions (self %) | game | vendor |', '| --- | --- | --- | --- | --- | --- |');
    for (const row of sceneInventory(cpu)) {
      const fns = row.engine.map((f) => `${shortKey(f.key)} ${f.pct.toFixed(1)}`).join('; ');
      lines.push(`| ${row.label} | ${row.busy.toFixed(0)} | ${row.gcPerS.toFixed(1)} | ${fns || '–'} | ${row.game.toFixed(1)} % | ${row.vendor.toFixed(1)} % |`);
    }
    lines.push('');
    const deopt = readJson(path.join(out, r.name, 'deopt', 'deopt.json'));
    if (deopt) {
      const { deopts, mega } = deoptRows(deopt);
      lines.push(`Steady-state engine deopts: ${deopts.length ? deopts.map((d) => `${d.pair.replace(/\S*\/src\//, '')} ×${d.steadyCount}`).join('; ') : 'none 10 times or more'}.`);
      lines.push(`Megamorphic engine ICs: ${mega.length ? mega.map(([k, n]) => `${k.replace(/\S*\/src\//, '')} ×${n}`).join('; ') : 'none'}.`, '');
    }
    const heap = readJson(path.join(out, r.name, 'heap', 'heap.json'));
    if (heap) {
      const rows = heapRows(heap);
      lines.push(`Allocation: ${rows.length ? rows.map((w) => `${w.worker} ${w.kbPerS} KB/s${w.sites.length ? ` (${w.sites.map((s) => `${s.site.replace(/ src\//, ' ')} ${s.kbPerS}`).join(', ')})` : ''}`).join('; ') : 'none sampled'}.`, '');
    }
    const code = readJson(path.join(out, r.name, 'code', 'code.json'));
    if (code) {
      const rows = codeRows(code);
      if (!rows.length) lines.push('Code: every hot engine function in TurboFan, nothing left out.', '');
      for (const k of rows) {
        const parts = [];
        if (k.calls.length) parts.push(`not inlined: ${k.calls.join('; ')}`);
        if (k.stuck.length) parts.push(`hot below TurboFan: ${k.stuck.join('; ')}`);
        if (k.reopt.length) parts.push(`recompiled: ${k.reopt.join('; ')}`);
        lines.push(`Code, ${k.kind}: ${parts.join('. ')}.`);
      }
      if (rows.length) lines.push('');
    }
  }
  fs.writeFileSync(path.join(out, 'inventory.md'), lines.join('\n'));
}

/** One pass after another over the same scenes: `cpu,code` where the code pass has no other summary to read (a VM). */
function main() {
  const args = parseArgs();
  const passes = String(args.pass || 'cpu').split(',');
  for (const pass of passes) if (!PASSES.includes(pass)) throw new Error(`unknown pass ${pass}`);
  for (const pass of passes) runPass(pass, args);
}

function runPass(pass, args) {
  const set = String(args.set || 'all');
  let files = set === 'demos' ? DEMOS : set === 'stress' ? STRESS : [...DEMOS, ...STRESS];
  if (args.only) files = pickNamed([...DEMOS, ...STRESS, ...Object.values(NOT_SWEPT).flat()], args.only, sceneName);
  const opts = {
    pass,
    out: path.resolve(repoRoot, String(args.out || 'tests/results/wasm-q1b')),
    query: typeof args.query === 'string' ? args.query : '',
    warmupMs: Number(args['warmup-ms'] ?? 6000),
    durationMs: Number(args['duration-ms'] ?? 8000),
    timeoutMs: Number(args['timeout-ms'] ?? 180000),
    keepTraces: Boolean(args['keep-traces']),
    browser: args.browser ? String(args.browser) : '',
    // --headless: Playwright's Chromium, no window, nothing drawn.
    headless: Boolean(args.headless),
    channel: args.channel ? String(args.channel) : args.headless ? 'chromium' : '',
    game: Boolean(args.game),
    bytecode: !args['no-bytecode'],
    dist: Boolean(args.dist),
    cpuFrom: '',
  };
  // N-246: the cpu pass's own files are its --out; the others read them from --cpu-from, else --out.
  opts.cpuFrom = pass !== 'cpu' && args['cpu-from'] ? path.resolve(repoRoot, String(args['cpu-from'])) : opts.out;
  fs.mkdirSync(opts.out, { recursive: true });
  // The cpu pass's index is results.json; the others keep their own.
  const indexOf = (p) => path.join(opts.out, p === 'cpu' ? 'results.json' : `results-${p}.json`);
  let results = readJson(indexOf(pass)) || [];
  if (!args['inventory-only']) {
    files.forEach((file, k) => {
      console.log(`[sweep] ${pass} ${k + 1}/${files.length} ${sceneName(file)}`);
      let r;
      try {
        r = profileScene(file, opts);
      } catch (err) {
        r = { name: sceneName(file), file, ok: false, why: err.message, seconds: 0 };
      }
      console.log(`[sweep]   ${r.ok ? 'ok' : `FAILED (${r.why})`} in ${r.seconds.toFixed(0)} s`);
      results = results.filter((x) => x.name !== r.name).concat(r);
      fs.writeFileSync(indexOf(pass), JSON.stringify(results, null, 2));
    });
  }
  const cpuResults = readJson(cpuPassPaths(opts.cpuFrom).index) || [];
  if (cpuResults.length === 0) console.warn(`[sweep] no cpu pass results in ${opts.cpuFrom}: the inventory lists no scene (--cpu-from its --out)`);
  const order = [...DEMOS, ...STRESS];
  cpuResults.sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file));
  writeInventory(opts.out, cpuResults, opts.cpuFrom);
  console.log(`[sweep] inventory: ${path.join(opts.out, 'inventory.md')}`);
}

if (isCli(import.meta.url)) main();

/**
 * Shared measurement helpers: Playwright retry, load gate, metrics.
 *
 * Nothing here writes the working tree. A baseline revision is a worktree
 * (revWorktree.mjs); pass its `root` to run the runner or a kernel from it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { workerLoadPct } from '../../src/util/workersUtils.js';
import { workerKind } from './workerKinds.mjs';
import { DEFAULT_DURATION_MS, DEFAULT_WARMUP_MS, STEP_MS_FLOOR } from './benchmarkDefaults.mjs';
import { BOOT_FAILURE_EXIT } from './bootWatch.mjs';
import { median, pctDelta, writeJson } from './featureTournamentLib.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

export const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function integratedRunnerAt(root) {
  return path.join(root || repoRoot, 'tests/bench/runIntegratedWorkerBenchmark.mjs');
}

export const LOAD_CV_FAIL = 0.5;
const LOAD_PCT_FAIL = 5;
export const SPEED_PCT = 3;
export { STEP_MS_FLOOR };

function isMsPrimaryMetric(key) {
  return typeof key === 'string' && /_MS$/i.test(key);
}

/**
 * Stress keep/drop only. Gameplay (`kind: 'gameplay'`, or a demo path) skips the floor (STEP_MS_FLOOR).
 * Campaigns that omit `kind` still count as stress when the path is under stressScenes.
 */
export function usesStressStepFloor(scene) {
  if (!scene) return false;
  if (scene.kind === 'gameplay') return false;
  if (scene.kind === 'stress') return true;
  const p = String(scene.path || '');
  if (p.includes('/demos/')) return false;
  return p.includes('/stressScenes/') || scene.headed === false;
}

function stepMsFloorHits(summary, primaryKeys) {
  const hits = [];
  for (const key of primaryKeys || []) {
    if (!isMsPrimaryMetric(key)) continue;
    const med = summary?.[key]?.median;
    if (!Number.isFinite(med)) continue;
    if (med < STEP_MS_FLOOR) hits.push({ key, median: med });
  }
  return hits;
}

function explainStepMsFloor(hits) {
  if (!hits?.length) return '';
  const bits = hits.map((h) => `${h.side} ${h.key}=${h.median.toFixed(3)} ms`);
  return (
    `step floor: stress primary under ${STEP_MS_FLOOR} ms (${bits.join('; ')}). ` +
    "Raise that scene's own load knob (more particles, bullets, decorations, bodies, stamps, map, or rays). " +
    'The delta is not a keep and not a drop.'
  );
}

/**
 * Baseline ms primaries must be ≥ STEP_MS_FLOOR. A cheaper hyp may fall under
 * the floor (the win ate the timer). A slower hyp still under the floor is noise.
 */
export function stepMsFloorOk(baseSum, hypSum, primaryKeys) {
  const baseHits = stepMsFloorHits(baseSum, primaryKeys).map((h) => ({ ...h, side: 'baseline' }));
  const hypHits = [];
  for (const key of primaryKeys || []) {
    if (!isMsPrimaryMetric(key)) continue;
    const b = baseSum?.[key]?.median;
    const h = hypSum?.[key]?.median;
    if (!Number.isFinite(h) || h >= STEP_MS_FLOOR) continue;
    if (Number.isFinite(b) && b >= STEP_MS_FLOOR && h < b) continue;
    hypHits.push({ key, median: h, side: 'hyp' });
  }
  const hits = [...baseHits, ...hypHits];
  return { ok: hits.length === 0, hits, reason: explainStepMsFloor(hits) };
}

export function mean(arr) {
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

export function stdevSample(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / (arr.length - 1));
}

export function cv(arr) {
  const m = mean(arr);
  return m > 0 ? stdevSample(arr) / m : 0;
}

export function seriesStats(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!nums.length) return null;
  return { median: median(nums), mean: mean(nums), cv: cv(nums), samples: nums };
}

function summarizeRuns(rows) {
  if (!rows.length) return null;
  const keys = Object.keys(rows[0]).filter((k) => typeof rows[0][k] === 'number');
  return Object.fromEntries(keys.map((k) => [k, seriesStats(rows.map((r) => r[k]))]));
}

export function workloadOk(baseSum, hypSum, keys) {
  const drifts = [];
  for (const key of keys) {
    const b = baseSum[key];
    const h = hypSum[key];
    if (key === 'BODY_COUNT' && !(b?.median > 0)) {
      drifts.push({ key, pct: null, reason: `baseline ${key} median is ${b?.median}` });
      continue;
    }
    if (key === 'ACTIVE_BULLETS' && !(b?.median > 0)) {
      drifts.push({ key, pct: null, reason: `baseline ${key} median is ${b?.median}` });
      continue;
    }
    if (key === 'ACTIVE_DECORATIONS' && !(b?.median > 0)) {
      drifts.push({ key, pct: null, reason: `baseline ${key} median is ${b?.median}` });
      continue;
    }
    if ((b?.cv ?? 0) >= LOAD_CV_FAIL || (h?.cv ?? 0) >= LOAD_CV_FAIL) {
      drifts.push({
        key,
        pct: null,
        reason: `cv too high (base ${((b?.cv ?? 0) * 100).toFixed(0)}% hyp ${((h?.cv ?? 0) * 100).toFixed(0)}%)`,
      });
      continue;
    }
    // N-322: a key the base counts as 0 and the other side as 1 or more is load that appeared (SST-21's lists made
    // NEIGHBORS_REUSED 0 -> 4210 in a scoreboard row that read "load matches"). A key the base does not publish at all
    // (an older revision) stays unjudged.
    if (b?.median === 0 && h?.median >= 1) {
      drifts.push({ key, pct: null, reason: `baseline ${key} median is 0, the other side's ${h.median}` });
      continue;
    }
    if (!(b?.median > 0)) continue;
    const d = pctDelta(h?.median, b.median);
    if (d == null) continue;
    if (Math.abs(d) > LOAD_PCT_FAIL) drifts.push({ key, pct: d });
  }
  return { ok: drifts.length === 0, drifts };
}

function avgOf(worker) {
  return worker?.statsSamplesAverage || {};
}

/**
 * N-311: a worker's own work a frame from its sampled averages, HOW_WE_MEASURE's primary: STEP_MS less WAIT_MS (the
 * waits inside the step: logic's for input, spatial's for logic, physics's sync-query bursts; the frame chain's of
 * physics, pre-render and Pixi until R-2869), plus QUERY_WAKE_MS on physics (sync queries answered between
 * steps). The raw STEP_MS read waits as cost: meshFillMoving's renderer and queryAabb's logic read as regressions
 * against v0.14.0 that were their waits (R-1472). A revision that publishes no WAIT_MS waited nowhere.
 */
function ownWorkMs(avg, withQueryWake = false) {
  const work = (avg.STEP_MS ?? 0) - (avg.WAIT_MS ?? 0) + (withQueryWake ? avg.QUERY_WAKE_MS ?? 0 : 0);
  return work > 0 ? work : 0;
}

/**
 * N-407: a worker's own work a frame over every frame of the window, from the runner's running totals (`exact`:
 * workMs, plus extraMs on physics, as runPredatorAbab's exactPrimary); NaN when the revision kept none. The sampled
 * mean (ownWorkMs) reads 100 ms samples, one frame in six, and missed a spike frame that came every 16 (N-403: 0.91 ms
 * sampled against 3.11 ms exact).
 */
function exactWorkMs(worker, withExtra = false) {
  const e = worker?.exact;
  if (!e || !Number.isFinite(e.workMs)) return NaN;
  const work = e.workMs + (withExtra && Number.isFinite(e.extraMs) ? e.extraMs : 0);
  return work > 0 ? work : 0;
}

/** The suffix of a primary's exact-frame twin among extractMetrics' keys (N-407). */
export const EXACT_SUFFIX = '_EXACT';

/**
 * N-407: the summaries a row judges by. A primary whose exact-frame twin both sides have reads that; otherwise both
 * sides read the sampled mean, never one of each (a base revision whose workers keep no running totals has no twin).
 * @param {object} baseSum summarizeRuns of the base side
 * @param {object} hypSum summarizeRuns of the hypothesis side
 * @param {string[]} primaryKeys
 * @returns {{ base: object, hyp: object, exact: string[] }} the summaries with the chosen stats under each primary's
 *   own key, and the primaries that read exact
 */
export function rowEstimates(baseSum, hypSum, primaryKeys) {
  const base = { ...baseSum };
  const hyp = { ...hypSum };
  const exact = [];
  for (const key of primaryKeys || []) {
    const b = baseSum?.[key + EXACT_SUFFIX];
    const h = hypSum?.[key + EXACT_SUFFIX];
    if (Number.isFinite(b?.median) && Number.isFinite(h?.median)) {
      base[key] = b;
      hyp[key] = h;
      exact.push(key);
    }
  }
  return { base, hyp, exact };
}

/**
 * The scoreboard's keys from one run's report. Each `<worker>_STEP_MS` is that worker's own work (ownWorkMs), as in
 * runPredatorAbab; `WAIT_MS` and `<worker>_WAIT_MS` keep the waits; `physics_loadPct` is the raw step's share of the
 * frame. Exported for its tests.
 */
export function extractMetrics(report) {
  const workers = report.workers || [];
  const pick = (pred) => workers.find(pred);
  const physicsW = pick((w) => w.id === 'physics' || w.type === 'physics');
  const logic0W = pick((w) => w.id === 'logic0');
  // A report of a revision before the misc worker's rename names it 'particle' (workerKinds.mjs).
  const miscW = pick((w) => workerKind(w.id) === 'misc' || workerKind(w.type) === 'misc');
  const preRenderW = pick((w) => w.id === 'preRender' || w.type === 'preRender');
  const pixiW = pick((w) => w.id === 'renderer' || w.type === 'pixi' || w.id === 'pixi' || w.type === 'renderer');
  // LW-6: the lighting worker (a scene with shadows or walls): the shadows' pack and the walls' sweep are its.
  const lightingW = pick((w) => w.id === 'lighting' || w.type === 'lighting');
  const physics = avgOf(physicsW);
  const logic0 = avgOf(logic0W);
  const misc = avgOf(miscW);
  const preRender = avgOf(preRenderW);
  const pixi = avgOf(pixiW);
  const lighting = avgOf(lightingW);
  // M4. WAIT_MS is the largest per-worker value: pre-render never blocks on a
  // sibling, so its own WAIT_MS (what this read before) is 0 by construction.
  // Logic waits in query claims and results, physics between burst queries.
  let waitMax = 0;
  for (const w of workers) {
    const v = avgOf(w).WAIT_MS ?? 0;
    if (v > waitMax) waitMax = v;
  }
  let spatialMax = null;
  // N-407: the slowest spatial worker by its exact-frame mean, NaN when any spatial worker kept no running totals.
  let spatialExact = -Infinity;
  for (const w of workers) {
    if (!String(w.id || '').startsWith('spatial')) continue;
    const exact = exactWorkMs(w);
    spatialExact = Number.isFinite(exact) && !Number.isNaN(spatialExact) ? Math.max(spatialExact, exact) : NaN;
    const step = ownWorkMs(avgOf(w));
    if (!spatialMax || step > spatialMax.STEP_MS) {
      spatialMax = { id: w.id, STEP_MS: step, NEIGHBOR_MS: avgOf(w).NEIGHBOR_MS ?? 0, NEIGHBORS_REUSED: avgOf(w).NEIGHBORS_REUSED ?? 0 };
    }
  }
  return {
    BODY_COUNT: physics.BODY_COUNT ?? 0,
    AWAKE_COUNT: physics.AWAKE_COUNT ?? 0,
    BODY_MOVED_COUNT: physics.BODY_MOVED_COUNT ?? 0,
    HEAP_USED_KB: physics.HEAP_USED_KB ?? 0,
    VISIBLE_PARTICLES: pixi.VISIBLE_PARTICLES ?? 0,
    ACTIVE_BULLETS: misc.ACTIVE_BULLETS ?? 0,
    ACTIVE_DECORATIONS: misc.ACTIVE_DECORATIONS ?? 0,
    ENTITIES_PROCESSED: logic0.ENTITIES_PROCESSED ?? 0,
    MARK_ACTIVE: logic0.MARK_ACTIVE ?? 0,
    NEIGHBORS_REUSED: spatialMax?.NEIGHBORS_REUSED ?? 0,
    physics_STEP_MS: ownWorkMs(physics, true),
    logic0_STEP_MS: ownWorkMs(logic0),
    logic0_RAYCAST_MS: logic0.RAYCAST_MS ?? 0,
    logic0_RAYCAST_COUNT: logic0.RAYCAST_COUNT ?? 0,
    misc_STEP_MS: ownWorkMs(misc),
    preRender_STEP_MS: ownWorkMs(preRender),
    lighting_STEP_MS: lightingW ? ownWorkMs(lighting) : 0,
    // LW-6: the light's timers are the lighting worker's; a revision before it (an A/B across LW-6) had them in pre-render.
    VISIBILITY_MS: lighting.VISIBILITY_MS ?? preRender.VISIBILITY_MS ?? 0,
    COLLECT_MS: preRender.COLLECT_MS ?? 0,
    EMIT_MS: preRender.EMIT_MS ?? 0,
    SORT_MS: preRender.SORT_MS ?? 0,
    SPRITE_PACK_MS: preRender.SPRITE_PACK_MS ?? 0,
    SHADOW_Q_MS: lighting.SHADOW_Q_MS ?? preRender.SHADOW_Q_MS ?? 0,
    // E-29. STAMP_LIGHTS_MS is contained in SHADOW_Q_MS; do not sum them.
    STAMP_LIGHTS_MS: lighting.STAMP_LIGHTS_MS ?? preRender.STAMP_LIGHTS_MS ?? 0,
    // LW-6: the lighting worker's packs thrown away (a slot rewritten under the scan) and the rows' age the renderer drew.
    PACKS_DROPPED: lighting.PACKS_DROPPED ?? 0,
    LIGHT_ROWS_AGE: pixi.LIGHT_ROWS_AGE ?? 0,
    // E-37. COMPUTED / SERVICED is the flowfield LRU miss rate. Both are needed: the
    // miss count alone makes a warm cache look free.
    FLOWFIELDS_COMPUTED: misc.FLOWFIELDS_COMPUTED ?? 0,
    FLOWFIELDS_SERVICED: misc.FLOWFIELDS_SERVICED ?? 0,
    PATHS_COMPUTED: misc.PATHS_COMPUTED ?? 0,
    WAIT_MS: waitMax,
    physics_WAIT_MS: physics.WAIT_MS ?? 0,
    // E-56: sync queries answered between steps run outside physics STEP_MS.
    physics_QUERY_WAKE_MS: physics.QUERY_WAKE_MS ?? 0,
    logic0_WAIT_MS: logic0.WAIT_MS ?? 0,
    RENDER_QUEUE_SIZE: preRender.RENDER_QUEUE_SIZE ?? 0,
    VISIBLE_ENTITIES: preRender.VISIBLE_ENTITIES ?? 0,
    pixi_STEP_MS: ownWorkMs(pixi),
    // DX-LIGHT3D load keys of the shadow scenes (runPredatorAbab reads them already; the scoreboard skips a key it lacks).
    GPU_CASTERS: pixi.GPU_CASTERS ?? 0,
    GPU_SHADOW_LIGHTS: pixi.GPU_SHADOW_LIGHTS ?? 0,
    // DX-GPUDECALS: the decals the renderer stamps and keeps (RENDERER_STATS).
    DECAL_STAMPS: pixi.DECAL_STAMPS ?? 0,
    DECAL_LANDING_CANDIDATES: pixi.DECAL_LANDING_CANDIDATES ?? 0,
    DECAL_PAGES: pixi.DECAL_PAGES ?? 0,
    DECAL_PAGES_STAMPED: pixi.DECAL_PAGES_STAMPED ?? 0,
    DECAL_PAGES_IN_FRAME: pixi.DECAL_PAGES_IN_FRAME ?? 0,
    DECAL_TILES: pixi.DECAL_TILES ?? 0,
    DECAL_TILES_DRAWN: pixi.DECAL_TILES_DRAWN ?? 0,
    DECAL_TILES_RECYCLED: pixi.DECAL_TILES_RECYCLED ?? 0,
    DECAL_MB: pixi.DECAL_MB ?? 0,
    DECAL_STAMPS_DROPPED: pixi.DECAL_STAMPS_DROPPED ?? 0,
    SCENERY_COUNT: pixi.SCENERY_COUNT ?? 0,
    MESH_FILL_INSTANCES: pixi.MESH_FILL_INSTANCES ?? 0,
    MESH_RT_DRAWS: pixi.MESH_RT_DRAWS ?? 0,
    spatialMax_STEP_MS: spatialMax?.STEP_MS ?? 0,
    // N-407: the primaries' exact-frame twins (rowEstimates reads them when both sides have them).
    physics_STEP_MS_EXACT: exactWorkMs(physicsW, true),
    logic0_STEP_MS_EXACT: exactWorkMs(logic0W),
    misc_STEP_MS_EXACT: exactWorkMs(miscW),
    preRender_STEP_MS_EXACT: exactWorkMs(preRenderW),
    pixi_STEP_MS_EXACT: exactWorkMs(pixiW),
    spatialMax_STEP_MS_EXACT: spatialMax && Number.isFinite(spatialExact) ? spatialExact : NaN,
    spatialMax_NEIGHBOR_MS: spatialMax?.NEIGHBOR_MS ?? 0,
    physics_loadPct: workerLoadPct(physics.STEP_MS ?? 0),
  };
}

/** `opts.root` runs the runner from that tree (a baseline worktree); default is the working tree. */
export function runIntegratedOnce(scene, outPath, opts) {
  const root = opts.root || repoRoot;
  const args = [
    integratedRunnerAt(root),
    '--src',
    '--scene',
    scene.path,
    '--scene-export',
    scene.exportName,
    '--warmup-ms',
    String(opts.warmupMs),
    '--duration-ms',
    String(opts.durationMs),
    '--output',
    outPath,
  ];
  if (opts.headed) args.push('--headed');
  if (!opts.detailedStats) args.push('--no-collect-detailed-stats');
  if (opts.query) args.push('--query', String(opts.query).replace(/^\?/, ''));
  if (opts.extraArgs) args.push(...opts.extraArgs);
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

/** About how long a headed run's window was minimized (runIntegratedWorkerBenchmark's windowState); 0 when not. */
export function minimizedMsOf(report) {
  return Number(report?.metadata?.windowState?.minimizedMs) || 0;
}

/**
 * One run of the integrated benchmark, again after a Playwright failure (once) or after a run whose window
 * was minimized: on 2026-10-23 such runs read 4–18 % one-sided deltas on workers the change could not
 * reach. Three minimized runs in a row fail the sitting.
 */
export function runIntegratedWithRetry(scene, outPath, opts) {
  let failed = 0;
  let hidden = 0;
  for (;;) {
    let report;
    try {
      report = runIntegratedOnce(scene, outPath, opts);
    } catch (e) {
      // N-254: a scene that failed while booting fails the same way again: no second run (its error is in the output).
      if (e?.status === BOOT_FAILURE_EXIT) {
        return { ok: false, error: `the scene failed while booting (${String(e.message || e)})`, retried: failed > 0, bootFailure: true };
      }
      failed++;
      if (failed > 1) return { ok: false, error: String(e.message || e), retried: true };
      console.warn(`Playwright fail; retry 1x (${e.message || e})`);
      continue;
    }
    const ms = minimizedMsOf(report);
    if (ms <= 0) return { ok: true, report, retried: failed + hidden > 0 };
    hidden++;
    if (hidden >= 3) return { ok: false, error: `the window was minimized in ${hidden} runs in a row (about ${ms} ms in the last): keep it visible`, retried: true };
    console.warn(`The window was minimized for about ${ms} ms: this run does not count, running it again`);
  }
}

/** Headed 5×25/18 only if the feature id is in --headed-only; else catalog scene.headed. */
export function sceneWantsHeaded(scene, args, featureId) {
  if (!scene) return false;
  if (args.headlessAll) return false;
  if (args.headedOnly) return args.headedOnly.includes(featureId);
  return Boolean(scene.headed);
}

export function measureSceneSide(label, scene, args, outDir, featureId, root = repoRoot) {
  const headed = sceneWantsHeaded(scene, args, featureId);
  const runs = headed ? args.runs : args.stressRuns;
  const warmupMs = headed ? args.warmupMs : args.stressWarmupMs;
  const durationMs = headed ? args.durationMs : args.stressDurationMs;
  // DX-SCORELOAD: a scene's own query (its load knob at a calibrated value, scoreboardLoads) on every run of both sides.
  const benchOpts = { warmupMs, durationMs, headed, detailedStats: Boolean(args.detailedStats), root, query: scene.query || null };
  const rows = [];
  for (let r = 0; r < runs; r++) {
    const out = path.join(outDir, `${label}-r${r}.json`);
    const res = runIntegratedWithRetry(scene, out, benchOpts);
    if (!res.ok) return { ok: false, error: res.error, rows };
    rows.push(extractMetrics(res.report));
  }
  return { ok: true, rows, summary: summarizeRuns(rows), headed, runs, warmupMs, durationMs };
}

function lookupPath(obj, dotted) {
  if (!dotted) return null;
  let cur = obj;
  for (const part of dotted.split('.')) {
    if (cur == null) return null;
    cur = cur[part];
  }
  return typeof cur === 'number' ? cur : null;
}

export { lookupPath };

/**
 * The number at `opsKey`, or throw. No fallback to "some other case": a missing
 * key used to score a different function without anyone noticing.
 */
export function pickOpsWithKey(json, opsKey) {
  const named = lookupPath(json, opsKey);
  if (typeof named === 'number' && Number.isFinite(named)) return named;
  throw new Error(`kernel JSON has no finite number at ${opsKey}`);
}

/**
 * Run a kernel script from `root` (default working tree). One discarded
 * process first: the first timed case after a cold start is often slow
 * (compute results.0 once looked −30% while n=512 matched).
 */
export function runKernelScript(scriptRel, outPath, root = repoRoot, extraArgs = []) {
  const script = path.join(root, scriptRel);
  const warmPath = outPath.replace(/\.json$/i, '-warm.json');
  execFileSync(process.execPath, [script, '--output', warmPath, ...extraArgs], { cwd: root, stdio: 'inherit' });
  execFileSync(process.execPath, [script, '--output', outPath, ...extraArgs], { cwd: root, stdio: 'inherit' });
  return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

/** `ownOptions`: the caller's own, which it reads itself. */
export function parseMeasureArgs(argv, extras = {}, ownOptions = []) {
  const out = {
    runs: 5,
    stressRuns: 2,
    warmupMs: DEFAULT_WARMUP_MS,
    durationMs: DEFAULT_DURATION_MS,
    stressWarmupMs: 8000,
    stressDurationMs: 10000,
    vs: '0695a8d',
    only: null,
    skipKernels: false,
    skipScenes: false,
    skipLockstep: false,
    skipNode: false,
    headlessAll: false,
    headedOnly: null,
    detailedStats: false,
    smoke: false,
    noRecheck: false,
    ...extras,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--runs' && argv[i + 1]) out.runs = Math.max(1, parseInt(argv[++i], 10) || 5);
    else if (a === '--vs' && argv[i + 1]) out.vs = String(argv[++i]);
    else if (a === '--only' && argv[i + 1]) {
      out.only = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--headed-only' && argv[i + 1]) {
      out.headedOnly = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--warmup-ms' && argv[i + 1]) out.warmupMs = parseInt(argv[++i], 10) || out.warmupMs;
    else if (a === '--duration-ms' && argv[i + 1]) out.durationMs = parseInt(argv[++i], 10) || out.durationMs;
    else if (a === '--skip-kernels') out.skipKernels = true;
    else if (a === '--skip-scenes') out.skipScenes = true;
    else if (a === '--skip-lockstep') out.skipLockstep = true;
    else if (a === '--skip-node') out.skipNode = true;
    // --full-rev: the --vs worktree holds the whole revision (its scenes, demos and kernel scripts too), not only its
    // src/: for an API change, where each side's scenes are written in its own API.
    else if (a === '--full-rev') out.fullRev = true;
    else if (a === '--headless') out.headlessAll = true;
    else if (a === '--detailed-stats') out.detailedStats = true;
    else if (a === '--no-recheck') out.noRecheck = true;
    // DX-SCORELOAD: a loads file from calibrateScoreboardLoads.mjs (each row's load knob for this machine).
    else if (a === '--loads' && argv[i + 1]) out.loads = String(argv[++i]);
    else if (a === '--smoke') {
      out.smoke = true;
      out.runs = 1;
      out.stressRuns = 1;
      out.warmupMs = 5000;
      out.durationMs = 4000;
      out.stressWarmupMs = 4000;
      out.stressDurationMs = 4000;
    } else if (a.startsWith('--') && !ownOptions.includes(a)) refuseOption(a);
  }
  return out;
}

const COUNT_KEYS = new Set([
  'BODY_COUNT',
  'AWAKE_COUNT',
  'BODY_MOVED_COUNT',
  'VISIBLE_PARTICLES',
  'ACTIVE_BULLETS',
  'ACTIVE_DECORATIONS',
  'ENTITIES_PROCESSED',
  'MARK_ACTIVE',
  'RENDER_QUEUE_SIZE',
  'VISIBLE_ENTITIES',
  'NEIGHBORS_REUSED',
  'HEAP_USED_KB',
  'logic0_RAYCAST_COUNT',
  'DECAL_STAMPS',
  'DECAL_LANDING_CANDIDATES',
  'DECAL_PAGES',
  'DECAL_PAGES_STAMPED',
  'DECAL_PAGES_IN_FRAME',
  'DECAL_TILES',
  'DECAL_TILES_DRAWN',
  'DECAL_TILES_RECYCLED',
  'DECAL_MB', // MB, shown as a plain number
  'DECAL_STAMPS_DROPPED',
  'MESH_FILL_INSTANCES',
  'MESH_RT_DRAWS',
]);

export function metricKind(key) {
  if (key === 'kernel' || key.endsWith('_ops') || /ops/i.test(key)) return 'ops';
  if (/loadPct/i.test(key)) return 'pct';
  if (COUNT_KEYS.has(key) || /_COUNT$/.test(key)) return 'count';
  return 'ms';
}

export function fmtStat(stat, kind = 'ms') {
  if (!stat || !Number.isFinite(stat.median)) return 'n/a';
  const cv = Number.isFinite(stat.cv) ? ` (cv ${(stat.cv * 100).toFixed(1)}%)` : '';
  if (kind === 'count') return `${stat.median.toFixed(1)}${cv}`;
  if (kind === 'ops') return `${stat.median.toFixed(0)} ops/s${cv}`;
  if (kind === 'pct') return `${stat.median.toFixed(1)}%${cv}`;
  return `${stat.median.toFixed(3)} ms${cv}`;
}

export function fmtDeltaPct(d) {
  if (d == null || !Number.isFinite(d)) return 'n/a';
  return `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`;
}

export function explainHit(hit) {
  const d = hit.deltaPct;
  const dTxt = fmtDeltaPct(d);
  if (hit.higherBetter) {
    if (d == null) return `${hit.metric}: no comparable ops.`;
    if (d >= SPEED_PCT) {
      return `${hit.metric} rose ${dTxt} (more ops/s is cheaper). It crosses the +3% threshold.`;
    }
    if (d <= -SPEED_PCT) {
      return `${hit.metric} fell ${dTxt} (fewer ops/s is more expensive). It crosses the −3% threshold.`;
    }
    return `${hit.metric} ${dTxt}: within 3%, a tie.`;
  }
  const kind = metricKind(hit.metric);
  const unit = kind === 'count' ? '' : ' ms';
  const b = Number.isFinite(hit.base) ? hit.base.toFixed(3) + unit : 'n/a';
  const h = Number.isFinite(hit.hyp) ? hit.hyp.toFixed(3) + unit : 'n/a';
  if (d == null) return `${hit.metric}: no comparable median.`;
  if (d >= SPEED_PCT) {
    return `${hit.metric} went from ${b} to ${h} (${dTxt}). More milliseconds is more expensive. It crosses the +3% threshold, so the row is WORSE.`;
  }
  if (d <= -SPEED_PCT) {
    return `${hit.metric} went from ${b} to ${h} (${dTxt}). Fewer milliseconds is cheaper. It crosses the −3% threshold, so there is a speed keep.`;
  }
  return `${hit.metric} went from ${b} to ${h} (${dTxt}): within 3%, a tie.`;
}

export function renderCompareTable(base, hyp, keys) {
  const lines = ['| Metric | baseline | current tree | delta |', '|---------|----------|--------------|-------|'];
  for (const key of keys) {
    const b = base?.[key];
    const h = hyp?.[key];
    if (!b && !h) continue;
    const kind = metricKind(key);
    const d = pctDelta(h?.median, b?.median);
    lines.push(`| ${key} | ${fmtStat(b, kind)} | ${fmtStat(h, kind)} | ${fmtDeltaPct(d)} |`);
  }
  return lines.join('\n');
}

export function sceneMetricKeys(feature, scenePair) {
  const extra = [
    'BODY_COUNT',
    'AWAKE_COUNT',
    'VISIBLE_PARTICLES',
    'ACTIVE_BULLETS',
    'ACTIVE_DECORATIONS',
    'ENTITIES_PROCESSED',
    'MARK_ACTIVE',
    'RENDER_QUEUE_SIZE',
    'VISIBLE_ENTITIES',
    'NEIGHBORS_REUSED',
    'HEAP_USED_KB',
    'physics_STEP_MS',
    'logic0_STEP_MS',
    'misc_STEP_MS',
    'spatialMax_STEP_MS',
    'preRender_STEP_MS',
    'lighting_STEP_MS',
    'COLLECT_MS',
    'EMIT_MS',
    'VISIBILITY_MS',
    'pixi_STEP_MS',
    'DECAL_STAMPS',
    'DECAL_LANDING_CANDIDATES',
    'DECAL_TILES_DRAWN',
    'DECAL_MB',
    'SCENERY_COUNT',
    'MESH_FILL_INSTANCES',
    'MESH_RT_DRAWS',
    'physics_loadPct',
  ];
  const want = [...(feature?.load || []), ...(feature?.primary || []), ...extra];
  const seen = new Set();
  const keys = [];
  for (const k of want) {
    if (seen.has(k)) continue;
    seen.add(k);
    if (scenePair?.base?.[k] || scenePair?.hyp?.[k]) keys.push(k);
  }
  return keys;
}

export { writeJson, pctDelta, median, DEFAULT_DURATION_MS, DEFAULT_WARMUP_MS };

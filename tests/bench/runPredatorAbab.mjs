#!/usr/bin/env node
/**
 * Product gate for one hypothesis: Predator headed, A B A B …, A = baseline
 * worktree (working tree with the hypothesis files swapped back), B = working
 * tree. Every worker kind is watched, not only the one the change touched.
 *
 *   node tests/bench/runPredatorAbab.mjs --name L1 \
 *     --override src/workers/logicWorker.js=tests/results/hyp-baselines/L1.logicWorker.js
 *   node tests/bench/runPredatorAbab.mjs --name X1 --override ... --pairs 4 --owner pixi
 *   node tests/bench/runPredatorAbab.mjs --name branch-vs-main --vs main --pairs 8
 *   node tests/bench/runPredatorAbab.mjs --name X2 --vs 1cbc02b1 --hyp-rev HEAD --owner preRender
 *
 * --owner <LOAD_KEY> (FLOWFIELDS_COMPUTED, say): the claim is a throughput, higher is better, as with
 * `--owner presented`: KEPT when it rises ≥ 3 % in ≥ 75 % of the pairs, REGRESSION when it falls as much; it
 * is the claim, so it is left out of the load-drift check (a deadline-bound worker's STEP_MS cannot fall).
 *
 * --hyp-rev <rev>: B is src/ from that revision in a worktree of its own, not the working tree, so
 * edits in the main folder while the sitting runs (another session's, an agent's) cannot reach it;
 * `--vs X --hyp-rev X` is an A/A of two directories.
 *
 * --full-rev: the --vs and --hyp-rev worktrees check out their whole revision (its dist/, its runner and scenes)
 * instead of its src/ alone, so with weedBundle in --query one revision's shipped bundle is timed against another's
 * (`--vs <rev> --hyp-rev HEAD --full-rev --query weedBundle=weed.prod.bundle.esm.min.js`). Without it a side serves
 * the runner's demos/, stress scenes and dist/, so a sitting whose side differs from the runner's tree in its scene's
 * folder (or in dist/ under weedBundle) stops and asks for --full-rev (N-278); other such differences are listed.
 *
 * --headless: every run without a window (headed is the protocol; see opts.headed).
 *
 * --early: after 2 pairs the sitting stops when the result is unmistakable, else it runs the rest of --pairs:
 * every judged kind ≥ +6 % in both pairs is a regression; the owner ≤ −6 % in both, with no other judged kind ≥ +3 % in
 * both, decides the speed reading; every judged kind within ±2 % in both pairs is a clean gate (earlyStop). Twice
 * the 3 % bar in every pair, so two pairs suffice only for effects well past a scene's noise.
 *
 * --pool: the --vs and --hyp-rev sides check out in two fixed worktrees (../weed-ab/pool-a and pool-b) that every
 * sitting reuses, instead of two made and removed per sitting (about 2 minutes saved; revWorktree.mjs).
 * --pool-swap: with --pool, side A checks out in pool-b and side B in pool-a (N-694: whether an A/A's side B reads
 * slower because of its directory or of its side).
 *
 * --keep-worktrees: the --vs and --hyp-rev worktrees stay after the sitting (by default each is removed once no live
 * process holds it: revWorktree.mjs).
 *
 * Predator's sittings start from a save by default (E-210, `--restore auto`): every run plays the same moment of one
 * battle instead of a battle of its own, so the load keys match and the workers' run-to-run spread is the code's, not
 * the fight's (N-232). The save is tests/results/restore/predator-<key>.weedsave, one per scene, shared query and save
 * format, made once by sceneSaveMaker (the runner's tree, AUTO_SAVE_SECONDS into the scene) and reused by every later
 * sitting with the same key; `--restore-new` makes it again. `--fresh` plays fresh battles (the scene's start, which a
 * change to the start or to spawning needs). When the two sides read different save formats, the sitting warns and
 * plays fresh battles.
 *
 * --restore <file>: both sides start the scene from that save (E-210; tests/bench/sceneSaveMaker.mjs makes one in
 * mid-play), copied into each side's tree and named to the page as ?restore=, so the two measure the same moment of
 * an emergent scene instead of two runs that drifted apart.
 *
 * --aa <name>[,<name>]: the session's A/A sittings of this scene (their tests/results/predator-abab/<name>/summary.json),
 *   pooled: each worker kind's detection limit, 2.5 times the spread of its A/A paired deltas over the square root of
 *   this sitting's pairs (HOW_WE_MEASURE rule 7), raw and against the other workers. A keep or a regression must then
 *   also clear it (the against-others reading where the kind has one, the reading HOW_WE_MEASURE says resolves a
 *   Predator change); a delta inside it is neither. Printed beside each kind. Two A/As of Predator crowd=2.5 on
 *   2026-11-14 read pre-render -6.3 % and +4.7 % on identical code, both past the 3 % bar (R-1044, R-1046).
 *   With --decide-only it re-judges a sitting already run.
 *
 * --query-a <q>, --query-b <q>: scene parameters for one side only, on top of --query (a key the side names
 * replaces the shared one). Without --hyp-rev, both sides then run the --vs worktree: one build, one
 * directory, the runtime switch the only difference (`--vs HEAD --query-a pixelDepth=0` times the scene without
 * pixel depth against with it).
 *
 * --js-flags-a <flags>, --js-flags-b <flags>: V8 flags for one side (E-243: `--vs HEAD --js-flags-b --no-maglev` times
 * the same code with and without Maglev). Both sides then run the installed Chrome (the bench runs a side with V8 flags
 * in Playwright's Chromium otherwise), and like --query-a/-b they need --vs (one build).
 *
 * --channel chromium: both sides in Playwright's Chromium instead of the installed Chrome. On a laptop with two GPUs it
 * may get the other one: on the owner's PC the installed Chrome draws on the GTX 1650 and Playwright's Chromium on the
 * AMD APU, a second integrated GPU for a GPU A/B (E-502).
 *
 * Verdict per kind: median of the paired deltas (B−A)/A. REGRESSION if any
 * kind is ≥ +3 % and its cv is ≤ 10 % (or it is the owner kind), if the frames
 * the page presents (main-thread FPS) drop ≥ 3 % in ≥ 75 % of the pairs, or a
 * load key drifts more than 5 %. KEPT (product) if the owner kind is ≤ −3 %, or
 * with `--owner presented` if the presented frames rise ≥ 3 %.
 * Otherwise NEUTRAL: with a kernel win that is `kept (kernel, product-neutral)`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

import { DEFAULT_DURATION_MS, DEFAULT_WARMUP_MS } from './benchmarkDefaults.mjs';
import { median, pctDelta, writeJson } from './featureTournamentLib.mjs';
import { cv, repoRoot, runIntegratedWithRetry } from './measureLib.mjs';
import { workerKind } from './workerKinds.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { ensureOverlayWorktree, ensureRevWorktree, keepRevWorktrees, srcOnlyGapCheck } from './revWorktree.mjs';
import { pruneTestResults } from './pruneTestResults.mjs';

export const PREDATOR_SCENE = {
  key: 'predator',
  path: '/demos/predatorScene/predatorScene.js',
  exportName: 'PredatorScene',
  headed: true,
  kind: 'gameplay',
};

/**
 * The gate was written for Predator only, and that was fine while every
 * hypothesis was about Predator. H-14 is not: its home is `spawnStormScene`,
 * because `spawnStorm` is the row that actually exercises the spawn list and
 * Predator barely spawns. Hardcoding one scene would have meant either measuring
 * H-14 in the wrong scene or writing a second, worse sitting harness.
 *
 * So the scene is a flag now. The gate, the decision rule and the counterbalanced
 * ordering are unchanged - only the scene moves.
 */
/**
 * The population the scene was asked to run.
 *
 * Read from BOTH `--query` and any query left on the scene path. With `--query`
 * - which is the form that actually works, see F-07 - the parameters live in
 * `args.query` and `scene.path` is bare, so reading the path alone would report
 * 0 and silently degrade every probe to presence-only. That is the same class of
 * bug as the original one: a check that cannot fail is worse than no check.
 */
function expectedPopulation(scene, args) {
  const sources = [];
  if (args && typeof args.query === 'string' && args.query) sources.push(args.query);
  const p = scene?.path || '';
  if (p.includes('?')) sources.push(p.slice(p.indexOf('?')));
  for (const src of sources) {
    const params = new URLSearchParams(src);
    for (const key of ['sprites', 'decorations', 'entities']) {
      const raw = params.get(key);
      const n = raw ? parseInt(raw, 10) : NaN;
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

export function resolveScene(args) {
  const scenePath = args.scene ? String(args.scene) : null;
  const exportName = args['scene-export']
    ? String(args['scene-export'])
    : scenePath
      ? String(scenePath).split('/').pop().replace(/\.js$/, '')
      : null;

  if (!scenePath && !args['scene-export']) return PREDATOR_SCENE;

  const key = String(scenePath || exportName).replace(/[^a-z0-9]+/gi, '-');
  return {
    key,
    path: scenePath ?? `/tests/bench/stressScenes/${exportName}.js`,
    exportName: exportName ?? key,
    // Stress scenes are catalogued `kind: 'stress'`, which is what puts the 3 ms
    // floor and the 8 ms campaign floor on any STEP_MS verdict.
    headed: true,
    kind: 'stress',
    explicit: true,
  };
}

/**
 * N-278: stop a sitting whose srcOnly sides would run the runner's copy of their scene (revWorktree.mjs
 * srcOnlyGapCheck), and name the other served files they take from the runner's tree.
 * @param {Array<{ label: string, srcOnlyGaps?: string[] }>} sides
 * @param {{ path: string }} scene
 * @param {{ query?: string, queryA?: string, queryB?: string }} opts
 */
export function refuseSrcOnlyGaps(sides, scene, opts) {
  const query = [opts.query, opts.queryA, opts.queryB].filter(Boolean).join('&');
  const { refuse, warn } = srcOnlyGapCheck(sides, scene.path, query);
  if (warn.length) {
    console.log(`srcOnly sides serve these files from the runner's tree, not from their revision:\n  ${warn.join('\n  ')}`);
  }
  if (refuse.length) {
    throw new Error(
      `N-278: a side's revision differs from the runner's tree in the files its scene serves (${refuse.join(', ')}), ` +
        'and a srcOnly side would run the runner\'s copies. Pass --full-rev: each side checks out its whole revision.',
    );
  }
}

import { checkProbe } from './hypothesisProbes.mjs';
// The denominator floor. Sourced from the harness rather than re-declared here,
// so the number in HOW_WE_MEASURE.md and the number in the gate cannot drift
// apart. This import was missing when the floor was first added - and nothing
// noticed, because the probe refusal path returns before decideAbab runs, so the
// broken branch had never been executed by a real sitting.
import { STEP_MS_FLOOR } from './benchmarkDefaults.mjs';

// LW-5: 'lighting' is 0 on a side without the lighting worker (a scene without shadows or walls, a revision before
// it), so its base median is under STEP_MS_FLOOR there and it is reported, not judged.
// A report of a revision before the misc worker's rename names it 'particle': read as 'misc' (workerKinds.mjs).
const KINDS = ['logic', 'spatial', 'physics', 'renderer', 'misc', 'preRender', 'lighting'];
const LOAD_KEYS = [
  'BODY_COUNT',
  'GPU_CASTERS',
  'GPU_SHADOW_LIGHTS',
  'VISIBLE_PARTICLES',
  // F-06. The probe keys. Without these the gate cannot tell whether a
  // hypothesis's own code path ran, and `spritePackStressScene` demonstrated
  // why that matters: it produced VISIBLE_ENTITIES of 734 and then 11 139 -
  // non-zero, plausible, and both wrong - while STEP_MS looked healthy.
  //
  // A probe that needs a key the gate never collected would silently never fire,
  // which is worse than having no probe at all.
  'VISIBLE_ENTITIES',
  'ENTITIES_PROCESSED',
  // The key the misc worker actually publishes. DECORATIONS_ACTIVE, written
  // from the sound of it, matched nothing and stayed listed beside this one
  // until review D3, looking gated and never gating.
  'ACTIVE_DECORATIONS',
  // DX-GPUDECALS: the ring records the renderer drew (Predator's blood and hits), the work the decal stamp is given.
  'DECAL_STAMPS',
  // ACTIVE_AUDIO_SLOTS was listed here too, but audio slots live in
  // SoundManager's metrics, which the bench report does not carry (review D3).
  // An audio hypothesis has to collect them before it can gate on them.
  // F-07 / the two-pack-sites finding. packSpriteLayer runs in preRender, and
  // RENDER_QUEUE_SIZE is what actually feeds it - measured equal to
  // VISIBLE_ENTITIES on spritePackStressScene but equal by coincidence, not by
  // contract. Probing the upstream key would break the day they diverge.
  'RENDER_QUEUE_SIZE',
  // E-37. Nav load. A nav hypothesis (E-11/E-12/E-14) changes only what the particle
  // worker does with flowfields; without these keys the gate cannot tell "my code ran"
  // from "the cache was warm and nothing happened", which is the same blind spot
  // VISIBLE_ENTITIES was added for.
  'FLOWFIELDS_COMPUTED',
  'FLOWFIELDS_SERVICED',
  'PATHS_COMPUTED',
];

/**
 * Per-worker sub-timers, extracted as `<kind>_<KEY>`.
 *
 * These are what a hypothesis's `metric` is resolved against. STEP_MS sums
 * collect + emit + sort + pack, and EMIT_MS is bimodal (a full emit or a
 * pose-only persistence shortcut, ~1.3 ms apart on an 8 ms base). At 4 pairs a
 * single unrelated bimodal term can decide a verdict on its own - which is how
 * H-02 came back REGRESSION while the sub-timer holding its change had moved
 * +3.3 % in 2 of 4 pairs.
 */
const SUB_TIMERS = [
  'COLLECT_MS',
  'EMIT_MS',
  'SPRITE_PACK_MS',
  // E-29. Sub-timers of the critical path, added once the phases had timers to
  // report. STAMP_LIGHTS_MS is contained in SHADOW_Q_MS - naming it as a metric is
  // fine, reading the two as additive is not.
  'STAMP_LIGHTS_MS',
  'SORT_MS',
  'SHADOW_Q_MS',
  'CUSTOM_LAYER_MS',
  'VISIBILITY_MS',
  'SPRITES_MS',
  'QUEUE_MS',
  'PRESENT_MS',
  'LIGHTS_MS',
  'SHADOWS_MS',
];
// Predator emits ~100 particles. DECAL_STAMPS sits at a handful a frame (it was DECAL_TILES_DIRTY, near one tile, before
// DX-GPUDECALS). A 5% band on a count that small is one stamp of rounding. Mute only when BOTH medians
// are under the floor. One side at or above the floor is a normal 5% check,
// so 100 particles versus 5000 still fails.
// The nav keys (E-37) likewise: Predator computes a flow field about once per window, so in the
// E-78 sitting (2026-10-22) one flow field in one baseline run of twelve (0.03 a frame, median 0
// on both sides) read as a 245 % cv and failed a pair the change could not reach. A nav
// hypothesis runs NavStress, far above one a frame, where the band and the cv apply.
/**
 * Presented frames: the main thread's rAF rate, which runs at the rate the compositor
 * produces frames. E-82 is why it is judged: Pixi's step fell 76 % while the page
 * went from 55 to 44 frames a second, because a GPU-bound scene then got more frames
 * submitted than it could finish. No worker's STEP_MS shows that.
 */
const PRESENTED_KEY = 'MAIN_FPS';
/**
 * N-121: frames drawn, Pixi's frames over the window's length. In a scene the GPU bounds Pixi draws fewer frames than
 * the page runs, and the page's own frames wait on the GPU: meshUploadStressScene drew 22 % more frames while MAIN_FPS
 * fell 12 % and the guard printed REGRESSION. Where Pixi draws under GPU_BOUND of the page's rate the guard judges the
 * frames drawn; at the page's rate (E-82's case: the page fell while Pixi kept up) it judges MAIN_FPS as before.
 */
const DRAWN_KEY = 'DRAWN_FPS';
/**
 * HOW_WE_MEASURE tool 9: the browser's process CPU (every process, the OS's CPU time) over the window, a presented
 * frame. Reported beside the presented frames, not judged: a change that moves work between workers or adds one
 * declares it.
 */
const CPU_FRAME_KEY = 'PROCESS_CPU_MS_FRAME';
const GPU_BOUND = 0.9;

const LOAD_GATE_MIN = { VISIBLE_PARTICLES: 1000, DECAL_STAMPS: 8, FLOWFIELDS_COMPUTED: 1, FLOWFIELDS_SERVICED: 1, PATHS_COMPUTED: 1 };
/**
 * A throughput owner's family: the keys that move with it when it does, muted from the load-drift check with
 * it. The serviced flowfields are the computed ones plus the cache hits (E-37): with every request a miss, as
 * in navStress, they are the same count.
 */
const THROUGHPUT_FAMILY = { FLOWFIELDS_COMPUTED: ['FLOWFIELDS_SERVICED'] };

// HOW_WE_MEASURE: a load key outside 5% fails the pair. A coefficient of
// variation at or above 50% fails the pair. The band does not widen with cv.
const LOAD_GATE_BAND_PCT = 5;
/**
 * E-210: a key whose count is the battle's own chance, not the work a side was given: DECAL_STAMPS counts the stamps
 * blood and hits made (it counted the tiles they dirtied, DECAL_TILES_DIRTY, before DX-GPUDECALS), and two runs of identical code read it -24 % from fresh battles and -11 % from one save
 * (cv 19 %) on 2026-11-21, so a 5 % band failed every Predator battle sitting on it alone. Its band is wide enough
 * for that and still catches a side that stamps far less or far more.
 */
const LOAD_GATE_BAND_PCT_BY_KEY = { DECAL_STAMPS: 25 };
const LOAD_CV_FAIL = 0.5;
/**
 * N-674: the battle's own load, and the kinds it drives. Predator's sittings start from one save, but the fight
 * drifts from it: physics' awake bodies read 2 660 to 13 596 in one A/A of identical code (2026-12-15), and physics'
 * own step followed them (4.2 to 7.8 ms). Side B woke more bodies in 4 of 4 pairs of two A/As and 3 of 4 of a third,
 * which read physics 15 to 17 % worse on B for that alone. Each key is collected per pair; when the two sides' medians
 * differ by more than BATTLE_BAND_PCT, the kinds it drives are reported, not judged. The sitting is not failed: every
 * other kind's verdict stands. A physics claim belongs on a physics stress scene anyway (HOW_WE_MEASURE).
 */
const BATTLE_KEYS = { AWAKE_COUNT: ['physics', 'spatial'] };
const BATTLE_BAND_PCT = 25;
/** What each pair's metrics carry beyond the step times: the load keys and the battle keys. */
const COLLECTED_KEYS = [...LOAD_KEYS, ...Object.keys(BATTLE_KEYS)];

/**
 * A worker's primary over the window from its running totals (src/util/frameTotals.js): STEP_MS minus WAIT_MS,
 * plus QUERY_WAKE_MS on physics (sync queries answered between steps), HOW_WE_MEASURE "What counts as faster".
 */
function exactPrimary(kind, exact) {
  return exact.workMs + (kind === 'physics' ? exact.extraMs : 0);
}

/**
 * Max STEP_MS per worker kind plus the load keys.
 *
 * `<kind>_STEP_MS_EXACT` is the primary over every frame of the window, when every worker of that kind kept
 * running totals; `<kind>_STEP_MS_SAMPLED` is the mean of the 100 ms samples of STEP_MS, one frame in six.
 * `<kind>_STEP_MS` is the exact one when there is one. decideAbab reads exact only when every pair has it on
 * both sides (a baseline revision older than the totals has none).
 */
export function predatorMetrics(report) {
  const out = {};
  for (const kind of KINDS) {
    out[`${kind}_STEP_MS`] = 0;
    out[`${kind}_STEP_MS_SAMPLED`] = 0;
  }
  const exactWorst = {};
  const exactMissing = new Set();
  for (const w of report.workers || []) {
    const kind = w.type === 'pixi' ? 'renderer' : workerKind(w.type);
    if (!KINDS.includes(kind)) continue;
    if (!w.exact) {
      exactMissing.add(kind);
      continue;
    }
    const primary = exactPrimary(kind, w.exact);
    if (!exactWorst[kind] || primary > exactWorst[kind].primary) exactWorst[kind] = { primary, exact: w.exact };
  }
  for (const [kind, worst] of Object.entries(exactWorst)) {
    if (exactMissing.has(kind)) continue;
    out[`${kind}_STEP_MS_EXACT`] = worst.primary;
    out[`${kind}_P95_MS`] = worst.exact.p95Ms;
    out[`${kind}_FRAMES`] = worst.exact.frames;
  }
  // Generic, not a hand-listed if-chain.
  //
  // The hand-listed version was a landmine: I added ACTIVE_DECORATIONS,
  // RENDER_QUEUE_SIZE and the other probe keys to LOAD_KEYS but not to the
  // extractor, so they read as undefined, became 0 through `?? 0`, and the H-10
  // probe refused the verdict with "ACTIVE_DECORATIONS is 0" - on a run whose own
  // output said `Scene parameters in effect: decorations=65000` and
  // `particle: STEP_MS 1.362` (the misc worker's, by its old name). The refusal machinery worked; the data feeding it
  // did not exist.
  //
  // Extracting every LOAD_KEYS entry from the worker's own average means a key
  // added to the list is collected on the next run, with no second edit to
  // forget. Keys the worker does not publish stay absent rather than becoming a
  // confident zero.
  const published = {};
  for (const w of report.workers || []) {
    const avg = w.statsSamplesAverage || {};
    const kind = w.type === 'pixi' ? 'renderer' : workerKind(w.type);
    const key = `${kind}_STEP_MS_SAMPLED`;
    if (key in out && (avg.STEP_MS ?? 0) > out[key]) out[key] = avg.STEP_MS;
    for (const lk of COLLECTED_KEYS) {
      if (lk in avg) published[lk] = Math.max(published[lk] ?? 0, avg[lk]);
    }
  }
  for (const lk of COLLECTED_KEYS) if (lk in published) out[lk] = published[lk];
  for (const kind of KINDS) {
    const exact = out[`${kind}_STEP_MS_EXACT`];
    out[`${kind}_STEP_MS`] = Number.isFinite(exact) ? exact : out[`${kind}_STEP_MS_SAMPLED`];
  }
  // Presented frames: the main thread's frames over the window's length when counted, else the sampled mean.
  const mainFps = report.mainThread?.averageFPS;
  const mainFpsExact = report.mainThread?.exactFPS;
  if (Number.isFinite(mainFps)) out[`${PRESENTED_KEY}_SAMPLED`] = mainFps;
  if (Number.isFinite(mainFpsExact)) out[`${PRESENTED_KEY}_EXACT`] = mainFpsExact;
  if (Number.isFinite(mainFpsExact)) out[PRESENTED_KEY] = mainFpsExact;
  else if (Number.isFinite(mainFps)) out[PRESENTED_KEY] = mainFps;
  // N-121: Pixi's frames drawn over the window.
  const windowMs = report.measurementDurationMs;
  if (Number.isFinite(out.renderer_FRAMES) && windowMs > 0) out[DRAWN_KEY] = out.renderer_FRAMES / (windowMs / 1000);
  // HOW_WE_MEASURE tool 9: the browser's process CPU a presented frame over the window (runIntegratedWorkerBenchmark).
  const cpuMs = report.processCpu?.cpuMs;
  if (Number.isFinite(cpuMs) && Number.isFinite(out[PRESENTED_KEY]) && out[PRESENTED_KEY] > 0 && windowMs > 0) {
    out[CPU_FRAME_KEY] = cpuMs / (out[PRESENTED_KEY] * (windowMs / 1000));
  }

  // Sub-timers, namespaced by worker kind so two workers can publish the same
  // one without colliding (`preRender_EMIT_MS` is not `renderer_EMIT_MS`).
  for (const w of report.workers || []) {
    const avg = w.statsSamplesAverage || {};
    const kind = w.type === 'pixi' ? 'renderer' : workerKind(w.type);
    for (const t of SUB_TIMERS) {
      if (t in avg) out[`${kind}_${t}`] = avg[t];
    }
  }
  return out;
}

/** `--query` with one side's parameters on top: a key the side names replaces the shared one. */
/** The argument after `flag` on the command line, as typed ("" when absent): V8 flags start with --. */
function rawArgValue(flag) {
  const argv = process.argv;
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? String(argv[at + 1]).trim() : '';
}

export function sideQuery(shared, side) {
  const base = String(shared || '').replace(/^\?/, '');
  if (!side) return base;
  const out = new URLSearchParams(base);
  for (const [k, v] of new URLSearchParams(String(side).replace(/^\?/, ''))) out.set(k, v);
  // Lists stay readable (a=x,y); the page's URLSearchParams reads either form.
  return out.toString().replace(/%2C/gi, ',');
}

function parseOverrides(raw) {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out = {};
  for (const item of list) {
    const eq = String(item).indexOf('=');
    if (eq < 0) throw new Error(`--override expects rel=path, got ${item}`);
    out[item.slice(0, eq)] = path.resolve(item.slice(eq + 1));
  }
  return out;
}

// Review M9. What a sitting's pairs were measured with. --append pools new
// pairs with old ones, which is only a median of one measurement when the
// metric set, scene, protocol, baseline and both trees are the same.
/** E-210: how far into the scene --restore auto's save is taken (Predator's battle has started by then). */
export const AUTO_SAVE_SECONDS = 20;

/** The save format a tree reads (src/core/save/entitySaveSnapshot.js), or null. */
function saveFormatOf(root) {
  try {
    const m = /export const SAVE_FORMAT_VERSION = (\d+)/.exec(fs.readFileSync(path.join(root, 'src/core/save/entitySaveSnapshot.js'), 'utf8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * E-210: --restore auto's save for a sitting of `scene` with this shared query: made by sceneSaveMaker when missing
 * (or with remake), reused otherwise. null when the trees read different save formats: fresh battles then.
 * @param {{ key: string, path: string, exportName: string }} scene
 * @param {string} query the sitting's shared query (no restore= in it)
 * @param {string[]} roots the sides' trees
 * @param {boolean} [remake]
 * @returns {string | null}
 */
export function autoRestoreSave(scene, query, roots, remake = false) {
  const formats = [...new Set([repoRoot, ...roots].map(saveFormatOf))];
  if (formats.length !== 1 || formats[0] == null) {
    console.warn(`--restore auto: the trees read save formats ${formats.join(', ')}: fresh battles, no save`);
    return null;
  }
  // "sprite names": saves made since b8223c71 hold their sprites' names and survive a re-baked atlas; the ones before
  // held raw atlas ids, which 6b000fce's re-baked Predator atlas pointed at other sprites (no trees, houses as squares).
  const key = createHash('sha1').update(`${scene.path}|${scene.exportName}|${query}|format ${formats[0]}|sprite names`).digest('hex').slice(0, 12);
  const file = path.join(repoRoot, 'tests/results/restore', `${scene.key}-${key}.weedsave`);
  if (remake || !fs.existsSync(file)) {
    console.log(`--restore auto: making ${file} (${scene.exportName} after ${AUTO_SAVE_SECONDS} s, query "${query}")`);
    execFileSync(process.execPath, [
      path.join(repoRoot, 'tests/bench/sceneSaveMaker.mjs'), '--scene', scene.path, '--export', scene.exportName,
      '--seconds', String(AUTO_SAVE_SECONDS), '--query', query, '--output', file,
    ], { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  } else {
    // A save in use is not a stale result (pruneTestResults removes what a week did not touch).
    const now = new Date();
    fs.utimesSync(file, now, now);
  }
  return file;
}

function sittingStamp(scene, opts, args, baseline, hypSide = null) {
  const git = (argv, encoding) => execFileSync('git', argv, { cwd: repoRoot, encoding, maxBuffer: 1 << 28 });
  return {
    schema: { kinds: KINDS, loadKeys: LOAD_KEYS, subTimers: SUB_TIMERS, presented: PRESENTED_KEY, primary: 'exact-or-sampled' },
    scene: { path: scene.path, exportName: scene.exportName },
    protocol: {
      headed: opts.headed,
      detailedStats: opts.detailedStats,
      warmupMs: opts.warmupMs,
      durationMs: opts.durationMs,
      query: opts.query,
      queryA: opts.queryA,
      queryB: opts.queryB,
      extraArgs: opts.extraArgs,
    },
    vs: args.vs ? { rev: String(args.vs), sha: baseline.sha } : null,
    hypRev: hypSide ? { rev: hypSide.rev, sha: hypSide.sha } : null,
    fullRev: Boolean(args['full-rev']),
    overrides: baseline.overrides ?? null,
    // B is the working tree, and A is built from its HEAD: both change with these.
    tree: {
      head: git(['rev-parse', 'HEAD'], 'utf8').trim(),
      diff: createHash('sha1').update(git(['diff', 'HEAD', '--binary'], 'buffer')).digest('hex'),
    },
  };
}

/**
 * The table row an --owner names. The Pixi worker's type is 'pixi' but its row is 'renderer', so `--owner pixi` (this
 * file's own example) matched no row: the owner's regressions passed as noise and it could earn no KEPT.
 * @param {string|null} owner
 */
export function ownerRow(owner) {
  if (owner == null) return null;
  const kind = workerKind(String(owner));
  return kind === 'pixi' ? 'renderer' : kind;
}

/**
 * Recompute a written sitting's verdict from its own recorded inputs: the
 * top-level owner and the probe's metric, as the runner writes them. One
 * function for --decide-only and readjudicateAbab, which used to read
 * protocol.owner / protocol.metric, fields nothing writes (review M9).
 */
export function redecide(summary, owner = null, limits = null) {
  return decideAbab(
    summary.pairs,
    ownerRow(owner ?? summary.owner ?? summary.decision?.owner ?? null),
    summary.probe?.metric ?? summary.decision?.metric ?? null,
    limits,
  );
}

/**
 * --aa: the named A/A sittings' pairs, pooled, and the limits they give a sitting of nPairs pairs. Warns when an A/A ran
 * another scene or query than this sitting (its spread then describes another regime).
 * @param {string} names comma-separated sitting names under tests/results/predator-abab
 * @param {number} nPairs
 * @param {null | { scene?: unknown, query?: string }} [stamp] this sitting's stamp, to compare
 */
export function loadAaLimits(names, nPairs, stamp = null) {
  const list = String(names).split(',').map((x) => x.trim()).filter(Boolean);
  const pooled = [];
  for (const n of list) {
    const file = path.join(repoRoot, 'tests/results/predator-abab', n, 'summary.json');
    if (!fs.existsSync(file)) throw new Error(`--aa: no sitting ${n} (${file})`);
    const aa = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (stamp && aa.stamp) {
      for (const key of ['scene', 'query']) {
        if (JSON.stringify(aa.stamp[key] ?? null) !== JSON.stringify(stamp[key] ?? null)) {
          console.warn(`--aa: ${n} ran another ${key} than this sitting; its limits describe that one`);
        }
      }
    }
    pooled.push(...aa.pairs);
  }
  return { names: list, limits: detectionLimits(pooled, nPairs) };
}

/** The stamp fields where an earlier sitting differs; empty when its pairs may be pooled. */
export function appendMismatches(prev, stamp) {
  if (!prev || !prev.stamp) return ['stamp (the earlier sitting was written before --append checked one)'];
  const out = [];
  for (const k of Object.keys(stamp)) {
    if (JSON.stringify(prev.stamp[k] ?? null) !== JSON.stringify(stamp[k] ?? null)) out.push(k);
  }
  return out;
}

/**
 * Which of a pair's keys a sitting reads: `<base>_EXACT` when every side of every pair has it, else
 * `<base>_SAMPLED` when every side has that, else `<base>` (sittings written before the totals).
 */
export function sittingKey(pairs, base) {
  const all = (key) => pairs.length > 0 && pairs.every((p) => Number.isFinite(p.A?.[key]) && Number.isFinite(p.B?.[key]));
  if (all(`${base}_EXACT`)) return { key: `${base}_EXACT`, source: 'exact' };
  if (all(`${base}_SAMPLED`)) return { key: `${base}_SAMPLED`, source: 'sampled' };
  return { key: base, source: 'sampled' };
}

/**
 * --early's look after its first pairs: why the sitting can stop, or null to go on. A kind is judged when its base median
 * clears the floor; each of its deltas must clear the bar (twice the 3 % keep and regression bars, ±2 % for a clean gate).
 * With --aa limits (for this many pairs), a stop on a keep or a regression must also clear the kind's limit.
 * @param {Array<{A: object, B: object}>} pairs
 * @param {string|null} owner
 * @param {object|null} [limits] detectionLimits for pairs.length
 * @returns {string|null}
 */
export function earlyStop(pairs, owner, limits = null) {
  if (pairs.length < 2) return null;
  const decision = decideAbab(pairs, owner, null, limits);
  const judged = Object.entries(decision.kinds).filter(([, k]) => k.interpretable && k.deltas.length === pairs.length);
  if (!judged.length) return null;
  const all = (k, test) => k.deltas.every(test);
  const worse = judged.filter(([, k]) => all(k, (d) => d >= 6) && clearsLimit(k, k.limit ?? null, 1));
  if (worse.length) return `${worse.map(([n]) => n).join(', ')} at least +6 % in every pair`;
  const own = owner ? judged.find(([n]) => n === owner) : null;
  if (own && all(own[1], (d) => d <= -6) && clearsLimit(own[1], own[1].limit ?? null, -1)
    && !judged.some(([n, k]) => n !== owner && all(k, (d) => d >= 3))) {
    return `${owner} at least -6 % in every pair, no other kind +3 % in every pair`;
  }
  if (judged.every(([, k]) => all(k, (d) => Math.abs(d) <= 2))) return 'every judged kind within ±2 % in every pair';
  return null;
}

/** Sample standard deviation (n - 1). */
function spread(values) {
  const n = values.length;
  if (n < 2) return null;
  let mean = 0;
  for (const v of values) mean += v;
  mean /= n;
  let ss = 0;
  for (const v of values) ss += (v - mean) * (v - mean);
  return Math.sqrt(ss / (n - 1));
}

/**
 * HOW_WE_MEASURE rule 7: each worker kind's detection limit from A/A pairs (identical code on both sides), for a sitting of
 * nPairs pairs: 2.5 x the spread (sample standard deviation) of the A/A's paired deltas / sqrt(nPairs), raw and against
 * the other judged kinds. A kind the A/A could not judge (under the floor) gets none.
 * @param {Array<{A: object, B: object}>} aaPairs the A/A sittings' pairs, pooled
 * @param {number} nPairs
 */
export function detectionLimits(aaPairs, nPairs) {
  const d = decideAbab(aaPairs, null);
  const root = Math.sqrt(Math.max(1, nPairs));
  const limits = {};
  for (const [kind, k] of Object.entries(d.kinds)) {
    // A kind muted for the battle's drift still has a limit: that drift is the A/A's spread, which the limit is for.
    if (!k.interpretable && !k.battle) continue;
    const raw = spread(k.deltas);
    if (raw === null) continue;
    const rel = k.againstOthers ? spread(k.againstOthers.deltas) : null;
    limits[kind] = {
      aaPairs: k.deltas.length,
      aaMedianPct: k.pairedDeltaPct,
      spreadPct: raw,
      limitPct: (2.5 * raw) / root,
      againstSpreadPct: rel,
      againstLimitPct: rel === null ? null : (2.5 * rel) / root,
    };
  }
  return limits;
}

/**
 * Whether kind k's move clears its detection limit in the direction `sign` (-1 cheaper, +1 dearer): its against-others
 * median past the against-others limit where both exist, else its raw median past the raw limit. True without a limit.
 */
export function clearsLimit(k, limit, sign) {
  if (!limit) return true;
  if (k.againstOthers && limit.againstLimitPct !== null) return sign * k.againstOthers.medianPct > limit.againstLimitPct;
  return sign * k.pairedDeltaPct > limit.limitPct;
}

export function decideAbab(pairs, owner, metric = null, limits = null) {
  const kinds = {};
  for (const kind of KINDS) {
    const { key, source } = sittingKey(pairs, `${kind}_STEP_MS`);
    const a = pairs.map((p) => p.A[key]);
    const b = pairs.map((p) => p.B[key]);
    const deltas = pairs.map((p) => pctDelta(p.B[key], p.A[key])).filter(Number.isFinite);
    const baseMedian = median(a);
    const pairedDeltaPct = median(deltas);
    // Denominator floor, from `docs/HOW_WE_MEASURE.md` line 79: "Below that,
    // 3 percent is timer noise: 3 percent of 0.3 ms is 9 us."
    //
    // This exists because of a real bad verdict, not a hypothetical one. The
    // H-14 sitting reported `spatial` at -21.0% on a baseMedian of 0.238 ms and
    // it read as a candidate win. But 21% of 0.238 ms is 0.05 ms: that worker
    // does 1.4% of a frame's worth of work, and the "win" is noise being
    // dressed as a result. A percentage on a sub-millisecond base has no
    // interpretation regardless of how many pairs agree.
    //
    // Below the floor a kind is still reported - the numbers are real and hiding
    // them would be worse - but it is `interpretable: false`, so it can neither
    // be counted as a regression nor earn a KEPT verdict. The owner is held to
    // the same rule: an idle owner cannot be shown to have been improved.
    const interpretable = baseMedian >= STEP_MS_FLOOR;
    kinds[kind] = {
      source,
      key,
      baseMedian,
      hypMedian: median(b),
      pairedDeltaPct,
      deltas,
      worseFraction: deltas.length ? deltas.filter((d) => d > 0).length / deltas.length : 0,
      cvBase: cv(a),
      cvHyp: cv(b),
      interpretable,
      belowFloorPct: interpretable ? null : ((baseMedian / STEP_MS_FLOOR) * 100).toFixed(1),
      againstOthers: null,
      battle: null,
    };
  }
  // N-674: a kind whose load is the battle's own chance is not judged when the two sides' battles differ.
  const battle = {};
  for (const [key, driven] of Object.entries(BATTLE_KEYS)) {
    if (!pairs.length || !pairs.every((p) => Number.isFinite(p.A?.[key]) && Number.isFinite(p.B?.[key]))) continue;
    const base = median(pairs.map((p) => p.A[key]));
    const hyp = median(pairs.map((p) => p.B[key]));
    const deltaPct = base > 0 ? pctDelta(hyp, base) : hyp > 0 ? null : 0;
    const differs = deltaPct === null || Math.abs(deltaPct) > BATTLE_BAND_PCT;
    battle[key] = { base, hyp, deltaPct, bandPct: BATTLE_BAND_PCT, differs, driven };
    if (!differs) continue;
    const said = `${key} ${deltaPct === null ? `0 -> ${hyp}` : `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}%`}`;
    for (const kind of driven) {
      if (!kinds[kind]?.interpretable) continue;
      kinds[kind].interpretable = false;
      kinds[kind].battle = said;
    }
  }
  // Each judged kind against the median of the other judged kinds in the same pair (HOW_WE_MEASURE's drift
  // rule, read per pair). The session's A/A of 2026-10-24 swung every worker 5–15 % together from run to run;
  // this reading cancels what a whole run shares. Reported beside the verdict, which it does not change. The
  // owner is left out of every other kind's reference: its own move is the change's, not the run's.
  const judged = KINDS.filter((k) => kinds[k].interpretable);
  for (const kind of judged) {
    const others = judged.filter((k) => k !== kind && k !== owner);
    if (others.length < 2) continue;
    const rel = [];
    for (const p of pairs) {
      const own = pctDelta(p.B[kinds[kind].key], p.A[kinds[kind].key]);
      const od = others.map((k) => pctDelta(p.B[kinds[k].key], p.A[kinds[k].key])).filter(Number.isFinite);
      if (Number.isFinite(own) && od.length >= 2) rel.push(own - median(od));
    }
    if (rel.length) {
      kinds[kind].againstOthers = {
        deltas: rel,
        medianPct: median(rel),
        lowerFraction: rel.filter((d) => d < 0).length / rel.length,
      };
    }
  }
  if (limits) for (const kind of KINDS) kinds[kind].limit = limits[kind] ?? null;
  const load = {};
  const reasons = [];
  const muted = [];
  for (const key of LOAD_KEYS) {
    const av = [];
    const bv = [];
    for (const p of pairs) {
      if (p.A && Object.prototype.hasOwnProperty.call(p.A, key) && Number.isFinite(p.A[key])) av.push(p.A[key]);
      if (p.B && Object.prototype.hasOwnProperty.call(p.B, key) && Number.isFinite(p.B[key])) bv.push(p.B[key]);
    }
    if (av.length === 0 && bv.length === 0) continue;
    const a = av.length ? median(av) : null;
    const b = bv.length ? median(bv) : null;
    const cvA = av.length ? cv(av) : 0;
    const cvB = bv.length ? cv(bv) : 0;
    const noise = Math.max(Number.isFinite(cvA) ? cvA : 0, Number.isFinite(cvB) ? cvB : 0);
    const floor = LOAD_GATE_MIN[key] ?? 0;
    const bothPresent = av.length === pairs.length && bv.length === pairs.length;
    const belowFloor = bothPresent && a < floor && b < floor;
    const band = LOAD_GATE_BAND_PCT_BY_KEY[key] ?? LOAD_GATE_BAND_PCT;
    const entry = {
      base: a,
      hyp: b,
      deltaPct: a > 0 ? pctDelta(b, a) : null,
      cvBase: Number.isFinite(cvA) ? cvA : 0,
      cvHyp: Number.isFinite(cvB) ? cvB : 0,
      noisePct: noise * 100,
      bandPct: band,
      belowFloor,
      gated: !belowFloor,
      mutedBy: belowFloor ? 'floor' : null,
    };
    load[key] = entry;
    if (belowFloor) continue;
    // The owner's own key is the claim, not the load (see --owner <LOAD_KEY>), and so are the keys that move with it.
    if (key === owner || (THROUGHPUT_FAMILY[owner] || []).includes(key)) {
      entry.gated = false;
      entry.mutedBy = key === owner ? 'owner' : 'owner family';
      continue;
    }
    if (!bothPresent) {
      reasons.push(`load ${key} missing`);
      continue;
    }
    if (noise >= LOAD_CV_FAIL) reasons.push(`load ${key} cv ${(noise * 100).toFixed(1)}%`);
    if (a === 0 && b !== 0) reasons.push(`load ${key} 0 -> ${b}`);
    else if (entry.deltaPct != null && Math.abs(entry.deltaPct) > band) {
      reasons.push(`load ${key} ${entry.deltaPct.toFixed(1)}%`);
    }
  }
  // A paired median of +3 % from 8 scattered pairs is not a regression by
  // itself: it also has to be consistent (≥ 75 % of the pairs worse).
  const CONSISTENT = 0.75;
  const regress = [];
  const noisy = [];
  const belowFloor = [];
  for (const [kind, k] of Object.entries(kinds)) {
    // The floor is checked before the delta, not after it.
    //
    // `docs/HOW_WE_MEASURE.md:79` is explicit: below the floor "the pair FAILS.
    // Do not keep, drop, or tie on the delta." A kind under the floor is reported
    // and excluded, whatever its percentage says. The H-14 sitting is the reason:
    // `spatial` at -21.0 % on a 0.238 ms base read as a candidate win, and 21 %
    // of 0.238 ms is 0.05 ms of work in a 16.7 ms frame - noise with a sign.
    if (!k.interpretable) {
      belowFloor.push(k.battle
        ? `${kind} ${k.baseMedian.toFixed(3)} → ${k.hypMedian.toFixed(3)} ms, the battles differ (${k.battle}, band ±${BATTLE_BAND_PCT}%) - reported, not judged`
        : `${kind} ${k.baseMedian.toFixed(3)} ms base, below the ${STEP_MS_FLOOR} ms floor - reported, not judged`);
      continue;
    }
    if (!(k.pairedDeltaPct >= 3)) continue;
    const quiet = Math.max(k.cvBase, k.cvHyp) <= 0.1;
    const consistent = k.worseFraction >= CONSISTENT;
    const tag = `${kind} +${k.pairedDeltaPct.toFixed(1)}% (${Math.round(k.worseFraction * k.deltas.length)}/${k.deltas.length} pairs worse, cv ${(Math.max(k.cvBase, k.cvHyp) * 100).toFixed(0)}%)`;
    const inside = limits && !clearsLimit(k, k.limit, 1);
    if (consistent && (quiet || kind === owner) && !inside) regress.push(tag);
    else noisy.push(`${tag}${inside ? ', within the detection limit' : ''}, not blocking`);
  }
  // Higher is better here. Judged only when every pair has it (sittings written
  // before it was collected are re-decided without it).
  let presented = null;
  let presentedOther = null;
  const mainKey = sittingKey(pairs, PRESENTED_KEY);
  const everyPair = (key) => pairs.length > 0 && pairs.every((p) => Number.isFinite(p.A?.[key]) && Number.isFinite(p.B?.[key]));
  // N-121: frames drawn decide where Pixi draws under GPU_BOUND of the page's rate on either side.
  const gpuBound = everyPair(DRAWN_KEY) && everyPair(mainKey.key)
    && Math.min(median(pairs.map((p) => p.A[DRAWN_KEY] / p.A[mainKey.key])),
      median(pairs.map((p) => p.B[DRAWN_KEY] / p.B[mainKey.key]))) < GPU_BOUND;
  const presentedKey = gpuBound ? { key: DRAWN_KEY, source: 'drawn' } : mainKey;
  const otherKey = gpuBound ? mainKey : (everyPair(DRAWN_KEY) ? { key: DRAWN_KEY, source: 'drawn' } : null);
  const framesOf = (key) => {
    const deltas = pairs.map((p) => pctDelta(p.B[key.key], p.A[key.key]));
    return {
      key: key.key,
      source: key.source,
      baseMedian: median(pairs.map((p) => p.A[key.key])),
      hypMedian: median(pairs.map((p) => p.B[key.key])),
      pairedDeltaPct: median(deltas),
      deltas,
      lowerFraction: deltas.filter((d) => d < 0).length / deltas.length,
      higherFraction: deltas.filter((d) => d > 0).length / deltas.length,
    };
  };
  if (otherKey !== null && everyPair(otherKey.key)) presentedOther = framesOf(otherKey);
  const processCpu = everyPair(CPU_FRAME_KEY) ? framesOf({ key: CPU_FRAME_KEY, source: 'cpu' }) : null;
  const fa = pairs.map((p) => p.A?.[presentedKey.key]).filter(Number.isFinite);
  const fb = pairs.map((p) => p.B?.[presentedKey.key]).filter(Number.isFinite);
  if (pairs.length && fa.length === pairs.length && fb.length === pairs.length) {
    const deltas = pairs.map((p) => pctDelta(p.B[presentedKey.key], p.A[presentedKey.key]));
    presented = {
      key: presentedKey.key,
      source: presentedKey.source,
      baseMedian: median(fa),
      hypMedian: median(fb),
      pairedDeltaPct: median(deltas),
      deltas,
      lowerFraction: deltas.filter((d) => d < 0).length / deltas.length,
      higherFraction: deltas.filter((d) => d > 0).length / deltas.length,
      cvBase: cv(fa),
      cvHyp: cv(fb),
    };
    if (presented.pairedDeltaPct <= -3 && presented.lowerFraction >= CONSISTENT) {
      regress.push(
        `${gpuBound ? 'drawn' : 'presented'} frames ${presented.pairedDeltaPct.toFixed(1)}% (${Math.round(presented.lowerFraction * deltas.length)}/${deltas.length} pairs fewer)`,
      );
    }
  }
  // --owner <LOAD_KEY>: a throughput, judged like the presented frames (higher is better).
  let throughput = null;
  if (owner && LOAD_KEYS.includes(owner) && load[owner] && !load[owner].belowFloor) {
    const deltas = pairs.map((p) => pctDelta(p.B[owner], p.A[owner])).filter(Number.isFinite);
    if (deltas.length === pairs.length && pairs.length > 0) {
      throughput = {
        key: owner,
        baseMedian: load[owner].base,
        hypMedian: load[owner].hyp,
        pairedDeltaPct: median(deltas),
        deltas,
        higherFraction: deltas.filter((d) => d > 0).length / deltas.length,
        lowerFraction: deltas.filter((d) => d < 0).length / deltas.length,
      };
      if (throughput.pairedDeltaPct <= -3 && throughput.lowerFraction >= CONSISTENT) {
        regress.push(`${owner} ${throughput.pairedDeltaPct.toFixed(1)}% (${Math.round(throughput.lowerFraction * deltas.length)}/${deltas.length} pairs lower)`);
      }
    }
  }
  let verdict = 'NEUTRAL';
  const o = owner && owner !== 'presented' ? kinds[owner] : null;
  // An owner below the floor cannot earn a KEPT verdict. It is not that the
  // improvement is unmeasured - it is that the protocol forbids judging it, so
  // the honest verdict is NEUTRAL-with-reasons rather than a keep.
  const ownerJudged = o && o.interpretable;
  if (reasons.length) verdict = 'FAIL (load)';
  else if (!ownerJudged && o) verdict = o.battle ? 'NEUTRAL (the battles differ)' : 'NEUTRAL (below floor)';
  else if (regress.length) verdict = 'REGRESSION';
  else if (ownerJudged && o.pairedDeltaPct <= -3 && 1 - o.worseFraction >= CONSISTENT) {
    verdict = limits && !clearsLimit(o, o.limit, -1) ? 'NEUTRAL (within the detection limit)' : 'KEPT (product)';
  } else if (owner === 'presented' && presented && presented.pairedDeltaPct >= 3
    && presented.higherFraction >= CONSISTENT) {
    verdict = 'KEPT (product)';
  } else if (throughput && throughput.pairedDeltaPct >= 3 && throughput.higherFraction >= CONSISTENT) {
    verdict = 'KEPT (product)';
  }

  // The attributed verdict, on the sub-timer the change actually lives in.
  //
  // Reported alongside, never instead of: STEP_MS stays the protocol's primary
  // and the only thing that can say REGRESSION. This answers a different
  // question - "did the loop I touched move?" - and the two disagreeing is
  // itself the finding, as H-02's did.
  let attributed = null;
  if (metric && owner) {
    const mk = `${owner}_${metric}`;
    const a = pairs.map((p) => p.A[mk]).filter(Number.isFinite);
    const b = pairs.map((p) => p.B[mk]).filter(Number.isFinite);
    if (a.length && b.length) {
      const paired = pairs
        .map((p) => pctDelta(p.B[mk], p.A[mk]))
        .filter(Number.isFinite);
      const base = median(a);
      attributed = {
        key: mk,
        baseMedian: base,
        hypMedian: median(b),
        pairedDeltaPct: median(paired),
        worseFraction: paired.length
          ? paired.filter((d) => d > 0).length / paired.length
          : 0,
        cvBase: cv(a),
        cvHyp: cv(b),
        interpretable: base >= STEP_MS_FLOOR,
        belowFloorPct: base >= STEP_MS_FLOOR ? null : ((base / STEP_MS_FLOOR) * 100).toFixed(1),
      };
    }
  }

  return { verdict, owner, ownerJudged, metric, attributed, kinds, presented, presentedOther, processCpu, throughput, load, battle, reasons, muted, regress, noisy, belowFloor };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawOverrides = process.argv.flatMap((a, i, all) => (a === '--override' && all[i + 1] ? [all[i + 1]] : []));
  const name = String(args.name || 'hyp');
  const owner = args.owner ? ownerRow(args.owner) : null;
  const nPairs = Number(args.pairs ?? 4);
  const opts = {
    // --headless: no window (Chrome's headless mode draws on the GPU here: a GTX 1650 through D3D11 at 60 fps,
    // 2026-11-03). Not the protocol yet: HOW_WE_MEASURE's planned tool 3 wants a same-build sitting showing headless
    // and headed agree. The stamp records it, so --append never pools the two.
    headed: !args.headless,
    // Detailed stats are required whenever a hypothesis probe is in play.
    //
    // `preRenderWorker.reportFPS` ends with `if (!this.collectDetailedStats) return;`
    // before publishing COLLECT_MS, EMIT_MS and SPRITE_PACK_MS (RENDER_QUEUE_SIZE
    // was behind it too until review M1; it is published every frame now).
    // The gate used to pass `--no-collect-detailed-stats` unconditionally, which
    // made every preRender-keyed probe read a permanent zero and made the whole
    // depth breakdown disappear.
    //
    // The H-19 sitting refused with `RENDER_QUEUE_SIZE is 0` on a run whose own
    // `preRender: STEP_MS 6.375` matched a direct run of the same configuration
    // (6.863). The work was happening; the reporting was not. That is the harness
    // defeating its own check - and it would have produced a confident verdict
    // about an empty queue.
    //
    // H-10 escaped this only by luck: ACTIVE_DECORATIONS is published ABOVE the
    // gate in miscWorker, so it survived. One worker's layout, not a rule.
    detailedStats: Boolean(args.hyp),
    warmupMs: Number(args['warmup-ms'] ?? DEFAULT_WARMUP_MS),
    durationMs: Number(args['duration-ms'] ?? DEFAULT_DURATION_MS),
    query: typeof args.query === 'string' ? args.query : '',
    // The query each side runs with (--query plus --query-a or --query-b).
    queryA: sideQuery(typeof args.query === 'string' ? args.query : '', typeof args['query-a'] === 'string' ? args['query-a'] : ''),
    queryB: sideQuery(typeof args.query === 'string' ? args.query : '', typeof args['query-b'] === 'string' ? args['query-b'] : ''),
    // V8 flags for one side (--js-flags-a / --js-flags-b).
    // Read verbatim from argv: parseArgs takes a value that starts with -- for the next flag.
    jsFlagsA: rawArgValue('--js-flags-a'),
    jsFlagsB: rawArgValue('--js-flags-b'),
    // Canvas size, forwarded as extra args rather than as new options.
    //
    // `runIntegratedOnce` already accepts `extraArgs` and forwards them verbatim,
    // and `tests/bench/measureLib.mjs` is off-limits (it carries the Spanish
    // translation work), so the capability is added where it costs nothing
    // instead of in the shared library.
    //
    // This is not a convenience. The H-19 sitting ran at the 1920x1080 default
    // and the scene queued NOTHING - `RENDER_QUEUE_SIZE 0`, every sub-timer 0.000 -
    // while `preRender STEP_MS` still read 6.4-8.1 ms. At 3840x2160 the same
    // configuration queues 45 568. Without this flag the gate can only ever sit
    // against vehicles that happen to work at the default size, and a scene that
    // silently measures an empty queue is exactly what the probe is there to catch.
    extraArgs: [
      ...(args['canvas-width'] ? ['--canvas-width', String(Number(args['canvas-width']))] : []),
      ...(args['canvas-height'] ? ['--canvas-height', String(Number(args['canvas-height']))] : []),
      // The camera zoom the runner sets (min, or a number): adobeAnimateScene draws all 10 000
      // characters only at the minimum zoom, and saturates pre-render there.
      ...(args['camera-zoom'] ? ['--camera-zoom', String(args['camera-zoom'])] : []),
      // --browser firefox: both sides in the installed Firefox (stockFirefox.mjs); playwright-firefox for Playwright's.
      ...(args.browser ? ['--browser', String(args.browser)] : []),
      // E-197: --input-every <ms> moves the mouse that often in each run, so each side's renderer reports INPUT_LAG_MS.
      ...(args['input-every'] ? ['--input-every', String(Number(args['input-every']))] : []),
      // --channel chromium: both sides in Playwright's Chromium, which on a laptop with two GPUs may draw on the other
      // one (the owner's PC: the AMD APU, where the installed Chrome gets the GTX 1650; E-502).
      ...(args.channel ? ['--channel', String(args.channel)] : []),
    ],
  };
  const scene = resolveScene(args);
if (scene.explicit) {
  console.log(
    `scene: ${scene.exportName} (${scene.path}) - kind ${scene.kind}, so the 3 ms sample ` +
      'floor and the 8 ms campaign floor both apply to any STEP_MS verdict',
  );
  // Say so on every run. A reader of the transcript cannot otherwise tell whether
  // a zero sub-timer means "the work did not happen" or "detailed stats were off".
  console.log(
    `detailed stats: ${opts.detailedStats ? 'ON' : 'off'}` +
      (opts.detailedStats
        ? ' (required by --hyp: preRender gates RENDER_QUEUE_SIZE and the sub-timers behind it)'
        : ' (no --hyp, so no probe depends on them)'),
  );
}
const outDir = path.join(repoRoot, 'tests/results/predator-abab', name);
  fs.mkdirSync(outDir, { recursive: true });
  const summaryPath = path.join(outDir, 'summary.json');
  if (args['decide-only']) {
    const prev = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    const aaD = args.aa ? loadAaLimits(args.aa, prev.pairs.length, prev.stamp ?? null) : null;
    prev.decision = redecide(prev, owner, aaD ? aaD.limits : null);
    if (aaD) prev.decision.aa = aaD.names;
    writeJson(summaryPath, prev);
    printDecision(name, prev.decision);
    return;
  }
  if (args['keep-worktrees']) keepRevWorktrees();
  // Raw results not touched for a week go (they are not kept: the record holds the numbers).
  const stale = pruneTestResults({ days: 7 });
  if (stale.length) console.log(`removed ${stale.length} raw result entr${stale.length === 1 ? 'y' : 'ies'} older than 7 days from tests/results`);
  // --vs <rev>: A = src/ from that revision, everything else from the working tree.
  const fullRev = Boolean(args['full-rev']);
  const baseline = args.vs
    ? ensureRevWorktree(String(args.vs), { srcOnly: !fullRev, ...(args.pool ? { pool: args['pool-swap'] ? 'b' : 'a' } : {}) })
    : ensureOverlayWorktree(name, parseOverrides(rawOverrides));
  console.log(`baseline worktree ${baseline.root}`);
  // --hyp-rev <rev>: B from its own worktree, apart from the main folder (see the header).
  const hypSide = args['hyp-rev']
    ? ensureRevWorktree(String(args['hyp-rev']), { tag: 'b', srcOnly: !fullRev, ...(args.pool ? { pool: args['pool-swap'] ? 'a' : 'b' } : {}) })
    : null;
  // N-278: a srcOnly side serves the runner's scenes and bundles, not its revision's.
  if (!fullRev) refuseSrcOnlyGaps([{ label: 'A', ...baseline }, ...(hypSide ? [{ label: 'B', ...hypSide }] : [])], scene, opts);
  // Per-side queries without --hyp-rev: B runs A's worktree, so the two sides are one build.
  const perSide = opts.queryA !== opts.queryB || opts.jsFlagsA !== opts.jsFlagsB;
  if (perSide && !hypSide && !args.vs) {
    throw new Error('--query-a/--query-b and --js-flags-a/-b compare one build: pass --vs <rev> (both sides run its worktree), or --hyp-rev too.');
  }
  if (opts.jsFlagsA || opts.jsFlagsB) console.log(`side A V8 flags "${opts.jsFlagsA}", side B V8 flags "${opts.jsFlagsB}" (both in the installed Chrome)`);
  const hypRoot = hypSide ? hypSide.root : perSide ? baseline.root : repoRoot;
  if (hypSide) console.log(`hypothesis worktree ${hypSide.root}`);
  // E-210: the save each side starts from, in its own tree (the page fetches it from the tree it is served from).
  // Predator's sittings take --restore auto unless --fresh or --restore <file> says otherwise.
  const restoreArg = typeof args.restore === 'string' && args.restore
    ? args.restore
    : scene.path === PREDATOR_SCENE.path && !args.fresh ? 'auto' : null;
  const restoreFile = restoreArg === 'auto'
    ? autoRestoreSave(scene, opts.query || '', [baseline.root, hypRoot], Boolean(args['restore-new']))
    : restoreArg;
  if (restoreFile) {
    const source = path.resolve(restoreFile);
    if (!fs.existsSync(source)) throw new Error(`--restore: no such file ${source}`);
    const served = `tests/results/restore/${path.basename(source)}`;
    for (const root of new Set([baseline.root, hypRoot])) {
      const dest = path.join(root, served);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (path.resolve(dest) !== source) fs.copyFileSync(source, dest);
    }
    const restoreQuery = `restore=/${served}`;
    opts.queryA = opts.queryA ? `${opts.queryA}&${restoreQuery}` : restoreQuery;
    opts.queryB = opts.queryB ? `${opts.queryB}&${restoreQuery}` : restoreQuery;
    console.log(`both sides start from ${source}`);
  }
  else if (perSide) console.log('one build: both sides run the baseline worktree');
  if (perSide) console.log(`side A query "${opts.queryA}", side B query "${opts.queryB}"`);
  // --append: add pairs to the previous sitting of the same hypothesis, only when
  // that sitting was measured the same way (review M9).
  const stamp = sittingStamp(scene, opts, args, baseline, hypSide);
  let pairs = [];
  if (args.append && fs.existsSync(summaryPath)) {
    const prev = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    const differs = appendMismatches(prev, stamp);
    if (differs.length) {
      throw new Error(
        `--append refused: the earlier sitting differs in ${differs.join(', ')}. ` +
          'Its pairs measured something else; start a new sitting under another name.',
      );
    }
    pairs = prev.pairs;
  }
  const first = pairs.length;
  for (let p = first; p < first + nPairs; p++) {
    const pair = {};
    // Counterbalanced: odd pairs run B first, so drift inside a pair
    // (heat, background) does not always land on the same side.
    const order = p % 2 === 0 ? [['A', baseline.root], ['B', hypRoot]] : [['B', hypRoot], ['A', baseline.root]];
    for (const [side, root] of order) {
      console.log(`\n======== ${name} pair ${p + 1}/${first + nPairs} side ${side} ========`);
      const query = side === 'A' ? opts.queryA : opts.queryB;
      const sideFlags = side === 'A' ? opts.jsFlagsA : opts.jsFlagsB;
      const extraArgs = opts.jsFlagsA || opts.jsFlagsB
        ? [...opts.extraArgs, ...(sideFlags ? ['--js-flags', sideFlags] : []), ...(args.channel ? [] : ['--channel', 'chrome'])]
        : opts.extraArgs;
      const res = runIntegratedWithRetry(scene, path.join(outDir, `${side}-p${p}.json`), { ...opts, root, query, extraArgs });
      if (!res.ok) throw new Error(`${side} p${p}: ${res.error}`);
      pair[side] = predatorMetrics(res.report);
    }
    pairs.push(pair);
    if (args.early && p === first + 1) {
      const why = earlyStop(pairs, owner, args.aa ? loadAaLimits(args.aa, pairs.length, stamp).limits : null);
      if (why) {
        console.log(`\n  --early: stopping after ${pairs.length} pairs (${why})`);
        break;
      }
      console.log(`\n  --early: not decided after ${pairs.length} pairs, running to ${first + nPairs}`);
    }
  }
  // F-06. Refuse the verdict when the hypothesis's own probe says its code path did
  // not run, or ran on a self-cancelling subset.
  //
  // This is placed BEFORE decideAbab on purpose. A sitting on a scene that
  // measured nothing produces NEUTRAL with a plausible cv, and that is
  // indistinguishable from a real negative result once it is written down - which
  // is how H-02's sitting came to be reported as "rejected" when it may only have
  // been invalid.
  //
  // `--hyp` names the hypothesis so its probe can be applied. Without it there is
  // nothing to check against and the sitting proceeds, which is the pre-existing
  // behaviour.
  const hyp = args.hyp ? String(args.hyp) : null;
  let probeVerdict = null;
  if (hyp) {
    const sample = pairs[0]?.A ?? {};
    probeVerdict = checkProbe(hyp, sample, expectedPopulation(scene, args));
    if (!probeVerdict.ok) {
      writeJson(summaryPath, {
        name,
        owner,
        hyp,
        protocol: { ...opts, pairs: pairs.length, order: 'AB BA AB BA' },
        pairs,
        probe: probeVerdict,
        decision: {
          verdict: 'INVALID',
          reason: `probe failed: ${probeVerdict.code}`,
          detail: probeVerdict.detail,
        },
      });
      console.error(`\n  REFUSING THE VERDICT - ${probeVerdict.code}`);
      console.error(`  ${probeVerdict.detail}`);
      console.error(
        '\n  This sitting is INVALID, not negative. Log it as "the vehicle is broken",\n' +
          '  not as a result. Fix the scene or the probe, then re-run.',
      );
      printDecision(name, { verdict: 'INVALID', reason: probeVerdict.code, detail: probeVerdict.detail });
      process.exitCode = 2;
      return;
    }
    if (probeVerdict.weak) {
      console.warn(`\n  WEAK PROBE: ${probeVerdict.detail}`);
    } else {
      console.log(`  probe ok: ${probeVerdict.detail}`);
    }
  }

  // --aa: the session's A/A sets each kind's detection limit (HOW_WE_MEASURE rule 7).
  const aaLimits = args.aa ? loadAaLimits(args.aa, pairs.length, stamp) : null;
  const decision = decideAbab(pairs, owner, probeVerdict?.metric ?? null, aaLimits ? aaLimits.limits : null);
  if (aaLimits) decision.aa = aaLimits.names;
  const summary = {
    name,
    owner,
    hyp,
    probe: probeVerdict,
    protocol: { ...opts, pairs: pairs.length, order: 'AB BA AB BA', seed: 123456 },
    vs: args.vs ? { rev: String(args.vs), sha: baseline.sha } : null,
    hypRev: hypSide ? { rev: hypSide.rev, sha: hypSide.sha } : null,
    overrides: baseline.overrides ?? null,
    stamp,
    pairs,
    decision,
  };
  writeJson(summaryPath, summary);
  printDecision(name, decision);
}

export function printDecision(name, decision) {
  console.log(`\n======== ${name}: ${decision.verdict} ========`);
  // A refusal carries no `kinds`: the whole point is that there is nothing to
  // tabulate. Iterating it unconditionally threw a TypeError *after* the
  // refusal had already been printed and the summary written, so the run ended
  // in a stack trace instead of a verdict. A guard that crashes on its own
  // failure path is a guard that trains you to distrust it.
  if (!decision.kinds) {
    if (decision.reason) console.log(`  reason: ${decision.reason}`);
    if (decision.detail) console.log(`  ${decision.detail}`);
    return;
  }
  for (const [kind, k] of Object.entries(decision.kinds)) {
    // A percentage on a base under the floor (STEP_MS_FLOOR) is the H-14 spatial "-21%":
    // the milliseconds are real, the percent is not a result. Print the times
    // and withhold the percent.
    if (!k.interpretable) {
      console.log(
        `${kind.padEnd(10)} ${k.baseMedian.toFixed(3)} → ${k.hypMedian.toFixed(3)} ms  ` +
          (k.battle ? `the battles differ (${k.battle}), not judged` : `below the ${STEP_MS_FLOOR} ms floor, not judged`),
      );
      continue;
    }
    console.log(
      `${kind.padEnd(10)} ${k.baseMedian.toFixed(3)} → ${k.hypMedian.toFixed(3)} ms  paired ${k.pairedDeltaPct >= 0 ? '+' : ''}${k.pairedDeltaPct.toFixed(1)}%  worse ${Math.round(k.worseFraction * k.deltas.length)}/${k.deltas.length}  cv ${(k.cvBase * 100).toFixed(0)}/${(k.cvHyp * 100).toFixed(0)}%` +
        (k.source === 'exact' ? '' : '  (sampled)') +
        (k.againstOthers
          ? `  vs the others ${k.againstOthers.medianPct >= 0 ? '+' : ''}${k.againstOthers.medianPct.toFixed(1)}% ` +
            `(lower ${Math.round(k.againstOthers.lowerFraction * k.againstOthers.deltas.length)}/${k.againstOthers.deltas.length})`
          : '') +
        (k.limit
          ? `  limit ±${k.limit.limitPct.toFixed(1)}%` +
            (k.limit.againstLimitPct !== null ? ` (vs the others ±${k.limit.againstLimitPct.toFixed(1)}%)` : '')
          : ''),
    );
  }
  if (decision.aa) console.log(`detection limits from the A/A sitting${decision.aa.length > 1 ? 's' : ''} ${decision.aa.join(', ')}`);
  if (decision.throughput) {
    const tp = decision.throughput;
    console.log(
      `owner ${tp.key} ${tp.baseMedian.toFixed(1)} → ${tp.hypMedian.toFixed(1)}  paired ${tp.pairedDeltaPct >= 0 ? '+' : ''}${tp.pairedDeltaPct.toFixed(1)}%  ` +
        `higher ${Math.round(tp.higherFraction * tp.deltas.length)}/${tp.deltas.length}`,
    );
  }
  if (decision.presented) {
    const pr = decision.presented;
    const drawn = pr.source === 'drawn';
    console.log(
      `${(drawn ? 'drawn' : 'presented').padEnd(10)} ${pr.baseMedian.toFixed(1)} → ${pr.hypMedian.toFixed(1)} fps  ` +
        `paired ${pr.pairedDeltaPct >= 0 ? '+' : ''}${pr.pairedDeltaPct.toFixed(1)}%  ` +
        `fewer ${Math.round(pr.lowerFraction * pr.deltas.length)}/${pr.deltas.length}  ` +
        `cv ${(pr.cvBase * 100).toFixed(0)}/${(pr.cvHyp * 100).toFixed(0)}%` +
        (drawn ? '  (judged: Pixi draws under the page\'s rate)' : ''),
    );
  }
  // N-121: the other count, reported, not judged.
  if (decision.presentedOther) {
    const po = decision.presentedOther;
    console.log(
      `${(po.source === 'drawn' ? 'drawn' : 'presented').padEnd(10)} ${po.baseMedian.toFixed(1)} → ${po.hypMedian.toFixed(1)} fps  ` +
        `paired ${po.pairedDeltaPct >= 0 ? '+' : ''}${po.pairedDeltaPct.toFixed(1)}%  (reported, not judged)`,
    );
  }
  if (decision.processCpu) {
    const pc = decision.processCpu;
    console.log(
      `${'cpu/frame'.padEnd(10)} ${pc.baseMedian.toFixed(2)} → ${pc.hypMedian.toFixed(2)} ms  ` +
        `paired ${pc.pairedDeltaPct >= 0 ? '+' : ''}${pc.pairedDeltaPct.toFixed(1)}%  more ${Math.round(pc.higherFraction * pc.deltas.length)}/${pc.deltas.length}  ` +
        '(the browser\x27s processes, reported, not judged)',
    );
  }
  // E-32. A muted key prints its numbers, its cv and the band it was measured
  // against. A key that moved but did not gate is the most confusing thing a
  // reader can encounter if it is not explained on the same line: the run says
  // the load matched, and the table says a key moved 25 %.
  for (const [key, l] of Object.entries(decision.load)) {
    let note = '';
    if (l.mutedBy === 'floor') note = ' (both sides below its floor, reported, not gated)';
    else if (!l.gated) note = ' (reported, not gated)';
    const fmt = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(1) : 'missing');
    console.log(
      `${key.padEnd(18)} ${fmt(l.base)} → ${fmt(l.hyp)} ` +
        `(${l.deltaPct == null ? 'n/a' : l.deltaPct.toFixed(1) + '%'})` +
        `cv ${(l.cvBase * 100).toFixed(0)}/${(l.cvHyp * 100).toFixed(0)}%${note}`,
    );
  }
  // N-674: the battle's own load, and whether it muted the kinds it drives.
  for (const [key, b] of Object.entries(decision.battle || {})) {
    console.log(
      `${key.padEnd(18)} ${b.base.toFixed(0)} → ${b.hyp.toFixed(0)} ` +
        `(${b.deltaPct == null ? 'n/a' : b.deltaPct.toFixed(1) + '%'}) the battle's own load: ` +
        (b.differs ? `${b.driven.join(', ')} not judged (band ±${b.bandPct}%)` : `within ±${b.bandPct}%`),
    );
  }
  for (const r of [...decision.reasons, ...decision.muted, ...decision.regress, ...decision.noisy]) console.log(`- ${r}`);
  if (decision.attributed) {
    const at = decision.attributed;
    const nPairs = Object.values(decision.kinds)[0]?.deltas?.length ?? 0;
    if (!at.interpretable) {
      console.log(
        `\n  attributed to ${at.key} (the sub-timer the change lives in):\n` +
          `    ${at.baseMedian.toFixed(3)} → ${at.hypMedian.toFixed(3)} ms  ` +
          `below the ${STEP_MS_FLOOR} ms floor, not judged`,
      );
    } else {
      console.log(
        `\n  attributed to ${at.key} (the sub-timer the change lives in):\n` +
          `    ${at.baseMedian.toFixed(3)} → ${at.hypMedian.toFixed(3)} ms  ` +
          `paired ${at.pairedDeltaPct >= 0 ? '+' : ''}${at.pairedDeltaPct.toFixed(1)}%  ` +
          `worse ${Math.round(at.worseFraction * nPairs)}/${nPairs}  ` +
          `cv ${(at.cvBase * 100).toFixed(0)}/${(at.cvHyp * 100).toFixed(0)}%`,
      );
    }
  } else if (decision.metric) {
    console.log(`\n  attributed metric ${decision.metric}: not present in the pairs`);
  }
}

if (isCli(import.meta.url)) await main();

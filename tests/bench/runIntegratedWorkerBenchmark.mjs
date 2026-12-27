import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatHistMs } from './frameTotalsWindow.mjs';
import { watchOptions } from './microbenchHelpers.mjs';
import { workerKind } from './workerKinds.mjs';

// N-320: "≥127.9" at the histogram's ceiling; an A/B side whose src/ predates it prints plain numbers.

import { firefox } from 'playwright';
import { chromium } from './benchChromium.mjs';

import { workerLoadPct } from '../../src/util/workersUtils.js';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { createStockFirefox, stockFirefoxExe } from './stockFirefox.mjs';
import { NO_DRAW_BUNDLE_INIT, NO_DRAW_SOURCE } from './noDrawSource.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';
import { BOOT_FAILURE_EXIT, BOOT_FAILURE_PATTERN } from './bootWatch.mjs';
import { assertDistFreshForRun } from '../../scripts/distVersion.js';
import {
  DEFAULT_DURATION_MS,
  DEFAULT_SAMPLE_INTERVAL_MS,
  DEFAULT_WARMUP_MS,
} from './benchmarkDefaults.mjs';

function formatLoadPct(stepMs) {
  return `${workerLoadPct(stepMs).toFixed(0)}%`;
}

/** Console line: STEP_MS + Load% primary; FPS secondary. */
function formatWorkerConsoleLine(worker) {
  const avg = worker.statsSamplesAverage || {};
  const step = avg.STEP_MS || 0;
  let line =
    `${worker.id}: STEP_MS ${step.toFixed(3)} | Load ${formatLoadPct(step)}` +
    ` | FPS ${worker.averageFPS.toFixed(2)} (inst ${worker.instantaneousFPS.toFixed(2)})`;
  // Every frame of the window (src/util/frameTotals.js); the STEP_MS above is the mean of the samples.
  const ex = worker.exact;
  if (ex) {
    line += ` | exact ${ex.frames} frames: step ${ex.stepMs.toFixed(3)}` +
      (ex.waitMs > 0 ? ` wait ${ex.waitMs.toFixed(3)}` : '') +
      (ex.extraMs > 0 ? ` query wake ${ex.extraMs.toFixed(3)}` : '') +
      ` p50 ${formatHistMs(ex.p50Ms)} p95 ${formatHistMs(ex.p95Ms)}` +
      (ex.p99Ms != null ? ` p99 ${formatHistMs(ex.p99Ms)} max ${formatHistMs(ex.maxMs)}` : '') +
      (ex.longFrames > 0 ? ` long ${ex.longFrames}` : '') +
      // E-581: the bounded waits that blocked in the window, those that ended past their budget, by how much on
      // average, and those 1 ms or more past it.
      (ex.waits > 0
        ? ` | waits ${ex.waits} late ${ex.overruns}` +
          (ex.overruns > 0 ? ` (mean +${ex.overrunMeanMs.toFixed(2)} ms, ${ex.bigOverruns} by 1 ms or more)` : '')
        : '');
  }
  if (worker.type === 'preRender' || worker.id === 'preRender' || String(worker.id || '').startsWith('preRender')) {
    if (avg.COLLECT_MS != null) line += ` | COLLECT_MS ${Number(avg.COLLECT_MS).toFixed(3)}`;
    if (avg.EMIT_MS != null) line += ` | EMIT_MS ${Number(avg.EMIT_MS).toFixed(3)}`;
    if (avg.SORT_MS != null) line += ` | SORT_MS ${Number(avg.SORT_MS).toFixed(3)}`;
    if (avg.SPRITE_PACK_MS != null) line += ` | SPRITE_PACK_MS ${Number(avg.SPRITE_PACK_MS).toFixed(3)}`;
    if (avg.WAIT_MS != null) line += ` | WAIT_MS ${Number(avg.WAIT_MS).toFixed(3)}`;
    if (avg.RENDER_QUEUE_SIZE != null) line += ` | QUEUE ${Number(avg.RENDER_QUEUE_SIZE).toFixed(0)}`;
  }
  // LW-6: the lighting worker's pack and sweep. STAMP_LIGHTS_MS is a SUB-TIMER of SHADOW_Q_MS, so it is printed after it
  // and flagged; the counters are since the scene started.
  if (worker.type === 'lighting' || worker.id === 'lighting') {
    if (avg.SHADOW_Q_MS != null) line += ` | SHADOW_Q_MS ${Number(avg.SHADOW_Q_MS).toFixed(3)}`;
    if (avg.STAMP_LIGHTS_MS != null) line += ` | STAMP_LIGHTS_MS ${Number(avg.STAMP_LIGHTS_MS).toFixed(3)} (in SHADOW_Q_MS)`;
    if (avg.VISIBILITY_MS != null) line += ` | VISIBILITY_MS ${Number(avg.VISIBILITY_MS).toFixed(3)}`;
    // The counts at the run's end (statsEnd), since the scene started: warmup included.
    const end = worker.statsEnd || avg;
    if (end.PACKS_DROPPED != null) line += ` | dropped ${Number(end.PACKS_DROPPED).toFixed(0)}`;
    if (end.PACKS_HELD != null) line += ` | held ${Number(end.PACKS_HELD).toFixed(0)}`;
    if (end.PACKS_FORCED != null) line += ` | forced ${Number(end.PACKS_FORCED).toFixed(0)}`;
    if (end.SWEEPS_DROPPED != null) line += ` | sweeps dropped ${Number(end.SWEEPS_DROPPED).toFixed(0)}`;
  }
  // A page of a revision before the misc worker's rename names it 'particle' (workerKinds.mjs).
  if (workerKind(worker.type) === 'misc' || workerKind(worker.id) === 'misc') {
    // E-37. COMPUTED / SERVICED is the flowfield LRU miss rate and is the number that
    // decides whether E-11 is real. Printed as a ratio because the two counts are not
    // interpretable alone -- a scene that never requests a flowfield reads "0 computed",
    // which is indistinguishable from "every request hit" without the denominator.
    if (avg.FLOWFIELDS_SERVICED != null) {
      const served = Number(avg.FLOWFIELDS_SERVICED);
      const computed = Number(avg.FLOWFIELDS_COMPUTED || 0);
      const miss = served > 0 ? ((computed / served) * 100).toFixed(1) : 'n/a';
      line += ` | flow computed ${computed.toFixed(1)} / serviced ${served.toFixed(1)} (miss ${miss}%)`;
    }
    if (avg.PATHS_COMPUTED != null) line += ` | PATHS_COMPUTED ${Number(avg.PATHS_COMPUTED).toFixed(1)}`;
  }
  if (worker.type === 'physics' || worker.id === 'physics') {
    if (avg.BOX2D_MS != null) line += ` | BOX2D_MS ${Number(avg.BOX2D_MS).toFixed(3)}`;
    if (avg.LIQUIDFUN_MS != null) line += ` | LIQUIDFUN_MS ${Number(avg.LIQUIDFUN_MS).toFixed(3)}`;
    const passKeys = [
      ['grid', avg.LF_PASS_GRID_MS],
      ['find', avg.LF_PASS_FIND_CONTACTS_MS],
      ['body', avg.LF_PASS_BODY_MS],
      ['wt', avg.LF_PASS_WEIGHT_MS],
      ['statP', avg.LF_PASS_STATIC_PRESSURE_MS],
      ['P', avg.LF_PASS_PRESSURE_MS],
      ['solv', avg.LF_PASS_CONTACT_SOLVERS_MS],
      ['rest', avg.LF_PASS_REST_MS],
    ];
    if (passKeys.some(([, v]) => v != null && Number(v) > 0)) {
      line +=
        ' | LF ' +
        passKeys.map(([k, v]) => `${k} ${Number(v || 0).toFixed(2)}`).join(' ');
    }
    if (avg.BODY_MOVED_COUNT != null) line += ` | Moved ${Number(avg.BODY_MOVED_COUNT).toFixed(0)}`;
    if (avg.AWAKE_COUNT != null) line += ` | Awake ${Number(avg.AWAKE_COUNT).toFixed(0)}`;
    if (avg.BODY_COUNT != null) line += ` | BODY_COUNT ${Number(avg.BODY_COUNT).toFixed(0)}`;
  }
  if (worker.type === 'renderer' || worker.id === 'renderer') {
    if (avg.SHADOWS_MS != null) line += ` | SHADOWS_MS ${Number(avg.SHADOWS_MS).toFixed(3)}`;
    if (avg.GPU_STEP_MS != null) {
      line +=
        ` | GPU_STEP_MS ${Number(avg.GPU_STEP_MS).toFixed(3)}` +
        ` | GPU_SORT_MS ${Number(avg.GPU_SORT_MS || 0).toFixed(3)}` +
        ` | GPU_SHADOWS_MS ${Number(avg.GPU_SHADOWS_MS || 0).toFixed(3)}` +
        ` | GPU_LIGHTS_MS ${Number(avg.GPU_LIGHTS_MS || 0).toFixed(3)}` +
        ` | GPU_PRESENT_MS ${Number(avg.GPU_PRESENT_MS || 0).toFixed(3)}` +
        ` | GPU_PASSES ${Number(avg.GPU_PASSES || 0).toFixed(1)}` +
        ` | GPU_CASTERS ${Number(avg.GPU_CASTERS || 0).toFixed(0)}` +
        ` | GPU_SHADOW_LIGHTS ${Number(avg.GPU_SHADOW_LIGHTS || 0).toFixed(1)}`;
    }
    if (avg.VISIBLE_ENTITIES != null) line += ` | VISIBLE_ENTITIES ${Number(avg.VISIBLE_ENTITIES).toFixed(0)}`;
    // DX-LIGHTTICK: the share of frames that computed the light (lighting.updateInterval: 1 every frame, about 1/N above).
    if (avg.LIGHT_FRAMES != null) line += ` | LIGHT_FRAMES ${Number(avg.LIGHT_FRAMES).toFixed(2)}`;
    // LW-8: the maps drawn from rows older than 2 frames, of the frames that drew maps from a light slot, and the maps
    // drawn out of schedule (counts at the run's end, since the scene started).
    const lightEnd = worker.statsEnd || avg;
    if (lightEnd.LIGHT_MAP_FRAMES > 0) {
      line += ` | rows old ${Number(lightEnd.LIGHT_ROWS_OLD).toFixed(0)} of ${Number(lightEnd.LIGHT_MAP_FRAMES).toFixed(0)} map frames` +
        ` | maps late ${Number(lightEnd.MAPS_LATE ?? 0).toFixed(0)}`;
    }
    // E-197: input to screen (--input-every gives the inputs).
    if (Number(avg.INPUT_LAG_N) > 0) {
      line += ` | INPUT_LAG_MS ${Number(avg.INPUT_LAG_MS).toFixed(1)} (p95 ${Number(avg.INPUT_LAG_P95_MS).toFixed(1)}, ` +
        `${(Number(avg.INPUT_LAG_MS) / (1000 / 60)).toFixed(2)} frames at 60 Hz)`;
    }
  }
  return line;
}

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const defaultOutputPath = path.join(repoRoot, 'tests', 'results', 'integrated-worker-benchmark.json');

/** Match typical `demos/index.html` window size (autoResize), not scene world dimensions. */
const DEFAULT_DEMO_CANVAS_WIDTH = 1920;
const DEFAULT_DEMO_CANVAS_HEIGHT = 1080;
const DEFAULT_SCENE_MODULE = '/demos/ballsScene/ballsScene.js';
const DEFAULT_SCENE_EXPORT = 'BallsScene';

/**
 * Reduce Chromium throttling when the window loses focus, is minimized, or is fully
 * covered by other windows (still not a 100% guarantee — the OS can always deprioritize).
 * Opt out with `--allow-throttle` to approximate normal user behavior.
 */
function buildChromiumLaunchArgs({
  allowThrottle,
  collectGpuStats,
  jsFlags,
  userDataDir,
  enableLogging,
  noDraw = false,
}) {
  // A scene's sounds stay off the machine's speakers (the audio still renders, so its worker's cost is unchanged).
  // The audio runs as after a player's click (no gesture in a bench): since AU-3 a stopped context refuses one-shots, so
  // without it a scene's sounds would cost nothing here.
  const args = ['--mute-audio', '--autoplay-policy=no-user-gesture-required'];
  // --no-draw: the renderer's worker draws nothing (noDrawSource.mjs), so a machine without a GPU times what the workers do,
  // Pixi's uploads and state calls among it, and not a software rasterizer on the same cores. The canvas stays black.
  if (noDraw) args.push('--disable-gl-drawing-for-tests', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader');
  if (!allowThrottle) {
    args.push(
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows'
    );
    if (os.platform() === 'win32') {
      args.push('--disable-features=CalculateNativeWinOcclusion');
    }
  }
  if (collectGpuStats) {
    args.push('--enable-webgpu-developer-features');
    args.push('--enable-dawn-features=allow_unsafe_apis');
  }
  if (userDataDir) {
    args.push(`--user-data-dir=${userDataDir}`);
  }
  if (jsFlags) {
    args.push(`--js-flags=${jsFlags}`);
  }
  if (enableLogging) {
    args.push('--enable-logging');
    args.push('--v=1');
  }
  return args;
}

function parseArgs(argv) {
  const parsed = Object.create(null);
  parsed._ = [];
  // A --query given more than once keeps every pair, as microbenchHelpers.mjs's parseArgs does.
  const put = (key, value) => {
    parsed[key] = key === 'query' && typeof parsed.query === 'string' ? `${parsed.query}&${value}` : value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      continue;
    }
    if (!arg.startsWith('--')) {
      parsed._.push(arg);
      continue;
    }

    const eq = arg.indexOf('=');
    if (eq !== -1) {
      put(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }

    const key = arg.slice(2);
    const next = argv[i + 1];
    const flagsThatTakeDashValues = key === 'js-flags' || key === 'channel' || key === 'v8-log-dir';

    if (!next || (next.startsWith('--') && !flagsThatTakeDashValues)) {
      parsed[key] = true;
      continue;
    }

    put(key, next);
    i++;
  }

  return watchOptions(parsed);
}

function resolveJsFlags(cliArgs, v8LogDir) {
  let jsFlags = typeof cliArgs['js-flags'] === 'string' ? cliArgs['js-flags'].trim() : '';
  if (!jsFlags) return '';
  if (v8LogDir && !/(^|\s)--logfile=/.test(jsFlags)) {
    const logPath = path.join(v8LogDir, 'v8.log').replace(/\\/g, '/');
    jsFlags = `--logfile=${logPath} ${jsFlags}`;
  }
  return jsFlags;
}

function toPositiveInteger(value, fallback) {
  const normalized = Number(value);
  return Number.isFinite(normalized) && normalized > 0 ? Math.round(normalized) : fallback;
}

/**
 * Same as toPositiveInteger, but a value that was actually supplied and does not
 * parse is an error rather than a silent fallback.
 *
 * This exists because of a real measurement that went wrong. `npm run <script> --
 * --scene X` had npm strip the leading `--` from each flag, so the flags arrived
 * as positionals. `buildBenchmarkOptions` reads positionals as warmup/duration/
 * sample-interval, so `/demos/predatorScene/predatorScene.js` was fed to
 * toPositiveInteger as a warmup, became NaN, fell back to the default - and
 * `cliArgs.scene` was undefined, so the run measured DEFAULT_SCENE_MODULE
 * (ballsScene) while printing a full, plausible report for Predator. Nothing
 * errored and the FPS was 60.
 *
 * The npm quoting is only how it was reached. The defect is substituting a
 * default for an argument that was present and did not parse: that is what makes
 * a wrong measurement indistinguishable from a right one.
 */
function toPositiveIntegerStrict(value, name, positionalIndex) {
  if (value === undefined) return undefined;
  const normalized = Number(value);
  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw new Error(
      `benchmark: positional #${positionalIndex} ("${value}") was read as ${name} but is not a ` +
        `positive integer.\n` +
        '  If you meant to pass --' +
        name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase() +
        ', it lost its leading "--" somewhere in the shell wrapper.\n' +
        '  Call the runner directly instead of through npm: node tests/bench/runIntegratedWorkerBenchmark.mjs <flags>',
    );
  }
  return Math.round(normalized);
}

function toOptionalPositiveInteger(value) {
  const normalized = Number(value);
  return Number.isFinite(normalized) && normalized > 0 ? Math.round(normalized) : undefined;
}

function buildBenchmarkOptions(cliArgs) {
  const positional = cliArgs._ || [];

  // A positional that is present but unparseable is an error, not a default.
  // See toPositiveIntegerStrict for the measurement this prevents.
  const positionalWarmup =
    positional.length > 0 && cliArgs['warmup-ms'] === undefined
      ? toPositiveIntegerStrict(positional[0], 'warmupMs', 0)
      : undefined;
  const positionalDuration =
    positional.length > 1 && cliArgs['duration-ms'] === undefined
      ? toPositiveIntegerStrict(positional[1], 'durationMs', 1)
      : undefined;
  const positionalSampleInterval =
    positional.length > 2 && cliArgs['sample-interval-ms'] === undefined
      ? toPositiveIntegerStrict(positional[2], 'sampleIntervalMs', 2)
      : undefined;

  if (positional.length > 3) {
    throw new Error(
      `benchmark: unexpected extra positional argument "${positional[3]}". ` +
        'Pass flags with --, or call the runner directly (node tests/bench/runIntegratedWorkerBenchmark.mjs).',
    );
  }

  const canvasWidth = toOptionalPositiveInteger(cliArgs['canvas-width']);
  const canvasHeight = toOptionalPositiveInteger(cliArgs['canvas-height']);
  const warmupMs =
    cliArgs['warmup-ms'] !== undefined
      ? toPositiveIntegerStrict(cliArgs['warmup-ms'], 'warmupMs', 0)
      : (positionalWarmup ?? DEFAULT_WARMUP_MS);
  const durationMs =
    cliArgs['duration-ms'] !== undefined
      ? toPositiveIntegerStrict(cliArgs['duration-ms'], 'durationMs', 1)
      : (positionalDuration ?? DEFAULT_DURATION_MS);
  const sampleIntervalMs =
    cliArgs['sample-interval-ms'] !== undefined
      ? toPositiveIntegerStrict(cliArgs['sample-interval-ms'], 'sampleIntervalMs', 2)
      : (positionalSampleInterval ?? DEFAULT_SAMPLE_INTERVAL_MS);

  // Benches default collectDetailedStats on; --no-collect-detailed-stats for lean A/B.
  const collectDetailedStats = !cliArgs['no-collect-detailed-stats'];
  // GPU timestamps are extra submits. Off unless this campaign asks.
  const collectGpuStats = !!cliArgs['collect-gpu-stats'];
  // DX-GUARDS: the debug build's run-time checks are off in a measurement; --dev-checks keeps them on.
  const devChecks = !!cliArgs['dev-checks'];
  // --camera-zoom min|<zoom>: set once the scene's create() has run. min is Camera.minZoom, the
  // zoom that shows the whole world (every entity in view, for a scene whose load is what it draws).
  let cameraZoom = null;
  if (cliArgs['camera-zoom'] !== undefined) {
    const raw = cliArgs['camera-zoom'];
    cameraZoom = raw === 'min' ? 'min' : Number(raw);
    if (cameraZoom !== 'min' && !(cameraZoom > 0)) {
      throw new Error(`benchmark: --camera-zoom takes min or a positive zoom, not "${raw}"`);
    }
  }
  // --series-ms <n>: the report's `series` holds every worker's exact window over each n ms of the run, warm-up
  // included (frames, mean work, p95, longest, long frames) and VISIBLE_PARTICLES: an emergent scene's load over time.
  const seriesMs =
    cliArgs['series-ms'] !== undefined ? toPositiveIntegerStrict(cliArgs['series-ms'], 'seriesMs', 0) : 0;

  return {
    warmupMs,
    durationMs,
    sampleIntervalMs,
    sceneModule: cliArgs.scene || DEFAULT_SCENE_MODULE,
    sceneExport: cliArgs['scene-export'] || DEFAULT_SCENE_EXPORT,
    // Whether --scene was actually passed, as opposed to the resolved value
    // happening to equal the default. Passing --scene <the default> is a
    // deliberate choice and must not be reported as "no scene was passed".
    sceneExplicit: Boolean(cliArgs.scene || cliArgs['scene-export']),
    debug: Boolean(cliArgs.debug),
    collectDetailedStats,
    collectGpuStats,
    devChecks,
    ...(cameraZoom != null ? { cameraZoom } : {}),
    ...(seriesMs > 0 ? { seriesMs } : {}),
    ...(canvasWidth != null ? { canvasWidth } : {}),
    ...(canvasHeight != null ? { canvasHeight } : {}),
  };
}

/** Resolve screenshot output dir from --screenshots [dir] and --output. */
function resolveScreenshotDir(cliArgs, outputPath) {
  if (!cliArgs.screenshots) return null;
  if (typeof cliArgs.screenshots === 'string') {
    return path.resolve(cliArgs.screenshots);
  }
  const stem = path.basename(outputPath, path.extname(outputPath));
  return path.join(path.dirname(outputPath), stem);
}

async function captureCanvasScreenshot(page, filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const canvas = page.locator('canvas').first();
  // WebGPU OffscreenCanvas often leaves the element bitmap empty (tiny black
  // PNG). Clip the page compositor instead — that is what the user sees.
  const box = await canvas.boundingBox();
  if (box && box.width > 0 && box.height > 0) {
    await page.screenshot({ path: filePath, type: 'png', clip: box });
  } else {
    await canvas.screenshot({ path: filePath, type: 'png' });
  }
  return filePath;
}

async function collectV8LogFiles({ v8LogDir, userDataDir, repoRoot }) {
  const names = await fs.readdir(repoRoot).catch(() => []);
  for (const name of names) {
    if (!/^v8.*\.log/i.test(name) && name !== 'v8.log') continue;
    const src = path.join(repoRoot, name);
    const dest = path.join(v8LogDir, name);
    try {
      await fs.copyFile(src, dest);
      await fs.unlink(src);
    } catch {
      /* ignore */
    }
  }
  if (userDataDir) {
    const debugLog = path.join(userDataDir, 'chrome_debug.log');
    try {
      await fs.copyFile(debugLog, path.join(v8LogDir, 'chrome_debug.log'));
    } catch {
      /* ignore */
    }
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Put the page's browser window back to normal if it is minimized. */
async function restoreMinimizedWindow(page) {
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
    if (bounds.windowState === 'minimized') {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      console.log('The benchmark window opened minimized; restored it before loading the page');
    }
    await cdp.detach();
  } catch {
    // Not a Chromium window (or no CDP): nothing to restore.
  }
}

/**
 * Read the browser window's state through CDP every 250 ms while a headed run measures. A minimized window
 * is restored at once; the polls that found it minimized are counted (minimizedMs ≈ polls × 250).
 * @returns {Promise<{ stop(): { minimizedPolls: number, minimizedMs: number } }>}
 */
async function watchWindowState(page) {
  const POLL_MS = 250;
  let cdp;
  let windowId;
  try {
    cdp = await page.context().newCDPSession(page);
    ({ windowId } = await cdp.send('Browser.getWindowForTarget'));
  } catch {
    return { stop: () => null };
  }
  let minimizedPolls = 0;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
      if (bounds.windowState === 'minimized') {
        minimizedPolls++;
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        console.warn('WARNING: the benchmark window was minimized; restored it (this run will be measured again)');
      }
    } catch {
      // The page is closing.
    } finally {
      busy = false;
    }
  }, POLL_MS);
  return {
    stop() {
      clearInterval(timer);
      return { minimizedPolls, minimizedMs: minimizedPolls * POLL_MS };
    },
  };
}

async function main() {
  const cliArgs = parseArgs(process.argv.slice(2));
  const benchmarkOptions = buildBenchmarkOptions(cliArgs);
  const headed = Boolean(cliArgs.headed);
  // --trace-cpu: CPU profiler + thread names only. The timeline categories
  // (.stack especially) add cost to every task and make a 190 MB file.
  const traceCpuOnly = Boolean(cliArgs['trace-cpu']);
  // --trace-categories a,b: more categories on top of --trace-cpu's or --trace's (alone: only those and the
  // metadata), e.g. `v8,disabled-by-default-v8.runtime_stats` for V8's runtime call stats per isolate.
  const extraTraceCategories = typeof cliArgs['trace-categories'] === 'string'
    ? cliArgs['trace-categories'].split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const trace = Boolean(cliArgs.trace) || traceCpuOnly || extraTraceCategories.length > 0;
  const allowThrottle = Boolean(cliArgs['allow-throttle']);
  const positional = cliArgs._ || [];
  const outputPath = path.resolve(cliArgs.output || positional[3] || defaultOutputPath);
  const screenshotDir = resolveScreenshotDir(cliArgs, outputPath);
  const usePhasedScreenshots = Boolean(screenshotDir);

  // `weedBundle=<file>` in --query: the page measures that dist ESM bundle instead of /src, even under --src, so one
  // side of an ABAB sitting (runPredatorAbab --query-b weedBundle=weed.prod.bundle.esm.min.js) times the shipped bundle
  // against the sources it was built from.
  const bundleFile = new URLSearchParams(typeof cliArgs.query === 'string' ? cliArgs.query.replace(/^\?/, '') : '').get('weedBundle');
  if (bundleFile !== null && !/^weed(\.prod)?\.bundle\.esm(\.compressed)?\.min\.js$/.test(bundleFile)) {
    throw new Error(`weedBundle=${bundleFile}: name one of dist/'s ESM bundles (weed[.prod].bundle.esm[.compressed].min.js)`);
  }
  const srcModules = Boolean(cliArgs.src) && bundleFile === null;
  // --root <dir>: another tree's files (its scenes, its src/ and its bench page) under this tree's runner.
  const servedRoot = typeof cliArgs.root === 'string' ? path.resolve(cliArgs.root) : repoRoot;
  // Fail before a browser is launched: without --src the page importmaps
  // /src/index.js to the dist/ bundle, and a stale bundle measures a
  // different engine than the working tree with nothing in the output to say so.
  // The tree served is the one whose dist/ the page loads, and the bundle named is the one it loads.
  assertDistFreshForRun(servedRoot, { useSrc: srcModules, bundleName: bundleFile ?? undefined, label: 'runIntegratedWorkerBenchmark' });

  // --browser firefox: the installed Firefox, driven over HTTP (stockFirefox.mjs); Chrome's CDP tools are not there.
  const stockFirefox = cliArgs.browser === 'firefox' ? createStockFirefox() : null;
  if (stockFirefox && (trace || usePhasedScreenshots)) {
    throw new Error('--browser firefox: no trace or screenshots (they use Chrome CDP)');
  }
  const extraQuery = typeof cliArgs.query === 'string' ? cliArgs.query.replace(/^\?/, '') : '';
  // DX-SW phase 3: `weedIsolation=sw` in --query serves the page as a host without COOP/COEP does, isolated by
  // weed-sw.js at the site root, and measures a return visit (the worker registered and active first). The page
  // ignores the parameter; runPredatorAbab can set it on one side (--query-b weedIsolation=sw).
  const isolationSw = new URLSearchParams(extraQuery).get('weedIsolation') === 'sw';
  const server = await createStaticBenchmarkServer(servedRoot, 0, {
    ...(stockFirefox ? { routes: stockFirefox.routes } : {}),
    ...(cliArgs['no-draw'] ? { append: { '/src/workers/pixiWorker.js': NO_DRAW_SOURCE } } : {}),
    ...(isolationSw ? { isolationHeaders: false, files: { '/weed-sw.js': 'src/workers/isolationServiceWorker.js' } } : {}),
  });
  const qs = [];
  if (srcModules) qs.push('src=1');
  if (extraQuery) qs.push(extraQuery);

  // Forward a query written onto `--scene` into the page URL.
  //
  // Every stress scene reads its parameters from `location.search`, because a
  // module cannot see the specifier it was imported with. A query on `--scene`
  // lands in the MODULE SPECIFIER, so it never reaches `location.search` and the
  // scene silently falls back to its defaults.
  //
  // That is not hypothetical. It cost two sittings:
  //   - H-10's 40k/150k/400k decoration sweep ran the default three times, so
  //     "cost is screen-bounded, not pool-bounded" was measured on one config.
  //   - spritePackStressScene reported 11139, then 5335, then 21037 across a
  //     nominal 20k/60k/150k sweep, and all three were the same 60000-sprite
  //     scene at different canvas sizes.
  //
  // The two forms look identical on the command line and reach different
  // places, which is what made it survive so long. Forwarding makes them behave
  // the way every scene already assumes. Verified: no scene reads
  // `import.meta.url`, so nothing depended on the query staying in the
  // specifier.
  const sceneModuleSpec = String(cliArgs.scene || '');
  const sceneQuery = sceneModuleSpec.includes('?')
    ? sceneModuleSpec.slice(sceneModuleSpec.indexOf('?') + 1)
    : '';
  if (sceneQuery) {
    if (extraQuery && extraQuery !== sceneQuery) {
      // Both given and they disagree. Silently picking one is how this bug
      // survived; refuse instead.
      throw new Error(
        `--scene carries the query "${sceneQuery}" and --query carries ` +
          `"${extraQuery}". They are both the same thing and they disagree. ` +
          'Pass the parameters once, via --query.',
      );
    }
    qs.push(sceneQuery);
    console.log(`Benchmark: scene parameters "${sceneQuery}" forwarded to the page URL.`);
  }

  const benchmarkUrl =
    `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html` +
    (qs.length ? `?${qs.join('&')}` : '');
  if (srcModules) {
    console.log('Benchmark: live /src modules (not dist bundle).');
  } else {
    console.log(`Benchmark: the dist bundle ${bundleFile || 'weed.bundle.esm.min.js'}.`);
  }

  if (headed) {
    console.log(
      'Benchmark: headed Chromium (window should appear). Use pnpm test:bench for faster headless CI-style runs.\n'
    );
  } else {
    console.warn(
      'Benchmark: headless Chromium (no window). For a visible browser and demo-parity FPS, run:\n' +
        '  pnpm test:bench:headed\n' +
        '  or: node tests/bench/runIntegratedWorkerBenchmark.mjs --headed\n'
    );
  }

  const v8LogDir =
    typeof cliArgs['v8-log-dir'] === 'string' ? path.resolve(cliArgs['v8-log-dir']) : null;
  if (v8LogDir) {
    await fs.mkdir(v8LogDir, { recursive: true });
  }
  const jsFlags = resolveJsFlags(cliArgs, v8LogDir);
  if (cliArgs['js-flags'] === true) {
    console.warn(
      'Warning: --js-flags had no value (the next token started with --). Use --js-flags="--log-deopt --log-ic".'
    );
  }
  const dumpio = Boolean(cliArgs.dumpio) || Boolean(jsFlags);
  const userDataDir = null;
  if (jsFlags) {
    console.log(`V8 --js-flags: ${jsFlags}`);
    console.log('JIT flags change STEP_MS. Do not use this run as a speed verdict.');
  }

  const launchArgs = buildChromiumLaunchArgs({
    allowThrottle,
    collectGpuStats: benchmarkOptions.collectGpuStats,
    jsFlags,
    userDataDir,
    enableLogging: Boolean(jsFlags) || dumpio,
    noDraw: Boolean(cliArgs['no-draw']),
  });
  // Headed: the window opens where the owner last left one (benchWindow.mjs), not over what they are doing.
  if (headed && !stockFirefox) launchArgs.push(...benchWindowArgs());
  const launchOptions = {
    headless: !headed,
    ...(launchArgs.length > 0 ? { args: launchArgs } : {}),
    ...(dumpio ? { dumpio: true } : {}),
  };
  const requestedChannel =
    typeof cliArgs.channel === 'string' ? cliArgs.channel : jsFlags ? null : 'chrome';
  let browser;
  let browserChannel = requestedChannel || 'chrome';
  // N-37: a page that never finished kept this process and its Chrome alive for
  // 2.5 days. Past warm-up + window + 5 min, close the browser and give up.
  const deadlineMs = benchmarkOptions.warmupMs + benchmarkOptions.durationMs + 300000;
  const watchdog = setTimeout(async () => {
    console.error(`runIntegratedWorkerBenchmark: no result after ${deadlineMs} ms, giving up`);
    await Promise.race([browser ? browser.close().catch(() => {}) : null, sleep(10000)]);
    process.exit(3);
  }, deadlineMs);
  watchdog.unref();

  try {
    if (stockFirefox) {
      const exe = stockFirefoxExe(cliArgs);
      browserChannel = `firefox (${exe})`;
      browser = stockFirefox.launch(exe, { headed });
    } else if (cliArgs.browser === 'playwright-firefox') {
      // Playwright's Firefox (PLAYWRIGHT_BROWSERS_PATH says where it is installed): boots and console lines, not
      // speed, since its WASM ran 5-18x slower than release Firefox (stockFirefox.mjs). No Chrome flags; tracing and
      // the window watch are Chrome's (CDP) and are skipped there.
      browserChannel = 'playwright-firefox';
      browser = await firefox.launch({ headless: !headed });
    } else if (requestedChannel === 'chromium') {
      browserChannel = 'chromium';
      // --new-headless: Chromium itself without a window; without it a headless run is Playwright's headless shell.
      browser = await chromium.launch(cliArgs['new-headless'] ? { ...launchOptions, channel: 'chromium' } : launchOptions);
    } else {
      browser = await chromium.launch({
        ...launchOptions,
        channel: requestedChannel || 'chrome',
      });
      browserChannel = requestedChannel || 'chrome';
    }
  } catch (chromeError) {
    // A Firefox run never falls back to Chromium: its numbers would be Chrome's.
    if (stockFirefox || cliArgs.browser === 'playwright-firefox') {
      await server.close();
      throw new Error(`Unable to launch ${browserChannel}: ${chromeError.message}`);
    }
    try {
      browserChannel = 'chromium';
      browser = await chromium.launch(launchOptions);
    } catch (error) {
      await server.close();
      throw new Error(
        `Unable to launch Chrome or Playwright Chromium.\n` +
          `Install Google Chrome, or run: pnpm exec playwright install chromium\n` +
          `Chrome error: ${chromeError.message}\n` +
          `Chromium error: ${error.message}`
      );
    }
  }
  console.log(`Browser binary: ${browserChannel}`);

  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(180000);
    // --no-draw on a bundle: its renderer is a Blob worker the server's append never reaches (noDrawSource.mjs).
    if (cliArgs['no-draw'] && !srcModules && !stockFirefox) await page.addInitScript(NO_DRAW_BUNDLE_INIT);
    // A headed run starts with its window up. A browser launched from a background process can open its
    // first window minimized, and a minimized window is throttled (watchWindowState): put it back before
    // anything loads.
    if (headed) await restoreMinimizedWindow(page);

    // HOW_WE_MEASURE tool 9: the CPU time of every process of this browser (CDP SystemInfo.getProcessInfo: the browser,
    // GPU, renderer and utility processes) at the measure window's start and end, which the page's harness marks
    // (__weedProcessCpuMark). Chromium only.
    const processCpu = { begin: NaN, end: NaN, processes: 0 };
    if (!stockFirefox && cliArgs.browser !== 'playwright-firefox') {
      const browserCdp = await browser.newBrowserCDPSession();
      await page.exposeFunction('__weedProcessCpuMark', async (tag) => {
        const info = await browserCdp.send('SystemInfo.getProcessInfo');
        let seconds = 0;
        for (const p of info.processInfo) seconds += p.cpuTime;
        processCpu[tag] = seconds;
        processCpu.processes = info.processInfo.length;
      });
    }

    page.on('pageerror', (error) => {
      console.error('[benchmark page error]', error);
    });
    page.on('requestfailed', (request) => {
      const failure = request.failure();
      const status = failure?.errorText || 'failed';
      console.error(`[page requestfailed] ${request.method()} ${request.url()} ${status}`);
    });
    page.on('console', (msg) => {
      const text = msg.text();
      if (
        msg.type() === 'error' ||
        text.includes('WebGPU') ||
        text.includes('PIXI WORKER') ||
        text.includes('uncaptured') ||
        text.includes('ComputeLayer') ||
        // A stress scene's own report (sunOverrideScene's torn reads, say).
        text.includes('[bench]') ||
        // The physics host's own warnings (a body Box2D would not create, a full pool): a run that hits them is not
        // the scene it was asked to be.
        text.includes('[weedjs-box2d]') ||
        // The engine's own warnings (a full pool, a sprite whose animation its sheet lacks: N-671): once each per
        // worker, and a run that shows one says so.
        text.startsWith('WeedJS:') ||
        text.startsWith('[PRE_RENDER]')
      ) {
        console.log(`[page ${msg.type()}] ${text}`);
      }
    });

    if (trace) {
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await browser.startTracing(page, {
        path: path.join(path.dirname(outputPath), 'engine_trace.json'),
        screenshots: false,
        categories: [
          ...(traceCpuOnly
            // blink.user_timing: the page's marks at the window's two ends.
            ? ['-*', '__metadata', 'blink.user_timing', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.cpu_profiler.hires']
            : cliArgs.trace
              ? [
                  '-*', 'devtools.timeline', 'v8.execute',
                  'disabled-by-default-devtools.timeline',
                  'disabled-by-default-devtools.timeline.frame',
                  'toplevel', 'blink.console', 'blink.user_timing',
                  'latencyInfo', 'disabled-by-default-devtools.timeline.stack',
                  'disabled-by-default-v8.cpu_profiler',
                  'disabled-by-default-v8.cpu_profiler.hires', 'v8.gc'
                ]
              : ['-*', '__metadata']),
          ...extraTraceCategories,
        ]
      });
    }

    if (isolationSw) {
      // The first visit, done here: register weed-sw.js and wait until it is active. The load below is controlled.
      await page.goto(benchmarkUrl, { waitUntil: 'load' });
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.register('/weed-sw.js');
        const w = reg.installing || reg.waiting || reg.active;
        if (w && w.state !== 'activated') {
          await new Promise((resolve) => w.addEventListener('statechange', () => w.state === 'activated' && resolve()));
        }
      });
    }
    await page.goto(benchmarkUrl, { waitUntil: 'networkidle' });
    if (isolationSw && !(await page.evaluate(() => self.crossOriginIsolated === true))) {
      throw new Error('weedIsolation=sw: weed-sw.js did not isolate the page');
    }
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, {
      timeout: 30000,
    });

    const sceneDims = await page.evaluate(async ({ sceneModule, sceneExport }) => {
      const sceneModuleExports = await import(sceneModule);
      const SceneClass = sceneModuleExports[sceneExport];
      if (!SceneClass) {
        throw new Error(`Benchmark scene export "${sceneExport}" not found in ${sceneModule}`);
      }

      // F-07. Did the scene actually receive the population it was asked for?
      //
      // A stress scene parameterised from `location.search` that does not find
      // its parameter falls back to a default SILENTLY: the run succeeds, prints
      // a healthy STEP_MS, exits 0, and measures the default.
      // `spritePackStressScene` reported 11139, then 5335, then 21037 across a
      // nominal 20k/60k/150k sweep - all three were the same 60000-sprite scene.
      //
      // The comparison lives in tests/bench/sceneParams.mjs so it can be tested
      // without launching a browser; a guard that can only be exercised by
      // running the thing it guards is a guard that rots.
      //
      // Scenes opt in by exporting `stressSceneConfig.requested`.
      const { compareSceneParams } = await import('/tests/bench/sceneParams.mjs');
      const requested = sceneModuleExports.stressSceneConfig?.requested || null;
      const mismatch = compareSceneParams(requested, globalThis.location.search);

      return {
        name: SceneClass.name || sceneExport,
        sceneParams: requested,
        paramMismatch: mismatch,
        width: SceneClass.config.worldWidth,
        height: SceneClass.config.worldHeight,
      };
    }, benchmarkOptions);

    const canvasWidth = benchmarkOptions.canvasWidth ?? DEFAULT_DEMO_CANVAS_WIDTH;
    const canvasHeight = benchmarkOptions.canvasHeight ?? DEFAULT_DEMO_CANVAS_HEIGHT;
    await page.setViewportSize({ width: canvasWidth, height: canvasHeight });
    // The window stays behind whatever the owner has in front (benchChromium.mjs): the launch flags above keep a
    // covered page drawing at full rate. A minimized window is another matter: the page still reports itself
    // visible, but on 2026-10-23 runs taken while the window was minimized read 4–18 % one-sided deltas on workers the
    // change could not reach (Windows slows a minimized window's processes). The window's state is read
    // through CDP four times a second; a minimized window is put back, and the time is counted so that
    // measureLib can run the measurement again.
    const windowWatch = headed ? await watchWindowState(page) : null;

    // The scene resolved a different population than the one requested. Every
    // number this run is about to produce describes a scene nobody asked for, so
    // stop before measuring rather than after.
    if (sceneDims.paramMismatch?.length) {
      // Here in Node (the import above runs in the page, where '/tests/...' is a URL): this file's neighbour.
      const { mismatchMessage } = await import('./sceneParams.mjs');
      throw new Error(mismatchMessage(sceneDims.paramMismatch));
    }
    if (sceneDims.sceneParams) {
      const shown = Object.entries(sceneDims.sceneParams)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
      console.log(`Scene parameters in effect: ${shown}`);
    }

    const runOptions = {
      ...benchmarkOptions,
      canvasWidth,
      canvasHeight,
      worldWidth: sceneDims.width,
      worldHeight: sceneDims.height,
      sceneModule: benchmarkOptions.sceneModule,
      sceneExport: benchmarkOptions.sceneExport,
    };

    let result;
    let screenshotPaths = [];

    // E-197: --input-every <ms> moves the mouse across the canvas that often while the scene runs, so the renderer's
    // INPUT_LAG stats (input to the first frame drawn with it) have inputs to time.
    const inputEvery = cliArgs['input-every'] !== undefined ? Number(cliArgs['input-every']) : 0;
    let inputStop = false;
    const inputLoop = inputEvery > 0
      ? (async () => {
          for (let k = 0; !inputStop; k++) {
            try {
              const box = await page.locator('canvas').first().boundingBox({ timeout: 1000 });
              if (box) {
                await page.mouse.move(box.x + box.width * (k % 2 ? 0.6 : 0.4), box.y + box.height * (k % 3 ? 0.45 : 0.55));
              }
            } catch {
              // No canvas yet.
            }
            await sleep(inputEvery);
          }
        })()
      : null;

    if (usePhasedScreenshots) {
      await fs.mkdir(screenshotDir, { recursive: true });
      const prepared = await page.evaluate(
        (options) => window.__WEED_BENCHMARK__.prepare(options),
        runOptions
      );

      const warmupMs = prepared.warmupMs;
      const zoomScene = runOptions.sceneExport === 'BurningBoxesScene';
      if (zoomScene) {
        await sleep(Math.max(400, Math.floor(warmupMs * 0.45)));
        await page.evaluate(() => {
          const Cam = window.WEED?.Camera;
          if (!Cam || typeof Cam.setZoom !== 'function') return;
          Cam.setZoom((Cam.zoom || 1) * 1.8);
        });
        await sleep(Math.max(400, Math.floor(warmupMs * 0.2)));
        await page.evaluate(() => {
          const Cam = window.WEED?.Camera;
          if (!Cam || typeof Cam.setZoom !== 'function') return;
          Cam.setZoom(Math.max(0.35, (Cam.zoom || 1) / 1.8));
        });
        await sleep(Math.max(200, warmupMs - Math.floor(warmupMs * 0.45) - Math.floor(warmupMs * 0.2)));
      } else {
        await sleep(warmupMs);
      }
      screenshotPaths.push(
        await captureCanvasScreenshot(page, path.join(screenshotDir, '01-post-warmup.png'))
      );

      await page.evaluate(() => window.__WEED_BENCHMARK__.beginMeasure());

      const halfMs = Math.floor(prepared.durationMs / 2);
      await sleep(halfMs);
      screenshotPaths.push(
        await captureCanvasScreenshot(page, path.join(screenshotDir, '02-mid-measure.png'))
      );

      await sleep(prepared.durationMs - halfMs);
      screenshotPaths.push(
        await captureCanvasScreenshot(page, path.join(screenshotDir, '03-end-measure.png'))
      );

      result = await page.evaluate(() => window.__WEED_BENCHMARK__.collect());
    } else {
      result = await page.evaluate((options) => window.__WEED_BENCHMARK__.run(options), runOptions);
    }
    inputStop = true;
    if (inputLoop) await inputLoop;
    // Where the window is now: the next headed run opens there (benchWindow.mjs).
    if (headed && !stockFirefox) await rememberBenchWindow(page);

    if (trace) {
      const memoryUsage = await page.evaluate(() => {
        if (performance.memory) {
            return {
                jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
                totalJSHeapSize: performance.memory.totalJSHeapSize,
                usedJSHeapSize: performance.memory.usedJSHeapSize
            };
        }
        return null;
      });
      await fs.writeFile(path.join(path.dirname(outputPath), 'memory_snapshot.json'), JSON.stringify(memoryUsage, null, 2), 'utf8');
      await browser.stopTracing();
      console.log(`Trace saved to ${path.join(path.dirname(outputPath), 'engine_trace.json')}${servedRoot === repoRoot ? '' : `: read it with --root ${servedRoot}`}`);
      console.log(`Memory snapshot saved to ${path.join(path.dirname(outputPath), 'memory_snapshot.json')}`);
    }

    const windowState = windowWatch ? windowWatch.stop() : null;
    if (windowState && windowState.minimizedMs > 0) {
      console.warn(`WARNING: the window was minimized for about ${windowState.minimizedMs} ms during this run: these numbers are not the scene's`);
    }

    // The measured window beside V8's logs, whose times count from each worker's own start (summarizeV8Deopt.mjs).
    if (v8LogDir && result.metadata?.window) {
      await fs.writeFile(path.join(v8LogDir, 'window.json'), `${JSON.stringify(result.metadata.window)}\n`, 'utf8');
    }

    if (Number.isFinite(processCpu.begin) && Number.isFinite(processCpu.end)) {
      result.processCpu = { cpuMs: (processCpu.end - processCpu.begin) * 1000, processes: processCpu.processes };
    }
    result.metadata = {
      ...result.metadata,
      windowState,
      playwrightHeadless: !headed,
      chromiumBackgroundThrottleMitigation: !allowThrottle,
      chromiumExtraArgs: launchArgs,
      browserChannel,
      jsFlags: jsFlags || undefined,
      v8LogDir: v8LogDir || undefined,
      gameEngineDebug: Boolean(benchmarkOptions.debug),
      collectDetailedStats: Boolean(benchmarkOptions.collectDetailedStats),
      collectGpuStats: Boolean(benchmarkOptions.collectGpuStats),
      benchmarkNote:
        'Headed runs: keep the Chromium window visible and not minimized for comparable FPS; hidden/occluded windows can still throttle despite launch flags.',
      ...(screenshotPaths.length > 0
        ? {
            screenshots: screenshotPaths,
            screenshotDir,
          }
        : {}),
    };

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, JSON.stringify(result, null, 2) + '\n', 'utf8');

    const throttleNote = allowThrottle
      ? 'Chromium background-throttle mitigation off (--allow-throttle)'
      : 'Chromium background-throttle mitigation on (minimize/occlude less punishing)';
    console.log(
      `Benchmark report written to ${outputPath} (${headed ? 'headed' : 'headless'} ${browserChannel}` +
        `${browserChannel.includes('firefox') ? '' : `; ${throttleNote}`})`
    );
    if (screenshotPaths.length > 0) {
      console.log(`Screenshots (${screenshotPaths.length}): ${screenshotDir}`);
      for (const p of screenshotPaths) {
        console.log(`  ${p}`);
      }
    }
    console.log(`Main thread average FPS: ${result.mainThread.averageFPS.toFixed(2)}`);
    if (result.processCpu) {
      const fps = result.mainThread.exactFPS ?? result.mainThread.averageFPS;
      const frames = fps * (result.measurementDurationMs / 1000);
      console.log(
        `Process CPU: ${result.processCpu.cpuMs.toFixed(0)} ms over the window (${result.processCpu.processes} processes)` +
          (frames > 0 ? `, ${(result.processCpu.cpuMs / frames).toFixed(2)} ms a presented frame` : ''),
      );
    }
    // Name the scene that actually ran, next to the number it produced.
    // A wrong-scene run is otherwise indistinguishable from a right one: the
    // same 60.00 FPS, the same worker lines, exit 0.
    const ranScene =
      result.scene?.name || benchmarkOptions.sceneExport || '(unknown)';
    const ranModule = benchmarkOptions.sceneModule || '(unknown)';
    console.log(
      `Scene measured: ${ranScene}  (${ranModule})` +
        (benchmarkOptions.sceneExplicit
          ? ''
          : '  <- DEFAULTS, no --scene was passed (this is ballsScene)'),
    );
    console.log(
      `Window: warmup ${benchmarkOptions.warmupMs} ms, measured ${benchmarkOptions.durationMs} ms, ` +
        `sample ${benchmarkOptions.sampleIntervalMs} ms`,
    );
    for (const worker of result.workers) {
      console.log(formatWorkerConsoleLine(worker));
    }
  } finally {
    if (browser) {
      await browser.close();
    }
    await server.close();
    if (v8LogDir) {
      await collectV8LogFiles({ v8LogDir, userDataDir, repoRoot });
      console.log(`V8 log dir: ${v8LogDir}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  // N-254: a scene that failed while booting gets its own exit code, which measureLib does not run again.
  process.exitCode = BOOT_FAILURE_PATTERN.test(String(error?.message || error)) ? BOOT_FAILURE_EXIT : 1;
});

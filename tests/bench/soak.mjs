/**
 * What a long session leaves behind (M16): one page that plays a scene, resizes its canvas and switches to another
 * scene and back many times, with a census of the page and of every worker between the steps. A census collects the
 * garbage first and then counts what is still held: the JS heap, the array buffers behind it, and the live objects of
 * the classes that own memory outside the heap (WebGL and WebGPU objects, shared memories, bitmaps, ports, listeners),
 * and, on Windows, the GPU memory Chrome's GPU process holds (dedicated and shared, from the GPU Process Memory
 * counters). What grows with the steps is a leak; a cache that fills up and stops is not, so each phase is read twice,
 * at its middle and at its end, and only what grew in both halves is reported.
 *
 *   node tests/bench/soak.mjs [--scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene]
 *     [--query k=v&k2=v2] [--play-ms 60000] [--resizes 60] [--switches 12] [--warmup-ms 10000] [--settle-ms 4000]
 *     [--switch-scene /demos/ballsScene/ballsScene.js#BallsScene] [--keep-workers false]
 *     [--channel chrome|chromium] [--headless] [--root dir] [--output soak.json] [--snapshots dir]
 *
 * --snapshots saves the page's heap at the start and at the end of each phase, <phase>-start.heapsnapshot and
 * <phase>-end.heapsnapshot: heapSnapshotDiff.mjs names what grew and what holds it.
 *
 * A phase with 0 steps is left out. Exits 1 when something grew. From Git Bash set MSYS_NO_PATHCONV=1.
 *
 * The scene runs at 1280x720; each resize is to a size the canvas has not had yet (a window dragged by its corner), and
 * the phase ends at 1280x720 again, so both censuses see the same canvas.
 *
 * The switch phase (SST-9): a step is one cycle, the scene changed to --switch-scene and back, in one GameEngine. With
 * keepWorkers (the engine's default) the workers live through the changes: each reset and serves the next scene, so
 * what a scene leaves in a worker stays there, and the census of every worker after each cycle shows it. The renderer
 * worker destroys its GPU context at each change, so the GPU process's memory is read after each cycle too. Each
 * cycle's row (the page's heap, the workers' heap and buffers summed, the GPU memory, how many workers the change kept)
 * is printed and saved; a cycle that kept no worker with keepWorkers on is an error. `--keep-workers false` runs the
 * same phase with new workers each scene (the control).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';
import { parseArgs } from './microbenchHelpers.mjs';
import { attachWorkers } from './workerCdp.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGE = 'page';
const WIDTH = 1280;
const HEIGHT = 720;

/** Classes whose objects hold memory outside the JS heap, or keep a scene alive by being referenced. */
const COUNTED = [
  'WebGLTexture', 'WebGLBuffer', 'WebGLFramebuffer', 'WebGLRenderbuffer', 'WebGLVertexArrayObject', 'WebGLProgram',
  'WebGLShader', 'WebGLQuery', 'WebGLSync', 'WebGLSampler',
  'GPUTexture', 'GPUTextureView', 'GPUBuffer', 'GPUBindGroup', 'GPUBindGroupLayout', 'GPUPipelineLayout',
  'GPURenderPipeline', 'GPUComputePipeline', 'GPUShaderModule', 'GPUSampler', 'GPUQuerySet', 'GPURenderBundle',
  'SharedArrayBuffer', 'ArrayBuffer', 'WebAssembly.Memory', 'WebAssembly.Instance', 'ImageBitmap', 'OffscreenCanvas',
  'HTMLCanvasElement', 'Worker', 'MessagePort', 'AudioNode', 'Map', 'Set', 'Promise',
];

/**
 * A count that grew by less than this a step is not a leak of the step: a Map made once by a late code path, a promise
 * in flight at the census.
 */
const COUNT_PER_STEP = 0.25;
/**
 * Heap and buffer bytes a step (a minute of play, a resize, a cycle of two scene changes) may grow: type feedback and
 * compiled code grow a little for a while.
 */
const BYTES_PER_STEP = { play: 256 * 1024, resize: 4 * 1024, switch: 192 * 1024 };
/** The GPU process's memory a step may grow: the driver's own pools move by some hundreds of KB. */
const GPU_BYTES_PER_STEP = 1024 * 1024;
/** Cycles before the switch phase's first census: modules, compiled wasm, the atlas cache and the load's code fill. */
const WARM_CYCLES = 2;
/** The census's name for the GPU process's memory. */
const GPU = 'gpu-process';

const args = parseArgs();
const scene = String(args.scene || '/demos/predatorScene/predatorScene.js');
const sceneExport = String(args['scene-export'] || 'PredatorScene');
const [otherScene, otherExport] = String(args['switch-scene'] || '/demos/ballsScene/ballsScene.js#BallsScene').split('#');
const keepWorkers = String(args['keep-workers'] ?? 'true') !== 'false';
const playMs = Number(args['play-ms'] ?? 60000);
const resizes = Number(args.resizes ?? 60) & ~1;
const switches = Number(args.switches ?? 12) & ~1;
const warmupMs = Number(args['warmup-ms'] ?? 10000);
const settleMs = Number(args['settle-ms'] ?? 4000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What one isolate (the page, or a worker) still holds after a full collection: { name: number }. */
async function censusOf(send) {
  await send('HeapProfiler.enable');
  // Twice: what the first frees through finalizers (a GL object's wrapper) is collected by the second.
  await send('HeapProfiler.collectGarbage');
  await send('HeapProfiler.collectGarbage');
  const heap = await send('Runtime.getHeapUsage');
  const out = { heapBytes: heap.usedSize, bufferBytes: heap.backingStorageSize ?? 0, domBytes: heap.embedderHeapUsedSize ?? 0 };
  const group = { objectGroup: 'soak' };
  for (const name of COUNTED) {
    const expression = `(() => { try { return ${name}.prototype; } catch { return null; } })()`;
    const { result: prototype } = await send('Runtime.evaluate', { expression, ...group });
    if (!prototype.objectId) continue;
    const { objects } = await send('Runtime.queryObjects', { prototypeObjectId: prototype.objectId, ...group });
    const { result } = await send('Runtime.callFunctionOn', {
      objectId: objects.objectId, functionDeclaration: 'function () { return this.length; }', returnByValue: true,
    });
    out[name] = result.value;
  }
  await send('Runtime.releaseObjectGroup', group);
  return out;
}

/**
 * Windows: the GPU memory process `pid` holds, { dedicatedBytes, sharedBytes } summed over its adapters (the GPU
 * Process Memory counters, as Task Manager reads them); null elsewhere or when the counters say nothing of it.
 */
function gpuMemoryOf(pid) {
  if (process.platform !== 'win32' || !pid) return Promise.resolve(null);
  const counters = ['Dedicated Usage', 'Shared Usage'].map((c) => `\\GPU Process Memory(*)\\${c}`);
  return new Promise((resolve) => {
    execFile('typeperf', [...counters, '-sc', '1'], { encoding: 'utf8', maxBuffer: 1 << 24 }, (error, stdout) => {
      if (error && !stdout) return resolve(null);
      const lines = stdout.split(/\r?\n/).filter((l) => l.startsWith('"'));
      if (lines.length < 2) return resolve(null);
      const cells = (line) => line.slice(1, -1).split('","');
      const [names, values] = [cells(lines[0]), cells(lines[1])];
      const out = { dedicatedBytes: 0, sharedBytes: 0 };
      let seen = false;
      for (let i = 1; i < names.length; i++) {
        if (!names[i].includes(`(pid_${pid}_`)) continue;
        seen = true;
        out[names[i].endsWith('Dedicated Usage') ? 'dedicatedBytes' : 'sharedBytes'] += Number(values[i]) || 0;
      }
      resolve(seen ? out : null);
    });
  });
}

/** Chrome's GPU process id, from the browser's own session (0 when it names none). */
async function gpuProcessId(browser) {
  try {
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    await session.detach();
    return processInfo.find((p) => /gpu/i.test(p.type))?.id ?? 0;
  } catch {
    return 0;
  }
}

/** The page's census and every worker's: { page: {...}, 'pixiWorker.js': {...}, 'logicWorker.js#2': {...} }. */
async function census(cdp, workers, gpuPid = 0) {
  const out = {};
  const page = await censusOf((m, p) => cdp.send(m, p));
  // After its collection: a readout that sets textContent leaves a text node a time until then.
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  out[PAGE] = { ...page, listeners: metrics.JSEventListeners, domNodes: metrics.Nodes };
  // Each worker is an isolate of its own: all at once, or a census takes 20 s of forced collections.
  const names = new Map();
  for (const [sessionId, file] of workers.sessions) {
    let name = file;
    for (let n = 2; names.has(name); n++) name = `${file}#${n}`;
    names.set(name, sessionId);
  }
  await Promise.all([...names].map(async ([name, sessionId]) => {
    try {
      out[name] = await censusOf((m, p) => workers.sendTo(sessionId, m, p));
    } catch (error) {
      // A short-lived worker (the atlas build's) may end under the census.
      console.warn(`[soak] ${name}: ${error.message}`);
    }
  }));
  // Last, after every isolate's collections: a context the collections finalized has given its memory back by now.
  const gpu = await gpuMemoryOf(gpuPid);
  if (gpu) out[GPU] = gpu;
  return out;
}

const isBytes = (what) => what.endsWith('Bytes');
const show = (what, v) => (isBytes(what) ? `${(v / 1024).toFixed(1)} KB` : String(Math.round(v * 100) / 100));
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

/** What grew in both halves of a phase: [{ where, what, start, middle, end, perStep }], the steps counted in `steps`. */
function grown(kind, steps, start, middle, end) {
  const rows = [];
  const half = steps / 2;
  for (const where of Object.keys(end)) {
    if (!start[where] || !middle[where]) continue;
    for (const what of Object.keys(end[where])) {
      const [a, b, c] = [start[where][what], middle[where][what], end[where][what]];
      const least = (where === GPU ? GPU_BYTES_PER_STEP : isBytes(what) ? BYTES_PER_STEP[kind] : COUNT_PER_STEP) * half;
      if (b - a >= least && c - b >= least) rows.push({ where, what, start: a, middle: b, end: c, perStep: (c - a) / steps });
    }
  }
  return rows;
}

/** The page's heap saved to `file` (DevTools opens it too). */
async function saveSnapshot(cdp, file) {
  const out = fs.createWriteStream(file);
  const onChunk = ({ chunk }) => out.write(chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await new Promise((resolve) => out.end(resolve));
}

const snapshots = typeof args.snapshots === 'string' ? path.resolve(args.snapshots) : null;
if (snapshots) fs.mkdirSync(snapshots, { recursive: true });
const server = await createStaticBenchmarkServer(typeof args.root === 'string' ? path.resolve(args.root) : repoRoot);
const browser = await chromium.launch({
  ...(args.channel === 'chromium' ? {} : { channel: 'chrome' }),
  headless: Boolean(args.headless),
  args: [
    '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion', ...benchWindowArgs(),
  ],
});
const report = { scene, query: args.query || '', date: new Date().toISOString(), phases: {} };
const problems = [];
try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|wasm streaming compile|ArrayBuffer instantiation/.test(m.text())) {
      problems.push(`console error: ${m.text()}`);
    }
    // Pre-render's own warnings (a sprite whose animation its sheet lacks, N-671) are problems too: once each per
    // worker, and a long session is where a rare one shows.
    if (m.type() === 'warning' && m.text().startsWith('[PRE_RENDER]')) problems.push(`console warning: ${m.text()}`);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const workers = await attachWorkers(cdp);

  const query = ['src=1', ...(args.query ? [String(args.query)] : [])].join('&');
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${query}`, { waitUntil: 'networkidle' });
  await page.evaluate(async ({ width, height, keepWorkers }) => {
    const { default: WEED } = await import('/src/index.js');
    window.__soak = new WEED.GameEngine({
      autoResize: false, canvasWidth: width, canvasHeight: height, injectStyles: false, preventContextMenu: false,
      preventDefaultKeys: false, debug: false, keepWorkers,
    });
  }, { width: WIDTH, height: HEIGHT, keepWorkers });
  const gpuPid = await gpuProcessId(browser);
  if (!gpuPid) console.warn('[soak] no GPU process found: GPU memory is not read');
  /** Loads `path`'s `name` in the page's engine; how many workers the change kept. */
  const loadScene = (path, name) => page.evaluate(async ({ path, name }) => {
    await window.__soak.loadScene(path, { export: name });
    return window.__soak.currentScene?.workersKept ?? 0;
  }, { path, name });
  const loadMain = () => loadScene(scene, sceneExport);
  const resize = (width, height) => page.evaluate(([width, height]) => window.__soak.resize(width, height), [width, height]);
  const takeCensus = () => census(cdp, workers, gpuPid);

  /** The end of a phase: what grew in both halves, printed and kept in the report. */
  const endPhase = (kind, steps, unit, started, start, middle, end, extra = {}) => {
    const rows = grown(kind, steps, start, middle, end);
    report.phases[kind] = { steps, unit, start, middle, end, grown: rows, ...extra };
    console.log(`\n== ${kind}: ${+steps.toFixed(2)} ${unit}s in ${((Date.now() - started) / 1000).toFixed(0)} s: ${rows.length ? `${rows.length} growing` : 'nothing grew'}`);
    for (const r of rows) {
      console.log(`  ${r.where}  ${r.what}: ${show(r.what, r.start)} > ${show(r.what, r.middle)} > ${show(r.what, r.end)}  (${show(r.what, r.perStep)} a ${unit})`);
    }
    for (const where of Object.keys(end)) {
      const [s, e] = [start[where], end[where]];
      if (!s) continue;
      if (where === GPU) console.log(`  . ${where}: dedicated ${mb(s.dedicatedBytes)} > ${mb(e.dedicatedBytes)}, shared ${mb(s.sharedBytes)} > ${mb(e.sharedBytes)}`);
      else console.log(`  . ${where}: heap ${show('heapBytes', s.heapBytes)} > ${show('heapBytes', e.heapBytes)}, buffers ${show('bufferBytes', s.bufferBytes)} > ${show('bufferBytes', e.bufferBytes)}`);
    }
  };

  /** Runs `step` for each of a phase's steps, with a census before, at the middle and at the end. */
  const runPhase = async (kind, steps, unit, step) => {
    if (steps <= 0) return;
    const started = Date.now();
    const start = await takeCensus();
    if (snapshots) await saveSnapshot(cdp, path.join(snapshots, `${kind}-start.heapsnapshot`));
    await step(0, 0.5);
    const middle = await takeCensus();
    await step(0.5, 1);
    const end = await takeCensus();
    if (snapshots) await saveSnapshot(cdp, path.join(snapshots, `${kind}-end.heapsnapshot`));
    endPhase(kind, steps, unit, started, start, middle, end);
  };

  await loadMain();
  await sleep(warmupMs);

  await runPhase('play', playMs / 60000, 'minute', () => sleep(playMs / 2));

  await runPhase('resize', resizes, 'resize', async (from, to) => {
    for (let i = resizes * from; i < resizes * to; i++) {
      // Every size new, the sides moving apart, as a dragged corner does.
      await resize(WIDTH - 2 - i * 5, HEIGHT - 2 - i * 3);
      await sleep(120);
    }
    await resize(WIDTH, HEIGHT);
    await sleep(settleMs);
  });

  // The switch phase: a cycle changes to the other scene and back, in the same engine, with its workers kept (SST-9).
  // The first cycles fill what is kept on purpose (modules, the compiled wasm, the atlas cache) and compile the load's
  // own code, so the first census is after them. A census after every cycle: each cycle's row is the trend.
  if (switches > 0) {
    const cycle = async () => {
      const keptB = await loadScene(otherScene, otherExport);
      await sleep(1500);
      const keptA = await loadMain();
      await sleep(1500);
      if (keepWorkers && (keptA === 0 || keptB === 0)) problems.push(`a scene change kept no worker (to the other scene ${keptB}, back ${keptA})`);
      return Math.min(keptA, keptB);
    };
    for (let i = 0; i < WARM_CYCLES; i++) await cycle();
    await sleep(settleMs);
    const started = Date.now();
    const rows = [];
    const row = (n, kept, c) => {
      const workersOnly = Object.entries(c).filter(([where]) => where !== PAGE && where !== GPU).map(([, v]) => v);
      const sum = (what) => workersOnly.reduce((s, v) => s + (v[what] || 0), 0);
      const r = {
        cycle: n, kept, workers: workersOnly.length, pageHeapBytes: c[PAGE].heapBytes, pageBufferBytes: c[PAGE].bufferBytes,
        workersHeapBytes: sum('heapBytes'), workersBufferBytes: sum('bufferBytes'), webglTextures: sum('WebGLTexture'),
        gpuTextures: sum('GPUTexture'), gpuDedicatedBytes: c[GPU]?.dedicatedBytes ?? NaN, gpuSharedBytes: c[GPU]?.sharedBytes ?? NaN,
      };
      rows.push(r);
      console.log(`  cycle ${String(n).padStart(3)}: kept ${r.kept}/${r.workers} workers, page heap ${mb(r.pageHeapBytes)}, workers heap ${mb(r.workersHeapBytes)}, buffers ${mb(r.workersBufferBytes)}, GL textures ${r.webglTextures}, GPU dedicated ${mb(r.gpuDedicatedBytes)}, shared ${mb(r.gpuSharedBytes)}`);
    };
    console.log(`\n== switch: ${scene}#${sceneExport} <> ${otherScene}#${otherExport}, keepWorkers ${keepWorkers}`);
    const start = await takeCensus();
    if (snapshots) await saveSnapshot(cdp, path.join(snapshots, 'switch-start.heapsnapshot'));
    row(0, NaN, start);
    let middle = start;
    let end = start;
    for (let n = 1; n <= switches; n++) {
      const kept = await cycle();
      await sleep(settleMs);
      end = await takeCensus();
      row(n, kept, end);
      if (n === switches / 2) middle = end;
    }
    if (snapshots) await saveSnapshot(cdp, path.join(snapshots, 'switch-end.heapsnapshot'));
    const slope = (what) => {
      const pts = rows.filter((r) => Number.isFinite(r[what]));
      const mx = pts.reduce((s, r) => s + r.cycle, 0) / pts.length;
      const my = pts.reduce((s, r) => s + r[what], 0) / pts.length;
      const sxx = pts.reduce((s, r) => s + (r.cycle - mx) ** 2, 0);
      return sxx ? pts.reduce((s, r) => s + (r.cycle - mx) * (r[what] - my), 0) / sxx : NaN;
    };
    const trend = Object.fromEntries(['pageHeapBytes', 'workersHeapBytes', 'workersBufferBytes', 'gpuDedicatedBytes', 'gpuSharedBytes']
      .map((what) => [what, slope(what)]));
    console.log(`  trend a cycle: ${Object.entries(trend).map(([what, v]) => `${what} ${(v / 1024).toFixed(1)} KB`).join(', ')}`);
    endPhase('switch', switches, 'cycle', started, start, middle, end, { keepWorkers, other: `${otherScene}#${otherExport}`, cycles: rows, trend });
  }
  await rememberBenchWindow(page);
} finally {
  await browser.close();
  await server.close();
}
for (const p of problems.slice(0, 20)) console.error(p);
if (typeof args.output === 'string') fs.writeFileSync(args.output, JSON.stringify({ ...report, problems }, null, 2));
const growing = Object.values(report.phases).reduce((n, phase) => n + phase.grown.length, 0);
console.log(`\n${growing ? `GROWING: ${growing}` : 'OK: nothing grew'}${problems.length ? `, ${problems.length} errors on the page` : ''}`);
process.exitCode = growing || problems.length ? 1 : 0;

/**
 * What a long session leaves behind (M16): one page that plays a scene, resizes its canvas and loads the scene again
 * many times, with a census of the page and of every worker between the steps. A census collects the garbage first and
 * then counts what is still held: the JS heap, the array buffers behind it, and the live objects of the classes that
 * own memory outside the heap (WebGL and WebGPU objects, shared memories, bitmaps, ports, listeners). What grows with
 * the steps is a leak; a cache that fills up and stops is not, so each phase is read twice, at its middle and at its
 * end, and only what grew in both halves is reported.
 *
 *   node tests/bench/soak.mjs [--scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene]
 *     [--query k=v&k2=v2] [--play-ms 60000] [--resizes 60] [--reloads 12] [--warmup-ms 10000] [--settle-ms 4000]
 *     [--channel chrome|chromium] [--headless] [--root dir] [--output soak.json] [--snapshots dir]
 *
 * --snapshots saves the page's heap at the start and at the end of each phase, <phase>-start.heapsnapshot and
 * <phase>-end.heapsnapshot: heapSnapshotDiff.mjs names what grew and what holds it.
 *
 * A phase with 0 steps is left out. Exits 1 when something grew. From Git Bash set MSYS_NO_PATHCONV=1.
 *
 * The scene runs at 1280x720; each resize is to a size the canvas has not had yet (a window dragged by its corner), and
 * the phase ends at 1280x720 again, so both censuses see the same canvas. A reload starts new workers, so what a worker
 * held goes with it: that phase reads the page (scenes, workers, shared memories, listeners kept by a reference).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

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
/** Heap and buffer bytes a step (a minute of play) may grow: type feedback and compiled code grow a little for a while. */
const BYTES_PER_STEP = { play: 256 * 1024, resize: 4 * 1024, reload: 96 * 1024 };
/** Scene loads before the reload phase's first census. */
const WARM_RELOADS = 4;

const args = parseArgs();
const scene = String(args.scene || '/demos/predatorScene/predatorScene.js');
const sceneExport = String(args['scene-export'] || 'PredatorScene');
const playMs = Number(args['play-ms'] ?? 60000);
const resizes = Number(args.resizes ?? 60) & ~1;
const reloads = Number(args.reloads ?? 12) & ~1;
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

/** The page's census and every worker's: { page: {...}, 'pixiWorker.js': {...}, 'logicWorker.js#2': {...} }. */
async function census(cdp, workers) {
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
  return out;
}

const isBytes = (what) => what.endsWith('Bytes');
const show = (what, v) => (isBytes(what) ? `${(v / 1024).toFixed(1)} KB` : String(Math.round(v * 100) / 100));

/** What grew in both halves of a phase: [{ where, what, start, middle, end, perStep }], the steps counted in `steps`. */
function grown(kind, steps, start, middle, end) {
  const rows = [];
  const half = steps / 2;
  for (const where of Object.keys(end)) {
    if (!start[where] || !middle[where]) continue;
    for (const what of Object.keys(end[where])) {
      const [a, b, c] = [start[where][what], middle[where][what], end[where][what]];
      const least = (isBytes(what) ? BYTES_PER_STEP[kind] : COUNT_PER_STEP) * half;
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
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const workers = await attachWorkers(cdp);

  const query = ['src=1', ...(args.query ? [String(args.query)] : [])].join('&');
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${query}`, { waitUntil: 'networkidle' });
  await page.evaluate(async ({ width, height }) => {
    const { default: WEED } = await import('/src/index.js');
    window.__soak = new WEED.GameEngine({
      autoResize: false, canvasWidth: width, canvasHeight: height, injectStyles: false, preventContextMenu: false,
      preventDefaultKeys: false, debug: false,
    });
  }, { width: WIDTH, height: HEIGHT });
  const loadScene = () => page.evaluate(async ({ scene, sceneExport }) => {
    await window.__soak.loadScene(scene, { export: sceneExport });
  }, { scene, sceneExport });
  const resize = (width, height) => page.evaluate(([w, h]) => window.__soak.resize(w, h), [width, height]);

  /** Runs `step` for each of a phase's steps, with a census before, at the middle and at the end. */
  const runPhase = async (kind, steps, unit, step) => {
    if (steps <= 0) return;
    const started = Date.now();
    const start = await census(cdp, workers);
    if (snapshots) await saveSnapshot(cdp, path.join(snapshots, `${kind}-start.heapsnapshot`));
    await step(0, 0.5);
    const middle = await census(cdp, workers);
    await step(0.5, 1);
    const end = await census(cdp, workers);
    if (snapshots) await saveSnapshot(cdp, path.join(snapshots, `${kind}-end.heapsnapshot`));
    const rows = grown(kind, steps, start, middle, end);
    report.phases[kind] = { steps, unit, start, middle, end, grown: rows };
    console.log(`\n== ${kind}: ${+steps.toFixed(2)} ${unit}s in ${((Date.now() - started) / 1000).toFixed(0)} s: ${rows.length ? `${rows.length} growing` : 'nothing grew'}`);
    for (const r of rows) {
      console.log(`  ${r.where}  ${r.what}: ${show(r.what, r.start)} > ${show(r.what, r.middle)} > ${show(r.what, r.end)}  (${show(r.what, r.perStep)} a ${unit})`);
    }
    for (const where of Object.keys(end)) {
      const s = start[where];
      if (s) console.log(`  . ${where}: heap ${show('heapBytes', s.heapBytes)} > ${show('heapBytes', end[where].heapBytes)}, buffers ${show('bufferBytes', s.bufferBytes)} > ${show('bufferBytes', end[where].bufferBytes)}`);
    }
  };

  await loadScene();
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

  // The first reloads fill what is kept on purpose (modules, the compiled wasm, the atlas cache) and compile the load's
  // own code: the page's heap grew about 200 KB a reload in the first four, 58 KB a reload over the next 24 (Predator,
  // 2026-12-10: the browser's resource timings and V8's code, nothing of the engine's).
  if (reloads > 0) {
    for (let i = 0; i < WARM_RELOADS; i++) await loadScene();
    await sleep(settleMs);
  }
  await runPhase('reload', reloads, 'reload', async (from, to) => {
    for (let i = reloads * from; i < reloads * to; i++) {
      await loadScene();
      await sleep(1500);
    }
    await sleep(settleMs);
  });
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

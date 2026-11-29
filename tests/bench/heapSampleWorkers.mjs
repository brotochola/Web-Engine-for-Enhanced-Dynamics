/**
 * Where workers allocate, in Chrome: a sampling heap profile of chosen workers
 * while a scene runs, counting the objects minor and major GCs have already
 * collected (allocation sites, not the live heap). Node's V8 can disagree: it
 * boxed nothing on paths where Chrome made a heap number per entity (E-66).
 *
 *   node tests/bench/heapSampleWorkers.mjs --scene /demos/predatorScene/predatorScene.js \
 *     --scene-export PredatorScene --workers preRenderWorker,logicWorker [--query k=v] \
 *     [--warmup-ms 10000] [--sample-ms 8000] [--camera-zoom min|<zoom>] [--output heap.json]
 *
 * `--root <dir>` serves another checkout (a worktree, which has no node_modules of its own), so one script samples
 * both sides of a change, base and branch, with the same scene and flags.
 *
 * `--headed` opens a window (where the bench's windows open, benchWindow.mjs) instead of running headless: a visible
 * page tiers as the game does, and draws on the GPU (WebGPU scenes need it). Sound is muted either way.
 *
 * `--callers N`: each site's callers as the chain of its N nearest (caller < its caller < …), not the caller alone, for
 * a site reached through a library's shared code (Pixi's event emitter, its bind calls).
 *
 * `main-thread` among --workers samples the page's own thread too (the scene's loop and input), reported as `main`.
 *
 * From Git Bash set MSYS_NO_PATHCONV=1, as for the benchmark runner. Prints, per
 * worker, the top allocating functions in KB/s and their callers. Sampling, so a
 * site is accurate to about samplingInterval (1 KB) per sample; compare totals
 * of the same scene, not single small rows. The scene's numbers mean nothing
 * here: the profiler slows every allocation. Only workers the page itself starts
 * are reached (the page's auto-attach), so a worker started by another worker
 * does not show up.
 *
 * Per frame too: the frames each sampled worker published in the window (the scene's running frame totals,
 * src/util/frameTotals.js, read at the sample's start and stop) and its bytes per frame, since the profiler's
 * slowdown changes the frame rate and with it the KB/s. A worker is matched to its totals by its file and its
 * workerIndex; a tree whose scene keeps no totals reports KB/s only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { benchWindowArgs } from './benchWindow.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

// Runs inside each worker: the engine worker object on self and its workerIndex (the physics host has none).
const WORKER_ID_PROBE = `(() => {
  for (const key of ['logicWorker', 'spatialWorker', 'preRenderWorker', 'particleWorker', 'pixiRenderer']) {
    const w = self[key];
    if (w && typeof w === 'object') return { key, index: typeof w.workerIndex === 'number' ? w.workerIndex : 0 };
  }
  return null;
})()`;

/** The benchmark's id for a worker (workerBenchmarkMetrics.js's layout): its file and WORKER_ID_PROBE's answer. */
function workerId(file, probe) {
  if (/box2d/i.test(file)) return 'physics';
  if (!probe) return null;
  switch (probe.key) {
    case 'logicWorker': return `logic${probe.index}`;
    case 'spatialWorker': return `spatial${probe.index}`;
    case 'preRenderWorker': return `preRender${probe.index}`;
    case 'particleWorker': return 'particle';
    case 'pixiRenderer': return 'renderer';
    default: return null;
  }
}

/** Every worker's published frames so far ({ id: frames }), from the scene's running totals; null without them. */
function readFrameTotals(page) {
  return page.evaluate(async () => {
    const scene = window.__WEED_BENCHMARK__.getScene?.();
    if (!scene || !scene.buffers || !scene.buffers.frameTotals) return null;
    const frameTotals = await import('/src/util/frameTotals.js');
    const { createWorkerBenchmarkReader } = await import('/tests/bench/workerBenchmarkMetrics.js');
    const snap = createWorkerBenchmarkReader(scene, { frameTotals }).snapshot(performance.now(), { totals: true });
    return Object.fromEntries(snap.workers.map((w) => [w.id, w.totals ? w.totals.frames : null]));
  }).catch(() => null);
}

const args = parseArgs(process.argv.slice(2));
if (!args.scene || !args['scene-export'] || !args.workers) {
  console.error('usage: heapSampleWorkers.mjs --scene <module> --scene-export <Class> --workers <a,b> [--query k=v] [--warmup-ms N] [--sample-ms N] [--root dir] [--headed] [--callers N] [--output file]');
  process.exit(2);
}
const sceneModule = args.scene;
const sceneExport = args['scene-export'];
const wanted = String(args.workers).split(',');
const warmupMs = Number(args['warmup-ms'] ?? 10000);
const sampleMs = Number(args['sample-ms'] ?? 8000);

// --root: the tree whose src/ and scenes are served (default this checkout).
const serveRoot = typeof args.root === 'string' ? path.resolve(args.root) : repoRoot;
const server = await createStaticBenchmarkServer(serveRoot);
const headed = Boolean(args.headed);
const launchArgs = ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
if (os.platform() === 'win32') launchArgs.push('--disable-features=CalculateNativeWinOcclusion');
if (headed) launchArgs.push(...benchWindowArgs());
const browser = await chromium.launch({ channel: 'chrome', headless: !headed, args: launchArgs });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  const cdp = await page.context().newCDPSession(page);

  // Dedicated workers have no Playwright CDP session; reach them through the
  // page's auto-attach and Target.sendMessageToTarget.
  let nextId = 1;
  const pending = new Map();
  const sessions = new Map();
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const m = JSON.parse(message);
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  });
  // `main-thread` in --workers: the page's own thread too (the scene's loop, input), through the page's session.
  const MAIN = 'main-thread';
  const sendTo = (sessionId, method, params = {}) => {
    if (sessionId === MAIN) return cdp.send(method, params);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
    });
  };
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker' && wanted.some((w) => targetInfo.url.includes(w))) {
      sessions.set(sessionId, targetInfo.url.split('/').pop().split('?')[0]);
    }
  });
  // A worker that ends (a short-lived helper) detaches; sampling it again would throw.
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => sessions.delete(sessionId));
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });

  const qs = ['src=1'];
  if (typeof args.query === 'string') qs.push(args.query.replace(/^\?/, ''));
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${qs.join('&')}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
  const dims = await page.evaluate(async ({ sceneModule, sceneExport }) => {
    const C = (await import(sceneModule))[sceneExport];
    return { width: C.config.worldWidth, height: C.config.worldHeight };
  }, { sceneModule, sceneExport });
  await page.setViewportSize({ width: 1280, height: 720 });
  const run = page.evaluate((o) => window.__WEED_BENCHMARK__.run(o), {
    // The scene must outlive the stops below (a busy worker's profile takes seconds to come back);
    // the browser closes once they are in, so the long window costs nothing.
    warmupMs: warmupMs + sampleMs, durationMs: 60000, sampleIntervalMs: 250, sceneModule, sceneExport,
    collectDetailedStats: false, collectGpuStats: false, canvasWidth: 1280, canvasHeight: 720,
    worldWidth: dims.width, worldHeight: dims.height,
    // --camera-zoom min|<zoom>, as the benchmark runner takes it.
    ...(args['camera-zoom'] ? { cameraZoom: args['camera-zoom'] } : {}),
  });
  // Ends when the browser closes; attached now, so an error below is the one reported.
  run.catch(() => {});

  await new Promise((r) => setTimeout(r, warmupMs));
  if (wanted.includes(MAIN)) sessions.set(MAIN, 'main');
  // Which benchmark worker each session is (logic0, physics, …), for its frame totals.
  const ids = new Map();
  for (const [sid, file] of sessions) {
    const res = await sendTo(sid, 'Runtime.evaluate', { expression: WORKER_ID_PROBE, returnByValue: true }).catch(() => null);
    const id = workerId(file, res && res.result && res.result.value);
    if (id) ids.set(sid, id);
  }
  for (const sid of [...sessions.keys()]) {
    try {
      await sendTo(sid, 'HeapProfiler.enable');
      await sendTo(sid, 'HeapProfiler.startSampling', {
        samplingInterval: 1024, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
      });
    } catch (err) {
      console.warn(`[heap] ${sessions.get(sid)}: not sampled (${err.message})`);
      sessions.delete(sid);
    }
  }
  const framesAtStart = await readFrameTotals(page);
  await new Promise((r) => setTimeout(r, sampleMs));

  const report = {};
  const perS = (bytes) => +(bytes / 1024 / (sampleMs / 1000)).toFixed(1);
  // Every worker stops at once: one after another, the scene had ended (and its workers with it)
  // before the last stops of bulletStressScene came back (E-88).
  const live = [...sessions];
  const framesAtStop = await readFrameTotals(page);
  const stops = await Promise.allSettled(live.map(([sid]) => sendTo(sid, 'HeapProfiler.stopSampling')));
  for (let k = 0; k < live.length; k++) {
    const [sid, name] = live[k];
    if (stops[k].status === 'rejected') {
      console.warn(`[heap] ${name}: ended before the sample stopped (${stops[k].reason.message})`);
      continue;
    }
    const { profile } = stops[k].value;
    const rows = new Map();
    let total = 0;
    // The callers a row names: its caller, or with --callers N the chain of its N nearest (caller < its caller < …).
    const callerDepth = Math.max(1, Number(args.callers) || 1);
    const chain = [];
    const walk = (node) => {
      const f = node.callFrame;
      const key = `${f.functionName || '(anonymous)'} ${f.url.replace(/^.*?\/(src|tests|demos)\//, '$1/').replace(/\?.*$/, '')}:${f.lineNumber + 1}`;
      if (node.selfSize > 0) {
        const r = rows.get(key) || { bytes: 0, from: new Map() };
        r.bytes += node.selfSize;
        const via = chain.slice(-callerDepth).reverse().join(' < ');
        r.from.set(via, (r.from.get(via) || 0) + node.selfSize);
        rows.set(key, r);
        total += node.selfSize;
      }
      chain.push(key);
      for (const c of node.children || []) walk(c);
      chain.pop();
    };
    walk(profile.head);
    const id = ids.get(sid) || null;
    // A scene with one pre-render names it 'preRender' (workerBenchmarkMetrics.js), not 'preRender0'.
    const key = id === 'preRender0' && framesAtStart && !(id in framesAtStart) ? 'preRender' : id;
    const frames = key && framesAtStart && framesAtStop && framesAtStop[key] != null && framesAtStart[key] != null
      ? framesAtStop[key] - framesAtStart[key]
      : null;
    report[`${name} ${sid.slice(0, 6)}`] = {
      worker: id,
      totalKbPerS: perS(total),
      frames,
      bytesPerFrame: frames > 0 ? Math.round(total / frames) : null,
      top: [...rows].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 25).map(([site, r]) => ({
        site,
        kbPerS: perS(r.bytes),
        bytesPerFrame: frames > 0 ? Math.round(r.bytes / frames) : null,
        from: [...r.from].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([p, b]) => ({ caller: p, kbPerS: perS(b) })),
      })),
    };
  }
  if (typeof args.output === 'string') fs.writeFileSync(args.output, JSON.stringify(report, null, 2));
  for (const [worker, r] of Object.entries(report)) {
    const perFrame = r.bytesPerFrame != null ? `, ${r.bytesPerFrame} B/frame over ${r.frames} frames (${r.worker})` : '';
    console.log(`\n== ${worker}: ${r.totalKbPerS} KB/s sampled${perFrame}`);
    for (const t of r.top.slice(0, 15)) {
      const b = t.bytesPerFrame != null ? `${String(t.bytesPerFrame).padStart(7)} B/fr` : '';
      console.log(`${String(t.kbPerS).padStart(9)} KB/s${b}  ${t.site}   <- ${t.from.map((f) => `${f.caller} (${f.kbPerS})`).join(' | ')}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}

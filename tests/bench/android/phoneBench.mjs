#!/usr/bin/env node
/**
 * One run of a scene in the phone's Chrome (DX-ANDROID): the bench page (integratedWorkerBenchmark.html) driven over raw
 * CDP in one reused tab, the same prepare / beginMeasure / collect as the desktop runner, plus the phone's heat before
 * and after, the quality level and the tab's visibility once a second, and a screenshot from the middle of the window.
 *
 *   node tests/bench/android/phoneBench.mjs --scene /demos/ballsScene/ballsScene.js --scene-export BallsScene
 *     [--query k=v&…] [--backend webgl|webgpu] [--viewport device|page] [--warmup-ms 8000] [--duration-ms 10000]
 *     [--bundle] [--shot] [--port 8001] [--no-draw] [--input-every 100] [--cpu-trace] [--system-trace] [--profiles] [--power] [--memory]
 *     --output tests/results/android/run.json
 *
 * --port reads the page from another server on this PC (a worktree's, `PORT=8001 npm run dev` there): the phone's
 * localhost:port is reversed to it.
 * --no-draw: the workers' own time without the GPU's (noDrawSource.mjs). The PC appends that block to the Pixi worker's
 * module through Playwright; here every worker the page starts waits for it before its first line, because the page
 * comes from a plain server and the bundle starts its workers from blob URLs. Only the renderer draws, so the others
 * are not changed by it.
 * --input-every <ms>: a finger moves across the canvas that often (CDP touches), for the renderer's INPUT_LAG stats.
 * --cpu-trace: a Chrome trace of the measured window with V8's sampler on every thread of the tab (cdpTrace.mjs), written
 * beside the output (.trace.json) and summed per worker by cpuTraceLib.mjs (.cpu.json: busy ms a second, hot functions
 * and lines). A wasm thread blocked in Atomics.wait counts as busy there.
 * --system-trace: Android's Perfetto over the measured window (perfetto.mjs: each thread's core, the cores' clocks, the
 * frames shown, the battery; the GPU's clock and jobs only where the phone allows them, which a user build refuses without
 * root), pulled beside the output as .pftrace and read by perfettoRead.mjs.
 * --profiles: V8's profiler on the page and on each worker over the window (cdpProfiles.mjs): one .cpuprofile a thread in
 * a folder beside the output, and .profiles.json with each one's hot functions and the deoptReason of every function
 * with samples (why V8 left it unoptimized), without a Chrome flag.
 * --power: the battery's draw once a second over the window (phoneProbes.mjs; on battery only: a charger feeds it).
 * --memory: at the window's end, Chrome's processes' memory (PSS, native heap, Graphics) and each thread's JS heap.
 *
 * Needs `adb.mjs connect` first (the tunnels). Why raw CDP: Playwright's connectOverCDP attaches to every tab the owner
 * has open and hangs, and Chrome on Android refuses /json/new, so the run reuses an empty new tab (or one already on
 * the bench page) and never touches another.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CDP_PORT, SERVER_PORT, chromeToFront, connectPhone, phoneState, reversePort, screenshot, withPhoneLock } from './adb.mjs';
import { findReusableTab, openCdp } from './cdp.mjs';
import { startProfiles, stopProfiles, workerName, writeProfiles } from './cdpProfiles.mjs';
import { startTrace } from './cdpTrace.mjs';
import { batteryPower, chromeMemory } from './phoneProbes.mjs';
import { startSystemTrace } from './perfetto.mjs';
import { readCpuTrace, summarizeCpuTrace } from '../cpuTraceLib.mjs';
import { parseArgs } from '../microbenchHelpers.mjs';
import { NO_DRAW_SOURCE } from '../noDrawSource.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Drawn fps (the renderer's exact frames over the window) and each kind of worker's own ms a frame and frames a second. */
export function summarize(result) {
  const sec = result.measurementDurationMs / 1000;
  const kinds = {};
  for (const [kind, list] of Object.entries(result.workersByType || {})) {
    const ran = list.filter((w) => w.exact && w.exact.frames > 0);
    if (!ran.length) continue;
    kinds[kind] = {
      ownMs: ran.reduce((s, w) => s + w.exact.stepMs - w.exact.waitMs, 0) / ran.length,
      fps: ran[0].exact.frames / sec,
    };
  }
  const lag = result.workersByType?.renderer?.[0]?.statsSamplesAverage;
  const inputLag = Number(lag?.INPUT_LAG_N) > 0 ? { ms: Number(lag.INPUT_LAG_MS), p95Ms: Number(lag.INPUT_LAG_P95_MS) } : null;
  return { drawnFps: kinds.renderer ? kinds.renderer.fps : 0, mainFps: result.mainThread.exact.frames / sec, kinds, inputLag };
}

/**
 * One run. o: scene, sceneExport, query, backend, viewport ('device' | 'page'), warmupMs, durationMs, bundle, shot,
 * output, serial, loadTimeoutMs, port, noDraw, inputEveryMs, cpuTrace, systemTrace, profiles. Writes o.output (and .png
 * beside it with o.shot, .trace.json and .cpu.json with o.cpuTrace, .pftrace with o.systemTrace, .profiles/ and
 * .profiles.json with o.profiles; o.power and o.memory go in the record); returns { ok, summary | error }.
 */
export async function runOnPhone(o) {
  const serial = o.serial || connectPhone();
  fs.mkdirSync(path.dirname(o.output), { recursive: true });
  const heatBefore = phoneState(serial);
  let tab = await findReusableTab(CDP_PORT);
  if (!tab || tab.missing) {
    chromeToFront(serial);
    await sleep(3000);
    tab = await findReusableTab(CDP_PORT);
  }
  if (!tab) throw new Error('the phone\'s Chrome answers nothing (screen locked or Chrome closed?)');
  if (tab.missing) throw new Error(`no empty tab to reuse; the owner opens a new tab. Tabs: ${tab.missing.join(' | ')}`);
  // Chrome on Android freezes a tab that is not in front: CDP then gets no answer at all (Page.enable times out).
  // Bring ours to the front; the owner's tabs are not read or changed.
  await fetch(`http://127.0.0.1:${CDP_PORT}/json/activate/${tab.id}`, { signal: AbortSignal.timeout(8000) }).catch(() => {});
  await sleep(2000);

  const qs = [o.bundle ? '' : 'src=1', o.viewport === 'page' ? '' : 'viewport=device',
    o.backend ? `rendererBackend=${o.backend}` : '', o.query || ''].filter(Boolean).join('&');
  const port = o.port || SERVER_PORT;
  if (port !== SERVER_PORT) reversePort(serial, port);
  const url = `http://localhost:${port}/tests/bench/integratedWorkerBenchmark.html?${qs}`;
  const cdp = await openCdp(tab.webSocketDebuggerUrl);
  const record = { url, scene: o.scene, sceneExport: o.sceneExport, query: o.query || '', backend: o.backend || 'scene',
    noDrawWorkers: o.noDraw ? 0 : -1, serial, heatBefore, heatAfter: null, env: null, levels: [], console: cdp.log, error: null,
    result: null, cpuTrace: null, systemTrace: null, profiles: null, power: null, memory: null };
  const traceFile = o.output.replace(/\.json$/, '.trace.json');
  let trace = null;
  let systemTrace = null;
  // Each worker the page starts waits for the run before its first line (--no-draw's block, --profiles' sessions). The
  // block is sent before the resume, not awaited: the session runs them in order, and a worker that evaluated nothing
  // until it ran would never start (phoneGpuRecorder.mjs does the same).
  const attach = o.noDraw || o.profiles || o.memory;
  const workers = [];
  let profiled = null;
  if (attach) {
    cdp.onEvent((msg) => {
      if (msg.method !== 'Target.attachedToTarget') return;
      const { sessionId, targetInfo } = msg.params;
      workers.push({ sessionId, name: workerName(targetInfo.url, targetInfo.title) });
      if (o.noDraw) {
        record.noDrawWorkers++;
        cdp.evaluate(NO_DRAW_SOURCE, sessionId).catch((e) => cdp.log.push(`no-draw: ${e.message}`));
      }
      cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    });
  }
  const t0 = Date.now();
  let touching = false;
  let touchLoop = null;
  try {
    await cdp.send('Page.enable');
    await cdp.send('Inspector.enable');
    if (attach) await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await cdp.send('Page.navigate', { url });
    await sleep(1500);
    await cdp.send('Runtime.enable');
    for (let waited = 0; !(await cdp.evaluate('Boolean(window.__WEED_BENCHMARK__)').catch(() => false)); waited += 500) {
      if (waited > (o.loadTimeoutMs || 60000)) throw new Error('the bench page did not get ready');
      await sleep(500);
    }
    record.env = await cdp.evaluate(`({ ua: navigator.userAgent, cores: navigator.hardwareConcurrency, dpr: devicePixelRatio,
      w: innerWidth, h: innerHeight, isolated: crossOriginIsolated, visible: document.visibilityState,
      glRenderer: (() => { const gl = document.createElement('canvas').getContext('webgl2');
        const e = gl && gl.getExtension('WEBGL_debug_renderer_info');
        const r = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : null;
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return r; })() })`);
    const dims = await cdp.evaluate(`(async () => { const m = await import(${JSON.stringify(o.scene)});
      const C = m[${JSON.stringify(o.sceneExport)}]; return { width: C.config.worldWidth, height: C.config.worldHeight }; })()`);
    const opts = { sceneModule: o.scene, sceneExport: o.sceneExport, warmupMs: o.warmupMs, durationMs: o.durationMs,
      sampleIntervalMs: 1000, seriesMs: 1000, collectDetailedStats: false,
      canvasWidth: record.env.w, canvasHeight: record.env.h, worldWidth: dims.width, worldHeight: dims.height };
    record.bootStartMs = Date.now() - t0;
    await cdp.evaluate(`window.__WEED_BENCHMARK__.prepare(${JSON.stringify(opts)}).then(() => true)`);
    record.bootMs = Date.now() - t0 - record.bootStartMs;
    if (o.noDraw && record.noDrawWorkers < 1) throw new Error('--no-draw caught no worker');
    const tStart = Date.now();
    let measuring = false;
    const watts = [];
    const tick = async (untilMs) => {
      while (Date.now() - tStart < untilMs) {
        if (o.power && measuring) batteryPower(serial).then((p) => p && watts.push(p.watts));
        record.levels.push(await cdp.evaluate('[window.WEED?.AutoQuality ? window.WEED.AutoQuality.level : -1, document.visibilityState[0]]')
          .catch(() => null));
        await sleep(1000);
      }
    };
    // E-197 on the phone: a finger moving across the canvas every inputEveryMs, so the renderer's INPUT_LAG stats (input
    // to the first frame drawn with it) have inputs to time. CDP's touches start in the renderer, not in Android's input
    // path: the engine's latency, without the screen's digitizer.
    touching = o.inputEveryMs > 0;
    touchLoop = touching ? (async () => {
      const at = (k) => [{ x: record.env.w * (k % 2 ? 0.6 : 0.4), y: record.env.h * (k % 3 ? 0.45 : 0.55) }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) }).catch(() => {});
      for (let k = 1; touching; k++) {
        await sleep(o.inputEveryMs);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(k) }).catch(() => {});
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).catch(() => {});
    })() : null;
    await tick(o.warmupMs);
    if (o.cpuTrace) trace = await startTrace(cdp, traceFile);
    if (o.profiles) profiled = await startProfiles(cdp, workers);
    if (o.systemTrace) systemTrace = startSystemTrace(serial, o.durationMs, o.output.replace(/\.json$/, '.pftrace'));
    await cdp.evaluate('window.__WEED_BENCHMARK__.beginMeasure(), true');
    measuring = true;
    await tick(o.warmupMs + o.durationMs / 2);
    if (o.shot) {
      try {
        fs.writeFileSync(o.output.replace(/\.json$/, '.png'), screenshot(serial));
      } catch (e) { cdp.log.push(`screenshot: ${e.message}`); }
    }
    await tick(o.warmupMs + o.durationMs);
    measuring = false;
    if (trace) record.cpuTrace = await trace.stop();
    if (o.power) {
      await sleep(1500);
      record.power = { samples: watts.length, meanW: watts.reduce((a, b) => a + b, 0) / Math.max(1, watts.length),
        minW: Math.min(...watts), maxW: Math.max(...watts) };
    }
    if (o.memory) {
      const heaps = {};
      for (const t of [{ sessionId: undefined, name: 'page' }, ...workers]) {
        let name = t.name;
        for (let k = 2; heaps[name]; k++) name = `${t.name}-${k}`;
        heaps[name] = await cdp.send('Runtime.getHeapUsage', {}, t.sessionId)
          .then((h) => ({ usedMB: h.usedSize / 1048576, totalMB: h.totalSize / 1048576 }), (e) => ({ error: e.message }));
      }
      record.memory = { processes: chromeMemory(serial), heaps };
    }
    if (profiled) {
      record.profiles = writeProfiles(await stopProfiles(cdp, profiled), o.output.replace(/\.json$/, '.profiles'));
      profiled = null;
    }
    touching = false;
    await touchLoop;
    record.result = await cdp.evaluate('window.__WEED_BENCHMARK__.collect()');
  } catch (e) {
    record.error = e.message.slice(0, 600);
    // The page's own account of a failed boot, when it has one.
    record.fatal = await cdp.evaluate('document.getElementById("fatal-error-overlay")?.textContent?.replace(/\\s+/g, " ").trim().slice(0, 600) || null')
      .catch(() => null);
  } finally {
    touching = false;
    await touchLoop;
    if (trace) await trace.stop().catch(() => {});
    if (profiled) await stopProfiles(cdp, profiled).catch(() => {});
    if (attach) await cdp.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false }).catch(() => {});
    cdp.close();
  }
  if (systemTrace) {
    try {
      record.systemTrace = { bytes: await systemTrace.pull() };
    } catch (e) { cdp.log.push(`system trace: ${e.message}`); }
  }
  record.heatAfter = phoneState(serial);
  fs.writeFileSync(o.output, JSON.stringify(record, null, 1));
  if (record.cpuTrace) {
    const cpu = summarizeCpuTrace(await readCpuTrace(traceFile, { fromMs: 0 }), { limit: 20 });
    fs.writeFileSync(o.output.replace(/\.json$/, '.cpu.json'), JSON.stringify(cpu, null, 1));
  }
  return record.error ? { ok: false, error: record.error, record } : { ok: true, summary: summarize(record.result), record };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.scene || !a['scene-export'] || !a.output) {
    console.log('usage: phoneBench.mjs --scene <path> --scene-export <Class> --output <json> [--query …] [--backend webgl|webgpu]');
    process.exit(1);
  }
  const r = await withPhoneLock('phoneBench', () => runOnPhone({ scene: a.scene, sceneExport: a['scene-export'], query: a.query, backend: a.backend,
    viewport: a.viewport, warmupMs: Number(a['warmup-ms'] || 8000), durationMs: Number(a['duration-ms'] || 10000),
    bundle: Boolean(a.bundle), shot: Boolean(a.shot), port: Number(a.port) || 0, noDraw: Boolean(a['no-draw']),
    inputEveryMs: Number(a['input-every'] || 0), cpuTrace: Boolean(a['cpu-trace']),
    systemTrace: Boolean(a['system-trace']), profiles: Boolean(a.profiles),
    power: Boolean(a.power), memory: Boolean(a.memory), output: path.resolve(a.output) }));
  if (!r.ok) { console.log(`FAILED: ${r.error}`); process.exit(1); }
  const s = r.summary;
  console.log(`drawn ${s.drawnFps.toFixed(1)} fps, main ${s.mainFps.toFixed(1)} fps; ` +
    Object.entries(s.kinds).map(([k, v]) => `${k} ${v.ownMs.toFixed(2)} ms @ ${v.fps.toFixed(1)}`).join(', ') +
    (s.inputLag ? `; input to screen ${s.inputLag.ms.toFixed(1)} ms (p95 ${s.inputLag.p95Ms.toFixed(1)})` : ''));
  if (r.record.cpuTrace) {
    const cpu = JSON.parse(fs.readFileSync(path.resolve(a.output).replace(/\.json$/, '.cpu.json'), 'utf8'));
    console.log(`cpu trace: ${r.record.cpuTrace.events} events, sampled every ${cpu.medianDeltaUs.toFixed(0)} us`);
    for (const [kind, k] of Object.entries(cpu.kinds)) {
      console.log(`  ${kind.padEnd(10)} ${k.threads.length} thread(s), busiest ${k.maxThreadBusyMsPerS.toFixed(0)} ms/s: ` +
        k.self.slice(0, 4).map((f) => `${f.key.split(' ')[0]} ${f.pct.toFixed(0)}%`).join(', '));
    }
  }
  if (r.record.power) console.log(`battery: ${r.record.power.meanW.toFixed(2)} W (${r.record.power.samples} samples)`);
  if (r.record.memory) {
    console.log('memory: ' + r.record.memory.processes.map((p) => `${p.kind} ${(p.pssKB / 1024).toFixed(0)} MB (graphics ${(p.graphicsKB / 1024).toFixed(0)})`).join(', '));
    console.log('  JS heaps: ' + Object.entries(r.record.memory.heaps).map(([k, h]) => `${k} ${h.usedMB?.toFixed(1)}`).join(', ') + ' MB');
  }
  for (const [name, p] of Object.entries(r.record.profiles || {})) {
    if (p.error) { console.log(`  ${name}: ${p.error}`); continue; }
    console.log(`  ${name.padEnd(18)} busy ${p.busyPct.toFixed(0).padStart(3)} %, gc ${p.gcPct.toFixed(1)} %: ` +
      p.self.slice(0, 3).map((x) => `${x.fn} ${x.pct.toFixed(0)}%`).join(', ') +
      (p.deopts.length ? `; not optimized: ${p.deopts.slice(0, 3).map((x) => `${x.fn} ${x.pct.toFixed(1)}% (${x.deoptReason})`).join(', ')}` : ''));
  }
  process.exit(0);
}

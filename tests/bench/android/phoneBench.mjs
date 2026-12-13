#!/usr/bin/env node
/**
 * One run of a scene in the phone's Chrome (DX-ANDROID): the bench page (integratedWorkerBenchmark.html) driven over raw
 * CDP in one reused tab, the same prepare / beginMeasure / collect as the desktop runner, plus the phone's heat before
 * and after, the quality level and the tab's visibility once a second, and a screenshot from the middle of the window.
 *
 *   node tests/bench/android/phoneBench.mjs --scene /demos/ballsScene/ballsScene.js --scene-export BallsScene
 *     [--query k=v&…] [--backend webgl|webgpu] [--viewport device|page] [--warmup-ms 8000] [--duration-ms 10000]
 *     [--bundle] [--shot] --output tests/results/android/run.json
 *
 * Needs `adb.mjs connect` first (the tunnels). Why raw CDP: Playwright's connectOverCDP attaches to every tab the owner
 * has open and hangs, and Chrome on Android refuses /json/new, so the run reuses an empty new tab (or one already on
 * the bench page) and never touches another.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CDP_PORT, SERVER_PORT, chromeToFront, connectPhone, phoneState } from './adb.mjs';

const REUSABLE_TAB = /^(chrome-native:\/\/newtab|chrome:\/\/newtab|about:blank|http:\/\/localhost:\d+\/tests\/bench\/)/;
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
  return { drawnFps: kinds.renderer ? kinds.renderer.fps : 0, mainFps: result.mainThread.exact.frames / sec, kinds };
}

async function openTab(cdpPort) {
  let tabs;
  try {
    tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(8000) })).json();
  } catch {
    return null; // Chrome in the background answers nothing
  }
  return tabs.find((t) => t.type === 'page' && REUSABLE_TAB.test(t.url)) || { missing: tabs.map((t) => t.url.slice(0, 40)) };
}

function cdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const log = [];
  let nextId = 1;
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      log.push(`exception: ${d?.exception?.description || d?.text}`.slice(0, 400));
    } else if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
      log.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 400));
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP socket failed')); });
  return { ws, send, evaluate, log, opened };
}

/**
 * One run. o: scene, sceneExport, query, backend, viewport ('device' | 'page'), warmupMs, durationMs, bundle, shot,
 * output, serial, loadTimeoutMs. Writes o.output (and .png beside it with o.shot); returns { ok, summary | error }.
 */
export async function runOnPhone(o) {
  const serial = o.serial || connectPhone();
  fs.mkdirSync(path.dirname(o.output), { recursive: true });
  const heatBefore = phoneState(serial);
  let tab = await openTab(CDP_PORT);
  if (!tab || tab.missing) {
    chromeToFront(serial);
    await sleep(3000);
    tab = await openTab(CDP_PORT);
  }
  if (!tab) throw new Error('the phone\'s Chrome answers nothing (screen locked or Chrome closed?)');
  if (tab.missing) throw new Error(`no empty tab to reuse; the owner opens a new tab. Tabs: ${tab.missing.join(' | ')}`);

  const qs = [o.bundle ? '' : 'src=1', o.viewport === 'page' ? '' : 'viewport=device',
    o.backend ? `rendererBackend=${o.backend}` : '', o.query || ''].filter(Boolean).join('&');
  const url = `http://localhost:${SERVER_PORT}/tests/bench/integratedWorkerBenchmark.html?${qs}`;
  const cdp = cdpSession(tab.webSocketDebuggerUrl);
  await cdp.opened;
  const record = { url, scene: o.scene, sceneExport: o.sceneExport, query: o.query || '', backend: o.backend || 'scene',
    serial, heatBefore, heatAfter: null, env: null, levels: [], console: cdp.log, error: null, result: null };
  const t0 = Date.now();
  try {
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url });
    await sleep(1500);
    await cdp.send('Runtime.enable');
    for (let waited = 0; !(await cdp.evaluate('Boolean(window.__WEED_BENCHMARK__)').catch(() => false)); waited += 500) {
      if (waited > (o.loadTimeoutMs || 60000)) throw new Error('the bench page did not get ready');
      await sleep(500);
    }
    record.env = await cdp.evaluate(`({ ua: navigator.userAgent, cores: navigator.hardwareConcurrency, dpr: devicePixelRatio,
      w: innerWidth, h: innerHeight, isolated: crossOriginIsolated, visible: document.visibilityState })`);
    const dims = await cdp.evaluate(`(async () => { const m = await import(${JSON.stringify(o.scene)});
      const C = m[${JSON.stringify(o.sceneExport)}]; return { width: C.config.worldWidth, height: C.config.worldHeight }; })()`);
    const opts = { sceneModule: o.scene, sceneExport: o.sceneExport, warmupMs: o.warmupMs, durationMs: o.durationMs,
      sampleIntervalMs: 1000, seriesMs: 1000, collectDetailedStats: false,
      canvasWidth: record.env.w, canvasHeight: record.env.h, worldWidth: dims.width, worldHeight: dims.height };
    record.bootStartMs = Date.now() - t0;
    await cdp.evaluate(`window.__WEED_BENCHMARK__.prepare(${JSON.stringify(opts)}).then(() => true)`);
    record.bootMs = Date.now() - t0 - record.bootStartMs;
    const tStart = Date.now();
    const tick = async (untilMs) => {
      while (Date.now() - tStart < untilMs) {
        record.levels.push(await cdp.evaluate('[window.WEED?.AutoQuality ? window.WEED.AutoQuality.level : -1, document.visibilityState[0]]')
          .catch(() => null));
        await sleep(1000);
      }
    };
    await tick(o.warmupMs);
    await cdp.evaluate('window.__WEED_BENCHMARK__.beginMeasure(), true');
    await tick(o.warmupMs + o.durationMs / 2);
    if (o.shot) {
      try {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(o.output.replace(/\.json$/, '.png'), Buffer.from(shot.data, 'base64'));
      } catch (e) { cdp.log.push(`screenshot: ${e.message}`); }
    }
    await tick(o.warmupMs + o.durationMs);
    record.result = await cdp.evaluate('window.__WEED_BENCHMARK__.collect()');
  } catch (e) {
    record.error = e.message.slice(0, 600);
    // The page's own account of a failed boot, when it has one.
    record.fatal = await cdp.evaluate('document.getElementById("fatal-error-overlay")?.textContent?.replace(/\\s+/g, " ").trim().slice(0, 600) || null')
      .catch(() => null);
  } finally {
    cdp.ws.close();
  }
  record.heatAfter = phoneState(serial);
  fs.writeFileSync(o.output, JSON.stringify(record, null, 1));
  return record.error ? { ok: false, error: record.error, record } : { ok: true, summary: summarize(record.result), record };
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[argv[i].slice(2)] = true;
    else { a[argv[i].slice(2)] = next; i++; }
  }
  return a;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.scene || !a['scene-export'] || !a.output) {
    console.log('usage: phoneBench.mjs --scene <path> --scene-export <Class> --output <json> [--query …] [--backend webgl|webgpu]');
    process.exit(1);
  }
  const r = await runOnPhone({ scene: a.scene, sceneExport: a['scene-export'], query: a.query, backend: a.backend,
    viewport: a.viewport, warmupMs: Number(a['warmup-ms'] || 8000), durationMs: Number(a['duration-ms'] || 10000),
    bundle: Boolean(a.bundle), shot: Boolean(a.shot), output: path.resolve(a.output) });
  if (!r.ok) { console.log(`FAILED: ${r.error}`); process.exit(1); }
  const s = r.summary;
  console.log(`drawn ${s.drawnFps.toFixed(1)} fps, main ${s.mainFps.toFixed(1)} fps; ` +
    Object.entries(s.kinds).map(([k, v]) => `${k} ${v.ownMs.toFixed(2)} ms @ ${v.fps.toFixed(1)}`).join(', '));
  process.exit(0);
}

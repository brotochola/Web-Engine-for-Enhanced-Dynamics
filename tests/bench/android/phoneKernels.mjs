#!/usr/bin/env node
/**
 * DX-ANDROID AND-3: the Node microbenches (tests/bench/*Microbench.mjs) in the phone's V8, through kernels/kernelPage.html:
 * one kernel at a time in a frame of its own, Node's modules replaced by small shims. --pc runs the same page in this
 * PC's Chromium (Playwright, headless), so both sides have the same harness.
 *
 *   node tests/bench/android/phoneKernels.mjs --output tests/results/android/kernels.json [--only atlas,ring] [--port 8002]
 *   node tests/bench/android/phoneKernels.mjs --pc --output tests/results/android/kernels-pc.json
 *
 * Kernels that reach a Node module the page does not shim (worker_threads, child_process, zlib…), themselves or through a
 * module of tests/ they import, are left out. A kernel has LIMIT_MS; one that throws or runs out is listed with its error,
 * and one that holds the page's thread past it is stopped over CDP. The page is served by this PC's dev server (port 8000,
 * or --port for a worktree's).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CDP_PORT, SERVER_PORT, chromeToFront, connectPhone, reversePort, setTunnels, withPhoneLock } from './adb.mjs';
import { findReusableTab, openCdp } from './cdp.mjs';
import { parseArgs } from '../microbenchHelpers.mjs';

const benchDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The Node modules kernelFrame.html shims; a kernel that reaches any other (worker_threads, child_process…) stays out. */
const SHIMMED = new Set(['node:path', 'node:url', 'node:fs', 'node:assert/strict', 'node:assert', 'node:perf_hooks']);
const SPECIFIER = /(?:from|import)\s*\(?\s*'([^']+)'/g;

/** Whether a module, or a module it imports from tests/ (src/ is the engine's: it runs in browsers), needs Node. */
function needsNode(file, seen = new Set()) {
  if (seen.has(file)) return false;
  seen.add(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const [, spec] of text.matchAll(SPECIFIER)) {
    if (spec.startsWith('node:') && !SHIMMED.has(spec)) return true;
    if (!spec.startsWith('.')) continue;
    const next = path.resolve(path.dirname(file), spec);
    if (next.includes(`${path.sep}src${path.sep}`) || !fs.existsSync(next)) continue;
    if (needsNode(next, seen)) return true;
  }
  return false;
}
const LIMIT_MS = 240000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The kernels a page can run, as the server's paths. */
export function pageKernels(only) {
  return fs.readdirSync(benchDir).filter((f) => f.endsWith('Microbench.mjs')).sort()
    .filter((f) => !needsNode(path.join(benchDir, f)))
    .filter((f) => !only || only.some((o) => f.includes(o)))
    .map((f) => `/tests/bench/${f}`);
}

/** An answer within ms, or null: a kernel's loop holds the page's thread, and the frames share it with the page. */
const within = (promise, ms) => Promise.race([promise.catch(() => null), sleep(ms).then(() => null)]);

/**
 * Start the list on a page (evaluate: a function of an expression) and read its results until done. A kernel that holds
 * the thread past LIMIT_MS (the page's own timer cannot fire then) is stopped with terminate (CDP's
 * Runtime.terminateExecution); the page's timer then lists it as over the limit and goes on.
 */
async function runList(evaluate, list, onProgress, terminate) {
  await evaluate(`window.startKernels(${JSON.stringify(list)}, ${LIMIT_MS})`);
  let seen = 0;
  let lastProgress = Date.now();
  for (;;) {
    await sleep(3000);
    const state = await within(evaluate('({ done: window.__kernels.done, n: window.__kernels.results.length })'), 10000);
    if (!state) {
      if (Date.now() - lastProgress > LIMIT_MS + 20000) {
        await within(terminate(), 10000);
        lastProgress = Date.now();
      }
      continue;
    }
    if (state.n > seen) {
      lastProgress = Date.now();
      const fresh = await within(evaluate(`window.__kernels.results.slice(${seen})`), 10000);
      if (!fresh) continue;
      for (const r of fresh) onProgress(r);
      seen += fresh.length;
    }
    if (state.done) break;
  }
  return evaluate('window.__kernels.results');
}

function line(r) {
  const name = r.bench.replace('/tests/bench/', '').replace('Microbench.mjs', '');
  return r.error ? `${name.padEnd(28)} ERROR ${r.error.split('\n')[0].slice(0, 100)}`
    : `${name.padEnd(28)} ${r.kernels.length} timings, ${(r.wallMs / 1000).toFixed(1)} s` +
      (r.kernels[0] ? `; ${r.kernels[0].label}: ${r.kernels[0].ms.toFixed(2)} ms` : '');
}

async function onPhone(list, port, log) {
  const serial = connectPhone();
  setTunnels(serial);
  if (port !== SERVER_PORT) reversePort(serial, port);
  let tab = await findReusableTab(CDP_PORT);
  if (!tab || tab.missing) { chromeToFront(serial); await sleep(3000); tab = await findReusableTab(CDP_PORT); }
  if (!tab || tab.missing) throw new Error('no empty tab to reuse on the phone');
  const cdp = await openCdp(tab.webSocketDebuggerUrl, { timeoutMs: 60000 });
  try {
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `http://localhost:${port}/tests/bench/android/kernels/kernelPage.html` });
    await sleep(2000);
    await cdp.send('Runtime.enable');
    const ua = await cdp.evaluate('navigator.userAgent');
    return { ua, results: await runList((e) => cdp.evaluate(e), list, (r) => log(line(r)), () => cdp.send('Runtime.terminateExecution')) };
  } finally {
    cdp.close();
  }
}

async function onPc(list, port, log) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${port}/tests/bench/android/kernels/kernelPage.html`);
    const session = await page.context().newCDPSession(page);
    const ua = await page.evaluate('navigator.userAgent');
    return { ua, results: await runList((e) => page.evaluate(e), list, (r) => log(line(r)), () => session.send('Runtime.terminateExecution')) };
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.output) {
    console.log('usage: phoneKernels.mjs --output <json> [--only a,b] [--port 8002] [--pc]');
    process.exit(1);
  }
  const list = pageKernels(a.only ? String(a.only).split(',') : null);
  const port = Number(a.port) || SERVER_PORT;
  const output = path.resolve(a.output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const log = (l) => { console.log(l); fs.appendFileSync(output.replace(/\.json$/, '.log'), l + '\n'); };
  log(`# ${list.length} kernels on ${a.pc ? 'this PC\'s Chromium' : 'the phone'}, port ${port} (${new Date().toISOString()})`);
  const run = a.pc ? onPc(list, port, log) : withPhoneLock('phoneKernels', () => onPhone(list, port, log));
  const { ua, results } = await run.catch((e) => {
    log(`# done: the run failed: ${e.message}`);
    process.exit(1);
  });
  fs.writeFileSync(output, JSON.stringify({ ua, side: a.pc ? 'pc' : 'phone', results }, null, 1));
  const failed = results.filter((r) => r.error).length;
  log(`# done: ${results.length - failed} ran, ${failed} failed`);
  process.exit(0);
}

#!/usr/bin/env node
/**
 * webgpuFrameRecorder.mjs on the phone (DX-ANDROID AND-4): the same hooks in the Pixi worker (webgpuRecorderWorker.mjs),
 * reached over raw CDP instead of Playwright. The worker is caught as it starts (Target.setAutoAttach with
 * waitForDebuggerOnStart), its creation hooks go in before it makes its device, and after the warm-up it records a window:
 * the calls, passes and draws a frame, and with --gpu-passes each pass's GPU time from timestampWrites. Chrome on the phone
 * runs without the WebGPU developer features, so the timestamps are quantized (65.5 us steps) and there are none inside
 * passes: pass times only. --split-passes puts each draw and dispatch in a pass of its own, timed by that pass (what a
 * pass's draws cost, at the price of the passes' own loads and stores).
 *
 *   node tests/bench/android/phoneGpuRecorder.mjs --scene /tests/bench/stressScenes/selfShadowStressScene.js
 *     --scene-export SelfShadowStressScene [--query lamps=16&n=1200] [--warmup-ms 10000] [--record-ms 3000]
 *     [--gpu-passes | --split-passes] [--viewport page] [--port 8001] [--output tests/results/android/gpu.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CDP_PORT, SERVER_PORT, chromeToFront, connectPhone, phoneState, reversePort, withPhoneLock } from './adb.mjs';
import { findReusableTab, openCdp } from './cdp.mjs';
import { parseArgs } from '../microbenchHelpers.mjs';
import { installCreationHooks, recordInWorker } from '../webgpuRecorderWorker.mjs';
import { printResult } from '../webgpuFrameRecorder.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function recordOnPhone(o) {
  const serial = connectPhone();
  const port = o.port || SERVER_PORT;
  if (port !== SERVER_PORT) reversePort(serial, port);
  let tab = await findReusableTab(CDP_PORT);
  if (!tab || tab.missing) { chromeToFront(serial); await sleep(3000); tab = await findReusableTab(CDP_PORT); }
  if (!tab || tab.missing) throw new Error('no empty tab to reuse on the phone');

  const cdp = await openCdp(tab.webSocketDebuggerUrl, { timeoutMs: o.recordMs + 60000 });
  let pixiSession = null;
  let hookState = null;
  // Every worker the page starts waits for us: the Pixi worker gets the creation hooks first, then each goes on. The
  // resume is sent right after the hooks, not after their answer: the session runs them in order, and a worker that
  // evaluated nothing until it ran would otherwise never start (Playwright does the same on the PC).
  cdp.onEvent((msg) => {
    if (msg.method !== 'Target.attachedToTarget') return;
    const { sessionId, targetInfo } = msg.params;
    if (targetInfo.url.includes('pixiWorker')) {
      pixiSession = sessionId;
      hookState = cdp.evaluate(`(${installCreationHooks})()`, sessionId).catch((e) => `failed: ${e.message}`);
    }
    cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
  });
  try {
    await cdp.send('Page.enable');
    await cdp.send('Inspector.enable');
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const qs = ['src=1', o.viewport === 'page' ? '' : 'viewport=device', 'rendererBackend=webgpu', o.query || ''].filter(Boolean).join('&');
    await cdp.send('Page.navigate', { url: `http://localhost:${port}/tests/bench/integratedWorkerBenchmark.html?${qs}` });
    await sleep(1500);
    for (let waited = 0; !(await cdp.evaluate('Boolean(window.__WEED_BENCHMARK__)').catch(() => false)); waited += 500) {
      if (waited > 60000) throw new Error('the bench page did not get ready');
      await sleep(500);
    }
    const env = await cdp.evaluate('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })');
    const opts = { warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000, sceneModule: o.scene, sceneExport: o.sceneExport,
      collectDetailedStats: false, collectGpuStats: false, gpuTimestampsInsidePasses: false, canvasWidth: env.w, canvasHeight: env.h };
    await cdp.evaluate(`window.__WEED_BENCHMARK__.prepare(${JSON.stringify(opts)}).then(() => true)`);
    await sleep(o.warmupMs);
    if (!pixiSession) throw new Error('the Pixi worker was not caught');
    const heat = phoneState(serial);
    const result = await cdp.evaluate(`(${recordInWorker})(${JSON.stringify({ ms: o.recordMs, mode: o.mode })})`, pixiSession);
    if (result && !result.error) Object.assign(result, { hookState: await hookState, chrome: 'phone', devFeatures: false, heat, canvas: env });
    await cdp.evaluate('window.__WEED_BENCHMARK__.collect().then(() => true)').catch(() => {});
    return result;
  } finally {
    await cdp.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false }).catch(() => {});
    cdp.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.scene || !a['scene-export']) {
    console.log('usage: phoneGpuRecorder.mjs --scene <module> --scene-export <Class> [--query …] [--gpu-passes | --split-passes] [--output file]');
    process.exit(2);
  }
  const r = await withPhoneLock('phoneGpuRecorder', () => recordOnPhone({ scene: a.scene, sceneExport: a['scene-export'],
    query: a.query, viewport: a.viewport, warmupMs: Number(a['warmup-ms'] || 10000), recordMs: Number(a['record-ms'] || 3000),
    mode: a['split-passes'] ? 'split' : a['gpu-passes'] ? 'passes' : 'counts', port: Number(a.port) || 0 }));
  if (r.error) { console.error(r.error); process.exit(1); }
  printResult(r);
  if (a.output) fs.writeFileSync(path.resolve(a.output), JSON.stringify(r, null, 1));
  process.exit(0);
}

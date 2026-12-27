#!/usr/bin/env node
/**
 * E-24 — when do the workers run, relative to each other?
 *
 * Headed Predator, source tree (`?src=1`), detailed stats off. The decision
 * rules are summarizePhase in tests/bench/framePhaseSummary.mjs and were named before
 * this run. This script does not interpret a broken clock as a phase.
 *
 *   node tests/bench/runFramePhase.mjs
 *   node tests/bench/runFramePhase.mjs --warmup-ms 10000 --capture-ms 5000
 *   node tests/bench/runFramePhase.mjs --scene /demos/boidsScene/boidsScene.js --scene-export BoidsScene
 * (--scene and --scene-export: another scene than Predator, E-198.)
 *   node tests/bench/runFramePhase.mjs --query "crowd=2.5&light3d=1&hour=22" --output <dir>
 * (--query: the scene's parameters, one string, as runIntegratedWorkerBenchmark takes them.)
 *   node tests/bench/runFramePhase.mjs --channel chromium
 * (--channel: chrome, the installed Chrome, draws on the GTX 1650 here; chromium, Playwright's, on the Radeon.)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { parseArgs } from './microbenchHelpers.mjs';
import { median as benchMedian } from './benchMath.js';
import { summarizePhase } from './framePhaseSummary.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';
import { criticalPathSummary, formatCriticalPath, stepsByFrame } from './criticalPath.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const args = parseArgs(process.argv.slice(2));
const warmupMs = Number(args['warmup-ms'] ?? 10000);
const captureMs = Number(args['capture-ms'] ?? 5000);
const outDir = path.resolve(repoRoot, String(args.output ?? 'tests/results/e24-frame-phase'));
const sceneModule = String(args.scene ?? '/demos/predatorScene/predatorScene.js');
const sceneExport = String(args['scene-export'] ?? 'PredatorScene');
const extraQuery = typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '';

function median(values) {
  return values.length === 0 ? null : benchMedian(values);
}

/** Per worker: the steps seen, how far from its frame's start each began and how long it took (medians). */
function phaseTable(samples) {
  const { t0, byFrame, workers } = stepsByFrame(samples, []);
  const rows = {};
  for (const name of workers) {
    const steps = [...byFrame].filter(([, frame]) => frame.has(name)).map(([f, frame]) => ({ t0: t0[f], ...frame.get(name) }));
    rows[name] = { n: steps.length, phaseMs: median(steps.map((s) => s.start - s.t0)), durationMs: median(steps.map((s) => s.end - s.start)) };
  }
  return rows;
}

const server = await createStaticBenchmarkServer(repoRoot);
const url =
  `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1` +
  `&scene=${sceneModule}&sceneExport=${sceneExport}` + (extraQuery ? `&${extraQuery}` : '');
const browser = await chromium.launch({
  headless: false,
  channel: typeof args.channel === 'string' ? args.channel : 'chrome',
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--enable-webgpu-developer-features',
    '--enable-dawn-features=allow_unsafe_apis',
    // Same as runIntegratedWorkerBenchmark: without it Windows reports a covered
    // window as hidden and Chrome throttles its frames (review M9).
    ...(process.platform === 'win32' ? ['--disable-features=CalculateNativeWinOcclusion'] : []),
    ...benchWindowArgs(),
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(120000);
  page.on('pageerror', (err) => console.error('[page error]', err));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
  await page.evaluate((s) =>
    window.__WEED_BENCHMARK__.prepare({
      warmupMs: 1000,
      durationMs: 1000,
      sampleIntervalMs: 250,
      sceneModule: s.sceneModule,
      sceneExport: s.sceneExport,
      collectDetailedStats: false,
      collectGpuStats: false,
    }), { sceneModule, sceneExport }
  );
  await page.waitForTimeout(warmupMs);
  await page.evaluate(() => {
    const scene = window.__WEED_BENCHMARK__.getScene();
    scene._phaseLog = [];
  });
  await page.waitForTimeout(captureMs);
  const samples = await page.evaluate(() => {
    const scene = window.__WEED_BENCHMARK__.getScene();
    const log = scene._phaseLog || [];
    scene._phaseLog = null;
    return log;
  });
  await rememberBenchWindow(page);

  const summary = summarizePhase(samples);
  const table = phaseTable(samples);
  // E-223: which worker gates each frame (criticalPath.mjs).
  const criticalPath = criticalPathSummary(samples);
  const payload = {
    scene: sceneExport,
    query: extraQuery,
    headed: true,
    src: true,
    collectDetailedStats: false,
    warmupMs,
    captureMs,
    summary,
    workers: table,
    criticalPath,
  };
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'summary.json'), JSON.stringify(payload, null, 2) + '\n');
  // Every frame's slots too (start, end, generation a worker), for a worker's time series: a spike every N frames is
  // amortized work, spikes at random are contention.
  await fs.writeFile(path.join(outDir, 'samples.json'), JSON.stringify(samples) + '\n');
  console.log(JSON.stringify({ verdict: summary.verdict, spreadMs: summary.spreadMs, samples: summary.samples, reason: summary.reason, broken: summary.broken, absent: summary.absent }, null, 2));
  console.log(JSON.stringify(table, null, 2));
  console.log(formatCriticalPath(criticalPath));
  console.log(`wrote ${path.join(outDir, 'summary.json')}`);
} finally {
  await browser.close();
  await server.close();
}

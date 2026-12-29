#!/usr/bin/env node
/**
 * Predator ?light3d=1 at night, looked at where the lamps meet the crowd: the scene runs, then the free camera is pinned
 * (window.scene.pinFreeCamera) on the lamp post with the most people within --near px, and the canvas is captured.
 * For looking at what a light change does in the real scene (Predator moves: compare by eye, not pixel by pixel).
 *
 *   node tests/bench/predatorLampCapture.mjs --save dir [--query k=v ...] [--wait-ms 25000] [--count 3]
 *     [--every-ms 1500] [--near 160] [--headless]
 *
 * --query adds Predator's knobs to light3d=1, hour=22 and zoom=2 (it may override them). Writes dir/shot-NN.png and
 * prints the lamp it looked at.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { captureCanvasPng } from '../helpers/visualPngCompare.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const argv = process.argv.slice(2);
const opts = { query: [], waitMs: 25000, count: 3, everyMs: 1500, near: 160, save: null, headless: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--query') opts.query.push(argv[++i]);
  else if (a === '--wait-ms') opts.waitMs = Number(argv[++i]);
  else if (a === '--count') opts.count = Number(argv[++i]);
  else if (a === '--every-ms') opts.everyMs = Number(argv[++i]);
  else if (a === '--near') opts.near = Number(argv[++i]);
  else if (a === '--save') opts.save = argv[++i];
  else if (a === '--headless') opts.headless = true;
  else refuseOption(a);
}
if (!opts.save) throw new Error('usage: --save <dir> [--query k=v ...]');

const params = new URLSearchParams('src=1&light3d=1&hour=22&zoom=2');
for (const pair of opts.query) {
  const at = pair.indexOf('=');
  params.set(at < 0 ? pair : pair.slice(0, at), at < 0 ? '' : pair.slice(at + 1));
}

const server = await createStaticBenchmarkServer(repoRoot);
const browser = await chromium.launch({
  channel: 'chrome',
  headless: opts.headless,
  args: ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (err) => console.error('[page error]', String(err)));
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
  await page.evaluate(() => window.__WEED_BENCHMARK__.prepare({
    warmupMs: 1000, durationMs: 1000, sampleIntervalMs: 100, canvasWidth: 1280, canvasHeight: 720,
    sceneModule: '/demos/predatorScene/predatorScene.js', sceneExport: 'PredatorScene', collectDetailedStats: false,
  }));
  await page.waitForTimeout(opts.waitMs);
  // The lamp post with the most civilians and soldiers within `near` px, read from the page's component columns.
  const lamp = await page.evaluate(async (near) => {
    const { default: WEED } = await import('/src/index.js');
    const { TallLight } = await import('/demos/predatorScene/gameObjects/tallLight.js');
    const { Civilian } = await import('/demos/predatorScene/gameObjects/civilian.js');
    const { MySoldier } = await import('/demos/predatorScene/gameObjects/mySoldier.js');
    const X = WEED.Transform.x;
    const Y = WEED.Transform.y;
    const people = [...(Civilian.getAllActive() ?? []), ...(MySoldier.getAllActive() ?? [])];
    let best = null;
    for (const l of TallLight.getAllActive() ?? []) {
      let count = 0;
      for (const p of people) {
        const dx = X[p] - X[l];
        const dy = Y[p] - Y[l];
        if (dx * dx + dy * dy < near * near) count++;
      }
      if (best === null || count > best.count) best = { index: l, x: X[l], y: Y[l], count };
    }
    if (best !== null) window.scene.pinFreeCamera(best.x, best.y - 60);
    return best;
  }, opts.near);
  if (lamp === null) throw new Error('predatorLampCapture: no lamp post in the scene');
  console.log(`lamp ${lamp.index} at (${lamp.x.toFixed(0)}, ${lamp.y.toFixed(0)}), ${lamp.count} people within ${opts.near} px`);
  // The free camera eases there.
  await page.waitForTimeout(3000);
  fs.mkdirSync(opts.save, { recursive: true });
  for (let k = 0; k < opts.count; k++) {
    fs.writeFileSync(path.join(opts.save, `shot-${String(k).padStart(2, '0')}.png`), await captureCanvasPng(page));
    if (k + 1 < opts.count) await page.waitForTimeout(opts.everyMs);
  }
} finally {
  await browser.close();
  await server.close();
}

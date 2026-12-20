#!/usr/bin/env node
/**
 * SST-9: how long a scene change takes, in one page and one engine: the scenes given load one after another (A, B, A by
 * default: a menu, a level, the menu again), each by `game.loadScene`, and for each the time from the call to its
 * resolve (the scene started) and to the renderer's first counted frame (frameTotals, the scene's own clock slot).
 * The first load of a run is a page's first scene; the ones after it are the scene changes SST-9 is about.
 *
 *   node tests/bench/sceneChangeTiming.mjs [--scenes "/demos/a.js#A,/demos/b.js#B,/demos/a.js#A"] [--runs 3]
 *     [--keep-workers false] [--settle-ms 1500] [--canvas 1280x720] [--query "k=v"] [--bundle] [--headed]
 *     [--chromium /path/to/chrome] [--channel chrome] [--output report.json]
 *
 * The engine keeps its workers across the changes (`keepWorkers`, SST-9, its default); --keep-workers false makes every
 * scene start its workers from zero, as before SST-9. Compare the two on the same machine, the same scenes.
 * Each run is a fresh browser context (its caches empty), so the first load of a run is a cold one and the changes
 * after it reuse what the browser cached. --settle-ms: how long each scene runs before the next is loaded.
 * --bundle loads the engine from the dist bundle (the bench page's default without ?src=1); the default is the source.
 * --chromium names the browser binary (a container whose Playwright has no browser of its own: /opt/pw-browsers/chromium);
 * --channel chrome the installed Chrome. Headless by default here: --headed for the PC's real numbers.
 * From Git Bash set MSYS_NO_PATHCONV=1 (the scene paths).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { parseArgs } from './microbenchHelpers.mjs';
import { SLOT_BYTES } from '../../src/util/frameTotals.js';
import { FRAME_CLOCK_SLOTS } from '../../src/util/frameClock.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** frameTotals' `frames` (f64) of the renderer's slot: the first frame it draws is the first it counts. */
const RENDERER_FRAMES_F64 = (FRAME_CLOCK_SLOTS.renderer * SLOT_BYTES) / 8 + 1;

const DEFAULT_SCENES = [
  '/demos/ballsScene/ballsScene.js#BallsScene',
  '/tests/bench/stressScenes/bunnyMarkStressScene.js#BunnyMarkStressScene',
  '/demos/ballsScene/ballsScene.js#BallsScene',
];

function parseScenes(text) {
  return String(text)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const hash = s.indexOf('#');
      return hash < 0 ? { url: s, exportName: undefined } : { url: s.slice(0, hash), exportName: s.slice(hash + 1) };
    });
}

function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** In the page: make the engine (once a run). */
async function makeEngine({ keepWorkers, width, height }) {
  const { default: WEED } = await import('/src/index.js');
  if (typeof WEED.ensureEmbeddedSources === 'function') await WEED.ensureEmbeddedSources();
  const game = new WEED.GameEngine({
    autoResize: false,
    canvasWidth: width,
    canvasHeight: height,
    injectStyles: false,
    preventContextMenu: false,
    preventDefaultKeys: false,
    debug: false,
    keepWorkers,
  });
  window.game = game;
  window.__sceneChange = { WEED, game };
}

/** In the page: one load, timed from the call to its resolve and to the renderer's first counted frame. */
async function timedLoad({ url, exportName, params, framesIndex }) {
  const { game } = window.__sceneChange;
  const t0 = performance.now();
  await game.loadScene(url, { export: exportName, params: params || undefined });
  const started = performance.now() - t0;
  const scene = game.currentScene;
  const sab = scene && scene.buffers && scene.buffers.frameTotals;
  const frames = sab ? new Float64Array(sab) : null;
  const deadline = performance.now() + 60000;
  while (frames && !(frames[framesIndex] >= 1)) {
    if (performance.now() > deadline) return { started, firstFrame: NaN };
    await new Promise((r) => requestAnimationFrame(r));
  }
  return { started, firstFrame: performance.now() - t0, kept: scene ? scene.workersKept ?? null : null };
}

async function main() {
  const args = parseArgs();
  const scenes = parseScenes(args.scenes || DEFAULT_SCENES.join(','));
  const runs = Math.max(1, Number(args.runs) || 3);
  const settleMs = Number(args['settle-ms'] ?? 1500);
  // The engine's default (on) unless --keep-workers false.
  const keepWorkers = !(args['keep-workers'] === 'false' || args['keep-workers'] === 0);
  const [width, height] = String(args.canvas || '1280x720').split('x').map(Number);
  const params = args.query ? String(args.query) : null;

  const server = await createStaticBenchmarkServer(repoRoot);
  const pageUrl = `http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html${args.bundle ? '' : '?src=1'}`;
  const launch = { headless: !args.headed };
  if (args.chromium) launch.executablePath = String(args.chromium);
  if (args.channel) launch.channel = String(args.channel);
  const browser = await chromium.launch(launch);

  const rows = [];
  try {
    for (let run = 0; run < runs; run++) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => {
        if (m.type() === 'error' || (m.type() === 'warning' && m.text().includes('WeedJS'))) errors.push(m.text());
      });
      await page.goto(pageUrl, { waitUntil: 'load' });
      await page.waitForFunction(() => document.body.dataset.benchmarkReady === 'true', undefined, { timeout: 60000 });
      await page.evaluate(makeEngine, { keepWorkers, width, height });
      for (let i = 0; i < scenes.length; i++) {
        const { url, exportName } = scenes[i];
        const t = await page.evaluate(timedLoad, { url, exportName, params, framesIndex: RENDERER_FRAMES_F64 });
        rows.push({ run, step: i, scene: `${url}#${exportName || ''}`, ...t });
        console.log(
          `run ${run} load ${i} (${i === 0 ? 'first scene' : 'change'}) ${exportName || url}: started ${t.started.toFixed(0)} ms, ` +
            `first frame ${t.firstFrame.toFixed(0)} ms` + (t.kept != null ? `, workers kept ${t.kept}` : ''),
        );
        await page.waitForTimeout(settleMs);
      }
      await page.evaluate(() => window.__sceneChange.game.destroy());
      if (errors.length) {
        console.error(`run ${run}: ${errors.length} page error(s) or engine warning(s), the first ones:`);
        for (const e of errors.slice(0, 5)) console.error(`  ${e.slice(0, 400)}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }

  console.log(`\nmedians over ${runs} run(s), keepWorkers ${keepWorkers} (ms from loadScene):`);
  const summary = [];
  for (let i = 0; i < scenes.length; i++) {
    const mine = rows.filter((r) => r.step === i);
    const s = {
      step: i,
      scene: mine[0].scene,
      started: median(mine.map((r) => r.started)),
      firstFrame: median(mine.map((r) => r.firstFrame)),
    };
    summary.push(s);
    console.log(`  ${i} ${s.scene}: started ${s.started.toFixed(0)}, first frame ${s.firstFrame.toFixed(0)}`);
  }
  if (args.output) {
    fs.writeFileSync(String(args.output), JSON.stringify({ keepWorkers, scenes, runs, settleMs, rows, summary }, null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

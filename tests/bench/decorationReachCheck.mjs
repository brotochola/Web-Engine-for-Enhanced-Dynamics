#!/usr/bin/env node
/**
 * E-728: how many decorations Pixi gathers a frame in decorationReachStressScene against how many can show, counted in its worker. A
 * check, not a timing: Chromium runs headless and draws nothing. Opens the scene once per case (source tree) and, for `--frames`
 * gathers, holds the list against every decoration of the field: one shows when its picture, at any point of its sway, touches the
 * view the gather was for (the screen and its cull margin). Fails when
 * - a decoration that shows was not gathered;
 * - the list is longer than what stands near the view (no farther from it than the largest tuft reaches) while no huge decoration
 *   touches it: how far one decoration reaches is no reason to gather the others.
 *
 *   node tests/bench/decorationReachCheck.mjs [--tufts 300000] [--frames 40] [--cases "where=rows|grow=1"]
 */
import { chromium } from './benchChromium.mjs';
import { repoRoot } from './measureLib.mjs';
import { parseArgs } from './microbenchHelpers.mjs';
import { NO_DRAW_SOURCE } from './noDrawSource.mjs';
import { pageFaults } from './pageFaults.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const CASES = [
  '', 'huge=0', 'attached=1', 'where=rows', 'where=rows&huge=16', 'grow=1', 'where=view', 'where=view&grow=1', 'where=view&attached=1', 'zoom=0.5',
  'zoom=2.5',
];
/** Chromium without a window that makes no pixel, like the runner's --no-draw: the count is of what the CPU hands the GPU. */
const CHROMIUM_ARGS = [
  '--mute-audio', '--disable-gl-drawing-for-tests', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
];

/** In Pixi's worker: counts every gather of the entities' layer from now on. */
async function startCounting() {
  const { DecorationComponent: D } = await import('/src/components/decorationComponent.js');
  const { SpriteSheetRegistry } = await import('/src/core/spriteSheetRegistry.js');
  const renderer = self.pixiRenderer;
  const chunks = renderer._decoDraw.chunks;
  const counts = { gathers: 0, gathered: 0, shown: 0, near: 0, lost: 0, hugeInView: 0 };
  self.decorationReachCounts = counts;
  const HUGE_PX = 500;
  const real = chunks.gather;
  const inList = new Uint8Array(chunks.chunkOf.length);
  /** Decoration i's picture around its position, px: left, right, up and down, and how far a sway that shears slides its top. */
  const box = { left: 0, right: 0, up: 0, down: 0, slide: 0, w: 0 };
  const measure = (i) => {
    const size = SpriteSheetRegistry.textureSizeOf(D.textureId[i]);
    const w = size.w * D.scaleX[i];
    const h = size.h * D.scaleY[i];
    box.w = w;
    box.left = D.anchorX[i] * w;
    box.right = w - box.left;
    box.up = D.anchorY[i] * h;
    box.down = h - box.up;
    box.slide = D.swaySkew[i] !== 0 && D.sway[i] !== 0 ? D.swayAmplitude[i] * h : 0;
  };
  // The tufts never change: the farthest a corner of one lies from its position, a whole px over.
  let tuft = 0;
  for (let i = 0; i < inList.length; i++) {
    if (chunks.chunkOf[i] < 0) continue;
    measure(i);
    if (box.w > HUGE_PX) continue;
    tuft = Math.max(tuft, Math.hypot(Math.max(box.left, box.right) + box.slide, Math.max(box.up, box.down)) + 1);
  }
  chunks.gather = function (minX, minY, maxX, maxY, out, outKeys) {
    const n = real.call(this, minX, minY, maxX, maxY, out, outKeys);
    // The view itself, whatever the caller grew it by.
    const zoom = renderer._renderZoom || 1;
    const b = renderer._decoBounds;
    const left = (b.minX + b.cameraOffsetX) / zoom;
    const right = (b.maxX + b.cameraOffsetX) / zoom;
    const top = (b.minY + b.cameraOffsetY) / zoom;
    const bottom = (b.maxY + b.cameraOffsetY) / zoom;
    inList.fill(0);
    for (let k = 0; k < n; k++) inList[out[k]] = 1;
    for (let i = 0; i < inList.length; i++) {
      if (chunks.chunkOf[i] < 0) continue;
      const x = D.x[i];
      const y = D.y[i];
      if (x > left - tuft && x < right + tuft && y > top - tuft && y < bottom + tuft) counts.near++;
      measure(i);
      if (x - box.left - box.slide >= right || x + box.right + box.slide <= left || y - box.up >= bottom || y + box.down <= top) continue;
      counts.shown++;
      if (inList[i] === 0) counts.lost++;
      if (box.w > HUGE_PX) counts.hugeInView++;
    }
    counts.gathers++;
    counts.gathered += n;
    return n;
  };
}

const args = parseArgs();
const tufts = Number(args.tufts ?? 300000);
const frames = Number(args.frames ?? 40);
const cases = args.cases === undefined ? CASES : String(args.cases === true ? '' : args.cases).split('|');

/** One case's counts, from a page of its own. */
async function countCase(browser, port, query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = await pageFaults(page);
  try {
    await page.goto(`http://127.0.0.1:${port}/tests/bench/integratedWorkerBenchmark.html?src=1&tufts=${tufts}&${query}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(() => window.__WEED_BENCHMARK__.prepare({
      warmupMs: 1000, durationMs: 1000, sampleIntervalMs: 100, canvasWidth: 1920, canvasHeight: 1080,
      sceneModule: '/tests/bench/stressScenes/decorationReachStressScene.js', sceneExport: 'DecorationReachStressScene',
    }));
    const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
    if (!worker) throw new Error('no Pixi worker');
    /** Asks the worker every 100 ms, for half a minute at most, until it says `done`. */
    const until = async (ask, done) => {
      let answer = await worker.evaluate(ask);
      for (let tries = 0; tries < 300 && !done(answer); tries++) {
        await page.waitForTimeout(100);
        answer = await worker.evaluate(ask);
      }
      return answer;
    };
    // The whole field in the chunks.
    await until(() => self.pixiRenderer?._decoDraw?.chunks.filed ?? 0, (filed) => filed >= tufts);
    await worker.evaluate(startCounting);
    return { counts: await until(() => self.decorationReachCounts, (c) => c.gathers >= frames), errors };
  } finally {
    await page.close();
  }
}

/** What is wrong with a case's counts: a line each. */
function faults(c) {
  const out = [];
  if (c.gathers < frames) out.push(`only ${c.gathers} gathers`);
  if (c.shown === 0) out.push('nothing shows');
  if (c.lost > 0) out.push(`${c.lost} times a decoration that shows was not gathered`);
  if (c.hugeInView === 0 && c.gathered > c.near) {
    out.push(`${(c.gathered / c.near).toFixed(2)} times what stands near the view gathered, with no huge decoration showing`);
  }
  return out;
}

const server = await createStaticBenchmarkServer(repoRoot, 0, { append: { '/src/workers/pixiWorker.js': NO_DRAW_SOURCE } });
const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
let failed = 0;
try {
  console.log(`${tufts} tufts; decorations a gather:\n   shown      near  gathered  lost  huge ones showing  case`);
  for (const query of cases) {
    const { counts: c, errors } = await countCase(browser, server.port, query);
    const each = (n) => String(c.gathers > 0 ? Math.round(n / c.gathers) : 0);
    console.log(`${each(c.shown).padStart(8)} ${each(c.near).padStart(9)} ${each(c.gathered).padStart(9)} ${String(c.lost).padStart(5)} `
      + `${each(c.hugeInView).padStart(18)}  ${query || '(the scene alone)'}`);
    for (const fault of [...faults(c), ...errors]) {
      failed++;
      console.log(`          FAIL: ${fault}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(failed === 0 ? 'ok' : `${failed} faults`);
process.exit(failed === 0 ? 0 : 1);

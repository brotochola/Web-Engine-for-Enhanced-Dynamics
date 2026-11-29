#!/usr/bin/env node
/**
 * E-572: how often the decal tiles change. The renderer draws them every frame over the cached floor; folding them into
 * the floor's cached picture pays only where most frames stamp nothing. This counts, frame by frame in the Pixi worker,
 * the tiles dirty when the renderer looks (decalTiles.update: RENDERER_STATS.DECAL_TILES_DIRTY's count) and the tiles it
 * uploads, over a window of frames, and says how many frames had none and how long the runs of clean frames are.
 *
 *   node tests/bench/decalDirtyProbe.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene
 *     [--query k=v&k2=v2] [--warmup-ms 3000] [--seconds 60] [--from-save 60] [--channel chrome|chromium] [--output f.json]
 *
 * --from-save <s>: run the scene s seconds, save it (scene.saveGame), load the save (scene.loadGame: the scene is mounted
 * again, its workers new) and count in the loaded scene, after --warmup-ms. Without it, from the scene's first frames.
 * From Git Bash set MSYS_NO_PATHCONV=1. Headed Chrome, muted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { benchWindowArgs } from './benchWindow.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Runs in the Pixi worker: each frame's dirty and uploaded tiles for `ms`. */
async function countInWorker({ ms }) {
  const px = self.pixiRenderer;
  const tiles = px?.decalTiles;
  if (!tiles) return { error: 'no decal tiles in the Pixi worker' };
  if (!px.decalsEnabled) return { decals: false };
  const dirty = [];
  const uploaded = [];
  const update = tiles.update;
  tiles.update = function () {
    const r = update.call(this);
    dirty.push(px._decalTilesDirtyThisFrame | 0);
    uploaded.push(px._decalTilesUploadedThisFrame | 0);
    return r;
  };
  await new Promise((resolve) => setTimeout(resolve, ms));
  tiles.update = update;
  return { decals: true, totalTiles: px.decalsTotalTiles | 0, dirty, uploaded };
}

function summarise(r) {
  if (!r || r.error || !r.decals) return r;
  const n = r.dirty.length;
  const clean = r.dirty.filter((d) => d === 0).length;
  const runs = [];
  let run = 0;
  for (const d of r.dirty) {
    if (d === 0) run++;
    else {
      if (run > 0) runs.push(run);
      run = 0;
    }
  }
  if (run > 0) runs.push(run);
  runs.sort((a, b) => a - b);
  const stamped = r.dirty.filter((d) => d > 0).sort((a, b) => a - b);
  const q = (xs, f) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * f))] : 0);
  return {
    frames: n,
    cleanFrames: clean,
    cleanShare: n ? Math.round((clean / n) * 1000) / 10 : 0,
    totalTiles: r.totalTiles,
    dirtyWhenStamped: { median: q(stamped, 0.5), p90: q(stamped, 0.9), max: stamped.length ? stamped[stamped.length - 1] : 0 },
    uploadedTiles: r.uploaded.reduce((s, x) => s + x, 0),
    cleanRuns: { count: runs.length, median: q(runs, 0.5), p90: q(runs, 0.9), longest: runs.length ? runs[runs.length - 1] : 0 },
  };
}

export async function probeDecalDirty(opts) {
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({ headless: false, channel: opts.channel ?? 'chrome', args: ['--mute-audio', ...benchWindowArgs()] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1${opts.query ? `&${opts.query}` : ''}`);
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__));
    await page.evaluate(({ m, e }) => window.__WEED_BENCHMARK__.prepare({ warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000,
      sceneModule: m, sceneExport: e, collectDetailedStats: false, collectGpuStats: false }), { m: opts.scene, e: opts.sceneExport });
    if (opts.fromSaveS > 0) {
      await page.waitForTimeout(opts.fromSaveS * 1000);
      const before = new Set(page.workers());
      await page.evaluate(async () => {
        await window.scene.saveGame('e572');
        await window.scene.loadGame('e572');
      });
      await page.waitForTimeout(opts.warmupMs);
      const fresh = page.workers().filter((w) => !before.has(w) && w.url().includes('pixiWorker'));
      if (!fresh.length) return { error: 'no new Pixi worker after the load' };
      return summarise(await fresh[fresh.length - 1].evaluate(countInWorker, { ms: opts.seconds * 1000 }));
    }
    await page.waitForTimeout(opts.warmupMs);
    const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
    if (!worker) return { error: 'no Pixi worker' };
    return summarise(await worker.evaluate(countInWorker, { ms: opts.seconds * 1000 }));
  } finally {
    await browser.close();
    await server.close?.();
  }
}

async function main() {
  const args = parseArgs();
  if (!args.scene || !args['scene-export']) {
    console.error('usage: decalDirtyProbe.mjs --scene <module> --scene-export <Class> [--query k=v] [--warmup-ms N] [--seconds N] [--from-save S]');
    process.exit(2);
  }
  const r = await probeDecalDirty({
    scene: String(args.scene),
    sceneExport: String(args['scene-export']),
    channel: typeof args.channel === 'string' ? args.channel : 'chrome',
    query: typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '',
    warmupMs: Number(args['warmup-ms'] ?? 3000),
    seconds: Number(args.seconds ?? 60),
    fromSaveS: Number(args['from-save'] ?? 0),
  });
  console.log(JSON.stringify(r));
  if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(r, null, 1));
  if (!r || r.error) process.exit(1);
}

if (isCli(import.meta.url)) await main();

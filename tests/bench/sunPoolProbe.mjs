#!/usr/bin/env node
/**
 * DX-ONEPATH (the owner's decision 1 of 2026-12-06): the keyed sun pool of a scene. Opens the scene (source tree, headed
 * Chrome) and reads pre-render's worker a few times: its direction tables (by sheet id: directions, groups, the frames
 * axis, uniform, the lamps' border quarter), the words the sun frames' pool holds and the words its tables take there
 * (syncKeyedSunTables' layout), the sheets whose casters were left to the JS (a descriptor's flag 8, KEYED_SUN_DEFER, on a
 * tree that still has it) and the keyed rows the last frame's scan and lamp kernel left to the JS (`listed`). A check, not
 * a timing.
 *
 *   node tests/bench/sunPoolProbe.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene \
 *     [--query k=v ...] [--wait-ms 4000] [--channel chrome]
 *
 * --channel chrome: the installed Chrome (the GTX 1650 here); Playwright's Chromium (the Radeon) by default.
 */
import { chromium } from './benchChromium.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const argv = process.argv.slice(2);
const opts = { query: [], waitMs: 4000, channel: '' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--scene') opts.scene = argv[++i];
  else if (a === '--scene-export') opts.sceneExport = argv[++i];
  else if (a === '--query') opts.query.push(argv[++i]);
  else if (a === '--wait-ms') opts.waitMs = Number(argv[++i]);
  else if (a === '--channel') opts.channel = argv[++i];
}
if (!opts.scene || !opts.sceneExport) throw new Error('usage: --scene <path> --scene-export <Class> [--query k=v]');

/** In pre-render's worker: its tables, the pool and what the last frame left to the JS (null in any other worker). */
function readPreRender() {
  // LW-2: the tables and the scan's columns are pre-render's shadows' pack's (ShadowPack).
  const p = self.preRenderWorker ? self.preRenderWorker._shadowPack : null;
  if (!p) return null;
  const tables = p._sunFrameTables;
  const b = p._gpuPackWasm;
  const region = b ? b.keyedSun : null;
  const out = {
    tables: [],
    poolWords: region && region.pool ? region.pool.length : 0,
    needWords: 0,
    deferred: [],
    sunListed: p._keyedSun ? p._keyedSun.listed | 0 : 0,
    lampListed: p._lampCols ? p._lampCols.listed | 0 : 0,
    regionTables: region ? region.tables === tables : false,
  };
  if (!tables) return out;
  // syncKeyedSunTables' layout: the axes, each table's frames (twice when uniform), its angles and four doubles on an even
  // word, then the lamps' border geometries.
  let at = 0;
  for (let s = 0; s < tables.length; s++) {
    const t = tables[s];
    if (t !== undefined && t.count > 0) at += t.count;
  }
  for (let s = 0; s < tables.length; s++) {
    const t = tables[s];
    if (t === undefined) continue;
    const size = t.count * t.groups * t.maxFrames;
    const frameWords = t.uniform ? 2 * size : size;
    at += frameWords + ((at + frameWords) & 1) + 2 * (t.count + 4);
    out.tables.push({ sheet: s, count: t.count, groups: t.groups, maxFrames: t.maxFrames, uniform: t.uniform, lampQuarter: t.lampQuarter });
    if (region) {
      const flags = region.sheets[s * 16];
      if ((flags & 8) !== 0) out.deferred.push(s);
    }
  }
  for (let s = 0; s < tables.length; s++) {
    const t = tables[s];
    if (t === undefined || !(t.lampQuarter > 0)) continue;
    at += (at & 1) + 2 * (4 + 2 * t.lampQuarter);
  }
  out.needWords = at;
  return out;
}

const server = await createStaticBenchmarkServer(repoRoot);
const browser = await chromium.launch({ headless: false, args: ['--mute-audio'], ...(opts.channel ? { channel: opts.channel } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  const warnings = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  const onConsole = (where) => (msg) => {
    if (msg.type() === 'error') errors.push(`${where}: ${msg.text()}`);
    else if (msg.type() === 'warning') warnings.push(`${where}: ${msg.text()}`);
  };
  page.on('console', onConsole('page'));
  page.on('worker', (w) => { if (typeof w.on === 'function') w.on('console', onConsole(`worker ${w.url().split('/').pop()}`)); });
  const params = new URLSearchParams('src=1');
  for (const pair of opts.query) {
    const [k, v = ''] = pair.split('=');
    params.set(k, v);
  }
  await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
  await page.evaluate(({ scene, sceneExport, waitMs }) => window.__WEED_BENCHMARK__.prepare({
    warmupMs: waitMs, durationMs: 1000, sampleIntervalMs: 100, sceneModule: scene, sceneExport, canvasWidth: 1280, canvasHeight: 720,
  }), { scene: opts.scene, sceneExport: opts.sceneExport, waitMs: opts.waitMs });
  const samples = [];
  for (let k = 0; k < 4; k++) {
    await page.waitForTimeout(opts.waitMs / 4);
    for (const w of page.workers()) {
      // A worker blocked in Atomics.wait for good (the physics pthread pool's) never answers: a timeout a worker.
      const ask = w.evaluate(readPreRender).catch(() => null);
      const s = await Promise.race([ask, new Promise((resolve) => setTimeout(() => resolve(null), 500))]);
      if (s) samples.push(s);
    }
  }
  const last = samples.length > 0 ? samples[samples.length - 1] : null;
  const summary = last
    ? {
        tables: last.tables.length,
        poolWords: last.poolWords,
        needWords: last.needWords,
        deferred: last.deferred,
        sunListed: samples.map((s) => s.sunListed),
        lampListed: samples.map((s) => s.lampListed),
        regionTables: last.regionTables,
      }
    : null;
  console.log(JSON.stringify({
    scene: opts.sceneExport, query: opts.query, channel: opts.channel || 'chromium', summary,
    tables: last ? last.tables : [], errors, warnings: [...new Set(warnings)],
  }, null, 1));
} finally {
  await browser.close();
  await server.close();
}

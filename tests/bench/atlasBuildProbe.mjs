#!/usr/bin/env node
/**
 * A scene's packed atlas, built cold as the scene builds it (the atlas worker, `loadPackedAtlas` with the scene's own
 * config.assets and the atlas cache off), with what it holds and how long each phase took: its size and texels, its
 * frames and the distinct rectangles they point at (DX-ATLASDEDUP: frames that show the same picture share one), the
 * twin page's size, and the worker's load marks from the job's start ('atlas sources', 'atlas pack', 'atlas draw',
 * 'atlas maps', 'atlas built'). The scene's textures, spritesheets, Adobe Animate assets and `.lpc` characters, as
 * Scene._startAssetLoads gives them to the pack (a baked bigAtlas is left out: this packs what it was baked from).
 *
 *   node tests/bench/atlasBuildProbe.mjs --scene /demos/buenosAiresScene/buenosAiresScene.js --scene-export BuenosAiresScene
 *     [--query "variety=7"] [--runs 5] [--vs <rev>] [--png D:/tmp/atlas.png] [--frame-texels] [--list-shared] [--channel chromium|chrome]
 *     [--cpu-trace D:/tmp/trace.json] [--output report.json]
 *
 * --vs <rev>: side A is src/ from that revision (revWorktree.mjs: a worktree, removed at exit), side B this tree; the runs
 * alternate A, B, A, B, each in a fresh page, and the medians are printed per side.
 * --png <path>: the last run's atlas as a PNG (with --vs, `-a` and `-b` before the extension). --frame-texels: a hash of
 * each frame's texels in the last run's atlas (what it shows wherever it was packed); with --vs, the frames whose texels
 * differ between the sides are counted and named. --list-shared: the last run's rectangles that several frames point at,
 * each with its frames' names. --cpu-trace: the last run under Chrome's CPU profiler, its trace written there, and what the
 * atlas worker's thread did, by function (self time; the canvas's getImageData and drawImage are lines of their own).
 * --channel: chromium
 * (default: Playwright's, headless) or chrome (the installed one). From Git Bash set MSYS_NO_PATHCONV=1 (the scene path).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { readCpuTrace } from './cpuTraceLib.mjs';
import { parseArgs } from './microbenchHelpers.mjs';
import { ensureRevWorktree } from './revWorktree.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const PNG_ROUTE = '/__probe/atlas.png';
const PHASES = ['atlas sources', 'atlas pack', 'atlas draw', 'atlas maps', 'atlas built'];

/** Runs in the page: the scene's atlas packed cold in the atlas worker, measured. */
async function probeInPage({ sceneModule, sceneExport, png, pngRoute, frameTexels, listShared }) {
  const [sceneExports, { unshadedGlowsOf }, { loadPackedAtlas }, { startAssetWorker }] = await Promise.all([
    import(sceneModule),
    import('/src/util/configDefaults.js'),
    import('/src/core/atlas/packedAtlas.js'),
    import('/src/core/assetWorkerClient.js'),
  ]);
  const SceneClass = sceneExports[sceneExport];
  if (!SceneClass) throw new Error(`Scene export "${sceneExport}" not found in ${sceneModule}`);
  const assets = { ...(SceneClass.assets || {}) };
  delete assets.bigAtlas;
  const scene = new SceneClass({ canvas: document.createElement('canvas') });
  const prepared = await scene.prepareAdobeAnimateAssets(assets.AdobeAnimateAnimations || {}, assets.LpcCharacters || {});
  const assetsToLoad = { ...(assets.textures || {}), spritesheets: { ...(assets.spritesheets || {}), ...prepared.spritesheetConfigs } };
  const worker = await startAssetWorker('atlasWorker');
  if (!worker) throw new Error('no atlas worker here');
  const t0 = performance.timeOrigin + performance.now();
  const atlas = await loadPackedAtlas(assetsToLoad, {
    options: { ...(scene.config.assets || {}), atlasCache: false },
    camera: scene.config?.camera ?? null,
    unshadedGlows: unshadedGlowsOf(scene.config?.lighting),
    decals: Boolean(scene.config?.particle?.decals),
    worker,
  });
  const wallMs = performance.timeOrigin + performance.now() - t0;
  const marks = worker.takeMarks();
  worker.close();
  const phases = {};
  for (let i = 0; i < marks.length; i += 2) if (!(marks[i] in phases)) phases[marks[i]] = Math.round(marks[i + 1] - t0);
  const frames = atlas.json.frames;
  const rects = new Map();
  let texelsPacked = 0;
  let frameCount = 0;
  for (const name in frames) {
    const r = frames[name].frame;
    frameCount++;
    const key = `${r.x},${r.y},${r.w},${r.h}`;
    const onRect = rects.get(key);
    if (onRect) {
      onRect.push(name);
      continue;
    }
    rects.set(key, [name]);
    texelsPacked += r.w * r.h;
  }
  const size = atlas.json.meta.size;
  const out = {
    size, pages: atlas.imageBitmaps.length, frames: frameCount, rects: rects.size, texelsPacked, mapsSize: atlas.json.meta.mapsSize ?? null,
    animations: Object.keys(atlas.json.animations).length, wallMs: Math.round(wallMs), phases,
  };
  if (listShared) out.shared = [...rects].filter(([, names]) => names.length > 1).map(([rect, names]) => ({ rect, names }));
  if (frameTexels) {
    // Each frame's texels as the atlas holds them (on its page), FNV-1a over its rectangle's RGBA rows.
    const pages = atlas.imageBitmaps.map((bitmap) => {
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      return { data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data, w: bitmap.width };
    });
    out.frameTexels = {};
    for (const name in frames) {
      const r = frames[name].frame;
      const { data, w } = pages[frames[name].page | 0];
      let h = 0x811c9dc5;
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let i = (y * w + r.x) * 4, end = i + r.w * 4; i < end; i++) h = Math.imul(h ^ data[i], 0x01000193);
      }
      out.frameTexels[name] = `${r.w}x${r.h}:${(h >>> 0).toString(16)}`;
    }
  }
  if (png) {
    // The first page's picture.
    const first = atlas.imageBitmaps[0];
    const canvas = document.createElement('canvas');
    canvas.width = first.width;
    canvas.height = first.height;
    canvas.getContext('2d').drawImage(first, 0, 0);
    const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
    canvas.width = 0;
    canvas.height = 0;
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const r = await fetch(pngRoute, { method: 'POST', body: url });
    if (!r.ok) throw new Error(`the probe's server answered ${r.status}`);
  }
  for (const bitmap of atlas.imageBitmaps) bitmap.close?.();
  atlas.mapsBitmap?.close?.();
  return out;
}

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s.length % 2 ? s[(s.length - 1) >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

function describe(r) {
  const p = r.phases;
  const span = (a, b) => (Number.isFinite(p[a]) && Number.isFinite(p[b]) ? `${p[b] - p[a]}` : '-');
  return `${r.size.w}x${r.size.h} (${(r.size.w * r.size.h / 1e6).toFixed(2)} M texels), ${r.frames} frames on ${r.rects} rectangles ` +
    `(${(r.texelsPacked / 1e6).toFixed(2)} M texels packed)${r.mapsSize ? `, twin ${r.mapsSize.w}x${r.mapsSize.h}` : ''}; ` +
    `wall ${r.wallMs} ms: sources ${p['atlas sources'] ?? '-'}, pack ${span('atlas pack', 'atlas draw')}, draw ${span('atlas draw', 'atlas maps')}, ` +
    `maps ${span('atlas maps', 'atlas built')}, built ${p['atlas built'] ?? '-'} ms`;
}

/** The atlas worker's thread in a CPU trace: its functions by self time (ms), from the largest, those of 1 ms or more. */
async function workerFunctions(file) {
  const { profiles } = await readCpuTrace(file, { fromMs: 0 });
  const inAtlas = (p) => [...p.fileSelf].reduce((sum, [url, us]) => sum + (url.includes('/src/core/atlas/') ? us : 0), 0);
  const worker = [...profiles.values()].sort((a, b) => inAtlas(b) - inAtlas(a))[0];
  if (!worker || inAtlas(worker) === 0) throw new Error(`no atlas worker in ${file}`);
  return [...worker.self].filter(([, us]) => us >= 1000).sort((a, b) => b[1] - a[1]).map(([fn, us]) => ({ fn, ms: us / 1000 }));
}

async function main() {
  const args = parseArgs();
  if (!args.scene || !args['scene-export']) throw new Error('atlasBuildProbe: --scene and --scene-export are required');
  const runs = Math.max(1, Number(args.runs) || 1);
  const sides = args.vs ? [{ name: 'a', root: ensureRevWorktree(String(args.vs)).root }, { name: 'b', root: repoRoot }] : [{ name: 'b', root: repoRoot }];
  let pngTarget = null;
  const servers = [];
  for (const s of sides) {
    s.server = await createStaticBenchmarkServer(s.root, 0, {
      routes: { [PNG_ROUTE]: (body) => fs.writeFileSync(pngTarget, Buffer.from(body.replace(/^data:image\/png;base64,/, ''), 'base64')) },
    });
    servers.push(s.server);
    s.results = [];
  }
  const channel = args.channel === 'chrome' ? 'chrome' : undefined;
  const browser = await chromium.launch({ headless: true, channel, args: ['--mute-audio'] });
  try {
    for (let run = 0; run < runs; run++) {
      for (const s of sides) {
        const page = await browser.newPage();
        page.setDefaultTimeout(0);
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e.message || e)));
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(msg.text());
        });
        await page.goto(`http://127.0.0.1:${s.server.port}/scripts/bakeBigAtlas.html${args.query ? `?${args.query}` : ''}`, { waitUntil: 'networkidle' });
        const last = run === runs - 1 && typeof args.png === 'string';
        const trace = run === runs - 1 && typeof args['cpu-trace'] === 'string'
          ? (sides.length > 1 ? args['cpu-trace'].replace(/(.json)?$/i, `-${s.name}.json`) : args['cpu-trace']) : null;
        if (trace !== null) {
          await browser.startTracing(page, {
            path: trace, screenshots: false, categories: ['-*', '__metadata', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.cpu_profiler.hires'],
          });
        }
        if (last) pngTarget = sides.length > 1 ? args.png.replace(/(\.png)?$/i, `-${s.name}.png`) : args.png;
        const r = await page.evaluate(probeInPage, {
          sceneModule: args.scene, sceneExport: args['scene-export'], png: last, pngRoute: PNG_ROUTE,
          frameTexels: run === runs - 1 && args['frame-texels'] === true,
          listShared: run === runs - 1 && args['list-shared'] === true,
        });
        if (trace !== null) {
          await browser.stopTracing();
          r.workerFunctions = await workerFunctions(trace);
        }
        await page.close();
        r.errors = errors;
        s.results.push(r);
        console.log(`${s.name} run ${run + 1}: ${describe(r)}${errors.length ? `  errors: ${errors.slice(0, 3).join(' | ')}` : ''}`);
        for (const { fn, ms } of r.workerFunctions ?? []) console.log(`  ${ms.toFixed(0).padStart(6)} ms  ${fn}`);
        if (r.shared) {
          console.log(`${s.name}: ${r.shared.length} rectangles shared by several frames`);
          for (const { rect, names } of r.shared) console.log(`  ${rect}: ${names.join(', ')}`);
        }
      }
    }
  } finally {
    await browser.close();
    for (const server of servers) await server.close();
  }
  const summary = {};
  for (const s of sides) {
    const rs = s.results;
    const ph = (name) => median(rs.map((r) => r.phases[name]));
    summary[s.name] = {
      root: s.root, size: rs[rs.length - 1].size, frames: rs[rs.length - 1].frames, rects: rs[rs.length - 1].rects,
      texelsPacked: rs[rs.length - 1].texelsPacked, mapsSize: rs[rs.length - 1].mapsSize,
      wallMs: median(rs.map((r) => r.wallMs)),
      phases: Object.fromEntries(PHASES.map((n) => [n, ph(n)])),
      runs: rs,
    };
    const m = summary[s.name];
    console.log(`${s.name} median of ${rs.length}: wall ${m.wallMs} ms; ${PHASES.map((n) => `${n} ${m.phases[n]}`).join(', ')}`);
  }
  if (sides.length > 1 && args['frame-texels'] === true) {
    const a = summary.a.runs[summary.a.runs.length - 1].frameTexels;
    const b = summary.b.runs[summary.b.runs.length - 1].frameTexels;
    const names = new Set([...Object.keys(a), ...Object.keys(b)]);
    const differ = [...names].filter((n) => a[n] !== b[n]);
    console.log(`frame texels: ${names.size} frames, ${differ.length} differ${differ.length ? `: ${differ.slice(0, 8).join(', ')}` : ''}`);
  }
  if (args.output) {
    fs.mkdirSync(path.dirname(path.resolve(String(args.output))), { recursive: true });
    fs.writeFileSync(String(args.output), JSON.stringify({ scene: args.scene, query: args.query ?? '', vs: args.vs ?? null, summary }, null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

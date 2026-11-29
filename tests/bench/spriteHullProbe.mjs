#!/usr/bin/env node
/**
 * E-571: how much of the sprites' drawn rectangles a tighter outline would leave out. The sprite programs draw each
 * frame's trimmed rectangle (the atlas frame), of which only part has any coverage. For every frame a scene draws (its
 * render queue's textureIds over a window of frames, counted), this reads the frame's texels from the atlas in the Pixi
 * worker and works out, in texels: the rectangle, the texels with any alpha and those of alpha 0.5 and up, the convex hull
 * of the covered texels (their pixel squares), and the smallest enclosing polygon of 8 and of 6 vertices it finds (the hull
 * cut down a vertex at a time, each time the one whose removal, its neighbouring edges extended to meet, adds the least
 * area), clipped to the rectangle (texels outside it are another frame's). Totals over the frames drawn, by draw count
 * and unweighted, and the frames that weigh most.
 *
 *   node tests/bench/spriteHullProbe.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene
 *     [--query k=v&k2=v2] [--warmup-ms 15000] [--frames 30] [--channel chrome|chromium] [--output f.json]
 *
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

/** Runs in the Pixi worker: the drawn frames' counts, then each one's areas. */
async function hullsInWorker({ frames }) {
  const px = self.pixiRenderer;
  const textures = px?.assets?.flatTextures;
  if (!textures || !textures.length) return { error: 'no textures in the Pixi worker' };
  // The drawn textureIds, counted over `frames` render frames (the queue the renderer reads).
  const counts = new Map();
  let seen = 0;
  await new Promise((resolve) => {
    const tick = () => {
      const n = px.renderQueueCount ? px.renderQueueCount[0] | 0 : 0;
      const ids = px.renderQueueTextureId;
      if (ids && n > 0) {
        for (let i = 0; i < n; i++) counts.set(ids[i], (counts.get(ids[i]) || 0) + 1);
        seen++;
      }
      if (seen >= frames) resolve();
      else setTimeout(tick, 16);
    };
    tick();
  });

  // Polygon helpers (texel space, y down; areas positive).
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const area = (p) => {
    let s = 0;
    for (let i = 0; i < p.length; i++) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  };
  const hullOf = (pts) => {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    upper.pop();
    lower.pop();
    return lower.concat(upper);
  };
  // The point where line a1-a2 meets line b1-b2 (null when parallel).
  const meet = (a1, a2, b1, b2) => {
    const d = (a2[0] - a1[0]) * (b2[1] - b1[1]) - (a2[1] - a1[1]) * (b2[0] - b1[0]);
    if (Math.abs(d) < 1e-12) return null;
    const t = ((b1[0] - a1[0]) * (b2[1] - b1[1]) - (b1[1] - a1[1]) * (b2[0] - b1[0])) / d;
    return [a1[0] + t * (a2[0] - a1[0]), a1[1] + t * (a2[1] - a1[1])];
  };
  // Cut a convex polygon (counter-clockwise) down to k vertices, keeping it enclosing: removing edge (i, i+1) puts the
  // meeting point of edges (i-1, i) and (i+1, i+2) in their place, adding a triangle; the smallest addition each time.
  const reduce = (poly, k) => {
    let p = poly.slice();
    while (p.length > k) {
      let best = -1;
      let bestAdd = Infinity;
      let bestPt = null;
      const n = p.length;
      for (let i = 0; i < n; i++) {
        const a0 = p[(i - 1 + n) % n];
        const a1 = p[i];
        const b1 = p[(i + 1) % n];
        const b2 = p[(i + 2) % n];
        const q = meet(a0, a1, b2, b1);
        if (q === null) continue;
        // The new point must lie beyond the removed edge (on its outer side): a convex polygon's neighbouring edges meet
        // there only when their turn adds up to under 180 degrees.
        if (cross(a1, b1, q) > 1e-9) continue;
        const add = Math.abs(cross(a1, b1, q)) / 2;
        if (add < bestAdd) {
          bestAdd = add;
          best = i;
          bestPt = q;
        }
      }
      if (best < 0) return null;
      const next = [];
      for (let i = 0; i < n; i++) {
        if (i === best) next.push(bestPt);
        else if (i !== (best + 1) % n) next.push(p[i]);
      }
      p = next;
    }
    return p;
  };
  // Clip a polygon to the rectangle [0, w] x [0, h] (Sutherland-Hodgman).
  const clip = (poly, w, h) => {
    const edges = [
      [(q) => q[0] >= 0, (a, b) => [0, a[1] + ((b[1] - a[1]) * (0 - a[0])) / (b[0] - a[0])]],
      [(q) => q[0] <= w, (a, b) => [w, a[1] + ((b[1] - a[1]) * (w - a[0])) / (b[0] - a[0])]],
      [(q) => q[1] >= 0, (a, b) => [a[0] + ((b[0] - a[0]) * (0 - a[1])) / (b[1] - a[1]), 0]],
      [(q) => q[1] <= h, (a, b) => [a[0] + ((b[0] - a[0]) * (h - a[1])) / (b[1] - a[1]), h]],
    ];
    let out = poly;
    for (const [inside, cut] of edges) {
      const src = out;
      out = [];
      for (let i = 0; i < src.length; i++) {
        const a = src[i];
        const b = src[(i + 1) % src.length];
        if (inside(b)) {
          if (!inside(a)) out.push(cut(a, b));
          out.push(b);
        } else if (inside(a)) out.push(cut(a, b));
      }
      if (!out.length) break;
    }
    return out;
  };

  // Each source's pixels once.
  const pixelsOf = new Map();
  const pixels = (src) => {
    if (pixelsOf.has(src)) return pixelsOf.get(src);
    const res = src.resource;
    let data = null;
    try {
      const c = new OffscreenCanvas(src.pixelWidth || src.width, src.pixelHeight || src.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(res, 0, 0);
      data = { w: c.width, data: g.getImageData(0, 0, c.width, c.height).data };
    } catch {
      data = null;
    }
    pixelsOf.set(src, data);
    return data;
  };

  const rows = [];
  for (const [tid, count] of counts) {
    const t = textures[tid];
    if (!t || !t.source || !t.frame) continue;
    const img = pixels(t.source);
    if (!img) continue;
    const fx = Math.round(t.frame.x);
    const fy = Math.round(t.frame.y);
    const fw = Math.round(t.frame.width);
    const fh = Math.round(t.frame.height);
    if (fw <= 0 || fh <= 0) continue;
    let covered = 0;
    let solid = 0;
    const pts = [];
    for (let y = 0; y < fh; y++) {
      let xl = -1;
      let xr = -1;
      for (let x = 0; x < fw; x++) {
        const a = img.data[((fy + y) * img.w + fx + x) * 4 + 3];
        if (a > 0) {
          covered++;
          if (a >= 128) solid++;
          if (xl < 0) xl = x;
          xr = x;
        }
      }
      if (xl >= 0) pts.push([xl, y], [xl, y + 1], [xr + 1, y], [xr + 1, y + 1]);
    }
    const rect = fw * fh;
    let hullA = 0;
    let a8 = rect;
    let a6 = rect;
    if (pts.length >= 3) {
      const hull = hullOf(pts);
      hullA = area(hull);
      // hullOf gives counter-clockwise order in a y-up frame; the reduction's sides test follows the same order.
      const p8 = reduce(hull, 8);
      const p6 = reduce(hull, 6);
      a8 = p8 ? area(clip(p8, fw, fh)) : rect;
      a6 = p6 ? area(clip(p6, fw, fh)) : rect;
    } else {
      hullA = 0;
      a8 = 0;
      a6 = 0;
    }
    rows.push({ tid, label: String(t.label || t.source.label || ''), count, w: fw, h: fh, rect, covered, solid, hull: hullA, k8: a8, k6: a6 });
  }
  return { frames: seen, distinct: rows.length, rows };
}

function summarise(r) {
  if (!r || r.error) return r;
  const sum = (key, weighted) => r.rows.reduce((s, x) => s + x[key] * (weighted ? x.count : 1), 0);
  const share = (weighted) => {
    const rect = sum('rect', weighted);
    const pct = (key) => Math.round((1 - sum(key, weighted) / rect) * 1000) / 10;
    return {
      coveredOfRect: Math.round((sum('covered', weighted) / rect) * 1000) / 10,
      solidOfRect: Math.round((sum('solid', weighted) / rect) * 1000) / 10,
      leftOutByHull: pct('hull'),
      leftOutBy8: pct('k8'),
      leftOutBy6: pct('k6'),
    };
  };
  const top = r.rows.slice().sort((a, b) => b.count * b.rect - a.count * a.rect).slice(0, 12).map((x) => ({
    label: x.label.split('/').pop().slice(0, 40), tid: x.tid, count: x.count, size: `${x.w}x${x.h}`,
    covered: Math.round((x.covered / x.rect) * 100), hull: Math.round((x.hull / x.rect) * 100),
    k8: Math.round((x.k8 / x.rect) * 100), k6: Math.round((x.k6 / x.rect) * 100),
  }));
  const instances = r.rows.reduce((s, x) => s + x.count, 0) / Math.max(1, r.frames);
  return { frames: r.frames, distinctFrames: r.distinct, instancesPerFrame: Math.round(instances), byDraws: share(true), unweighted: share(false), top };
}

export async function probeSpriteHulls(opts) {
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({ headless: false, channel: opts.channel ?? 'chrome', args: ['--mute-audio', ...benchWindowArgs()] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1${opts.query ? `&${opts.query}` : ''}`);
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__));
    await page.evaluate(({ m, e }) => window.__WEED_BENCHMARK__.prepare({ warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000,
      sceneModule: m, sceneExport: e, collectDetailedStats: false, collectGpuStats: false }), { m: opts.scene, e: opts.sceneExport });
    await page.waitForTimeout(opts.warmupMs);
    const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
    if (!worker) return { error: 'no Pixi worker' };
    return summarise(await worker.evaluate(hullsInWorker, { frames: opts.frames }));
  } finally {
    await browser.close();
    await server.close?.();
  }
}

async function main() {
  const args = parseArgs();
  if (!args.scene || !args['scene-export']) {
    console.error('usage: spriteHullProbe.mjs --scene <module> --scene-export <Class> [--query k=v] [--warmup-ms N] [--frames N]');
    process.exit(2);
  }
  const r = await probeSpriteHulls({
    scene: String(args.scene),
    sceneExport: String(args['scene-export']),
    channel: typeof args.channel === 'string' ? args.channel : 'chrome',
    query: typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '',
    warmupMs: Number(args['warmup-ms'] ?? 15000),
    frames: Number(args.frames ?? 30),
  });
  console.log(JSON.stringify(r, null, 1));
  if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(r, null, 1));
  if (!r || r.error) process.exit(1);
}

if (isCli(import.meta.url)) await main();

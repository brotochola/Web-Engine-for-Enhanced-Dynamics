#!/usr/bin/env node
/**
 * DX-GPUANIM phase 0 (GPU_ANIMATION_PLAN.md, "Writes"): how many animation-rate re-anchors a frame a scene would make
 * if each sprite's frame came from a clock (start, rate) instead of pre-render's accumulator. A re-anchor rewrites the
 * sprite's record (an anim-only keyed update), so a scene whose walkers set a new speed every tick (Predator's
 * personAnimationFsm: RigidBody.speed × a multiplier) could take back what the GPU frame saves.
 *
 * Opens a scene (source tree, headed by default), wraps the pre-render worker's update, and before each of its frames
 * reads every active animated sprite's SpriteRenderer.animationSpeed against the value it read the frame before:
 *   - animated: active entities with isAnimated = 1 (a sheet animation plays);
 *   - changed: the float32 speed differs;
 *   - halfChanged: its f16 (the record's rate) differs: what the record would store anew;
 *   - reAnchors: halfChanged and |Δ| / |old| ≥ 1/64: the plan's skip rule lets these through as record writes.
 * Reports each count a frame (mean, median, p95, max) over the recorded window. Counts, not times: no sitting needed.
 *
 *   MSYS_NO_PATHCONV=1 node tests/bench/animRateProbe.mjs --scene /demos/predatorScene/predatorScene.js \
 *     --scene-export PredatorScene --query crowd=2.5 --query light3d=1 [--skip-ms 10000] [--record-ms 8000]
 *     [--step 64] [--output path.json] [--headless]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** Runs in the pre-render worker: wraps its update once SpriteRenderer is bound. 'wait' until then. */
function installInWorker({ step }) {
  const pr = self.preRenderWorker;
  const W = self.WEED;
  if (!pr || !W || !W.SpriteRenderer || !W.SpriteRenderer.animationSpeed || !W.SpriteRenderer.animationSpeed.length) return 'wait';
  if (self.__animRateProbe) return 'installed';
  const SR = W.SpriteRenderer;
  const T = W.Transform;
  const n = SR.animationSpeed.length;
  const last = new Float32Array(n).fill(NaN);
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  // IEEE 754 half bits of v, rounded to nearest even (the fork's toHalf, gpu-crowd-pack.ts).
  const toHalf = (v) => {
    f32[0] = v;
    const x = u32[0];
    const sign = (x >>> 16) & 0x8000;
    const exp = (x >>> 23) & 0xff;
    let mant = x & 0x7fffff;
    if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
    const e = exp - 127 + 15;
    if (e >= 0x1f) return sign | 0x7c00;
    if (e <= 0) {
      if (e < -10) return sign;
      mant |= 0x800000;
      const shift = 14 - e;
      let half = mant >>> shift;
      const rest = mant & ((1 << shift) - 1);
      const mid = 1 << (shift - 1);
      if (rest > mid || (rest === mid && half & 1)) half++;
      return sign | half;
    }
    let half = (e << 10) | (mant >>> 13);
    const rest = mant & 0x1fff;
    if (rest > 0x1000 || (rest === 0x1000 && half & 1)) half++;
    return sign | half;
  };
  const probe = { recording: false, frames: [], step };
  self.__animRateProbe = probe;
  const original = pr.update.bind(pr);
  pr.update = function (deltaTime, dtRatio) {
    if (probe.recording) {
      const active = T && T.active;
      const animated = SR.isAnimated;
      const speed = SR.animationSpeed;
      let nAnimated = 0;
      let changed = 0;
      let halfChanged = 0;
      let reAnchors = 0;
      for (let i = 0; i < n; i++) {
        if ((active && !active[i]) || !animated[i]) {
          last[i] = NaN;
          continue;
        }
        nAnimated++;
        const now = speed[i];
        const before = last[i];
        last[i] = now;
        if (before !== before || now === before) continue; // first sample, or unchanged
        changed++;
        if (toHalf(now) === toHalf(before)) continue;
        halfChanged++;
        if (Math.abs(now - before) * probe.step >= Math.abs(before)) reAnchors++;
      }
      probe.frames.push([nAnimated, changed, halfChanged, reAnchors]);
    }
    return original(deltaTime, dtRatio);
  };
  return 'installed';
}

function setRecording({ on }) {
  const p = self.__animRateProbe;
  if (p) p.recording = on;
  return Boolean(p);
}

function readInWorker() {
  const p = self.__animRateProbe;
  if (!p) return null;
  const names = ['animated', 'changed', 'halfChanged', 'reAnchors'];
  const out = { frames: p.frames.length, step: p.step };
  names.forEach((name, k) => {
    const v = p.frames.map((f) => f[k]).sort((a, b) => a - b);
    const at = (q) => (v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : 0);
    out[name] = {
      mean: v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10 : 0,
      median: at(0.5),
      p95: at(0.95),
      max: v.length ? v[v.length - 1] : 0,
    };
  });
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { query: [], skipMs: 10000, recordMs: 8000, step: 64, output: null, headless: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scene') opts.scene = argv[++i];
    else if (a === '--scene-export') opts.sceneExport = argv[++i];
    else if (a === '--query') opts.query.push(argv[++i]);
    else if (a === '--skip-ms') opts.skipMs = Number(argv[++i]);
    else if (a === '--record-ms') opts.recordMs = Number(argv[++i]);
    else if (a === '--step') opts.step = Number(argv[++i]);
    else if (a === '--output') opts.output = argv[++i];
    else if (a === '--headless') opts.headless = true;
  }
  if (!opts.scene || !opts.sceneExport) throw new Error('usage: --scene <path> --scene-export <Class> [--query k=v]');
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({ headless: opts.headless, args: ['--mute-audio'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    const params = new URLSearchParams('src=1');
    for (const pair of opts.query) {
      for (const part of pair.split('&')) {
        const [k, v = ''] = part.split('=');
        params.set(k, v);
      }
    }
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    const total = opts.skipMs + opts.recordMs + 5000;
    const prepared = page.evaluate(({ scene, sceneExport, total }) => window.__WEED_BENCHMARK__.prepare({
      warmupMs: total, durationMs: 1000, sampleIntervalMs: 100, sceneModule: scene, sceneExport, canvasWidth: 1280, canvasHeight: 720,
    }), { scene: opts.scene, sceneExport: opts.sceneExport, total });
    prepared.catch((err) => errors.push(String(err)));
    // A worker blocked in Atomics.wait for good (the physics pthread pool's) never answers: a timeout a worker.
    const ask = async (w, fn, arg) => Promise.race([
      w.evaluate(fn, arg).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), 500)),
    ]);
    let worker = null;
    const t0 = Date.now();
    while (worker === null && Date.now() - t0 < 90000) {
      for (const w of page.workers()) {
        if ((await ask(w, installInWorker, { step: opts.step })) === 'installed') {
          worker = w;
          break;
        }
      }
      if (worker === null) await page.waitForTimeout(100);
    }
    if (worker === null) throw new Error(`no pre-render worker with SpriteRenderer after 90 s (${errors[0] || 'no error'})`);
    await page.waitForTimeout(opts.skipMs);
    await ask(worker, setRecording, { on: true });
    await page.waitForTimeout(opts.recordMs);
    await ask(worker, setRecording, { on: false });
    const result = await ask(worker, readInWorker);
    const report = { scene: opts.sceneExport, query: opts.query, skipMs: opts.skipMs, recordMs: opts.recordMs, result, errors: errors.slice(0, 10) };
    const text = JSON.stringify(report, null, 1);
    if (opts.output) fs.writeFileSync(opts.output, text);
    console.log(text);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

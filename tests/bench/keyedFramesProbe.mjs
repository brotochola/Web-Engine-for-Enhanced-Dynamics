#!/usr/bin/env node
/**
 * E-187: does Pixi draw a scene's entity batch as keyed frames? Opens the scene (source tree, headed Chrome on the real
 * GPU) and reads Pixi's worker: whether the entity batch is keyed, the last keyed frame it took, the frames it kept from
 * before (a miss, a declined pack) and the all-marked frames it asked for, and which program the mesh draws with, a few
 * times over the run. A check, not a timing.
 * DX-ONEPATH step 2: `followers`, each custom layer's sprite batch and the additive glows' batch: keyed, against the
 * entity batch's statics, drawn by queue row this frame, and its instances.
 *
 *   node tests/bench/keyedFramesProbe.mjs --scene /tests/bench/stressScenes/dxCaptureScene.js \
 *     --scene-export DxCaptureScene --query backend=webgpu [--query k=v ...] [--wait-ms 4000] [--channel chrome]
 *
 * --channel chrome: the installed Chrome (on the owner's PC it draws on the GTX 1650; Playwright's Chromium, the default,
 * on the Radeon). The report also lists every console warning and error (page and workers), the scene's resolved
 * lighting.maxLights and the GPU limits the page read (scene.gpuLimits: null when it did not ask), and Pixi's light
 * tiles' layout (lightTilesFor).
 */
import { chromium } from 'playwright';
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

const server = await createStaticBenchmarkServer(repoRoot);
const browser = await chromium.launch({ headless: false, args: ['--mute-audio'], ...(opts.channel ? { channel: opts.channel } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  const warnings = [];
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
      const ask = w.evaluate(() => {
        const px = self.pixiRenderer;
        const b = px && px.entitiesBatch;
        if (!b) return null;
        return {
          backend: px._useWebGpu ? 'webgpu' : 'webgl',
          maxLights: px.maxLights,
          lightTilesFor: px.lighting ? px.lighting.lightTilesFor : null,
          keyed: b.keyed,
          keyDrawn: b._keyDrawn,
          // DX-ONEPATH step 2: frames kept from before (a miss, a declined pack) and the all-marked frames asked for.
          framesHeld: b.keyedCounts ? b.keyedCounts.framesHeld : null,
          allMarkedAsks: b.keyedCounts ? b.keyedCounts.allMarkedAsks : null,
          drawsKeyed: b.mesh ? b.mesh.shader === b._indexedShader : null,
          // E-201: a batch drawing its keyed frames by queue row, and whether this frame did.
          posesByRow: b.posesByRow === true,
          drawsRows: b.mesh && b._rowShader ? b.mesh.shader === b._rowShader : false,
          instances: b.geometry ? b.geometry.instanceCount : null,
          // DX-ONEPATH step 2: the custom layers' sprite batches and the additive glows': keyed against the entity batch's
          // statics (keyShare), drawn by queue row this frame, their instances.
          followers: [
            ...(px.customLayers ? px.customLayers.list : []).filter((cl) => cl.batch).map((cl) => ({ name: cl.layerName, rt: !!cl.rt, f: cl.batch })),
            ...(px.entitiesGlowBatch ? [{ name: 'glow', rt: false, f: px.entitiesGlowBatch }] : []),
          ].map(({ name, rt, f }) => ({
            name,
            rt,
            keyed: f.keyed === true,
            followsEntities: f._keyOwner === b,
            drawsRows: f.mesh && f._rowShader ? f.mesh.shader === f._rowShader : false,
            instances: f.geometry ? f.geometry.instanceCount : null,
            // Its last frame expanded piece roots on the GPU (a layer's roots left to it by pre-render's emit).
            rootsOnGpu: f._keyedPack ? f._keyedPack.pieces === true : null,
          })),
          scatterGpu: px._staticsScatterGpu !== null && px._staticsScatterGpu !== undefined,
          statics: (() => {
            // WebGL: the statics texture read back (a framebuffer over it), each drawn instance's key's scale words: a
            // row the scatter never filled reads zeros, and its sprite draws at scale 0.
            const r = px.pixiApp && px.pixiApp.renderer;
            const gl = r && r.gl;
            if (!gl || !b._staticsSource || !b.keyed) return null;
            const tex = r.texture.getGlSource(b._staticsSource).texture;
            const w = 3072;
            const h = Math.max(1, b._staticsHeight | 0);
            const fb = gl.createFramebuffer();
            const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
            gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
            const out = new Uint32Array(w * Math.min(h, 4) * 4);
            gl.readPixels(0, 0, w, Math.min(h, 4), gl.RGBA_INTEGER, gl.UNSIGNED_INT, out);
            gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
            gl.deleteFramebuffer(fb);
            const n = b.geometry ? b.geometry.instanceCount : 0;
            let zero = 0;
            let rowsSeen = 0;
            for (let k = 0; k < n; k++) {
              const key = Math.round(b._slotData[k]); // GPU_INDEXED_SLOT_FLOATS: one a slot
              if (key >= 1024 * 4) continue;
              rowsSeen++;
              if (out[key * 12] === 0 && out[key * 12 + 1] === 0) zero++;
            }
            return { drawn: n, read: rowsSeen, zeroScale: zero, keyRequest: b._keyRequest };
          })(),
        };
      }).catch(() => null);
      const s = await Promise.race([ask, new Promise((resolve) => setTimeout(() => resolve(null), 500))]);
      if (s) samples.push(s);
    }
  }
  const sceneSide = await page.evaluate(() => {
    const sc = window.scene;
    return sc ? { maxLights: sc.config?.lighting?.maxLights ?? null, gpuLimits: sc.gpuLimits ?? null } : null;
  }).catch(() => null);
  const uniqueWarnings = [...new Set(warnings)];
  console.log(JSON.stringify({ scene: opts.sceneExport, query: opts.query, channel: opts.channel || 'chromium', sceneSide, samples, errors, warnings: uniqueWarnings }, null, 1));
} finally {
  await browser.close();
  await server.close();
}

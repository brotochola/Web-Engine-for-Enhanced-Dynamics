#!/usr/bin/env node
/**
 * N-485: does a still scene draw the same frame every frame? Opens the scene (source tree, headed Chrome on the real GPU),
 * then after each of Pixi's presents reads back the light pass's target (lighting.lightingRT) and, on WebGL, the canvas,
 * and hashes them, for --frames frames a load. A frame that differs from the others shows a flicker a capture catches only
 * now and then: compareCaptures' self-compare of lpcCrowdScene ?lit=1 failed about one load in three on a GTX 1650 (WebGL),
 * while one load read here holds its odd light in about one frame in a hundred. Exit 1 when any load saw more than one
 * state of a target.
 *
 *   node tests/bench/frameStabilityProbe.mjs --scene /tests/bench/stressScenes/lpcCrowdScene.js \
 *     --scene-export LpcCrowdScene --query lit=1 --query backend=webgl [--frames 1500] [--loads 3] [--channel chrome]
 *
 * Each load is a browser of its own (compareCaptures' N-229). --wait-ms (3000): the start before the first frame read.
 * --channel chrome (the default; on the owner's PC the GTX 1650) or chromium (Playwright's, the Radeon). WebGPU reads the
 * light target only (a copy into a mappable buffer each frame, a pool of them; a frame with every buffer busy is skipped
 * and counted). The readback slows the frame: a flicker that needs the GPU busy shows less often than in a free run.
 */
import { chromium } from './benchChromium.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const argv = process.argv.slice(2);
const opts = { query: [], waitMs: 3000, channel: 'chrome', frames: 1500, loads: 1 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--scene') opts.scene = argv[++i];
  else if (a === '--scene-export') opts.sceneExport = argv[++i];
  else if (a === '--query') opts.query.push(argv[++i]);
  else if (a === '--wait-ms') opts.waitMs = Number(argv[++i]);
  else if (a === '--channel') opts.channel = argv[++i];
  else if (a === '--frames') opts.frames = Number(argv[++i]);
  else if (a === '--loads') opts.loads = Number(argv[++i]);
  else refuseOption(a);
}
if (!opts.scene || !opts.sceneExport) throw new Error('usage: --scene <path> --scene-export <Class> [--query k=v] [--frames n] [--loads n]');

/** Runs in the Pixi worker: hooks the present, hashes the targets each frame into self.__frameStability. */
function installProbe({ frames }) {
  const px = self.pixiRenderer;
  const r = px?.pixiApp?.renderer;
  const light = px?.lighting?.lightingRT ?? null;
  if (!r) return { error: 'no Pixi renderer' };
  const fnv = (u8) => {
    const u = new Uint32Array(u8.buffer, u8.byteOffset, u8.byteLength >> 2);
    let h = 0x811c9dc5 | 0;
    for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619);
    return (h >>> 0).toString(16);
  };
  const st = { frames: 0, skipped: 0, pending: 0, done: false, light: {}, canvas: {}, odd: [] };
  self.__frameStability = st;
  const count = (table, h) => { table[h] = (table[h] || 0) + 1; };
  const present = px._presentStage.bind(px);
  if (r.gl) {
    const gl = r.gl;
    const canvas = new Uint8Array(px.canvasWidth * px.canvasHeight * 4);
    const lightBytes = light ? new Uint8Array(light.source.pixelWidth * light.source.pixelHeight * 4) : null;
    px._presentStage = function () {
      present();
      if (st.frames >= frames) { st.done = true; return; }
      st.frames++;
      const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, px.canvasWidth, px.canvasHeight, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      count(st.canvas, fnv(canvas));
      const tex = light ? r.texture.getGlSource(light.source)?.texture : null;
      if (tex) {
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.readPixels(0, 0, light.source.pixelWidth, light.source.pixelHeight, gl.RGBA, gl.UNSIGNED_BYTE, lightBytes);
        gl.deleteFramebuffer(fb);
        count(st.light, fnv(lightBytes));
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
    };
    return { backend: 'webgl', light: !!light };
  }
  if (!light) return { error: 'WebGPU: no light target to read' };
  const device = r.gpu.device;
  const w = light.source.pixelWidth;
  const h = light.source.pixelHeight;
  const bpr = Math.ceil((w * 4) / 256) * 256;
  const pool = Array.from({ length: 12 }, () => ({
    buf: device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    busy: false,
  }));
  const rows = new Uint8Array(w * h * 4);
  px._presentStage = function () {
    present();
    if (st.frames >= frames) { if (st.pending === 0) st.done = true; return; }
    const slot = pool.find((p) => !p.busy);
    if (!slot) { st.skipped++; return; }
    st.frames++;
    slot.busy = true;
    st.pending++;
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: r.texture.getGpuSource(light.source) }, { buffer: slot.buf, bytesPerRow: bpr }, { width: w, height: h });
    device.queue.submit([enc.finish()]);
    slot.buf.mapAsync(GPUMapMode.READ).then(() => {
      const mapped = new Uint8Array(slot.buf.getMappedRange());
      for (let y = 0; y < h; y++) rows.set(mapped.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
      slot.buf.unmap();
      count(st.light, fnv(rows));
      slot.busy = false;
      st.pending--;
      if (st.frames >= frames && st.pending === 0) st.done = true;
    });
  };
  return { backend: 'webgpu', light: true };
}

let unstable = 0;
for (let k = 0; k < opts.loads; k++) {
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({
    headless: false,
    channel: opts.channel === 'chromium' ? undefined : opts.channel,
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--enable-unsafe-webgpu', '--mute-audio'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    const params = new URLSearchParams('src=1');
    for (const pair of opts.query) {
      const [key, value = ''] = pair.split('=');
      params.set(key, value);
    }
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${params}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(({ scene, sceneExport, waitMs }) => window.__WEED_BENCHMARK__.prepare({
      warmupMs: waitMs, durationMs: 1000, sampleIntervalMs: 100, sceneModule: scene, sceneExport, canvasWidth: 1280, canvasHeight: 720,
    }), { scene: opts.scene, sceneExport: opts.sceneExport, waitMs: opts.waitMs });
    await page.waitForTimeout(opts.waitMs);
    const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
    if (!worker) throw new Error('no Pixi worker');
    const info = await worker.evaluate(installProbe, { frames: opts.frames });
    if (info.error) throw new Error(info.error);
    const started = Date.now();
    while (!(await worker.evaluate(() => self.__frameStability.done)) && Date.now() - started < 600000) await page.waitForTimeout(500);
    const st = await worker.evaluate(() => self.__frameStability);
    const states = (table) => Object.entries(table).sort((a, b) => b[1] - a[1]).map(([hash, n]) => `${hash} x${n}`).join(', ');
    const lightStates = Object.keys(st.light).length;
    const canvasStates = Object.keys(st.canvas).length;
    const steady = lightStates <= 1 && canvasStates <= 1 && errors.length === 0;
    if (!steady) unstable++;
    console.log(
      `${steady ? 'STEADY' : 'FLICKER'} load ${k} (${info.backend}): ${st.frames} frames${st.skipped ? `, ${st.skipped} skipped` : ''}; ` +
        `light ${lightStates} state(s) [${states(st.light)}]` +
        (info.backend === 'webgl' ? `; canvas ${canvasStates} state(s) [${states(st.canvas)}]` : '') +
        (errors.length ? `; page errors: ${errors.slice(0, 3).join(' | ')}` : ''),
    );
  } finally {
    await browser.close();
    await server.close();
  }
}
console.log(`${opts.sceneExport} [${opts.query.join(' ')}]: ${opts.loads - unstable} of ${opts.loads} loads steady`);
process.exitCode = unstable === 0 ? 0 : 1;

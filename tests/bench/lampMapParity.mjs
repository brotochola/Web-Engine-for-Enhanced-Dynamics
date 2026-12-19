#!/usr/bin/env node
/**
 * E-585: the lamps' shadow map drawn twice from one frame's rows, a switch of the lamps' map off and then on, and the two
 * maps read back and compared texel for texel, in the scene the game runs (Predator's battle never stands still, so two
 * captures of it are two pictures; one frame drawn twice is one). In the Pixi worker the lamps' map's draw (lampMap.js
 * PixiLampMap.draw) is wrapped for `--frames` frames: each draws the map with the switch (`--switch`, a boolean field of
 * the lamps' map) false, reads its colour target, draws it again with the switch true and reads it again. The still
 * lamps' cache (E-508) is off in those draws, so both draw their volumes directly and test them against the depth the
 * cards left: a depth that differed would show in the volumes' texels. The frame then goes on with the second map.
 * `--aa` draws both with the switch as it was (the tool's own check: 0 texels apart). A change to the lamps' map that is
 * meant to keep its texels gives the map a boolean field that turns it off for this tool (E-585's depth pre-fill had
 * `innerAllowed`, not kept; E-585's 16-bit depth has `depth16`).
 *
 *   node tests/bench/lampMapParity.mjs --scene /demos/predatorScene/predatorScene.js --scene-export PredatorScene
 *     --query "crowd=2.5&light3d=1&hour=22" (--switch <field> | --aa) [--frames 3] [--warmup-ms 15000]
 *     [--channel chrome|chromium] [--headless] [--tolerance rounding] [--output parity.json]
 * The map is read exactly: readPixels of a framebuffer over it on WebGL, a copy to a mapped buffer on WebGPU (recorded
 * in the frame's command encoder where Pixi keeps one open, mapped once the frame has been submitted). From Git Bash
 * set MSYS_NO_PATHCONV=1. Exit 0 when every frame compared has 0 texels apart, 1 otherwise. E-585: each frame says how
 * its texels apart differ (written on one side only and at which heights, the height apart, or the same height with
 * another winner: a tie resolved the other way), and `--tolerance rounding` passes a frame whose maps are equal up to
 * rounding: under 0.1 % of the texels written apart, no height apart by more than one step, and every texel written on one
 * side only at height 128 or less (a point at the floor's height in the floor's half, where the light pass shades no
 * floor point under it: lightingBasic's bound there is 128 / 255; at twice the lamp's height in the ceiling's).
 * E-594: `--map sun` does the same for the sun's shadow map (PixiShadowMaps._drawSunMap wrapped, the Pixi worker's sunMapRT
 * read; `--switch` a boolean field of the Pixi worker's shadowMaps, E-594's `sunMapDepth16`). Its rounding: under 0.1 %
 * of the texels written apart, no height apart by more than one step, and every texel written on one side only at the
 * least height (1 of 255, N-192's step: a caster's base at the floor).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';
import { benchWindowArgs, rememberBenchWindow } from './benchWindow.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Runs in the Pixi worker: the next `frames` lamps' map draws, each twice, compared; resolves with a row a frame. */
export async function lampParityInWorker({ frames, field, aa, timeoutMs, map = 'lamp' }) {
  const px = self.pixiRenderer;
  const sun = map === 'sun';
  // E-594: the sun's map's draw and switches are the shadow maps' (shadowMaps.js), the lamps' the lamps' map's.
  const lm = sun ? px?.shadowMaps : px?.lampMap;
  const drawName = sun ? '_drawSunMap' : 'draw';
  const mapName = sun ? 'the sun\'s map' : 'the lamps\' map';
  const r = px?.pixiApp?.renderer;
  if (!lm || !r) return { error: `no ${mapName} or renderer in the Pixi worker` };
  if (!aa && typeof lm[field] !== 'boolean') return { error: `${mapName} has no boolean field '${field}' (a revision without it: --aa)` };
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const pending = [];
  const reads = [];
  // The map's colour texels now: bytes on WebGL; on WebGPU a buffer the frame's commands copy them into, mapped later.
  const readMap = () => {
    const rt = sun ? px.sunMapRT : px.lighting.lampMapRT;
    if (!rt) return { error: `no ${mapName}` };
    const src = rt.source;
    const w = src.pixelWidth;
    const h = src.pixelHeight;
    if (r.gl) {
      const gl = r.gl;
      const glTex = r.texture.getGlSource(src)?.texture;
      if (!glTex) return { error: 'no GL texture for the lamps\' map' };
      const bytes = new Uint8Array(w * h * 4);
      const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glTex, 0);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
      gl.deleteFramebuffer(fb);
      return { w, h, bytes };
    }
    const device = r.gpu.device;
    const tex = r.texture.getGpuSource(src);
    const bpr = Math.ceil((w * 4) / 256) * 256;
    const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const open = r.encoder && r.encoder.commandEncoder ? r.encoder.commandEncoder : null;
    const enc = open || device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, { width: w, height: h });
    if (!open) device.queue.submit([enc.finish()]);
    return { w, h, buf, bpr };
  };
  const bytesOf = async (m) => {
    if (m.error || m.bytes) return m;
    await m.buf.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(m.buf.getMappedRange());
    const bytes = new Uint8Array(m.w * m.h * 4);
    for (let y = 0; y < m.h; y++) bytes.set(mapped.subarray(y * m.bpr, y * m.bpr + m.w * 4), y * m.w * 4);
    m.buf.unmap();
    m.buf.destroy();
    return { w: m.w, h: m.h, bytes };
  };
  let left = frames | 0;
  const orig = lm[drawName];
  lm[drawName] = function parityDraw(...args) {
    if (left <= 0) return orig.apply(this, args);
    left--;
    const cacheWas = px._lampCacheOn;
    const was = this[field];
    px._lampCacheOn = false;
    if (!aa) this[field] = false;
    const drewA = orig.apply(this, args);
    const a = readMap();
    if (!aa) this[field] = true;
    const drewB = orig.apply(this, args);
    const b = readMap();
    if (!aa) this[field] = was;
    px._lampCacheOn = cacheWas;
    // The rows: the lamps' draw(gpu, stampN, keyedRows); the sun's _drawSunMap(batch, gpu, sunN, screenScale, keyedRows).
    reads.push({ frame: px.frameNumber | 0, drewA, drewB, a, b, keyed: !!args[sun ? 4 : 3], rows: args[2] | 0 });
    return drewB;
  };
  const deadline = performance.now() + timeoutMs;
  while (left > 0 && performance.now() < deadline) await sleep(50);
  lm[drawName] = orig;
  // The frames' commands submitted (WebGPU), then each pair mapped and compared.
  await sleep(300);
  for (const f of reads) {
    const a = await bytesOf(f.a);
    const b = await bytesOf(f.b);
    if (a.error || b.error) {
      pending.push({ frame: f.frame, error: a.error || b.error });
      continue;
    }
    let written = 0;
    let writtenB = 0;
    let differing = 0;
    let maxDelta = 0;
    // E-585: how the texels apart differ: written on one side only, the height channel apart (its most), or the same height
    // with another winner (a tie the depth test resolved the other way: the caster's opacity or id). The height is R, which
    // WebGPU's bgra8unorm map keeps third.
    const hc = r.gl ? 0 : 2;
    let onlyA = 0;
    let onlyB = 0;
    let heightApart = 0;
    let maxHeightDelta = 0;
    let otherWinner = 0;
    // The heights the texels written on one side only hold (the light pass shades a floor point only under one above 128).
    let onlyLo = 255;
    let onlyHi = 0;
    const samples = [];
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -1;
    let y1 = -1;
    const p = a.bytes;
    const q = b.bytes;
    for (let i = 0; i < p.length; i += 4) {
      if ((p[i] | p[i + 1] | p[i + 2] | p[i + 3]) !== 0) written++;
      if ((q[i] | q[i + 1] | q[i + 2] | q[i + 3]) !== 0) writtenB++;
      let d = 0;
      for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(p[i + c] - q[i + c]));
      if (d === 0) continue;
      differing++;
      if (d > maxDelta) maxDelta = d;
      const t = i >> 2;
      const tx = t % a.w;
      const ty = (t / a.w) | 0;
      const wa = (p[i] | p[i + 1] | p[i + 2] | p[i + 3]) !== 0;
      const wb = (q[i] | q[i + 1] | q[i + 2] | q[i + 3]) !== 0;
      if (wa !== wb) {
        const hv = wa ? p[i + hc] : q[i + hc];
        if (hv < onlyLo) onlyLo = hv;
        if (hv > onlyHi) onlyHi = hv;
      }
      if (wa && !wb) onlyA++;
      else if (wb && !wa) onlyB++;
      else if (p[i + hc] !== q[i + hc]) {
        heightApart++;
        maxHeightDelta = Math.max(maxHeightDelta, Math.abs(p[i + hc] - q[i + hc]));
      } else otherWinner++;
      if (samples.length < 6) samples.push([tx, ty, Array.from(p.subarray(i, i + 4)), Array.from(q.subarray(i, i + 4))]);
      if (tx < x0) x0 = tx;
      if (tx > x1) x1 = tx;
      if (ty < y0) y0 = ty;
      if (ty > y1) y1 = ty;
    }
    pending.push({
      frame: f.frame, keyed: f.keyed, rows: f.rows, drew: [f.drewA, f.drewB], size: [a.w, a.h], written, writtenB, differing, maxDelta,
      box: differing ? [x0, y0, x1, y1] : null, onlyA, onlyB, onlyHeights: onlyA + onlyB ? [onlyLo, onlyHi] : null, heightApart, maxHeightDelta, otherWinner, samples,
    });
  }
  // The atlas's mip levels: WebGL's lamps' map reads them (its fragment's texture() takes the derivatives' level).
  let atlasMips = null;
  try {
    atlasMips = px.assets.resolveAtlasSource()?.mipLevelCount ?? null;
  } catch {
    atlasMips = null;
  }
  return { backend: r.gl ? 'webgl' : 'webgpu', map: sun ? 'sun' : 'lamp', framesAsked: frames, timedOut: left > 0, atlasMips, rows: pending };
}

export async function runLampParity(opts) {
  const server = await createStaticBenchmarkServer(repoRoot);
  const browser = await chromium.launch({
    headless: !!opts.headless,
    channel: opts.channel ?? 'chrome',
    args: ['--mute-audio', '--enable-unsafe-webgpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      ...(opts.headless ? [] : benchWindowArgs())],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?src=1${opts.query ? `&${opts.query}` : ''}`);
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__));
    await page.evaluate(({ m, e }) => window.__WEED_BENCHMARK__.prepare({ warmupMs: 600000, durationMs: 600000, sampleIntervalMs: 1000,
      sceneModule: m, sceneExport: e, collectDetailedStats: false, collectGpuStats: false }), { m: opts.scene, e: opts.sceneExport });
    await page.waitForTimeout(opts.warmupMs);
    const worker = page.workers().find((w) => w.url().includes('pixiWorker'));
    if (!worker) throw new Error('no Pixi worker');
    const result = await worker.evaluate(lampParityInWorker, { frames: opts.frames, field: opts.field, aa: !!opts.aa, timeoutMs: 60000, map: opts.map });
    result.errors = errors.slice(0, 5);
    if (!opts.headless) await rememberBenchWindow(page);
    return result;
  } finally {
    await browser.close();
    await server.close?.();
  }
}

/** E-585: --tolerance rounding (the header says what it accepts); E-594: the sun's map's one-side texels at its least height. */
function withinRounding(row, map) {
  const oneSide = row.onlyA + row.onlyB;
  return row.differing < 0.001 * Math.max(row.written, row.writtenB)
    && row.maxHeightDelta <= 1
    && (oneSide === 0 || row.onlyHeights[1] <= (map === 'sun' ? 1 : 128));
}

async function main() {
  const args = parseArgs();
  if (!args.scene || !args['scene-export'] || (typeof args.switch !== 'string' && !args.aa)) {
    console.error('usage: lampMapParity.mjs --scene <module> --scene-export <Class> (--switch field | --aa) [--query k=v] [--frames N] ' +
      '[--warmup-ms N] [--channel chrome|chromium] [--headless] [--tolerance rounding] [--map lamp|sun] [--output file]');
    process.exit(2);
  }
  const opts = {
    scene: String(args.scene),
    sceneExport: String(args['scene-export']),
    query: typeof args.query === 'string' ? args.query.replace(/^\?/, '') : '',
    field: typeof args.switch === 'string' ? args.switch : '',
    frames: Number(args.frames ?? 3),
    aa: !!args.aa,
    tolerance: typeof args.tolerance === 'string' ? args.tolerance : '',
    warmupMs: Number(args['warmup-ms'] ?? 15000),
    channel: typeof args.channel === 'string' ? args.channel : 'chrome',
    headless: !!args.headless,
    map: args.map === 'sun' ? 'sun' : 'lamp',
  };
  const r = await runLampParity(opts);
  if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(r, null, 1));
  if (r.error) {
    console.error(r.error);
    process.exit(1);
  }
  const rows = r.rows || [];
  let ok = rows.length > 0 && !r.timedOut;
  for (const row of rows) {
    if (row.error) {
      ok = false;
      console.log(`  frame ${row.frame}: ${row.error}`);
      continue;
    }
    if (row.differing !== 0 && !(opts.tolerance === 'rounding' && withinRounding(row, opts.map))) ok = false;
    console.log(`  frame ${row.frame} (${row.keyed ? 'keyed' : 'full'} rows ${row.rows}, drew ${row.drew.join('/')}): map ${row.size.join(' x ')}, ` +
      `${row.written} / ${row.writtenB} texels written, ${row.differing} differ, max delta ${row.maxDelta}${row.box ? ` in [${row.box.join(', ')}]` : ''}` +
      (row.differing ? ` (written on one side ${row.onlyA} / ${row.onlyB}${row.onlyHeights ? ` at heights ${row.onlyHeights.join(' to ')}` : ''}, height apart ${row.heightApart} by at most ${row.maxHeightDelta}, ` +
        `the same height with another winner ${row.otherWinner})` : ''));
  }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${opts.map === 'sun' ? 'sun\'s map' : 'lamps\' map'} ${opts.sceneExport} [${opts.query}] ${r.backend} ${opts.channel}${opts.headless ? ' headless' : ''} ` +
    `${opts.aa ? 'A/A' : `switch ${opts.field}`}${opts.tolerance ? ` (tolerance ${opts.tolerance})` : ''}: ${rows.length} of ${opts.frames} frames compared${r.timedOut ? ' (timed out)' : ''}, ` +
    `atlas mip levels ${r.atlasMips ?? '?'}` +
    (r.errors?.length ? `; page errors: ${r.errors.join(' | ')}` : ''));
  process.exitCode = ok ? 0 : 1;
}

if (isCli(import.meta.url)) await main();

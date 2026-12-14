#!/usr/bin/env node
/**
 * E-203 step 0: the GPU's time to draw planted decorations from a copy on the GPU, the sway in the vertex shader
 * (decoGpuDraw.html, decoGpuDraw/page.js), outside the engine. decoChurnStressScene's field with ?grass=1 (Predator's
 * tufts over an 18 540 x 8 550 world), a 1920 x 1080 canvas, at the zooms that put about 10 000, 50 000 and 100 000 in
 * view, each drawn two ways: `all` (one draw of every planted, the vertex shader drops the ones off screen) and `chunks`
 * (the copy in 512 px chunks, one draw a row of chunks in view).
 *
 *   node tests/bench/decoGpuDrawBench.mjs [--channel chrome|chromium] [--planted 1000000] [--views 10000,50000,100000]
 *     [--modes all,chunks] [--samples 9] [--output path]
 *
 * --channel chrome (default): the installed Chrome, the GTX 1650 on this PC; chromium: Playwright's, the Radeon. Headed
 * (a headless one draws on a software path). Each case prints the field's ms a frame (K frames between two 1 x 1 read
 * backs, minus the clear alone) and, where EXT_disjoint_timer_query_webgl2 is exposed, the median TIME_ELAPSED of single
 * frames' draws. The renderer string names the GPU; nvidia-smi's clocks through the run are printed where it answers.
 *
 * DX-GPUDECO: --copy draws instead from the engine's own copy (src/render/decorationCopy.js) through its weedDecoPose:
 * every row a world one, then every row attached to a parent (--per-parent a parent, turned with it), the same picture;
 * on WebGL2 and WebGPU, each as ms a frame and as GPU ms per 100 000 instances (the attached branch's premise: its three
 * texel reads and its arithmetic).
 *
 *   node tests/bench/decoGpuDrawBench.mjs --copy [--channel chrome|chromium] [--instances 100000] [--per-parent 8]
 *     [--zoom 0.25] [--samples 9] [--backends webgl,webgpu] [--output path]
 *
 * On WebGPU the frame less the clear is mostly the queue's round trip; its timestamps are the number to read.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { benchWindowArgs } from './benchWindow.mjs';
import { withGpuClocks } from './glFrameRecorder.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

function parseCli(argv) {
  const o = {
    channel: 'chrome', planted: 1000000, views: [10000, 50000, 100000], modes: ['all', 'chunks'], samples: 9, output: null,
    copy: false, instances: 100000, perParent: 8, zoom: 0.25, backends: ['webgl', 'webgpu'],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--channel') o.channel = next();
    else if (a === '--planted') o.planted = Number(next());
    else if (a === '--views') o.views = next().split(',').map(Number);
    else if (a === '--modes') o.modes = next().split(',');
    else if (a === '--samples') o.samples = Number(next());
    else if (a === '--output') o.output = next();
    else if (a === '--copy') o.copy = true;
    else if (a === '--instances') o.instances = Number(next());
    else if (a === '--per-parent') o.perParent = Number(next());
    else if (a === '--zoom') o.zoom = Number(next());
    else if (a === '--backends') o.backends = next().split(',');
    else throw new Error(`decoGpuDrawBench: unknown argument ${a}`);
  }
  return o;
}

/** --copy: world rows against attached rows from the engine's copy, each backend. */
async function runCopy(page, o) {
  const arg = { instances: o.instances, perParent: o.perParent, zoom: o.zoom, samples: o.samples, backends: o.backends };
  const { result: r, clocks } = await withGpuClocks(() => page.evaluate((a) => window.__DECO_GPU__.runCopy(a), arg));
  if (clocks) r.gpuClocks = clocks;
  console.log(`${o.channel}: ${r.instances} instances (${r.perParent} a parent when attached), zoom ${r.zoom}, copy ${r.copyMB} MB, ` +
    `canvas ${r.canvas.join(' x ')}`);
  for (const backend of ['webgl', 'webgpu']) {
    const b = r[backend];
    if (!b) {
      console.log(`  ${backend}: not available`);
      continue;
    }
    console.log(`  ${backend} (${b.renderer}), timer ${b.timerQuery ? 'yes' : 'no'}`);
    for (const kind of ['world', 'attached']) {
      const c = b[kind];
      console.log(`    ${kind.padEnd(8)} field ${c.fieldMs.toFixed(3)} ms (frame ${c.frameMs.toFixed(3)}, clear ${c.clearMs.toFixed(3)}, K ${c.k})` +
        `${c.timerMs !== null ? `, timer ${c.timerMs.toFixed(3)} ms` : ''}; per 100 000: field ${c.fieldMsPer100k.toFixed(3)} ms` +
        `${c.timerMsPer100k !== null ? `, timer ${c.timerMsPer100k.toFixed(3)} ms` : ''}`);
    }
  }
  if (clocks) console.log(`  GPU clocks (nvidia-smi, ${clocks.samples} samples): median ${clocks.clockMHz} MHz, ${clocks.utilization} % busy`);
  if (o.output) fs.writeFileSync(o.output, JSON.stringify({ channel: o.channel, ...r }, null, 1));
}

async function main() {
  const o = parseCli(process.argv.slice(2));
  const server = await createStaticBenchmarkServer(repoRoot);
  const args = ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', ...benchWindowArgs()];
  if (os.platform() === 'win32') args.push('--disable-features=CalculateNativeWinOcclusion');
  // --copy's WebGPU half: WebGPU on Playwright's Chromium too, and timestamps not rounded to 100 µs.
  if (o.copy) args.push('--enable-unsafe-webgpu', '--enable-webgpu-developer-features');
  const browser = await chromium.launch({ channel: o.channel, headless: false, args });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/decoGpuDraw.html`);
    await page.waitForFunction(() => Boolean(window.__DECO_GPU__));
    await page.bringToFront();
    if (o.copy) {
      await runCopy(page, o);
      return;
    }
    const cases = o.views.flatMap((view) => o.modes.map((mode) => ({ mode, view, samples: o.samples })));
    // The GTX's clock through the cases (nvidia-smi; nothing on the Radeon): a reading at another clock is no pair.
    const { result: r, clocks } = await withGpuClocks(() => page.evaluate((arg) => window.__DECO_GPU__.run(arg), { planted: o.planted, cases }));
    if (clocks) r.gpuClocks = clocks;
    console.log(`${o.channel}: ${r.renderer}; ${r.planted} planted, copy ${r.bufferMB} MB (built ${r.buildMs} ms, sent ${r.uploadMs} ms), ` +
      `canvas ${r.canvas.join(' x ')}, timer query ${r.timerQuery ? 'yes' : 'no'}`);
    for (const c of r.results) {
      console.log(`  ${c.mode.padEnd(6)} view ${String(c.view).padStart(6)} (zoom ${c.zoom}, ${c.inView} in view, ${c.sentToVertexShader} to the vertex shader): ` +
        `field ${c.fieldMs.toFixed(3)} ms (frame ${c.frameMs.toFixed(3)}, clear ${c.clearMs.toFixed(3)}, K ${c.k}, ${c.spread.join('..')})` +
        `${c.timerMs !== null ? `, timer query ${c.timerMs.toFixed(3)} ms` : ''}`);
    }
    if (clocks) console.log(`  GPU clocks (nvidia-smi, ${clocks.samples} samples): median ${clocks.clockMHz} MHz, ${clocks.utilization} % busy`);
    if (o.output) fs.writeFileSync(o.output, JSON.stringify({ channel: o.channel, ...r }, null, 1));
  } finally {
    await browser.close();
    await server.close?.();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

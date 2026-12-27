#!/usr/bin/env node
/**
 * Every demo (or every stress scene) opened in one browser: does it boot, does each worker publish frames, what does it
 * log, what does it draw (a small screenshot), and which GPU the page got.
 *
 *   node tests/bench/ci/sceneSmoke.mjs [--browser chromium|chromium-headless-shell|chrome|webkit|firefox]
 *        [--set demos|stress|boot] [--seconds 8] [--only a,b] [--skip a,b] [--query k=v] [--webgl a,b] [--chrome-args "--a --b"]
 *        [--trace] [--headed] [--shots dir] [--shard 1/2] --output file.json
 *
 * chromium is Playwright's full build in the new headless mode (channel 'chromium'): its default headless shell
 * (chromium-headless-shell) always draws in software. chrome is the installed Google Chrome. --set boot: four scenes, for
 * a browser's first check.
 * --webgl a,b: those scenes draw with WebGL whatever backend they ask for (the bench page's ?rendererBackend=webgl).
 * --headed: a window, on an Xvfb display sceneSmoke starts where Linux has none (GitHub's VMs).
 * --chrome-args: more Chromium switches, space-separated: a CI request tries a switch without a commit (E-671).
 * --trace: a scene's whole story, for a loss its first error does not explain (E-671): every console line of the page
 * and its workers (all levels) with its second, the frames each worker made each second, and Chromium's own stderr
 * lines about the GPU (out.browserLog, with --enable-logging=stderr among --chrome-args).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { firefox, webkit } from 'playwright';
import { chromium } from '../benchChromium.mjs';

import { createStaticBenchmarkServer } from '../../helpers/createStaticBenchmarkServer.mjs';
import { menuScenes } from '../demoWarnings.mjs';
import { repoRoot } from '../measureLib.mjs';
import { isCli, parseArgs } from '../microbenchHelpers.mjs';
import { watchFaults } from '../pageFaults.mjs';
import { sceneExport } from '../profileSceneSweep.mjs';

const BOOT_TIMEOUT_MS = 120000;
const BOOT_SET = ['ballsScene', 'bunnyMarkScene', 'boidsScene', 'predatorScene'];

function stressScenes() {
  const dir = path.join(repoRoot, 'tests/bench/stressScenes');
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('Scene.js')).sort()) {
    const file = `/tests/bench/stressScenes/${f}`;
    try {
      out.push({ file, exportName: sceneExport(file) });
    } catch {
      // A module of the folder that is no scene.
    }
  }
  return out;
}

/** --headed on Linux without a display: an Xvfb of our own (killed at the end), its display in DISPLAY. */
async function startXvfb() {
  if (os.platform() !== 'linux' || process.env.DISPLAY) return null;
  const xvfb = spawn('Xvfb', [':99', '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
  xvfb.on('error', (e) => console.warn(`Xvfb: ${e.message}`));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  process.env.DISPLAY = ':99';
  return xvfb;
}

/** Chromium's stderr lines a GPU's loss leaves (its GPU process, Dawn, SwiftShader, ANGLE). */
const GPU_LINE = /gpu|dawn|vulkan|swiftshader|angle|webgpu|context lost|watchdog|crash|fatal|oom|out of memory/i;

/** @param {(line: string) => void} [onBrowserLine] Chromium's stderr, a line at a time (--trace) */
function launch(which, chromeArgs = [], onBrowserLine = null, headed = false) {
  if (which === 'webkit') return webkit.launch();
  if (which === 'firefox') return firefox.launch();
  const args = ['--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--enable-unsafe-webgpu', ...(os.platform() === 'linux' ? ['--no-sandbox'] : []), ...chromeArgs];
  const logger = onBrowserLine
    ? { isEnabled: (name) => name === 'browser', log: (name, severity, message) => onBrowserLine(String(message)) }
    : undefined;
  const channel = which === 'chromium-headless-shell' ? undefined : which === 'chrome' ? 'chrome' : 'chromium';
  return chromium.launch({ channel, args, logger, headless: !headed });
}

/** The page's GPU: the WebGL renderer string and the WebGPU adapter. */
function probeGpu(page) {
  return page.evaluate(async () => {
    const out = { isolated: globalThis.crossOriginIsolated, threads: navigator.hardwareConcurrency, userAgent: navigator.userAgent };
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      out.webgl = gl ? gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : null;
      out.maxTextureSize = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : null;
      out.timerQuery = Boolean(gl && gl.getExtension('EXT_disjoint_timer_query_webgl2'));
    } catch (e) {
      out.webgl = `error: ${e.message}`;
    }
    try {
      const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
      const info = adapter ? adapter.info || {} : {};
      out.webgpu = adapter ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' / ') || 'adapter' : null;
      out.webgpuFallback = adapter ? Boolean(adapter.isFallbackAdapter ?? info.isFallbackAdapter) : null;
      out.webgpuTimestamps = adapter ? adapter.features.has('timestamp-query') : null;
      if (adapter) {
        out.webgpuLimits = {};
        for (const k in adapter.limits) out.webgpuLimits[k] = adapter.limits[k];
      }
    } catch (e) {
      out.webgpu = `error: ${e.message}`;
    }
    return out;
  });
}

/**
 * Is a WebAssembly.Memory's buffer the same object in a worker that gets the memory and its buffer in one message? The
 * engine's clients ask `view.buffer === memory.buffer` before a kernel reads a column by its byte.
 */
function probeSharedIdentity(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const code = `onmessage = (e) => {
      const { memory, sab, view, later } = e.data;
      const own = memory.buffer;
      new Int32Array(sab)[0] = 41;
      const aliased = new Int32Array(own)[0] === 41;
      postMessage({ sameObject: own === sab, viewSameObject: view.buffer === own, bufferStable: memory.buffer === own,
        aliased, sabIsView: view.buffer === sab, plainSabSame: later.a === later.b });
    };`;
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const main = { mainStable: memory.buffer === memory.buffer };
    worker.onmessage = (e) => resolve({ ...main, ...e.data });
    worker.onerror = (e) => resolve({ ...main, error: e.message });
    const plain = new SharedArrayBuffer(8);
    worker.postMessage({ memory, sab: memory.buffer, view: new Int32Array(memory.buffer), later: { a: plain, b: plain } });
    setTimeout(() => resolve({ ...main, error: 'timeout' }), 10000);
  }));
}

/**
 * What WebGL gets from an ImageBitmap of one half-transparent red texel (255, 0, 0, 128), by how the bitmap was made and
 * what the upload asks: 128 is premultiplied, 255 is not. The engine's atlas is bitmaps made with the default option and
 * uploaded with premultiply on.
 */
function probeBitmapAlpha(page) {
  return page.evaluate(async () => {
    const size = 4;
    const pixels = new ImageData(size, size);
    for (let i = 0; i < pixels.data.length; i += 4) pixels.data.set([255, 0, 0, 128], i);
    const canvas = new OffscreenCanvas(size, size);
    canvas.getContext('2d').putImageData(pixels, 0, 0);
    const png = await canvas.convertToBlob({ type: 'image/png' });
    const gl = new OffscreenCanvas(size, size).getContext('webgl2') || document.createElement('canvas').getContext('webgl2');
    if (!gl) return { error: 'no WebGL' };
    const read = (source, unpack) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, unpack);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      const out = new Uint8Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return `${out[0]},${out[3]}`;
    };
    const sources = {
      pngDefault: () => createImageBitmap(png),
      pngPremultiply: () => createImageBitmap(png, { premultiplyAlpha: 'premultiply' }),
      pngNone: () => createImageBitmap(png, { premultiplyAlpha: 'none' }),
      canvasDefault: () => createImageBitmap(canvas),
      canvasPremultiply: () => createImageBitmap(canvas, { premultiplyAlpha: 'premultiply' }),
      imageDataDefault: () => createImageBitmap(pixels),
      imageDataPremultiply: () => createImageBitmap(pixels, { premultiplyAlpha: 'premultiply' }),
      imageDataNone: () => createImageBitmap(pixels, { premultiplyAlpha: 'none' }),
      transferred: async () => {
        const c = new OffscreenCanvas(size, size);
        c.getContext('2d').putImageData(pixels, 0, 0);
        return c.transferToImageBitmap();
      },
      canvasItself: async () => canvas,
    };
    const out = {};
    for (const [name, make] of Object.entries(sources)) {
      try {
        out[name] = { unpackOn: read(await make(), true), unpackOff: read(await make(), false) };
      } catch (e) {
        out[name] = `error: ${e.message}`;
      }
    }
    return out;
  });
}

/**
 * What a WebGPU device survives in this browser (E-671), each test in a worker of its own (its own WebGPU connection, as
 * the renderer's): a mapped buffer before and after an ImageBitmap's copyExternalImageToTexture (the atlas's upload), and
 * before and after a frame presented to an OffscreenCanvas (the renderer's canvas). A step that loses the connection
 * leaves every later mapped buffer refused ("too large for the implementation") and the device's lost message.
 */
function probeWebGpuSteps(page) {
  return page.evaluate(() => {
    const body = `async (data) => {
      const out = {};
      const step = async (label, fn) => {
        try { await fn(); out[label] = 'ok'; } catch (err) { out[label] = (err.name + ': ' + err.message).slice(0, 200); }
      };
      try {
        const adapter = await navigator.gpu.requestAdapter();
        const device = await adapter.requestDevice();
        device.lost.then((i) => { out.lost = i.reason + ': ' + i.message; });
        device.addEventListener('uncapturederror', (ev) => { out.uncaptured = String(ev.error && ev.error.message).slice(0, 200); });
        const mapped = () => {
          const b = device.createBuffer({ size: 32, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
          b.unmap();
          b.destroy();
        };
        const settle = () => Promise.race([device.queue.onSubmittedWorkDone(), new Promise((r) => setTimeout(r, 5000))]);
        await step('bufferFirst', mapped);
        if (data.test === 'copy') {
          await step('copyExternal', async () => {
            const c = new OffscreenCanvas(64, 64);
            const g = c.getContext('2d');
            g.fillStyle = '#f00';
            g.fillRect(0, 0, 64, 64);
            const bitmap = await createImageBitmap(c);
            const texture = device.createTexture({ size: [64, 64], format: 'rgba8unorm',
              usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
            device.queue.copyExternalImageToTexture({ source: bitmap }, { texture, premultipliedAlpha: true }, [64, 64]);
            await settle();
          });
        } else {
          await step('present', async () => {
            const ctx = data.canvas.getContext('webgpu');
            ctx.configure({ device, format: data.format || navigator.gpu.getPreferredCanvasFormat(), alphaMode: data.alphaMode || 'premultiplied' });
            for (let i = 0; i < 3; i++) {
              const enc = device.createCommandEncoder();
              const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(),
                loadOp: 'clear', storeOp: 'store', clearValue: { r: 1, g: 0, b: 0, a: 1 } }] });
              pass.end();
              device.queue.submit([enc.finish()]);
              await new Promise((r) => setTimeout(r, 50));
            }
            await settle();
          });
        }
        await new Promise((r) => setTimeout(r, 300));
        await step('bufferAfter', mapped);
      } catch (err) {
        out.error = (err.name + ': ' + err.message).slice(0, 200);
      }
      return out;
    }`;
    const code = `const body = ${body}; onmessage = async (e) => postMessage(await body(e.data));`;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const newCanvas = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      document.body.appendChild(canvas);
      return canvas;
    };
    const run = (test, opts = {}) => new Promise((resolve) => {
      const worker = new Worker(url);
      const timer = setTimeout(() => resolve({ error: 'timeout' }), 20000);
      worker.onmessage = (e) => { clearTimeout(timer); worker.terminate(); resolve(e.data); };
      worker.onerror = (e) => { clearTimeout(timer); resolve({ error: e.message }); };
      if (test === 'copy') {
        worker.postMessage({ test });
        return;
      }
      const offscreen = newCanvas().transferControlToOffscreen();
      worker.postMessage({ test, canvas: offscreen, ...opts }, [offscreen]);
    });
    return (async () => {
      if (!navigator.gpu) return null;
      const out = { format: navigator.gpu.getPreferredCanvasFormat(), copy: await run('copy'), present: await run('present') };
      out.presentRgba = await run('present', { format: 'rgba8unorm' });
      out.presentOpaque = await run('present', { alphaMode: 'opaque' });
      // eslint-disable-next-line no-eval -- the workers' body, run on the page: a canvas of the page, not an OffscreenCanvas
      out.presentPage = await Promise.race([(0, eval)(`(${body})`)({ test: 'present', canvas: newCanvas() }),
        new Promise((r) => setTimeout(() => r({ error: 'timeout' }), 20000))]);
      return out;
    })();
  });
}

/** Frames every worker has published so far, by worker. */
function framesNow(page) {
  return page.evaluate(async () => {
    const scene = window.__WEED_BENCHMARK__.getScene?.();
    if (!scene?.buffers?.frameTotals) return null;
    const frameTotals = await import('/src/util/frameTotals.js');
    const { createWorkerBenchmarkReader } = await import('/tests/bench/workerBenchmarkMetrics.js');
    const snap = createWorkerBenchmarkReader(scene, { frameTotals }).snapshot(performance.now(), { totals: true });
    return Object.fromEntries(snap.workers.map((w) => [w.id, w.totals ? w.totals.frames : null]));
  });
}

/** A promise's result, or `fallback` after `ms` (the promise goes on alone). */
function within(promise, ms, fallback) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

async function runScene(browser, port, { file, exportName }, opts) {
  const name = path.basename(file, '.js');
  const logs = new Map();
  const row = { scene: name, booted: false };
  const t0 = Date.now();
  const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
  if (opts.trace) row.trace = [];
  const note = (t) => {
    logs.set(t, (logs.get(t) || 0) + 1);
    if (row.trace && row.trace.length < 400) row.trace.push(`${sec()} ${t}`);
  };
  let page = null;
  try {
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await watchFaults(page, (kind, text) => note(`[${kind}] ${text.slice(0, 300)}`));
    if (row.trace) {
      page.on('console', (m) => {
        if (m.type() !== 'error' && m.type() !== 'warning' && row.trace.length < 400) row.trace.push(`${sec()} [${m.type()}] ${m.text().slice(0, 300)}`);
      });
    }
    if (row.trace) page.on('crash', () => note('[harness] the page crashed'));
    const query = [opts.query, opts.webgl.includes(name) ? 'rendererBackend=webgl' : ''].filter(Boolean).map((q) => `&${q}`).join('');
    await page.goto(`http://127.0.0.1:${port}/tests/bench/integratedWorkerBenchmark.html?src=1${query}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 60000 });
    const prepared = page.evaluate((a) => window.__WEED_BENCHMARK__.prepare({
      warmupMs: 600000, durationMs: 1000, sampleIntervalMs: 100, sceneModule: a.file, sceneExport: a.exportName,
      canvasWidth: 1280, canvasHeight: 720,
    }).then(() => 'ok', (e) => `prepare: ${e?.message ?? e}`), { file, exportName });
    const got = await within(prepared.catch((e) => `evaluate: ${e.message}`), BOOT_TIMEOUT_MS, 'prepare: timeout');
    row.bootMs = Date.now() - t0;
    if (got !== 'ok') throw new Error(got);
    row.booted = true;
    const before = await within(framesNow(page), 30000, null);
    const s0 = Date.now();
    if (row.trace) {
      for (let i = 0; i < opts.seconds; i++) {
        await page.waitForTimeout(1000);
        row.trace.push(`${sec()} [frames] ${JSON.stringify(await within(framesNow(page), 10000, null))}`);
      }
    } else {
      await page.waitForTimeout(opts.seconds * 1000);
    }
    const after = await within(framesNow(page), 30000, null);
    const seconds = (Date.now() - s0) / 1000;
    row.fps = after && before
      ? Object.fromEntries(Object.keys(after).map((k) => [k, +(((after[k] ?? 0) - (before[k] ?? 0)) / seconds).toFixed(1)]))
      : null;
    if (opts.shots) {
      fs.mkdirSync(opts.shots, { recursive: true });
      await page.screenshot({ path: path.join(opts.shots, `${name}.jpg`), type: 'jpeg', quality: 45, scale: 'css', timeout: 60000 })
        .catch((e) => note(`[harness] screenshot: ${e.message.split('\n')[0]}`));
    }
  } catch (err) {
    note(`[harness] ${String(err?.message ?? err).split('\n')[0].slice(0, 300)}`);
  } finally {
    if (page) await within(page.close().catch(() => {}), 15000);
  }
  row.logs = [...logs].map(([text, n]) => (n > 1 ? `${text} (x${n})` : text)).slice(0, 25);
  return row;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const which = String(args.browser ?? 'chromium');
  const set = String(args.set ?? 'demos');
  let scenes = set === 'stress' ? stressScenes() : menuScenes(repoRoot);
  for (const n of args.webgl ? String(args.webgl).split(',') : []) {
    if (!scenes.some((s) => path.basename(s.file, '.js') === n)) console.warn(`--webgl ${n}: no such scene in --set ${set}`);
  }
  if (set === 'boot') scenes = scenes.filter((s) => BOOT_SET.includes(path.basename(s.file, '.js')));
  if (args.only) scenes = scenes.filter((s) => String(args.only).split(',').includes(path.basename(s.file, '.js')));
  if (args.skip) scenes = scenes.filter((s) => !String(args.skip).split(',').includes(path.basename(s.file, '.js')));
  if (args.shard) {
    const [k, n] = String(args.shard).split('/').map(Number);
    scenes = scenes.filter((_, i) => i % n === k - 1);
  }
  const opts = {
    seconds: Number(args.seconds ?? 8),
    query: args.query ? String(args.query) : '',
    webgl: args.webgl ? String(args.webgl).split(',') : [],
    trace: Boolean(args.trace),
    shots: args.shots ? path.resolve(String(args.shots)) : null,
  };
  const server = await createStaticBenchmarkServer(repoRoot);
  const chromeArgs = args['chrome-args'] ? String(args['chrome-args']).split(' ').filter(Boolean) : [];
  const out = { kind: 'sceneSmoke', browser: which, set, query: opts.query, webgl: opts.webgl, chromeArgs, rows: [] };
  const write = () => fs.writeFileSync(path.resolve(String(args.output ?? 'scene-smoke.json')), `${JSON.stringify(out, null, 1)}\n`);
  const T0 = Date.now();
  let onBrowserLine = null;
  if (opts.trace) {
    out.browserLog = [];
    onBrowserLine = (line) => {
      if (GPU_LINE.test(line) && out.browserLog.length < 600) out.browserLog.push(`${((Date.now() - T0) / 1000).toFixed(1)} ${line.slice(0, 400)}`);
    };
  }
  const headed = Boolean(args.headed);
  const xvfb = headed ? await startXvfb() : null;
  out.headed = headed;
  let browser = await launch(which, chromeArgs, onBrowserLine, headed);
  out.version = browser.version();
  const probe = await browser.newPage();
  await probe.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html`, { waitUntil: 'load' });
  out.gpu = await probeGpu(probe).catch((e) => ({ error: e.message }));
  out.gpu.sharedIdentity = await probeSharedIdentity(probe).catch((e) => ({ error: e.message }));
  out.gpu.bitmapAlpha = await probeBitmapAlpha(probe).catch((e) => ({ error: e.message }));
  out.gpu.webgpuSteps = await within(probeWebGpuSteps(probe).catch((e) => ({ error: e.message })), 60000, { error: 'timeout' });
  await probe.close();
  console.log(`${which} ${out.version}`, JSON.stringify(out.gpu));
  try {
    for (const s of scenes) {
      // A scene that took the browser down with it: the next one gets a new browser. WebKit gets one a scene: a WebGL
      // context lost in one page stayed lost in every later one (macOS VM, 2026-11-24).
      if (which === 'webkit' && out.rows.length > 0) await within(browser.close().catch(() => {}), 15000);
      if (!browser.isConnected()) browser = await launch(which, chromeArgs, onBrowserLine, headed);
      if (out.browserLog) out.browserLog.push(`${((Date.now() - T0) / 1000).toFixed(1)} [harness] ${s.file}`);
      const row = await runScene(browser, server.port, s, opts);
      out.rows.push(row);
      write();
      console.log(`${row.booted ? 'ok  ' : 'DEAD'} ${row.scene.padEnd(30)} boot ${row.bootMs ?? '-'} ms  fps ${JSON.stringify(row.fps ?? null)}`);
      for (const t of row.logs) console.log(`       ${t}`);
    }
  } finally {
    write();
    await within(browser.close().catch(() => {}), 15000);
    await server.close?.();
    xvfb?.kill();
  }
  console.log(`${out.rows.filter((r) => r.booted).length} of ${out.rows.length} booted`);
}

if (isCli(import.meta.url)) {
  await main();
  process.exit(0);
}

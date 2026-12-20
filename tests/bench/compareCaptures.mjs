#!/usr/bin/env node
/**
 * Byte-for-byte canvas captures of one still scene, on two sides: a feature's default against a base revision, or
 * the feature on against off. Any page error (a shader that does not compile, say) fails the run.
 *
 *   node tests/bench/compareCaptures.mjs --vs main --scene /tests/bench/stressScenes/dxCaptureScene.js \
 *     --scene-export DxCaptureScene --query hour=22 --query backend=webgpu
 *   node tests/bench/compareCaptures.mjs --scene ... --scene-export ... --query-b night=1 --expect-diff
 *
 * --vs <rev>: side A is src/ from that revision, in a worktree (revWorktree.mjs). Without it both sides are this tree,
 * which with --query-b compares a knob. --hyp-rev <rev>: side B is that revision, in a worktree, instead of this tree.
 * --full-rev: those worktrees hold the whole revision, its scenes and tests too, not only its src/ (an API change,
 * where each side's scene is written in its own API).
 * --query k=v (repeatable): page parameters, both sides. --query-a / --query-b: one side only.
 * --expect-diff: pass when the sides differ, for a knob that must change the picture.
 * --tolerance <n>: pass when no channel of any pixel differs by more than n of 255 (default 0).
 * --tolerance-at unshaded: the tolerance only where side A's unshaded target holds colour (the light composite adds
 * the unshaded pixels there, read back from the Pixi worker as --targets' are); a pixel anywhere else must be
 * the same byte for byte. Prints the differing pixels inside and outside, and the most a channel moves in each.
 * --wait-ms (default 3000), --headless (a real GPU needs headed Chrome), --save <dir>: keep both PNGs, and each
 * read-back target's texels as they came back (<target>-<w>x<h>-a.rgba and -b.rgba, RGBA8 rows from the top).
 * --channel chrome|chromium (chrome): the installed Chrome (the discrete GPU here) or Playwright's Chromium (the integrated
 * one), as glFrameRecorder's.
 * --chrome-arg <flag> (repeatable): a Chromium flag for both sides' browsers (--disable-gpu: Chromium without a GPU).
 * --software-gl: both sides draw with SwiftShader, as on GitHub's VMs (checks.yml's browser job; with --channel chromium
 * --headless there).
 * --min-drawn <n>: each side's picture must have at least n pixels off its commonest colour (by more than 8 of 255 in a
 * channel), or the run fails: two black or empty pictures are the same picture, and a comparison alone passes them.
 * --targets <a,b,…|all>: the targets a frame is put together from too, read back from the Pixi worker byte for byte (WebGL
 * or WebGPU), each compared as the canvas is: the texels that differ, the most a channel moves and where (their bounding
 * box). The canvas shows only some of their bits, and an opaque one hides a wrong alpha, so a difference there can leave
 * it as it was (M14). The names: face and ids (the light's G-buffer), lamp and sun (the shadow maps), light (the light's
 * target), unshaded (the unshaded pass's), glows (the halos', under lightGlowResolution 1), floor (the floor's normals),
 * scene (the frame under the SCREEN layers), layer:<name> (a custom layer with a target of its own). 'all' is each one the
 * scene has made; a target only one side has fails the run.
 * Each target's line also gives the most each channel moves (r, g, b, a): a shadow map's texel is the height, the
 * caster's opacity and its id (b·256 + a), so a change of the casters' ids alone shows in b and a only.
 * Exit 0 on the verdict asked for, 1 otherwise.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './benchChromium.mjs';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';
import { SOFTWARE_GL_ARGS } from '../helpers/softwareGl.mjs';
import { analyzePng, captureCanvasPng, diffPngs } from '../helpers/visualPngCompare.mjs';
import { ensureRevWorktree } from './revWorktree.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const VIEWPORT = { width: 1280, height: 720 };

function parseCli(argv) {
  const opts = { targets: [], query: [], queryA: [], queryB: [], chromeArgs: [], waitMs: 3000, tolerance: 0, expectDiff: false, headless: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--vs') opts.vs = next();
    else if (arg === '--hyp-rev') opts.hypRev = next();
    else if (arg === '--scene') opts.scene = next();
    else if (arg === '--scene-export') opts.sceneExport = next();
    else if (arg === '--query') opts.query.push(next());
    else if (arg === '--query-a') opts.queryA.push(next());
    else if (arg === '--query-b') opts.queryB.push(next());
    else if (arg === '--wait-ms') opts.waitMs = Number(next());
    else if (arg === '--tolerance') opts.tolerance = Number(next());
    else if (arg === '--expect-diff') opts.expectDiff = true;
    else if (arg === '--headless') opts.headless = true;
    else if (arg === '--full-rev') opts.fullRev = true;
    else if (arg === '--save') opts.save = next();
    else if (arg === '--chrome-arg') opts.chromeArgs.push(next());
    else if (arg === '--software-gl') opts.chromeArgs.push(...SOFTWARE_GL_ARGS);
    else if (arg === '--min-drawn') opts.minDrawn = Number(next());
    else if (arg === '--channel') opts.channel = next();
    else if (arg === '--targets') opts.targets = next().split(',').filter(Boolean);
    else if (arg === '--tolerance-at') opts.toleranceAt = next();
    else throw new Error(`compareCaptures: unknown argument ${arg}`);
  }
  if (opts.toleranceAt !== undefined && opts.toleranceAt !== 'unshaded') {
    throw new Error(`compareCaptures: --tolerance-at takes 'unshaded', not '${opts.toleranceAt}'`);
  }
  if (!opts.scene || !opts.sceneExport) throw new Error('compareCaptures: --scene and --scene-export are required');
  return opts;
}

async function capture(browser, root, opts, sideQuery) {
  const server = await createStaticBenchmarkServer(root);
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  try {
    // A side's key replaces the shared one.
    const params = new URLSearchParams('src=1');
    for (const pair of [...opts.query, ...sideQuery]) {
      const [key, value = ''] = pair.split('=');
      params.set(key, value);
    }
    const query = params.toString();
    await page.goto(`http://127.0.0.1:${server.port}/tests/bench/integratedWorkerBenchmark.html?${query}`, {
      waitUntil: 'networkidle',
    });
    await page.waitForFunction(() => Boolean(window.__WEED_BENCHMARK__), undefined, { timeout: 30000 });
    await page.evaluate(
      ({ scene, sceneExport, waitMs, size }) =>
        window.__WEED_BENCHMARK__.prepare({
          warmupMs: waitMs,
          durationMs: 1000,
          sampleIntervalMs: 100,
          sceneModule: scene,
          sceneExport,
          canvasWidth: size.width,
          canvasHeight: size.height,
        }),
      { scene: opts.scene, sceneExport: opts.sceneExport, waitMs: opts.waitMs, size: VIEWPORT },
    );
    await page.waitForTimeout(opts.waitMs);
    const png = await captureCanvasPng(page);
    let targets = null;
    let unshaded = null;
    const worker = opts.targets.length || opts.toleranceAt ? page.workers().find((w) => w.url().includes('pixiWorker')) : null;
    if (opts.targets.length) targets = worker ? await worker.evaluate(readTargetsInWorker, opts.targets) : { error: 'no Pixi worker' };
    if (opts.toleranceAt === 'unshaded') {
      const read = worker ? await worker.evaluate(readTargetsInWorker, ['unshaded']) : { error: 'no Pixi worker' };
      unshaded = read.error ? read : (read.unshaded ?? null);
    }
    return { png, errors, targets, unshaded };
  } finally {
    await page.close();
    await server.close();
  }
}

/**
 * Runs in the Pixi worker: the targets named (--targets; 'all': each one made) as they stand (the last frame's), each RGBA8
 * texel's bytes in base64, read back exactly: a framebuffer over the texture and readPixels on WebGL, a copy to a mapped
 * buffer on WebGPU.
 * @param {string[]} names
 */
async function readTargetsInWorker(names) {
  const px = self.pixiRenderer;
  const r = px?.pixiApp?.renderer;
  const lighting = px?.lighting;
  if (!r || !lighting) return { error: 'no renderer or lighting in the Pixi worker' };
  const out = {};
  const targets = {
    face: lighting.faceRT, ids: lighting.faceIdsRT, lamp: lighting.lampMapRT, sun: px.sunMapRT, light: lighting.lightingRT,
    unshaded: lighting.unshadedRT, glows: px.glowLayer.rt, floor: lighting.floorNormals.rt, scene: px.screenLayers.sceneRT,
  };
  for (const cl of px.customLayers.list) if (cl.rt || cl.rtOut) targets[`layer:${cl.layerName}`] = cl.rtOut || cl.rt;
  for (const name of names.includes('all') ? Object.keys(targets) : names) {
    const rt = targets[name];
    if (!rt) continue;
    const src = rt.source;
    // Pixi's targets are bgra8unorm unless they say otherwise (RGBA8 on WebGL, B first in WebGPU's memory).
    if (src.format !== 'rgba8unorm' && src.format !== 'bgra8unorm') { out[name] = { error: `its format is ${src.format}` }; continue; }
    const w = src.pixelWidth;
    const h = src.pixelHeight;
    const bytes = new Uint8Array(w * h * 4);
    if (r.gl) {
      const gl = r.gl;
      const glTex = r.texture.getGlSource(src)?.texture;
      if (!glTex) { out[name] = { error: 'no GL texture' }; continue; }
      const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glTex, 0);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
      gl.deleteFramebuffer(fb);
      // The scene is drawn as the canvas is (screenLayers.js, flipY): on WebGL its first row is the bottom one.
      if (name === 'scene') {
        const rows = bytes.slice();
        for (let y = 0; y < h; y++) bytes.set(rows.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      }
    } else {
      const device = r.gpu.device;
      const tex = r.texture.getGpuSource(src);
      const bpr = Math.ceil((w * 4) / 256) * 256;
      const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, { width: w, height: h });
      device.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const mapped = new Uint8Array(buf.getMappedRange());
      for (let y = 0; y < h; y++) bytes.set(mapped.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
      buf.unmap();
      buf.destroy();
      if (src.format === 'bgra8unorm') {
        for (let i = 0; i < bytes.length; i += 4) {
          const b = bytes[i];
          bytes[i] = bytes[i + 2];
          bytes[i + 2] = b;
        }
      }
    }
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    out[name] = { w, h, b64: btoa(s) };
  }
  return out;
}

/** --targets: each one's texels that differ between the sides, the most a channel moves, and their bounding box. */
function diffTargets(a, b) {
  const rows = [];
  if (!a || !b || a.error || b.error) return [{ name: 'every target', error: a?.error || b?.error || 'no read-back' }];
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[name];
    const y = b[name];
    if (!x || !y || x.error || y.error || x.w !== y.w || x.h !== y.h) {
      rows.push({ name, error: `not comparable (${x?.error || y?.error || `${x?.w}x${x?.h} against ${y?.w}x${y?.h}`})` });
      continue;
    }
    const p = Buffer.from(x.b64, 'base64');
    const q = Buffer.from(y.b64, 'base64');
    let differing = 0;
    let written = 0;
    let maxDelta = 0;
    const channelMax = [0, 0, 0, 0];
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -1;
    let y1 = -1;
    for (let i = 0; i < p.length; i += 4) {
      if ((p[i] | p[i + 1] | p[i + 2] | p[i + 3]) !== 0) written++;
      let d = 0;
      for (let c = 0; c < 4; c++) {
        const dc = Math.abs(p[i + c] - q[i + c]);
        if (dc > channelMax[c]) channelMax[c] = dc;
        if (dc > d) d = dc;
      }
      if (d === 0) continue;
      differing++;
      if (d > maxDelta) maxDelta = d;
      const t = i >> 2;
      const tx = t % x.w;
      const ty = (t / x.w) | 0;
      if (tx < x0) x0 = tx;
      if (tx > x1) x1 = tx;
      if (ty < y0) y0 = ty;
      if (ty > y1) y1 = ty;
    }
    rows.push({ name, texels: x.w * x.h, written, differing, maxDelta, channelMax, box: differing ? [x0, y0, x1, y1] : null });
  }
  return rows;
}

/**
 * --tolerance-at unshaded: the two pictures' differing pixels inside the mask (a texel of side A's unshaded target with
 * colour: r + g + b > 0, the composite's own test) and outside it, and the most a channel moves in each.
 */
async function diffPngsAtMask(page, pngA, pngB, mask) {
  return page.evaluate(
    async ({ a64, b64, m }) => {
      async function load(b64) {
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bin], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        return ctx.getImageData(0, 0, bmp.width, bmp.height);
      }
      const A = await load(a64);
      const B = await load(b64);
      if (A.width !== B.width || A.height !== B.height) return { error: 'the pictures differ in size' };
      const inside = { differing: 0, maxDelta: 0 };
      const outside = { differing: 0, maxDelta: 0 };
      if (m && (m.w !== A.width || m.h !== A.height)) return { error: `the unshaded target is ${m.w}x${m.h}, the picture ${A.width}x${A.height}` };
      const masked = m ? Uint8Array.from(atob(m.b64), (c) => c.charCodeAt(0)) : null;
      let maskPixels = 0;
      for (let i = 0; i < A.data.length; i += 4) {
        const on = masked !== null && masked[i] + masked[i + 1] + masked[i + 2] > 0;
        if (on) maskPixels++;
        let d = 0;
        for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(A.data[i + c] - B.data[i + c]));
        if (d === 0) continue;
        const side = on ? inside : outside;
        side.differing++;
        if (d > side.maxDelta) side.maxDelta = d;
      }
      return { inside, outside, maskPixels };
    },
    { a64: Buffer.from(pngA).toString('base64'), b64: Buffer.from(pngB).toString('base64'), m: mask },
  );
}

/** One browser for one use, closed after it. */
async function withBrowser(opts, use) {
  const browser = await chromium.launch({
    headless: opts.headless,
    channel: opts.channel ?? 'chrome',
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--enable-unsafe-webgpu', ...opts.chromeArgs],
  });
  try {
    return await use(browser);
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const wt = { srcOnly: !opts.fullRev };
  const rootA = opts.vs ? ensureRevWorktree(opts.vs, wt).root : repoRoot;
  const rootB = opts.hypRev ? ensureRevWorktree(opts.hypRev, { ...wt, tag: 'hyp' }).root : repoRoot;
  // N-229: each side is a first load in a browser of its own. A second page in the same browser shares its GPU process
  // and caches with the first: emissiveStressScene's read 174 000 to 231 000 pixels off an identical first page (max
  // delta 183), while first loads in separate browsers were byte-identical.
  const a = await withBrowser(opts, (browser) => capture(browser, rootA, opts, opts.queryA));
  const { b, diff, atMask, drawn } = await withBrowser(opts, async (browser) => {
    const side = await capture(browser, rootB, opts, opts.queryB);
    const page = await browser.newPage();
    try {
      const atMask = opts.toleranceAt === 'unshaded' && !a.unshaded?.error ? await diffPngsAtMask(page, a.png, side.png, a.unshaded) : null;
      // --min-drawn: each picture's pixels off its commonest colour.
      const drawn = opts.minDrawn > 0 ? [await analyzePng(page, a.png), await analyzePng(page, side.png)].map((p) => p.offCommonest) : null;
      return { b: side, diff: await diffPngs(page, a.png, side.png), atMask, drawn };
    } finally {
      await page.close();
    }
  });
  if (opts.save) {
    fs.mkdirSync(opts.save, { recursive: true });
    fs.writeFileSync(path.join(opts.save, 'a.png'), a.png);
    fs.writeFileSync(path.join(opts.save, 'b.png'), b.png);
    for (const [side, read] of [['a', a.targets], ['b', b.targets]]) {
      for (const [name, t] of Object.entries(read && !read.error ? read : {})) {
        const file = `${name.replace(/[^\w-]/g, '_')}-${t.w}x${t.h}-${side}.rgba`;
        if (t && !t.error) fs.writeFileSync(path.join(opts.save, file), Buffer.from(t.b64, 'base64'));
      }
    }
  }
  const errors = [...a.errors, ...b.errors];
  if (drawn) {
    drawn.forEach((n, i) => {
      if (n < opts.minDrawn) errors.push(`side ${'ab'[i]}'s picture is black or empty (${n} pixels off its commonest colour, under ${opts.minDrawn})`);
    });
  }
  const targets = opts.targets.length ? diffTargets(a.targets, b.targets) : [];
  for (const row of targets) if (row.error) errors.push(`target ${row.name}: ${row.error}`);
  if (opts.toleranceAt === 'unshaded') {
    if (a.unshaded?.error) errors.push(`unshaded target: ${a.unshaded.error}`);
    else if (atMask?.error) errors.push(`unshaded mask: ${atMask.error}`);
  }
  // --tolerance-at: within the tolerance inside the mask, byte for byte outside it.
  const pictureSame = atMask && !atMask.error
    ? atMask.outside.differing === 0 && atMask.inside.maxDelta <= opts.tolerance
    : diff.maxDelta <= opts.tolerance;
  const same = pictureSame && targets.every((row) => row.error || row.maxDelta <= opts.tolerance);
  const ok = errors.length === 0 && same !== opts.expectDiff;
  const targetsText = targets
    .filter((row) => !row.error)
    .map((row) => `; ${row.name}: ${row.differing} of ${row.texels} texels differ ` +
      `(${row.written} written on side A), max delta ${row.maxDelta}` +
      (row.box ? ` in [${row.box.join(', ')}] (by channel ${row.channelMax.join('/')})` : ''))
    .join('');
  const maskText = atMask && !atMask.error
    ? `; at the unshaded pixels (${atMask.maskPixels}): ${atMask.inside.differing} differ, max delta ${atMask.inside.maxDelta}; ` +
      `elsewhere ${atMask.outside.differing} differ, max delta ${atMask.outside.maxDelta}`
    : '';
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${opts.sceneExport} [${opts.query.join(' ')}] a[${opts.queryA.join(' ')}] b[${opts.queryB.join(' ')}]: ` +
      `${diff.differing} of ${diff.pixels} pixels differ, max delta ${diff.maxDelta}${maskText}${targetsText}` +
      (drawn ? `; drawn pixels ${drawn.join(' and ')}` : '') +
      (errors.length ? `; errors: ${errors.slice(0, 3).join(' | ')}` : ''),
  );
  process.exitCode = ok ? 0 : 1;
}

await main();

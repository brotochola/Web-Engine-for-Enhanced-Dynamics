// lpcCrowdScene ?baked=1: bakes the atlases the crowd's measurements use, so a run times the frame, not the packing
// (38 characters are about 64 000 piece rectangles: 78 s of MaxRects in the atlas worker at every boot).
//   node tests/bench/stressScenes/lpcCrowd/bakeCrowdAtlases.mjs [--sets 1,7,20,38,38a16384]
// A set is V (the ?variety=) or V + 'a' + side (V with ?atlas=side). Each is baked as the scene packs it (the atlas
// worker, atlasCache off) with the scene's own config, from the scene's own ?variety=/?atlas= (the bake page gets them as
// its query). Where they go (the scene reads the same names):
//   V = 1 (rati alone)  tests/fixtures/lpc/baked/v1/        in git: rati.lpc is
//   the others          tests/fixtures/lpc/crowd/baked/v<V>[-a<side>]/   out of git, beside the downloaded characters
// Why not `npm run bake:atlas`: it bakes the scene's textures, spritesheets and Adobe assets, not its LpcCharacters (the
// .lpc pieces' sheets), and its bake page has no query for the scene's ?variety=.
// A bake is a browser run: it holds tests/results/SITTING.lock (so no sitting runs beside it) and removes it at the end.
// The page posts the atlas's JSON and PNG to the bake's server (BAKE_JSON, BAKE_PNG), which writes them: returned
// through page.evaluate, an atlas of about 115 000 frames (?variety=70) took the page down while Playwright copied it.
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../../../helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const SCENE = '/tests/bench/stressScenes/lpcCrowdScene.js';
const SCENE_EXPORT = 'LpcCrowdScene';
const DEFAULT_SETS = ['1', '7', '20', '38', '38a16384'];
const LOCK = path.join(repoRoot, 'tests/results/SITTING.lock');
const BAKE_JSON = '/__bake/bigAtlas.json';
const BAKE_PNG = '/__bake/bigAtlas.png';

/** @param {string} set '38' or '38a16384' */
function parseSet(set) {
  const m = /^(\d+)(?:a(\d+))?$/.exec(set);
  if (!m) throw new Error(`a set is V or VaSIDE (38, 38a16384), not "${set}"`);
  const variety = Number(m[1]);
  const atlas = m[2] ? Number(m[2]) : 0;
  const name = `v${variety}${atlas ? `-a${atlas}` : ''}`;
  const dir = variety === 1 && atlas === 0 ? 'tests/fixtures/lpc/baked/v1' : `tests/fixtures/lpc/crowd/baked/${name}`;
  const query = new URLSearchParams({ variety: String(variety), ...(atlas ? { atlas: String(atlas) } : {}) });
  return { set, variety, atlas, dir, query: query.toString() };
}

/** What bakeBigAtlas.mjs does for a scene's textures and spritesheets, with the scene's LpcCharacters added. */
async function bakeInPage(page, { sceneModule, sceneExport, jsonRoute, pngRoute }) {
  return page.evaluate(async ({ sceneModule, sceneExport, jsonRoute, pngRoute }) => {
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
    const assetsConfig = scene.config.assets || {};
    const prepared = await scene.prepareAdobeAnimateAssets(assets.AdobeAnimateAnimations || {}, assets.LpcCharacters || {});
    const assetsToLoad = { ...(assets.textures || {}), spritesheets: { ...(assets.spritesheets || {}), ...prepared.spritesheetConfigs } };
    const packOptions = {
      maxAtlasWidth: assetsConfig.maxAtlasWidth ?? 4096,
      maxAtlasHeight: assetsConfig.maxAtlasHeight ?? 4096,
      atlasPadding: assetsConfig.atlasPadding ?? 2,
      trimImages: assetsConfig.trimImages ?? true,
      trimAlphaThreshold: assetsConfig.trimAlphaThreshold ?? 0,
      heuristic: 'best-short-side',
      twinFormat: assetsConfig.twinFormat ?? 'auto',
    };
    const worker = await startAssetWorker('atlasWorker');
    if (!worker) throw new Error('no atlas worker here');
    const started = performance.now();
    const atlas = await loadPackedAtlas(assetsToLoad, {
      options: { ...packOptions, atlasCache: false },
      camera: scene.config?.camera ?? null,
      unshadedGlows: unshadedGlowsOf(scene.config?.lighting),
      decals: false,
      worker,
      withMapsTexels: true,
    });
    const packMs = performance.now() - started;
    worker.close();
    if (!atlas.json?.meta?.proxySheets) throw new Error('the pack wrote no meta.proxySheets');
    if (atlas.mapsTexels) throw new Error('the crowd has no maps page (a bake of one is bakeBigAtlas.mjs)');
    const post = async (route, body) => {
      const r = await fetch(route, { method: 'POST', body });
      if (!r.ok) throw new Error(`the bake's server answered ${r.status} for ${route}`);
    };
    // DX-ONEPATH step 5: a PNG a page, as bakeBigAtlas.mjs names them (meta.pages[i].image).
    const pageFile = (i) => (i === 0 ? 'bigAtlas.png' : `bigAtlas-${i}.png`);
    atlas.json.meta.pages = atlas.json.meta.pages.map((p, i) => ({ ...p, image: pageFile(i) }));
    for (let i = 0; i < atlas.imageBitmaps.length; i++) {
      const bitmap = atlas.imageBitmaps[i];
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
      // The pixels are in the PNG now: an 8192 page holds 256 MB twice (the bitmap and the canvas).
      bitmap.close();
      canvas.width = 0;
      canvas.height = 0;
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      await post(pngRoute, JSON.stringify({ file: pageFile(i), dataUrl }));
    }
    await post(jsonRoute, JSON.stringify(atlas.json));
    const size = atlas.json.meta.size;
    return {
      size, packMs, pages: atlas.json.meta.pages.length,
      proxyCount: Object.keys(atlas.json.meta.proxySheets).length,
      frameCount: Object.keys(atlas.json.frames).length,
    };
  }, { sceneModule, sceneExport, jsonRoute, pngRoute });
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--sets');
  const sets = (at >= 0 && args[at + 1] ? args[at + 1].split(',') : DEFAULT_SETS).map(parseSet);

  const existing = await fs.stat(LOCK).catch(() => null);
  if (existing) throw new Error(`${path.relative(repoRoot, LOCK)} exists: another run holds the machine`);
  await fs.mkdir(path.dirname(LOCK), { recursive: true });
  await fs.writeFile(LOCK, `lpcCrowd atlas bakes, ${new Date().toISOString()}\n`);
  // The set being baked: where the page's posts go.
  let outDir = null;
  const server = await createStaticBenchmarkServer(repoRoot, 0, {
    routes: {
      [BAKE_JSON]: (body) => fs.writeFile(path.join(outDir, 'bigAtlas.json'), body),
      [BAKE_PNG]: (body) => {
        const { file, dataUrl } = JSON.parse(body);
        if (!/^bigAtlas(-\d+)?\.png$/.test(file)) throw new Error(`a page's file is bigAtlas[-n].png, not ${file}`);
        return fs.writeFile(path.join(outDir, file), Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
      },
    },
  });
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--mute-audio'] }).catch(() =>
      chromium.launch({ headless: true, args: ['--mute-audio'] }));
    for (const s of sets) {
      const page = await browser.newPage();
      page.setDefaultTimeout(0);
      page.on('pageerror', (error) => console.error('[bake pageerror]', error));
      page.on('console', (msg) => {
        if (msg.type() === 'error') console.error('[bake console]', msg.text());
      });
      await page.goto(`http://127.0.0.1:${server.port}/scripts/bakeBigAtlas.html?${s.query}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.body.dataset.bakeReady === 'true', undefined, { timeout: 30000 });
      const wall = Date.now();
      outDir = path.resolve(repoRoot, s.dir);
      await fs.mkdir(outDir, { recursive: true });
      const result = await bakeInPage(page, { sceneModule: SCENE, sceneExport: SCENE_EXPORT, jsonRoute: BAKE_JSON, pngRoute: BAKE_PNG });
      console.log(
        `${s.set}: ${s.dir}  ${result.size.w}x${result.size.h}${result.pages > 1 ? ` (${result.pages} pages)` : ''}, ${result.frameCount} frames, ${result.proxyCount} proxy sheets, ` +
        `packed in ${(result.packMs / 1000).toFixed(1)} s (${((Date.now() - wall) / 1000).toFixed(1)} s with the PNG)`,
      );
      await page.close();
    }
  } finally {
    await browser?.close();
    rmSync(LOCK, { force: true });
    await server.close();
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    rmSync(LOCK, { force: true });
    process.exit(1);
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

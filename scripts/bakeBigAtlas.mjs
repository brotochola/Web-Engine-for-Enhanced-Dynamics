/**
 * Bake a scene's textures/spritesheets into bigAtlas.png + bigAtlas.json
 * (proxySheets + individualTextures live in json.meta; each frame's base and footprint in its frame).
 * DX-ONEPATH step 5: an atlas of several pages writes its first as bigAtlas.png and each other as bigAtlas-<page>.png
 * beside it, json.meta.pages naming each page's file (image) and size; a frame on a page past the first says so (page).
 * DX-MAPS: when a sheet has height or normal maps, the atlas's twin page goes beside it as bigAtlas_maps.png, its texels
 * as they are (an RGBA PNG written here, not through a canvas), and json.meta.mapsImage names it for the loader.
 * bigAtlas.sources.json beside them: every file the scene's assets name (.lpc characters too), with its SHA-256, so a test
 * can tell a bake older than its sources.
 *
 * Usage:
 *   node scripts/bakeBigAtlas.mjs \
 *     --scene /demos/predatorScene/predatorScene.js \
 *     --export PredatorScene \
 *     --out demos/img/baked/PredatorScene \
 *     [--via page|worker]
 *
 * --via: where the atlas is packed. 'page' (default): SpriteSheetRegistry.createBigAtlas on the page's thread. 'worker'
 * (SST-5): in the atlas worker, as a scene packs it (src/core/atlas/packedAtlas.js, the atlas cache off), its bitmap drawn
 * into a canvas here for the PNG: two bakes of one scene, one each way, give the same files when the worker packs the
 * page's atlas (its sources decoded with createImageBitmap there, <img> here).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../tests/helpers/createStaticBenchmarkServer.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
/** The twin page's file, beside bigAtlas.png. */
const MAPS_FILE = 'bigAtlas_maps.png';
/** The files the bake read and their SHA-256s, beside bigAtlas.json. */
const SOURCES_FILE = 'bigAtlas.sources.json';

function parseArgs(argv) {
  const parsed = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      i++;
    }
  }
  return parsed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sceneModule = args.scene || '/demos/predatorScene/predatorScene.js';
  const sceneExport = args.export || args['scene-export'] || 'PredatorScene';
  const outRel = args.out || 'demos/img/baked/PredatorScene';
  const via = args.via || 'page';
  if (via !== 'page' && via !== 'worker') throw new Error(`--via is page or worker, not ${via}`);
  const outDir = path.resolve(repoRoot, outRel);
  const headed = Boolean(args.headed);

  const server = await createStaticBenchmarkServer(repoRoot);
  const pageUrl = `http://127.0.0.1:${server.port}/scripts/bakeBigAtlas.html`;

  const browser = await chromium.launch({
    headless: !headed,
    channel: 'chrome',
  }).catch(async () =>
    chromium.launch({
      headless: !headed,
    })
  );

  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => console.error('[bake pageerror]', error));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[bake console]', msg.text());
    });

    await page.goto(pageUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.body.dataset.bakeReady === 'true', undefined, {
      timeout: 30000,
    });

    const result = await page.evaluate(
      async ({ sceneModule, sceneExport, via }) => {
        const [{ SpriteSheetRegistry }, sceneExports, { unshadedGlowsOf }, { loadPackedAtlas }, { startAssetWorker }] = await Promise.all([
          import('/src/index.js'),
          import(sceneModule),
          import('/src/util/configDefaults.js'),
          import('/src/core/atlas/packedAtlas.js'),
          import('/src/core/assetWorkerClient.js'),
        ]);
        const SceneClass = sceneExports[sceneExport];
        if (!SceneClass) {
          throw new Error(`Scene export "${sceneExport}" not found in ${sceneModule}`);
        }

        const assets = { ...(SceneClass.assets || {}) };
        // Always bake from source textures/spritesheets, never from a prior bake.
        delete assets.bigAtlas;

        const textures = assets.textures || {};
        const sceneSpritesheets = assets.spritesheets || {};
        const adobeConfigs = assets.AdobeAnimateAnimations || {};
        const lpcConfigs = assets.LpcCharacters || {};

        const fakeGame = { canvas: document.createElement('canvas') };
        const scene = new SceneClass(fakeGame);
        const assetsConfig = scene.config.assets || {};

        // The .lpc characters' sheets too, in the order the scene's own load packs them (N-524).
        const preparedAdobe = await scene.prepareAdobeAnimateAssets(adobeConfigs, lpcConfigs);
        const spritesheets = {
          ...sceneSpritesheets,
          ...preparedAdobe.spritesheetConfigs,
        };
        const assetsToLoad = {
          ...textures,
          spritesheets,
        };

        const packOptions = {
          maxAtlasWidth: assetsConfig.maxAtlasWidth ?? 4096,
          maxAtlasHeight: assetsConfig.maxAtlasHeight ?? 4096,
          atlasPadding: assetsConfig.atlasPadding ?? 2,
          trimImages: assetsConfig.trimImages ?? true,
          trimAlphaThreshold: assetsConfig.trimAlphaThreshold ?? 0,
        };
        // DX-MAPCAMERA: a sheet drawn for another camera has its heights scaled to the scene's.
        const camera = scene.config?.camera ?? null;
        // DX-GLOWRADIUS: halos that join the entities are unshaded.
        const unshadedGlows = unshadedGlowsOf(scene.config?.lighting);
        let packed;
        if (via === 'worker') {
          // SST-5: packed in the atlas worker; the bake's PNG from its bitmap, drawn into a canvas as the page's was.
          const worker = await startAssetWorker('atlasWorker');
          if (!worker) throw new Error('--via worker: no atlas worker here');
          const atlas = await loadPackedAtlas(assetsToLoad, {
            options: { ...packOptions, atlasCache: false }, camera, unshadedGlows, decals: false, worker, withMapsTexels: true,
          });
          worker.close();
          const canvases = atlas.imageBitmaps.map((bitmap) => {
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext('2d').drawImage(bitmap, 0, 0);
            return canvas;
          });
          packed = { json: atlas.json, canvases, mapsTexels: atlas.mapsTexels };
        } else {
          packed = await SpriteSheetRegistry.createBigAtlas(assetsToLoad, {
            ...packOptions,
            // DX-MAPS: the twin page's texels as they are; its canvas would premultiply them.
            keepMapsTexels: true,
            camera,
            unshadedGlows,
          });
        }

        if (!packed.json?.meta?.proxySheets) {
          throw new Error('createBigAtlas did not write meta.proxySheets');
        }

        /** Straight RGBA as a PNG data URL (8-bit RGBA, each row's filter the one that sums smallest), no canvas. */
        async function encodeRgbaPng(width, height, rgba) {
          const crcTable = new Uint32Array(256);
          for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c >>> 0;
          }
          const crc32 = (bytes) => {
            let c = 0xffffffff;
            for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
            return (c ^ 0xffffffff) >>> 0;
          };
          const chunk = (type, data) => {
            const out = new Uint8Array(12 + data.length);
            const view = new DataView(out.buffer);
            view.setUint32(0, data.length);
            for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
            out.set(data, 8);
            view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
            return out;
          };
          const paeth = (a, b, c) => {
            const p = a + b - c;
            const pa = Math.abs(p - a);
            const pb = Math.abs(p - b);
            const pc = Math.abs(p - c);
            return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          };
          const stride = width * 4;
          const raw = new Uint8Array((stride + 1) * height);
          const cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
          for (let y = 0; y < height; y++) {
            const row = y * stride;
            let best = 0;
            let bestSum = Infinity;
            for (let f = 0; f < 5; f++) {
              const out = cand[f];
              let sum = 0;
              for (let x = 0; x < stride; x++) {
                const v = rgba[row + x];
                const a = x >= 4 ? rgba[row + x - 4] : 0;
                const b = y > 0 ? rgba[row - stride + x] : 0;
                const c = x >= 4 && y > 0 ? rgba[row - stride + x - 4] : 0;
                const p = (f === 0 ? v : f === 1 ? v - a : f === 2 ? v - b : f === 3 ? v - ((a + b) >> 1) : v - paeth(a, b, c)) & 0xff;
                out[x] = p;
                sum += p < 128 ? p : 256 - p;
              }
              if (sum < bestSum) {
                bestSum = sum;
                best = f;
              }
            }
            raw[y * (stride + 1)] = best;
            raw.set(cand[best], y * (stride + 1) + 1);
          }
          const idat = new Uint8Array(
            await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()
          );
          const ihdr = new Uint8Array(13);
          const head = new DataView(ihdr.buffer);
          head.setUint32(0, width);
          head.setUint32(4, height);
          ihdr[8] = 8; // bit depth
          ihdr[9] = 6; // RGBA
          const blob = new Blob(
            [
              new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
              chunk('IHDR', ihdr),
              chunk('IDAT', idat),
              chunk('IEND', new Uint8Array(0)),
            ],
            { type: 'image/png' }
          );
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
        }

        const size = packed.json.meta.size;
        // E-496: the twin page has its own size (meta.mapsSize; each frame's window is in its json frame's `maps`).
        const mapsSize = packed.json.meta.mapsSize ?? size;
        // The files baked from: every root path the scene's assets name.
        const sourceUrls = new Set();
        const collectUrls = (value) => {
          if (typeof value === 'string') {
            if (value.startsWith('/')) sourceUrls.add(value);
          } else if (value && typeof value === 'object') {
            for (const v of Object.values(value)) collectUrls(v);
          }
        };
        collectUrls(assets);
        return {
          sourceUrls: [...sourceUrls].sort(),
          json: packed.json,
          pngDataUrls: packed.canvases.map((canvas) => canvas.toDataURL('image/png')),
          mapsPngDataUrl: packed.mapsTexels ? await encodeRgbaPng(mapsSize.w, mapsSize.h, packed.mapsTexels) : null,
          size,
          proxyCount: Object.keys(packed.json.meta.proxySheets).length,
          frameCount: Object.keys(packed.json.frames).length,
        };
      },
      { sceneModule, sceneExport, via }
    );

    await fs.mkdir(outDir, { recursive: true });
    const jsonPath = path.join(outDir, 'bigAtlas.json');
    const mapsPath = path.join(outDir, MAPS_FILE);
    const pngBytes = (dataUrl) => Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');

    // DX-MAPS: the loader finds the twin page by this name, beside bigAtlas.png (Scene._loadBakedMapsPage).
    if (result.mapsPngDataUrl) result.json.meta.mapsImage = MAPS_FILE;
    // DX-ONEPATH step 5: each page's file, named in meta.pages (bakedAtlas.js bakedPageUrls).
    const pageFile = (i) => (i === 0 ? 'bigAtlas.png' : `bigAtlas-${i}.png`);
    result.json.meta.pages = result.json.meta.pages.map((p, i) => ({ ...p, image: pageFile(i) }));
    await fs.writeFile(jsonPath, JSON.stringify(result.json));
    for (let i = 0; i < result.pngDataUrls.length; i++) await fs.writeFile(path.join(outDir, pageFile(i)), pngBytes(result.pngDataUrls[i]));
    // Pages left by an earlier bake with more of them: no JSON names them now.
    for (const name of await fs.readdir(outDir)) {
      const m = /^bigAtlas-(\d+)\.png$/.exec(name);
      if (m && Number(m[1]) >= result.pngDataUrls.length) await fs.rm(path.join(outDir, name), { force: true });
    }
    if (result.mapsPngDataUrl) await fs.writeFile(mapsPath, pngBytes(result.mapsPngDataUrl));
    // A page left by an earlier bake of a scene that had maps then: no JSON names it now.
    else await fs.rm(mapsPath, { force: true });
    // Each file baked from, with its SHA-256: a test can tell a bake older than its sources (demos/tests/lpcCrowdDemo.test.js).
    const sources = {};
    for (const url of result.sourceUrls) {
      const bytes = await fs.readFile(path.join(repoRoot, url.split(/[?#]/, 1)[0]));
      sources[url] = createHash('sha256').update(bytes).digest('hex');
    }
    await fs.writeFile(path.join(outDir, SOURCES_FILE), `${JSON.stringify(sources, null, 2)}\n`);

    console.log(
      `Baked bigAtlas (packed on the ${via === 'worker' ? 'atlas worker' : 'page'}) → ${outRel}\n` +
        `  ${result.size.w}x${result.size.h}${result.pngDataUrls.length > 1 ? ` (${result.pngDataUrls.length} pages)` : ''}, ${result.frameCount} frames, ` +
        `${result.proxyCount} proxy sheets` +
        (result.mapsPngDataUrl ? `, maps page ${MAPS_FILE}` : '')
    );
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

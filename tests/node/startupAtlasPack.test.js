// SST-5 steps 1-2: the packed atlas built in the atlas worker (src/workers/atlasWorker.js 'pack') is the atlas the page
// packed on its own thread (SpriteSheetRegistry.createBigAtlas): the same tables, the same pixels, the same twin page and
// the same decal textures; the page's loader gets it through the worker, on its own thread, or when the worker fails.
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { atlasComposeList, drawComposeList, placeAtlasPages } from '../../src/core/atlas/atlasBuild.js';
import { atlasJsonOf } from '../../src/core/atlas/atlasJson.js';
import { atlasSourcesOf, withSourceUrls } from '../../src/core/atlas/atlasSources.js';
import { paintMapsPage } from '../../src/core/atlas/twinPage.js';
import { drawBuiltinTextures } from '../../src/core/atlas/atlasBuiltins.js';
import { loadPackedAtlas } from '../../src/core/atlas/packedAtlas.js';
import { AssetWorker } from '../../src/core/assetWorkerClient.js';
import { runAtlasJob } from '../../src/workers/atlasWorker.js';
import {
  MemCanvas, blobImage, decalHashes, extractDecalTexturesReference, fakeWorker, hashBytes, hashPixels, packScene, rng,
  withFetch, withMemCanvas,
} from './startupAtlasFixtures.mjs';

const OPTIONS = { maxAtlasWidth: 512, maxAtlasHeight: 512, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0 };

/** The page's pack (createBigAtlas, on this thread) and its decal textures as the page read them before SST-5. */
async function pagePack(assets, { unshadedGlows }) {
  const packed = await SpriteSheetRegistry.createBigAtlas(assets, { ...OPTIONS, keepMapsTexels: true, unshadedGlows, camera: null });
  return { packed, decals: extractDecalTexturesReference(packed.canvases, atlasJsonOf(packed.atlas)) };
}

test('the worker\'s pack job: the page\'s tables, pixels, twin page and decal textures', async () => {
  for (const seed of [1, 2, 3]) {
    for (const unshadedGlows of [false, true]) {
      const { files, assets, sources } = packScene(seed);
      await withMemCanvas(() => withFetch(files, async () => {
        const { packed, decals } = await pagePack(assets, { unshadedGlows });
        const builtins = drawBuiltinTextures({ unshadedGlows });
        const bitmaps = await Promise.all(builtins.map((b) => createImageBitmap(b.canvas)));
        const { message, transfer } = await runAtlasJob({
          id: 3,
          job: 'pack',
          sources,
          options: { ...OPTIONS, keepMapsTexels: true, mapsCanvas: false, sceneHeightScaleY: NaN, decals: true },
          builtins: builtins.map((b, i) => ({ name: b.name, image: bitmaps[i], unshaded: b.unshaded })),
        });
        assert.equal(message.ok, true, message.error?.message);
        const got = message.result;
        assert.deepEqual(got.atlas, packed.atlas.data, `seed ${seed}: the tables`);
        assert.ok(packed.atlas.mapsSize, 'the scene has a twin page');
        assert.equal(got.imageBitmaps.length, 1, `seed ${seed}: one page`);
        assert.equal(hashBytes(got.imageBitmaps[0].data), hashBytes(packed.canvases[0].transferToImageBitmap().data), `seed ${seed}: the pixels`);
        assert.equal(hashBytes(got.mapsBitmap.data), hashBytes(packed.mapsTexels), `seed ${seed}: the twin page's texels`);
        assert.deepEqual(decalHashes(got.decals), decalHashes(decals), `seed ${seed}: the decal textures`);
        assert.ok(transfer.includes(got.imageBitmaps[0]) && transfer.includes(got.mapsBitmap));
        const names = message.marks.filter((_, i) => i % 2 === 0);
        for (const m of ['atlas sources', 'atlas pack', 'atlas draw', 'atlas maps', 'atlas built', 'atlas worker bitmaps']) {
          assert.ok(names.includes(m), `the worker marks ${m}`);
        }
      }));
    }
  }
});

test('loadPackedAtlas: the same atlas through the worker, on the page, and when the worker fails', async () => {
  const { files, sources } = packScene(7);
  const config = { assets: OPTIONS, camera: null, particle: { decals: true } };
  const results = [];
  for (const kind of ['worker', 'page', 'broken']) {
    await withMemCanvas(() => withFetch(files, async () => {
      const raw = kind === 'page' ? null : fakeWorker({ loads: kind === 'worker' });
      const worker = raw ? new AssetWorker(raw) : null;
      const loaded = await loadPackedAtlas(sources, config, { worker, onCharacters: () => {} });
      worker?.close();
      results.push({
        tables: loaded.atlas.data,
        pixels: hashBytes(loaded.imageBitmaps[0].data),
        maps: hashBytes(loaded.mapsBitmap.data),
        decals: decalHashes(loaded.decals),
      });
      const shown = await loaded.inspect();
      assert.equal(shown[0].width, loaded.atlas.size.w, `${kind}: the inspector packs it again on demand`);
    }));
  }
  assert.deepEqual(results[0].tables.individualTextures, ['rock', 'bg'], 'the individual textures, in their declared order');
  assert.deepEqual(results[1], results[0]);
  assert.deepEqual(results[2], results[0]);
});

test('DX-ONEPATH step 5: an atlas past its largest page packs several, each frame on its page with the pixels one page gives it', async () => {
  const { files, assets, sources } = packScene(5);
  // The built-in gradients are 200 px across: pages of 256 hold one or two each, so the atlas takes several.
  const small = { ...OPTIONS, maxAtlasWidth: 256, maxAtlasHeight: 256 };
  const big = { ...OPTIONS, maxAtlasWidth: 1024, maxAtlasHeight: 1024 };
  await withMemCanvas(() => withFetch(files, async () => {
    const pack = (options) => SpriteSheetRegistry.createBigAtlas(assets, { ...options, keepMapsTexels: true, unshadedGlows: false, camera: null });
    const one = await pack(big);
    const paged = await pack(small);
    assert.equal(one.json.meta.pages.length, 1, 'one page while the atlas fits it');
    assert.equal(one.canvases.length, 1);
    const pages = paged.json.meta.pages;
    assert.ok(pages.length > 1, `several pages (${pages.length})`);
    assert.equal(paged.canvases.length, pages.length, 'a canvas a page');
    let size = { w: 0, h: 0 };
    for (let p = 0; p < pages.length; p++) {
      assert.ok(pages[p].w <= 256 && pages[p].h <= 256, `page ${p} within the largest page`);
      assert.equal(paged.canvases[p].width, pages[p].w);
      assert.equal(paged.canvases[p].height, pages[p].h);
      size = { w: Math.max(size.w, pages[p].w), h: Math.max(size.h, pages[p].h) };
    }
    assert.deepEqual(paged.json.meta.size, size, 'the array as large as its largest page');
    assert.deepEqual(Object.keys(paged.json.frames), Object.keys(one.json.frames), 'the same frames');
    assert.deepEqual(paged.json.animations, one.json.animations, 'the same animations');
    const used = new Set();
    const rects = pages.map(() => []);
    for (const [name, f] of Object.entries(paged.json.frames)) {
      const page = f.page ?? 0;
      assert.ok(f.page === undefined || f.page > 0, `${name}: page 0 is left out of its frame`);
      assert.ok(page < pages.length, `${name}: on a page there is`);
      const r = f.frame;
      assert.ok(r.x + r.w <= pages[page].w && r.y + r.h <= pages[page].h, `${name}: within its page`);
      // Frames that share a picture share its rectangle (DX-ATLASDEDUP); no two others overlap on a page.
      const key = `${page}:${r.x},${r.y},${r.w},${r.h}`;
      if (!used.has(key)) {
        for (const o of rects[page]) {
          assert.ok(r.x + r.w <= o.x || o.x + o.w <= r.x || r.y + r.h <= o.y || o.y + o.h <= r.y, `${name}: overlaps another frame on page ${page}`);
        }
        rects[page].push(r);
        used.add(key);
      }
      used.add(page);
      const o = one.json.frames[name];
      const { frame: _a, page: _b, ...rest } = f;
      const { frame: _c, ...oneRest } = o;
      assert.deepEqual(rest, oneRest, `${name}: the same frame data but its place`);
      assert.equal(r.w, o.frame.w);
      assert.equal(r.h, o.frame.h);
      const got = paged.canvases[page].getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
      const want = one.canvases[0].getContext('2d').getImageData(o.frame.x, o.frame.y, o.frame.w, o.frame.h).data;
      assert.equal(hashBytes(got), hashBytes(want), `${name}: the same pixels`);
    }
    for (let p = 0; p < pages.length; p++) assert.ok(used.has(p), `page ${p} holds a frame`);

    // The worker's pack: a picture a page, the pixels the page's pack drew.
    const builtins = drawBuiltinTextures({ unshadedGlows: false });
    const bitmaps = await Promise.all(builtins.map((b) => createImageBitmap(b.canvas)));
    const { message } = await runAtlasJob({
      id: 4,
      job: 'pack',
      sources,
      options: { ...small, keepMapsTexels: true, mapsCanvas: false, sceneHeightScaleY: NaN, decals: true },
      builtins: builtins.map((b, i) => ({ name: b.name, image: bitmaps[i], unshaded: b.unshaded })),
    });
    assert.equal(message.ok, true, message.error?.message);
    assert.deepEqual(message.result.atlas, paged.atlas.data, 'the worker\'s tables');
    assert.equal(message.result.imageBitmaps.length, pages.length, 'the worker\'s pages');
    for (let p = 0; p < pages.length; p++) {
      assert.equal(hashBytes(message.result.imageBitmaps[p].data), hashBytes(paged.canvases[p].transferToImageBitmap().data), `page ${p}'s pixels`);
    }
    // Decal textures read each frame on its page.
    const decals = extractDecalTexturesReference(one.canvases, atlasJsonOf(one.atlas));
    assert.deepEqual(decalHashes(message.result.decals), decalHashes(decals), 'the decal textures one page gives');
  }));
});

test('DX-ONEPATH step 5: a picture larger than a page is an error, not a page of its own size', () => {
  const image = (w, h) => ({ width: w, height: h });
  const placed = placeAtlasPages([{ ...image(40, 40) }, { ...image(40, 40) }, { ...image(40, 40) }], 64, 64, 0);
  assert.equal(placed.pages.length, 3, 'one 40 px picture a 64 px page');
  assert.throws(() => placeAtlasPages([{ ...image(80, 10) }], 64, 64, 0), /cannot hold/);
});

test('the compose list draws the atlas the old loop drew', () => {
  const r = rng(3);
  const sheet = blobImage(r, 40, 30, 20);
  const image = blobImage(r, 10, 6, 3);
  const frames = [
    { sourceImg: sheet, sourceRect: { x: 3, y: 2, w: 10, h: 7 }, rect: { x: 0, y: 0, width: 10, height: 7 } },
    { sourceImg: sheet, sourceRect: { x: 20, y: 10, w: 15, h: 12 }, rect: { x: 12, y: 0, width: 15, height: 12 } },
    { sourceImg: image, sourceRect: null, rect: { x: 0, y: 14, width: 10, height: 6 } },
    { sourceImg: image, sourceRect: null },
  ];
  const old = new MemCanvas(40, 30);
  const octx = old.getContext('2d');
  for (const d of frames) {
    if (!d.rect) continue;
    if (d.sourceRect) octx.drawImage(d.sourceImg, d.sourceRect.x, d.sourceRect.y, d.sourceRect.w, d.sourceRect.h, d.rect.x, d.rect.y, d.rect.width, d.rect.height);
    else octx.drawImage(d.sourceImg, d.rect.x, d.rect.y, d.rect.width, d.rect.height);
  }
  const list = atlasComposeList(frames, 40, 30);
  assert.equal(list.sources.length, 2, 'each source once');
  assert.equal(list.draws.length, 3 * 7, 'a draw a placed frame');
  const neu = new MemCanvas(40, 30);
  drawComposeList(neu.getContext('2d'), list);
  assert.equal(hashPixels(neu), hashPixels(old));
});

test('the twin page without its canvas: the same texels', () => {
  const r = rng(11);
  const heights = blobImage(r, 8, 4, 4);
  const sheet = blobImage(r, 8, 4, 4);
  for (let p = 0; p < 32; p++) sheet.data[p * 4 + 3] = 255;
  const frame = () => [{
    sourceImg: sheet, sourceRect: { x: 0, y: 0, w: 8, h: 4 }, frameRect: { x: 0, y: 0, w: 8, h: 4 }, rect: { x: 0, y: 0, width: 8, height: 4 },
    maps: { heightImg: heights, normalImg: null, maxHeight: 0, key: 'k' },
  }];
  return withMemCanvas(() => {
    const withCanvas = paintMapsPage(frame(), 64, 64, true);
    const without = paintMapsPage(frame(), 64, 64, true, false);
    assert.ok(withCanvas.canvas);
    assert.equal(without.canvas, null);
    assert.equal(hashBytes(without.texels), hashBytes(withCanvas.texels));
  });
});

test('withSourceUrls: every file URL of the sources changed, the rest as it is', () => {
  const sources = atlasSourcesOf({
    textures: { rock: 'img/rock.png' },
    spritesheets: {
      hero: { json: 'img/hero.json', png: '/img/hero.png', heightMap: { png: 'img/hero_h.png', maxHeight: 3 }, normalMap: 'img/hero_n.png', reliefMap: 'img/r.png', excludeAnimations: ['x'] },
    },
    LpcCharacters: { baker: { url: 'lpc/baker.lpc', excludedActions: ['jump'] } },
    AdobeAnimateAnimations: { willian: { atlas: 'a/spritemap1.json', animation: 'a/Animation.json', png: 'a/spritemap1.png' } },
  });
  assert.deepEqual(withSourceUrls(sources, (u) => `https://game.test/${u.replace(/^\//, '')}`), {
    textures: { rock: 'https://game.test/img/rock.png' },
    spritesheets: {
      hero: {
        json: 'https://game.test/img/hero.json',
        png: 'https://game.test/img/hero.png',
        heightMap: { png: 'https://game.test/img/hero_h.png', maxHeight: 3 },
        normalMap: 'https://game.test/img/hero_n.png',
        reliefMap: 'https://game.test/img/r.png',
        excludeAnimations: ['x'],
      },
    },
    LpcCharacters: { baker: { url: 'https://game.test/lpc/baker.lpc', excludedActions: ['jump'] } },
    AdobeAnimateAnimations: {
      willian: { atlas: 'https://game.test/a/spritemap1.json', animation: 'https://game.test/a/Animation.json', png: 'https://game.test/a/spritemap1.png' },
    },
  });
});

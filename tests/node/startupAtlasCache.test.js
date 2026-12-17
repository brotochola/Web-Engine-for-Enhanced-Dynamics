// SST-6: the packed atlas kept in Cache Storage by a hash of everything that decides it. The key misses on a changed
// byte of a source, a changed option, a changed built-in mark, a new engine version or engine code; a hit loads the same
// tables, characters, pixels and twin page the pack made; a miss hands the atlas over and writes after, replacing the
// same atlas's older entries; a scene can turn it off.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ATLAS_CACHE_FORMAT, ATLAS_CACHE_NAME, atlasCacheKey, atlasCacheKeyText, atlasCacheSlot, atlasCodeHash,
} from '../../src/core/atlas/atlasCache.js';
import { packAtlas } from '../../src/core/atlas/atlasPackJob.js';
import { atlasSourcesOf, characterFiles, sourceFiles } from '../../src/core/atlas/atlasSources.js';
import { drawBuiltinTextures } from '../../src/core/atlas/atlasBuiltins.js';
import { AssetWorker } from '../../src/core/assetWorkerClient.js';
import { runAtlasJob } from '../../src/workers/atlasWorker.js';
import { lpcFixtureBytes } from '../helpers/lpcFixture.mjs';
import {
  MemCacheStorage, MemCanvas, MemImage, hashBytes, memPng, packScene, randomImage, readBytes, rng, withFetch, withMemCanvas,
} from './startupAtlasFixtures.mjs';

const OPTIONS = { maxAtlasWidth: 512, maxAtlasHeight: 512, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0 };
const packOptions = (extra = {}) => ({ ...OPTIONS, ...extra });

/** The fetch withFetch installed, for the key's hashing (a bundle's key: no code to fetch). */
const keyOf = (sources, { options = packOptions(), builtins = [{ name: '_lightGradient', unshaded: false }], version = '1.0.0' } = {}) =>
  atlasCacheKey({ sources, options, builtins, bundle: true, read: readBytes, version });

test('the key: the same inputs the same key; a changed byte, option, built-in mark or engine version another', async () => {
  const { files, sources } = packScene(1);
  await withFetch(files, async () => {
    const base = await keyOf(sources);
    assert.match(base.key, /^[0-9a-f]{64}$/);
    assert.deepEqual(await keyOf(structuredClone(sources)), base, 'the same inputs');
    assert.notEqual((await keyOf(sources, { version: '1.0.1' })).key, base.key, 'a new engine version');
    assert.notEqual((await keyOf(sources, { options: packOptions({ atlasPadding: 3 }) })).key, base.key, 'a changed option');
    assert.notEqual((await keyOf(sources, { options: packOptions({ sceneHeightScaleY: 0.7 }) })).key, base.key, 'another camera');
    assert.notEqual((await keyOf(sources, { options: packOptions({ lit: true }) })).key, base.key, 'lit: the characters\' normals too');
    assert.notEqual((await keyOf(sources, { builtins: [{ name: '_lightGradient', unshaded: true }] })).key, base.key, 'unshaded glows');
    const sheet = { ...sources.spritesheets.walkerA, excludeAnimations: [] };
    const other = await keyOf({ ...sources, spritesheets: { ...sources.spritesheets, walkerA: sheet } });
    assert.notEqual(other.key, base.key, 'a changed assets entry');
    assert.equal(other.slot, base.slot, 'the same atlas: the same slot');
  });
  // A changed byte of one source.
  const edited = { ...files, '/s/farm.json': files['/s/farm.json'].replace('"x":0', '"x": 0') };
  const keys = await withFetch(edited, () => keyOf(sources));
  const base = await withFetch(files, () => keyOf(sources));
  assert.notEqual(keys.key, base.key, 'a changed byte of the sheet\'s json');
  const repng = { ...files, '/s/rock.png': memPng(randomImage(rng(99), 30, 20)) };
  assert.notEqual((await withFetch(repng, () => keyOf(sources))).key, base.key, 'a changed image');
});

test('the key\'s text: the format, version, code, sources, resolved options and files; the files the sources name', async () => {
  const text = JSON.parse(atlasCacheKeyText({
    sources: { textures: { a: '/a.png' } }, options: {}, builtins: [{ name: '_lightGlow', unshaded: true }], files: [['/a.png', 'ff']], version: '9', code: 'c0de',
  }));
  assert.equal(text.format, ATLAS_CACHE_FORMAT);
  assert.equal(text.version, '9');
  assert.equal(text.code, 'c0de');
  assert.deepEqual(text.options, {
    maxAtlasWidth: 4096, maxAtlasHeight: 4096, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0, shareNormalsWithinAngle: Math.PI / 12,
    sceneHeightScaleY: null, sceneFloorScaleY: null, lit: false, builtins: [['_lightGlow', true]],
  });
  const sources = atlasSourcesOf({
    textures: { b: '/b.png', a: '/a.png' },
    spritesheets: { s: { json: '/s.json', png: '/s.png', heightMap: { png: '/h.png', maxHeight: 2 }, reliefMap: '/r.png' } },
    LpcCharacters: { hero: { url: '/hero.lpc', excludedActions: ['jump'] }, twin: { url: '/hero.lpc' } },
  });
  assert.deepEqual(sourceFiles(sources), ['/a.png', '/b.png', '/h.png', '/hero.lpc', '/r.png', '/s.json', '/s.png'], 'each file once');
  assert.deepEqual(characterFiles(sources), ['/hero.lpc']);
  assert.equal(await atlasCacheSlot(atlasSourcesOf({})), null, 'a scene of no file: no cache');
});

test('a source build\'s key holds its atlas code: a changed module misses', async () => {
  const texts = {};
  const fetchFn = async (url) => new Response(texts[url] ?? `// ${url}`);
  const base = 'http://game.test/src/core/atlas/atlasCache.js';
  const a = await atlasCodeHash(base, fetchFn);
  assert.equal(await atlasCodeHash(base, fetchFn), a);
  texts['http://game.test/src/core/atlas/atlasBuild.js'] = '// changed';
  assert.notEqual(await atlasCodeHash(base, fetchFn), a, 'atlasBuild.js changed');
  assert.equal(await atlasCodeHash('blob:http://game.test/1234', fetchFn), null, 'no module files: none');
});

/** packAtlas with the fakes: the scene's sources, a Cache Storage, a version. `heard`: its piece characters. */
async function run(sources, storage, { version = '1.0.0', enabled = true, extra = {} } = {}) {
  const builtins = drawBuiltinTextures({ unshadedGlows: false }).map((b) => ({ name: b.name, image: b.canvas, unshaded: b.unshaded }));
  let heard = null;
  const packed = await packAtlas({
    sources,
    options: packOptions(extra),
    builtins,
    cache: { enabled, bundle: true },
    cacheEnv: { storage, origin: 'http://game.test' },
    cacheKeyOptions: { version },
  }, (characters) => { heard = characters; });
  return { ...packed, heard };
}

const summary = (r) => ({
  tables: r.atlas.data,
  pixels: r.imageBitmaps.map((b) => hashBytes(toStraight(b))).join(','),
  maps: r.mapsBitmap ? hashBytes(r.mapsBitmap.data) : null,
});

/** A bitmap's pixels as a canvas holding it reads them (what the GPU gets after its premultiply). */
function toStraight(bitmap) {
  const c = new MemCanvas(bitmap.width, bitmap.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
}

test('a miss packs and writes after; a hit is the same atlas; a changed byte misses and replaces the entry', async () => {
  const { files, sources } = packScene(4);
  const storage = new MemCacheStorage();
  await withMemCanvas(() => withFetch(files, async () => {
    const miss = await run(sources, storage);
    assert.equal(miss.result.cache, 'miss');
    assert.ok(miss.background, 'the write runs after the atlas is handed over');
    assert.equal(storage.urls(ATLAS_CACHE_NAME).length, 0, 'nothing written before');
    await miss.background;
    const written = storage.urls(ATLAS_CACHE_NAME);
    assert.deepEqual(written.map((u) => u.split('/').pop()).sort(), ['atlas-0.png', 'atlas.bin', 'maps.rgba']);
    assert.ok(written.every((u) => u.startsWith('http://game.test/__weedjs/atlas-cache/')));

    const hit = await run(sources, storage);
    assert.equal(hit.result.cache, 'hit');
    assert.equal(hit.background, null);
    assert.deepEqual(summary(hit.result), summary(miss.result), 'the same tables, pixels and twin page');

    // Another engine version: a miss, whose entry replaces the old one (the same atlas, the same slot).
    const next = await run(sources, storage, { version: '1.0.1' });
    assert.equal(next.result.cache, 'miss');
    await next.background;
    const now = storage.urls(ATLAS_CACHE_NAME);
    assert.equal(now.length, 3, 'one entry: the old one dropped');
    assert.ok(now.every((u) => !written.includes(u)));
    assert.equal((await run(sources, storage, { version: '1.0.1' })).result.cache, 'hit');
    assert.equal((await run(sources, storage, { version: '1.0.0' })).result.cache, 'miss', 'the old version\'s entry is gone');
  }));
  // A changed byte of a source: a miss.
  const edited = { ...files, '/s/bg.png': memPng(randomImage(rng(5), 12, 9)) };
  await withMemCanvas(() => withFetch(edited, async () => {
    assert.equal((await run(sources, storage)).result.cache, 'miss');
  }));
});

test('E-677: a miss hands its pages over before it encodes the cache\'s PNGs, of the pixels handed over', async () => {
  const { files, sources } = packScene(4);
  const storage = new MemCacheStorage();
  // An earlier test's miss left unawaited encodes its PNGs a task after its hand-over: that task runs first.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await withMemCanvas(() => withFetch(files, async () => {
    const before = MemCanvas.pngsEncoded;
    const miss = await run(sources, storage);
    assert.equal(miss.result.cache, 'miss');
    assert.equal(MemCanvas.pngsEncoded, before, 'no PNG read back before the hand-over');
    await miss.background;
    assert.equal(MemCanvas.pngsEncoded - before, miss.result.imageBitmaps.length, 'a PNG a page, after');
    const hit = await run(sources, storage);
    assert.equal(hit.result.cache, 'hit');
    assert.deepEqual(summary(hit.result).pixels, summary(miss.result).pixels, 'the PNGs hold the pages handed over');
  }));
});

test('the cache off: packed, nothing read or written; a cache that fails: packed', async () => {
  const { files, sources } = packScene(6);
  await withMemCanvas(() => withFetch(files, async () => {
    const storage = new MemCacheStorage();
    const off = await run(sources, storage, { enabled: false });
    assert.equal(off.result.cache, 'off');
    assert.equal(off.background, null);
    assert.equal(storage.opened, 0);
    const broken = { open: async () => { throw new Error('quota'); } };
    const r = await run(sources, broken);
    assert.equal(r.result.cache, 'off', 'packed as if there were no cache');
    assert.deepEqual(summary(r.result), summary(off.result));
  }));
});

test('the worker client: release() stops the worker only after its background write', async () => {
  // A worker that answers a job saying it goes on, and posts backgroundDone when told to.
  let finish = null;
  const raw = {
    onmessage: null,
    onerror: null,
    terminated: false,
    postMessage(msg) {
      setTimeout(() => {
        raw.onmessage({ data: { id: msg.id, ok: true, result: { done: 1 }, marks: ['a', 1], background: true } });
        finish = () => raw.onmessage({ data: { id: msg.id, backgroundDone: true, marks: ['atlas cache written', 2] } });
      }, 0);
    },
    terminate() {
      raw.terminated = true;
    },
  };
  const worker = new AssetWorker(raw);
  assert.deepEqual(await worker.run('pack', {}), { done: 1 });
  assert.deepEqual(worker.takeMarks(), ['a', 1]);
  const late = [];
  worker.release((marks) => late.push(...marks));
  assert.equal(raw.terminated, false, 'still writing');
  finish();
  assert.equal(raw.terminated, true);
  assert.deepEqual(late, ['atlas cache written', 2], 'the background job\'s marks, after the release');
  // With nothing in the background, release stops it at once.
  const idle = new AssetWorker({ postMessage() {}, terminate() { idle.done = true; } });
  idle.release();
  assert.equal(idle.done, true);
});

test('the worker\'s pack job answers, then writes its entry', async () => {
  const { files, sources } = packScene(8);
  await withMemCanvas(() => withFetch(files, async () => {
    const saved = globalThis.caches;
    const savedLocation = globalThis.location;
    const storage = new MemCacheStorage();
    globalThis.caches = storage;
    Object.defineProperty(globalThis, 'location', { value: { origin: 'http://game.test', href: 'http://game.test/src/workers/atlasWorker.js' }, configurable: true });
    try {
      const builtins = drawBuiltinTextures();
      const bitmaps = await Promise.all(builtins.map((b) => createImageBitmap(b.canvas)));
      const out = await runAtlasJob({
        id: 2,
        job: 'pack',
        sources,
        options: packOptions(),
        builtins: builtins.map((b, i) => ({ name: b.name, image: bitmaps[i], unshaded: b.unshaded })),
        cache: { enabled: true, bundle: true },
      });
      assert.equal(out.message.ok, true, out.message.error?.message);
      assert.equal(out.message.result.cache, 'miss');
      assert.equal(out.message.background, true);
      await out.background;
      assert.equal(storage.urls(ATLAS_CACHE_NAME).length, 3);
    } finally {
      if (saved === undefined) delete globalThis.caches;
      else globalThis.caches = saved;
      if (savedLocation === undefined) delete globalThis.location;
      else Object.defineProperty(globalThis, 'location', { value: savedLocation, configurable: true });
    }
  }));
});

test('a hit decodes the slot\'s entry while the key hashes the sources (SST-16); a stale entry is decoded and dropped', async () => {
  const { files, sources } = packScene(7);
  const storage = new MemCacheStorage();
  await withMemCanvas(() => withFetch(files, async () => {
    await (await run(sources, storage)).background;
    const sourceFetch = globalThis.fetch;
    const decode = globalThis.createImageBitmap;
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    let decodes = 0;
    globalThis.fetch = async (url) => {
      await gate;
      return sourceFetch(url);
    };
    globalThis.createImageBitmap = (...args) => {
      decodes++;
      return decode(...args);
    };
    try {
      const hit = run(sources, storage);
      // Wait for the condition, not a number of turns: a slow VM needs more of them. The gate keeps every source
      // unanswered meanwhile, so a decode seen before release() is one that started before any source answered.
      const deadline = Date.now() + 10_000;
      while (decodes === 0 && Date.now() < deadline) await new Promise((r) => setImmediate(r));
      assert.ok(decodes > 0, 'the entry is being decoded before any source has answered');
      release();
      assert.equal((await hit).result.cache, 'hit');
      // Another version: the slot's entry is decoded too, then its key does not match, so it is dropped and packed.
      const stale = await run(sources, storage, { version: '2.0.0' });
      assert.equal(stale.result.cache, 'miss');
    } finally {
      globalThis.fetch = sourceFetch;
      globalThis.createImageBitmap = decode;
    }
  }));
});

test('N-539: a scene with a piece character: a hit reads its tables from the entry and decodes no .lpc', async () => {
  const { files, sources } = packScene(9);
  const sheet = memPng(new MemImage(4096, 4096));
  files['/hero.lpc'] = lpcFixtureBytes();
  const withHero = { ...sources, LpcCharacters: { hero: { url: '/hero.lpc' } } };
  const storage = new MemCacheStorage();
  await withMemCanvas(() => withFetch(files, async () => {
    // The .lpc's own picture is a real PNG, which the fakes do not decode: a transparent one in its place.
    const decode = globalThis.createImageBitmap;
    let pictures = 0;
    globalThis.createImageBitmap = (source, ...rest) => {
      if (!(source instanceof Blob) || source.size < 1000) return decode(source, ...rest);
      pictures++;
      return decode(sheet);
    };
    try {
      const miss = await run(withHero, storage);
      assert.equal(miss.result.cache, 'miss');
      assert.equal(pictures, 1, 'the character\'s picture decoded');
      await miss.background;
      const hit = await run(withHero, storage);
      assert.equal(hit.result.cache, 'hit');
      assert.equal(pictures, 1, 'not again');
      assert.deepEqual(hit.heard, miss.heard, 'the same character, its pieces\' textures resolved');
      assert.ok(hit.heard.hero.pieceTextureId.some((id) => id > 0));
      assert.deepEqual(summary(hit.result), summary(miss.result));
      // A character that does not load leaves the atlas without it, and nothing is kept.
      const error = console.error;
      console.error = () => {};
      const without = await run({ ...withHero, LpcCharacters: { hero: { url: '/gone.lpc' } } }, storage);
      console.error = error;
      assert.equal(without.background, null);
    } finally {
      globalThis.createImageBitmap = decode;
    }
  }));
});

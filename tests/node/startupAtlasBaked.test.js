// N-566, N-567: a baked atlas is its data file (src/core/atlas/atlasFile.js) and its pictures: loadBakedAtlas fetches those
// and nothing its scene declares beside them, gives the same atlas through the worker, on the page and when the worker
// fails, warns when the declaration changed since the bake, and refuses a file of another version, a bake without one of the
// engine's built-ins or the old { json, png }. SST-5 step 4: its decal textures are each frame's pixels on its page.
import test from 'node:test';
import assert from 'node:assert/strict';

import { cutPixels, decalTextureBuffers, decalTexturesFrom } from '../../src/core/atlas/atlasFrames.js';
import { ATLAS_FILE_VERSION, encodeAtlasFile } from '../../src/core/atlas/atlasFile.js';
import { atlasJsonOf } from '../../src/core/atlas/atlasJson.js';
import { atlasSourcesOf, declarationHash } from '../../src/core/atlas/atlasSources.js';
import { atlasTablesOf } from '../../src/core/atlas/atlasTables.js';
import { BUILTIN_TEXTURES, missingBuiltins } from '../../src/core/atlas/atlasBuiltins.js';
import { loadBakedAtlas, siblingAssetUrl } from '../../src/core/atlas/bakedAtlas.js';
import { AssetWorker, runJobOrHere } from '../../src/core/assetWorkerClient.js';
import { runAtlasJob } from '../../src/workers/atlasWorker.js';
import {
  canvasOfImage, decalHashes, extractDecalTexturesReference, fakeWorker, hashBytes, memPng, randomImage, rng, withFetch, withMemCanvas,
} from './startupAtlasFixtures.mjs';

/** A page: a random image and frames placed on it (some run past its right and bottom edges, where getImageData reads transparent). */
function randomPage(seed, prefix = '', page = 0) {
  const r = rng(seed);
  const W = 64 + ((r() * 64) | 0);
  const H = 48 + ((r() * 48) | 0);
  const frames = {};
  for (let k = 0; k < 40; k++) {
    const w = 1 + ((r() * 20) | 0);
    const h = 1 + ((r() * 20) | 0);
    frames[`${prefix}f${k}`] = {
      frame: { x: (r() * (W - 2)) | 0, y: (r() * (H - 2)) | 0, w, h }, ...(page > 0 ? { page } : {}), base: { texels: k & 3, solidTexels: k },
    };
  }
  return { image: randomImage(r, W, H), frames };
}

/** An atlas of random pages, its animations (one empty, two that share a frame), and the engine's built-ins but `lacks`. */
function randomAtlas(seeds, { lacks = [] } = {}) {
  const pages = seeds.map((seed, p) => randomPage(seed, p === 0 ? '' : `p${p}_`, p));
  const frames = Object.assign({}, ...pages.map((page) => page.frames));
  const animations = {};
  for (const { name } of BUILTIN_TEXTURES) {
    if (lacks.includes(name)) continue;
    frames[name] = { frame: { x: 1, y: 1, w: 8, h: 8 }, base: { texels: 0, solidTexels: 64 } };
    animations[name] = [name];
  }
  for (let a = 0; a < 12; a++) animations[`anim${a}`] = [`f${a * 3}`, `f${a * 3 + 1}`];
  animations.empty = [];
  animations.again = ['f5'];
  const sizes = pages.map(({ image }) => ({ w: image.width, h: image.height }));
  const size = { w: Math.max(...sizes.map(({ w }) => w)), h: Math.max(...sizes.map(({ h }) => h)) };
  return { images: pages.map(({ image }) => image), atlas: atlasTablesOf({ frames, animations, meta: { size, pages: sizes } }) };
}

const SOURCES = atlasSourcesOf({ textures: { rock: '/img/rock.png' }, LpcCharacters: { hero: { url: '/lpc/hero.lpc' } } });
const BAKE = { data: '/baked/bigAtlas.bin', image: '/baked/bigAtlas.webp' };

/** The files a bake of the atlas writes. */
async function bakeFiles({ atlas, images }, { characters = {}, sources = SOURCES } = {}) {
  const names = images.map((_, p) => (p === 0 ? 'bigAtlas.webp' : `bigAtlas-${p}.webp`));
  const data = await encodeAtlasFile({ atlas, characters, images: names, declared: declarationHash(sources) });
  return { [BAKE.data]: data, ...Object.fromEntries(names.map((name, p) => [`/baked/${name}`, memPng(images[p])])) };
}

/** loadBakedAtlas over the files, what it fetched and what it warned. */
async function load(files, { sources = SOURCES, bake = BAKE, ...opts } = {}) {
  const asked = [];
  const warned = [];
  const warn = console.warn;
  console.warn = (...args) => warned.push(args.join(' '));
  let heard = null;
  try {
    const loaded = await withFetch(files, () => {
      const serve = globalThis.fetch;
      globalThis.fetch = (url) => {
        asked.push(String(url));
        return serve(url);
      };
      return loadBakedAtlas(bake, sources, {
        sceneName: 'Test', decals: true, worker: null, onCharacters: (characters) => { heard = characters; }, ...opts,
      });
    });
    return { loaded, asked, warned, heard };
  } finally {
    console.warn = warn;
  }
}

test('cutPixels reads a rectangle as getImageData does: transparent outside the read region', () => {
  const r = rng(7);
  const image = randomImage(r, 20, 10);
  const canvas = canvasOfImage(image);
  const ctx = canvas.getContext('2d');
  const all = { data: ctx.getImageData(0, 0, 20, 10).data, x: 0, y: 0, width: 20, height: 10 };
  for (const [x, y, w, h] of [[0, 0, 20, 10], [3, 4, 5, 2], [15, 7, 10, 10], [-2, -1, 4, 4], [25, 0, 3, 3], [0, 0, 0, 3]]) {
    assert.deepEqual(cutPixels(all, x, y, w, h), w > 0 && h > 0 ? ctx.getImageData(x, y, w, h).data : new Uint8ClampedArray(0), `${x},${y} ${w}x${h}`);
  }
});

test('the decal textures: an animation\'s first frame by its index, then every frame, each read once', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const { images, atlas } = randomAtlas([seed]);
    const canvas = canvasOfImage(images[0]);
    const ctx = canvas.getContext('2d');
    let reads = 0;
    const got = decalTexturesFrom(atlas, (x, y, w, h) => {
      reads++;
      return ctx.getImageData(x, y, w, h).data;
    });
    assert.deepEqual(decalHashes(got), decalHashes(extractDecalTexturesReference([canvas], atlasJsonOf(atlas))), `seed ${seed}`);
    assert.equal(reads, atlas.frameCount, 'one read a frame: an animation shares its first frame\'s');
    const anim0 = atlas.animationOf('anim0');
    assert.equal(got[anim0].rgba, got[atlas.animationCount + atlas.frameOf('f0')].rgba, 'one buffer under both ids');
    const buffers = decalTextureBuffers(got);
    assert.equal(buffers.length, new Set(buffers).size, 'listed once for a transfer');
    assert.equal(buffers.length, atlas.frameCount);
  }
});

test('the atlas worker\'s decals job decodes the pictures and returns what the page read before', async () => {
  await withMemCanvas(async () => {
    const { images, atlas } = randomAtlas([21]);
    const want = extractDecalTexturesReference(images.map(canvasOfImage), atlasJsonOf(atlas));
    const { message, transfer } = await runAtlasJob({ id: 4, job: 'decals', images: images.map(memPng), atlas: atlas.data });
    assert.equal(message.ok, true, message.error?.message);
    assert.equal(message.id, 4);
    assert.deepEqual(decalHashes(message.result), decalHashes(want));
    assert.equal(transfer.length, atlas.frameCount, 'each frame\'s buffer transferred once');
    assert.deepEqual(message.marks.filter((_, i) => i % 2 === 0), ['atlas worker read']);
    const bad = await runAtlasJob({ id: 5, job: 'nothing' });
    assert.equal(bad.message.ok, false);
    assert.match(bad.message.error.message, /no job "nothing"/);
  });
});

test('a bake of three pages loads the same through the worker, on the page, and when the worker fails to load', async () => {
  await withMemCanvas(async () => {
    const baked = randomAtlas([41, 42, 43]);
    const characters = { hero: { pieceTextureId: Uint32Array.of(3, 9), clipNames: ['walk'] } };
    const files = await bakeFiles(baked, { characters });
    const want = decalHashes(extractDecalTexturesReference(baked.images.map(canvasOfImage), atlasJsonOf(baked.atlas)));
    for (const kind of ['worker', 'page', 'broken']) {
      const raw = kind === 'page' ? null : fakeWorker({ loads: kind === 'worker' });
      const worker = raw ? new AssetWorker(raw) : null;
      const { loaded, asked, warned, heard } = await load(files, { worker });
      assert.deepEqual(loaded.atlas.data, baked.atlas.data, `${kind}: the tables`);
      assert.deepEqual(heard, characters, `${kind}: its characters, told before the pictures`);
      assert.equal(loaded.characters, heard);
      assert.deepEqual(loaded.imageBitmaps.map((b) => hashBytes(b.data)), baked.images.map((i) => hashBytes(i.data)), `${kind}: a bitmap a page, as it is`);
      assert.deepEqual(decalHashes(loaded.decals), want, `${kind}: each frame's decal from its page`);
      assert.equal(loaded.mapsBitmap, null);
      assert.deepEqual((await loaded.inspect()).map((c) => c.width), baked.images.map((i) => i.width), `${kind}: the inspector's pages`);
      assert.deepEqual(asked.sort(), Object.keys(files).sort(), 'the bake\'s files and none of its sources');
      assert.deepEqual(warned, []);
      worker?.close();
      if (raw) assert.equal(raw.terminated, true);
    }
    assert.equal((await load(files, { decals: false })).loaded.decals, null, 'a scene that stamps no decals reads none');
  });
});

test('a declaration changed since the bake warns and draws the bake; where its files are served does not matter', async () => {
  await withMemCanvas(async () => {
    const files = await bakeFiles(randomAtlas([51]));
    const moved = atlasSourcesOf({ textures: { rock: 'https://cdn.test/v2/rock.png?x=1' }, LpcCharacters: { hero: { url: 'hero.lpc' } } });
    assert.deepEqual((await load(files, { sources: moved })).warned, []);
    const more = atlasSourcesOf({ ...SOURCES, textures: { ...SOURCES.textures, tree: '/img/tree.png' } });
    const { loaded, warned } = await load(files, { sources: more, sceneName: 'Edited' });
    assert.equal(warned.length, 1);
    assert.match(warned[0], /Edited: its textures, spritesheets or characters changed since its bigAtlas was baked.*Bake it again/);
    assert.equal(loaded.atlas.animationOf('tree'), -1);
  });
});

test('a bake this engine does not read does not load, and the error says how to bake it again', async () => {
  await withMemCanvas(async () => {
    const files = await bakeFiles(randomAtlas([61]));
    const other = files[BAKE.data].slice();
    new DataView(other.buffer).setUint32(4, ATLAS_FILE_VERSION + 1, true);
    await assert.rejects(load({ ...files, [BAKE.data]: other }), new RegExp(`of version ${ATLAS_FILE_VERSION + 1}; this engine reads version ${ATLAS_FILE_VERSION}\\. Bake it again`));
    await assert.rejects(load({ ...files, [BAKE.data]: '{"frames":{}}' }), /is no baked atlas of this engine's\. Bake it again/);
    await assert.rejects(load(files, { bake: { json: '/baked/bigAtlas.json', png: '/baked/bigAtlas.png' } }), /assets\.bigAtlas is \{ data, image \}.*Bake it again/);
    const lacking = randomAtlas([62], { lacks: ['_lightGlow', '_metaball'] });
    assert.deepEqual(missingBuiltins(lacking.atlas), ['_lightGlow', '_metaball']);
    await assert.rejects(load(await bakeFiles(lacking)), /lacks the engine's built-in textures _lightGlow, _metaball\. Bake it again/);
  });
});

test('runJobOrHere: a job\'s own error is not retried on the page', async () => {
  await withMemCanvas(async () => {
    const worker = new AssetWorker(fakeWorker());
    let here = 0;
    await assert.rejects(runJobOrHere(worker, 'nothing', {}, [], () => here++), /no job/);
    assert.equal(here, 0);
    assert.equal(await runJobOrHere(null, 'nothing', {}, [], () => 'page'), 'page');
  });
});

test('siblingAssetUrl: a file beside the atlas file, an absolute or rooted name as it is', () => {
  assert.equal(siblingAssetUrl('/demos/baked/bigAtlas.bin?v=2', 'bigAtlas_maps.png'), '/demos/baked/bigAtlas_maps.png');
  assert.equal(siblingAssetUrl('/demos/baked/bigAtlas.bin', '/x/maps.png'), '/x/maps.png');
  assert.equal(siblingAssetUrl('bigAtlas.bin', 'https://cdn/x.png'), 'https://cdn/x.png');
  assert.equal(siblingAssetUrl('bigAtlas.bin', 'maps.png'), 'maps.png');
});

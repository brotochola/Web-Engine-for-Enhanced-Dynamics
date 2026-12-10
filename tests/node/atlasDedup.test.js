// DX-ATLASDEDUP: frames that show the same picture share one rectangle of the bigAtlas (atlasDedup.js), on the real
// buildBigAtlas over sheets and images built here (the 2D canvas and createImageBitmap of startupAtlasFixtures.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';

import { atlasComposeList, buildBigAtlas, mipAlignedSide } from '../../src/core/atlas/atlasBuild.js';
import { drawBuiltinTextures } from '../../src/core/atlas/atlasBuiltins.js';
import { hashTexels, markSharedPictures, texelWords } from '../../src/core/atlas/atlasDedup.js';
import { atlasJsonOf } from '../../src/core/atlas/atlasJson.js';
import { packAtlas } from '../../src/core/atlas/atlasPackJob.js';
import { atlasSourcesOf } from '../../src/core/atlas/atlasSources.js';
import {
  MemCacheStorage, MemCanvas, MemImage, decalHashes, hashBytes, hashJson, memPng, rng, withFetch, withMemCanvas,
} from './startupAtlasFixtures.mjs';

const OPTIONS = { maxAtlasWidth: 1024, maxAtlasHeight: 1024, atlasPadding: 2, trimImages: true, trimAlphaThreshold: 0 };

/** A picture of w × h: opaque random colours with a few soft texels (its trim is its whole rectangle). */
function picture(r, w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    data[p * 4] = (r() * 256) | 0;
    data[p * 4 + 1] = (r() * 256) | 0;
    data[p * 4 + 2] = (r() * 256) | 0;
    data[p * 4 + 3] = r() < 0.15 ? 1 + ((r() * 254) | 0) : 255;
  }
  return new MemImage(w, h, data);
}

/** The same picture with one texel's red channel moved by one. */
function nearly(pic) {
  const data = pic.data.slice();
  const p = ((pic.width * pic.height) >> 1) * 4;
  data[p] = data[p] === 255 ? 254 : data[p] + 1;
  data[p + 3] = 255;
  return new MemImage(pic.width, pic.height, data);
}

/**
 * A sheet of one row of cells (cellW × cellH), each holding a picture at (dx, dy) of its cell, transparent around it;
 * its json names each cell a frame and an animation of it.
 * @param {Array<{ name: string, pic: MemImage, dx?: number, dy?: number }>} cells
 */
function sheetOf(cells, cellW, cellH) {
  const image = new MemImage(cellW * cells.length, cellH);
  const frames = {};
  const animations = {};
  cells.forEach(({ name, pic, dx = 0, dy = 0 }, i) => {
    for (let y = 0; y < pic.height; y++) {
      for (let x = 0; x < pic.width; x++) {
        const s = (y * pic.width + x) * 4;
        image.data.set(pic.data.subarray(s, s + 4), ((dy + y) * image.width + i * cellW + dx + x) * 4);
      }
    }
    frames[name] = { frame: { x: i * cellW, y: 0, w: cellW, h: cellH } };
    animations[name] = [name];
  });
  return { image, json: { frames, animations } };
}

/** The atlas's texels under each frame's rectangle, by frame name. */
function framePixels(packed) {
  const ctx = packed.canvases[0].getContext('2d');
  const out = {};
  for (const [name, f] of Object.entries(packed.json.frames)) out[name] = hashBytes(ctx.getImageData(f.frame.x, f.frame.y, f.frame.w, f.frame.h).data);
  return out;
}

/** A picture's texels as the atlas holds them (a canvas round trip: premultiplied, read back). */
function canvasTexels(pic) {
  const canvas = new MemCanvas(pic.width, pic.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(pic, 0, 0);
  return hashBytes(ctx.getImageData(0, 0, pic.width, pic.height).data);
}

const rectKey = (f) => `${f.frame.x},${f.frame.y},${f.frame.w},${f.frame.h}`;

/** The bounding box of an atlas json's frames' rectangles, from the atlas's corner. */
function framesBox(json) {
  let w = 0;
  let h = 0;
  for (const f of Object.values(json.frames)) {
    w = Math.max(w, f.frame.x + f.frame.w);
    h = Math.max(h, f.frame.y + f.frame.h);
  }
  return { w, h };
}

async function build(files, assets, options = OPTIONS) {
  return withMemCanvas(() => withFetch(files, () => buildBigAtlas(assets, { ...options, builtins: [] })));
}

test('two sheets showing a picture share one rectangle; every frame keeps its json entry, its trim offset and size', async () => {
  const r = rng(11);
  const hero = picture(r, 14, 18);
  const sword = picture(r, 9, 6);
  const own = [picture(r, 12, 12), picture(r, 10, 15)];
  // Sheet a: hero at (2, 3) of its cell; sheet b: the same hero at (5, 1) and in a second cell at (0, 0).
  const a = sheetOf([{ name: 'idle', pic: hero, dx: 2, dy: 3 }, { name: 'sword', pic: sword, dx: 4, dy: 4 }, { name: 'own', pic: own[0] }], 20, 24);
  const b = sheetOf([{ name: 'idle', pic: hero, dx: 5, dy: 1 }, { name: 'again', pic: hero }, { name: 'own', pic: own[1], dx: 1, dy: 2 },
    { name: 'sword', pic: sword, dx: 0, dy: 10 }], 20, 24);
  const files = {
    '/a.json': JSON.stringify(a.json), '/a.png': memPng(a.image), '/b.json': JSON.stringify(b.json), '/b.png': memPng(b.image),
  };
  const packed = await build(files, { spritesheets: { a: { json: '/a.json', png: '/a.png' }, b: { json: '/b.json', png: '/b.png' } } });
  const frames = packed.json.frames;
  assert.deepEqual(Object.keys(frames).sort(), ['a_idle', 'a_own', 'a_sword', 'b_again', 'b_idle', 'b_own', 'b_sword']);
  assert.equal(rectKey(frames.b_idle), rectKey(frames.a_idle), 'b_idle takes a_idle\'s rectangle');
  assert.equal(rectKey(frames.b_again), rectKey(frames.a_idle), 'and so does b_again, from the same sheet');
  assert.equal(rectKey(frames.b_sword), rectKey(frames.a_sword));
  assert.notEqual(rectKey(frames.b_own), rectKey(frames.a_own), 'different pictures keep their own rectangles');
  assert.equal(new Set(Object.values(frames).map(rectKey)).size, 4, 'four pictures packed');
  // Each frame's own trim offset and source size.
  assert.deepEqual(frames.a_idle.spriteSourceSize, { x: 2, y: 3, w: 14, h: 18 });
  assert.deepEqual(frames.b_idle.spriteSourceSize, { x: 5, y: 1, w: 14, h: 18 });
  assert.deepEqual(frames.b_again.spriteSourceSize, { x: 0, y: 0, w: 14, h: 18 });
  assert.deepEqual(frames.b_sword.spriteSourceSize, { x: 0, y: 10, w: 9, h: 6 });
  for (const f of Object.values(frames)) assert.deepEqual(f.sourceSize, { w: 20, h: 24 });
  // Animations and their order are as they were.
  assert.deepEqual(Object.keys(packed.json.animations), ['_empty', 'a_idle', 'a_sword', 'a_own', 'b_idle', 'b_again', 'b_own', 'b_sword']);
  // Every frame shows its picture.
  const px = framePixels(packed);
  for (const name of ['a_idle', 'b_idle', 'b_again']) assert.equal(px[name], canvasTexels(hero), name);
  assert.equal(px.b_sword, canvasTexels(sword));
  assert.equal(px.a_own, canvasTexels(own[0]));
  assert.equal(px.b_own, canvasTexels(own[1]));
});

test('the atlas is smaller, and each picture is drawn once (no compose draw for a frame that takes another\'s rectangle)', async () => {
  const r = rng(5);
  const pics = Array.from({ length: 8 }, (_, i) => picture(r, 20 + i, 30 - i));
  const cells = pics.map((pic, i) => ({ name: `f${i}`, pic }));
  const one = sheetOf(cells, 32, 32);
  // The same pictures again, and the same with one texel moved in each: never shared.
  const twin = sheetOf(cells, 32, 32);
  const near = sheetOf(pics.map((pic, i) => ({ name: `f${i}`, pic: nearly(pic) })), 32, 32);
  const files = {
    '/s.json': JSON.stringify(one.json), '/one.png': memPng(one.image), '/twin.png': memPng(twin.image), '/near.png': memPng(near.image),
  };
  const shared = await build(files, { spritesheets: { one: { json: '/s.json', png: '/one.png' }, twin: { json: '/s.json', png: '/twin.png' } } });
  const apart = await build(files, { spritesheets: { one: { json: '/s.json', png: '/one.png' }, near: { json: '/s.json', png: '/near.png' } } });
  for (let i = 0; i < 8; i++) {
    assert.equal(rectKey(shared.json.frames[`twin_f${i}`]), rectKey(shared.json.frames[`one_f${i}`]));
    assert.notEqual(rectKey(apart.json.frames[`near_f${i}`]), rectKey(apart.json.frames[`one_f${i}`]), 'one texel apart: not the same picture');
  }
  // The frames' bounding box (N-488 pads the atlas to multiples of 64 past it, the same on both sides here).
  const area = (p) => {
    const b = framesBox(p.json);
    return b.w * b.h;
  };
  assert.ok(area(shared) < area(apart), `the shared atlas ${area(shared)} texels, the unshared ${area(apart)}`);
  const px = framePixels(apart);
  for (let i = 0; i < 8; i++) assert.notEqual(px[`near_f${i}`], px[`one_f${i}`]);
});

test('aliases emit no compose draw', () => {
  const src = {};
  const canon = { sourceImg: src, sourceRect: { x: 0, y: 0, w: 4, h: 4 }, rect: { x: 2, y: 2, width: 4, height: 4 }, aliasOf: null };
  const alias = { sourceImg: src, sourceRect: { x: 8, y: 0, w: 4, h: 4 }, rect: canon.rect, aliasOf: canon };
  const list = atlasComposeList([canon, alias], 8, 8);
  assert.equal(list.draws.length, 7, 'one draw');
  assert.deepEqual([...list.draws], [0, 0, 0, 4, 4, 2, 2]);
});

test('trimming off: frames with the same texels share a rectangle the same way', async () => {
  const r = rng(23);
  const pic = picture(r, 16, 16);
  const a = sheetOf([{ name: 'x', pic }, { name: 'y', pic: picture(r, 16, 16) }], 16, 16);
  const b = sheetOf([{ name: 'x', pic }], 16, 16);
  const files = { '/a.json': JSON.stringify(a.json), '/a.png': memPng(a.image), '/b.json': JSON.stringify(b.json), '/b.png': memPng(b.image) };
  const packed = await build(files, { spritesheets: { a: { json: '/a.json', png: '/a.png' }, b: { json: '/b.json', png: '/b.png' } } },
    { ...OPTIONS, trimImages: false });
  assert.equal(rectKey(packed.json.frames.b_x), rectKey(packed.json.frames.a_x));
  assert.notEqual(rectKey(packed.json.frames.a_y), rectKey(packed.json.frames.a_x));
  assert.equal(packed.json.frames.b_x.trimmed, false);
});

test('images: two files with the same pixels share, and so does one file named twice; a stray colour under alpha 0 still matches', async () => {
  const r = rng(31);
  const pic = picture(r, 12, 9);
  // pic inside a transparent border, whose texels hold colour under alpha 0 (a canvas reads them back as 0).
  const framed = new MemImage(16, 13);
  for (let p = 0; p < 16 * 13; p++) framed.data.set([200, 30, 90, 0], p * 4);
  for (let y = 0; y < 9; y++) for (let x = 0; x < 12; x++) framed.data.set(pic.data.subarray((y * 12 + x) * 4, (y * 12 + x) * 4 + 4), ((y + 2) * 16 + x + 2) * 4);
  const stray = new MemImage(12, 9, pic.data.slice());
  for (let p = 0; p < 12 * 9; p++) if (stray.data[p * 4 + 3] !== 255) stray.data[p * 4 + 3] = 255;
  stray.data.set([255, 255, 255, 0], 0);
  const plain = new MemImage(12, 9, stray.data.slice());
  plain.data.set([0, 0, 0, 0], 0);
  const files = { '/p.png': memPng(pic), '/framed.png': memPng(framed), '/stray.png': memPng(stray), '/plain.png': memPng(plain), '/other.png': memPng(picture(r, 12, 9)) };
  const packed = await build(files, { p: '/p.png', framed: '/framed.png', again: '/p.png', stray: '/stray.png', plain: '/plain.png', other: '/other.png' });
  const f = packed.json.frames;
  assert.equal(rectKey(f.framed), rectKey(f.p), 'the same picture, trimmed out of another file');
  assert.equal(rectKey(f.again), rectKey(f.p), 'one file named twice');
  // An image's frame is its trimmed picture (anchors against what shows), so its json entry matches p's.
  assert.deepEqual(f.framed.sourceSize, { w: 12, h: 9 });
  assert.notEqual(rectKey(f.other), rectKey(f.p));
  // stray's corner is transparent with colour under it, plain's transparent and black: the trim keeps the corner of
  // both (the rest is opaque), and they are one picture.
  assert.equal(rectKey(f.stray), rectKey(f.plain));
  assert.notEqual(rectKey(f.stray), rectKey(f.p));
});

test('a sheet declared twice, or two jsons over one png: the same file\'s rectangles shared without a compare', async () => {
  const r = rng(41);
  const s = sheetOf([{ name: 'a', pic: picture(r, 10, 10) }, { name: 'b', pic: picture(r, 8, 12), dx: 3 }], 16, 16);
  const files = { '/s.json': JSON.stringify(s.json), '/s.png': memPng(s.image) };
  const packed = await build(files, { spritesheets: { one: { json: '/s.json', png: '/s.png' }, two: { json: '/s.json', png: '/s.png' } } });
  const f = packed.json.frames;
  assert.equal(rectKey(f.two_a), rectKey(f.one_a));
  assert.equal(rectKey(f.two_b), rectKey(f.one_b));
  assert.equal(new Set(Object.values(f).map(rectKey)).size, 2);
});

test('half-pixel frames (a TexturePacker export, N-520): the atlas builds, and no frame takes another\'s rectangle', async () => {
  // Two different pictures of one size in a sheet, their frames on half pixels (bicho.json's x 0.5, w 62.5); a second
  // file with the same png and json, so frames of two sources share a size. Before N-520 the in-sheet compare read
  // texels at fractional indices (undefined: every same-size frame "equal") and markSharedPictures overran its copy.
  // The frames read from x 1 over 28 texels: every row's half-pixel index is fractional, so before N-520 both frames
  // hashed alike and "compared" equal.
  const r = rng(53);
  for (const trimImages of [true, false]) {
    const s = sheetOf([{ name: 'a', pic: picture(r, 12, 14) }, { name: 'b', pic: picture(r, 12, 14) }], 16, 16);
    s.json.frames.a.frame = { x: 1.5, y: 0.5, w: 12.5, h: 14 };
    s.json.frames.b.frame = { x: 16.5, y: 0.5, w: 12.5, h: 14 };
    const files = {
      '/s.json': JSON.stringify(s.json), '/s.png': memPng(s.image), '/t.json': JSON.stringify(s.json), '/t.png': memPng(s.image),
    };
    const packed = await build(files, { spritesheets: { one: { json: '/s.json', png: '/s.png' }, two: { json: '/t.json', png: '/t.png' } } },
      { ...OPTIONS, trimImages });
    const f = packed.json.frames;
    assert.deepEqual(Object.keys(f).sort(), ['one_a', 'one_b', 'two_a', 'two_b']);
    assert.equal(new Set(Object.values(f).map(rectKey)).size, 4, `trimImages ${trimImages}: every half-pixel frame packed on its own`);
  }
});

test('maps: a frame with maps shares only with one whose maps\' texels match too; each keeps its maps window', async () => {
  const r = rng(53);
  const pic = picture(r, 12, 12);
  const s = sheetOf([{ name: 'x', pic }], 16, 16);
  const heights = (seed) => {
    const q = rng(seed);
    const m = new MemImage(16, 16);
    for (let p = 0; p < 256; p++) m.data.set([0, (q() * 255) | 0, 0, 255], p * 4);
    return m;
  };
  const normals = picture(rng(7), 16, 16);
  const files = {
    '/s.json': JSON.stringify(s.json), '/a.png': memPng(s.image), '/b.png': memPng(s.image), '/c.png': memPng(s.image), '/d.png': memPng(s.image),
    '/h1.png': memPng(heights(1)), '/h1copy.png': memPng(heights(1)), '/h2.png': memPng(heights(2)), '/n.png': memPng(normals),
  };
  const packed = await build(files, {
    spritesheets: {
      a: { json: '/s.json', png: '/a.png', heightMap: '/h1.png', normalMap: '/n.png' },
      // b: the same colour and the same maps' texels, from other files: shared.
      b: { json: '/s.json', png: '/b.png', heightMap: '/h1copy.png', normalMap: '/n.png' },
      // c: the same colour, other heights: its own rectangle.
      c: { json: '/s.json', png: '/c.png', heightMap: '/h2.png', normalMap: '/n.png' },
      // d: the same colour and no maps: its own rectangle too.
      d: { json: '/s.json', png: '/d.png' },
    },
  });
  const f = packed.json.frames;
  assert.equal(rectKey(f.b_x), rectKey(f.a_x), 'the same colour and the same maps');
  assert.notEqual(rectKey(f.c_x), rectKey(f.a_x), 'other heights');
  assert.notEqual(rectKey(f.d_x), rectKey(f.a_x), 'no maps');
  assert.notEqual(rectKey(f.d_x), rectKey(f.c_x));
  for (const n of ['a_x', 'b_x', 'c_x']) assert.ok(f[n].maps && Number.isFinite(f[n].maps.x), `${n} keeps its maps window`);
  assert.notDeepEqual(f.c_x.maps, f.a_x.maps);
  assert.equal(f.d_x.maps, undefined);
});

test('markSharedPictures: an equal hash with other bytes (a collision) is never merged; equal bytes are, first frame first', () => {
  const r = rng(61);
  const p = picture(r, 6, 5);
  const q = picture(r, 6, 5);
  const img = (pic) => pic;
  const entry = (pic, hash, url = null) => ({
    sourceImg: img(pic), sourceRect: null, width: pic.width, height: pic.height, sourceUrl: url, texelHash: hash, aliasOf: null, maps: null,
  });
  // Four sources: p, q (another picture, the same forced hash), a copy of p, a copy of q.
  const entries = [entry(p, 7), entry(q, 7), entry(new MemImage(6, 5, p.data.slice()), 7), entry(new MemImage(6, 5, q.data.slice()), 7)];
  const read = (src, x, y, w, h) => ({ data: src.data.slice(), x: 0, y: 0, width: src.width, height: src.height });
  const shared = markSharedPictures(entries, read);
  assert.equal(entries[0].aliasOf, null);
  assert.equal(entries[1].aliasOf, null, 'the same hash, other texels: its own picture');
  assert.equal(entries[2].aliasOf, entries[0]);
  assert.equal(entries[3].aliasOf, entries[1]);
  assert.deepEqual(shared, { aliases: 2, pictures: 2, texels: 60 });
  // An unhashed frame (a built-in, a frame past its sheet's edge) is never shared.
  const lone = [entry(p, -1), entry(new MemImage(6, 5, p.data.slice()), -1)];
  assert.equal(markSharedPictures(lone, read).aliases, 0);
});

test('markSharedPictures: frames off whole pixels are never shared, and their copy no longer overruns (N-520)', () => {
  // bichosScene on v0.17.0: 'offset is out of bounds' copying a 12.5 × 3 frame at x 0.5 (13 texels a row into 12.5).
  const r = rng(67);
  const p = picture(r, 14, 4);
  const half = (pic) => ({
    sourceImg: pic, sourceRect: { x: 0.5, y: 0.5, w: 12.5, h: 3 }, width: 12.5, height: 3, sourceUrl: null, texelHash: 9, aliasOf: null, maps: null,
  });
  const entries = [half(p), half(new MemImage(14, 4, p.data.slice())), half(new MemImage(14, 4, p.data.slice()))];
  const read = (src) => ({ data: src.data.slice(), x: 0, y: 0, width: src.width, height: src.height });
  assert.deepEqual(markSharedPictures(entries, read), { aliases: 0, pictures: 0, texels: 0 });
  for (const e of entries) assert.equal(e.aliasOf, null);
});

test('hashTexels: a rectangle inside a region hashes as the same texels alone', () => {
  const r = rng(71);
  const big = picture(r, 30, 20);
  const words = texelWords(big);
  const cut = new MemImage(7, 5);
  for (let y = 0; y < 5; y++) cut.data.set(big.data.subarray(((y + 4) * 30 + 9) * 4, ((y + 4) * 30 + 16) * 4), y * 7 * 4);
  assert.equal(hashTexels(words, 30, 9, 4, 7, 5), hashTexels(texelWords(cut), 7, 0, 0, 7, 5));
  assert.notEqual(hashTexels(words, 30, 9, 4, 7, 5), hashTexels(words, 30, 10, 4, 7, 5));
});

// The atlas of a scene without duplicates, as it was packed before DX-ATLASDEDUP (2fb5d820): the json and the texels.
test('a scene without a repeated picture: the json and the texels as before', async () => {
  const r = rng(97);
  const cells = (n, size) => Array.from({ length: n }, (_, i) => ({ name: `c${i}`, pic: picture(r, size - (i % 5), size - ((i * 3) % 7)), dx: i % 3, dy: (i * 2) % 4 }));
  const a = sheetOf(cells(9, 18), 24, 24);
  const b = sheetOf(cells(6, 30), 34, 34);
  const files = {
    '/a.json': JSON.stringify(a.json), '/a.png': memPng(a.image), '/b.json': JSON.stringify(b.json), '/b.png': memPng(b.image),
    '/t.png': memPng(picture(r, 40, 22)), '/u.png': memPng(picture(r, 5, 50)),
  };
  const packed = await build(files, { t: '/t.png', u: '/u.png', spritesheets: { a: { json: '/a.json', png: '/a.png' }, b: { json: '/b.json', png: '/b.png' } } });
  assert.equal(new Set(Object.values(packed.json.frames).map(rectKey)).size, Object.keys(packed.json.frames).length, 'nothing shared');
  // N-488: the atlas is the old one with a transparent margin to multiples of ATLAS_MIP_ALIGN: its json with the old size
  // (the frames' bounding box) and its texels inside that box are the golden's.
  const box = framesBox(packed.json);
  assert.deepEqual(packed.json.meta.size, { w: mipAlignedSide(box.w, OPTIONS.maxAtlasWidth), h: mipAlignedSide(box.h, OPTIONS.maxAtlasHeight) });
  // DX-ONEPATH step 5: one page, the atlas's size, listed beside the golden's meta.
  const { pages, ...meta } = packed.json.meta;
  assert.deepEqual(pages, [packed.json.meta.size]);
  // DX-LATHE: each frame carries its lathe profile since; without them the json is the golden's before.
  const withoutLathes = Object.fromEntries(Object.entries(packed.json.frames).map(([name, { lathe, ...rest }]) => [name, rest]));
  assert.equal(hashJson({ ...packed.json, frames: withoutLathes, meta: { ...meta, size: box } }), GOLDEN.jsonBeforeLathes);
  assert.equal(hashJson({ ...packed.json, meta: { ...meta, size: box } }), GOLDEN.json);
  const W = packed.canvases[0].width;
  const store = packed.canvases[0].store;
  const inside = new Uint8ClampedArray(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) inside.set(store.subarray(y * W * 4, (y * W + box.w) * 4), y * box.w * 4);
  assert.equal(hashBytes(inside), GOLDEN.texels);
  const all = store;
  let margin = 0;
  for (let y = 0; y < packed.canvases[0].height; y++) {
    for (let x = y < box.h ? box.w : 0; x < packed.canvases[0].width; x++) margin += all[(y * packed.canvases[0].width + x) * 4 + 3];
  }
  assert.equal(margin, 0, 'the margin is transparent');
});

/**
 * Read from 2fb5d820's buildBigAtlas, this test's scene (with this fixture's canvas). N-530: the json's loose textures
 * carry their measured base since (cad90512 without it, the texels the same). DX-LATHE: every frame carries its lathe
 * profile since (jsonBeforeLathes without them, the texels the same).
 */
const GOLDEN = { json: '498a820e', jsonBeforeLathes: 'd6deda9a', texels: '9075aabb' };

test('the atlas cache: an atlas whose frames share rectangles comes back from a hit the same', async () => {
  const r = rng(113);
  const hero = picture(r, 13, 17);
  const a = sheetOf([{ name: 'idle', pic: hero, dx: 1, dy: 2 }, { name: 'own', pic: picture(r, 11, 9) }], 18, 22);
  const b = sheetOf([{ name: 'idle', pic: hero, dx: 4, dy: 0 }, { name: 'own', pic: picture(r, 8, 14) }], 18, 22);
  const files = {
    '/a.json': JSON.stringify(a.json), '/a.png': memPng(a.image), '/b.json': JSON.stringify(b.json), '/b.png': memPng(b.image),
  };
  const sources = atlasSourcesOf({ spritesheets: { a: { json: '/a.json', png: '/a.png' }, b: { json: '/b.json', png: '/b.png' } } });
  const storage = new MemCacheStorage();
  // The built-ins drawn as the page draws them (inside withMemCanvas: they need a canvas).
  const builtinsNow = () => drawBuiltinTextures({ unshadedGlows: false }).map((d) => ({ name: d.name, image: d.canvas, unshaded: d.unshaded }));
  const run = () => packAtlas({
    sources,
    options: { ...OPTIONS, keepMapsTexels: true, mapsCanvas: false, sceneHeightScaleY: NaN, decals: true },
    builtins: builtinsNow(),
    cache: { enabled: true, bundle: true },
    makeCanvas: (w, h) => new MemCanvas(w, h),
    cacheEnv: { storage, origin: 'http://game.test' },
    cacheKeyOptions: { version: '1.0.0' },
  }, () => {});
  const pixelsOf = (bitmap) => {
    const c = new MemCanvas(bitmap.width, bitmap.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return hashBytes(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data);
  };
  await withMemCanvas(() => withFetch(files, async () => {
    const miss = await run();
    assert.equal(miss.result.cache, 'miss');
    await miss.background;
    const json = atlasJsonOf(miss.result.atlas);
    const { frames } = json;
    assert.equal(rectKey(frames.b_idle), rectKey(frames.a_idle), 'the packed atlas shares the hero\'s rectangle');
    const hit = await run();
    assert.equal(hit.result.cache, 'hit');
    assert.deepEqual(atlasJsonOf(hit.result.atlas), json, 'the same tables, shared rectangles and all');
    assert.equal(pixelsOf(hit.result.imageBitmaps[0]), pixelsOf(miss.result.imageBitmaps[0]), 'the same texels');
    assert.deepEqual(decalHashes(hit.result.decals), decalHashes(miss.result.decals), 'the same decal textures');
  }));
});

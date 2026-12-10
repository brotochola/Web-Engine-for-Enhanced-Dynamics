import test from 'node:test';
import assert from 'node:assert/strict';

import '../helpers/atlasKernels.mjs';
import { MaxRectsPacker as Packer } from '../../src/core/atlas/maxRectsPacker.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { MaxRectsPackerReference } from '../reference/maxRectsPacker.mjs';
import { MaxRectsPackerIndexed } from '../reference/maxRectsPackerIndexed.mjs';
import { packAtlasRects } from '../bench/atlasKernelCases.mjs';
import { loadAtlasRects } from '../bench/atlasPackMicrobench.mjs';
import { checksumInts } from '../bench/microbenchHelpers.mjs';
import { ATLAS_MIP_ALIGN, mipAlignedSide, packAtlasImages, placeAtlasPages } from '../../src/core/atlas/atlasBuild.js';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    s = Math.imul(s ^ (s >>> 13), 3266489909) >>> 0;
    return ((s ^ (s >>> 16)) >>> 0) / 4294967296;
  };
}

test("the packer places the Buenos Aires demo's 4386 frames where the full prune placed them", () => {
  assert.equal(SpriteSheetRegistry.MaxRectsPacker, Packer);
  // 3981242099: the placements of the packer that compared every pair of free rectangles (40f5d2f3), in Node and in Chrome.
  const data = loadAtlasRects();
  const { placed } = packAtlasRects(Packer, data);
  assert.equal(data.count, 4386);
  assert.ok(placed.every((v) => v >= 0), 'every frame fits');
  assert.equal(checksumInts(placed), 3981242099);
});

/** A random side: mostly small frames, some large ones, and many of one size (duplicates in the free list). */
function randomSize(r) {
  const kind = r();
  if (kind < 0.25) return [32, 48];
  if (kind < 0.9) return [4 + ((r() * 60) | 0), 4 + ((r() * 60) | 0)];
  return [40 + ((r() * 200) | 0), 30 + ((r() * 160) | 0)];
}

test('random packs: each rectangle where the reference puts it, and as many free rectangles left', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const r = rng(seed * 7919);
    const padding = seed % 3;
    const a = new Packer(1024, 768, padding);
    const b = new MaxRectsPackerReference(1024, 768, padding);
    for (let i = 0; i < 260; i++) {
      const [w, h] = randomSize(r);
      assert.deepEqual(a.insert(w, h), b.insert(w, h), `seed ${seed} rectangle ${i} (${w}x${h})`);
      // The packer drops what is narrower than the padding: no frame fits there.
      const free = b.freeRects.filter((f) => f.width >= 2 * padding && f.height >= 2 * padding);
      assert.equal(a.freeCount, free.length, `seed ${seed} free rectangles after rectangle ${i}`);
    }
  }
});

test('E-604: lists of thousands of frames, small, large and mixed, land where the JavaScript packer put them', () => {
  const r = rng(77);
  const sides = (lo, hi) => [lo + ((r() * (hi - lo)) | 0), lo + ((r() * (hi - lo)) | 0)];
  // [frames, least side, longest, bin, padding]: every free rectangle small, every one large, both, and a bin too small.
  for (const [count, lo, hi, bin, padding] of [[6000, 1, 40, 2048, 2], [900, 70, 200, 4096, 1], [3000, 3, 130, 4096, 0], [2500, 5, 90, 1500, 2]]) {
    for (const sorted of [true, false]) {
      const frames = Array.from({ length: count }, () => sides(lo, hi));
      if (sorted) frames.sort((a, b) => Math.max(...b) - Math.max(...a));
      const want = new MaxRectsPackerIndexed(bin, bin, padding);
      const packer = new Packer(bin, bin, padding);
      const corners = packer.insertAll(frames.flat());
      frames.forEach(([w, h], k) => {
        const at = want.insert(w, h);
        assert.deepEqual([corners[2 * k], corners[2 * k + 1]], at === null ? [-1, -1] : [at.x, at.y], `${count} of ${lo}-${hi} px, sorted ${sorted}, frame ${k}`);
      });
      assert.equal(packer.freeCount, want.freeCount);
    }
  }
});

test('insertAll stops at the first frame with no room when it is told to, and goes on past it otherwise', () => {
  const sizes = [60, 60, 50, 50, 30, 30];
  assert.deepEqual([...new Packer(100, 100, 0).insertAll(sizes)], [0, 0, -1, -1, 0, 60]);
  assert.deepEqual([...new Packer(100, 100, 0).insertAll(sizes, true)], [0, 0, -1, -1, -1, -1]);
});

test("a bin with more free rectangles than it had room for is made again with more, and two packers in turns keep each its own", () => {
  const r = rng(31);
  const a = new Packer(4096, 4096, 1);
  const b = new Packer(700, 500, 0);
  const wantA = new MaxRectsPackerIndexed(4096, 4096, 1);
  const wantB = new MaxRectsPackerIndexed(700, 500, 0);
  for (let k = 0; k < 9000; k++) {
    const w = 2 + ((r() * 30) | 0);
    const h = 2 + ((r() * 30) | 0);
    assert.deepEqual(a.insert(w, h), wantA.insert(w, h), `frame ${k}`);
    if (k % 900 === 0) assert.deepEqual(b.insert(w + 30, h), wantB.insert(w + 30, h), `the other bin's, at ${k}`);
  }
  assert.ok(a.freeCount > 1024, `${a.freeCount} free: more than the room it started with`);
  assert.equal(a.freeCount, wantA.freeCount);
});

test('a bin 32 768 px a side is packed to its far corner, and a longer one is refused', () => {
  const packer = new Packer(32768, 32768, 0);
  assert.deepEqual([...packer.insertAll([32700, 32768, 68, 32700, 68, 68])], [0, 0, 32700, 0, 32700, 32700]);
  assert.equal(packer.freeCount, 0);
  assert.equal(packer.insert(1, 1), null);
  assert.throws(() => new Packer(32769, 10), /32768 a side/);
});

/** Each image on the first page that takes it, the pages asked one by one: how the pages were filled before E-604. */
function pagesOneByOne(images, w, h, padding) {
  const pages = [];
  return images.map((d) => {
    for (let p = 0; ; p++) {
      pages[p] ??= new MaxRectsPackerIndexed(w, h, padding);
      const rect = pages[p].insert(d.width, d.height);
      if (rect !== null) return { ...rect, page: p };
    }
  });
}

test('placeAtlasPages: each image on the first page it fits, as when every page was asked for it', () => {
  const r = rng(13);
  const images = imagesOf(Array.from({ length: 1500 }, () => randomSize(r)).sort((a, b) => Math.max(...b) - Math.max(...a)).flat());
  const got = placeAtlasPages(images, 512, 400, 2);
  assert.deepEqual(got.rects, pagesOneByOne(images, 512, 400, 2));
  assert.ok(got.pages.length > 3, `${got.pages.length} pages`);
  for (const [p, page] of got.pages.entries()) {
    const on = got.rects.filter((rect) => rect.page === p);
    assert.deepEqual(page, { width: Math.max(...on.map((o) => o.x + o.width)), height: Math.max(...on.map((o) => o.y + o.height)) });
  }
  assert.throws(() => placeAtlasPages(imagesOf([100, 90, 600, 20]), 512, 400, 2), /cannot hold "f1" \(600x20 px\)/);
});

test('placeRect: after rectangles that overlap, or pass the sides of the bin, frames land where the reference puts them', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const r = rng(seed * 104729);
    const a = new Packer(1500, 700, 0);
    const b = new MaxRectsPackerReference(1500, 700, 0);
    for (let i = 0; i < 80; i++) {
      const rect = { x: ((r() * 1700) | 0) - 100, y: ((r() * 900) | 0) - 100, width: 1 + ((r() * 150) | 0), height: 1 + ((r() * 150) | 0) };
      a.placeRect(rect);
      b.placeRect(rect);
      assert.equal(a.freeCount, b.freeRects.length, `seed ${seed} rectangle ${i}`);
    }
    for (let i = 0; i < 150; i++) {
      const [w, h] = randomSize(r);
      assert.deepEqual(a.insert(w, h), b.insert(w, h), `seed ${seed} frame ${i}`);
    }
  }
});

test('N-520: frames off whole pixels get whole places, and none overlaps another', () => {
  const r = rng(11);
  const images = imagesOf(Array.from({ length: 300 }, () => [5 + r() * 40, 5 + r() * 40]).flat());
  const got = packAtlasImages(images, 1024, 1024, 2);
  assertPacked(images, got, 2);
  for (const rect of got.rects) assert.ok(Number.isInteger(rect.x) && Number.isInteger(rect.y));
});

/** The images packAtlasImages takes, from width/height pairs. */
const imagesOf = (sizes) => {
  const out = [];
  for (let i = 0; i < sizes.length; i += 2) out.push({ name: `f${i / 2}`, width: sizes[i], height: sizes[i + 1] });
  return out;
};

/** Every rectangle inside the atlas, at its image's size, none overlapping another (with the padding between). */
function assertPacked(images, got, padding) {
  const cells = new Map();
  got.rects.forEach((r, k) => {
    assert.equal(r.width, images[k].width);
    assert.equal(r.height, images[k].height);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= got.width && r.y + r.height <= got.height, `${k} inside`);
  });
  // Pairwise, by a coarse grid of 64 px cells.
  got.rects.forEach((r, k) => {
    for (let cx = r.x >> 6; cx <= (r.x + r.width) >> 6; cx++) {
      for (let cy = r.y >> 6; cy <= (r.y + r.height) >> 6; cy++) {
        const key = cx * 65536 + cy;
        const list = cells.get(key) ?? [];
        for (const j of list) {
          const o = got.rects[j];
          const apart = r.x >= o.x + o.width + padding || o.x >= r.x + r.width + padding
            || r.y >= o.y + o.height + padding || o.y >= r.y + r.height + padding;
          assert.ok(apart, `${k} and ${j} overlap`);
        }
        list.push(k);
        cells.set(key, list);
      }
    }
  });
}

test('packAtlasImages: an atlas the first bin packs well (Buenos Aires, 83 % full) is the one pack it always was', () => {
  const data = loadAtlasRects();
  const images = imagesOf(data.sizes);
  const got = packAtlasImages(images, data.width, data.height, data.padding);
  const placed = new Int32Array(images.length * 2);
  got.rects.forEach((r, k) => {
    placed[2 * k] = r.x;
    placed[2 * k + 1] = r.y;
  });
  assert.equal(checksumInts(placed), 3981242099);
});

test('packAtlasImages: many small frames spread over a large bin are packed again into a bin sized to them', async () => {
  const doc = await lpcFixtureDoc();
  const seen = new Map();
  for (const p of Object.values(doc.pieces)) seen.set(p.rect.join(','), p.rect);
  const sizes = [...seen.values()].map(([, , w, h]) => [w, h]).sort((a, b) => Math.max(b[0], b[1]) - Math.max(a[0], a[1])).flat();
  const images = imagesOf(sizes);
  const once = new Packer(4096, 4096, 2);
  let w = 0;
  let h = 0;
  for (const d of images) {
    const r = once.insert(d.width, d.height, 'best-short-side');
    w = Math.max(w, r.x + r.width);
    h = Math.max(h, r.y + r.height);
  }
  const got = packAtlasImages(images, 4096, 4096, 2, 'best-short-side');
  assertPacked(images, got, 2);
  assert.ok(got.width * got.height < 0.6 * w * h, `${got.width} x ${got.height} against ${w} x ${h}`);
});

test('packAtlasImages: the second bin grows until all fit, stays within the maximum, and an image too large still throws', () => {
  // A loose first pack: a few wide frames and many small ones in a large bin.
  const sizes = [];
  for (let i = 0; i < 6; i++) sizes.push(300, 20);
  for (let i = 0; i < 400; i++) sizes.push(8 + (i % 13), 6 + (i % 7));
  const images = imagesOf(sizes);
  const got = packAtlasImages(images, 2048, 2048, 1, 'best-short-side');
  assertPacked(images, got, 1);
  assert.ok(got.width <= 2048 && got.height <= 2048);
  assert.throws(() => packAtlasImages(imagesOf([5000, 10]), 2048, 2048, 1, 'best-short-side'), /cannot hold "f0"/);
  assert.deepEqual(packAtlasImages([], 2048, 2048, 1, 'best-short-side'), { rects: [], width: 0, height: 0, failed: -1, pages: [{ width: 0, height: 0 }] });
});

test('N-488: mipAlignedSide rounds an atlas side up to ATLAS_MIP_ALIGN, within the maximum', () => {
  assert.equal(ATLAS_MIP_ALIGN, 64);
  assert.equal(mipAlignedSide(1, 4096), 64);
  assert.equal(mipAlignedSide(64, 4096), 64);
  assert.equal(mipAlignedSide(65, 4096), 128);
  assert.equal(mipAlignedSide(1161, 4096), 1216);
  assert.equal(mipAlignedSide(8190, 8192), 8192);
  // Past a maximum that is not a multiple of it: the maximum itself.
  assert.equal(mipAlignedSide(4990, 5000), 4992);
  assert.equal(mipAlignedSide(4995, 5000), 5000);
});

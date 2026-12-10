import test from 'node:test';
import assert from 'node:assert/strict';

import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { MaxRectsPackerReference } from '../reference/maxRectsPacker.mjs';
import { loadAtlasRects, packAtlasRects } from '../bench/atlasPackMicrobench.mjs';
import { checksumInts } from '../bench/microbenchHelpers.mjs';
import { ATLAS_MIP_ALIGN, mipAlignedSide, packAtlasImages } from '../../src/core/atlas/atlasBuild.js';
import { lpcFixtureDoc } from '../helpers/lpcFixture.mjs';

const Packer = SpriteSheetRegistry.MaxRectsPacker;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    s = Math.imul(s ^ (s >>> 13), 3266489909) >>> 0;
    return ((s ^ (s >>> 16)) >>> 0) / 4294967296;
  };
}

test("the packer places the Buenos Aires demo's 4386 frames where the full prune placed them", () => {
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

test('random packs: each rectangle where the reference puts it, and the same free list in the same order', () => {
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
      assert.deepEqual(a.freeRects, free, `seed ${seed} free list after rectangle ${i}`);
      assert.equal(a.freeCount, free.length);
    }
  }
});

test('placeRect: rectangles that overlap, or pass the sides of the bin, leave the free list the reference leaves', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const r = rng(seed * 104729);
    const a = new Packer(1500, 700, 0);
    const b = new MaxRectsPackerReference(1500, 700, 0);
    for (let i = 0; i < 80; i++) {
      const rect = { x: ((r() * 1700) | 0) - 100, y: ((r() * 900) | 0) - 100, width: 1 + ((r() * 150) | 0), height: 1 + ((r() * 150) | 0) };
      a.placeRect(rect);
      b.placeRect(rect);
      assert.deepEqual(a.freeRects, b.freeRects, `seed ${seed} rectangle ${i}`);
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

test('N-539: a placement reads a small part of the free rectangles, not all of them', () => {
  let read = 0;
  class Counted extends Packer {
    _takeOverlapped(list, ...rest) {
      read += list.length;
      super._takeOverlapped(list, ...rest);
    }
  }
  const r = rng(5);
  const sizes = Array.from({ length: 12000 }, () => [4 + ((r() * 40) | 0), 4 + ((r() * 40) | 0)])
    .sort((a, b) => Math.max(...b) - Math.max(...a));
  const packer = new Counted(8192, 8192, 2);
  let free = 0;
  for (const [w, h] of sizes) {
    free += packer.freeCount;
    assert.ok(packer.insert(w, h));
  }
  assert.ok(read < free / 4, `${Math.round(read / sizes.length)} read of ${Math.round(free / sizes.length)} free, a placement`);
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

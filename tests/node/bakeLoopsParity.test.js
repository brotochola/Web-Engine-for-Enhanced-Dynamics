// E-672: the atlas bake's pixel loops, rewritten as one loop a pass with the frame's border apart, give the bytes the old
// nested loops gave (tests/reference/bakeLoopsJs.mjs): on the frames of real sheets (the light bench's, with height and
// normal maps, and a car's), whole and trimmed to their opaque pixels as the atlas trims them, and on small random frames
// (1 to 5 px a side, holes, edges, heights with steps the outline fix raises).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as before from '../reference/bakeLoopsJs.mjs';
import {
  addOpaqueMask, fixOutline, maskTwinTexels, normalsFromHeight, opaqueMask, readHeights, readNormals, twinTexels,
} from '../../src/render/spriteMaps.js';
import { peakHeightUnits } from '../../src/core/atlas/twinPage.js';
import { mulberry32 } from '../bench/benchMath.js';
import { decodePng } from '../../demos/lightBenchScene/tools/png.mjs';

/** A typed array's bytes: -0 against 0 and NaN's bits count. */
const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const sameBytes = (got, want, what) => {
  assert.equal(got.constructor, want.constructor, `${what}: ${got.constructor.name}`);
  const a = bytes(got);
  const b = bytes(want);
  assert.equal(a.length, b.length, `${what}: length`);
  // The first bytes that differ, not the whole arrays: a diff of a frame's megabytes takes minutes to print.
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (i < a.length) assert.deepStrictEqual(a.subarray(i, i + 12), b.subarray(i, i + 12), `${what}: byte ${i} of ${a.length}`);
};

/** A rectangle of an RGBA picture. */
function cut(px, width, x, y, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) out.set(px.subarray(((y + j) * width + x) * 4, ((y + j) * width + x + w) * 4), j * w * 4);
  return out;
}

/** The box of a frame's pixels with any alpha, as the atlas trims a frame; null when it has none. */
function trimOf(color, w, h) {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (color[(y * w + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** maskTwinTexels as it was, out of the old loops. */
function maskTwinTexelsBefore({ opaque, height, normal, w, h, maxHeight = 0, heightScale = 1 }) {
  let heights = null;
  if (height !== null) {
    heights = before.readHeights(height, w, h, maxHeight);
    if (heightScale !== 1) for (let i = 0; i < heights.length; i++) heights[i] *= heightScale;
    before.fixOutline(heights, opaque, w, h);
  }
  const normals = normal !== null ? before.readNormals(normal, w, h) : before.normalsFromHeight(heights, opaque, w, h, 1);
  return before.twinTexels(heights, normals, opaque, w, h);
}

/** Every rewritten loop against its old one on one frame's pixels (colour, and its maps' when it has them). */
function checkFrame(what, color, heightPx, normalPx, w, h) {
  const opaque = opaqueMask(color, w, h);
  sameBytes(opaque, before.opaqueMask(color, w, h), `${what} opaqueMask`);
  sameBytes(opaqueMask(color, w, h, 0), before.opaqueMask(color, w, h, 0), `${what} opaqueMask threshold 0`);
  // The union of shared windows: the frame at (3, 2) of a wider mask that holds another frame's pixels already.
  const iw = w + 5;
  const ih = h + 4;
  const into = new Uint8Array(iw * ih);
  for (let i = 0; i < into.length; i += 7) into[i] = 1;
  const intoBefore = into.slice();
  addOpaqueMask(color, w, h, into, iw, 3, 2);
  before.addOpaqueMask(color, w, h, intoBefore, iw, 3, 2);
  sameBytes(into, intoBefore, `${what} addOpaqueMask`);
  if (heightPx !== null) {
    for (const maxHeight of [0, 120]) {
      const heights = readHeights(heightPx, w, h, maxHeight);
      sameBytes(heights, before.readHeights(heightPx, w, h, maxHeight), `${what} readHeights ${maxHeight}`);
      const fixed = heights.slice();
      const fixedBefore = heights.slice();
      assert.equal(fixOutline(fixed, opaque, w, h), before.fixOutline(fixedBefore, opaque, w, h), `${what} fixOutline raised`);
      sameBytes(fixed, fixedBefore, `${what} fixOutline ${maxHeight}`);
      for (const strength of [1, 2.5]) {
        sameBytes(normalsFromHeight(fixed, opaque, w, h, strength), before.normalsFromHeight(fixed, opaque, w, h, strength),
          `${what} normalsFromHeight ${maxHeight} ${strength}`);
      }
      const normals = before.normalsFromHeight(fixed, opaque, w, h, 1);
      sameBytes(twinTexels(fixed, normals, opaque, w, h), before.twinTexels(fixed, normals, opaque, w, h), `${what} twinTexels both`);
      sameBytes(twinTexels(fixed, null, opaque, w, h), before.twinTexels(fixed, null, opaque, w, h), `${what} twinTexels heights`);
      sameBytes(twinTexels(null, normals, opaque, w, h), before.twinTexels(null, normals, opaque, w, h), `${what} twinTexels normals`);
      const texels = before.twinTexels(fixed, normals, opaque, w, h);
      assert.equal(peakHeightUnits(texels, w, 0, 0, w, h), before.peakHeightUnits(texels, w, 0, 0, w, h), `${what} peak`);
      if (w > 2 && h > 2) {
        assert.equal(peakHeightUnits(texels, w, 1, 1, w - 2, h - 2), before.peakHeightUnits(texels, w, 1, 1, w - 2, h - 2), `${what} inner peak`);
      }
    }
  }
  if (normalPx !== null) {
    sameBytes(readNormals(normalPx, w, h), before.readNormals(normalPx, w, h), `${what} readNormals`);
    sameBytes(twinTexels(null, readNormals(normalPx, w, h), opaque, w, h), before.twinTexels(null, before.readNormals(normalPx, w, h), opaque, w, h),
      `${what} twinTexels of a normal map`);
  }
  // The whole frame as the bake makes it: its maps as given, and its height map alone (normals from the heights).
  if (heightPx === null) return;
  for (const heightScale of [1, 0.868]) {
    for (const normal of [normalPx, null]) {
      const frame = { opaque, height: heightPx, normal, w, h, heightScale };
      sameBytes(maskTwinTexels(frame), maskTwinTexelsBefore(frame), `${what} maskTwinTexels ${heightScale} ${normal !== null}`);
    }
  }
}

/** A sheet of the repo: its colour, height map and normal map (null when it has none), and its frames' rectangles. */
function sheet(dir, name, maps) {
  const png = (suffix) => decodePng(readFileSync(new URL(`${dir}${name}${suffix}.png`, import.meta.url)));
  const color = png('');
  const json = JSON.parse(readFileSync(new URL(`${dir}${name}.json`, import.meta.url), 'utf8'));
  return {
    color,
    height: maps.includes('h') ? png('_h') : null,
    normal: maps.includes('n') ? png('_n') : null,
    frames: Object.entries(json.frames).map(([key, f]) => ({ key, ...f.frame })),
  };
}

const REAL_SHEETS = [
  ['../../demos/lightBenchScene/assets/', 'mesa', 'hn'],
  ['../../demos/lightBenchScene/assets/', 'vaca', 'hn'],
  ['../../demos/lightBenchScene/assets/', 'arboles', 'hn'],
  ['../../demos/img/autos/', 'ambulancia', 'h'],
];

for (const [dir, name, maps] of REAL_SHEETS) {
  test(`real sheet ${name}: every frame, whole and trimmed, gives the old loops' bytes`, () => {
    const s = sheet(dir, name, maps);
    const W = s.color.width;
    let checked = 0;
    for (const f of s.frames) {
      const color = cut(s.color.data, W, f.x, f.y, f.w, f.h);
      const heightPx = s.height !== null ? cut(s.height.data, W, f.x, f.y, f.w, f.h) : null;
      const normalPx = s.normal !== null ? cut(s.normal.data, W, f.x, f.y, f.w, f.h) : null;
      checkFrame(`${name}/${f.key}`, color, heightPx, normalPx, f.w, f.h);
      const t = trimOf(color, f.w, f.h);
      if (t === null) continue;
      const x = f.x + t.x;
      const y = f.y + t.y;
      checkFrame(`${name}/${f.key} trimmed`, cut(s.color.data, W, x, y, t.w, t.h),
        s.height !== null ? cut(s.height.data, W, x, y, t.w, t.h) : null,
        s.normal !== null ? cut(s.normal.data, W, x, y, t.w, t.h) : null, t.w, t.h);
      checked++;
    }
    assert.ok(checked >= 2, `${name}: ${checked} frames`);
  });
}

/**
 * A random frame: alpha with holes (a share `fill` of opaque pixels, some alpha near the threshold), heights in RG with
 * plateaus and steps past the outline fix's 3 px, and a normal map's RGB.
 */
function randomFrame(rand, w, h, fill) {
  const color = new Uint8ClampedArray(w * h * 4);
  const height = new Uint8ClampedArray(w * h * 4);
  const normal = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const q = p * 4;
    const r = rand();
    color[q + 3] = r < fill ? (r < fill * 0.1 ? 128 : 255) : (r < fill + (1 - fill) * 0.1 ? 127 : 0);
    // Heights in 1/64 px: plateaus 3 px apart (the outline fix's step exactly) or 10, flat or with noise on them.
    const plateau = Math.floor(rand() * 5) * (rand() < 0.5 ? 3 : 10) * 64;
    const noise = rand() < 0.5 ? 0 : Math.floor(rand() * 64 * (rand() < 0.2 ? 8 : 1));
    const z = Math.min(65535, plateau + noise);
    height[q] = z >> 8;
    height[q + 1] = z & 255;
    height[q + 3] = 255;
    normal[q] = Math.floor(rand() * 256);
    normal[q + 1] = Math.floor(rand() * 256);
    normal[q + 2] = Math.floor(rand() * 256);
    normal[q + 3] = 255;
  }
  return { color, height, normal };
}

test('random frames 1 to 5 px a side, every fill, give the old loops\' bytes', () => {
  const rand = mulberry32(672);
  for (let w = 1; w <= 5; w++) {
    for (let h = 1; h <= 5; h++) {
      for (const fill of [0, 0.3, 0.7, 1]) {
        for (let k = 0; k < 6; k++) {
          const f = randomFrame(rand, w, h, fill);
          checkFrame(`${w}x${h} fill ${fill} #${k}`, f.color, f.height, f.normal, w, h);
        }
      }
    }
  }
});

test('random frames up to 70 px a side, 1 px wide and 1 px high ones too, give the old loops\' bytes', () => {
  const rand = mulberry32(6720);
  for (const [w, h] of [[1, 70], [70, 1], [2, 33], [33, 2], [6, 6], [17, 9], [64, 64], [70, 41]]) {
    for (const fill of [0.2, 0.6, 0.9, 1]) {
      const f = randomFrame(rand, w, h, fill);
      checkFrame(`${w}x${h} fill ${fill}`, f.color, f.height, f.normal, w, h);
    }
  }
});

test('heights the bytes never give (NaN, infinities, -0, negatives) go through the outline fix and the Sobel as before', () => {
  const rand = mulberry32(67200);
  const odd = [NaN, Infinity, -Infinity, -0, 0, -5, 3.5, 1e30, -1e-45];
  for (const [w, h] of [[1, 1], [3, 3], [4, 5], [9, 7]]) {
    for (let k = 0; k < 20; k++) {
      const opaque = new Uint8Array(w * h);
      const heights = new Float32Array(w * h);
      for (let p = 0; p < w * h; p++) {
        opaque[p] = rand() < 0.75 ? 1 : 0;
        heights[p] = rand() < 0.3 ? odd[Math.floor(rand() * odd.length)] : rand() * 20;
      }
      const fixed = heights.slice();
      const fixedBefore = heights.slice();
      assert.equal(fixOutline(fixed, opaque, w, h), before.fixOutline(fixedBefore, opaque, w, h));
      sameBytes(fixed, fixedBefore, `${w}x${h} #${k} fixOutline`);
      sameBytes(normalsFromHeight(heights, opaque, w, h, 1), before.normalsFromHeight(heights, opaque, w, h, 1), `${w}x${h} #${k} normals`);
      const normals = before.normalsFromHeight(heights, opaque, w, h, 1);
      sameBytes(twinTexels(heights, normals, opaque, w, h), before.twinTexels(heights, normals, opaque, w, h), `${w}x${h} #${k} twin`);
    }
  }
});

test('peakHeightUnits: any part of a page, 1 texel wide or high, gives the old loops\' peak', () => {
  const rand = mulberry32(67201);
  const width = 23;
  const height = 17;
  const texels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < texels.length; i++) texels[i] = Math.floor(rand() * 256);
  for (let k = 0; k < 400; k++) {
    const x = Math.floor(rand() * width);
    const y = Math.floor(rand() * height);
    const w = Math.floor(rand() * (width - x + 1));
    const h = Math.floor(rand() * (height - y + 1));
    assert.equal(peakHeightUnits(texels, width, x, y, w, h), before.peakHeightUnits(texels, width, x, y, w, h), `${x},${y} ${w}x${h}`);
  }
  assert.equal(peakHeightUnits(texels, width, 0, 0, 0, 5), 0);
  assert.equal(peakHeightUnits(texels, width, 0, 0, -2, -3), before.peakHeightUnits(texels, width, 0, 0, -2, -3));
});

// E-605: the frame scan's kernel (wasm/atlasFrameScan.c, src/core/atlas/frameScan.js) against the JavaScript it replaced
// (tests/reference/frameScan.mjs): trims, alphas, solid texels, largest solid rectangles and hashes, value for value.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import '../helpers/atlasKernels.mjs';
import { scanFrames } from '../../src/core/atlas/frameScan.js';
import { hashTexels, texelWords } from '../../src/core/atlas/atlasDedup.js';
import { FRAME_HALF, FRAME_SOFT } from '../../src/render/frameBase.js';
import { scanFramesReference } from '../reference/frameScan.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

/** A sheet's region at (rx, ry): solid blobs with holes and soft edges on clear, its colours random under every alpha. */
function sheet(r, width, height, rx, ry) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i & 3) === 3 ? 0 : r() * 256;
  for (let b = 0; b < (width * height) / 60; b++) {
    const bx = (r() * width) | 0;
    const by = (r() * height) | 0;
    const bw = 1 + ((r() * 24) | 0);
    const bh = 1 + ((r() * 24) | 0);
    const alpha = r() < 0.6 ? 255 : r() < 0.3 ? 0 : [1, 127, 128, 254, (r() * 256) | 0][(r() * 5) | 0];
    for (let y = by; y < Math.min(height, by + bh); y++) for (let x = bx; x < Math.min(width, bx + bw); x++) data[(y * width + x) * 4 + 3] = alpha;
  }
  return { data, x: rx, y: ry, width, height };
}

test("random sheets: each frame's scan is the JavaScript's, frames past the pixels' edges and every threshold too", () => {
  for (let seed = 1; seed <= 24; seed++) {
    const r = mulberry32(seed * 7919);
    const width = 1 + ((r() * 200) | 0);
    const height = 1 + ((r() * 120) | 0);
    const pixels = sheet(r, width, height, (r() * 9) | 0, (r() * 9) | 0);
    const frames = [{ x: pixels.x, y: pixels.y, w: width, h: height }];
    for (let k = 0; k < 120; k++) {
      frames.push({
        x: pixels.x - 6 + ((r() * (width + 8)) | 0), y: pixels.y - 6 + ((r() * (height + 8)) | 0),
        w: 1 + ((r() * (k % 3 === 0 ? 90 : 20)) | 0), h: 1 + ((r() * (k % 5 === 0 ? 90 : 20)) | 0),
      });
    }
    for (const threshold of [0, 1, 127, 254, 255]) {
      const want = scanFramesReference(pixels, frames, threshold);
      const got = scanFrames(pixels, frames, threshold);
      got.forEach((scan, k) => assert.deepEqual(scan, want[k], `seed ${seed}, ${width}x${height}, threshold ${threshold}, frame ${JSON.stringify(frames[k])}`));
    }
  }
});

test('each alpha is one of four kinds: clear, soft (1 to 127), half (128 to 254), solid', () => {
  const data = new Uint8ClampedArray(256 * 4);
  for (let a = 0; a < 256; a++) data[a * 4 + 3] = a;
  const frames = Array.from({ length: 256 }, (_, a) => ({ x: a, y: 0, w: 1, h: 1 }));
  scanFrames({ data, x: 0, y: 0, width: 256, height: 1 }, frames, 0).forEach((scan, a) => {
    assert.equal(scan.kinds, a === 0 || a === 255 ? 0 : a < 128 ? FRAME_SOFT : FRAME_HALF, `alpha ${a}`);
    assert.equal(scan.solidTexels, a === 255 ? 1 : 0);
    assert.equal(scan.trim === null, a === 0);
  });
});

test('with no trim (-1) a scan is the hash of the whole frame alone', () => {
  const pixels = sheet(mulberry32(5), 40, 30, 3, 2);
  const frame = { x: 5, y: 4, w: 17, h: 11 };
  const [scan] = scanFrames(pixels, [frame], -1);
  assert.deepEqual(scan, { trim: null, kinds: 0, solidTexels: 0, solidRect: undefined, hash: hashTexels(texelWords(pixels), 40, 2, 2, 17, 11) });
});

test('N-520: a frame off whole pixels is read from the pixels it starts in, to the end of the last it touches', () => {
  const pixels = sheet(mulberry32(9), 60, 40, 0, 0);
  const [off, on] = [[{ x: 7.5, y: 3.25, w: 20.5, h: 12.25 }], [{ x: 7, y: 3, w: 21, h: 13 }]].map((frames) => scanFrames(pixels, frames, 0)[0]);
  assert.deepEqual(off, on);
});

test('a sheet larger than the ones before it, and a smaller one after: nothing is left of the last', () => {
  for (const side of [20, 900, 15]) {
    const pixels = sheet(mulberry32(side), side, side, 0, 0);
    const frames = [{ x: 0, y: 0, w: side, h: side }, { x: 2, y: 3, w: 9, h: 9 }];
    assert.deepEqual(scanFrames(pixels, frames, 0), scanFramesReference(pixels, frames, 0), `${side} px`);
  }
});

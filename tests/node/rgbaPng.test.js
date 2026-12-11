// The bake's PNG writer (src/core/atlas/rgbaPng.js): texels that are data come back byte for byte, whatever their alpha.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, inflateSync } from 'node:zlib';

import { encodeRgbaPng } from '../../src/core/atlas/rgbaPng.js';

/** A PNG's chunks, each with its check. */
function chunksOf(png) {
  const chunks = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    chunks.push({
      type: png.toString('latin1', at + 4, at + 8),
      data: png.subarray(at + 8, at + 8 + length),
      check: png.readUInt32BE(at + 8 + length) === crc32(png.subarray(at + 4, at + 8 + length)),
    });
    at += 12 + length;
  }
  return chunks;
}

/** The texels of an RGBA PNG's rows, its five filters undone (PNG specification, 9.2). */
function unfiltered(rows, width, height) {
  const stride = width * 4;
  const out = new Uint8Array(stride * height);
  const used = new Set();
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (stride + 1)];
    used.add(filter);
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? out[(y - 1) * stride + x - 4] : 0;
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[y * stride + x] = rows[y * (stride + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth][filter];
    }
  }
  return { out, used };
}

test('texels that are data come back byte for byte, under every filter', async () => {
  const width = 37;
  const height = 24;
  const rgba = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width * 4; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      // Bands that repeat along a row, down a column, along both, and noise; the alpha is data too.
      const kind = y >> 2;
      rgba[y * width * 4 + x] = [x, y * 9, x * 3 + y * 5, (x * y) >> 3, seed >> 16, 0][kind];
    }
  }
  const blob = await encodeRgbaPng(width, height, rgba);
  assert.equal(blob.type, 'image/png');
  const png = Buffer.from(await blob.arrayBuffer());
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  const chunks = chunksOf(png);
  assert.deepEqual(chunks.map(({ type }) => type), ['IHDR', 'IDAT', 'IEND']);
  assert.ok(chunks.every(({ check }) => check), 'every chunk has its check');
  const header = chunks[0].data;
  assert.deepEqual([header.readUInt32BE(0), header.readUInt32BE(4), ...header.subarray(8)], [width, height, 8, 6, 0, 0, 0]);
  const { out, used } = unfiltered(inflateSync(chunks[1].data), width, height);
  assert.deepEqual(out, new Uint8Array(rgba.buffer));
  assert.ok(used.size >= 3, `the rows use ${used.size} filters`);
});

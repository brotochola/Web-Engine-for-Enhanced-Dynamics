// Straight RGBA as a PNG file (8 bits a channel, each row with the filter whose bytes sum smallest): texels that are data,
// which a canvas would premultiply by their alpha.

import { crc32, deflateSync } from 'node:zlib';

const BYTES = 4;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** PNG's filters by number: what is subtracted from a byte, from the ones at its left, above it and above those. */
const PREDICTIONS = [() => 0, (a) => a, (_, b) => b, (a, b) => (a + b) >> 1, paeth];

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba width x height x 4 bytes, from the top
 * @returns {Buffer}
 */
export function encodeRgbaPng(width, height, rgba) {
  const stride = width * BYTES;
  const raw = Buffer.alloc((stride + 1) * height);
  const tried = PREDICTIONS.map(() => Buffer.alloc(stride));
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    let best = 0;
    let bestSum = Infinity;
    PREDICTIONS.forEach((predict, filter) => {
      const out = tried[filter];
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const left = x >= BYTES;
        const a = left ? rgba[row + x - BYTES] : 0;
        const b = y > 0 ? rgba[row - stride + x] : 0;
        const c = left && y > 0 ? rgba[row - stride + x - BYTES] : 0;
        const d = (rgba[row + x] - predict(a, b, c)) & 0xff;
        out[x] = d;
        sum += d < 128 ? d : 256 - d;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = filter;
      }
    });
    raw[y * (stride + 1)] = best;
    tried[best].copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits a channel
  header[9] = 6; // RGBA
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

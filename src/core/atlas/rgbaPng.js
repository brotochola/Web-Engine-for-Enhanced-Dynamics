// Straight RGBA as a PNG file (8 bits a channel, each row with the filter whose bytes sum smallest): texels that are data,
// which a canvas would premultiply by their alpha.

import { streamBytes } from '../../util/streamBytes.js';

const BYTES = 4;
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BITS_A_CHANNEL = 8;
const COLOUR_RGBA = 6;

/** CRC-32 a byte at a time (PNG's check of each chunk). */
const CRC_OF_BYTE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let c = byte;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_OF_BYTE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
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
 * @param {Uint8Array | Uint8ClampedArray} rgba width x height x 4 bytes, from the top
 * @returns {Promise<Blob>}
 */
export async function encodeRgbaPng(width, height, rgba) {
  const stride = width * BYTES;
  const raw = new Uint8Array((stride + 1) * height);
  const tried = PREDICTIONS.map(() => new Uint8Array(stride));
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
    raw.set(tried[best], y * (stride + 1) + 1);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = BITS_A_CHANNEL;
  header[9] = COLOUR_RGBA;
  const pixels = await streamBytes(raw, new CompressionStream('deflate'));
  const parts = [new Uint8Array(SIGNATURE), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', new Uint8Array(0))];
  return new Blob(parts, { type: 'image/png' });
}

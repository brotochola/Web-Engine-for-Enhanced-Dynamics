// DX-GPUANIM phase 5: the .lpc fixture for the tests (demos/img/lpc's w01, a document version 4 export), a ZIP writer
// for the tests that build their own .lpc files, and an atlas's alpha plane for the tests that look at its pixels.
import fs from 'node:fs';
import zlib from 'node:zlib';

import { decodeLpc } from '../../src/core/lpcFile.js';

export const LPC_FIXTURE = new URL('../../demos/img/lpc/w01.lpc', import.meta.url);

/** The fixture's bytes. */
export function lpcFixtureBytes() {
  return fs.readFileSync(LPC_FIXTURE);
}

/** The fixture's document. */
export async function lpcFixtureDoc() {
  return (await decodeLpc(lpcFixtureBytes())).doc;
}

/**
 * A ZIP of `files` ({ name: bytes or string }), each stored or deflated, with a data descriptor (sizes after the data)
 * when asked.
 */
export function makeZip(files, { deflate = true, descriptor = false } = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, raw] of Object.entries(files)) {
    const data = typeof raw === 'string' ? enc.encode(raw) : raw;
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const n = enc.encode(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(descriptor ? 8 : 0, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(descriptor ? 0 : body.length, 18);
    local.writeUInt32LE(descriptor ? 0 : data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const parts = [local, n, body];
    if (descriptor) {
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50, 0);
      d.writeUInt32LE(body.length, 8);
      d.writeUInt32LE(data.length, 12);
      parts.push(d);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(descriptor ? 8 : 0, 8);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, n);
    for (const p of parts) offset += p.length;
    locals.push(...parts);
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

/**
 * A PNG's alpha plane (8-bit, not interlaced; RGBA or palette with tRNS): width, height and one byte a pixel.
 * @param {Uint8Array} bytes
 */
export function decodePngAlpha(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let type = -1;
  let trns = null;
  const idat = [];
  for (let at = 8; at < bytes.length;) {
    const len = view.getUint32(at);
    const kind = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (kind === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      if (body[8] !== 8 || body[12] !== 0 || (body[9] !== 6 && body[9] !== 3)) {
        throw new Error(`PNG: ${body[8]}-bit, color type ${body[9]}, interlace ${body[12]}: not read here`);
      }
      type = body[9];
    } else if (kind === 'tRNS') trns = body;
    else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    at += 12 + len;
  }
  const bpp = type === 6 ? 4 : 1;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[out + x - bpp] : 0;
      const b = y > 0 ? px[out - stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[out - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[out + x] = v & 0xff;
    }
  }
  const alpha = new Uint8Array(width * height);
  if (type === 6) for (let k = 0; k < alpha.length; k++) alpha[k] = px[k * 4 + 3];
  else for (let k = 0; k < alpha.length; k++) alpha[k] = trns !== null && px[k] < trns.length ? trns[px[k]] : 255;
  return { width, height, alpha };
}

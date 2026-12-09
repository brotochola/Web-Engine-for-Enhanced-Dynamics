// DX-GPUANIM phase 5: the .lpc fixture for the tests (demos/img/lpc's w01, a document version 4 export), and a ZIP writer
// for the tests that build their own .lpc files.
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

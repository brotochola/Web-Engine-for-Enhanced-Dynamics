// DX-GPUANIM phase 5: src/core/lpcFile.js reads the owner's .lpc files (a renamed ZIP, document version 3) and plain
// ZIPs. The fixture is a version 2 export: the reader turns it down, and lpcFixtureV3Bytes makes it version 3.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';

import { LPC_DOC_FORMAT, decodeLpc, readZip } from '../../src/core/lpcFile.js';
import { lpcFixtureV3Bytes } from '../helpers/lpcFixture.mjs';

const FIXTURE = new URL('../fixtures/lpc/character_male.lpc', import.meta.url);
const PNG = [0x89, 0x50, 0x4e, 0x47];

/** A ZIP of `files` ({ name: bytes }), each stored or deflated, with a data descriptor (sizes after the data) when asked. */
function makeZip(files, { deflate = true, descriptor = false } = {}) {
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

test('readZip reads stored and deflated entries, with sizes in the central directory or after the data', async () => {
  const big = new Uint8Array(70000).map((_, i) => (i * 7) & 0xff);
  for (const opts of [{ deflate: true }, { deflate: false }, { deflate: true, descriptor: true }]) {
    const files = await readZip(makeZip({ 'a.json': '{"x":1}', 'dir/b.bin': big }, opts));
    assert.deepEqual(Object.keys(files).sort(), ['a.json', 'dir/b.bin'], JSON.stringify(opts));
    assert.equal(new TextDecoder().decode(files['a.json']), '{"x":1}');
    assert.deepEqual(files['dir/b.bin'], big);
  }
});

test('decodeLpc reads the owner\'s export: the document, the atlas, both maps, the configuration and the credits', async () => {
  const lpc = await decodeLpc(await lpcFixtureV3Bytes());
  assert.equal(lpc.doc.format, LPC_DOC_FORMAT);
  assert.equal(lpc.doc.version, 3);
  assert.equal(lpc.doc.meta.cell, 64);
  assert.deepEqual(lpc.doc.meta.camera, { view: 'lpc', yIsHeight: true });
  assert.equal(lpc.doc.meta.maps.heightScale, 16);
  assert.ok(Object.keys(lpc.doc.actions).length > 50, 'its actions');
  assert.ok(Object.keys(lpc.doc.pieces).length > 1000, 'its pieces');
  assert.ok(lpc.doc.parts && lpc.doc.parts.blown, 'the blown parts');
  for (const png of [lpc.png, lpc.maps.normal, lpc.maps.height]) assert.deepEqual([...png.subarray(0, 4)], PNG);
  assert.ok(lpc.character, 'the generator configuration');
  assert.ok(lpc.credits && lpc.credits.txt.length > 100 && lpc.credits.csv.length > 100, 'the credits');
});

test('decodeLpc: names from the document, no maps when the file has none, and clear errors', async () => {
  const doc = { format: 'lpc-extended', version: 3, meta: { image: 'atlas.png' }, pieces: {}, frames: {}, actions: {} };
  const png = new Uint8Array([...PNG, 1, 2, 3]);
  const lpc = await decodeLpc(makeZip({ 'lpc.json': JSON.stringify({ format: 'lpc', version: 2, doc: 'd.json' }), 'd.json': JSON.stringify(doc), 'atlas.png': png }));
  assert.deepEqual(lpc.png, png);
  assert.equal(lpc.maps, null);
  assert.equal(lpc.character, null);
  assert.equal(lpc.credits, null);
  await assert.rejects(decodeLpc(new Uint8Array([0x4c, 0x50, 0x43, 1, 0, 0])), /a \.lpc is a ZIP/);
  await assert.rejects(decodeLpc(makeZip({ 'lpc.json': '{"format":"lpc","version":3}' })), /version 3 is newer/);
  await assert.rejects(decodeLpc(makeZip({ 'character-extended.json': '{"format":"other"}' })), /not "lpc-extended"/);
  await assert.rejects(decodeLpc(makeZip({ 'character-extended.json': JSON.stringify({ ...doc, meta: {} }) })), /no atlas image/);
  // A version 2 document (layers inline in each step) is not read.
  await assert.rejects(decodeLpc(fs.readFileSync(FIXTURE)), /version 2: this reader takes version 3/);
});

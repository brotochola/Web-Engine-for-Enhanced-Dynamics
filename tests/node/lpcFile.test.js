// DX-GPUANIM phase 5: src/core/lpcFile.js reads the owner's .lpc files (a renamed ZIP, document version 4) and plain
// ZIPs.
import test from 'node:test';
import assert from 'node:assert/strict';

import { LPC_DOC_FORMAT, decodeLpc, readZip } from '../../src/core/lpcFile.js';
import { lpcFixtureBytes, makeZip } from '../helpers/lpcFixture.mjs';

const PNG = [0x89, 0x50, 0x4e, 0x47];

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
  const lpc = await decodeLpc(lpcFixtureBytes());
  assert.equal(lpc.doc.format, LPC_DOC_FORMAT);
  assert.equal(lpc.doc.version, 4);
  assert.equal(lpc.doc.meta.cell, 64);
  assert.deepEqual(lpc.doc.meta.camera, { view: 'lpc' });
  assert.equal(lpc.doc.meta.maps.heightScale, 16);
  assert.ok(Object.keys(lpc.doc.actions).length > 50, 'its actions');
  assert.ok(Object.keys(lpc.doc.frames).length > 1000, 'its frames');
  assert.ok(Object.keys(lpc.doc.pieces).length > 1000, 'its pieces');
  assert.ok(lpc.doc.parts && lpc.doc.parts.blown, 'the blown parts');
  for (const png of [lpc.png, lpc.maps.normal, lpc.maps.height]) assert.deepEqual([...png.subarray(0, 4)], PNG);
  assert.ok(lpc.character, 'the generator configuration');
  assert.ok(lpc.credits && lpc.credits.txt.length > 100 && lpc.credits.csv.length > 100, 'the credits');
});

test('decodeLpc: names from the document, no maps when the file has none, and clear errors', async () => {
  const doc = { format: 'lpc-extended', version: 4, meta: { image: 'atlas.png' }, pieces: {}, frames: {}, actions: {} };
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
  // A document of another version (version 2: layers inline in each step; version 3: frames off their anchor, turned
  // poses unnamed) is not read: exported again, it is version 4.
  for (const version of [2, 3]) {
    await assert.rejects(decodeLpc(makeZip({ 'character-extended.json': JSON.stringify({ ...doc, version }), 'atlas.png': png })),
      new RegExp(`version ${version}: this reader takes version 4 .*export it again from the generator`));
  }
});

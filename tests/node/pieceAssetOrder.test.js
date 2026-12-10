// N-524: loadPieceAssets fills its sheet and character maps in declaration order, whatever order the loads finish in. The
// atlas ranks sheets by that key order (atlasBuild.js readSources) and the characters' ids follow it, so a network order made
// LPC Blast's atlas come out 3328 x 3328 in one load and 3008 x 4096 in another.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { atlasSourcesOf } from '../../src/core/atlas/atlasSources.js';
import { loadPieceAssets } from '../../src/core/pieceAssets.js';
import { lpcFixtureBytes } from '../helpers/lpcFixture.mjs';

const WILLIAN = new URL('../../demos/fla/willian/willian2/', import.meta.url);
const LPC = { first: { url: 'first.lpc' }, second: { url: 'second.lpc' } };
const ADOBE = {
  willianA: { atlas: 'a/spritemap1.json', animation: 'a/Animation.json', png: 'a/spritemap1.png' },
  willianB: { atlas: 'b/spritemap1.json', animation: 'b/Animation.json', png: 'b/spritemap1.png' },
};
const DECLARED = ['first', 'second', 'willianA', 'willianB'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bufferOf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

/** loadPieceAssets over `read`, its pictures 4096 x 4096. */
async function load(sources, read) {
  const saved = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 4096, height: 4096, close() {} });
  try {
    return await loadPieceAssets(atlasSourcesOf(sources), { lit: false, read });
  } finally {
    globalThis.createImageBitmap = saved;
  }
}

/** Each asset's files answer after its own delay (ms, by asset name), so the loads finish in the order those give. */
function loadWithDelays(delays) {
  const ownerOf = (url) => (url.endsWith('.lpc') ? url.slice(0, -4) : `willian${url[0].toUpperCase()}`);
  return load({ LpcCharacters: LPC, AdobeAnimateAnimations: ADOBE }, async (url) => {
    await sleep(delays[ownerOf(url)]);
    return bufferOf(url.endsWith('.lpc') ? lpcFixtureBytes() : fs.readFileSync(new URL(url.slice(2), WILLIAN)));
  });
}

test('piece sheets and characters come out in declaration order, however the loads finish', async () => {
  const declaredFirst = await loadWithDelays({ first: 1, second: 15, willianA: 30, willianB: 45 });
  const declaredLast = await loadWithDelays({ first: 60, second: 40, willianA: 20, willianB: 1 });
  for (const loaded of [declaredFirst, declaredLast]) {
    assert.deepEqual(Object.keys(loaded.sheets), DECLARED);
    assert.deepEqual(Object.keys(loaded.characters), DECLARED);
    assert.equal(loaded.failed, 0);
  }
  // The same sheets, frame for frame: the atlas gets the same input.
  for (const name of DECLARED) {
    assert.deepEqual(Object.keys(declaredFirst.sheets[name].jsonData.frames), Object.keys(declaredLast.sheets[name].jsonData.frames), name);
  }
});

test('an asset that fails to load leaves the others in declaration order', async () => {
  const error = console.error;
  console.error = () => {};
  try {
    const loaded = await load({ LpcCharacters: { first: LPC.first, missing: { url: 'missing.lpc' }, second: LPC.second } }, async (url) => {
      if (url === 'missing.lpc') throw new Error('HTTP 404');
      return bufferOf(lpcFixtureBytes());
    });
    assert.deepEqual(Object.keys(loaded.sheets), ['first', 'second']);
    assert.deepEqual(Object.keys(loaded.characters), ['first', 'second']);
    assert.equal(loaded.failed, 1);
  } finally {
    console.error = error;
  }
});

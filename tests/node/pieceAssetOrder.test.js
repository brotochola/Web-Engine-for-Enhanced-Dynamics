// N-524: Scene.prepareAdobeAnimateAssets fills its sheet and asset maps in declaration order, whatever order the loads
// finish in. The atlas ranks sheets by that key order (orderAtlasByDeclaration) and the asset ids follow it, so a network
// order made LPC Blast's atlas come out 3328 x 3328 in one load and 3008 x 4096 in another.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { Scene } from '../../src/core/scene.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { lpcFixtureBytes } from '../helpers/lpcFixture.mjs';

const WILLIAN = new URL('../../demos/fla/willian/willian2/', import.meta.url);
const LPC = { first: { url: 'first.lpc' }, second: { url: 'second.lpc' } };
const ADOBE = {
  willianA: { atlas: 'a/spritemap1.json', animation: 'a/Animation.json', png: 'a/spritemap1.png' },
  willianB: { atlas: 'b/spritemap1.json', animation: 'b/Animation.json', png: 'b/spritemap1.png' },
};
const DECLARED = ['first', 'second', 'willianA', 'willianB'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Each asset's files answer after its own delay (ms, by asset name), so the loads finish in the order those give. */
async function prepareWithDelays(delays) {
  const lpcBytes = lpcFixtureBytes();
  const willianFile = (name) => fs.readFileSync(new URL(name, WILLIAN));
  const ownerOf = (url) => (url.endsWith('.lpc') ? url.slice(0, -4) : `willian${url[0].toUpperCase()}`);
  const saved = { fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap, loadImage: SpriteSheetRegistry._loadImage };
  globalThis.fetch = async (url) => {
    await sleep(delays[ownerOf(String(url))]);
    return new Response(String(url).endsWith('.lpc') ? lpcBytes : willianFile(String(url).slice(2)));
  };
  globalThis.createImageBitmap = async () => ({ width: 4096, height: 4096, close() {} });
  SpriteSheetRegistry._loadImage = async (url) => {
    await sleep(delays[ownerOf(url)]);
    return { width: 2048, height: 2048 };
  };
  try {
    const scene = { config: { lighting: { enabled: false } } };
    return await Scene.prototype.prepareAdobeAnimateAssets.call(scene, ADOBE, LPC);
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.createImageBitmap = saved.createImageBitmap;
    SpriteSheetRegistry._loadImage = saved.loadImage;
  }
}

test('piece sheets and compiled assets come out in declaration order, however the loads finish', async () => {
  const declaredFirst = await prepareWithDelays({ first: 1, second: 15, willianA: 30, willianB: 45 });
  const declaredLast = await prepareWithDelays({ first: 60, second: 40, willianA: 20, willianB: 1 });
  for (const prepared of [declaredFirst, declaredLast]) {
    assert.deepEqual(Object.keys(prepared.spritesheetConfigs), DECLARED);
    assert.deepEqual(Object.keys(prepared.compiledAssets), DECLARED);
  }
  // The same sheets, frame for frame: the atlas gets the same input.
  for (const name of DECLARED) {
    assert.deepEqual(
      Object.keys(declaredFirst.spritesheetConfigs[name].jsonData.frames),
      Object.keys(declaredLast.spritesheetConfigs[name].jsonData.frames),
      name,
    );
  }
});

test('an asset that fails to load leaves the others in declaration order', async () => {
  const lpcBytes = lpcFixtureBytes();
  const saved = { fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap, error: console.error };
  globalThis.fetch = async (url) => (String(url) === 'missing.lpc' ? new Response('nope', { status: 404 }) : new Response(lpcBytes));
  globalThis.createImageBitmap = async () => ({ width: 4096, height: 4096, close() {} });
  console.error = () => {};
  try {
    const lpc = { first: LPC.first, missing: { url: 'missing.lpc' }, second: LPC.second };
    const prepared = await Scene.prototype.prepareAdobeAnimateAssets.call({ config: {} }, {}, lpc);
    assert.deepEqual(Object.keys(prepared.spritesheetConfigs), ['first', 'second']);
    assert.deepEqual(Object.keys(prepared.compiledAssets), ['first', 'second']);
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.createImageBitmap = saved.createImageBitmap;
    console.error = saved.error;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { MemImage, builtinsDrawn, memPng, packByName, withFetch, withMemCanvas } from './startupAtlasFixtures.mjs';

// Sheets and animations are numbered, and components store the numbers (saves, hot reload). They came in the order the
// loads finished, so after a reload a saved ant could name the "fire" sheet ("Animation 'se' not found in 'fire'").

/** A 4 x 4 picture of one grey, opaque. */
const grey = (v) => new MemImage(4, 4, new Uint8ClampedArray(64).map((_, i) => ((i & 3) === 3 ? 255 : v)));

/** Packs two textures, three sheets and two piece characters, `first` and what is named after it answered last. */
async function packed(slowFirst) {
  const sheet = (...animations) => JSON.stringify({
    frames: Object.fromEntries(animations.map((name) => [`${name}0`, { frame: { x: 0, y: 0, w: 4, h: 4 } }])),
    animations: Object.fromEntries(animations.map((name) => [name, [`${name}0`]])),
  });
  const files = {
    '/ball.png': memPng(grey(10)), '/star.png': memPng(grey(20)),
    '/car.json': sheet('drive'), '/car.png': memPng(grey(30)),
    '/car_red.json': sheet('drive'), '/car_red.png': memPng(grey(40)),
    '/bicho.json': sheet('walk', 'run'), '/bicho.png': memPng(grey(50)),
  };
  const pieces = (v) => ({ pieces: true, img: grey(v), jsonData: JSON.parse(sheet('p0', 'p1')) });
  const entry = (name) => ({ json: `/${name}.json`, png: `/${name}.png` });
  const assets = {
    ball: '/ball.png', star: '/star.png',
    // The pieces declared among the rest.
    spritesheets: { car: entry('car'), hero: pieces(60), car_red: entry('car_red'), thief: pieces(70), bicho: entry('bicho') },
  };
  const order = Object.keys(files);
  if (slowFirst) order.reverse();
  return withMemCanvas(() => withFetch(files, async () => {
    const answer = globalThis.fetch;
    globalThis.fetch = async (url) => {
      await new Promise((resolve) => { setTimeout(resolve, 3 * order.indexOf(String(url))); });
      return answer(url);
    };
    const { json } = await packByName(assets, { maxAtlasWidth: 1024, maxAtlasHeight: 1024, builtins: builtinsDrawn() });
    return { sheets: Object.keys(json.meta.proxySheets), animations: Object.keys(json.animations), frames: Object.keys(json.frames) };
  }));
}

test('the atlas follows the declared order whatever order the loads finished in', async () => {
  const atlas = await packed(false);
  assert.deepEqual(await packed(true), atlas);
  assert.deepEqual(atlas.sheets, ['car', 'hero', 'car_red', 'thief', 'bicho']);
  assert.deepEqual(atlas.animations.slice(0, 7), ['_empty', 'ball', 'star', 'car_drive', 'car_red_drive', 'bicho_walk', 'bicho_run']);
});

// B3: past 16 bits only a character's pieces. The components' texture columns (decorations, bullets, particles, meshes,
// LiquidFun) name an animation by its index in 16 bits, so the atlas puts the pieces' animations after every other one.
test('a piece character\'s animations come after every other one, the built-ins too, each group in order', async () => {
  const { animations } = await packed(false);
  const pieces = ['hero_p0', 'hero_p1', 'thief_p0', 'thief_p1'];
  assert.deepEqual(animations.slice(-4), pieces);
  assert.ok(animations.indexOf('_white') > animations.indexOf('bicho_run'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The demos for several with a page of their own: each one's scene has something for the other players to see, and takes a message
// from a page that sends rubbish; and its page says, where whoever reads it learns how, in which database the players meet.

const WEED = (await import('../../src/index.js')).default;
globalThis.WEED = WEED;
const DEMOS = ['ballsMultiplayerScene', 'destructibleTerrainMultiplayerScene'];
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('each has a scene with a class the other players see', async () => {
  for (const demo of DEMOS) {
    const made = Object.values(await import(`../${demo}/${demo}.js`));
    const columns = made.filter((C) => C.prototype instanceof WEED.Component)
      .flatMap((C) => Object.entries(C.ARRAY_SCHEMA).map(([field, Type]) => (C[field] = new Type(4))));
    const scenes = made.filter((C) => C.prototype instanceof WEED.Scene);
    assert.equal(scenes.length, 1, 'one scene a module: a client loads it by its URL alone');
    const [PlayedScene] = scenes;
    assert.ok(PlayedScene.entities.some(([C]) => Boolean(C.networkSync)));
    const scene = Object.assign(Object.create(PlayedScene.prototype), { flags: [0, 1] });
    if (!scene.obey) continue; // it takes none
    for (const order of [null, undefined, 7, 'x', {}, { x: 'a', y: 1 }, { x: 1 }, { units: new Int32Array([-5, 1e9, 3]), x: 1, y: 1, aim: 'x' }]) {
      for (const player of [1, 3]) assert.doesNotThrow(() => scene.obey(order, player));
      assert.ok(columns.every((column) => column.every(Number.isFinite)), JSON.stringify(order));
    }
  }
});

test("each demo's page is on the menu, and writes the database its players meet in", () => {
  const menu = read('menu.js');
  for (const demo of DEMOS) {
    assert.ok(menu.includes(`page: '${demo}/'`), demo);
    assert.match(read(`${demo}/index.html`), /src="play\.js"/);
    assert.ok(read(`${demo}/play.js`).includes(`new URL('./${demo}.js', import.meta.url)`), demo);
    assert.ok(existsSync(new URL(`../${demo}/${demo}.js`, import.meta.url)), demo);
  }
  for (const page of [...DEMOS, 'warScene']) assert.match(read(`${page}/play.js`), /firebase: \{ databaseURL: 'https:\/\/[a-z0-9-]+\.firebaseio\.com' \}/, page);
});

test("the room's styles are its own: the debug bar and a game's own panels have buttons in that page too", () => {
  const css = read('network/room.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@'));
  const each = selectors.flatMap((s) => s.replaceAll('(#room, #panel)', '(#room;#panel)').split(/,\s*/));
  const loose = each.filter((s) => !/^(#|:root$|html$|body$|canvas$|:where\(#room;#panel\) )/.test(s));
  assert.deepEqual(loose, []);
});

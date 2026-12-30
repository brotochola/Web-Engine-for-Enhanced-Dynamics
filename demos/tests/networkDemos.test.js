import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The demos for several players: each one's scene has something for the others to see, and takes a message from a page that sends
// rubbish; it is an entry of the menu like any other, with its `multiplayer`; and the menu and Red Harvest's page say, where whoever
// reads them learns how, in which database the players meet.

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

test('each is on the menu by its module, with how many play and a size among those it offers', () => {
  const menu = read('menu.js');
  for (const demo of DEMOS) {
    const entry = menu.match(new RegExp(`url: '/demos/${demo}/${demo}\\.js', multiplayer: \\{([^}]*)\\}`))?.[1];
    assert.ok(entry, demo);
    const { maxPlayers, says, controls, param, sizes, size, unit } = new Function(`return {${entry}}`)();
    assert.ok(maxPlayers >= 2 && says && controls && unit, demo);
    assert.ok(sizes.includes(size), demo);
    assert.match(read(`${demo}/${demo}.js`), new RegExp(`number\\('${param}'`), `${demo} reads ?${param}`);
  }
});

test('the menu and Red Harvest write the database where their players meet, and the scenes that a room may play', () => {
  for (const page of ['menu.js', 'warScene/play.js']) {
    assert.match(read(page), /firebase: \{ databaseURL: 'https:\/\/[a-z0-9-]+\.firebaseio\.com' \}/, page);
    assert.match(read(page), /new (WEED\.)?GameEngine\(\{[^]*?^\s+scenes(,|: \[)/m, page);
  }
});

test("the room's styles are its own: the menu, the debug bar and a game's own panels are in that page too", () => {
  const css = read('network/room.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@'));
  const each = selectors.flatMap((s) => s.replaceAll('(#room, #panel)', '(#room;#panel)').split(/,\s*/));
  const loose = each.filter((s) => !/^(#|:where\(#room;#panel\) )/.test(s));
  assert.deepEqual(loose, []);
});

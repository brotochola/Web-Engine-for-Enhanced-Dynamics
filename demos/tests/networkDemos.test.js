import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import '../../tests/helpers/registerWebRoot.mjs';

// The games of demos/network/: each scene the room offers is there, has something for the other player to see, and takes a
// message from a page that sends rubbish.

const WEED = (await import('../../src/index.js')).default;
globalThis.WEED = WEED;
const room = readFileSync(new URL('../network/room.js', import.meta.url), 'utf8');
const files = [...room.matchAll(/url: at\('([^']+)'\)/g)].map((m) => new URL(m[1], new URL('../network/room.js', import.meta.url)));

test('every game of the room is a scene with a class the other player sees', async () => {
  assert.equal(files.length, 4);
  for (const file of files) {
    assert.ok(existsSync(fileURLToPath(file)), file.href);
    const made = Object.values(await import(file.href));
    const columns = made.filter((C) => C.prototype instanceof WEED.Component)
      .flatMap((C) => Object.entries(C.ARRAY_SCHEMA).map(([field, Type]) => (C[field] = new Type(4))));
    const scenes = made.filter((C) => C.prototype instanceof WEED.Scene);
    assert.equal(scenes.length, 1, 'one scene a module: a client loads it by its URL alone');
    const [PlayedScene] = scenes;
    assert.ok(PlayedScene.entities.some(([C]) => Boolean(C.networkSync)));
    const scene = Object.assign(Object.create(PlayedScene.prototype), { flags: [0, 1] });
    if (!scene.obey) continue; // it takes none
    for (const order of [null, undefined, 7, 'x', {}, { x: 'a', y: 1 }, { x: 1 }, { x: 1, y: 1, fromX: {}, fromY: 2 }, { units: [1, 2], x: 1, y: 1 },
      { units: new Int32Array([-5, 1e9, 3]), x: 1, y: 1, aim: 'x' }]) {
      for (const player of [1, 3]) assert.doesNotThrow(() => scene.obey(order, player));
      assert.ok(columns.every((column) => column.every(Number.isFinite)), JSON.stringify(order));
    }
  }
});

test("the room's styles are its own: the debug bar and a game's own panels have buttons in that page too", () => {
  const css = readFileSync(new URL('../network/room.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@'));
  const each = selectors.flatMap((s) => s.replaceAll('(#room, #panel)', '(#room;#panel)').replaceAll('[type="radio"], ', '').split(/,\s*/));
  const loose = each.filter((s) => !/^(#|:root$|html$|body$|canvas$|:where\(#room;#panel\) )/.test(s));
  assert.deepEqual(loose, []);
});

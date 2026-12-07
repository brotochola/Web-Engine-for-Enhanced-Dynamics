import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../../tests/helpers/registerWebRoot.mjs';

// docs/guide/FIRST_GAME.md walks through this file; the guide's examples must run.
// (Played end to end in Chromium when it was written: pickup, hits, game over, restart.)

const url = new URL('../../docs/guide/first-game/coinRushScene.js', import.meta.url);
globalThis.WEED = (await import('../../src/index.js')).default; // the scene uses the page's global WEED
const { CoinRushScene } = await import(url.href);
const { GameObject } = await import('../../src/core/gameObject.js');
const { warnMissingListenerTags } = await import('../../src/util/listenerTags.js');

test('Coin Rush registers without a missing-tag warning', () => {
  const warnings = [];
  const registered = CoinRushScene.entities.map(([C]) => ({ class: C, components: GameObject._collectComponents(C) }));
  warnMissingListenerTags(registered, GameObject, (m) => warnings.push(m));
  assert.deepEqual(warnings, []);
});

test('every class the game sends a message to is in the scene and has its own onMessage', () => {
  const src = readFileSync(url, 'utf8');
  const byName = new Map(CoinRushScene.entities.map(([C]) => [C.name, C]));
  byName.set(CoinRushScene.name, CoinRushScene);
  const receivers = new Set([...src.matchAll(/(\w+)\.send(?:Fast)?\(/g)].map((m) => m[1]));
  assert.deepEqual([...receivers].sort(), ['Coin', 'CoinRushScene', 'Player']);
  for (const name of receivers) {
    assert.ok(Object.hasOwn(byName.get(name).prototype, 'onMessage'), `${name} has no onMessage`);
  }
});

test('the scene keeps the score from the coins it hears about, and goes on to the next level', () => {
  const scene = Object.create(CoinRushScene.prototype);
  Object.assign(scene, { level: 1, score: 0, coinsLeft: 2, dead: false });
  const next = [];
  scene.next = (data) => next.push(data);
  scene.onMessage({ event: 'coin' });
  assert.deepEqual([scene.score, scene.coinsLeft, next.length], [1, 1, 0]);
  scene.onMessage({ event: 'coin' });
  assert.deepEqual(next, [{ level: 2, score: 2 }]);
  scene.onMessage({ event: 'died' });
  assert.equal(scene.dead, true);
});

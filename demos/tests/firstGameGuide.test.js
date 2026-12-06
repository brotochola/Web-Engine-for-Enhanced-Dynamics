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

test('static messages lists the names the code sends, and only those', () => {
  const src = readFileSync(url, 'utf8');
  const used = new Set();
  for (const m of src.matchAll(/sendTo\([^,]+,\s*'([^']+)'/g)) used.add(m[1]);
  assert.ok(used.size >= 2, `found ${[...used]}`);
  for (const name of used) assert.ok(CoinRushScene.messages.includes(name), `'${name}' is not declared`);
  for (const name of CoinRushScene.messages) assert.ok(used.has(name), `'${name}' is declared but never sent`);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import '../../tests/helpers/registerWebRoot.mjs';

// The LPC Light Lab (demos/lpcLightLabScene): what the mouse grabs, the street lamp's light on its drawn bulb, the
// character's file and the actions its automatic mode plays, and the sun the panel drives. The light and the shadows
// themselves are seen in Chromium.

const { decodeLpc } = await import('../../src/core/lpcFile.js');
const { lpcPieceAsset } = await import('../../src/core/animationClips.js');
const {
  HANGING_LIGHT_HEIGHT, LpcLightLabScene, POST_LIGHT_HEIGHT, pickNearest,
} = await import('../../demos/lpcLightLabScene/lpcLightLabScene.js');

test('a post is grabbed along its upright, a hanging light at its bulb, the nearest within the radius', () => {
  const post = { name: 'post', x: 100, y: 200, drawnBottom: 0, drawnTop: 110 };
  const hanging = { name: 'hanging', x: 300, y: 200, drawnBottom: 60, drawnTop: 60 };
  assert.equal(pickNearest([post, hanging], 104, 150, 16)?.name, 'post'); // halfway up the post
  assert.equal(pickNearest([post, hanging], 100, 205, 16)?.name, 'post'); // just below its foot
  assert.equal(pickNearest([post, hanging], 302, 141, 16)?.name, 'hanging'); // its bulb, 60 px up
  assert.equal(pickNearest([post, hanging], 300, 200, 16), null); // under a hanging light there is nothing to grab
  assert.equal(pickNearest([post, hanging], 140, 150, 16), null);
  const near = { name: 'near', x: 108, y: 150, drawnBottom: 0, drawnTop: 0 };
  assert.equal(pickNearest([post, near], 107, 150, 16)?.name, 'near');
});

test('the street lamp\'s light stands on the bulb its picture draws, 110 px above the foot', () => {
  const { heightScaleY } = LpcLightLabScene.config.camera;
  assert.ok(Math.abs(POST_LIGHT_HEIGHT * heightScaleY - 110) < 1e-9);
  assert.ok(HANGING_LIGHT_HEIGHT > 0);
});

test('the character loads with every action, and has the ones the automatic mode plays', async () => {
  const entries = Object.entries(LpcLightLabScene.assets.LpcCharacters);
  assert.equal(entries.length, 1);
  const [name, entry] = entries[0];
  assert.equal(name, 'm01'); // no ?char= here
  assert.equal(entry.excludedActions, undefined);
  const { doc } = await decodeLpc(readFileSync(new URL(`../img/lpc/${name}.lpc`, import.meta.url)));
  const actions = lpcPieceAsset(name, doc, []).lpcActions;
  for (const action of ['idle', 'walk', 'jump']) assert.ok(actions.includes(action), `${name} has ${action}`);
});

test('the panel drives the sun: no day cycle moves it', () => {
  const { sun } = LpcLightLabScene.config.lighting;
  assert.equal(sun.enabled, true);
  assert.equal(sun.dayCycle.enabled, false);
});

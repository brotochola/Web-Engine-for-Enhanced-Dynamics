// The render queue's texture metadata built by atlas/textureMetadata.js (Scene.buildTextureMetadata's body, moved with
// the atlas's other page work) is what the scene's method builds, for an atlas with proxy sheets and chunks.
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { buildTextureMetadata } from '../../src/core/atlas/textureMetadata.js';
import { Scene, loadScenePage } from '../../src/core/scene.js';
import { installAtlas } from '../helpers/atlas.mjs';
// SST-14: the page's side of a Scene (Scene.init loads it; these tests call its methods without an init).
await loadScenePage();

/** A bigAtlas of 300 animations (past 255: u16 states), a walker sheet, some animations of several frames. */
function install() {
  const animations = {};
  const frames = {};
  for (let k = 0; k < 300; k++) {
    const n = 1 + (k % 3);
    animations[`a${k}`] = [];
    for (let f = 0; f < n; f++) {
      frames[`a${k}_${f}`] = { frame: { x: f, y: k, w: 1 + f, h: 2 + (k % 5) }, sourceSize: { w: 3 + f, h: 4 } };
      animations[`a${k}`].push(`a${k}_${f}`);
    }
  }
  installAtlas({ animations, frames, sheets: { walker: { animations: { go: ['a1_0', 'a2_1'] } } } });
}

test('the texture metadata: the module builds what Scene.buildTextureMetadata builds', () => {
  install();
  const want = Scene.prototype.buildTextureMetadata.call({});
  const got = buildTextureMetadata(SpriteSheetRegistry);
  assert.deepEqual(got, want);
  assert.equal(got.totalFrames, 100 * (1 + 2 + 3) + 2);
  assert.ok(Object.keys(got.proxyToGlobalAnim).length >= 2, 'bigAtlas and the walker');
});

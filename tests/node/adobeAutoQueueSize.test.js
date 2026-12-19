// N-73: the sprite instances count Adobe Animate pieces. The scene sizes the instance regions (reserveBox2dBlock,
// createSharedBuffers) long before AdobeAnimRegistry fills (after the atlas), so it reads the assets init compiled
// (Scene._pieceCharacters); with neither, a character got one instance and its pieces ran out of room. E-678: a character
// is one queue row (the GPU expands it), so the queue's rows count it once and only the instances count its layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { AdobeAnimCompiler } from '../../src/util/adobeAnimCompiler.js';
import {
  computeAutoMaxVisibleRenderables, resolveMaxSpriteInstances, resolveMaxVisibleRenderables,
} from '../../src/util/sceneSharedBuffers.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function willian() {
  const dir = path.join(repoRoot, 'demos/fla/willian/willian2');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, ''));
  return AdobeAnimCompiler.compile('willian', read('Animation.json'), read('spritemap1.json'));
}

class Character {}
class Prop {}

function scene(characters) {
  return {
    totalEntityCount: 1010,
    registeredClasses: [
      { class: Character, count: 10, components: [SpriteRenderer, AdobeAnimComponent] },
      { class: Prop, count: 1000, components: [SpriteRenderer] },
    ],
    config: { renderer: {}, lighting: { enabled: false } },
    _pieceCharacters: characters,
  };
}

test('the sprite instances count the pieces of the assets init compiled; the queue a row a character', () => {
  AdobeAnimRegistry.clearForSceneUnload();
  const asset = willian();
  let most = 1;
  for (const c of asset.framePieceCount) if (c > most) most = c;
  assert.ok(most > 1, `the demo character draws ${most} pieces in its largest frame`);

  assert.equal(resolveMaxSpriteInstances(scene({})), 1010, 'with nothing compiled yet: an instance a character');
  const s = scene({ willian: asset });
  assert.equal(computeAutoMaxVisibleRenderables(s), 1010, 'a queue row a character');
  assert.equal(resolveMaxSpriteInstances(s), 1010 + 10 * (most - 1), 'every piece of the largest frame');
  resolveMaxVisibleRenderables(s);
  assert.equal(s.config.renderer.maxVisibleRenderables, 1010, 'the rows the scene keeps');
});

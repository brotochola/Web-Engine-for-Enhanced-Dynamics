import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimCompiler } from '../../src/util/adobeAnimCompiler.js';
import {
  MAX_PIECE_CLIPS, MAX_PIECE_LAYERS, assertEntityLimit, assertNoSpriteWithPieces, assertPieceLimits, assertSceneLoadLimits,
} from '../../src/util/sceneLoadLimits.js';

// The sprite pipeline's load errors (the owner, 2026-12-01): a scene past a limit does not load, and says what it holds.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function willian() {
  const dir = path.join(repoRoot, 'demos/fla/willian/willian2');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, ''));
  return AdobeAnimCompiler.compile('willian', read('Animation.json'), read('spritemap1.json'));
}

/** A piece asset with `clips` clips of one frame each, `layers` layers in it. */
function pieceAsset(clips, layers = 4) {
  return {
    clipNames: Array.from({ length: clips }, (_, i) => `clip${i}`),
    clipFrameStart: new Uint32Array(clips),
    clipFrameCount: new Uint16Array(clips).fill(1),
    clipFrameRate: new Float32Array(clips).fill(24),
    framePieceCount: Uint16Array.of(layers),
  };
}

test('more than 1 048 575 entities is a load error naming the biggest pools', () => {
  class Boid {}
  class Rock {}
  class Tree {}
  const scene = (total) => ({
    totalEntityCount: total,
    registeredClasses: [
      { class: Boid, count: 700000, components: [] },
      { class: Rock, count: 400000, components: [] },
      { class: Tree, count: 10, components: [] },
    ],
  });
  assert.doesNotThrow(() => assertEntityLimit(scene(1048575)));
  assert.throws(() => assertEntityLimit(scene(1048576)), (e) => {
    assert.match(e.message, /declares 1 048 576 entities \(Boid x 700 000, Rock x 400 000, Tree x 10\)/);
    assert.match(e.message, /more than the engine's 1 048 575 entity ids/);
    assert.match(e.message, /Lower the pools in static entities/);
    return true;
  });
});

test('an entity class with a SpriteRenderer and a piece character is a load error: a child GameObject instead', () => {
  class Hero {}
  class Wizard {}
  class Prop {}
  const scene = (components) => ({ registeredClasses: [{ class: Prop, count: 5, components: [SpriteRenderer] }, { class: Hero, count: 1, components }] });
  assert.doesNotThrow(() => assertNoSpriteWithPieces(scene([AdobeAnimComponent])), 'a piece character alone');
  assert.doesNotThrow(() => assertNoSpriteWithPieces(scene([SpriteRenderer])), 'a sprite alone');
  assert.throws(() => assertNoSpriteWithPieces(scene([SpriteRenderer, AdobeAnimComponent])),
    /entity class "Hero" has both a SpriteRenderer and AdobeAnimComponent.*Put the sprite on a child GameObject/);
  assert.throws(() => assertNoSpriteWithPieces({ registeredClasses: [{ class: Wizard, count: 1, components: [LpcAnimComponent, SpriteRenderer] }] }),
    /entity class "Wizard" has both a SpriteRenderer and LpcAnimComponent/);
});

test('more than 32 768 piece clips in all is a load error naming the assets that hold them', () => {
  assert.doesNotThrow(() => assertPieceLimits({ a: pieceAsset(MAX_PIECE_CLIPS - 8), b: pieceAsset(8) }), 'exactly the most');
  assert.throws(() => assertPieceLimits({ a: pieceAsset(MAX_PIECE_CLIPS - 8), b: pieceAsset(9) }), (e) => {
    assert.match(e.message, /32 769 clips in all \(a: 32 760, b: 9\), more than the 32 768 the engine numbers/);
    return true;
  });
  assert.doesNotThrow(() => assertPieceLimits(null));
});

test('a frame of more than 255 layers is a load error naming the clip', () => {
  assert.doesNotThrow(() => assertPieceLimits({ big: pieceAsset(2, MAX_PIECE_LAYERS) }), '255 is the most');
  assert.throws(() => assertPieceLimits({ big: pieceAsset(2, MAX_PIECE_LAYERS + 1) }),
    /clip "clip0" of piece asset "big" draws 256 layers in one frame, more than the 255 a character can draw/);
  // A clip with no frame rate draws nothing, so its frames do not count.
  const quiet = pieceAsset(1, 300);
  quiet.clipFrameRate[0] = 0;
  assert.doesNotThrow(() => assertPieceLimits({ quiet }));
});

test('the demo\'s own Adobe character is under every limit', () => {
  class Dancer {}
  const scene = {
    totalEntityCount: 12,
    registeredClasses: [{ class: Dancer, count: 12, components: [AdobeAnimComponent] }],
    _preparedAdobeAssets: { compiledAssets: { willian: willian() } },
  };
  assert.doesNotThrow(() => assertSceneLoadLimits(scene));
});

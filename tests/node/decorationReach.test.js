// N-141: a decoration drawn from its foot (a tree, a wall piece) reaches past its position by up to the far corner of
// its sprite, so a cull that reads one point a decoration misses it at the bottom edge with its top still on screen. The
// pool keeps the largest reach any decoration has from its position to the far corner of its sprite
// (DecorationPool.noteReach, at spawn and on a change of scale, anchor, texture or offset), and the culls pad with it
// (DecorationPool.maxReach()).
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { Decoration } from '../../src/core/decoration.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { installAtlas } from '../helpers/atlas.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

/** A texture 200 x 600 px for every id the test uses (0 to 7 of its bigAtlas). */
function withTextureSize(fn) {
  const names = Array.from({ length: 8 }, (_, k) => `tree${k}`);
  installAtlas({
    animations: Object.fromEntries(names.map((name) => [name, 1])),
    frames: Object.fromEntries(names.map((name) => [name, { w: 200, h: 600 }])),
  });
  try {
    return fn();
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
}

test('N-141: a decoration\'s reach is its sprite\'s far corner from its anchor, plus its draw offset', () =>
  withTextureSize(() => {
    buildPoolScene({ decorations: 64 });
    const i = 5;
    DecorationComponent.textureId[i] = 3;
    DecorationComponent.anchorX[i] = 0.5;
    DecorationComponent.anchorY[i] = 1;
    DecorationComponent.scaleX[i] = -2; // a flip reaches as far
    DecorationComponent.scaleY[i] = 2;
    DecorationComponent.offsetX[i] = 3;
    DecorationComponent.offsetY[i] = 4;
    assert.equal(DecorationPool.decorationReach(i), Math.sqrt(200 * 200 + 1200 * 1200) + 5);
  }));

test('N-141: a spawn raises the pad to its reach; growing it raises the pad again; despawnAll resets it', () =>
  withTextureSize(() => {
    buildPoolScene({ decorations: 64 });
    assert.equal(DecorationPool.maxReach(), 0, 'no decoration, no reach');
    // Anchored at its foot (the default), 600 px tall.
    const tree = DecorationPool.spawn({ x: 1000, y: 5300, sway: false });
    assert.ok(tree >= 0);
    assert.equal(DecorationPool.maxReach(), Math.ceil(Math.sqrt(100 * 100 + 600 * 600)));
    Decoration.get(tree).scaleY = 2; // 1 200 px tall
    assert.equal(DecorationPool.maxReach(), Math.ceil(Math.sqrt(100 * 100 + 1200 * 1200)));
    Decoration.get(tree).scaleY = 1;
    assert.equal(DecorationPool.maxReach(), Math.ceil(Math.sqrt(100 * 100 + 1200 * 1200)), 'never lowered');
    DecorationPool.despawnAll();
    assert.equal(DecorationPool.maxReach(), 0, 'no decoration, no reach');
  }));

import test from 'node:test';
import assert from 'node:assert/strict';

import { ATLAS_FRAME_IDS_MAX, AdobeAnimCompiler } from '../../src/util/adobeAnimCompiler.js';

// A piece's texture id is a 16-bit global frame id: past 65 535 frames in the big atlas it would wrap and a character
// would draw another's pieces, so finalizeTextureIds (which gives the ids) refuses the atlas.

/**
 * A registry stand-in: a big atlas whose animations hold `frames[name]` frames each, and a proxy sheet per entry of
 * `sheets` (name -> the animation names it put there, as SpriteSheetRegistry's proxies keep them).
 */
function registry(frames, sheets) {
  const animations = {};
  const indexToName = {};
  let index = 0;
  for (const [name, frameCount] of Object.entries(frames)) {
    animations[name] = { index, frameCount, frames: [] };
    indexToName[index++] = name;
  }
  const spritesheets = new Map([['bigAtlas', { animations, indexToName, totalAnimations: index }]]);
  for (const [sheet, names] of Object.entries(sheets)) {
    spritesheets.set(sheet, { isProxy: true, animations: Object.fromEntries(names.map((n) => [n, { prefixedName: `${sheet}_${n}` }])) });
  }
  return {
    spritesheets,
    getBigAtlasAnimName: (sheet, anim) => spritesheets.get(sheet)?.animations?.[anim]?.prefixedName ?? null,
  };
}

const asset = (names) => ({ pieceSpriteNames: names });

test('a big atlas of 65 535 frames gives each piece the first frame of its sprite', () => {
  const reg = registry({ hero_head: 40000, hero_body: 25534, hero_hand: 1 }, { hero: ['head', 'body', 'hand'] });
  // 40 000 + 25 534 + 1 = 65 535 frames: ids 0 to 65 534
  const out = AdobeAnimCompiler.finalizeTextureIds(asset(['head', 'body', 'hand']), 'hero', reg);
  assert.deepEqual([...out.pieceTextureId], [0, 40000, 65534]);
  assert.equal(ATLAS_FRAME_IDS_MAX, 65535);
});

test('a big atlas of 65 536 frames or more is a load error: how many, and which sheets hold them', () => {
  const reg = registry(
    { crowd_a: 50000, crowd_b: 10000, hero_head: 5000, hero_body: 536 },
    { crowd: ['a', 'b'], hero: ['head', 'body'] },
  );
  assert.throws(() => AdobeAnimCompiler.finalizeTextureIds(asset(['head']), 'hero', reg), (e) => {
    assert.match(e.message, /the atlas holds 65536 frames \(crowd: 60000, hero: 5536\)/);
    assert.match(e.message, /more than the 65535 a frame id of 16 bits names/);
    assert.match(e.message, /another frame's pieces/);
    return true;
  });
});

test('the load error names no bigAtlas chunk sheet: a chunk lists animations a proxy sheet already holds', () => {
  const reg = registry({ crowd_a: 50000, crowd_b: 10000, hero_head: 5536 }, { crowd: ['a', 'b'], hero: ['head'] });
  // ED-74: a registered chunk lists bigAtlas's animations past its first 256 by their own names.
  reg.spritesheets.set('bigAtlas@1', { isProxy: true, animations: { crowd_a: { prefixedName: 'crowd_a' }, crowd_b: { prefixedName: 'crowd_b' } } });
  assert.throws(() => AdobeAnimCompiler.finalizeTextureIds(asset(['head']), 'hero', reg), (e) => {
    assert.match(e.message, /the atlas holds 65536 frames \(crowd: 60000, hero: 5536\)/);
    return true;
  });
});

test('an animation of no frames counts one, as the ids do', () => {
  const reg = registry({ s_a: 0 }, { s: ['a'] });
  const out = AdobeAnimCompiler.finalizeTextureIds(asset(['a']), 's', reg);
  assert.deepEqual([...out.pieceTextureId], [0]);
});

// The same id on the sprite side: a scene without a piece character wrapped it too.
test('registering a big atlas of 65 536 frames is a load error naming the sheets, whatever the scene draws', async () => {
  const { SpriteSheetRegistry } = await import('../../src/core/spriteSheetRegistry.js');
  const frames = (n) => Array.from({ length: n }, (_, i) => `f${i}`);
  const json = (crowd, hero) => ({
    frames: {},
    animations: { crowd_walk: frames(crowd), hero_idle: frames(hero) },
    meta: { proxySheets: {
      crowd: { isProxy: true, animations: { walk: { prefixedName: 'crowd_walk' } } },
      hero: { isProxy: true, animations: { idle: { prefixedName: 'hero_idle' } } },
    } },
  });
  try {
    assert.doesNotThrow(() => SpriteSheetRegistry.register('bigAtlas', json(60000, 5535)), '65 535 frames');
    assert.throws(() => SpriteSheetRegistry.register('bigAtlas', json(60000, 5536)), (e) => {
      assert.match(e.message, /the atlas holds 65536 frames \(crowd: 60000, hero: 5536\)/);
      assert.match(e.message, /more than the 65535 a frame id of 16 bits names: a sprite would draw another frame/);
      return true;
    });
    // Another sheet's own registration is not the atlas.
    assert.doesNotThrow(() => SpriteSheetRegistry.register('lpc', json(60000, 5536)));
  } finally {
    SpriteSheetRegistry.spritesheets.clear();
  }
});

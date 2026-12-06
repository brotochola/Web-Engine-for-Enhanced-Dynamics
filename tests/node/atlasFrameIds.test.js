import test from 'node:test';
import assert from 'node:assert/strict';

import { ATLAS_FRAME_IDS_MAX, AdobeAnimCompiler } from '../../src/util/adobeAnimCompiler.js';

// A piece's texture id is a global frame id of 20 bits (B3: frameIds.js ATLAS_FRAME_IDS_MAX, 2^20 - 1 frames): past it
// a character would draw another's pieces, so finalizeTextureIds (which gives the ids) refuses the atlas.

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

test('a big atlas of 1 048 575 frames gives each piece the first frame of its sprite', () => {
  const reg = registry({ hero_head: 1000000, hero_body: 48574, hero_hand: 1 }, { hero: ['head', 'body', 'hand'] });
  // 1 000 000 + 48 574 + 1 = 1 048 575 frames: ids 0 to 1 048 574, past 16 bits
  const out = AdobeAnimCompiler.finalizeTextureIds(asset(['head', 'body', 'hand']), 'hero', reg);
  assert.deepEqual([...out.pieceTextureId], [0, 1000000, 1048574]);
  assert.equal(ATLAS_FRAME_IDS_MAX, 2 ** 20 - 1, 'the last id + 1 fits 20 bits');
});

test('a big atlas of 1 048 576 frames or more is a load error: how many, and which sheets hold them', () => {
  const reg = registry(
    { crowd_a: 1000000, crowd_b: 43040, hero_head: 5000, hero_body: 536 },
    { crowd: ['a', 'b'], hero: ['head', 'body'] },
  );
  assert.throws(() => AdobeAnimCompiler.finalizeTextureIds(asset(['head']), 'hero', reg), (e) => {
    assert.match(e.message, /the atlas holds 1048576 frames \(crowd: 1043040, hero: 5536\)/);
    assert.match(e.message, /more than the 1048575 a frame id of 20 bits names/);
    assert.match(e.message, /another frame's pieces/);
    return true;
  });
});

test('the load error names no bigAtlas chunk sheet: a chunk lists animations a proxy sheet already holds', () => {
  const reg = registry({ crowd_a: 1000000, crowd_b: 43040, hero_head: 5536 }, { crowd: ['a', 'b'], hero: ['head'] });
  // ED-74: a registered chunk lists bigAtlas's animations past its first 256 by their own names.
  reg.spritesheets.set('bigAtlas@1', { isProxy: true, animations: { crowd_a: { prefixedName: 'crowd_a' }, crowd_b: { prefixedName: 'crowd_b' } } });
  assert.throws(() => AdobeAnimCompiler.finalizeTextureIds(asset(['head']), 'hero', reg), (e) => {
    assert.match(e.message, /the atlas holds 1048576 frames \(crowd: 1043040, hero: 5536\)/);
    return true;
  });
});

test('an animation of no frames counts one, as the ids do', () => {
  const reg = registry({ s_a: 0 }, { s: ['a'] });
  const out = AdobeAnimCompiler.finalizeTextureIds(asset(['a']), 's', reg);
  assert.deepEqual([...out.pieceTextureId], [0]);
});

// The same id on the sprite side: a scene without a piece character wrapped it too.
test('registering a big atlas of 1 048 576 frames is a load error naming the sheets, whatever the scene draws', async () => {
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
    assert.doesNotThrow(() => SpriteSheetRegistry.register('bigAtlas', json(1043040, 5535)), '1 048 575 frames');
    assert.throws(() => SpriteSheetRegistry.register('bigAtlas', json(1043040, 5536)), (e) => {
      assert.match(e.message, /the atlas holds 1048576 frames \(crowd: 1043040, hero: 5536\)/);
      assert.match(e.message, /more than the 1048575 a frame id of 20 bits names: a sprite would draw another frame/);
      return true;
    });
    // Another sheet's own registration is not the atlas.
    assert.doesNotThrow(() => SpriteSheetRegistry.register('lpc', json(1043040, 5536)));
  } finally {
    SpriteSheetRegistry.spritesheets.clear();
  }
});

// B3: past 16 bits only a character's pieces. The components' texture columns (decorations, bullets, particles, meshes,
// LiquidFun) name an animation by its index in 16 bits, so the atlas puts the pieces' animations after every other one.
test('the atlas puts a piece character\'s animations after every other one, the built-ins too, each group in order', async () => {
  const { putPiecesLast } = await import('../../src/core/atlas/atlasBuild.js');
  const animations = { trees_oak: ['o'], w01_p0: ['a'], w01_p1: ['b'], rati_p0: ['c'], props_lamp: ['l'], _white: ['_white'] };
  const proxySheets = {
    trees: { animations: { oak: { prefixedName: 'trees_oak' } } },
    w01: { animations: { p0: { prefixedName: 'w01_p0' }, p1: { prefixedName: 'w01_p1' } } },
    rati: { animations: { p0: { prefixedName: 'rati_p0' } } },
    props: { animations: { lamp: { prefixedName: 'props_lamp' } } },
  };
  putPiecesLast({ trees: {}, w01: { pieces: true }, rati: { pieces: true }, props: {} }, animations, proxySheets);
  assert.deepEqual(Object.keys(animations), ['trees_oak', 'props_lamp', '_white', 'w01_p0', 'w01_p1', 'rati_p0']);
  putPiecesLast({ trees: {} }, animations, proxySheets);
  assert.deepEqual(Object.keys(animations), ['trees_oak', 'props_lamp', '_white', 'w01_p0', 'w01_p1', 'rati_p0'], 'no piece sheet: as it was');
});

test('every animation but the pieces\' fits the 16-bit texture columns, or the atlas does not load', async () => {
  const { assertColumnAnimations, COLUMN_ANIMATION_INDEX_MAX } = await import('../../src/core/atlas/frameIds.js');
  assert.equal(COLUMN_ANIMATION_INDEX_MAX, 0xfffe, '0xffff is a mesh\'s MESH_NO_TEXTURE');
  const animations = {};
  for (let i = 0; i <= COLUMN_ANIMATION_INDEX_MAX; i++) animations[`s_${i}`] = [`f${i}`];
  const pieces = new Set();
  for (let i = 0; i < 70000; i++) {
    animations[`w01_${i}`] = [`p${i}`];
    pieces.add(`w01_${i}`);
  }
  assert.doesNotThrow(() => assertColumnAnimations({ animations }, pieces), '65 535 sheet animations, then 70 000 pieces');
  animations._white = ['_white'];
  assert.throws(() => assertColumnAnimations({ animations }, pieces), /bigAtlas animation 135535 \("_white"\) is past the 65534/);
});

test('a piece named as a component\'s texture past the 16-bit column resolves to none, with a warning', async () => {
  const { SpriteSheetRegistry } = await import('../../src/core/spriteSheetRegistry.js');
  const animations = {};
  for (let i = 0; i < 0xffff + 2; i++) animations[`a${i}`] = { index: i, frameCount: 1, frames: [`f${i}`] };
  const warn = console.warn;
  const said = [];
  console.warn = (m) => said.push(m);
  try {
    SpriteSheetRegistry.spritesheets.set('bigAtlas', { name: 'bigAtlas', animations, indexToName: {}, totalAnimations: 0xffff + 2 });
    assert.equal(SpriteSheetRegistry.getAnimationIndex('bigAtlas', 'a65534'), 65534);
    assert.equal(SpriteSheetRegistry.getAnimationIndex('bigAtlas', 'a65535'), undefined);
    assert.equal(SpriteSheetRegistry.getTextureId('a65536'), 0);
    assert.equal(said.length, 2);
  } finally {
    console.warn = warn;
    SpriteSheetRegistry.spritesheets.clear();
  }
});

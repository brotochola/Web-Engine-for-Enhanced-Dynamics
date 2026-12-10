import test from 'node:test';
import assert from 'node:assert/strict';

import { atlasTablesOf } from '../../src/core/atlas/atlasTables.js';
import { ATLAS_FRAME_IDS_MAX, COLUMN_ANIMATION_INDEX_MAX, assertAtlasFrameIds, assertColumnAnimations } from '../../src/core/atlas/frameIds.js';
import { buildTextureMetadata } from '../../src/core/atlas/textureMetadata.js';
import { putPiecesLast } from '../../src/core/atlas/atlasBuild.js';
import { resolvePieceTextures } from '../../src/core/pieceAssets.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { atlasJson, installAtlasJson } from '../helpers/atlas.mjs';

// A piece's texture id is a global frame id of 20 bits (B3: frameIds.js ATLAS_FRAME_IDS_MAX, 2^20 - 1 frames): past it a
// character would draw another's pieces and a sprite another frame, so such an atlas does not load.

/** An atlas of sheets whose animations show `sheets[sheet][animation]` frames each, all of them one picture. */
function atlasOf(sheets) {
  const animations = {};
  const proxySheets = {};
  for (const [sheet, counts] of Object.entries(sheets)) {
    proxySheets[sheet] = { animations: {} };
    Object.entries(counts).forEach(([name, count], index) => {
      animations[`${sheet}_${name}`] = new Array(count).fill('one');
      proxySheets[sheet].animations[name] = { index, prefixedName: `${sheet}_${name}` };
    });
  }
  return atlasTablesOf({ frames: { one: { frame: { x: 0, y: 0, w: 1, h: 1 } } }, animations, meta: { proxySheets } });
}

/** The texture ids of a character's pieces, by their pictures' names. */
function piecesOf(atlas, name, sprites) {
  const character = { pieceTextureId: new Uint32Array(sprites.length) };
  resolvePieceTextures({ characters: { [name]: character }, spriteNames: { [name]: sprites } }, atlas);
  return [...character.pieceTextureId];
}

test('a big atlas of 1 048 575 frames gives each piece the first frame of its sprite', () => {
  const atlas = atlasOf({ hero: { head: 1000000, body: 48574, hand: 1 } });
  // 1 000 000 + 48 574 + 1 = 1 048 575 frames: ids 0 to 1 048 574, past 16 bits
  assert.doesNotThrow(() => assertAtlasFrameIds(atlas));
  assert.deepEqual(piecesOf(atlas, 'hero', ['head', 'body', 'hand']), [0, 1000000, 1048574]);
  assert.equal(ATLAS_FRAME_IDS_MAX, 2 ** 20 - 1, 'the last id + 1 fits 20 bits');
});

test('a big atlas of 1 048 576 frames or more is a load error: how many, and which sheets hold them', () => {
  const atlas = atlasOf({ crowd: { a: 1000000, b: 43040 }, hero: { head: 5000, body: 536 } });
  const refused = (e) => {
    assert.match(e.message, /the atlas holds 1048576 frames \(crowd: 1043040, hero: 5536\)/);
    assert.match(e.message, /more than the 1048575 a frame id of 20 bits names: a sprite would draw another frame/);
    return true;
  };
  assert.throws(() => assertAtlasFrameIds(atlas), refused);
  assert.throws(() => SpriteSheetRegistry.installAtlas(atlas), refused, 'a scene\'s atlas is checked as it is installed');
  SpriteSheetRegistry.clearForSceneUnload();
});

test('an animation of no frames takes no id: the pieces after it are the textures the renderer numbers', () => {
  const atlas = atlasOf({ s: { a: 2, empty: 0, b: 3, c: 1 } });
  assert.deepEqual(piecesOf(atlas, 's', ['a', 'b', 'c']), [0, 2, 5]);
  SpriteSheetRegistry.installAtlas(atlas);
  const { animationFrameStart } = buildTextureMetadata();
  assert.deepEqual([0, 2, 3].map((animation) => animationFrameStart[animation]), [0, 2, 5]);
  SpriteSheetRegistry.clearForSceneUnload();
});

// B3: past 16 bits only a character's pieces. The components' texture columns (decorations, bullets, particles, meshes,
// LiquidFun) name an animation by its index in 16 bits, so the atlas puts the pieces' animations after every other one.
test('the atlas puts a piece character\'s animations after every other one, the built-ins too, each group in order', () => {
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

/** An atlas of `own` animations of no sheet (a0, a1…), then a piece character's `pieces`, then `after`. */
function wideJson(own, pieces, after = []) {
  const animations = {};
  for (let i = 0; i < own; i++) animations[`a${i}`] = 1;
  const json = atlasJson({ animations, sheets: { w01: { pieces: true, animations: Object.fromEntries(Array.from({ length: pieces }, (_, i) => [`p${i}`, 1])) } } });
  for (const name of after) json.animations[name] = [name];
  for (const [name] of Object.values(json.animations)) json.frames[name] = { frame: { x: 0, y: 0, w: 1, h: 1 } };
  return json;
}

test('every animation but the pieces\' fits the 16-bit texture columns, or the atlas does not load', () => {
  assert.equal(COLUMN_ANIMATION_INDEX_MAX, 0xfffe, '0xffff is a mesh\'s MESH_NO_TEXTURE');
  assert.doesNotThrow(() => assertColumnAnimations(atlasTablesOf(wideJson(0xffff, 70000))), '65 535 animations, then 70 000 pieces');
  assert.throws(
    () => assertColumnAnimations(atlasTablesOf(wideJson(0xffff, 70000, ['_white']))),
    /bigAtlas animation 135535 \("_white"\) is past the 65534/,
  );
});

test('a piece named as a component\'s texture past the 16-bit column resolves to none, with a warning', () => {
  const warn = console.warn;
  const said = [];
  console.warn = (m) => said.push(m);
  try {
    installAtlasJson(wideJson(65534, 3));
    assert.equal(SpriteSheetRegistry.getTextureId('w01_p0'), 65534);
    assert.equal(SpriteSheetRegistry.getAnimationIndex('bigAtlas', 'w01_p1'), undefined);
    assert.equal(SpriteSheetRegistry.getTextureId('w01_p2'), 0);
    assert.equal(said.length, 2);
  } finally {
    console.warn = warn;
    SpriteSheetRegistry.clearForSceneUnload();
  }
});

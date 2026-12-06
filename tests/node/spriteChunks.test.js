// Static sprites past bigAtlas index 255 (VISUAL_EDITOR_PLAN.md ED-74, found item 26): SpriteRenderer's spritesheetId
// and animationState are bytes, as is the pre-render emit's [sheet][state] table, and littleCity's houses sit at
// bigAtlas indices up to 1,067, so a house past 255 drew another sprite. Each further 256 of bigAtlas's animations is
// a proxy sheet (bigAtlas@1, @2, …); setSprite stores that sheet and an index under 256; the texture metadata maps it
// back to the global index; frame sizes resolve through it. DX-ONEPATH step 5: a piece character's pieces get no chunk.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SpriteSheetRegistry, addBigAtlasChunks, bigAtlasChunkName, BIG_ATLAS_CHUNK, pieceAnimationNames,
} from '../../src/core/spriteSheetRegistry.js';
import { GameObject } from '../../src/core/gameObject.js';
import { SpriteRenderer, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { noteEntityType, clearEntityTypes } from '../../src/core/entityTypes.js';
import { Scene } from '../../src/core/scene.js';

/** A bigAtlas of `n` single-frame animations a0 … a{n-1}, frame k being (k + 1) px wide. */
function atlasJson(n) {
  const animations = {};
  const frames = {};
  for (let k = 0; k < n; k++) {
    animations[`a${k}`] = [`a${k}`];
    frames[`a${k}`] = { frame: { x: 0, y: 0, w: k + 1, h: 2 } };
  }
  return { animations, frames, meta: { proxySheets: { walker: { isProxy: true, targetSheet: 'bigAtlas', prefix: 'walker_', animations: {}, indexToName: {} } } } };
}

/** The registry as Scene._installBigAtlas leaves it (`pieceAssets`: the compiled piece assets, by name). */
function install(json, pieceAssets = {}) {
  SpriteSheetRegistry.spritesheets.clear();
  SpriteSheetRegistry.frameDimensions.clear();
  SpriteSheetRegistry._frameSizeCache.clear();
  SpriteSheetRegistry.spritesheetNames = [''];
  SpriteSheetRegistry.spritesheetNameToId = new Map();
  resetSpriteLookups();
  const proxySheets = { ...(json.meta?.proxySheets || {}) };
  addBigAtlasChunks(json, proxySheets, pieceAnimationNames(proxySheets, pieceAssets));
  SpriteSheetRegistry.register('bigAtlas', json);
  for (const [name, proxy] of Object.entries(proxySheets)) SpriteSheetRegistry.registerProxy(name, proxy);
  return proxySheets;
}

test('the chunks: 256 animations each past the first 256, mapping a local index to the global one', () => {
  const proxies = {};
  assert.equal(addBigAtlasChunks(atlasJson(256), proxies), 0, 'all fit in bigAtlas');
  assert.equal(addBigAtlasChunks(atlasJson(600), proxies), 2);
  const one = proxies[bigAtlasChunkName(1)];
  const two = proxies[bigAtlasChunkName(2)];
  assert.deepEqual([Object.keys(one.animations).length, Object.keys(two.animations).length], [256, 600 - 512]);
  assert.deepEqual(one.animations.a300, { originalName: 'a300', prefixedName: 'a300', index: 300 - 256 });
  assert.equal(two.indexToName[599 - 512], 'a599');
});

test('setSprite stores the chunk’s sheet and an index under 256; past 255 it no longer wraps', () => {
  const json = atlasJson(1100);
  const proxies = install(json);
  assert.equal(Object.keys(proxies).length, 1 + 4, 'the walker spritesheet and chunks 1 to 4');
  // One house at index 0 of a registered type with a SpriteRenderer (E-533: setSprite is SpriteRenderer's work by index).
  class House extends GameObject {
    static components = [SpriteRenderer];
  }
  const keys = ['spritesheetId', 'isAnimated', 'active', 'renderVisible', 'animationState', 'renderDirty', 'keyedDirty', 'updateBounds'];
  const saved = keys.map((k) => [k, SpriteRenderer[k]]);
  const savedType = Transform.entityType;
  for (const k of keys.slice(0, 7)) SpriteRenderer[k] = new Uint8Array(1);
  SpriteRenderer.updateBounds = () => {};
  Transform.entityType = new Uint8Array(1);
  noteEntityType(0, House);
  const entity = { state: -1 };
  const set = (name) => {
    SpriteRenderer.setSprite(0, name);
    entity.state = SpriteRenderer.animationState[0];
    return [SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[0]), entity.state];
  };
  try {
  assert.deepEqual(set('a10'), ['bigAtlas', 10]);
  assert.deepEqual(set('a255'), ['bigAtlas', 255]);
  assert.deepEqual(set('a256'), [bigAtlasChunkName(1), 0]);
  assert.deepEqual(set('a1067'), [bigAtlasChunkName(4), 1067 - 4 * BIG_ATLAS_CHUNK], 'littleCity’s last house');
  assert.deepEqual(set('a1067'), [bigAtlasChunkName(4), 43], 'from the cache too');
  assert.ok(entity.state < 256);
  } finally {
    for (const [k, v] of saved) SpriteRenderer[k] = v;
    Transform.entityType = savedType;
    clearEntityTypes();
  }
});

test('the pre-render’s table maps a chunk’s index back to the global one; frame sizes resolve through it', () => {
  install(atlasJson(1100));
  const meta = Scene.prototype.buildTextureMetadata.call({});
  for (const [global, chunk] of [[300, 1], [1067, 4], [10, 0]]) {
    const sheet = chunk === 0 ? 'bigAtlas' : bigAtlasChunkName(chunk);
    const id = SpriteSheetRegistry.getSpritesheetId(sheet);
    assert.equal(meta.proxyToGlobalAnim[id][global % 256], global, `${sheet} ${global % 256}`);
    assert.deepEqual(SpriteSheetRegistry.frameSizeOf(id, global % 256), { w: global + 1, h: 2 }, `the size of a${global}`);
  }
  assert.equal(SpriteSheetRegistry.getAnimationName(bigAtlasChunkName(2), 3), 'a515');
});

/** atlasJson(n) whose walker sheet holds a256 … a{last}: a piece character's pieces (its proxy sheet of its name). */
function piecesAtlasJson(n, last) {
  const json = atlasJson(n);
  const walker = json.meta.proxySheets.walker;
  for (let g = 256; g <= last; g++) {
    walker.animations[`p${g}`] = { originalName: `p${g}`, prefixedName: `a${g}`, index: g - 256 };
    walker.indexToName[g - 256] = `p${g}`;
  }
  return json;
}

// DX-ONEPATH step 5: an .lpc's pieces (about 1 700 one-frame animations) are drawn by global frame id, never by sheet and
// state, so no chunk lists them: the animations past 255 that are not a piece fill the chunks in order, 256 each, and a
// character takes one sheet id (its own proxy) instead of about 7.6.
test('a piece character\'s pieces get no chunk sheet; the other animations fill the chunks in order', () => {
  const json = piecesAtlasJson(1100, 899);
  const pieces = pieceAnimationNames(json.meta.proxySheets, { walker: {} });
  assert.equal(pieces.size, 644);
  assert.ok(pieces.has('a256') && pieces.has('a899') && !pieces.has('a900'));
  assert.equal(pieceAnimationNames(json.meta.proxySheets, {}).size, 0, 'no piece assets: no pieces');
  assert.equal(pieceAnimationNames(json.meta.proxySheets, { other: {} }).size, 0, 'an asset without a sheet: none');
  const proxies = {};
  assert.equal(addBigAtlasChunks(json, proxies, pieces), 1, 'the 200 animations past the pieces: one chunk, not four');
  const one = proxies[bigAtlasChunkName(1)];
  assert.deepEqual(one.animations.a900, { originalName: 'a900', prefixedName: 'a900', index: 0 });
  assert.equal(one.indexToName[199], 'a1099');
  assert.equal(Object.keys(one.animations).length, 200);
  assert.equal(proxies[bigAtlasChunkName(2)], undefined);
});

test('setSprite\'s key: a chunk past the pieces maps its index back to the global one; a piece has none', () => {
  install(piecesAtlasJson(1100, 899), { walker: {} });
  const chunk = SpriteSheetRegistry.getSpritesheetId(bigAtlasChunkName(1));
  const atlas = SpriteSheetRegistry.getSpritesheetId('bigAtlas');
  assert.ok(chunk > 0 && atlas > 0);
  assert.equal(SpriteSheetRegistry.bigAtlasSpriteKey(10), atlas * 65536 + 10, 'bigAtlas\'s own first 256');
  assert.equal(SpriteSheetRegistry.bigAtlasSpriteKey(1067), chunk * 65536 + 167, 'past the pieces');
  assert.equal(SpriteSheetRegistry.bigAtlasSpriteKey(300), -1, 'a piece');
  assert.equal(SpriteSheetRegistry.getSpritesheetId(bigAtlasChunkName(2)), 0, 'no second chunk');
  const meta = Scene.prototype.buildTextureMetadata.call({});
  assert.equal(meta.proxyToGlobalAnim[chunk][167], 1067);
  assert.deepEqual(SpriteSheetRegistry.frameSizeOf(chunk, 167), { w: 1068, h: 2 });
  // A new registration (a worker's) drops the map: the keys follow the sheets registered.
  install(atlasJson(1100));
  assert.equal(SpriteSheetRegistry.bigAtlasSpriteKey(300), SpriteSheetRegistry.getSpritesheetId(bigAtlasChunkName(1)) * 65536 + 44);
});

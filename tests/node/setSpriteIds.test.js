// What setSprite stores (DX-ONEPATH decision 2, the owner's of 2026-12-06): SpriteRenderer's spritesheetId and
// animationState are u16, so a static sprite is bigAtlas and the animation's own index for bigAtlas's first 65 535
// animations (littleCity's houses at 1 067 included: no chunk sheets, bigAtlas@k, ED-74, as when both were bytes); a
// piece character's piece past them (pieces come last in the atlas, B3) is its character's sheet and the piece's index
// there. The texture metadata maps each back to the global index; frame sizes resolve through it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpriteSheetRegistry, pieceAnimationNames, SPRITE_STATE_NONE } from '../../src/core/spriteSheetRegistry.js';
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

/** atlasJson(n) whose walker sheet holds a{first} … a{last}: a piece character's pieces (its proxy sheet of its name). */
function piecesAtlasJson(n, first, last) {
  const json = atlasJson(n);
  const walker = json.meta.proxySheets.walker;
  for (let g = first; g <= last; g++) {
    walker.animations[`p${g}`] = { originalName: `p${g}`, prefixedName: `a${g}`, index: g - first };
    walker.indexToName[g - first] = `p${g}`;
  }
  return json;
}

/**
 * atlasJson(n), a spritesheet's still whose one frame has another name than its animation (props' barrel), and an .lpc
 * character's sheet last, as pieceSheetJson and putPiecesLast lay it: a one-frame animation a rectangle (r0, r1) and each
 * part an animation whose frame is its rectangle's (two parts on r0).
 */
function partsAtlasJson(n) {
  const json = atlasJson(n);
  const sheet = (name, anims) => {
    const proxy = { isProxy: true, targetSheet: 'bigAtlas', prefix: `${name}_`, animations: {}, indexToName: {} };
    Object.entries(anims).forEach(([anim, frames], k) => {
      json.animations[`${name}_${anim}`] = frames.map((f) => `${name}_${f}`);
      for (const f of frames) json.frames[`${name}_${f}`] = { frame: { x: 0, y: 0, w: 5, h: 6 } };
      proxy.animations[anim] = { originalName: anim, prefixedName: `${name}_${anim}`, index: k };
      proxy.indexToName[k] = anim;
    });
    json.meta.proxySheets[name] = proxy;
  };
  sheet('props', { barrel: ['barrel_0'] });
  sheet('rati', { r0: ['r0'], r1: ['r1'], part_head: ['r0'], part_torso: ['r1'], part_left_head: ['r0'] });
  return json;
}

/** The registry as Scene._installBigAtlas leaves it: bigAtlas, then its proxy sheets. */
function install(json) {
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  SpriteSheetRegistry.register('bigAtlas', json);
  for (const [name, proxy] of Object.entries(json.meta.proxySheets)) SpriteSheetRegistry.registerProxy(name, proxy);
}

/** setSprite on entity 0 of a registered type with a SpriteRenderer (E-533: SpriteRenderer's work by index). */
function withHouse(run) {
  class House extends GameObject {
    static components = [SpriteRenderer];
  }
  const keys = ['spritesheetId', 'isAnimated', 'active', 'renderVisible', 'animationState', 'renderDirty', 'keyedDirty', 'updateBounds'];
  const saved = keys.map((k) => [k, SpriteRenderer[k]]);
  const savedType = Transform.entityType;
  for (const k of keys.slice(0, 7)) SpriteRenderer[k] = new (SpriteRenderer.ARRAY_SCHEMA[k] || Uint8Array)(1);
  SpriteRenderer.updateBounds = () => {};
  Transform.entityType = new Uint8Array(1);
  noteEntityType(0, House);
  const set = (...args) => {
    SpriteRenderer.setSprite(0, ...args);
    return [SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[0]), SpriteRenderer.animationState[0]];
  };
  try {
    run(set);
  } finally {
    for (const [k, v] of saved) SpriteRenderer[k] = v;
    Transform.entityType = savedType;
    clearEntityTypes();
  }
}

test('setSprite stores bigAtlas and the animation\'s own index past 255: no chunk sheet', () => {
  install(atlasJson(1100));
  assert.deepEqual([...SpriteSheetRegistry.spritesheetNames], ['', 'bigAtlas', 'walker'], 'no bigAtlas@k');
  withHouse((set) => {
    assert.deepEqual(set('a10'), ['bigAtlas', 10]);
    assert.deepEqual(set('a256'), ['bigAtlas', 256]);
    assert.deepEqual(set('a1067'), ['bigAtlas', 1067], 'littleCity’s last house');
    assert.deepEqual(set('a1067'), ['bigAtlas', 1067], 'from the cache too');
  });
  const meta = Scene.prototype.buildTextureMetadata.call({});
  const atlas = SpriteSheetRegistry.getSpritesheetId('bigAtlas');
  assert.equal(meta.proxyToGlobalAnim[atlas][1067], 1067);
  assert.deepEqual(SpriteSheetRegistry.frameSizeOf(atlas, 1067), { w: 1068, h: 2 });
});

test('the piece names: a piece asset\'s sheet\'s animations, none without the asset or its sheet', () => {
  const json = piecesAtlasJson(1100, 256, 899);
  const pieces = pieceAnimationNames(json.meta.proxySheets, { walker: {} });
  assert.equal(pieces.size, 644);
  assert.ok(pieces.has('a256') && pieces.has('a899') && !pieces.has('a900'));
  assert.equal(pieceAnimationNames(json.meta.proxySheets, {}).size, 0, 'no piece assets: no pieces');
  assert.equal(pieceAnimationNames(json.meta.proxySheets, { other: {} }).size, 0, 'an asset without a sheet: none');
});

// An atlas past bigAtlas's 65 535 states: 70 000 animations, the walker's pieces the last 5 000 but one (a69999 is in
// no sheet: an animation the column checks would have refused, here to see the -1).
const PAST = 70000;
const FIRST_PIECE = 65000;

test('past bigAtlas\'s first 65 535 animations a piece is its character\'s sheet and its index there', () => {
  install(piecesAtlasJson(PAST, FIRST_PIECE, PAST - 2));
  const atlas = SpriteSheetRegistry.getSpritesheetId('bigAtlas');
  const walker = SpriteSheetRegistry.getSpritesheetId('walker');
  assert.ok(atlas > 0 && walker > 0);
  const key = (g) => SpriteSheetRegistry.bigAtlasSpriteKey(g);
  assert.equal(key(10), atlas * 65536 + 10);
  assert.equal(key(FIRST_PIECE), atlas * 65536 + FIRST_PIECE, 'a piece in bigAtlas\'s states: bigAtlas holds it');
  assert.equal(key(SPRITE_STATE_NONE - 1), atlas * 65536 + 65534, 'bigAtlas\'s last state');
  assert.equal(key(SPRITE_STATE_NONE), walker * 65536 + (65535 - FIRST_PIECE), 'past it: the walker\'s');
  assert.equal(key(PAST - 2), walker * 65536 + (PAST - 2 - FIRST_PIECE));
  assert.equal(key(PAST - 1), -1, 'past bigAtlas\'s states and in no sheet');
  withHouse((set) => {
    assert.deepEqual(set('a65535'), ['walker', 535]);
    assert.deepEqual(set('a65534'), ['bigAtlas', 65534]);
    const errors = [];
    const error = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try {
      assert.deepEqual(set('a69999'), ['bigAtlas', 65534], 'refused: the entity keeps its sprite');
    } finally {
      console.error = error;
    }
    assert.match(errors.join('\n'), /"a69999" has no sheet id: .*past bigAtlas's first 65535 animations and no sheet lists it/);
  });
  // The texture metadata: bigAtlas's states end at the u16's; the walker's map its pieces back, frame sizes through them.
  const meta = Scene.prototype.buildTextureMetadata.call({});
  assert.equal(Object.keys(meta.proxyToGlobalAnim[atlas]).length, SPRITE_STATE_NONE);
  assert.equal(meta.proxyToGlobalAnim[walker][535], 65535);
  assert.deepEqual(SpriteSheetRegistry.frameSizeOf(walker, 535), { w: 65536, h: 2 });
  // A new registration (a worker's) drops the map: the keys follow the sheets registered.
  install(atlasJson(PAST));
  assert.equal(SpriteSheetRegistry.bigAtlasSpriteKey(SPRITE_STATE_NONE), -1, 'no piece sheet now');
});

test('setSprite(sheet, animation) of a one-frame animation stores the animation itself: an .lpc part by its own', () => {
  install(partsAtlasJson(1100));
  const g = (name) => SpriteSheetRegistry.getAnimationData('bigAtlas', name).index;
  withHouse((set) => {
    // Its frame is its rectangle's sprite (rati_r0, another animation): the part is stored, so its names are the part's.
    assert.deepEqual(set('rati', 'part_head'), ['bigAtlas', g('rati_part_head')], 'not its rectangle\'s');
    assert.deepEqual(set('rati', 'part_left_head', -1), ['bigAtlas', g('rati_part_left_head')], 'another part on r0: its own');
    assert.deepEqual(set('rati_part_head'), ['bigAtlas', g('rati_part_head')], 'by its atlas name: the same');
    assert.deepEqual(set('rati', 'r0'), ['bigAtlas', g('rati_r0')], 'a rectangle: itself, as before');
    // Refused before: bigAtlas has no animation of its frame's name (props_barrel_0).
    assert.deepEqual(set('props', 'barrel'), ['bigAtlas', g('props_barrel')], 'a still whose frame has another name');
  });
  // Past bigAtlas's first 65 535 animations: by the part's sheet and the part's own index there.
  install(partsAtlasJson(PAST));
  withHouse((set) => {
    assert.deepEqual(set('rati', 'part_head'), ['rati', 2]);
    assert.deepEqual(set('rati', 'part_left_head'), ['rati', 4]);
    assert.deepEqual(set('props', 'barrel'), ['props', 0]);
  });
});

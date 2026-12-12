// What setSprite stores (DX-ONEPATH decision 2, the owner's of 2026-12-06): SpriteRenderer's spritesheetId and
// animationState are u16, so a static sprite is bigAtlas and the animation's own index for bigAtlas's first 65 535
// animations (littleCity's houses at 1 067 included: no chunk sheets, bigAtlas@k, ED-74, as when both were bytes); a
// piece character's piece past them (pieces come last in the atlas, B3) is its character's sheet and the piece's index
// there. The texture metadata maps each back to the global index; frame sizes resolve through it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { SpriteSheetRegistry, SPRITE_STATE_NONE } from '../../src/core/spriteSheetRegistry.js';
import { GameObject } from '../../src/core/gameObject.js';
import { SpriteRenderer, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { noteEntityType, clearEntityTypes } from '../../src/core/entityTypes.js';
import { Scene, loadScenePage } from '../../src/core/scene.js';
import { installAtlas } from '../helpers/atlas.mjs';
// SST-14: the page's side of a Scene (Scene.init loads it; these tests call its methods without an init).
await loadScenePage();

/** bigAtlas's own animations: `n` single-frame ones a0 … a{n-1}, frame k being (k + 1) px wide. */
function ownAnimations(n) {
  const animations = {};
  const frames = {};
  for (let k = 0; k < n; k++) {
    animations[`a${k}`] = 1;
    frames[`a${k}`] = { w: k + 1, h: 2 };
  }
  return { animations, frames };
}

/**
 * ownAnimations(n) and a piece character's sheet 'walker' after them (pieces come last, B3): `count` pieces p0 …, the one
 * at index i being the atlas's animation n + i, its frame (n + i + 1) px wide.
 */
function piecesAtlas(n, count) {
  const { animations, frames } = ownAnimations(n);
  const pieces = {};
  for (let i = 0; i < count; i++) {
    pieces[`p${i}`] = 1;
    frames[`walker_p${i}`] = { w: n + i + 1, h: 2 };
  }
  return { animations, frames, sheets: { walker: { animations: pieces, pieces: true } } };
}

/**
 * ownAnimations(n), a spritesheet's still whose one frame has another name than its animation (props' barrel), and an .lpc
 * character's sheet last, as the atlas lays it: a one-frame animation a rectangle (r0, r1) and each
 * part an animation whose frame is its rectangle's (two parts on r0). `pieces`: the sheets are a piece character's, which
 * may lie past bigAtlas's 65 535 states.
 */
function partsAtlas(n, pieces) {
  const { animations, frames } = ownAnimations(n);
  const sheets = {
    props: { animations: { barrel: ['props_barrel_0'] }, pieces },
    rati: { animations: { r0: ['rati_r0'], r1: ['rati_r1'], part_head: ['rati_r0'], part_torso: ['rati_r1'], part_left_head: ['rati_r0'] }, pieces },
  };
  for (const name of ['props_barrel_0', 'rati_r0', 'rati_r1']) frames[name] = { w: 5, h: 6 };
  return { animations, frames, sheets };
}

/** The registry as Scene._installBigAtlas leaves it: bigAtlas, then its sheets. */
function install(spec) {
  resetSpriteLookups();
  installAtlas(spec);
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
  install({ ...ownAnimations(1100), sheets: { walker: { animations: {} } } });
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

test('the piece sheets: only a sheet marked as a piece character\'s may hold animations past bigAtlas\'s 65 535 states', () => {
  install(partsAtlas(SPRITE_STATE_NONE, true));
  assert.equal(SpriteSheetRegistry.atlas.animationCount, SPRITE_STATE_NONE + 6, 'the sheets\' animations come after the atlas\'s own');
  assert.throws(() => install(partsAtlas(SPRITE_STATE_NONE, false)), /past the 65534 a decoration's/, 'a sheet that is not a piece character\'s: refused');
  assert.throws(() => install(ownAnimations(SPRITE_STATE_NONE + 1)), /bigAtlas animation 65535 \("a65535"\)/, 'bigAtlas\'s own: refused');
});

// An atlas past bigAtlas's 65 535 states: 69 999 animations, the walker's pieces the last 4 999 (p0 is the atlas's 65 000th).
const PAST = 70000;
const FIRST_PIECE = 65000;

test('past bigAtlas\'s first 65 535 animations a piece is its character\'s sheet and its index there', () => {
  install(piecesAtlas(FIRST_PIECE, PAST - 1 - FIRST_PIECE));
  const atlas = SpriteSheetRegistry.getSpritesheetId('bigAtlas');
  const walker = SpriteSheetRegistry.getSpritesheetId('walker');
  assert.ok(atlas > 0 && walker > 0);
  const key = (g) => SpriteSheetRegistry.bigAtlasSpriteKey(g);
  assert.equal(key(10), atlas * 65536 + 10);
  assert.equal(key(FIRST_PIECE), atlas * 65536 + FIRST_PIECE, 'a piece in bigAtlas\'s states: bigAtlas holds it');
  assert.equal(key(SPRITE_STATE_NONE - 1), atlas * 65536 + 65534, 'bigAtlas\'s last state');
  assert.equal(key(SPRITE_STATE_NONE), walker * 65536 + (65535 - FIRST_PIECE), 'past it: the walker\'s');
  assert.equal(key(PAST - 2), walker * 65536 + (PAST - 2 - FIRST_PIECE));
  assert.equal(key(PAST - 1), -1, 'past the atlas\'s animations');
  withHouse((set) => {
    assert.deepEqual(set('walker_p535'), ['walker', 535]);
    assert.deepEqual(set('walker_p534'), ['bigAtlas', 65534]);
  });
  // The texture metadata: bigAtlas's states end at the u16's; the walker's map its pieces back, frame sizes through them.
  const meta = Scene.prototype.buildTextureMetadata.call({});
  assert.equal(meta.proxyToGlobalAnim[atlas].length, SPRITE_STATE_NONE);
  assert.equal(meta.proxyToGlobalAnim[walker][535], 65535);
  assert.deepEqual(SpriteSheetRegistry.frameSizeOf(walker, 535), { w: 65536, h: 2 });
  // A new registration (a worker's) drops the map: the keys follow the sheets registered.
  install(ownAnimations(1100));
  assert.equal(SpriteSheetRegistry.bigAtlasSpriteKey(SPRITE_STATE_NONE), -1, 'no piece sheet now');
});

test('setSprite(sheet, animation) of a one-frame animation stores the animation itself: an .lpc part by its own', () => {
  install(partsAtlas(1100, false));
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
  install(partsAtlas(SPRITE_STATE_NONE, true));
  withHouse((set) => {
    assert.deepEqual(set('rati', 'part_head'), ['rati', 2]);
    assert.deepEqual(set('rati', 'part_left_head'), ['rati', 4]);
    assert.deepEqual(set('props', 'barrel'), ['props', 0]);
  });
});

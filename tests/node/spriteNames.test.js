// DX-ONEPATH decision 2's second half (the owner's of 2026-12-06: a game reads which sprite an entity shows through
// methods, not SpriteRenderer.spritesheetId[i]): hasSprite, getSpritesheetName and getAnimationName, on the entity and
// on SpriteRenderer by index. The names are those setSprite and setSpritesheet take: after setSprite(sheet, animation)
// they are that sheet and that animation, whichever way the columns hold it (bigAtlas and its index, or past bigAtlas's
// first 65 535 animations a piece's character sheet and its index there), and setSprite(name) of a sheet's sprite names
// the sheet that declares it. N-490: a frame of a longer animation (setSprite(sheet, animation, k), its atlas name) is
// that animation frozen on the frame, so getAnimationFrame reads k and setSprite(names, k) shows it again. These set real
// columns through the real setters on an atlas laid out as atlasBuild lays it, installed as the page installs it and
// again as a logic worker does (serialize, deserialize, the proxies).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { SpriteRenderer, SPRITE_STILL, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { DirectionalSprite } from '../../src/components/directionalSprite.js';
import { SpriteSheetRegistry, SPRITE_STATE_NONE } from '../../src/core/spriteSheetRegistry.js';
import { noteEntityType } from '../../src/core/entityTypes.js';
import { buildDirectionTable } from '../../src/core/spriteDirections.js';
import { installAtlas } from '../helpers/atlas.mjs';

const N = 256;

class Prop extends GameObject {
  static components = [SpriteRenderer];
}
class Clip extends GameObject {
  static components = [LpcAnimComponent];
}
class Bare extends GameObject {
  static components = [];
}
class Walker extends GameObject {
  static components = [DirectionalSprite]; // SpriteRenderer comes with it (requires), as carScene's walkers have it
}
const CLASSES = [Prop, Clip, Bare, Walker];

/** The directions of the walker sheet (an LPC character's): four, by name. */
const LPC = ['walk_up', 'walk_left', 'walk_down', 'walk_right', 'hurt'];

/**
 * An atlas as atlasBuild.js lays it out: textures (one-frame animations of their own name), the built-in _white, then
 * each spritesheet's animations prefixed with its name (`civil1_walk_down`), and a piece asset's (pieceSheetJson: a
 * one-frame animation a rectangle, and each part an animation whose frame is its rectangle's) last (putPiecesLast).
 * `filler` more textures before the pieces push them past bigAtlas's first 65 535 animations.
 */
function atlasSpec(filler = 0) {
  const animations = { rock1: 1, _white: 1 };
  for (let k = 0; k < filler; k++) animations[`fill${k}`] = 1;
  return {
    animations,
    sheets: {
      civil1: {
        animations: {
          walk_down: 3,
          hurt: 2,
          portrait: 1, // one frame named as its animation (an exporter's still)
        },
      },
      props: { animations: { barrel: ['props_barrel_0'] } }, // one frame of another name
      hero: { animations: { arm: 1, leg: 1 } }, // an Adobe asset's sprites
      walker: { animations: Object.fromEntries(LPC.map((n) => [n, 2])) },
      // The .lpc character: its rectangles, then its parts on them (the head's rectangle is the left head's too).
      rati: {
        pieces: true,
        animations: {
          r0_0_8_8: ['rati_r0_0_8_8'],
          r8_0_6_6: ['rati_r8_0_6_6'],
          part_blown_down_head: ['rati_r0_0_8_8'],
          part_blown_down_torso: ['rati_r8_0_6_6'],
          part_blown_left_head: ['rati_r0_0_8_8'],
        },
      },
    },
  };
}

/** The filler that makes rati's third animation (its first part) the atlas's 65 535th animation: 15 come before it without any. */
const FILLER_TO_PIECES = SPRITE_STATE_NONE - 15;

/** The registry as Scene._installBigAtlas leaves it on the page (the walker with directions). */
function installOnPage(spec) {
  resetSpriteLookups();
  installAtlas(spec, { walker: { directions: buildDirectionTable('walker', undefined, LPC) } });
  DirectionalSprite._tables = [];
}

/** The registry as a logic worker makes it from its init message (logicWorker.js): the page's, serialized and read back. */
function installOnLogicWorker() {
  SpriteSheetRegistry.deserialize(structuredClone(SpriteSheetRegistry.serialize()));
  resetSpriteLookups();
}

const typeOf = new Map();
let nextRow = 0;

before(() => {
  for (const C of [Transform, SpriteRenderer, LpcAnimComponent, DirectionalSprite]) {
    C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  }
  for (const k of ['x', 'y', 'rotation', 'rotC', 'rotS']) Transform[k] = new Float32Array(N);
  CLASSES.forEach((C, k) => {
    typeOf.set(C, k + 1);
    GameObject._assignComponentClassMap(C);
    GameObject.classByType[k + 1] = C;
    noteEntityType(k + 1, C);
  });
});

/** A new entity of class C, its row as a spawn leaves it: no sprite (sheet 0, state none). */
function spawn(C) {
  const i = nextRow++;
  assert.ok(i < N, 'rows enough');
  Transform.entityType[i] = typeOf.get(C);
  SpriteRenderer.spritesheetId[i] = 0;
  SpriteRenderer.animationState[i] = SPRITE_STATE_NONE;
  if (C === Walker) DirectionalSprite.resetRow(i);
  return new C(i, {}, null, { page: true });
}

/** What the entity and the statics say of it: [hasSprite, sheet, animation], the two forms checked equal. */
function names(e) {
  const i = e.index;
  const byEntity = [e.hasSprite(), e.getSpritesheetName(), e.getAnimationName()];
  const byIndex = [SpriteRenderer.hasSprite(i), SpriteRenderer.getSpritesheetName(i), SpriteRenderer.getAnimationName(i)];
  assert.deepEqual(byIndex, byEntity, 'SpriteRenderer\'s statics say what the entity says');
  return byEntity;
}

/** The stored sprite of entity i: [sheet id, animation state]. */
function stored(i) {
  return [SpriteRenderer.spritesheetId[i], SpriteRenderer.animationState[i]];
}

/**
 * Each static sprite: what sets it, what the names are, the frame it shows (N-490: a frame of a longer animation is that
 * animation frozen on it), and whether setSprite(names, frame) shows it again.
 */
const STATIC_SPRITES = [
  ['a texture', (e) => e.setSprite('rock1'), ['bigAtlas', 'rock1']],
  ['a texture by bigAtlas', (e) => e.setSprite('bigAtlas', 'rock1'), ['bigAtlas', 'rock1']],
  ['a built-in', (e) => e.setSprite('_white'), ['bigAtlas', '_white']],
  ['a one-frame animation', (e) => e.setSprite('civil1', 'portrait'), ['civil1', 'portrait']],
  ['a one-frame animation by its atlas name', (e) => e.setSprite('civil1_portrait'), ['civil1', 'portrait']],
  ['a one-frame animation whose frame has another name', (e) => e.setSprite('props', 'barrel'), ['props', 'barrel']],
  ['a one-frame animation by its frame\'s atlas name', (e) => e.setSprite('props_barrel_0'), ['props', 'barrel']],
  ['an Adobe asset\'s sprite', (e) => e.setSprite('hero', 'arm'), ['hero', 'arm']],
  ['an animation of bigAtlas by its atlas name (its first frame)', (e) => e.setSprite('civil1_walk_down'), ['civil1', 'walk_down'], 0],
  ['the first frame of a longer animation', (e) => e.setSprite('civil1', 'walk_down', 0), ['civil1', 'walk_down'], 0],
  ['a frame of a longer animation', (e) => e.setSprite('civil1', 'walk_down', 2), ['civil1', 'walk_down'], 2],
  ['the last frame (-1)', (e) => e.setSprite('civil1', 'hurt', -1), ['civil1', 'hurt'], 1],
  ['a frame by its atlas name', (e) => e.setSprite('civil1_hurt_1'), ['civil1', 'hurt'], 1],
  ['a frame of a directional sheet', (e) => e.setSprite('walker', 'walk_left', 1), ['walker', 'walk_left'], 1],
  ['an .lpc part', (e) => e.setSprite('rati', 'part_blown_down_head'), ['rati', 'part_blown_down_head']],
  ['an .lpc part on another part\'s rectangle', (e) => e.setSprite('rati', 'part_blown_left_head'), ['rati', 'part_blown_left_head']],
  ['an .lpc part by its atlas name', (e) => e.setSprite('rati_part_blown_down_torso'), ['rati', 'part_blown_down_torso']],
];

/** setSprite on entity e, console.error's lines returned. */
function setSpriteQuietly(e, ...args) {
  const errors = [];
  const error = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    e.setSprite(...args);
  } finally {
    console.error = error;
  }
  return errors;
}

/**
 * Each static sprite on an entity and by the static setter: its names and frame, then setSprite(names) (and with the
 * frame, setSprite(names, frame)) stores the same ids and shows the same frame, without a word.
 */
function checkStaticSprites(label) {
  const seen = [];
  for (const [what, set, expected, still] of STATIC_SPRITES) {
    const e = spawn(Prop);
    set(e);
    assert.deepEqual(names(e), [true, ...expected], `${label}: ${what}`);
    const frame = still ?? 0;
    assert.equal(e.getAnimationFrame(), frame, `${label}: ${what}: its frame`);
    assert.equal(SpriteRenderer.getAnimationFrame(e.index), frame, `${label}: ${what}: its frame by index`);
    // A longer animation is a still of its own (SPRITE_STILL), frozen on the frame; a one-frame one is not animated.
    assert.equal(SpriteRenderer.isAnimated[e.index], still === undefined ? 0 : SPRITE_STILL, `${label}: ${what}: isAnimated`);
    const ids = stored(e.index);
    seen.push([e, ids, expected, frame]);
    // The names give the sprite back: setSprite(sheet, animation, frame) stores what was there, and says nothing.
    const args = still === undefined ? [e.getSpritesheetName(), e.getAnimationName()] : [e.getSpritesheetName(), e.getAnimationName(), e.getAnimationFrame()];
    const again = spawn(Prop);
    assert.deepEqual(setSpriteQuietly(again, ...args), [], `${label}: ${what}: setSprite(its names) is taken`);
    assert.deepEqual(stored(again.index), ids, `${label}: ${what}: setSprite(its names) stores the same ids`);
    assert.equal(again.getAnimationFrame(), frame, `${label}: ${what}: setSprite(its names) shows the same frame`);
    // The static setter, on another entity: the same ids, the same names.
    const other = spawn(Prop);
    SpriteRenderer.setSprite(other.index, ...setterArgs(set));
    assert.deepEqual(stored(other.index), ids, `${label}: ${what}: by SpriteRenderer.setSprite`);
    assert.equal(other.getAnimationFrame(), frame, `${label}: ${what}: by SpriteRenderer.setSprite, its frame`);
  }
  return seen;
}

/** The arguments a STATIC_SPRITES setter hands setSprite (it is called on a recorder). */
function setterArgs(set) {
  let args = null;
  set({ setSprite: (...a) => (args = a) });
  return args;
}

test('a static sprite of every kind: its sheet and animation as setSprite took them, entity and statics alike', () => {
  installOnPage(atlasSpec());
  const seen = checkStaticSprites('page');
  const atlas = SpriteSheetRegistry.getSpritesheetId('bigAtlas');
  // Each held by bigAtlas (the pieces are in its first 65 535 animations here): the names are not the columns'.
  for (const [e, ids] of seen) assert.equal(ids[0], atlas, `${e.index} is bigAtlas's`);
  // A logic worker's registry names them alike.
  installOnLogicWorker();
  for (const [e, , expected, frame] of seen) {
    assert.deepEqual(names(e), [true, ...expected], `logic worker: ${expected.join(' ')}`);
    assert.equal(e.getAnimationFrame(), frame, `logic worker: ${expected.join(' ')}: its frame`);
  }
});

test('past bigAtlas\'s first 65 535 animations a piece is held by its character\'s sheet: the same names', () => {
  installOnPage(atlasSpec(FILLER_TO_PIECES));
  const rati = SpriteSheetRegistry.getSpritesheetId('rati');
  const seen = checkStaticSprites('past');
  const pieces = seen.filter(([, , expected]) => expected[0] === 'rati');
  assert.equal(pieces.length, 3);
  for (const [e, ids, expected] of pieces) {
    assert.equal(ids[0], rati, `${expected[1]} is held by rati's sheet`);
    assert.equal(SpriteSheetRegistry.getAnimationName('rati', ids[1]), expected[1], 'by its own index there');
  }
  installOnLogicWorker();
  for (const [e, , expected, frame] of seen) {
    assert.deepEqual(names(e), [true, ...expected], `logic worker: ${expected.join(' ')}`);
    assert.equal(e.getAnimationFrame(), frame, `logic worker: ${expected.join(' ')}: its frame`);
  }
});

test('an animated sprite: its spritesheet and the animation it plays; a directional one, the direction it draws', () => {
  installOnPage(atlasSpec());
  const e = spawn(Prop);
  e.setSpritesheet('civil1');
  assert.deepEqual(names(e), [true, 'civil1', null], 'a sheet, no animation yet');
  e.setAnimation('hurt');
  assert.deepEqual(names(e), [true, 'civil1', 'hurt']);
  SpriteRenderer.setAnimation(e.index, 'walk_down', false);
  assert.deepEqual(names(e), [true, 'civil1', 'walk_down']);
  const w = spawn(Walker);
  w.setSpritesheet('walker');
  w.directionalSprite.facing = Math.PI; // facing left
  w.setAnimation('walk');
  assert.deepEqual(names(w), [true, 'walker', 'walk_left'], 'a directionless name draws the direction it faces');
  installOnLogicWorker();
  assert.deepEqual(names(e), [true, 'civil1', 'walk_down'], 'logic worker');
  assert.deepEqual(names(w), [true, 'walker', 'walk_left'], 'logic worker');
});

test('no sprite: false and null, with or without a SpriteRenderer', () => {
  installOnPage(atlasSpec());
  const fresh = spawn(Prop);
  assert.deepEqual(names(fresh), [false, null, null], 'spawned, before setSprite or setSpritesheet');
  // An .lpc clip draws through its own component, not the sprite columns: no sprite.
  const clip = spawn(Clip);
  assert.deepEqual(names(clip), [false, null, null], 'an .lpc clip');
  const bare = spawn(Bare);
  assert.deepEqual([bare.hasSprite(), bare.getSpritesheetName(), bare.getAnimationName()], [false, null, null], 'no components');
  // A sprite refused keeps none.
  const missing = spawn(Prop);
  const error = console.error;
  console.error = () => {};
  try {
    missing.setSprite('no such sprite');
  } finally {
    console.error = error;
  }
  assert.deepEqual(names(missing), [false, null, null], 'a sprite the atlas does not have');
});

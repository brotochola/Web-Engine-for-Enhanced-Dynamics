import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { SpriteRenderer, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { SpriteSheetRegistry, addBigAtlasChunks } from '../../src/core/spriteSheetRegistry.js';
import { captureSavePayload, applySavePayloadToScene, encodeSave, decodeSave } from '../../src/core/save/saveGame.js';

// A save holds SpriteRenderer's spritesheetId and animationState, indices into the scene's atlas. Predator's bigAtlas was
// re-baked (6b000fce: textures dropped and added, the animations in another order), and a save made before it loaded
// its houses as the `target` frame, its trees as grass and its lamp posts as a 10 px square: the ids were the old atlas's.
// A save now carries its sprites' names, and a load finds each one again in the atlas it runs with, past bigAtlas's
// first 256 animations (a chunk sheet, bigAtlas@k) included. The world is the save kernel's (tests/helpers/saveWorld.mjs):
// a real logic worker as logic0, the shipped capture, codec and load.

class Shed extends GameObject {
  static serializable = true;
  static components = [SpriteRenderer];
}

/** A baked atlas's JSON: one single-frame animation per name, in this order (the index each gets). */
function atlasJson(names) {
  const frames = {};
  const animations = {};
  for (const name of names) {
    frames[name] = { frame: { x: 0, y: 0, w: 8, h: 8 } };
    animations[name] = [name];
  }
  return { frames, animations, meta: {} };
}

/** The scene's atlas as Scene._installBigAtlas installs it: bigAtlas, then its chunk sheets; `before` takes ids first. */
function installAtlas(names, before = []) {
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  for (const sheet of before) SpriteSheetRegistry.registerSpritesheetId(sheet);
  const json = atlasJson(names);
  const chunks = {};
  addBigAtlasChunks(json, chunks);
  SpriteSheetRegistry.register('bigAtlas', json);
  for (const [name, proxy] of Object.entries(chunks)) SpriteSheetRegistry.registerProxy(name, proxy);
}

const filler = (prefix, n) => Array.from({ length: n }, (_, k) => `${prefix}${k}`);
// The atlas the save is made with: tree1 past the first 256 animations (in bigAtlas@1).
const ATLAS_BEFORE = ['_empty', 'house1', 'house2', ...filler('grass', 300), 'tree1', 'tallLight'];
// Re-baked: other names first, every sprite at another index, house2 in bigAtlas@1 now, and another sheet's id ahead.
const ATLAS_AFTER = ['_empty', 'tree1', 'target', 'square', 'tallLight', ...filler('grass', 260), 'house2', 'house1'];

/** The sprite entity i shows: its sheet's animation name. */
function spriteAt(i) {
  const sheet = SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[i]);
  return sheet ? SpriteSheetRegistry.getAnimationName(sheet, SpriteRenderer.animationState[i]) : undefined;
}

const SPRITES = ['house1', 'house2', 'tree1', 'tallLight'];

test('a save loads into a re-baked atlas with each entity showing the sprite it had', async () => {
  installAtlas(ATLAS_BEFORE);
  const { scene } = await buildSaveWorld([{ class: Shed, pool: 16, live: 8 }]);
  const saved = new Map();
  const live = liveIndicesOf(Shed);
  for (let k = 0; k < live.length; k++) {
    SpriteRenderer.setSprite(live[k], SPRITES[k % SPRITES.length]);
    saved.set(live[k], SPRITES[k % SPRITES.length]);
  }
  assert.equal(spriteAt(live[2]), 'tree1');
  assert.notEqual(SpriteRenderer.spritesheetId[live[2]], SpriteRenderer.spritesheetId[live[0]], 'tree1 is in a chunk sheet');

  const bytes = await encodeSave(await captureSavePayload(scene, { staysPaused: true }));

  // DX-ONEPATH decision 2: 300 sheets registered first, so bigAtlas's id is past 255 (u16 sprite ids, format 10).
  installAtlas(ATLAS_AFTER, filler('loose', 300));
  assert.ok(SpriteSheetRegistry.getSpritesheetId('bigAtlas') > 255);
  const payload = await decodeSave(bytes);
  for (let pass = 0; pass < 2; pass++) {
    // The same payload twice (a lost GPU's restart keeps its save in memory): the second load moves nothing again.
    const result = await applySavePayloadToScene(scene, payload);
    assert.equal(result.restored, live.length);
    for (let k = 0; k < result.idPairs.length; k += 2) {
      const old = result.idPairs[k];
      const neu = result.idPairs[k + 1];
      assert.equal(spriteAt(neu), saved.get(old), `pass ${pass}: entity ${old} (now ${neu})`);
    }
  }
});

test('a sprite the new atlas lacks keeps its saved ids, with a warning', async () => {
  installAtlas(['_empty', 'house1', 'barrel']);
  const { scene } = await buildSaveWorld([{ class: Shed, pool: 4, live: 2 }]);
  const [a, b] = liveIndicesOf(Shed);
  SpriteRenderer.setSprite(a, 'house1');
  SpriteRenderer.setSprite(b, 'barrel');
  const barrelIds = [SpriteRenderer.spritesheetId[b], SpriteRenderer.animationState[b]];
  const bytes = await encodeSave(await captureSavePayload(scene, { staysPaused: true }));

  installAtlas(['_empty', 'rock', 'house1']);
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  let result;
  try {
    result = await applySavePayloadToScene(scene, await decodeSave(bytes));
  } finally {
    console.warn = warn;
  }
  const at = new Map();
  for (let k = 0; k < result.idPairs.length; k += 2) at.set(result.idPairs[k], result.idPairs[k + 1]);
  assert.equal(spriteAt(at.get(a)), 'house1');
  assert.deepEqual([SpriteRenderer.spritesheetId[at.get(b)], SpriteRenderer.animationState[at.get(b)]], barrelIds);
  assert.ok(warnings.some((w) => w.includes('bigAtlas:barrel')), warnings.join('\n'));
});

// N-490: a still of a longer animation (setSprite(sheet, animation, k), or a frame's atlas name) is the animation, its
// clock frozen on frame k: isAnimated SPRITE_STILL, animationRate 0, animationStart k, columns a save holds as they are.
// A save and a load into a re-baked atlas (other ids for every sprite) give each entity back the same sheet, animation
// and frame, still frozen. The world is the save kernel's (tests/helpers/saveWorld.mjs): a real logic worker as logic0,
// the shipped capture, codec and load.
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { SpriteRenderer, SPRITE_STILL, resetSpriteLookups } from '../../src/components/spriteRenderer.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { captureSavePayload, applySavePayloadToScene, encodeSave, decodeSave } from '../../src/core/save/saveGame.js';

class Body extends GameObject {
  static serializable = true;
  static components = [SpriteRenderer];
}

/**
 * An atlas as atlasBuild.js lays it out: `textures` (one-frame animations of their own name) first, then civil1's
 * animations prefixed with its name, their frames `civil1_hurt_0` …; `order` its animations' order.
 */
function atlasJson(textures, order) {
  const animations = {};
  const frames = {};
  const frame = (name) => {
    frames[name] = { frame: { x: 0, y: 0, w: 16, h: 32 }, sourceSize: { w: 16, h: 32 } };
  };
  for (const name of textures) {
    animations[name] = [name];
    frame(name);
  }
  const counts = { walk_down: 6, hurt: 4 };
  const proxy = { isProxy: true, targetSheet: 'bigAtlas', prefix: 'civil1_', animations: {}, indexToName: {} };
  order.forEach((anim, k) => {
    const prefixedName = `civil1_${anim}`;
    animations[prefixedName] = Array.from({ length: counts[anim] }, (_, f) => `${prefixedName}_${f}`);
    for (const f of animations[prefixedName]) frame(f);
    proxy.animations[anim] = { originalName: anim, prefixedName, index: k };
    proxy.indexToName[k] = anim;
  });
  return { animations, frames, meta: { proxySheets: { civil1: proxy } } };
}

function installAtlas(json) {
  SpriteSheetRegistry.clearForSceneUnload();
  resetSpriteLookups();
  SpriteSheetRegistry.register('bigAtlas', json);
  for (const [name, proxy] of Object.entries(json.meta.proxySheets)) SpriteSheetRegistry.registerProxy(name, { ...proxy });
}

/** What entity i shows: [sheet, animation, frame, isAnimated]. */
function shown(i) {
  return [SpriteRenderer.getSpritesheetName(i), SpriteRenderer.getAnimationName(i), SpriteRenderer.getAnimationFrame(i), SpriteRenderer.isAnimated[i]];
}

test('N-490: a still of a longer animation loads into a re-baked atlas on the same frame, frozen', async () => {
  installAtlas(atlasJson(['_empty', 'rock1'], ['walk_down', 'hurt']));
  const { scene } = await buildSaveWorld([{ class: Body, pool: 8, live: 4 }]);
  const live = liveIndicesOf(Body);
  SpriteRenderer.setSprite(live[0], 'civil1', 'hurt', -1);
  SpriteRenderer.setSprite(live[1], 'civil1_walk_down_4');
  SpriteRenderer.setSprite(live[2], 'civil1', 'walk_down', 0);
  SpriteRenderer.setSprite(live[3], 'rock1');
  const want = new Map([
    [live[0], ['civil1', 'hurt', 3, SPRITE_STILL]],
    [live[1], ['civil1', 'walk_down', 4, SPRITE_STILL]],
    [live[2], ['civil1', 'walk_down', 0, SPRITE_STILL]],
    [live[3], ['bigAtlas', 'rock1', 0, 0]],
  ]);
  for (const [i, w] of want) assert.deepEqual(shown(i), w, `entity ${i} before the save`);

  const bytes = await encodeSave(await captureSavePayload(scene, { staysPaused: true }));

  // Re-baked: more textures first and civil1's animations the other way round, so every id moved.
  installAtlas(atlasJson(['_empty', 'grass0', 'grass1', 'grass2', 'rock1'], ['hurt', 'walk_down']));
  const result = await applySavePayloadToScene(scene, await decodeSave(bytes));
  assert.equal(result.restored, live.length);
  for (let k = 0; k < result.idPairs.length; k += 2) {
    const old = result.idPairs[k];
    const neu = result.idPairs[k + 1];
    assert.deepEqual(shown(neu), want.get(old), `entity ${old} (now ${neu}) after the load`);
    if (want.get(old)[3] === SPRITE_STILL) assert.equal(SpriteRenderer.animationRate[neu], 0, `entity ${neu}: frozen`);
  }
});

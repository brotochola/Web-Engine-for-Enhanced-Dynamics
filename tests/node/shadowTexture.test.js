// DX-SHADOWTEX: a ShadowCaster with a frame of its own (shadowCaster.setSprite({ frame })). Its record goes by key
// (casterWays.test.js); here, pre-render's scan for one and the component's columns. DX-ONEPATH 4b: the full rows' pass
// that changed a row's frame, scale and anchor is gone with the full rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 6;

test('N-188: the caster scan finds a frame of its own on an active caster, and no other', async () => {
  await loadWorker('preRenderWorker.js', 'preRenderWorker');
  const { casterFramesInUse } = await import('../../src/workers/preRenderWorker.js');
  const active = new Uint8Array([1, 1, 0, 1]);
  const textureId = new Uint16Array([0, 0, 7, 0]);
  assert.equal(casterFramesInUse(active, textureId), false, 'the one with a frame is not active');
  textureId[3] = 4;
  assert.equal(casterFramesInUse(active, textureId), true);
  assert.equal(casterFramesInUse(new Uint8Array(0), new Uint16Array(0)), false);
});

test('setSprite({ frame }) writes the frame + 1 with its own anchor and scale; setSprite() goes back to the sprite', () => {
  ShadowCaster.initializeArrays(new SharedArrayBuffer(ShadowCaster.getBufferSize(N)), N);
  const caster = new ShadowCaster(3);
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(caster.setSprite({ frame: 'no such frame', scaleX: 2, anchorY: 0.5 }), caster);
  } finally {
    console.warn = warn;
  }
  assert.equal(ShadowCaster.textureId[3], 0, 'an unknown frame casts the sprite');
  assert.equal(ShadowCaster.textureScaleX[3], 2);
  assert.equal(ShadowCaster.textureScaleY[3], 0);
  assert.ok(Number.isNaN(ShadowCaster.textureAnchorX[3]), 'left out: the sprite\'s anchor');
  assert.equal(ShadowCaster.textureAnchorY[3], 0.5, 'with a frame, the frame\'s own anchor (as setTexture took it)');
  assert.equal(ShadowCaster.anchorOffsetY[3], 0, 'not an offset');
  ShadowCaster.textureId[3] = 9;
  assert.equal(caster.setSprite({ anchorY: 0.17, heightScale: 2 }), caster);
  assert.equal(ShadowCaster.textureId[3], 0, 'no frame: the sprite\'s silhouette');
  assert.equal(ShadowCaster.anchorOffsetY[3], Math.fround(0.17), 'without a frame, the foot moved from the sprite\'s anchor');
  assert.equal(ShadowCaster.heightMultiplier[3], 2, 'heightScale');
  ShadowCaster.clearArrays();
});

test('setSprite({ frame }) writes the global frame id of the animation\'s first frame + 1, not its animation index', () => {
  ShadowCaster.initializeArrays(new SharedArrayBuffer(ShadowCaster.getBufferSize(N)), N);
  SpriteSheetRegistry.clearForSceneUnload();
  SpriteSheetRegistry.register('bigAtlas', { animations: { walk: ['w0', 'w1', 'w2', 'w3'], idle: ['i0', 'i1'], tree: ['t0'] } });
  try {
    const caster = new ShadowCaster(2);
    caster.setSprite({ frame: 'tree' });
    assert.equal(ShadowCaster.textureId[2], 7, 'tree is animation 2 but frame 6: the shadow programs read a frame id');
    caster.setSprite({ frame: 'walk' });
    assert.equal(ShadowCaster.textureId[2], 1);
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
    ShadowCaster.clearArrays();
  }
});

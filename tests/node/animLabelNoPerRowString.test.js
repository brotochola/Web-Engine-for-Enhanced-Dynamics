// E-07 (the animation label is no longer a string built per row): the label of a missing animation is built only
// when one is warned about, from a numeric tag. The emit kernel hands LiquidFun's misses back to the worker
// (_emitWarn); the warning's key and text are the only clue the day a texture is missing, so they are pinned here
// on the real worker.

import test from 'node:test';
import assert from 'node:assert/strict';

import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { EMIT_WARN_LF_START } from '../../src/workers/preRenderEmitClient.js';

// preRenderWorker's INVALID_TEXTURE_ID: what a miss resolves to.
const INVALID = 0xffffff;

/** A copy of the worker that records its missing-texture warnings instead of printing them. */
async function setup() {
  const worker = cloneWorker(await loadWorker('preRenderWorker.js', 'preRenderWorker'));
  const warns = [];
  worker._warnMissingTexture = (key, message) => warns.push({ key, message });
  return { worker, warns };
}

test('a LiquidFun row with no frame start warns under liquidFun:<anim>', async () => {
  const { worker, warns } = await setup();
  worker.animationFrameStart = [0, 4];
  worker.liquidFun = { textureId: new Uint16Array([1, 7]) };
  worker._emitWarn(1, EMIT_WARN_LF_START);
  assert.deepEqual(warns, [{
    key: 'frameStart:liquidFun:7',
    message: '[PRE_RENDER] animationFrameStart missing for "liquidFun:7" (animIdx=7)',
  }]);
});

test('a found frame start is returned and warns nothing', async () => {
  const { worker, warns } = await setup();
  worker.animationFrameStart = [0, 4, 9];
  worker.liquidFun = { textureId: new Uint16Array([2]) };
  worker._emitWarn(0, EMIT_WARN_LF_START);
  assert.deepEqual(warns, []);
  worker.animationNameToIndex = { zombie: 2 };
  assert.equal(worker._resolveBuiltinTextureId('zombie'), 9);
  assert.deepEqual(warns, []);
});

test('the name-based caller keeps its name in the label', async () => {
  const { worker, warns } = await setup();
  worker.animationFrameStart = [];
  worker.animationNameToIndex = { zombie: 42 };
  assert.equal(worker._resolveBuiltinTextureId('zombie'), INVALID);
  assert.deepEqual(warns.map((w) => w.key), ['frameStart:zombie:42']);
});

test('a missing animation index renders as template coercion did', async () => {
  // `${null}` is "null" and `${undefined}` is "undefined": a log line must not change silently.
  const { worker, warns } = await setup();
  worker.animationFrameStart = [0];
  for (const idx of [null, undefined, -1]) assert.equal(worker._resolveAnimFrameStart(idx, 'zombie'), INVALID);
  assert.deepEqual(warns, [
    { key: 'anim:zombie:null', message: '[PRE_RENDER] missing animation "zombie:null" (animIdx=null)' },
    { key: 'anim:zombie:undefined', message: '[PRE_RENDER] missing animation "zombie:undefined" (animIdx=undefined)' },
    { key: 'anim:zombie:-1', message: '[PRE_RENDER] missing animation "zombie:-1" (animIdx=-1)' },
  ]);
});

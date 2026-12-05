import test from 'node:test';
import assert from 'node:assert/strict';

import { InstancedSpriteBatch, POSE_STATIC_FLOATS, SPLIT_POSE_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { GPU_POSE_FLOATS, GPU_STATIC_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { spriteGlslShaders } from './engineShaderSources.mjs';

// E-82b: a split batch's streams, the GPU queue's: a 4-float pose stream and E-82's static stream. DX-ONEPATH step 3:
// it draws keyed frames only, so its uploads are the keyed tests' (gpuPackKeyed, keyedPackBatch and the rest).

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const shaders = spriteGlslShaders();

const N = 500;

function makeBatch(split) {
  return { batch: new InstancedSpriteBatch({ capacity: N, label: 'split-test', split, useWebGpu: false, shaders }) };
}

test('the batch\'s streams are the GPU queue\'s', () => {
  assert.equal(SPLIT_POSE_FLOATS, GPU_POSE_FLOATS);
  assert.equal(POSE_STATIC_FLOATS, GPU_STATIC_FLOATS);
});

test('a split batch reads its pose and its statics from two streams', () => {
  const { batch } = makeBatch(true);
  const attrs = batch.geometry.attributes;
  assert.equal(attrs.aInstXY.offset, 0);
  assert.equal(attrs.aInstRotCS.offset, 8);
  assert.equal(attrs.aInstXY.stride, 16);
  assert.equal(attrs.aInstScale.stride, 44);
  const { batch: plain } = makeBatch(false);
  assert.equal(plain.split, false);
  assert.equal(plain.geometry.attributes.aInstXY.stride, 60);
});

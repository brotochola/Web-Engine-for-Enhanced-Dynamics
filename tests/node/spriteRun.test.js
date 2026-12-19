// N-699: the shared runs of tests/helpers/spriteRun.mjs and wgslRun.mjs's mip levels, on the shipped sprite program.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { runWgsl, wgslTexture } from '../helpers/wgslRun.mjs';
import { frameTable, spritePixelRun, spriteVertexRun, wgslCall, withCpuFwidth } from '../helpers/spriteRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const sprite = readEngineShader('instancedSprite.wgsl');

test('a sprite\'s corner lands where its frame, anchor and scale put it, plain or from its statics row', () => {
  // A 10 x 20 frame anchored at its middle, at (100, 50), twice as wide: its bottom right corner at (110, 60).
  const instance = { aQuad: [1, 1], aInstAnchor: [0.5, 0.5], aInstScale: [2, 1] };
  const plain = spriteVertexRun(sprite, instance);
  assert.deepEqual(plain.position, [110, 60, 0, 1]);
  assert.deepEqual(spriteVertexRun(spriteIndexedWgsl(sprite), instance), plain, 'the indexed form, every output');
  // Trimmed: the corner is the trim's, a base moves nothing drawn.
  const trimmed = spriteVertexRun(sprite, instance, { resources: { uTexLut: frameTable(10, 20, { trim: [2, 4, 6, 8], base: [3, 1] }) } });
  assert.deepEqual(trimmed.position, [100 + (8 - 5) * 2, 50 + (12 - 10), 0, 1]);
});

test('a sprite\'s pixel is its texel times its tint, premultiplied; an additive one\'s alpha 0', () => {
  const { out, discarded } = spritePixelRun(sprite, 'mainFrag', { vColor: [0.5, 0.5, 0.5, 0.5] }, { texel: [1, 0.5, 0, 1] });
  assert.equal(discarded, false);
  assert.deepEqual(out, [0.25, 0.125, 0, 0.5]);
  assert.deepEqual(spritePixelRun(sprite, 'mainFrag', { vColor: [1, 1, 1, -0.5] }, { texel: [1, 0.5, 0, 1] }).out, [0.5, 0.25, 0, 0]);
});

test('wgslCall runs an expression over floats, vectors and integers, and gives back its type\'s width', () => {
  const fns = 'fn weedSum(a: vec2<f32>, k: f32) -> f32 { return (a.x + a.y) * k; }\n';
  assert.equal(wgslCall(fns, 'weedSum(a, k)', { a: [1, 2], k: 3 }, { returns: 'f32' }), 9);
  assert.deepEqual(wgslCall(fns, 'vec2<f32>(weedSum(a, 1.0), b)', { a: [1, 2], b: 7 }, { returns: 'vec2<f32>' }), [3, 7]);
  assert.equal(wgslCall(fns, 'w >> 3u', { w: { u32: 80 } }, { returns: 'u32' }), 10);
  assert.deepEqual(wgslCall(fns, 'vec4<f32>(c, 1.0)', { c: [0.25, 0.5, 0.75] }, { prelude: 'let unused = 1.0;' }), [0.25, 0.5, 0.75, 1]);
  assert.throws(() => wgslCall(fns, 'weedNone(a)', { a: [1, 2] }, { returns: 'f32' }), /runs with no error/);
});

test('withCpuFwidth gives every fwidth the rate asked for', () => {
  const src = '@fragment\nfn f(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n  return vec4<f32>(fwidth(uv * 8.0), 0.0, 1.0);\n}\n';
  assert.deepEqual(runWgsl(withCpuFwidth(src, 0.375), 'f', { uv: [0.5, 0.5] }).out, [0.375, 0.375, 0, 1]);
});

test('a texture\'s mip levels: textureLoad reads each, textureNumLevels and textureDimensions see them', () => {
  const src = '@group(0) @binding(0) var uMaps: texture_2d<f32>;\n@fragment\nfn f(@location(0) at: vec4<f32>) -> @location(0) vec4<f32> {\n' +
    '  let l = i32(at.x);\n  return vec4<f32>(textureLoad(uMaps, vec2<i32>(1, 0), l).x, f32(textureNumLevels(uMaps)), f32(textureDimensions(uMaps, l).x), 0.0);\n}\n';
  const level0 = Float32Array.from({ length: 4 * 2 * 4 }, (_, i) => (i % 4 === 0 ? i / 4 + 1 : 0));
  const level1 = new Float32Array([10, 0, 0, 0, 20, 0, 0, 0]);
  const level2 = new Float32Array([30, 0, 0, 0]);
  const maps = wgslTexture(4, 2, level0, { mips: [level1, level2] });
  assert.deepEqual(runWgsl(src, 'f', { at: [0, 0, 0, 0] }, { uMaps: maps }).out, [2, 3, 4, 0]);
  assert.deepEqual(runWgsl(src, 'f', { at: [1, 0, 0, 0] }, { uMaps: maps }).out, [20, 3, 2, 0]);
  assert.throws(() => runWgsl(src, 'f', {}, { uMaps: wgslTexture(4, 2, level0, { mips: [level2] }) }), /mip 1 holds 2 texels/, 'a level of the wrong size');
});

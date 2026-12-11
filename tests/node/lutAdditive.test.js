// N-418: the texture table's additive flags texel. In a 'sorted' scene the lights' halos' own frame (_lightHalo) is marked
// additive, so its sprite vertex shader sends its alpha negative and the fragments add its colour (alpha 0): a sorted
// halo adds its light as the 'add' layer does, and what stands in front still covers it. A table without such a frame
// keeps its one flags texel, so its shaders read nothing more.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TEX_LUT_FLOATS, TEX_LUT_RGBA_WIDTH, lutFlagTexels, packTextureLutRgba, textureLutLayout,
} from '../../src/render/instancedSpriteBatch.js';
import { textureLutPerRow } from '../reference/shaderReads.mjs';
import { TEX_LUT_FLAG_BITS } from '../../src/render/frameBase.js';
import { BUILTIN_TEXTURES } from '../../src/core/atlas/atlasBuiltins.js';
import { readEngineShader } from './engineShaderSources.mjs';

test('a table with an additive frame holds a second flags texel with its bit; one without keeps its width', () => {
  const n = 5;
  const lut = new Float32Array(n * TEX_LUT_FLOATS);
  assert.equal(lutFlagTexels(null), 1);
  assert.equal(lutFlagTexels(new Uint8Array(n)), 1, 'no frame flagged');
  const additive = new Uint8Array(n);
  additive[3] = 1;
  assert.equal(lutFlagTexels(additive), 2);
  const plain = textureLutLayout(n);
  const wide = textureLutLayout(n, undefined, 2);
  assert.equal(wide.width, plain.width + 1);
  assert.equal(Math.floor(wide.width / TEX_LUT_RGBA_WIDTH), wide.perRow, 'the shaders still find perRow as width / 3');
  const rgba = packTextureLutRgba(lut, n, undefined, additive);
  assert.equal(rgba.length, wide.width * wide.height * 4);
  // One row a frame (perRow 1): frame 3's additive texel, channel 0, bit 0.
  const { perRow, width } = wide;
  for (let i = 0; i < n; i++) {
    const row = (i / perRow) | 0;
    const slot = i % perRow;
    const v = rgba[(row * width + perRow * TEX_LUT_RGBA_WIDTH + 1) * 4 + ((slot / TEX_LUT_FLAG_BITS) | 0)];
    assert.equal(((v >>> (slot % TEX_LUT_FLAG_BITS)) & 1) === 1, i === 3, `frame ${i}`);
  }
  assert.equal(packTextureLutRgba(lut, n).length, plain.width * plain.height * 4);
});

test('DX-ONEPATH step 5: past 786 432 frames each group of 96 in a row has its additive texel, after its soft-or-glow one', () => {
  const n = 800000;
  const additive = new Uint8Array(n);
  const marked = [5, 95, 96, 191, 96 * 8192 + 7, n - 1];
  for (const i of marked) additive[i] = 1;
  const rgba = packTextureLutRgba(new Float32Array(0), n, undefined, additive);
  const { perRow, width, height } = textureLutLayout(n, undefined, lutFlagTexels(additive));
  assert.equal(rgba.length, width * height * 4);
  assert.equal(textureLutPerRow(width), perRow, 'the shaders find perRow from the width');
  // What instancedSprite's vertex shader reads: the group's additive texel at 3 * perRow + 2 * group + 1.
  const read = (i) => {
    const rowSlot = i % perRow;
    const g = Math.floor(rowSlot / 96);
    const s = rowSlot - 96 * g;
    const v = rgba[(Math.floor(i / perRow) * width + perRow * TEX_LUT_RGBA_WIDTH + 2 * g + 1) * 4 + ((s / TEX_LUT_FLAG_BITS) | 0)];
    return (v >>> (s % TEX_LUT_FLAG_BITS)) & 1;
  };
  for (const i of marked) assert.equal(read(i), 1, `frame ${i} additive`);
  for (const i of [0, 4, 6, 97, 190, 192, 96 * 8192 + 6, n - 2]) assert.equal(read(i), 0, `frame ${i} not`);
});

test("the halos' frame is a built-in of its own, drawn as the compact glow, unshaded where the halos join the entities", () => {
  const halo = BUILTIN_TEXTURES.find((b) => b.name === '_lightHalo');
  assert.ok(halo, 'a built-in');
  assert.equal(halo.glow, true);
});

test('the sprite shaders send an additive frame\'s alpha negative and add its colour, in both dialects', () => {
  assert.match(readEngineShader('instancedSprite.vert.glsl'), /vColor = vec4\(rgb, instA \* uColor\.a \* weedAddSign\);/);
  assert.match(readEngineShader('instancedSprite.frag.glsl'), /float a = vColor\.a < 0\.0 \? 0\.0 : t\.a \* ia;/);
  const wgsl = readEngineShader('instancedSprite.wgsl');
  assert.match(wgsl, /instA \* localUniforms\.uColor\.a \* weedAddSign/);
  assert.match(wgsl, /let a = select\(t\.a \* ia, 0\.0, in\.vColor\.a < 0\.0\);/);
});

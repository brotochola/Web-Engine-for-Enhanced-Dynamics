// N-699: the shared runs of tests/helpers/spriteRun.mjs and wgslRun.mjs's mip levels, on the shipped sprite program.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { runWgsl, wgslPart, wgslTexture } from '../helpers/wgslRun.mjs';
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

test('a matrix times a matrix runs as WGSL has it (wgslRun.mjs lays wgsl_reflect\'s product out by columns)', () => {
  // A place (translate by (10, 20)) times a scale (2, 3): the scale first, then the place.
  const square = '@fragment\nfn f(@location(0) p: vec4<f32>) -> @location(0) vec4<f32> {\n' +
    '  let place = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(10.0, 20.0, 1.0));\n' +
    '  let scale = mat3x3<f32>(vec3<f32>(2.0, 0.0, 0.0), vec3<f32>(0.0, 3.0, 0.0), vec3<f32>(0.0, 0.0, 1.0));\n' +
    '  return vec4<f32>(((place * scale) * p.xyz).xy, (place * (scale * p.xyz)).xy);\n}\n';
  assert.deepEqual(runWgsl(square, 'f', { p: [1, 1, 1, 0] }).out, [12, 23, 12, 23]);
  // The same from a uniform buffer's members (as the sprite programs' camera is).
  const uniform = 'struct U { a: mat3x3<f32>, b: mat3x3<f32> }\n@group(0) @binding(0) var<uniform> u: U;\n' +
    '@fragment\nfn f(@location(0) p: vec4<f32>) -> @location(0) vec4<f32> {\n  let m = u.a * u.b;\n  return vec4<f32>(m[2].xy, (m * p.xyz).xy);\n}\n';
  const place = [1, 0, 0, 0, 1, 0, 10, 20, 1];
  const scale = [2, 0, 0, 0, 3, 0, 0, 0, 1];
  assert.deepEqual(runWgsl(uniform, 'f', { p: [1, 1, 1, 0] }, { u: { a: place, b: scale } }).out, [10, 20, 12, 23]);
  assert.deepEqual(runWgsl(uniform, 'f', { p: [1, 1, 1, 0] }, { u: { a: scale, b: place } }).out, [20, 60, 22, 63]);
  // Not square: a 2 x 3 (3 columns of 2) times a 3 x 2 (2 columns of 3) is a 2 x 2, column by column.
  const wide = '@fragment\nfn f(@location(0) p: vec4<f32>) -> @location(0) vec4<f32> {\n' +
    '  let a = mat3x2<f32>(vec2<f32>(1.0, 2.0), vec2<f32>(3.0, 4.0), vec2<f32>(5.0, 6.0));\n' +
    '  let b = mat2x3<f32>(vec3<f32>(7.0, 8.0, 9.0), vec3<f32>(10.0, 11.0, 12.0));\n' +
    '  let m = a * b;\n  return vec4<f32>(m[0], m[1]);\n}\n';
  // Column j of a * b is a times column j of b: a (7, 8, 9) = 7 (1, 2) + 8 (3, 4) + 9 (5, 6) = (76, 100).
  assert.deepEqual(runWgsl(wide, 'f', {}).out, [76, 100, 103, 136]);
  // A scalar times a matrix stays component by component.
  const scaled = '@fragment\nfn f(@location(0) p: vec4<f32>) -> @location(0) vec4<f32> {\n' +
    '  let m = 2.0 * mat2x2<f32>(vec2<f32>(1.0, 2.0), vec2<f32>(3.0, 4.0));\n  return vec4<f32>(m[0], m[1]);\n}\n';
  assert.deepEqual(runWgsl(scaled, 'f', {}).out, [2, 4, 6, 8]);
});

test('a struct with bool members keeps each member apart, and its scalars read as scalars (select, if, a write)', () => {
  const src = 'struct S { on: bool, k: f32, n: u32 }\n' +
    'fn pick(s: S) -> f32 { return select(1.0, 2.0, s.on) * s.k + f32(s.n); }\n' +
    'fn branch(s: S) -> f32 { if (s.on) { return 2.0; } return 1.0; }\n' +
    'fn written(v: f32) -> f32 { var s = S(true, 1.0, 3u); var x = s.k; x += 1.0; s.k = v; s.on = v > 10.0; s.n += 2u; return select(0.0, 100.0, s.on) + s.k + f32(s.n) + x; }\n';
  const call = (expr) => wgslCall(src, expr, { a: [1, 20] }, { returns: 'f32' });
  assert.equal(call('pick(S(a.x > 0.5, 3.0, 4u))'), 10);
  assert.equal(call('pick(S(a.x > 1.5, 3.0, 4u))'), 7, 'false, and k and n where they were put');
  assert.deepEqual([call('branch(S(true, 1.0, 0u))'), call('branch(S(false, 1.0, 0u))')], [2, 1]);
  assert.equal(call('written(a.y)'), 100 + 20 + 5 + 2, 'a member written; a copy of one is its own');
  assert.equal(call('written(5.0)'), 5 + 5 + 2);
});

test('a right shift runs as WGSL has it: a u32\'s with zeros in, an i32\'s with its sign', () => {
  const src = 'fn weedShift(w: vec2<u32>) -> vec4<f32> {\n  let v = vec2<u32>(w.x, 7u) >> vec2<u32>(16u, 1u);\n' +
    '  return vec4<f32>(f32(w.x >> 16u), f32(bitcast<i32>(w.y << 16u) >> 16u), f32(v.x), f32(bitcast<i32>(w.y) >> 28u));\n}\n';
  // 0x80000000 >> 16 is 0x8000 (32768), not 0xffff8000; 0xfffd in a low half is -3; 0xb5040001 >> 28 as an i32 is -5.
  assert.deepEqual(wgslCall(src, 'weedShift(w)', { w: { u32: [0x80000000, 0xb504fffd] } }), [32768, -3, 32768, -5]);
});

test('an integer vector input keeps every bit (a word past 2^24), and wgslPart runs a function of a larger module', () => {
  const src = 'struct WeedPair {\n  a: u32,\n  b: u32,\n}\nfn weedLow(p: WeedPair) -> u32 { return p.a & 0xffffu; }\n' +
    'fn weedUnused() -> f32 { return undefinedName; }\n';
  const part = wgslPart(src, ['WeedPair', 'weedLow']);
  assert.ok(!part.includes('weedUnused'));
  assert.equal(wgslCall(part, 'weedLow(WeedPair(w.x, w.y))', { w: { u32: [0xfffd0003, 0xffffffff] } }, { returns: 'u32' }), 3);
  assert.throws(() => wgslPart(src, ['weedNone']), /weedNone/);
  // A constant and a binding's variable, by name, the bound texture read through them.
  const module = 'const WEED_COLUMN = 1;\n@group(2) @binding(5) var weedTable: texture_2d<f32>;\nconst WEED_COLUMNS = 2;\n' +
    'fn weedRead() -> vec4<f32> { return textureLoad(weedTable, vec2<i32>(WEED_COLUMN, 0), 0); }\n';
  const read = wgslPart(module, ['WEED_COLUMN', 'weedTable', 'weedRead']);
  assert.equal(read.split('\n').length, 4, 'the three, not WEED_COLUMNS');
  assert.deepEqual(wgslCall(read, 'weedRead()', {}, { resources: { weedTable: wgslTexture(2, 1, new Float32Array([0, 0, 0, 0, 1, 2, 3, 4])) } }), [1, 2, 3, 4]);
});

test('a vector\'s colour member takes an assignment as its x, y, z or w does; a struct\'s member named r or a stays its own', () => {
  const src = 'struct WeedRgba {\n  r: f32,\n  a: f32,\n}\nfn weedPaint() -> vec4<f32> {\n  var t = vec4<f32>(0.0);\n' +
    '  t.y = 3.0;\n  t.b = 4.0;\n  t.a = 5.0;\n  t.r += 1.0;\n  var p: WeedRgba;\n  p.a = 7.0;\n  p.r = 6.0;\n' +
    '  return t + vec4<f32>(0.0, p.r, 0.0, p.a);\n}\n';
  assert.deepEqual(wgslCall(src, 'weedPaint()'), [1, 3 + 6, 4, 5 + 7]);
});

test('an integer vector the shader builds keeps every bit, and a u32 texture\'s texel reads its words', () => {
  // A constructor, a swizzle and an operator's result: words past 2^24 and 2^31, a float's bits through a bitcast.
  const src = 'fn weedWords(w: u32) -> vec4<u32> {\n  let v = vec4<u32>(w, w + 1u, 0x3f19999au, 0xfffffffeu);\n  return v.yxzw & vec4<u32>(0xffffffffu);\n}\n';
  assert.deepEqual(wgslCall(src, 'weedWords(w)', { w: { u32: 0x80123457 } }, { returns: 'vec4<u32>' }), [0x80123458, 0x80123457, 0x3f19999a, 0xfffffffe]);
  assert.equal(wgslCall(src, 'bitcast<f32>(v.z)', { w: { u32: 0 } }, { prelude: 'let v = weedWords(w);', returns: 'f32' }), Math.fround(0.6));
  const words = new Uint32Array([0x3f19999a, 0xffffffff, 7, 0x80000001]);
  const texture = '@group(0) @binding(0) var weedWordsTex: texture_2d<u32>;\n';
  const resources = { weedWordsTex: wgslTexture(1, 1, words) };
  assert.deepEqual(wgslCall(texture, 'textureLoad(weedWordsTex, vec2<i32>(0, 0), 0)', {}, { returns: 'vec4<u32>', resources }), Array.from(words));
  assert.equal(wgslCall(texture, 'bitcast<f32>(textureLoad(weedWordsTex, vec2<i32>(0, 0), 0).x)', {}, { returns: 'f32', resources }), Math.fround(0.6));
});

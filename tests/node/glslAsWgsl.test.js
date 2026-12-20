// N-699: tests/helpers/glslAsWgsl.mjs, a GLSL program's functions read into WGSL so a test runs them on the CPU
// (tests/helpers/wgslRun.mjs), on GLSL written as the engine's vertex functions are.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { glslAsWgsl, glslFunction, glslProgramWgsl, runGlsl, wgslType } from '../helpers/glslAsWgsl.mjs';
import { f32Bits, wgslCall } from '../helpers/spriteRun.mjs';
import { wgslEntry, wgslInterpolation, wgslResources, wgslTexture } from '../helpers/wgslRun.mjs';

const GLSL = `#version 300 es
in vec2 aQuad;
uniform float uScale;
vec2 weedOff;
bool weedOn;
// A ternary inside a call, nested ternaries, a declaration without a value and an if without braces.
float weedPick(float x, uint code) {
  float y = clamp(x * uScale, -1.0, 1.0) + (weedOn ? 0.5 : 0.0);
  uint kind;
  if (code > 7u) kind = 2u;
  else if (code > 3u) kind = 1u;
  else kind = 0u;
  float k = kind == 2u ? 10.0 : kind == 1u ? 20.0 : 30.0;
  if (x < 0.0) {
    return -k;
  } else {
    y += k;
  }
  return y + weedOff.x;
}
// Bits: a float's bits from a word, a swizzle's width, a shift; a multi-line statement.
vec2 weedBits(uvec4 w) {
  vec2 f = uintBitsToFloat(w.xy);
  float s = float(int(w.z << 16u) >> 16) + unpackHalf2x16(w.w).x;
  return vec2(f.x + s,
    f.y);
}
// A built-in WGSL spells otherwise, in a function on one line.
float weedInvLen(vec2 v) { return inversesqrt(dot(v, v)); }
// A scalar compare whose left side starts with a call to a vector function: a scalar's, no any().
uvec4 weedWord(uint x) { return uvec4(0u, x, 0u, 0u); }
bool weedBit(uint x) { return (weedWord(x).y & 4u) != 0u; }
`;

test('a GLSL function reads into WGSL that runs as the GLSL would: ternaries, branches, globals', () => {
  const wgsl = glslAsWgsl(GLSL, { functions: ['weedPick', 'weedBits', 'weedInvLen', 'weedWord', 'weedBit'], globals: ['uScale', 'weedOff', 'weedOn'] });
  const pick = (x, code, on) => wgslCall(wgsl, 'weedPick(x, code)', { x, code: { u32: code } },
    { returns: 'f32', prelude: `uScale = 2.0; weedOff = vec2<f32>(0.25, 9.0); weedOn = ${on};` });
  // y = clamp(2x, -1, 1) + (on ? 0.5 : 0), then + k (10 past 7, 20 past 3, else 30), + 0.25; a negative x gives -k.
  assert.equal(pick(0.25, 9, true), 0.5 + 0.5 + 10 + 0.25);
  assert.equal(pick(0.25, 5, false), 0.5 + 20 + 0.25);
  assert.equal(wgslCall(wgsl, 'weedInvLen(v)', { v: [3, 4] }, { returns: 'f32' }), Math.fround(0.2), 'inversesqrt: WGSL\'s inverseSqrt');
  const bit = (x) => wgslCall(wgsl, 'select(0.0, 1.0, weedBit(x))', { x: { u32: x } }, { returns: 'f32' });
  assert.deepEqual([bit(4), bit(3)], [1, 0], 'f(x).y & 4u != 0u compares scalars');
  assert.equal(pick(2, 1, false), 1 + 30 + 0.25);
  assert.equal(pick(-1, 1, true), -30);
  // 1.5 and -2's bits; -3 in the low half of z (sign kept by the shift); 0.5 as a half float (0x3800).
  const bits = wgslCall(wgsl, 'weedBits(w)', { w: { u32: [f32Bits(1.5), f32Bits(-2), 0xfffd >>> 0, 0x3800] } }, { returns: 'vec2<f32>' });
  assert.deepEqual(bits, [1.5 - 3 + 0.5, -2]);
});

test('glslAsWgsl names its types and functions, and refuses what it does not read', () => {
  assert.deepEqual(['float', 'uint', 'ivec2', 'uvec4', 'vec3', 'bool'].map(wgslType), ['f32', 'u32', 'vec2<i32>', 'vec4<u32>', 'vec3<f32>', 'bool']);
  assert.ok(glslFunction(GLSL, 'weedBits').startsWith('vec2 weedBits(uvec4 w) {\n'));
  assert.equal(glslFunction(GLSL, 'weedNone'), null);
  assert.throws(() => glslAsWgsl(GLSL, { functions: ['weedNone'] }), /no function weedNone/);
  assert.throws(() => glslAsWgsl(GLSL, { functions: ['weedPick'], globals: ['uNone'] }), /no global uNone/);
  const loop = 'float weedSum(float x) {\n  float s = 0.0;\n  for (int i = 0; i < 3; i++) s += x;\n  return s;\n}\n';
  assert.throws(() => glslAsWgsl(loop, { functions: ['weedSum'] }), /no WGSL for/);
});

test('a texture read, a constant and an out parameter: the texture the test declares, the out a global it reads', () => {
  const glsl = 'uniform highp sampler2D uRows;\nconst int ROW_TEXELS = 2;\n' +
    'bool weedRow(int row, out vec4 first, out float width) {\n  first = vec4(0.0);\n  width = 0.0;\n' +
    '  if (row >= textureSize(uRows, 0).y) return false;\n  first = texelFetch(uRows, ivec2(ROW_TEXELS - 1, row), 0);\n' +
    '  width = float(textureSize(uRows, 0).x);\n  return true;\n}\n';
  const wgsl = glslAsWgsl(glsl, { functions: ['weedRow'], consts: ['ROW_TEXELS'], given: '@group(0) @binding(0) var uRows: texture_2d<f32>;' });
  const rows = wgslTexture(2, 2, new Float32Array([0, 0, 0, 0, 1, 2, 3, 4, 0, 0, 0, 0, 5, 6, 7, 8]));
  const call = (row) => wgslCall(wgsl, 'vec4<f32>(weedRow_first.xy, weedRow_width, select(0.0, 1.0, on))', { row: { i32: row } },
    { prelude: 'let on = weedRow(row);', resources: { uRows: rows } });
  assert.deepEqual(call(1), [5, 6, 2, 1], 'row 1\'s second texel, the width');
  assert.deepEqual(call(2), [0, 0, 0, 0], 'past the rows: nothing');
  // textureLod: the test's sampler, `<texture>Sampler`.
  const lod = glslAsWgsl('uniform sampler2D uRows;\nvec4 weedAt(vec2 uv) {\n  return textureLod(uRows, uv, 0.0);\n}\n', {
    functions: ['weedAt'], given: '@group(0) @binding(0) var uRows: texture_2d<f32>;\n@group(0) @binding(1) var uRowsSampler: sampler;',
  });
  assert.deepEqual(wgslCall(lod, 'weedAt(uv)', { uv: [0.75, 0.25] }, { resources: { uRows: rows } }), [1, 2, 3, 4]);
  // A call with out parameters in an if's condition: made before the if, its outs assigned, the condition reading its value.
  const branches = glslAsWgsl('bool weedHalf(float x, out float h, out float t) {\n  h = x * 0.5;\n  t = x * 3.0;\n  return x > 1.0;\n}\n' +
    'float weedUse(float x) {\n  float h;\n  float t;\n  if (!weedHalf(x, h, t)) {\n    return -h;\n  }\n' +
    '  if (weedHalf(x + 1.0, h, t) && t > 0.0) return h + t;\n  return 0.0;\n}\n', { functions: ['weedHalf', 'weedUse'] });
  assert.deepEqual([0.5, 4].map((x) => wgslCall(branches, 'weedUse(x)', { x }, { returns: 'f32' })), [-0.25, 17.5]);
  // Constants declared together, one type for all: each its own.
  const together = glslAsWgsl('const uint A = 1u, B = A + 2u, C = 4u;\nuint weedSum() {\n  return A + B + C;\n}\n', { functions: ['weedSum'], consts: ['A', 'B', 'C'] });
  assert.equal(wgslCall(together, 'f32(weedSum())', {}, { returns: 'f32' }), 8);
});

test('a counted loop with break and continue, and mod: the loop as WGSL runs it, mod as GLSL defines it', () => {
  const glsl = 'float weedSum(float limit, float step) {\n  float sum = 0.0;\n  for (int i = 0; i < 10; i++) {\n' +
    '    if (float(i) >= limit) break;\n    if (mod(float(i), step) > 0.5) continue;\n    sum += float(i);\n  }\n' +
    '  return sum + mod(-1.0, 4.0);\n}\n';
  const wgsl = glslAsWgsl(glsl, { functions: ['weedSum'] });
  const sum = (limit, step) => wgslCall(wgsl, 'weedSum(limit, step)', { limit, step }, { returns: 'f32' });
  // 0 + 2 + 4 + 6 (the odd ones skipped, 8 and on past the limit), and GLSL's mod(-1, 4) = 3 (WGSL's % gives -1).
  assert.equal(sum(7.5, 2), 15);
  assert.equal(sum(20, 3), 0 + 3 + 6 + 9 + 3);
  assert.throws(() => glslAsWgsl('float weedLoop() {\n  float x = 0.0;\n  while (x < 1.0) {\n    x += 1.0;\n  }\n  return x;\n}\n',
    { functions: ['weedLoop'] }), /while/);
});

// A whole program, as glslProgramWgsl reads it: inputs and outputs, uniforms (a matrix), a sampler, gl_InstanceID, a call
// with out arguments, mix by a bool vector, a vector's ==, a bare block, a constant in a body, discard.
const VERTEX = `#version 300 es
in vec2 aQuad;
in float aShift;
uniform mat3 uTurn;
uniform highp usampler2D uWords;
out vec2 vPlace;
flat out uint vWord;
const float HALF = 0.5;
void weedSplit(vec2 p, out float lo, out float hi) {
  lo = min(p.x, p.y);
  hi = max(p.x, p.y);
}
void main() {
  float lo;
  float hi;
  weedSplit(aQuad, lo, hi);
  vec2 picked = mix(vec2(lo), vec2(hi), greaterThan(aQuad, vec2(HALF)));
  {
    const float k = 2.0;
    picked *= k;
  }
  vec3 turned = uTurn * vec3(picked, 1.0);
  vWord = texelFetch(uWords, ivec2(gl_InstanceID, 0), 0).x;
  vPlace = aQuad == vec2(0.0) ? vec2(-1.0) : turned.xy + aShift;
  gl_Position = vec4(turned.xy, 0.0, 1.0);
}
`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vPlace;
uniform lowp sampler2DArray uTexture;
out vec4 finalColor;
void main() {
  vec4 t = texture(uTexture, vec3(vPlace, 1.0));
  if (t.a < 0.5) discard;
  finalColor = t * vPlace.x;
  // textureLod of an array: its layer apart, as texture()'s.
  finalColor.a += textureLod(uTexture, vec3(vPlace, 1.0), 0.0).b;
}
`;

test('a whole WebGL program runs: its main over its inputs, uniforms and samplers, its outputs by name', () => {
  const words = wgslTexture(2, 1, new Uint32Array([7, 0, 0, 0, 0xfffffff0, 0, 0, 0]));
  // A quarter turn: (x, y) to (-y, x).
  const run = (aQuad, instance) => runGlsl(VERTEX, 'vertex', { aQuad, aShift: 0.25, gl_InstanceID: instance },
    { uTurn: [0, 1, 0, -1, 0, 0, 0, 0, 1], uWords: words }).out;
  // (0.2, 0.9): lo 0.2, hi 0.9; x not past half picks lo, y picks hi; doubled (0.4, 1.8); turned (-1.8, 0.4).
  const out = run([0.2, 0.9], 1);
  assert.deepEqual(out.gl_Position.map((v) => Math.round(v * 1e5) / 1e5), [-1.8, 0.4, 0, 1]);
  assert.deepEqual(out.vPlace.map((v) => Math.round(v * 1e5) / 1e5), [-1.55, 0.65]);
  assert.equal(out.vWord, 0xfffffff0, 'the second instance\'s word, every bit');
  assert.deepEqual(run([0, 0], 0).vPlace, [-1, -1], 'a vector\'s == is all its components\'');
  assert.equal(run([0, 0], 0).vWord, 7);
  // The fragment: layer 1 of the array; a texel under half alpha discards.
  const layers = (a) => wgslTexture(1, 1, new Float32Array([0, 0, 0, 0, 0.5, 0.25, 1, a]), { layers: 2 });
  const pixel = runGlsl(FRAGMENT, 'fragment', { vPlace: [0.5, 0.5] }, { uTexture: layers(1) });
  assert.deepEqual(pixel, { out: { finalColor: [0.25, 0.125, 0.5, 1.5] }, discarded: false });
  assert.equal(runGlsl(FRAGMENT, 'fragment', { vPlace: [0.5, 0.5] }, { uTexture: layers(0.25) }).discarded, true);
  // What the program reads is all it is: the module's entry and bindings.
  const wgsl = glslProgramWgsl(VERTEX, 'vertex');
  assert.deepEqual(Object.keys(wgslEntry(wgsl, 'weedGlslMain').inputs).sort(), ['instance_index', 'weedIn_aQuad', 'weedIn_aShift']);
  assert.deepEqual(Object.keys(wgslEntry(wgsl, 'weedGlslMain').outputs), ['gl_Position', 'vPlace', 'vWord']);
  assert.deepEqual(Object.keys(wgslResources(wgsl)).sort(), ['uTurn', 'uWords', 'uWordsSampler']);
});

test('a program\'s flat varyings stay flat, gl_FragDepth is an output, and fwidth gives the rate a test names', () => {
  const glsl = `#version 300 es
precision highp float;
flat in float vPlain;
in vec2 vUv;
out vec4 finalColor;
void main() {
  vec2 rate = fwidth(vUv * 8.0);
  gl_FragDepth = vPlain * 0.5;
  finalColor = vec4(rate, vUv);
}
`;
  const wgsl = glslProgramWgsl(glsl, 'fragment', { fwidth: 0.25 });
  assert.deepEqual(wgslInterpolation(wgsl, 'weedGlslMain').inputs, { weedIn_vPlain: 'flat' });
  assert.deepEqual(wgslInterpolation(glslProgramWgsl(VERTEX, 'vertex'), 'weedGlslMain').outputs, { vWord: 'flat' }, 'an integer one too');
  const { out } = runGlsl(glsl, 'fragment', { vPlain: 1, vUv: [0.5, 0.75] }, {}, { fwidth: 0.25 });
  assert.deepEqual(out, { gl_FragDepth: 0.5, finalColor: [0.25, 0.25, 0.5, 0.75] });
});

// The GPU particles' vertex shaders run as JS: the text of gpuParticle.vert.glsl or gpuParticle.wgsl, its functions and
// its main up to the atlas lookup, over a ring's own memory. What a test holds against gpuParticleRecord.js (the
// numbers a particle draws) and gpuParticleEval.mjs (where they take it) is then what the GPU is given, not a third
// copy of it.
//
// The numbers are doubles, where the GPU has floats. Only the draws are rounded as it rounds them (and the birth, which
// a draw is added to): a landing is counted in whole frames, so a last bit in its inputs could move it by one.
import assert from 'node:assert/strict';

import { GPU_ENDS, GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_TEXELS, GPU_RECIPE_WORDS, GPU_WORD_ROW_SHIFT } from '../../src/util/gpuParticleLayout.js';
import { readEngineShader } from '../node/engineShaderSources.mjs';

const float = new Float32Array(1);
const uint = new Uint32Array(float.buffer);
const floatOf = (bits) => {
  uint[0] = bits;
  return float[0];
};

/** A half float's value from its 16 bits. */
export function halfValue(bits) {
  const exponent = (bits >>> 10) & 31;
  const mantissa = bits & 1023;
  const sign = bits & 0x8000 ? -1 : 1;
  if (exponent === 31) return mantissa === 0 ? sign * Infinity : NaN;
  return sign * (exponent === 0 ? mantissa * 2 ** -24 : (1024 + mantissa) * 2 ** (exponent - 25));
}

/** What a shader's text calls that JS has not: GLSL's names and WGSL's. A vector is an object of its components. */
const vector = (...v) => (v.length === 1 ? { x: v[0], y: v[0], z: v[0], w: v[0] } : { x: v[0], y: v[1], z: v[2], w: v[3] });
const both = (f) => (a, b, t) => (typeof a === 'number' ? f(a, b, t) : { x: f(a.x, b.x, t), y: f(a.y, b.y, t), z: f(a.z, b.z, t) });
const halves = (word) => ({ x: halfValue(word & 0xffff), y: halfValue(word >>> 16) });
const BUILT_INS = {
  ...Object.fromEntries(['sqrt', 'exp', 'min', 'max', 'ceil', 'floor', 'pow', 'cos', 'sin', 'fround', 'imul'].map((f) => [f, Math[f]])),
  uint: Math.trunc, int: Math.trunc, u32: Math.trunc, i32: Math.trunc, float: Number, f32: Number,
  vec2: vector, vec3: vector, vec4: vector, ivec2: vector,
  mix: both((a, b, t) => a * (1 - t) + b * t),
  normalize: (v) => {
    const length = Math.sqrt(v.x * v.x + v.y * v.y);
    return { x: v.x / length, y: v.y / length };
  },
  scaled: (v, by) => ({ x: v.x * by, y: v.y * by, z: v.z * by }),
  select: (no, yes, when) => (when ? yes : no),
  floatOf, uintBitsToFloat: floatOf, unpackHalf2x16: halves, unpack2x16float: halves,
};

/** `text` with `from`, which must be in it once, changed to `to`. */
function change(text, from, to) {
  const parts = text.split(from);
  assert.equal(parts.length, 2, `the shader has one "${from}"`);
  return parts.join(to);
}

const paramsOf = (text) => text.split(',').map((p) => /(\w+)\s*:/.exec(p)?.[1] ?? p.trim().split(/\s+/).pop()).join(', ');

/** Statements of either language as JS ones. */
function statements(text) {
  return text
    .replace(/\b(0x[0-9a-fA-F]+|[0-9]+)u\b/g, '$1')
    .replace(/>>/g, '>>>') // every shift right is of a uint, or of a slot
    .replace(/\bbitcast<f32>\(/g, 'floatOf(')
    .replace(/\bbitcast<i32>\(/g, 'i32(')
    .replace(/\b(vec[234])<f32>\(/g, '$1(')
    .replace(/\bvar (\w+): \w+;/g, 'let $1 = {};')
    .replace(/\bvar (\w+) =/g, 'let $1 =')
    .replace(/\bconst uint (?=\w+ =)/g, 'const ')
    .replace(/\b(?:float|int|uint|bool|[iu]?vec[234]) (\w+) =/g, 'let $1 =')
    .replace(/return (vec3\(.*\)) \/ ([0-9.]+);/g, 'return scaled($1, 1 / $2);')
    .replace(/\brecipe \+ ivec2\((\d), 0\)/g, 'ivec2(recipe.x + $1, recipe.y)')
    .replace(/\breturn out;/g, 'return;');
}

/**
 * A vertex shader as JS.
 * @param {'gpuParticle.vert.glsl'|'gpuParticle.wgsl'} name
 * @param {(source: string) => string} [lights] particleLightVertex or particleLightWgsl: the shader of the particles'
 *   lights, whose main runs to the light's radius; `run` then gives { x, y, z, alpha, rgb, radius }
 * @returns {{
 *   easeOf: Function, travel: Function, flightFrames: Function, floorWalk: Function,
 *   run: (ring: { recipeBits: Uint32Array }, words: Uint32Array, slot: number, now: number) => object|null,
 *   draws: Map<number, number>, reads: Set<number>,
 * }} the shader's own functions (floorWalk's answer is its vec3, { x, y, z }); `run`, its main for a particle slot of
 *   `words` at `now` (ms on the ring's epoch): where the particle is and how it looks, or null where it is not drawn;
 *   what that run drew, by GPU_DRAW: its number in its range, or 0 to 1 where the text draws no range; and which of the
 *   recipe's nine vec4 it read
 */
export function particleShader(name, lights = null) {
  const text0 = readEngineShader(name);
  const source = (lights === null ? text0 : lights(text0)).replace(/\/\/[^\n]*/g, '');
  const wgsl = name.endsWith('.wgsl');

  const constants = source.split('\n').filter((line) => /^const /.test(line)).map(statements).join('\n');
  const functions = [];
  for (const [, , fn, params, body] of source.matchAll(/^(fn|float|uint|vec3) (\w+)\(([^)]*)\)[^{]*\{\n([\s\S]*?)\n\}/gm)) {
    if (!/^main/.test(fn)) functions.push(`function ${fn}(${paramsOf(params)}) {\n${statements(body)}\n}`);
  }
  let text = functions.join('\n');
  text = change(text, 'return (h ^ (h >>> shift)) * factor;', 'return imul(h ^ (h >>> shift), factor);');
  text = change(text, 'return r.x + r.y * draw(base, k);', 'return took(k, fround(r.x + fround(r.y * draw(base, k))));');
  text = change(text, '/ 16777216.0;', '/ 16777216.0);');
  text = change(text, wgsl ? 'return f32(stir(' : 'return float(stir(', wgsl ? 'return took(k, f32(stir(' : 'return took(k, float(stir(');

  const start = wgsl ? ') -> VertexOut {\n' : 'void main() {\n';
  let main = source.slice(source.indexOf(start) + start.length);
  main = statements(main.slice(0, main.search(lights === null ? /^ {2}(?:ivec2|let) animSize = /m : /^ {2}(?:out\.)?vLocal = aQuad \* 2\.0 - 1\.0;/m)));
  main = main.replace(/\blet birth = (.*);/, 'let birth = fround($1);');
  assert.ok(main.includes('let birth = fround('), `${name} has a birth`);
  main = main.replace(/\buRecipes\[call\]/g, 'recipeOf(call)');

  // WGSL's recipe is a struct: its fields by their order in it, a vec4 each.
  const struct = /struct GpuRecipe \{\n([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
  const fields = [...struct.matchAll(/^ {2}(\w+): vec4<u32>,/gm)].map((m) => m[1]);
  if (wgsl) assert.equal(fields.length, GPU_RECIPE_TEXELS, `${name}: the recipe's fields`);

  const draws = new Map();
  const reads = new Set();
  const bound = { recipes: null, words: null, ends: new Uint32Array(GPU_ENDS.WORDS) };
  const vec4At = (at) => {
    assert.ok(at >= 0 && at + 4 <= bound.recipes.length, 'a recipe inside the ring');
    reads.add((at % GPU_RECIPE_WORDS) / 4);
    return { x: bound.recipes[at], y: bound.recipes[at + 1], z: bound.recipes[at + 2], w: bound.recipes[at + 3] };
  };
  const scope = {
    ...BUILT_INS,
    took: (k, value) => {
      draws.set(k, value);
      return value;
    },
    recipeOf: (call) => Object.defineProperties({}, Object.fromEntries(
      fields.map((field, k) => [field, { get: () => vec4At(call * GPU_RECIPE_WORDS + k * 4) }]),
    )),
    uRecipes: 'uRecipes',
    // DX-GPUBULLETS: the table of ends, a texture on WebGL and a storage buffer on WebGPU.
    uEnds: new Proxy({}, { get: (_, k) => (k === 'texture' ? 'uEnds' : bound.ends[Number(k)]) }),
    // WebGL's textures, with the rows gpuParticleLayout.js gives them.
    texelFetch: (texture, at) => {
      if (texture?.texture === 'uEnds') {
        const ends = GPU_ENDS.WORDS << GPU_ENDS.ROW_SHIFT;
        assert.ok(at.x >= 0 && at.x < ends, `texel ${at.x} of a row of ${ends}`);
        return { r: bound.ends[at.y * ends + at.x] };
      }
      const width = texture === 'uRecipes' ? GPU_RECIPE_TEXELS << GPU_RECIPE_ROW_SHIFT : 1 << GPU_WORD_ROW_SHIFT;
      assert.ok(at.x >= 0 && at.x < width, `texel ${at.x} of a row of ${width}`);
      const texel = at.y * width + at.x;
      return texture === 'uRecipes' ? vec4At(texel * 4) : { r: bound.words[texel] };
    },
  };
  const made = new Function(...Object.keys(scope), `'use strict';
    ${constants}
    ${text}
    function main(aQuad, instance, uGpuParticles, uTowardsCamera, uWords) {
      const uniforms = { uGpuParticles, uTowardsCamera };
      ${wgsl ? '' : 'const gl_InstanceID = instance; let vLocal, vColor, vAtlasUV, vPage, gl_Position;'}
      ${main}
      return ${lights === null ? '{ x, y, z, sx, sy, alpha, rgb, c, s, anim, streak, tailX, tailY, tailZ }' : '{ x, y, z, alpha, rgb, radius }'};
    }
    return { easeOf, travel, flightFrames, floorWalk, main };`)(...Object.values(scope));

  const now = { x: 0, y: 0, z: 1 };
  return {
    easeOf: made.easeOf, travel: made.travel, flightFrames: made.flightFrames, floorWalk: made.floorWalk,
    draws, reads,
    run(ring, words, slot, at, towards = { x: 0, y: 0 }, ends = null) {
      draws.clear();
      reads.clear();
      bound.recipes = ring.recipeBits;
      bound.words = words;
      bound.ends = ends ?? new Uint32Array(GPU_ENDS.WORDS << GPU_ENDS.ROW_SHIFT);
      now.x = at;
      return made.main({ x: 0, y: 0 }, slot, now, towards, words) ?? null;
    },
  };
}

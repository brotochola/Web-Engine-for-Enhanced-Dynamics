// The GPU particles' vertex shaders run as JS: the text of gpuParticle.vert.glsl or gpuParticle.wgsl, its functions and
// its main up to the atlas lookup, over a ring's own memory. What a test holds against gpuParticleRecord.js (the
// numbers a particle draws) and gpuParticleEval.mjs (where they take it) is then what the GPU is given, not a third
// copy of it.
//
// The numbers are doubles, where the GPU has floats. Only the draws are rounded as it rounds them (and the birth, which
// a draw is added to): a landing is counted in whole frames, so a last bit in its inputs could move it by one.
import assert from 'node:assert/strict';

import {
  GPU_ENDS, GPU_LANDING_TABLE, GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_TEXELS, GPU_RECIPE_WORDS, GPU_WORD_ROW_SHIFT,
} from '../../src/util/gpuParticleLayout.js';
import { landingVertex, landingWgsl, stampVertex, stampWgsl } from '../../src/render/gpuParticleLandings.js';
import { readEngineShader } from '../node/engineShaderSources.mjs';

const float = new Float32Array(1);
const uint = new Uint32Array(float.buffer);
const floatOf = (bits) => {
  uint[0] = bits;
  return float[0];
};
const bitsOf = (value) => {
  float[0] = value;
  return uint[0];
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
  vec2: vector, vec3: vector, vec4: vector, ivec2: vector, uvec4: vector,
  mix: both((a, b, t) => a * (1 - t) + b * t),
  normalize: (v) => {
    const length = Math.sqrt(v.x * v.x + v.y * v.y);
    return { x: v.x / length, y: v.y / length };
  },
  scaled: (v, by) => ({ x: v.x * by, y: v.y * by, z: v.z * by }),
  select: (no, yes, when) => (when ? yes : no),
  floatOf, uintBitsToFloat: floatOf, bitsOf, floatBitsToUint: bitsOf, unpackHalf2x16: halves, unpack2x16float: halves,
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
    .replace(/\bbitcast<u32>\(/g, 'bitsOf(')
    .replace(/\b(vec[234])<(?:f32|u32|i32)>\(/g, '$1(')
    // DX-GPUDECALS: the landing pass places its point by the matrices: here they are the identity.
    .replace(/(?:\w+\.)?uProjectionMatrix \* (?:\w+\.)?uWorldTransformMatrix \* (?:\w+\.)?uTransformMatrix \* (\w+)/g, '$1')
    .replace(/\bvar (\w+): \w+;/g, 'let $1 = {};')
    .replace(/\bvar (\w+) =/g, 'let $1 =')
    .replace(/\bconst (?:uint|int|float) (?=\w+ =)/g, 'const ')
    .replace(/\b(?:float|int|uint|bool|[iu]?vec[234]) (\w+) =/g, 'let $1 =')
    .replace(/return (vec3\(.*\)) \/ ([0-9.]+);/g, 'return scaled($1, 1 / $2);')
    .replace(/\brecipe \+ ivec2\((\d), 0\)/g, 'ivec2(recipe.x + $1, recipe.y)')
    .replace(/\breturn out;/g, 'return;');
}


/**
 * DX-GPUDECALS: the landing pass's main (gpuParticleLandings.js landingVertex / landingWgsl), whole: `run` gives
 * { position, landing }, its point (the table's texel + 0.5: the matrices are the identity here) and its four words.
 */
export const LANDING_MAIN = Object.freeze({
  edit: (text, wgsl) => (wgsl ? landingWgsl(text) : landingVertex(text)),
  start: ') -> LandingOut {\n',
  until: /^(?: {2}return out;\n)?\}$/m,
  returns: (wgsl) => (wgsl ? '{ position: out.position, landing: out.landing }' : '{ position: gl_Position, landing: vLanding }'),
});

/**
 * DX-GPUDECALS: a landing stamp's main (stampVertex / stampWgsl) up to its particle's look: `run` gives { tile, origin,
 * at, particle } for a candidate that is drawn (its tile, its slot's corner on the page, its landing), null for one that
 * is not.
 * @param {string} fragment the decal stamp fragment, GLSL
 * @param {string} fragmentWgsl the same, WGSL
 */
export function stampMain(fragment, fragmentWgsl) {
  return {
    edit: (text, wgsl) => (wgsl ? stampWgsl(text, fragmentWgsl) : stampVertex(text, fragment)),
    start: ') -> DecalStampOut {\n',
    until: /^ {2}(?:float|var) age = stampL - birth;/m,
    returns: () => '{ tile: stampTile, origin: slotOrigin, at: stampL, particle }',
  };
}

/** Particle colour main's end (null), the lights' (a function), or one of the variants above. */
function variantOf(variant, wgsl) {
  if (variant === null) {
    return {
      edit: null, start: ') -> VertexOut {\n', until: /^ {2}(?:ivec2|let) animSize = /m,
      returns: '{ x, y, z, sx, sy, alpha, rgb, c, s, anim, streak, tailX, tailY, tailZ }',
    };
  }
  if (typeof variant === 'function') {
    return {
      edit: variant, start: ') -> VertexOut {\n', until: /^ {2}(?:out\.)?vLocal = aQuad \* 2\.0 - 1\.0;/m,
      returns: '{ x, y, z, alpha, rgb, radius }',
    };
  }
  return { ...variant, edit: (text) => variant.edit(text, wgsl), returns: variant.returns(wgsl) };
}

/** No landing table: nothing is hidden or stamped (DX-GPUDECALS; particle.decals on). */
const NO_LANDINGS = Object.freeze({
  prevNow: -Infinity, decals: 1, mask: 0, slots: new Uint32Array(1), table: new Uint32Array(4),
  page: { x: 0, y: 1, z: 1, w: 1 }, stamp: { x: 1, y: 1, z: 1, w: 0 }, pageTable: { words: new Uint32Array(1), width: 1, height: 1 },
});

/**
 * A vertex shader as JS.
 * @param {'gpuParticle.vert.glsl'|'gpuParticle.wgsl'} name
 * @param {null|((source: string) => string)|object} [variant] null: the colour draws' main, to the atlas lookup;
 *   particleLightVertex or particleLightWgsl: the shader of the particles' lights, whose main runs to the light's radius
 *   (`run` then gives { x, y, z, alpha, rgb, radius }); LANDING_MAIN or stampMain(...): DX-GPUDECALS' (see them)
 * @returns {{
 *   easeOf: Function, travel: Function, flightFrames: Function, floorWalk: Function,
 *   run: (ring: { recipeBits: Uint32Array }, words: Uint32Array, slot: number, now: number) => object|null,
 *   draws: Map<number, number>, reads: Set<number>,
 * }} the shader's own functions (floorWalk's answer is its vec3, { x, y, z }); `run`, its main for a particle slot of
 *   `words` at `now` (ms on the ring's epoch): where the particle is and how it looks, or null where it is not drawn;
 *   what that run drew, by GPU_DRAW: its number in its range, or 0 to 1 where the text draws no range; and which of the
 *   recipe's nine vec4 it read
 */
export function particleShader(name, variant = null) {
  const wgsl = name.endsWith('.wgsl');
  const shape = variantOf(variant, wgsl);
  const text0 = readEngineShader(name);
  const source = (shape.edit === null ? text0 : shape.edit(text0)).replace(/\/\/[^\n]*/g, '');

  const constants = source.split('\n').filter((line) => /^const /.test(line)).map(statements).join('\n');
  const functions = [];
  for (const [, , fn, params, body] of source.matchAll(/^(fn|float|uint|vec3) (\w+)\(([^)]*)\)[^{]*\{\n([\s\S]*?)\n\}/gm)) {
    if (!/^main/.test(fn)) functions.push(`function ${fn}(${paramsOf(params)}) {\n${statements(body)}\n}`);
  }
  let text = functions.join('\n');
  text = change(text, 'return (h ^ (h >>> shift)) * factor;', 'return imul(h ^ (h >>> shift), factor);');
  // A base is a uint: the landing table's tag is compared with it.
  text = change(text, 'return h ^ (h >>> 16);', 'return (h ^ (h >>> 16)) >>> 0;');
  text = change(text, 'return r.x + r.y * draw(base, k);', 'return took(k, fround(r.x + fround(r.y * draw(base, k))));');
  text = change(text, '/ 16777216.0;', '/ 16777216.0);');
  text = change(text, wgsl ? 'return f32(stir(' : 'return float(stir(', wgsl ? 'return took(k, f32(stir(' : 'return took(k, float(stir(');

  const start = wgsl ? shape.start : 'void main() {\n';
  assert.ok(source.includes(start), `${name} has its main`);
  let main = source.slice(source.indexOf(start) + start.length);
  main = statements(main.slice(0, main.search(shape.until)));
  main = main.replace(/\blet birth = (.*);/, 'let birth = fround($1);');
  assert.ok(main.includes('let birth = fround('), `${name} has a birth`);
  main = main.replace(/\buRecipes\[call\]/g, 'recipeOf(call)');

  // WGSL's recipe is a struct: its fields by their order in it, a vec4 each.
  const struct = /struct GpuRecipe \{\n([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
  const fields = [...struct.matchAll(/^ {2}(\w+): vec4<u32>,/gm)].map((m) => m[1]);
  if (wgsl) assert.equal(fields.length, GPU_RECIPE_TEXELS, `${name}: the recipe's fields`);

  const draws = new Map();
  const reads = new Set();
  const bound = { recipes: null, words: null, ends: new Uint32Array(GPU_ENDS.WORDS), landings: NO_LANDINGS };
  const vec4At = (at) => {
    assert.ok(at >= 0 && at + 4 <= bound.recipes.length, 'a recipe inside the ring');
    reads.add((at % GPU_RECIPE_WORDS) / 4);
    return { x: bound.recipes[at], y: bound.recipes[at + 1], z: bound.recipes[at + 2], w: bound.recipes[at + 3] };
  };
  // DX-GPUDECALS: the ring's landing slots (a word a call row), its landing table (an RGBA32UI texel a slot) and the
  // decal pages' table (a word a world tile).
  const landingSlot = (at) => {
    const row = 1 << GPU_LANDING_TABLE.SLOTS_ROW_SHIFT;
    assert.ok(at.x >= 0 && at.x < row, `landing slots: texel ${at.x} of a row of ${row}`);
    return { r: bound.landings.slots[at.y * row + at.x] };
  };
  const landingTexel = (at) => {
    const row = 1 << GPU_LANDING_TABLE.ROW_SHIFT;
    assert.ok(at.x >= 0 && at.x < row, `landing table: texel ${at.x} of a row of ${row}`);
    const t = (at.y * row + at.x) * 4;
    const table = bound.landings.table;
    assert.ok(t + 4 <= table.length, `landing table: slot ${at.y * row + at.x} of ${table.length / 4}`);
    return { x: table[t], y: table[t + 1], z: table[t + 2], w: table[t + 3] };
  };
  const pageWord = (at) => {
    const { words, width, height } = bound.landings.pageTable;
    assert.ok(at.x >= 0 && at.y >= 0 && at.x < width && at.y < height, `page table: tile ${at.x}, ${at.y} of ${width} × ${height}`);
    return { r: words[at.x + at.y * width] };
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
    uLandingSlots: new Proxy({}, { get: (_, k) => (k === 'texture' ? 'uLandingSlots' : bound.landings.slots[Number(k)]) }),
    uLandings: 'uLandings',
    uPageTable: 'uPageTable',
    // WebGL's textures, with the rows gpuParticleLayout.js gives them.
    texelFetch: (texture, at) => {
      if (texture?.texture === 'uEnds') {
        const ends = GPU_ENDS.WORDS << GPU_ENDS.ROW_SHIFT;
        assert.ok(at.x >= 0 && at.x < ends, `texel ${at.x} of a row of ${ends}`);
        return { r: bound.ends[at.y * ends + at.x] };
      }
      if (texture?.texture === 'uLandingSlots') return landingSlot(at);
      if (texture === 'uLandings') return landingTexel(at);
      if (texture === 'uPageTable') return pageWord(at);
      const width = texture === 'uRecipes' ? GPU_RECIPE_TEXELS << GPU_RECIPE_ROW_SHIFT : 1 << GPU_WORD_ROW_SHIFT;
      assert.ok(at.x >= 0 && at.x < width, `texel ${at.x} of a row of ${width}`);
      const texel = at.y * width + at.x;
      return texture === 'uRecipes' ? vec4At(texel * 4) : { r: bound.words[texel] };
    },
    // WebGPU's textures: the landing table's and the page table's.
    textureLoad: (texture, at) => (texture === 'uLandings' ? landingTexel(at) : pageWord(at)),
    textureSize: () => ({ x: bound.landings.pageTable.width, y: bound.landings.pageTable.height }),
    textureDimensions: () => ({ x: bound.landings.pageTable.width, y: bound.landings.pageTable.height }),
  };
  const made = new Function(...Object.keys(scope), `'use strict';
    ${constants}
    ${text}
    function main(aQuad, instance, uGpuParticles, uTowardsCamera, uWords, uLanding, uPage, uStamp) {
      const uniforms = { uGpuParticles, uTowardsCamera, uLanding, uPage, uStamp };
      ${wgsl ? '' : 'const gl_InstanceID = instance; let vLocal, vColor, vAtlasUV, vPage, gl_Position, gl_PointSize, vLanding;'}
      ${main}
      return ${shape.returns};
    }
    return { easeOf, travel, flightFrames, floorWalk, main };`)(...Object.values(scope));

  const now = { x: 0, y: 0, z: 1 };
  const landing = { x: 0, y: 0, z: 0, w: 0 };
  return {
    easeOf: made.easeOf, travel: made.travel, flightFrames: made.flightFrames, floorWalk: made.floorWalk,
    draws, reads,
    /**
     * @param {object} [landings] DX-GPUDECALS: { prevNow, decals (1 or 0), mask (the ring's capacity - 1), slots
     *   (Uint32Array a call row), table (Uint32Array, 4 words a slot), page, stamp (uPage's and uStamp's x y z w),
     *   pageTable: { words, width, height } }: by default no table, and particle.decals on
     */
    run(ring, words, slot, at, towards = { x: 0, y: 0 }, ends = null, landings = NO_LANDINGS) {
      draws.clear();
      reads.clear();
      bound.recipes = ring.recipeBits;
      bound.words = words;
      bound.ends = ends ?? new Uint32Array(GPU_ENDS.WORDS << GPU_ENDS.ROW_SHIFT);
      bound.landings = { ...NO_LANDINGS, ...landings };
      now.x = at;
      landing.x = bound.landings.prevNow;
      landing.y = bound.landings.decals;
      landing.z = bound.landings.mask;
      return made.main({ x: 0, y: 0 }, slot, now, towards, words, landing, bound.landings.page, bound.landings.stamp) ?? null;
    },
  };
}

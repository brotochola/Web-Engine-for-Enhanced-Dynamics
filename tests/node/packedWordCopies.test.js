// M15, the packed words' copies (packedWords.test.js checks the words): the layouts written by hand in wasm/*.c, GLSL
// and WGSL read the same bits as the JS constants. The shaders are the ones the renderer builds; their decodes that are
// arithmetic run here as JS, on words the engine's own code packs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { bitReads, cDefines, shaderConstants, shaderFunction } from '../helpers/packedWord.mjs';
import { ANIM_LOOP, ANIM_START_MASK } from '../reference/animRecord.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';
import { CAST_VIEW } from '../../src/components/shadowCaster.js';
import { ANIM_CLIP_MAX, ANIM_PIECE, ANIM_RECORD } from '../../src/render/animRecord.js';
import { FACE_INNER_Z_SHIFT, FACE_Z_HEIGHT_MAX_CODE, faceFragmentGlsl, faceMapWgsl } from '../../src/render/faceMap.js';
import { unshadedParticleVertex, unshadedParticleWgsl, withoutUnshadedVertex, withoutUnshadedWgsl } from '../../src/render/gpuParticleDepth.js';
import { landingVertex, landingWgsl, stampVertex, stampWgsl } from '../../src/render/gpuParticleLandings.js';
import { particleLightVertex, particleLightWgsl } from '../../src/render/gpuParticleLights.js';
import { GBUF_FLAGS, GBUF_FLAGS_SHIFT, GBUF_ID_MASK, GBUF_MAX_BANDS, GBUF_SELF_SHIFT, GBUF_UNSHADED_BIT, gbufEntityId } from '../../src/render/gbufWord.js';
import * as pack from '../../src/render/gpuPackClient.js';
import * as queue from '../../src/render/gpuQueueLayout.js';
import { lampRectCode } from '../../src/render/lampShadowMap.js';
import * as piece from '../../src/render/pieceClipTable.js';
import { ROW_LAYER_SHIFT, spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { CASTER_ID_GLSL, CASTER_ID_WGSL, MAP_TEXEL_WGSL, sunMapVertex, sunMapWgsl } from '../../src/render/sunShadowMap.js';
import { CLOCK_MASK } from '../../src/util/animationClock.js';
import {
  GPU_CALL_PARTICLES, GPU_DRAW, GPU_ENDS, GPU_FLAG, GPU_FLIGHT, GPU_FLOOR, GPU_FRAME_MS, GPU_LANDING_TABLE, GPU_RECIPE_HAS,
  GPU_RECIPE_HAS_MORE, GPU_RECIPE_ROW_SHIFT, GPU_RECIPE_TEXELS, GPU_RECIPE_UNIT, GPU_WORD_INDEX_BITS, GPU_WORD_ROW_SHIFT,
} from '../../src/util/gpuParticleLayout.js';
import { PARTICLE_EASE_SHIFT } from '../../src/util/particleTween.js';
import { MAX_PIECE_LAYERS } from '../../src/util/sceneLoadLimits.js';

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const at = (bits, shift) => bits * 2 ** shift;

test('the readers: a C constant, a shader\'s bit reads, a decode run as JS', () => {
  assert.deepEqual(cDefines('#define A 0x40000000u /* x */\n#define B (3u << 22)\n#define C 1.5\n#define D (A + 1)\n'), { A: 0x40000000, B: 3 << 22 });
  assert.deepEqual(bitReads('(w >> 4u) & 15u; w & 0x3u; w >> 30u; (s.w >> 1u) & 1u; ww & 8u;', 'w'), [3, 0xf0, 0xc0000000]);
  assert.deepEqual(shaderFunction('vec3 f(float t) {\n  float a = floor(t / 4.0);\n  return vec3(a, t - a * 4.0, 1) * 2.0;\n}', 'f')(7), [2, 6, 2]);
  assert.equal(shaderFunction('fn f(a: f32, b: u32) -> u32 {\n  let c = u32(a);\n  return (c >> 1u) & b;\n}', 'f')(7.5, 3), 3);
});

test('the kernels\' constants are the JS ones', () => {
  const gpuPack = {
    KEY_CHANGED: pack.GPU_KEYED_CHANGED, KEY_TEX_ONLY: pack.GPU_KEYED_TEX_ONLY, GBUF_MAX_BANDS, GBUF_FLOATS: queue.GPU_GBUF_FLOATS,
    KEYED_CASTER_FLOATS: queue.GPU_KEYED_CASTER_FLOATS,
    FRAME_MIRROR: queue.KEYED_FRAME_MIRROR, FRAME_TURN_SHIFT: queue.KEYED_FRAME_TURN_SHIFT,
    PIECE_ROOT_TEXTURE: queue.KEYED_FRAME_ID, PIECE_CAST_LAYER0: queue.PIECE_CAST_LAYER0, PIECE_CAST_ROOT_STEP: queue.PIECE_CAST_ROOT_STEP,
    CAST_VIEW_FROM_CAMERA: CAST_VIEW.FROM_CAMERA, CAST_VIEW_LAMP_SHIFT: queue.CASTER_WAY_VIEW_LAMP_SHIFT,
    CW_RECORD_WORDS: queue.CASTER_WAY_RECORD_WORDS, CW_UPDATE_WORDS: queue.GPU_CASTER_WAY_UPDATE_WORDS,
    CW_SET: queue.CASTER_WAY_SET, CW_CODE: queue.CASTER_WAY_CODE, CW_SCALE_X: queue.CASTER_WAY_SCALE_X, CW_SCALE_Y: queue.CASTER_WAY_SCALE_Y,
    CW_ANCHOR_X: queue.CASTER_WAY_ANCHOR_X, CW_ANCHOR_Y: queue.CASTER_WAY_ANCHOR_Y, CW_RADIUS: queue.CASTER_WAY_RADIUS,
    CW_RADIUS_LOW: queue.CASTER_WAY_RADIUS_LOW_SHIFT, CW_LATHE_ALPHA: queue.CASTER_WAY_LATHE_ALPHA, CW_LATHE: queue.CASTER_WAY_LATHE,
    CW_OWN_BITS: queue.CASTER_WAY_FRAME_BITS, CW_VIEW_BITS: queue.CASTER_WAY_VIEW,
    SF_TABLE: pack.KEYED_SUN_TABLE, SF_UNIFORM: pack.KEYED_SUN_UNIFORM, SF_SOLID: pack.KEYED_SUN_SOLID, SF_CONTACT: pack.KEYED_SUN_CONTACT,
    SF_LAMP_GEO: pack.KEYED_SUN_LAMP_GEO,
  };
  const emit = {
    KEY_CHANGED: pack.GPU_KEYED_CHANGED, KEY_TEX_ONLY: pack.GPU_KEYED_TEX_ONLY, KEY_NONE: 0xffffffff,
    ANIM_RECORD, ANIM_LOOP, ANIM_PIECE, ANIM_CLIP_MAX, PIECE_ROOT_MAX_LAYERS: MAX_PIECE_LAYERS,
  };
  // The animation clock (the emit's frames and the logic worker's scans include it).
  const clock = { CLOCK_MASK };
  for (const [file, expected] of [['wasm/gpuPack.c', gpuPack], ['wasm/preRenderEmit.c', emit], ['wasm/animClock.h', clock]]) {
    const defines = cDefines(read(file));
    for (const [name, value] of Object.entries(expected)) assert.equal(defines[name], value >>> 0, `${file} ${name}`);
  }
});

/** Each word's fields as masks in it, by the variable the sprite programs hold it in. */
const RECORD_START = { 's1.x': [ANIM_START_MASK, ANIM_LOOP], 'weedS1.x': [ANIM_PIECE] };
const RECORD = { w6: [0xffff, at(ANIM_CLIP_MAX, 16), ANIM_RECORD], 's1.z': [0xffff, at(ANIM_CLIP_MAX, 16)] };
const LAYER = {
  'wpLayer.x': [piece.PIECE_LAYER_TEXTURE, at(0xff, piece.PIECE_LAYER_ALPHA_SHIFT), at(7, piece.PIECE_LAYER_FORM_SHIFT), piece.PIECE_LAYER_GENERAL],
};
const ROWS = { ...RECORD_START, ...RECORD, ...LAYER, 'wpLayers.y': [piece.PIECE_STEP_LAYERS], aInstRow: [2 ** ROW_LAYER_SHIFT - 1, at(0xff, ROW_LAYER_SHIFT)] };
const CASTS = {
  ...RECORD_START, ...LAYER,
  w6: RECORD.w6,
  's1.z': [...RECORD['s1.z'], 0x8000ffff], // the record without its clip, the cast direction's put in
  'wpLayers.y': [piece.PIECE_STEP_LAYERS, piece.PIECE_STEP_TURNED_POSE, at(0xffff, piece.PIECE_GROUND_SHIFT)],
  row: [piece.PIECE_CLIP_ACTION_ROW, at(3, piece.PIECE_CLIP_DIRECTION_SHIFT)],
  aInstFrame: [queue.KEYED_FRAME_ID, at(queue.KEYED_FRAME_TURN, queue.KEYED_FRAME_TURN_SHIFT), queue.PIECE_CAST_LAYER0, queue.KEYED_FRAME_MIRROR],
  'weedW.x': [
    queue.CASTER_WAY_CODE, queue.CASTER_WAY_SCALE_X, queue.CASTER_WAY_SCALE_Y, queue.CASTER_WAY_ANCHOR_X, queue.CASTER_WAY_ANCHOR_Y,
    queue.CASTER_WAY_RADIUS, at(15, queue.CASTER_WAY_RADIUS_LOW_SHIFT), queue.CASTER_WAY_SET,
  ],
  'weedW.y': [queue.CASTER_WAY_FRAME, at(0xfff, queue.CASTER_WAY_FRAME_BITS)],
  // DX-CASTER's code: the light's kind is read off the low bits (the lamps' shifted there), then orient, opacity, axis.
  castCode: [7, at(7, 3), at(1, 6), at(255, 7), at(63, 15)],
};
// N-492: the foot length (CASTER_WAY_FOOT_SHIFT) beside each light's view.
const FOOT = at(15, queue.CASTER_WAY_FOOT_SHIFT);
const SUN_CASTS = { ...CASTS, 'weedW.z': [3, FOOT] };
const LAMP_CASTS = { ...CASTS, 'weedW.z': [at(3, queue.CASTER_WAY_VIEW_LAMP_SHIFT), FOOT] };

const reads = (source, words) => Object.fromEntries(Object.keys(words).map((name) => [name, bitReads(source, name)]));
const sorted = (words) => Object.fromEntries(Object.entries(words).map(([name, masks]) => [name, [...masks].sort((a, b) => a - b)]));

test('the sprite programs read each word\'s fields, in GLSL and in WGSL', () => {
  const colour = spriteGlslShaders().spriteVert;
  const colourWgsl = readEngineShader('instancedSprite.wgsl');
  const shadow = readEngineShader('instancedSpriteShadow.vert.glsl');
  const shadowWgsl = readEngineShader('instancedSpriteShadow.wgsl');
  const casts = { shadow: true, casterRows: true };
  const programs = [
    ['by row, GLSL', spriteIndexedVertex(colour, { poseBlock: 1024 }), ROWS],
    ['by row, WGSL', spriteRowsWgsl(spriteIndexedWgsl(colourWgsl), 1024), ROWS],
    ['the sun\'s casters, GLSL', sunMapVertex(spriteIndexedVertex(shadow, casts)), SUN_CASTS],
    ['the sun\'s casters, WGSL', sunMapWgsl(spriteIndexedWgsl(shadowWgsl, casts)), SUN_CASTS],
    ['the lamps\' casters, GLSL', spriteIndexedVertex(shadow, { ...casts, light: true }), LAMP_CASTS],
    ['the lamps\' casters, WGSL', spriteIndexedWgsl(shadowWgsl, { ...casts, light: true }), LAMP_CASTS],
  ];
  for (const [name, source, words] of programs) assert.deepEqual(reads(source, words), sorted(words), name);
});

test('the G-buffer word: every read in the passes is one of its fields', () => {
  const fields = [GBUF_ID_MASK, at(63, GBUF_FLAGS_SHIFT), at(GBUF_FLAGS.FLOOR, GBUF_FLAGS_SHIFT), at(1, GBUF_UNSHADED_BIT), at(3, GBUF_SELF_SHIFT)];
  const glsl = faceFragmentGlsl(readEngineShader('faceMap.frag.glsl'), { gbuf: true, unshaded: true });
  const wgsl = faceMapWgsl(readEngineShader('instancedSprite.wgsl'), { gbuf: true, unshaded: true });
  const seen = new Set();
  for (const [name, source] of [['faceMap GLSL', glsl], ['faceMap WGSL', wgsl], ['pixelDepth.js', read('src/render/pixelDepth.js')]]) {
    const masks = ['word', 'dfw', 'dw', 'fmWord', 'gbufWord', 'uint(gbuf.x)', 'u32(gbuf.x)', 'uint(aInstGbuf.x)', 'u32(aInstGbuf.x)']
      .flatMap((word) => bitReads(source, word));
    assert.ok(masks.length >= 3, `${name} reads the word`);
    for (const mask of masks) {
      assert.ok(fields.includes(mask), `${name} reads bits 0x${mask.toString(16)}`);
      seen.add(mask);
    }
    if (source.includes('flags & ')) assert.deepEqual(bitReads(source, 'flags'), [GBUF_FLAGS.NORMALS_MASK, GBUF_FLAGS.FLOOR], name);
  }
  assert.equal(seen.size, fields.length, 'each field is read somewhere');
  assert.ok(bitReads(wgsl, 'faceHeight').includes(FACE_Z_HEIGHT_MAX_CODE) && FACE_Z_HEIGHT_MAX_CODE === 2 ** FACE_INNER_Z_SHIFT - 1);
});

test('a GPU particle\'s eases, in GLSL and in WGSL', () => {
  // Written by hand: PARTICLE_EASE_SHIFT is particleTween.js's, whose imports a shader chunk does not take in, and the
  // eases' 4 bits are written by hand in the JS that packs them too (gpuEffect.js).
  const eases = Object.values(PARTICLE_EASE_SHIFT).map((shift) => at(15, shift));
  for (const name of ['gpuParticle.vert.glsl', 'gpuParticle.wgsl']) {
    const source = readEngineShader(name);
    // rgbOf's `bits` is a tint.
    const main = source.slice(source.search(/void main\(|@vertex/));
    assert.deepEqual(bitReads(main, 'bits'), [...eases].sort((a, b) => a - b), name);
  }
});

test('a GPU particle\'s layout: the constants both shaders take from gpuParticleLayout.js', () => {
  // F4, N-696: a chunk (shaderChunks.js particleConstants) writes them into both, so the shaders, the variants made of
  // them and gpuParticleRecord.js draw and move the same numbers.
  const prefixed = (prefix, object) => Object.fromEntries(Object.entries(object).map(([k, v]) => [`${prefix}${k}`, v >>> 0 === v || v < 0 ? v >>> 0 : v]));
  const rowMask = (shift) => 2 ** shift - 1;
  const layout = {
    ...prefixed('HAS_', GPU_RECIPE_HAS), HAS_MORE: GPU_RECIPE_HAS_MORE, ...prefixed('DRAW_', GPU_DRAW), ...prefixed('FLAG_', GPU_FLAG),
    ...prefixed('FLOOR_', GPU_FLOOR), ...prefixed('FLIGHT_', GPU_FLIGHT), ...GPU_RECIPE_UNIT, FRAME_MS: GPU_FRAME_MS,
    WORD_INDEX_BITS: GPU_WORD_INDEX_BITS, WORD_INDEX_MASK: GPU_CALL_PARTICLES - 1,
    WORD_ROW_SHIFT: GPU_WORD_ROW_SHIFT, WORD_ROW_MASK: rowMask(GPU_WORD_ROW_SHIFT),
    RECIPE_ROW_SHIFT: GPU_RECIPE_ROW_SHIFT, RECIPE_ROW_MASK: rowMask(GPU_RECIPE_ROW_SHIFT), RECIPE_TEXELS: GPU_RECIPE_TEXELS,
    ENDS_WORDS: GPU_ENDS.WORDS, ENDS_END_F: GPU_ENDS.END_F, ENDS_ROW_SHIFT: GPU_ENDS.ROW_SHIFT, ENDS_ROW_MASK: rowMask(GPU_ENDS.ROW_SHIFT),
    LANDING_ROW_SHIFT: GPU_LANDING_TABLE.ROW_SHIFT, LANDING_ROW_MASK: rowMask(GPU_LANDING_TABLE.ROW_SHIFT),
    SLOTS_ROW_SHIFT: GPU_LANDING_TABLE.SLOTS_ROW_SHIFT, SLOTS_ROW_MASK: rowMask(GPU_LANDING_TABLE.SLOTS_ROW_SHIFT),
  };
  for (const name of ['gpuParticle.vert.glsl', 'gpuParticle.wgsl']) {
    assert.deepEqual(shaderConstants(readEngineShader(name)), layout, name);
  }
});

test('a GPU particle\'s shaders and their variants write none of the layout\'s numbers by hand', () => {
  // The files as written (the chunk not in), and what the variants put in them. Left by hand, as the JS has them: the
  // eases' shifts (above), the HAS bits' and the first frame's halves of their word, the frame ids' halves, the hash's.
  const glsl = read('src/shaders/gpuParticle.vert.glsl');
  const wgsl = read('src/shaders/gpuParticle.wgsl');
  const fragment = readEngineShader('decalStamp.frag.glsl');
  const fragmentWgsl = readEngineShader('decalStampFrag.wgsl');
  const texts = {
    glsl, wgsl, landing: landingVertex(glsl), landingWgsl: landingWgsl(wgsl), stamp: stampVertex(glsl, fragment),
    stampWgsl: stampWgsl(wgsl, fragmentWgsl).slice(0, -fragmentWgsl.length), light: particleLightVertex(glsl),
    lightWgsl: particleLightWgsl(wgsl), unshaded: unshadedParticleVertex(glsl, true), unshadedWgsl: unshadedParticleWgsl(wgsl, true),
    afterLight: withoutUnshadedVertex(glsl), afterLightWgsl: withoutUnshadedWgsl(wgsl),
  };
  const numbers = /\b(?:16\.67|16\.0|100\.0|1e-5|1e9|0\.0001|2\.0002|0\.050005)\b|& (?:127|1023|2047|4095)u?\b|\* 9\b/;
  for (const [name, text] of Object.entries(texts)) {
    const code = text.replace(/\/\/[^\n]*/g, '');
    assert.equal(numbers.exec(code)?.[0], undefined, `${name}: a number of the layout's written by hand`);
    for (const word of ['floorBits', 'spans', 'particle', 'gl_InstanceID', 'call', 'streaks.y', 'landingSlot', 'tableSlot', 'stampSlot', 'stampAt']) {
      assert.deepEqual(bitReads(code, word), [], `${name}: ${word}'s bits by hand`);
    }
    const main = code.slice(code.search(/void main\(|@vertex/));
    for (const read of bitReads(main, 'bits')) assert.ok(Object.values(PARTICLE_EASE_SHIFT).some((shift) => read === at(15, shift)), `${name}: bits & ${read}`);
  }
});

test('the light pass reads back a lamp tile\'s rect, and the maps the caster\'s id', () => {
  for (const name of ['lightingBasic.frag.glsl', 'lightingBasic.wgsl']) {
    const lampRect = shaderFunction(readEngineShader(name), 'lampRect');
    for (const rect of [[0, 0, 16], [4080, 0, 16], [0, 4080, 16], [3072, 3072, 1024], [4080, 4080, 1024]]) {
      assert.deepEqual(lampRect(Math.fround(-(lampRectCode(...rect) + 1))), rect, `${name} at ${rect}`);
    }
  }
  for (const source of [CASTER_ID_GLSL, CASTER_ID_WGSL]) {
    const id = shaderFunction(source, 'casterEntityId');
    for (const entity of [0, 1, 65534, 65535, 2 ** 20 - 2]) assert.equal(id(entity), gbufEntityId(entity), `entity ${entity}`);
    assert.equal(id(-1), 0);
  }
  // A map's texel holds the id in two 8-bit channels.
  assert.deepEqual(bitReads(MAP_TEXEL_WGSL, 'id'), [0xff, 0xffffff00]);
});

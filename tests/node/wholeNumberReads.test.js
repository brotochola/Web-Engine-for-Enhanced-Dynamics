/**
 * N-698: whole numbers the shaders get in a float32 (an instance's G-buffer word, a face's normal and height codes, a
 * depth foot code, a shadow caster's id) are read as the whole number the float holds. A float32 holds every whole number
 * to 2^24, but from 2^23 on nothing between them: x + 0.5 is a tie there, which the GPU rounds to the even neighbour, so
 * the old `u32(x + 0.5)` read an odd one one high (a word of selfShadow 'off' named the next entity in the ids map; a
 * face at innerZ 4 to 7 stood 1/64 px high, the top code wrapped to 0; a depth foot sat 1/256 px low).
 *
 * The WGSL runs on the CPU (wgslRun.mjs), rounding f32 as a GPU does, at 2^23 + 1, odd values above it and 2^24 - 1, in
 * each family of reads; the GLSL twins have no CPU run, so the last test holds the shape of every such read in src.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  FACE_CODE_SCALE,
  FACE_OCT_HALF,
  FACE_OCT_MID,
  FACE_ROW_Z_UNITS,
  encodeFaceHeight,
  encodeFaceNormal,
  faceMapWgsl,
  gbufAttributeWgsl,
} from '../../src/render/faceMap.js';
import { FACE_INNER_Z_TIE, GBUF_SPLIT_VERTEX, gbufDepthWgsl, pixelDepthTerms, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from '../../src/render/depthFootTerms.js';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { GBUF_FLAGS, GBUF_FOOT_NONE, gbufWord } from '../../src/render/gbufWord.js';
import { MAP_TEXEL_WGSL } from '../../src/render/sunShadowMap.js';
import { DECO_POSE_WGSL, decoFaceMirrorX } from '../../src/render/decorationGpuSway.js';
import { floatBits, runWgsl, wgslEntry, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const shader = readEngineShader;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const OFF_TARGET = [2, 2, 2, 1];
const f32Bits = (f) => new Uint32Array(new Float32Array([f]).buffer)[0];
/** A code as a tile offset carries it: code / FACE_CODE_SCALE in a float32 (gpuPack.c TILE_OFF_SCALE). */
const rowCode = (code) => Math.fround(code / FACE_CODE_SCALE);
const near = (actual, expected, what, eps) =>
  [].concat(expected).forEach((e, i) => assert.ok(Math.abs([].concat(actual)[i] - e) <= eps, `${what}[${i}]: ${[].concat(actual)} vs ${[].concat(expected)}`));

// The words of the tests (gbufWord.js): an entity's low part 65535 (entity 65534) with selfShadow 'off' (bit 23), so the
// word is odd and past 2^23; one high it would carry into the bits above (no entity, other flags).
/** Flags bits 16-20 all set, the unshaded bit (21) clear: one high reads unshaded. */
const W_NOT_UNSHADED = gbufWord(65534, 31, 2);
/** The surface bit (FLOOR, bit 18) set: one high reads no entity and no surface. */
const W_FLOOR = gbufWord(65534, GBUF_FLAGS.FLOOR, 2);
/** No flags: one high reads no entity. */
const W_ENTITY = gbufWord(65534, 0, 2);
/** Every bit: 2^24 - 1. */
const W_TOP = gbufWord(65534, 63, 3);

test('the words of these tests are odd and past 2^23', () => {
  assert.deepEqual([W_NOT_UNSHADED, W_FLOOR, W_ENTITY, W_TOP], [2 ** 23 + 2 ** 21 - 1, 2 ** 23 + 4 * 65536 + 65535, 2 ** 23 + 65535, 2 ** 24 - 1]);
  // Below 2^23 the same words with selfShadow 0 read alike either way: the runs compare with them.
  assert.ok(gbufWord(65534, GBUF_FLAGS.FLOOR, 0) < 2 ** 23);
});

// ---- the sprite programs' runs ----

/** An instance: a 64 x 64 frame anchored at its foot's middle at (10, 300), unturned, white, no words of its own. */
const INSTANCE = {
  aQuad: [0.5, 1], aInstXY: [10, 300], aInstScale: [1, 1], aInstAnchor: [0.5, 1], aInstRotCS: [1, 0], aInstDepth: 0.5, tint: 0xffffffff,
  aInstTexId: 0, aInstTileInv: [0, 0], aInstTileOff: [0, 0], aInstGbuf: [0, 0, GBUF_FOOT_NONE], weedInstance: 200,
};
/** The texture table: one 64 x 64 frame and its two flags texels (frameBase.js), plain. */
const FRAME = wgslTexture(5, 1, new Float32Array([64, 64, 0, 0, 1, 1, 0, 0, 64, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
/** The depth terms (pixelDepthTerms): the floor drawn half as tall, a px of height 0.8 px up, a 600 px view from y 100. */
const TERMS = Array.from(pixelDepthTerms(new Float32Array(4), 0.5, 0.8, 100, 600));

/** The module's uniform group's members of these (its struct has uFaceSpace with faces, uDepth with pixel depth). */
function uniformsOf(source) {
  const members = Object.keys(wgslStruct(source, wgslResources(source).uniforms.type));
  return Object.fromEntries(Object.entries({ uFaceSpace: [1, 1, 0, 0], uDepth: TERMS }).filter(([name]) => members.includes(name)));
}

/** mainVert of a module for one corner of one instance (its statics from it where the module is indexed). */
function vertexRun(source, instance = {}) {
  const declared = wgslEntry(source, 'mainVert').inputs;
  const i = { ...INSTANCE, ...instance };
  const resources = {
    uTexLut: FRAME,
    uMapsLut: wgslTexture(1, 1, new Float32Array([0, 0, 0, 0])),
    uniforms: uniformsOf(source),
    globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY },
    localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] },
  };
  if (declared.aInstSlot) {
    resources.uStatics = new Uint32Array([
      f32Bits(i.aInstScale[0]), f32Bits(i.aInstScale[1]), f32Bits(i.aInstAnchor[0]), f32Bits(i.aInstAnchor[1]),
      0, i.tint, f32Bits(i.aInstTexId), f32Bits(i.aInstTileInv[0]),
      f32Bits(i.aInstTileInv[1]), f32Bits(i.aInstTileOff[0]), f32Bits(i.aInstTileOff[1]), 0,
    ]);
  }
  const inputs = { ...i, aInstTintBits: floatBits(i.tint), aInstSlot: 0 };
  return runWgsl(source, 'mainVert', Object.fromEntries(Object.entries(inputs).filter(([name]) => name in declared)), resources).out;
}

/** A fragment `entry` for one pixel of a 1 x 1 opaque frame, over the varyings given (those the entry has). */
function pixelRun(source, entry, vary = {}) {
  const declared = wgslEntry(source, entry).inputs;
  const all = {
    vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vPlace: [0.5, 0.5], vRepeat: [0, 0, 0], vLocal: [0.5, 0.5], vNormalTurn: [1, 0, 1, 1],
    vMapScale: 1, vMapsWin: [0, 0, 0, 0], vWorld: [10, 300], vFootY: 300, vRenderLift: [0, 0], vDepthFoot: [600, 5, 1, 0], vPlain: 0,
    ...vary,
  };
  return runWgsl(source, entry, Object.fromEntries(Object.entries(all).filter(([name]) => name in declared)),
    { uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, 1])), uniforms: uniformsOf(source) });
}

/** Runs `call`, a vec4<f32> expression of `args` (each a vec4<f32>, by name), through a fragment entry added to `source`. */
function wgslCall(source, call, args) {
  const params = Object.keys(args).map((name, i) => `@location(${i}) ${name}: vec4<f32>`).join(', ');
  return runWgsl(`${source}\n@fragment\nfn weedTestCall(${params}) -> @location(0) vec4<f32> {\n  return ${call};\n}\n`, 'weedTestCall', args).out;
}

/** A sprite WGSL whose words are the batch's row stream's (aInstGbuf), as the G-buffer programs take them. */
const WORDS_WGSL = gbufAttributeWgsl(shader('instancedSprite.wgsl'));
const RAW_WGSL = shader('instancedSprite.wgsl');

/**
 * A pixel-depth module with the instance's words fixed (its row stream: word, band 0), before mainVert's first statement.
 */
function withWords(wgsl, word) {
  const body = '  var out: VertexOut;\n';
  assert.equal(wgsl.split(body).length, 2, 'mainVert\'s first statement');
  return wgsl.replace(body, `${body}  let aInstGbuf = vec3<f32>(${word}.0, 0.0, 0.0);\n`);
}

test('a word past 2^23 reads whole in the face map, the ids map and the unshaded passes', () => {
  const face = faceMapWgsl(WORDS_WGSL, { gbuf: true, unshaded: true });
  // DX-UNSHADED's read (unshadedOf): bit 21 alone.
  const unshaded = (word) => wgslCall(face, 'vec4<f32>(unshadedOf(a.xy, vec4<f32>(0.0)), 0.0, 0.0, 0.0)', { a: [word, 0, 0, 0] })[0];
  assert.equal(unshaded(W_NOT_UNSHADED), 0, 'not unshaded');
  assert.equal(unshaded(W_TOP), 1, 'unshaded');
  // The ids texel (idsTexel) of the top word: id 65535, selfShadow 3 (no mode: off).
  const ids = wgslCall(face, 'idsTexel(g.xy, g.z > 0.5, g.w)', { g: [W_TOP, 0, 1, 1] }).map((v) => Math.round(v * 255));
  assert.deepEqual(ids, [255, 255, 0, 255], 'id 65535, its self-shadow off');
  // The face pass with words: an entity that is not unshaded writes its texel; an unshaded one nothing.
  const pixel = (word) => pixelRun(face, 'mainFragFace', { vGbuf: [word, 0] });
  assert.equal(pixel(W_NOT_UNSHADED).discarded, false, 'the face texel');
  assert.equal(pixel(W_TOP).discarded, true, 'unshaded: the unshaded pass draws it');
  // The unshaded mask's vertex (E-457) keeps the unshaded instances alone, plain and indexed.
  for (const [form, mask] of [
    ['plain', faceMapWgsl(WORDS_WGSL, { gbuf: true, unshaded: true, unshadedMask: true })],
    ['indexed', spriteIndexedWgsl(faceMapWgsl(WORDS_WGSL, { gbuf: true, unshadedMask: true }))],
  ]) {
    assert.deepEqual(vertexRun(mask, { aInstGbuf: [W_NOT_UNSHADED, 0, GBUF_FOOT_NONE] }).position, OFF_TARGET, `${form}: cut`);
    assert.notDeepEqual(vertexRun(mask, { aInstGbuf: [W_TOP, 0, GBUF_FOOT_NONE] }).position, OFF_TARGET, `${form}: kept`);
  }
  // N-482's foot (FOOT_SORT): a row with an entity keeps its quad's foot, a row of none (its low part 0) stands on its y.
  // (Anchored at its top, so its quad's foot is 64 px below its y.)
  const footOf = (word) => vertexRun(faceMapWgsl(WORDS_WGSL, { gbuf: true }), { aInstAnchor: [0, 0], aInstGbuf: [word, 0, GBUF_FOOT_NONE] }).vFootY;
  assert.equal(footOf(W_ENTITY), footOf(gbufWord(65534, 0, 0)), 'an entity\'s foot');
  assert.notEqual(footOf(W_ENTITY), footOf(0), 'not a row of no entity');
});

test('a word past 2^23 reads whole in the depth passes', () => {
  // H-EDGE's plain frame (vPlain): an unshaded word clears it, and a plain frame's instance at a tint alpha of 1 leaves the
  // edge pass.
  for (const faces of [false, true]) {
    const edge = (word) => vertexRun(withWords(pixelDepthWgsl(RAW_WGSL, { gbuf: true, faces, plainEdge: true }), word)).position;
    assert.deepEqual(edge(W_NOT_UNSHADED), OFF_TARGET, `faces ${faces}: plain, not unshaded`);
    assert.notDeepEqual(edge(W_TOP), OFF_TARGET, `faces ${faces}: unshaded`);
    // N-482's floor mark: an entity's row is no floor.
    const mark = (word) => vertexRun(withWords(pixelDepthWgsl(RAW_WGSL, { gbuf: true, faces, cull: 'floorMark' }), word)).position;
    assert.deepEqual(mark(W_ENTITY), OFF_TARGET, `faces ${faces}: an entity's row`);
    assert.notDeepEqual(mark(0), OFF_TARGET, `faces ${faces}: a row of no entity`);
  }
  // With faces, an entity lying on the floor (its surface bit) takes its pixel's floor place: at its quad's top, not its foot's.
  const floorAt = (word) => vertexRun(withWords(pixelDepthWgsl(RAW_WGSL, { gbuf: true, faces: true, cull: 'flat' }), word), { aQuad: [0.5, 0] }).vDepthFloor;
  assert.equal(floorAt(W_FLOOR), floorAt(gbufWord(65534, GBUF_FLAGS.FLOOR, 0)), 'lying on the floor');
  assert.notEqual(floorAt(W_FLOOR), floorAt(W_ENTITY), 'standing');
  // The pixel: an unshaded word writes no depth in the opaque pass (glow); without faces a surface word's floor place is
  // its pixel's.
  const keep = pixelDepthWgsl(RAW_WGSL, { gbuf: true, faces: true, cull: 'heights' });
  assert.equal(pixelRun(keep, 'mainFrag', { vDepthWord: [W_NOT_UNSHADED, 0] }).discarded, false, 'kept: not unshaded');
  assert.equal(pixelRun(keep, 'mainFrag', { vDepthWord: [W_TOP, 0] }).discarded, true, 'unshaded: the edge pass\'s');
  const stepped = pixelDepthWgsl(RAW_WGSL, { gbuf: true });
  const depth = (word) => pixelRun(stepped, 'mainFrag', { vDepthWord: [word, 0], vWorld: [10, 236] }).out.depth;
  assert.equal(depth(W_FLOOR), depth(gbufWord(65534, GBUF_FLAGS.FLOOR, 0)), 'a surface word');
  assert.notEqual(depth(W_FLOOR), depth(W_ENTITY));
  // E-378's split of the G-buffer pass without faces: an entity lying on the floor is the pixel program's.
  const split = gbufDepthWgsl(faceMapWgsl(WORDS_WGSL, { gbuf: true }), { faces: false, split: GBUF_SPLIT_VERTEX });
  assert.deepEqual(vertexRun(split, { aInstGbuf: [W_FLOOR, 0, GBUF_FOOT_NONE] }).position, OFF_TARGET, 'lying: the pixel program\'s');
  assert.notDeepEqual(vertexRun(split, { aInstGbuf: [W_ENTITY, 0, GBUF_FOOT_NONE] }).position, OFF_TARGET, 'standing: the vertex program\'s');
});

/** A normal code's octahedral u and v (FACE_OCT_MID + FACE_OCT_HALF · u). */
const octCode = (u, v) => u * 4096 + v;
/** The normal codes: 2^23 + 1, a wall facing east (odd v), odd codes off the axes, the top (2^24 - 1). */
const NORMAL_CODES = [octCode(2048, 1), encodeFaceNormal(1, 0, 0), octCode(2048, 3069), octCode(4093, 4093), 2 ** 24 - 1];

test('a face\'s normal code past 2^23 reads whole in the face map, the depth and a flipped parent\'s decorations', () => {
  assert.equal(encodeFaceNormal(1, 0, 0), octCode(4093, 2047), 'a wall facing east is past 2^23 and odd');
  const plain = faceMapWgsl(RAW_WGSL);
  const indexed = spriteIndexedWgsl(plain);
  const depth = pixelDepthWgsl(RAW_WGSL, { faces: true, cull: 'flat' });
  const height = encodeFaceHeight(10);
  for (const code of NORMAL_CODES) {
    const f = [(code >>> 12) - FACE_OCT_MID, (code & 4095) - FACE_OCT_MID].map((c) => c / FACE_OCT_HALF);
    // The face map's normal bytes (127 + 126 u, of 255), plain and indexed.
    const tileOff = [rowCode(code), rowCode(height)];
    for (const [form, source] of [['plain', plain], ['indexed', indexed]]) {
      near(vertexRun(source, { aQuad: [0, 0], aInstTileOff: tileOff }).vFaceOct, f.map((c) => (c * 126 + 127) / 255), `${form} ${code}`, 1e-6);
    }
    // The depth's plane at a corner off the face's position (pixelDepth.js facesDepthCoreWgsl, here in doubles).
    const out = vertexRun(depth, { aQuad: [0, 0], aInstTileOff: tileOff });
    const n = [f[0], f[1], 1 - Math.abs(f[0]) - Math.abs(f[1])];
    const t = Math.max(-n[2], 0);
    n[0] += n[0] >= 0 ? -t : t;
    n[1] += n[1] >= 0 ? -t : t;
    const d = [out.vWorld[0] - 10, out.vWorld[1] - 300];
    const slope = n[2] + n[1] * TERMS[1] * TERMS[0];
    const dz = Math.abs(slope) > 0.02 ? -(n[0] * d[0] + n[1] * d[1] * TERMS[0]) / slope : 0;
    near(out.vDepthFloor, (out.vWorld[1] + TERMS[1] * (10 + dz)) * TERMS[0], `the depth's plane, ${code}`, 2e-3);
  }
  // DX-GPUDECO: a face under a parent flipped in x (weedDecoFaceMirror) swaps east and west, as decoFaceMirrorX does.
  const mirror = (code) => wgslCall(DECO_POSE_WGSL, 'vec4<f32>(weedDecoFaceMirror(a.x), 0.0, 0.0, 0.0)', { a: [rowCode(code), 0, 0, 0] })[0] * FACE_CODE_SCALE;
  for (const code of [octCode(2048, 1), encodeFaceNormal(1, 0, 0), octCode(4093, 4093), octCode(2048, 3069)]) {
    assert.equal(mirror(code), decoFaceMirrorX(code), `mirrored ${code}`);
  }
});

test('a face\'s height code past 2^23 (innerZ 4 to 7) reads whole in the depth', () => {
  // At the face's position (no plane offset), facing the camera: its floor place is its height's plus innerZ ties.
  const depth = pixelDepthWgsl(RAW_WGSL, { faces: true, cull: 'flat' });
  const up = rowCode(encodeFaceNormal(0, 0, 1));
  for (const [z, k] of [[1 / FACE_ROW_Z_UNITS, 4], [3.203125, 5], [32767.984375, 7], [0.015625, 7]]) {
    const code = encodeFaceHeight(z, k);
    assert.ok(code > 2 ** 23 && code % 2 === 1, `${code}: odd, past 2^23`);
    const { vDepthFloor } = vertexRun(depth, { aInstTileOff: [up, rowCode(code)] });
    // In float32 steps, as the shader: (y + heightScaleY · z) / floorScaleY + innerZ · FACE_INNER_Z_TIE.
    const want = Math.fround(Math.fround(Math.fround(300 + Math.fround(TERMS[1] * z)) * TERMS[0]) + Math.fround(k * FACE_INNER_Z_TIE));
    near(vDepthFloor, want, `height ${z}, innerZ ${k}`, 2.5e-7 * want);
  }
});

test('a depth foot code past 2^23 reads whole in the depth and the face map', () => {
  // DX-DEPTH's foot (pixelDepth.js DEPTH_FOOT_WGSL) and N-482's (faceMap.js FOOT_SORT_WGSL): y + (code - bias) / units.
  const depth = pixelDepthWgsl(RAW_WGSL, {});
  const face = faceMapWgsl(WORDS_WGSL, { gbuf: true });
  for (const code of [DEPTH_FOOT_BIAS - 1, DEPTH_FOOT_BIAS + 1, DEPTH_FOOT_BIAS + 3, DEPTH_FOOT_BIAS + 5001, 2 ** 24 - 1]) {
    const below = (code - DEPTH_FOOT_BIAS) / DEPTH_FOOT_UNITS;
    const tileOff = [0, rowCode(code)];
    assert.equal(vertexRun(depth, { aInstTileOff: tileOff }).vDepthFoot[0], Math.fround((300 + below) * TERMS[0]), `the depth's foot, ${code}`);
    assert.equal(vertexRun(face, { aInstTileOff: tileOff }).vFootY, Math.fround(300 + below), `the face map's foot, ${code}`);
  }
});

test('a shadow map keeps a caster\'s id whole to 2^24', () => {
  // weedMapTexel: B·256 + A the id (bytes as the run writes them, before a target clamps them).
  const texel = (id) => wgslCall(MAP_TEXEL_WGSL, 'weedMapTexel(0.0, a.x, 1.0)', { a: [id, 0, 0, 0] }).map((v) => Math.round(v * 255));
  for (const id of [1, 65535, 2 ** 20 - 1, 2 ** 23 + 1, 2 ** 23 + 301, 2 ** 24 - 1]) {
    const [, , b, a] = texel(id);
    assert.deepEqual([b, a], [id >>> 8, id & 255], `id ${id}`);
  }
});

// ---- the GLSL twins: no CPU runs them, so their reads are held by their shape ----

/** The carriers that reach 2^23 (N-698): each read converts the float itself, never x + 0.5. */
const WIDE = [
  ['the G-buffer word', /^(?:in\.)?(?:aInstGbuf|vGbuf|gbuf|vDepthWord)\.x$/],
  ['a face or foot code', /^(?:aInstTileOff\.[xy]|off) \* \$\{FACE_CODE_SCALE\}\.0$/],
  ['a caster\'s id', /^(?:in\.)?(?:vSunId|idf)$/],
];
/**
 * The carriers read with + 0.5 that stay under 2^23 (where x + 0.5 is exact): each with its bound. A new read of a whole
 * number with + 0.5 names its carrier here, with why it stays under 2^23, or reads as WIDE's do.
 */
const NARROW = [
  // A frame's id in the texture table, an array page, a decal page (atlas sizes: thousands).
  /^(?:aInstTexId|(?:in\.)?vPage|in\.page|page|vRepeat\.z|vTileInv\.z)$/,
  // A row, slot or painter index of an instance (at most the engine's entities, 2^20 - 1, plus its decorations).
  /^(?:aInstSlot|aInstPainter|aBlock|aInstBody|aInstBase\.y)$/,
  // A lamp's tile, a lamp volume's first row, a wall row's tag and counts (lamp and wall tables: hundreds).
  /^(?:aInstLight\.z|tag|head\.x|starts\[b % 4\]|\(slot == 0 \? starts\.x : slot == 1 \? starts\.y : slot == 2 \? starts\.z : starts\.w\)|(?:sunShadow\.)?uLampVolume\.x|lampEntry\.x|e\.x|v\.x|-tag - 1\.0)$/,
  // A view's index, the words' count and band (uniforms: a few), a frame's maps marks (bits under 2^8).
  /^(?:uView\.x|u\.x|(?:u\.)?uWords\.[xy]|win\.z)$/,
  // A byte times an alpha or a fade, a few bits times a share (at most 255).
  /^(?:float|f32)\(s1\.y >> 24u\) \* wpAlpha$/,
  /^clamp\((?:float|f32)\(bits >> 24u\) \* fade, 0\.0, 255\.0\)$/,
  /^(?:float|f32)\(\(spans >> FLOOR_\w+_SHIFT\) & FLOOR_\w+\) \* draw\(base, DRAW_\w+\)$/,
  // A footprint's point count, an animation's first frame (a frame id).
  /^(?:texelFetch|textureLoad)\(uFoot, [^]*\)\.x$/,
  /^(?:texelFetch|textureLoad)\(uAnimStart, [^]*\)\.r$/,
];

/** Every `int(…)`, `uint(…)`, `i32(…)` or `u32(…)` of the shader text in `text`: its argument. */
function conversions(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\w.])(?:u?int|[iu]32)\(/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < text.length && depth > 0; i++) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    out.push(text.slice(m.index + m[0].length, i - 1));
  }
  return out;
}

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'vendor' ? [] : sources(p);
    return /\.(js|glsl|wgsl)$/.test(e.name) ? [p] : [];
  });
}

test('every read of a whole number carried in f32 is exact past 2^23, or its carrier stays under 2^23 (GLSL and WGSL)', () => {
  const seen = new Map(WIDE.map(([name]) => [name, 0]));
  const unknown = [];
  for (const file of sources(path.resolve('src'))) {
    for (const arg of conversions(fs.readFileSync(file, 'utf8'))) {
      const half = /^(.*?)\s*\+\s*0\.5$/s.exec(arg);
      const carrier = (half ? half[1] : arg).trim();
      const wide = WIDE.find(([, re]) => re.test(carrier));
      if (wide) {
        assert.ok(!half, `${path.relative('.', file)}: ${arg} (${wide[0]}) is read as it is: + 0.5 reads an odd one past 2^23 one high`);
        seen.set(wide[0], seen.get(wide[0]) + 1);
      } else if (half && !NARROW.some((re) => re.test(carrier))) {
        unknown.push(`${path.relative('.', file)}: ${arg}`);
      }
    }
  }
  assert.deepEqual(unknown, [], 'a carrier read with + 0.5 that is not known to stay under 2^23');
  // The reads are still found where they are (a renamed carrier would leave this test holding nothing).
  assert.deepEqual(Object.fromEntries(seen), { 'the G-buffer word': 24, 'a face or foot code': 16, 'a caster\'s id': 4 });
});

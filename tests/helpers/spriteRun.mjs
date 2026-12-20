// N-699: the runs the shader tests share, over wgslRun.mjs: a sprite program's vertex for one instance (plain or indexed,
// its statics then from the storage buffer; the WebGL program's too, through glslAsWgsl.mjs), one of its pixels, a WGSL function or expression called through a fragment
// entry added for it, and the CPU's stand-in for fwidth. faceMap.test.js, gbufDepth.test.js, sunShadowMap.test.js and
// pixelDepth.test.js each had a copy of one of these.
import assert from 'node:assert/strict';

import { runGlsl } from './glslAsWgsl.mjs';
import { floatBits, runWgsl, wgslEntry, wgslResources, wgslStruct, wgslTexture } from './wgslRun.mjs';

/** A mat3x3 identity, column by column (the matrices' uniforms). */
export const IDENTITY = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** The sprite programs' matrices: world px are clip coordinates, the colour white. */
export const MATRICES = Object.freeze({
  globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY },
  localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] },
});

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** An f32's bits as a u32 (what a storage buffer of u32 words holds for a float). */
export function f32Bits(value) {
  f32[0] = value;
  return u32[0];
}

/**
 * The texture table with one frame, textureId 0 (instancedSpriteBatch.js packTextureLutRgba): texel 0 its size and its
 * uv's top left, texel 1 its uv's bottom right and its trim's top left, texel 2 its trim's size and its base (frameBase.js
 * lutBaseFloats' two floats). `flags` adds the row's two flags texels (textureLutLayout): frame 0's soft-or-glow bit
 * (TEX_LUT_SOFT_OR_GLOW) and its additive bit.
 */
export function frameTable(w, h, { trim = [0, 0, w, h], base = [0, 0], uv = [0, 0, 1, 1], flags = null } = {}) {
  const texels = [w, h, uv[0], uv[1], uv[2], uv[3], trim[0], trim[1], trim[2], trim[3], base[0], base[1]];
  if (flags) texels.push(flags.soft ? 1 : 0, 0, 0, 0, flags.additive ? 1 : 0, 0, 0, 0);
  return wgslTexture(texels.length / 4, 1, new Float32Array(texels));
}

/** The maps table's texel for textureId 0 (mapsTable.js): its window in the twin page (x, y) and its marks (MAPS_*). */
export const mapsTable = (marks, x = 1, y = 1) => wgslTexture(1, 1, new Float32Array([x, y, marks, 0]));

/**
 * A sprite instance's inputs as the batch streams them (instancedSprite.wgsl's mainVert): a 10 x 20 frame's top left at
 * (100, 50), unturned, white (`tint` a u32, 0xAARRGGBB), no words of its own.
 */
export const SPRITE_INSTANCE = Object.freeze({
  aQuad: [0, 0], aInstXY: [100, 50], aInstScale: [1, 1], aInstAnchor: [0, 0], aInstRotCS: [1, 0], aInstDepth: 0, tint: 0xffffffff,
  aInstTexId: 0, aInstTileInv: [0, 0], aInstTileOff: [0, 0],
});

/**
 * The indexed form's statics row for an instance (spriteIndexed.js: three vec4<u32>, the queue's row order): scale,
 * anchor; the row word, the tint, the textureId, tileInv.x; tileInv.y, tileOff, a zero. `rowWord` the second vec4's x
 * (a piece root's flag and its words: 0 for a sprite).
 */
export function staticsRow(instance, rowWord = 0) {
  const i = { ...SPRITE_INSTANCE, ...instance };
  return [
    f32Bits(i.aInstScale[0]), f32Bits(i.aInstScale[1]), f32Bits(i.aInstAnchor[0]), f32Bits(i.aInstAnchor[1]),
    rowWord >>> 0, i.tint >>> 0, f32Bits(i.aInstTexId), f32Bits(i.aInstTileInv[0]),
    f32Bits(i.aInstTileInv[1]), f32Bits(i.aInstTileOff[0]), f32Bits(i.aInstTileOff[1]), 0,
  ];
}

/**
 * mainVert (or `entry`) of a sprite module for one corner (aQuad) of one instance (SPRITE_INSTANCE's, `instance` over
 * it): the plain form takes it as inputs, the indexed form (spriteIndexedWgsl, which has aInstSlot) from its statics row 0
 * (`statics` replaces that buffer). Inputs the entry does not declare are left out; `resources` by name over the table of
 * a 10 x 20 frame, a maps table with no marks, identity matrices and `uniforms`.
 * @returns {Record<string, number|number[]>} its outputs by name
 */
export function spriteVertexRun(source, instance = {}, { entry = 'mainVert', uniforms = {}, resources = {}, statics = null } = {}) {
  const declared = wgslEntry(source, entry).inputs;
  const i = { ...SPRITE_INSTANCE, ...instance };
  const all = { uTexLut: frameTable(10, 20), uMapsLut: mapsTable(0), uniforms, ...MATRICES, ...resources };
  if (declared.aInstSlot) all.uStatics ??= new Uint32Array(statics ?? staticsRow(i));
  const inputs = { ...i, aInstTintBits: floatBits(i.tint), aInstSlot: i.aInstSlot ?? 0 };
  return runWgsl(source, entry, pick(inputs, declared), pick(all, resourcesOf(source))).out;
}

/**
 * A by-row WGSL program's mainVert (spriteRowsWgsl's, or the opaque pass's, opaqueSlotsVertexWgsl's) for one corner of
 * one instance (SPRITE_INSTANCE's, `instance` over it), queue row `row` (its word, `word`: row | layer << 24) drawn by draw
 * slot `slot` (instance_index; the opaque pass's aInstPainter, whose streams give the row's word and its statics row,
 * `key`): its place, facing and lift in the pose buffer (`poseBlock` floats a column), its statics row `key` of `statics`
 * (staticsRow's of the instance as row 0, by default). `uniforms` the uniform struct's members it has; `inputs` and
 * `resources` over those, as spriteVertexRun's.
 * @returns {Record<string, number|number[]>} its outputs by name
 */
export function spriteRowVertexRun(source, instance = {}, {
  row = 7, word = row, slot = 0, key = 0, lift = 0, poseBlock = 4096, statics = null, uniforms = {}, resources = {}, inputs = {},
} = {}) {
  const i = { ...SPRITE_INSTANCE, ...instance };
  const declared = wgslResources(source);
  const struct = declared.uniforms ? wgslStruct(source, declared.uniforms.type) : {};
  const poses = new Float32Array(5 * poseBlock);
  for (const [k, v] of [i.aInstXY[0], i.aInstXY[1], i.aInstRotCS[0], i.aInstRotCS[1], lift].entries()) poses[row + k * poseBlock] = v;
  const opPoses = new Uint32Array(slot + 1);
  opPoses[slot] = word;
  const opSlots = new Float32Array(slot + 1);
  opSlots[slot] = key;
  const all = {
    uTexLut: frameTable(10, 20), uMapsLut: mapsTable(0), ...MATRICES, uniforms: pick(uniforms, struct),
    uStatics: new Uint32Array(statics ?? staticsRow(i)), uPoses: poses, uOpPoses: opPoses, uOpSlots: opSlots, ...resources,
  };
  const given = { aQuad: i.aQuad, aInstRow: word, aInstSlot: key, aInstPainter: slot, weedInstance: slot, ...inputs };
  return runWgsl(source, 'mainVert', pick(given, wgslEntry(source, 'mainVert').inputs), pick(all, declared)).out;
}

/**
 * The pose texture of the by-row forms (spriteIndexed.js weedPose: a float's bits a channel, 1024 texels a row, `poseBlock`
 * floats a column) with queue row `row`'s place, facing and lift, the rest zero.
 */
export function poseTexture(row, { xy = [0, 0], rotCS = [1, 0], lift = 0, poseBlock = 4096 } = {}) {
  const rows = ((row + 4 * poseBlock) >> 12) + 1;
  const words = new Uint32Array(1024 * rows * 4);
  for (const [k, v] of [xy[0], xy[1], rotCS[0], rotCS[1], lift].entries()) words[row + k * poseBlock] = f32Bits(v);
  return wgslTexture(1024, rows, words);
}

/**
 * A WebGL sprite program's vertex (instancedSprite.vert.glsl, or a form made from it) for one corner of one instance, as
 * spriteVertexRun runs the WGSL's: the plain form takes the instance as inputs, the indexed form (aInstSlot) from statics
 * row 0 (`statics` replaces its texels), the by-row form (aInstRow) its place, facing and lift from the pose texture at
 * `row` (`poseBlock` as spriteIndexedVertex was given it); `inputs` over those (gl_InstanceID too). `resources` by
 * name over a 10 x 20 frame's table, a maps table with no marks, identity matrices, a white uColor and `uniforms`; those
 * the program lacks are left out.
 * @returns {Record<string, number|number[]>} its outputs by name (gl_Position, each varying)
 */
export function spriteGlslVertexRun(source, instance = {}, { uniforms = {}, resources = {}, statics = null, row = 0, lift = 0, poseBlock = 4096, inputs = {} } = {}) {
  const i = { ...SPRITE_INSTANCE, ...instance };
  const all = {
    uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY, uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1],
    uTexLut: frameTable(10, 20), uMapsLut: mapsTable(0), uStatics: wgslTexture(3, 1, new Uint32Array(statics ?? staticsRow(i))),
    uPoses: poseTexture(row, { xy: i.aInstXY, rotCS: i.aInstRotCS, lift, poseBlock }), ...uniforms, ...resources,
  };
  const given = { ...i, aInstTintBits: floatBits(i.tint), aInstSlot: 0, aInstRow: row, ...inputs };
  return runGlsl(source, 'vertex', given, all, { pick: true }).out;
}

/** The plain sprite's varyings, for a pixel of a whole 1 x 1 frame. */
export const SPRITE_VARYINGS = Object.freeze({ vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vPlace: [0.5, 0.5], vNormalTurn: [1, 0, 1, 1], vMapScale: 1 });

/**
 * A fragment `entry` for one pixel of a 1 x 1 frame whose texel is `texel` (rgba, premultiplied), over SPRITE_VARYINGS and
 * `vary` (those the entry declares); `resources` by name over the frame and `uniforms`.
 * @returns {{ out: any, discarded: boolean }}
 */
export function spritePixelRun(source, entry, vary = {}, { texel = [1, 1, 1, 1], uniforms = {}, resources = {} } = {}) {
  const declared = wgslEntry(source, entry).inputs;
  const all = { uTexture: wgslTexture(1, 1, new Float32Array(texel)), uniforms, ...resources };
  return runWgsl(source, entry, pick({ ...SPRITE_VARYINGS, ...vary }, declared), pick(all, resourcesOf(source)));
}

const pick = (values, names) => Object.fromEntries(Object.entries(values).filter(([name]) => name in names));
/** The module's resources by name (those a test gives that it lacks are left out). */
const resourcesOf = (source) => wgslResources(source);

const ARG_TYPES = { 1: 'f32', 2: 'vec2<f32>', 3: 'vec3<f32>', 4: 'vec4<f32>' };

/**
 * `call`, a WGSL expression over `args` (by name: a number or an array of 2 to 4, as f32 and vecN<f32>; or `{ u32: value }`
 * / `{ i32: value }`, an integer scalar or vector, flat), run through a fragment entry added to `source`; `prelude` WGSL
 * statements before it (a struct built, a let), `returns` its type (vec4<f32> unless given: a scalar or a smaller vector is
 * widened into a vec4 and given back as that), `resources` by name as runWgsl takes them.
 * @returns {number|number[]}
 */
export function wgslCall(source, call, args = {}, { prelude = '', returns = 'vec4<f32>', resources = {} } = {}) {
  const params = [];
  const inputs = {};
  for (const [i, [name, value]] of Object.entries(args).entries()) {
    const int = value && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value) ? Object.keys(value)[0] : null;
    const v = int ? value[int] : value;
    const n = typeof v === 'number' ? 1 : v.length;
    const type = int ? (n === 1 ? int : `vec${n}<${int}>`) : ARG_TYPES[n];
    params.push(`@location(${i}) ${int ? '@interpolate(flat) ' : ''}${name}: ${type}`);
    inputs[name] = v;
  }
  const scalar = /^(f32|u32|i32)$/.exec(returns);
  const vec = /^vec([234])<(f32|u32|i32)>$/.exec(returns);
  assert.ok(scalar || vec, `wgslCall returns a scalar or a vector, not ${returns}`);
  const kind = scalar ? scalar[1] : vec[2];
  const width = scalar ? 1 : Number(vec[1]);
  const pad = Array(4 - width).fill(kind === 'f32' ? '0.0' : `0${kind[0]}`).join(', ');
  const wrap = width === 4 ? 'weedTestValue' : `vec4<${kind}>(weedTestValue${pad ? `, ${pad}` : ''})`;
  const entry = `\n@fragment\nfn weedTestCall(${params.join(', ')}) -> @location(0) vec4<${kind}> {\n${prelude ? `  ${prelude}\n` : ''}` +
    `  let weedTestValue: ${returns} = ${call};\n  return ${wrap};\n}\n`;
  const out = runWgsl(source + entry, 'weedTestCall', inputs, resources).out;
  return width === 1 ? out[0] : width === 4 ? out : out.slice(0, width);
}

/**
 * The CPU runs one pixel, without neighbours, so fwidth has nothing to differ from: here every fwidth(...) of a vec2 in
 * `wgsl` gives `rate` in each component (the atlas texels a screen px a test means).
 */
export function withCpuFwidth(wgsl, rate) {
  return `fn weedCpuFwidth(v: vec2<f32>) -> vec2<f32> { return vec2<f32>(${rate.toFixed(6)}); }\n${wgsl.split('fwidth(').join('weedCpuFwidth(')}`;
}

// E-162: an indexed sprite frame. Its statics stay in the render queue's row order and come from a texture; each
// instance carries its pose and its slot pair, the row of its statics and its depth (gpuPack.c
// pack_sprites_indexed_scatter), so a frame whose painter order moved uploads 24 bytes a sprite instead of 60. This
// turns the sprite vertex shader into one that fetches its statics, as gpuParticleTextureVertex does for GPU particle
// records (E-157).

import { GPU_INDEXED_STATIC_FLOATS, GPU_INDEXED_TEX_ROW } from './gpuQueueLayout.js';
import { replaceOnce } from './shaderEdit.js';

/** Statics rows a texture row holds, and its log2: three RGBA32UI texels a statics row, a texture 3 072 texels wide. */
export const STATICS_TEX_ROW = GPU_INDEXED_TEX_ROW;
export const STATICS_TEX_ROW_SHIFT = 10;
export const STATICS_TEXELS_PER_ROW = GPU_INDEXED_STATIC_FLOATS / 4;

/**
 * E-201: the pose texture of a keyed batch drawn by queue row: the queue's pose columns (x, y, rotC, rotS) as four
 * blocks of POSE_BLOCK floats, their bits in an RGBA32UI texture POSE_TEX_TEXELS wide (four floats a texel, so a texture
 * row holds POSE_ROW_FLOATS of one column).
 */
export const POSE_TEX_TEXELS = 1024;
export const POSE_ROW_FLOATS = POSE_TEX_TEXELS * 4;
export const POSE_ROW_SHIFT = 12;

/**
 * DX-GPUANIM phase 4: the clip table every program that reads the statics binds (animClipTable.js): texel 0 the queue
 * frame's clock (x; on WebGL the uniform uAnimNowMs instead, uniform group `animClock`), then two clips a texel (the
 * clip's first frame and its frame count), ANIM_TABLE_TEXELS texels a row on WebGL (an RGBA32UI texture), an
 * array<vec4<u32>> at group 2's ANIM_CLIPS_BINDING on WebGPU.
 */
export const ANIM_TABLE_TEXELS = 1024;
export const ANIM_TABLE_SHIFT = 10;
export const ANIM_CLIPS_BINDING = 9;

/**
 * DX-GPUANIM phase 4: a statics row's texture id from its second texel: its word 6 as a float, or where word 6 is an
 * animation record (animRecord.js), the frame the record's clock shows at the table's clock, as the CPU picks it
 * (animationClock.js clockUnits and clockFrame, float for float).
 */
const ANIM_TEX_GLSL =
  "uniform highp usampler2D uAnimClips; // DX-GPUANIM phase 4: two clips a texel from texel 1\n" +
  'uniform highp int uAnimNowMs; // the queue frame\'s clock (animationClock.js clockTime)\n' +
  'float weedAnimTex(uvec4 s1) {\n' +
  '  uint w6 = s1.z;\n' +
  '  if ((w6 & 0x80000000u) == 0u) return uintBitsToFloat(w6);\n' +
  '  uint weedNow = uint(uAnimNowMs);\n' +
  '  uint clip = (w6 >> 16u) & 0x7fffu;\n' +
  '  uint at = 1u + (clip >> 1u);\n' +
  `  uvec4 c4 = texelFetch(uAnimClips, ivec2(int(at & ${ANIM_TABLE_TEXELS - 1}u), int(at >> ${ANIM_TABLE_SHIFT}u)), 0);\n` +
  '  uvec2 c = (clip & 1u) == 0u ? c4.xy : c4.zw;\n' +
  '  float rate = unpackHalf2x16(w6 & 0xffffu).x;\n' +
  '  uint start = s1.x & 0x3fffffffu;\n' +
  '  uint units = start;\n' +
  '  if (rate > 0.0) {\n' +
  '    float u = float((weedNow - start) & 0x3fffffffu) * rate;\n' +
  '    units = u < 1073741824.0 ? uint(u) : 1073741824u;\n' +
  '  }\n' +
  '  uint fc = max(c.y, 1u);\n' +
  '  uint frame = (s1.x & 0x40000000u) != 0u ? units % fc : min(units, fc - 1u);\n' +
  '  return float(c.x + frame);\n' +
  '}\n\n';

/** ANIM_TEX_GLSL in WGSL, its table at group 2's ANIM_CLIPS_BINDING. */
const ANIM_TEX_WGSL =
  '// DX-GPUANIM phase 4: element 0 the clock (x), then two clips an element (first frame, frame count).\n' +
  `@group(2) @binding(${ANIM_CLIPS_BINDING}) var<storage, read> uAnimClips: array<vec4<u32>>;\n` +
  'fn weedAnimTex(s1: vec4<u32>) -> f32 {\n' +
  '  let w6 = s1.z;\n' +
  '  if ((w6 & 0x80000000u) == 0u) { return bitcast<f32>(w6); }\n' +
  '  let weedNow = uAnimClips[0].x;\n' +
  '  let clip = (w6 >> 16u) & 0x7fffu;\n' +
  '  let c4 = uAnimClips[1u + (clip >> 1u)];\n' +
  '  let c = select(c4.zw, c4.xy, (clip & 1u) == 0u);\n' +
  '  let rate = unpack2x16float(w6 & 0xffffu).x;\n' +
  '  let start = s1.x & 0x3fffffffu;\n' +
  '  var units = start;\n' +
  '  if (rate > 0.0) {\n' +
  '    let u = f32((weedNow - start) & 0x3fffffffu) * rate;\n' +
  '    units = select(1073741824u, u32(u), u < 1073741824.0);\n' +
  '  }\n' +
  '  let fc = max(c.y, 1u);\n' +
  '  let frame = select(min(units, fc - 1u), units % fc, (s1.x & 0x40000000u) != 0u);\n' +
  '  return f32(c.x + frame);\n' +
  '}\n';

/** E-201: the floats a pose block holds for `capacity` rows (whole texture rows), and the texture's rows. */
export function poseBlockFloats(capacity) {
  return Math.max(1, Math.ceil(Math.max(1, capacity | 0) / POSE_ROW_FLOATS)) * POSE_ROW_FLOATS;
}

/** The texture's height for `rows` statics rows (the statics region holds whole texture rows). */
export function staticsTextureHeight(rows) {
  return Math.max(1, Math.ceil(Math.max(0, rows | 0) / STATICS_TEX_ROW));
}

/**
 * instancedSprite.vert.glsl's static attributes, which the indexed shader fills instead: the depth from the slot pair
 * (it follows the draw order), the rest from the statics texture.
 */
const STATIC_ATTRIBUTES = [
  ['vec2', 'aInstScale'],
  ['vec2', 'aInstAnchor'],
  ['float', 'aInstDepth'],
  ['float', 'aInstTintBits'],
  ['float', 'aInstTexId'],
  ['vec2', 'aInstTileInv'],
  ['vec2', 'aInstTileOff'],
];


/**
 * instancedSprite.vert.glsl reading its statics from the statics texture: the static attributes become globals the
 * shader fills first, from the three texels of the statics row (the words of gpuPack.c sprite_static: scale, anchor,
 * an unused depth, tint bits, texture, tile terms, and a zero) and the slot. The words go through
 * uintBitsToFloat, a bitcast; the tint's bits are read as the uint they are, with no float between that could change a
 * NaN pattern (an opaque white tint is one). `aInstSlot` is the slot stream's row, as a float (E-186: the depth it
 * carried went, as no batch draws with a depth test), per instance, so a chunk drawn from any first instance reads its
 * own, whatever the backend's range draw
 * (instanceRangeDraw.js). E-191: `shadow` rewrites instancedSpriteShadow.vert.glsl for the sun's pass instead: no light
 * of its own (the pass's uLight decides), and the tint read nowhere but the line that keeps the attributes compiled in.
 * E-191 step 2: `casterRows` (with `shadow`) for keyed caster rows, which carry no rotation (a shadow's angle is the
 * sun's or the light's): aInstRotCS a constant; `light` keeps the row's own light attribute (a stamp row's).
 * E-201: `poseBlock` (the floats of a pose block, poseBlockFloats) draws a keyed frame by queue row: the pose
 * attributes become globals filled from `uPoses` (the queue's pose columns, four blocks) by `aInstRow`.
 * @param {string} source instancedSprite.vert.glsl (instancedSpriteShadow.vert.glsl with `shadow`)
 * @param {{ shadow?: boolean, casterRows?: boolean, light?: boolean, poseBlock?: number }} [opts]
 * @returns {string}
 */
export function spriteIndexedVertex(source, { shadow = false, casterRows = false, light = false, poseBlock = 0 } = {}) {
  let out = source;
  const byRow = poseBlock > 0;
  if (byRow) {
    out = replaceOnce(out, 'in vec2 aInstXY;', 'vec2 aInstXY;', 'the sprite vertex shader');
    if (!(shadow && casterRows)) out = replaceOnce(out, 'in vec2 aInstRotCS;', 'vec2 aInstRotCS;', 'the sprite vertex shader');
  }
  for (const [type, name] of STATIC_ATTRIBUTES) {
    const declaration = new RegExp(`^in ${type} ${name};`, 'm');
    if (!declaration.test(out)) throw new Error(`WeedJS: the sprite vertex shader has no "in ${type} ${name};"`);
    out = out.replace(declaration, `${type} ${name};`);
  }
  if (!shadow) {
    out = replaceOnce(out, 'uint tintBits = floatBitsToUint(aInstTintBits);', 'uint tintBits = weedS1.y;', 'the sprite vertex shader');
  } else if (!light) {
    out = replaceOnce(out, 'in vec4 aInstLight;', 'const vec4 aInstLight = vec4(0.0);', 'the sprite shadow vertex shader');
  }
  if (shadow && casterRows) {
    out = replaceOnce(out, 'in vec2 aInstRotCS;', 'const vec2 aInstRotCS = vec2(1.0, 0.0);', 'the sprite shadow vertex shader');
  }
  const main = 'void main() {\n';
  const at = out.indexOf(main);
  if (at < 0 || out.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: the sprite vertex shader needs one "void main() {"');
  // DX-SHADOW3D (plan §17.2): a caster row's fourth float, the frame a light sees: ±(textureId + 1), negative mirrored,
  // 0 the sprite's own (pre-render writes it for a DirectionalSprite).
  const frame = shadow && casterRows;
  return (
    out.slice(0, at) +
    "in float aInstSlot; // this instance's statics row (E-162; E-186: no depth, nothing draws with a depth test)\n" +
    (frame ? "in float aInstFrame; // the frame this light sees, ±(textureId + 1), - mirrored; 0: the sprite's own\n" : '') +
    "uniform highp usampler2D uStatics; // the statics in the queue's row order, three texels a row\n\n" +
    ANIM_TEX_GLSL +
    (byRow
      ? "in float aInstRow; // E-201: this instance's queue row, whose pose uPoses holds\n" +
        "uniform highp usampler2D uPoses; // the queue's pose columns, four blocks, a float's bits a channel\n" +
        `float weedPose(int i) {\n  uvec4 t = texelFetch(uPoses, ivec2((i >> 2) & ${POSE_TEX_TEXELS - 1}, i >> ${POSE_ROW_SHIFT}), 0);\n  return uintBitsToFloat(t[i & 3]);\n}\n\n`
      : '') +
    main +
    (byRow
      ? `  int weedPr = int(aInstRow + 0.5);\n  aInstXY = vec2(weedPose(weedPr), weedPose(weedPr + ${poseBlock}));\n` +
        (shadow && casterRows ? '' : `  aInstRotCS = vec2(weedPose(weedPr + ${2 * poseBlock}), weedPose(weedPr + ${3 * poseBlock}));\n`)
      : '') +
    '  aInstDepth = 0.0;\n' +
    // E-395: a keyed caster row's tint float holds its entity (its key), as a full row's does: the shadow maps keep it
    // (casterEntityId), and a shadow's colour does not read it.
    (shadow ? (casterRows ? '  aInstTintBits = aInstSlot;\n' : '  aInstTintBits = 0.0;\n') : '') +
    '  int weedRow = int(aInstSlot + 0.5);\n' +
    `  ivec2 weedTexel = ivec2((weedRow & ${STATICS_TEX_ROW - 1}) * ${STATICS_TEXELS_PER_ROW}, weedRow >> ${STATICS_TEX_ROW_SHIFT});\n` +
    '  uvec4 weedS0 = texelFetch(uStatics, weedTexel, 0);\n' +
    '  uvec4 weedS1 = texelFetch(uStatics, weedTexel + ivec2(1, 0), 0);\n' +
    '  uvec4 weedS2 = texelFetch(uStatics, weedTexel + ivec2(2, 0), 0);\n' +
    '  aInstScale = uintBitsToFloat(weedS0.xy);\n' +
    '  aInstAnchor = uintBitsToFloat(weedS0.zw);\n' +
    '  aInstTexId = weedAnimTex(weedS1);\n' +
    '  aInstTileInv = uintBitsToFloat(uvec2(weedS1.w, weedS2.x));\n' +
    '  aInstTileOff = uintBitsToFloat(weedS2.yz);\n' +
    (frame
      ? '  if (aInstFrame != 0.0) {\n' +
        '    aInstTexId = abs(aInstFrame) - 1.0;\n' +
        '    aInstScale.x = aInstFrame < 0.0 ? -abs(aInstScale.x) : abs(aInstScale.x);\n' +
        '  }\n'
      : '') +
    out.slice(at + main.length)
  );
}

/** The WGSL types of STATIC_ATTRIBUTES' GLSL ones. */
const WGSL_TYPES = { float: 'f32', vec2: 'vec2<f32>' };

/**
 * instancedSprite.wgsl reading its statics from a storage buffer (WebGPU): the static vertex inputs leave mainVert's
 * parameters for `let`s of the same names at the top of its body, from the three vec4<u32> of the statics row (the
 * words spriteIndexedVertex reads) and the slot's row, `aInstSlot` taking a free location; the tint's bits are read as
 * the u32 they are. `uStatics` is group 2's binding 4 (instancedSpriteIndexedGpuProgram). E-220: `shadow`,
 * `casterRows` and `light` as spriteIndexedVertex takes them, for instancedSpriteShadow.wgsl (the shadow maps' keyed
 * caster rows on WebGPU: sunShadowGpuProgram with `statics`).
 * @param {string} source instancedSprite.wgsl (instancedSpriteShadow.wgsl with `shadow`)
 * @param {{ shadow?: boolean, casterRows?: boolean, light?: boolean }} [opts]
 * @returns {string}
 */
export function spriteIndexedWgsl(source, { shadow = false, casterRows = false, light = false } = {}) {
  let out = source;
  for (const [type, name] of STATIC_ATTRIBUTES) {
    const param = new RegExp(`^[ \\t]*@location\\(\\d+\\) ${name}: ${WGSL_TYPES[type].replace(/[<>]/g, '\\$&')},\\n`, 'm');
    if (!param.test(out)) throw new Error(`WeedJS: the sprite WGSL has no "${name}: ${WGSL_TYPES[type]}" input`);
    out = out.replace(param, '');
  }
  const uniforms = shadow ? 'ShadowUniforms' : 'TileUniforms';
  out = replaceOnce(
    out,
    `@group(2) @binding(3) var<uniform> uniforms: ${uniforms};\n`,
    `@group(2) @binding(3) var<uniform> uniforms: ${uniforms};\n` +
      "// The statics in the queue's row order, three vec4<u32> a row (E-162).\n" +
      '@group(2) @binding(4) var<storage, read> uStatics: array<vec4<u32>>;\n' +
      ANIM_TEX_WGSL,
    'the sprite WGSL'
  );
  // Constants for the inputs a shadow form has no stream for (E-191: a caster row carries no rotation; a sun row no
  // light of its own, the pass's uLight decides).
  let lets = '';
  if (!shadow) {
    out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '  @location(4) aInstRotCS: vec2<f32>,\n  @location(2) aInstSlot: f32,\n', 'the sprite WGSL');
    out = replaceOnce(out, '  let tintBits = bitcast<u32>(aInstTintBits);\n', '  let tintBits = weedS1.y;\n', 'the sprite WGSL');
  } else {
    out = replaceOnce(out, '  @location(1) aInstXY: vec2<f32>,\n', '  @location(1) aInstXY: vec2<f32>,\n  @location(2) aInstSlot: f32,\n', 'the sprite shadow WGSL');
    // E-395: a keyed caster row's entity (its key) where a full row carries it, for the shadow maps' casterEntityId.
    lets += casterRows ? '  let aInstTintBits = aInstSlot;\n' : '  let aInstTintBits = 0.0;\n';
    if (casterRows) {
      // DX-SHADOW3D (plan §17.2): the row's fourth float, the frame a light sees, takes the rotation's free location.
      out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '  @location(4) aInstFrame: f32,\n', 'the sprite shadow WGSL');
      lets += '  let aInstRotCS = vec2<f32>(1.0, 0.0);\n';
    }
    if (!light) {
      out = replaceOnce(out, '  @location(11) aInstLight: vec4<f32>,\n', '', 'the sprite shadow WGSL');
      lets += '  let aInstLight = vec4<f32>(0.0);\n';
    }
  }
  const body = ') -> VertexOut {\n';
  const vert = out.indexOf('fn mainVert(');
  const at = vert < 0 ? -1 : out.indexOf(body, vert);
  if (at < 0) throw new Error('WeedJS: the sprite WGSL needs "fn mainVert(…) -> VertexOut {"');
  const head = at + body.length;
  const frame = shadow && casterRows;
  return (
    out.slice(0, head) +
    lets +
    '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n' +
    '  let weedS0 = uStatics[weedRow];\n' +
    '  let weedS1 = uStatics[weedRow + 1u];\n' +
    '  let weedS2 = uStatics[weedRow + 2u];\n' +
    (frame
      ? // The frame a light sees, when the row carries one: its texture, mirrored when negative.
        '  let weedScale = bitcast<vec2<f32>>(weedS0.xy);\n' +
        '  let weedSx = select(abs(weedScale.x), -abs(weedScale.x), aInstFrame < 0.0);\n' +
        '  let aInstScale = select(weedScale, vec2<f32>(weedSx, weedScale.y), aInstFrame != 0.0);\n'
      : '  let aInstScale = bitcast<vec2<f32>>(weedS0.xy);\n') +
    '  let aInstAnchor = bitcast<vec2<f32>>(weedS0.zw);\n' +
    '  let aInstDepth = 0.0;\n' +
    (frame
      ? '  let aInstTexId = select(weedAnimTex(weedS1), abs(aInstFrame) - 1.0, aInstFrame != 0.0);\n'
      : '  let aInstTexId = weedAnimTex(weedS1);\n') +
    '  let aInstTileInv = bitcast<vec2<f32>>(vec2<u32>(weedS1.w, weedS2.x));\n' +
    '  let aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n' +
    out.slice(head)
  );
}

/**
 * E-567: group 2's binding of the queue's pose columns in a WGSL program that draws a keyed frame by queue row (free in
 * the sprite programs: the statics are 4, the twin page 5, the maps table 8; the opaque pass's streams 5 and 6).
 */
export const POSES_BINDING = 7;

/** The statics' declaration spriteIndexedWgsl writes, after which spriteRowsWgsl declares the poses. */
const STATICS_WGSL = '@group(2) @binding(4) var<storage, read> uStatics: array<vec4<u32>>;\n';

/**
 * E-567: spriteIndexedVertex's `poseBlock` on WebGPU. An indexed sprite WGSL (spriteIndexedWgsl's, after any edit made
 * over it: pixel depth, the face map, the G-buffer's depth, the opaque pass's depth) that draws a keyed frame by queue
 * row: its pose inputs give way to the instance's queue row (aInstRow, at aInstXY's location), and the pose comes first
 * from uPoses, the queue's pose columns (x, y, rotC, rotS: four blocks of `poseBlock` floats) bound as storage at
 * POSES_BINDING. The rest of the program is the indexed one's, so its draws are the same.
 * @param {string} source
 * @param {number} poseBlock the floats of a pose block (poseBlockFloats)
 * @returns {string}
 */
export function spriteRowsWgsl(source, poseBlock) {
  const block = poseBlock | 0;
  if (!(block > 0)) throw new Error('WeedJS: a sprite WGSL drawn by queue row needs its pose block');
  const what = 'the indexed sprite WGSL';
  let out = replaceOnce(source, '  @location(1) aInstXY: vec2<f32>,\n', '  @location(1) aInstRow: f32,\n', what);
  out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '', what);
  out = replaceOnce(out, STATICS_WGSL, `${STATICS_WGSL}// E-567: the queue's pose columns (x, y, rotC, rotS), four blocks of ${block} floats.\n` +
    `@group(2) @binding(${POSES_BINDING}) var<storage, read> uPoses: array<f32>;\n`, what);
  return replaceOnce(out, '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n',
    '  let weedPr = u32(aInstRow + 0.5);\n' +
    `  let aInstXY = vec2<f32>(uPoses[weedPr], uPoses[weedPr + ${block}u]);\n` +
    `  let aInstRotCS = vec2<f32>(uPoses[weedPr + ${2 * block}u], uPoses[weedPr + ${3 * block}u]);\n` +
    '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n', what);
}

/**
 * E-455 step 3: a keyed frame without zIndex bands carries each slot's G-buffer word in its statics row (the third
 * texel's last lane, gpuPack.c's keyed updates), and the batch fills its per-instance words with this mark instead of
 * uploading them every frame: (GBUF_STATICS_MARK, band 0, no foot), the band and the foot right as they stand.
 */
export const GBUF_STATICS_MARK = -2;

const GBUF_ATTR_GLSL = 'in vec3 aInstGbuf;\n';
const S2_GLSL = '  uvec4 weedS2 = texelFetch(uStatics, weedTexel + ivec2(2, 0), 0);\n';
const S2_WGSL = '  let weedS2 = uStatics[weedRow + 2u];\n';

/**
 * E-455 step 3: an indexed sprite vertex shader (spriteIndexedVertex: its statics fetched) that reads the instances'
 * G-buffer words, made to take the word from the statics row where the instance carries GBUF_STATICS_MARK: every
 * `aInstGbuf.x` reads `weedGbufWord`, set right after the statics are fetched. The band and the foot stay the
 * instance's (the mark's are those of a statics frame). Any other shader comes back as it is, as one already made so.
 * @param {string} source
 * @returns {string}
 */
export function gbufWordFromStaticsGlsl(source) {
  if (typeof source !== 'string' || !source.includes(GBUF_ATTR_GLSL) || !source.includes(S2_GLSL) || source.includes('weedGbufWord')) {
    return source;
  }
  return source
    .replace(/aInstGbuf\.xy(?![a-z])/g, 'vec2(weedGbufWord, aInstGbuf.y)')
    .replace(/aInstGbuf\.x(?![a-z])/g, 'weedGbufWord')
    .replace(GBUF_ATTR_GLSL, () => `${GBUF_ATTR_GLSL}float weedGbufWord; // E-455 step 3: the instance's word, or its statics row's\n`)
    .replace(S2_GLSL, () => `${S2_GLSL}  weedGbufWord = aInstGbuf.x < ${GBUF_STATICS_MARK + 0.5} ? uintBitsToFloat(weedS2.w) : aInstGbuf.x;\n`);
}

/**
 * E-455 step 3: gbufWordFromStaticsGlsl for an indexed sprite WGSL (spriteIndexedWgsl: its statics fetched in mainVert),
 * whose words come in mainVert's `aInstGbuf` input.
 * @param {string} source
 * @returns {string}
 */
export function gbufWordFromStaticsWgsl(source) {
  if (typeof source !== 'string' || !source.includes('aInstGbuf: vec3<f32>') || !source.includes(S2_WGSL) || source.includes('weedGbufWord')) {
    return source;
  }
  return source
    .replace(/aInstGbuf\.xy(?![a-z])/g, 'vec2<f32>(weedGbufWord, aInstGbuf.y)')
    .replace(/aInstGbuf\.x(?![a-z])/g, 'weedGbufWord')
    .replace(S2_WGSL, () => `${S2_WGSL}  // E-455 step 3: the instance's word, or its statics row's.\n`
      + `  let weedGbufWord = select(aInstGbuf.x, bitcast<f32>(weedS2.w), aInstGbuf.x < ${GBUF_STATICS_MARK + 0.5});\n`);
}

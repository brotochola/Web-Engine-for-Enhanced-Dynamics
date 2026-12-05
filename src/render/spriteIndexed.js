// E-162: an indexed sprite frame. Its statics stay in the render queue's row order and come from a texture; each
// instance carries its pose and its slot pair, the row of its statics and its depth (gpuPack.c
// the keyed packs), so a frame whose painter order moved uploads 24 bytes a sprite instead of 60. This
// turns the sprite vertex shader into one that fetches its statics, as gpuParticleTextureVertex does for GPU particle
// records (E-157).

import {
  CASTER_WAY_ANCHOR_X, CASTER_WAY_ANCHOR_Y, CASTER_WAY_CODE, CASTER_WAY_RADIUS, CASTER_WAY_SCALE_X, CASTER_WAY_SCALE_Y,
  CAST_CODE_PIECE, GPU_INDEXED_STATIC_FLOATS, GPU_INDEXED_TEX_ROW, PIECE_CAST_LAYER0,
} from './gpuQueueLayout.js';
import { replaceOnce } from './shaderEdit.js';
import { CASTER_WAYS_TEX_ROW, CASTER_WAYS_TEX_SHIFT } from './casterWays.js';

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
 * DX-ONEPATH item 4: group 2's binding of the keyed casters' records by key (casterWays.js) in the shadow maps' WGSL
 * programs over keyed caster rows (sunShadowGpuProgram with `statics`).
 */
export const CASTER_WAYS_BINDING = 10;

/** A GLSL or WGSL u32 literal of a record bit. */
const wayBit = (bit) => `${bit >>> 0}u`;

/**
 * DX-ONEPATH item 4: a keyed caster row's own way, from its record by key (casterWays.js; gpuQueueLayout.js CASTER_WAY_*),
 * after its statics are read: DX-CASTER's code into aInstDepth (-(code + 1), as a full row carries it), N-188's frame of
 * its own (its texture; its scale's magnitudes, the sprite's flips kept; its anchor) and ShadowCaster.baseRadius into the
 * tile offset of a caster that repeats no texture. A piece root's statics take none (a piece casts its sheet's way, as the
 * CPU's expanded rows did). weedOwn: it casts a frame of its own, which the frame a light sees does not replace.
 */
const CASTER_WAY_GLSL =
  '  bool weedOwn = false;\n' +
  '  if ((weedS1.x & 0x80000000u) == 0u) {\n' +
  `    uvec4 weedW = texelFetch(uCasterWays, ivec2(weedRow & ${CASTER_WAYS_TEX_ROW - 1}, weedRow >> ${CASTER_WAYS_TEX_SHIFT}), 0);\n` +
  '    if ((weedW.x & 0x80000000u) != 0u) {\n' +
  `      aInstDepth = -float(weedW.x & ${wayBit(CASTER_WAY_CODE)}) - 1.0;\n` +
  '      if ((weedW.y & 0xffffu) != 0u) {\n' +
  '        weedOwn = true;\n' +
  '        aInstTexId = float(weedW.y & 0xffffu) - 1.0;\n' +
  '        vec2 weedWs = unpackHalf2x16(weedW.z);\n' +
  '        vec2 weedWa = unpackHalf2x16(weedW.w);\n' +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_X)}) != 0u) aInstScale.x = aInstScale.x < 0.0 ? -weedWs.x : weedWs.x;\n` +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_Y)}) != 0u) aInstScale.y = aInstScale.y < 0.0 ? -weedWs.y : weedWs.y;\n` +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_X)}) != 0u) aInstAnchor.x = weedWa.x;\n` +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_Y)}) != 0u) aInstAnchor.y = weedWa.y;\n` +
  '      }\n' +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_RADIUS)}) != 0u && aInstTileInv == vec2(0.0)) aInstTileOff.x = unpackHalf2x16(weedW.y).y;\n` +
  '    }\n' +
  '  }\n';

/** CASTER_WAY_GLSL in WGSL (the record at the row's key in uCasterWays, a vec4<u32> a key). */
const CASTER_WAY_WGSL =
  '  var weedOwn = false;\n' +
  '  if ((weedS1.x & 0x80000000u) == 0u) {\n' +
  '    let weedW = uCasterWays[u32(aInstSlot + 0.5)];\n' +
  '    if ((weedW.x & 0x80000000u) != 0u) {\n' +
  `      aInstDepth = -f32(weedW.x & ${wayBit(CASTER_WAY_CODE)}) - 1.0;\n` +
  '      if ((weedW.y & 0xffffu) != 0u) {\n' +
  '        weedOwn = true;\n' +
  '        aInstTexId = f32(weedW.y & 0xffffu) - 1.0;\n' +
  '        let weedWs = unpack2x16float(weedW.z);\n' +
  '        let weedWa = unpack2x16float(weedW.w);\n' +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_X)}) != 0u) { aInstScale.x = select(weedWs.x, -weedWs.x, aInstScale.x < 0.0); }\n` +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_Y)}) != 0u) { aInstScale.y = select(weedWs.y, -weedWs.y, aInstScale.y < 0.0); }\n` +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_X)}) != 0u) { aInstAnchor.x = weedWa.x; }\n` +
  `        if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_Y)}) != 0u) { aInstAnchor.y = weedWa.y; }\n` +
  '      }\n' +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_RADIUS)}) != 0u && all(aInstTileInv == vec2<f32>(0.0))) { aInstTileOff.x = unpack2x16float(weedW.y).y; }\n` +
  '    }\n' +
  '  }\n';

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

/**
 * DX-GPUANIM phase 6: a by-row instance's word (aInstRow, a u32): its queue row in the low 24 bits, its layer above (a
 * piece root's instance, gpuPack.c pack_keyed's pieces form; 0 for any other row).
 */
export const ROW_LAYER_SHIFT = 24;

/**
 * DX-GPUANIM phase 6: a piece root's layer, read from the clip table. A statics row whose word 4 has ANIM_PIECE
 * (animRecord.js) is a root's: word 6 names its global piece clip, and layer j of the step its clock shows is read from
 * the clip table's piece sections as tests/node/pieceClipTable.test.js readLayer reads them, in the root's own space (its
 * scale, anchor and pivot; no pose), as the CPU path places it (preRenderEmit.c adobe_root; that test's tableCorner):
 *   corner = (P - pivot box point) * s + M (c - anchor * size),   M = diag(sign s) A diag(|s|)
 * with M written as the base shader's rotation times scale (A = R diag: M is a turn times a diagonal, its first column's
 * length and direction): weedPieceOff the offset, weedPieceRot the turn and weedPieceScale the diagonal; then the layer's
 * anchor, texture and alpha byte (the root's alpha times the layer's). False for a clip the table lacks, one with no
 * steps, or a j past the step's layers.
 */
const PIECE_READ_GLSL =
  'uvec4 weedClipTexel(uint at) {\n' +
  `  return texelFetch(uAnimClips, ivec2(int(at & ${ANIM_TABLE_TEXELS - 1}u), int(at >> ${ANIM_TABLE_SHIFT}u)), 0);\n` +
  '}\n' +
  'vec2 weedPieceOff;\nvec2 weedPieceRot;\nvec2 weedPieceScale;\nvec2 weedPieceAnchor;\nfloat weedPieceTex;\nuint weedPieceA8;\n' +
  'bool weedPieceRead(uvec4 s0, uvec4 s1, uint j) {\n' +
  '  uvec4 wpHead = weedClipTexel(0u);\n' +
  '  uint wpClip = (s1.z >> 16u) & 0x7fffu;\n' +
  '  if (wpClip >= wpHead.w) return false;\n' +
  '  uint wpAt = wpHead.z + wpClip * 3u;\n' +
  '  uvec4 wpTiming = weedClipTexel(wpAt);\n' +
  '  uvec4 wpSteps = weedClipTexel(wpAt + 1u);\n' +
  '  if (wpSteps.y == 0u) return false;\n' +
  '  float wpRate = unpackHalf2x16(s1.z & 0xffffu).x;\n' +
  '  uint wpStart = s1.x & 0x3fffffffu;\n' +
  '  uint wpUnits = wpStart;\n' +
  '  if (wpRate > 0.0) {\n' +
  '    float u = float((uint(uAnimNowMs) - wpStart) & 0x3fffffffu) * wpRate;\n' +
  '    wpUnits = u < 1073741824.0 ? uint(u) : 1073741824u;\n' +
  '  }\n' +
  '  bool wpLoop = (s1.x & 0x40000000u) != 0u;\n' +
  '  uint wpFrame;\n' +
  '  if (wpTiming.x == 0xffffffffu) {\n' +
  '    wpFrame = wpLoop ? wpUnits % wpSteps.y : min(wpUnits, wpSteps.y - 1u);\n' +
  '  } else {\n' +
  '    uint t = wpUnits;\n' +
  '    if (wpLoop && t >= wpTiming.z && wpTiming.z > wpTiming.w) t = wpTiming.w + (t - wpTiming.w) % (wpTiming.z - wpTiming.w);\n' +
  '    else if (t > wpTiming.z) t = wpTiming.z;\n' +
  '    uint wpSlot = wpTiming.x + t / max(wpTiming.y & 0xffffu, 1u);\n' +
  '    uvec4 wpLut = weedClipTexel(wpSlot >> 3u);\n' +
  '    uint wpWord = wpLut[(wpSlot >> 1u) & 3u];\n' +
  '    wpFrame = (wpSlot & 1u) == 0u ? wpWord & 0xffffu : wpWord >> 16u;\n' +
  '  }\n' +
  '  uint wpStep = wpSteps.x + wpFrame;\n' +
  '  uvec4 wpPair = weedClipTexel(wpStep >> 1u);\n' +
  '  uvec2 wpLayers = (wpStep & 1u) == 0u ? wpPair.xy : wpPair.zw;\n' +
  '  if (j >= wpLayers.y) return false;\n' +
  '  uvec4 wpLayer = weedClipTexel(wpLayers.x + j);\n' +
  '  vec4 wpA;\n' +
  '  vec2 wpP;\n' +
  '  float wpAlpha;\n' +
  '  if ((wpLayer.x & 0x80000000u) != 0u) {\n' +
  '    wpA = uintBitsToFloat(weedClipTexel(wpLayer.y));\n' +
  '    vec4 wpSide = uintBitsToFloat(weedClipTexel(wpLayer.y + 1u));\n' +
  '    wpP = wpSide.xy;\n' +
  '    wpAlpha = wpSide.z;\n' +
  '  } else {\n' +
  '    uint wpForm = (wpLayer.x >> 24u) & 7u;\n' +
  '    float wpC0 = (wpForm & 2u) != 0u ? -1.0 : 1.0;\n' +
  '    float wpC1 = (wpForm & 4u) != 0u ? -1.0 : 1.0;\n' +
  '    wpA = (wpForm & 1u) != 0u ? vec4(0.0, wpC1, wpC0, 0.0) : vec4(wpC0, 0.0, 0.0, wpC1);\n' +
  '    wpP = vec2(float(int(wpLayer.y << 16u) >> 16), float(int(wpLayer.y) >> 16)) * 0.0625;\n' +
  '    wpAlpha = float((wpLayer.x >> 16u) & 0xffu) / 255.0;\n' +
  '  }\n' +
  '  vec2 wpS = uintBitsToFloat(s0.xy);\n' +
  '  vec4 wpBox = uintBitsToFloat(weedClipTexel(wpAt + 2u));\n' +
  '  vec2 wpPivot = wpBox.xy + (wpBox.zw - wpBox.xy) * uintBitsToFloat(s0.zw);\n' +
  '  vec2 wpSign = sign(wpS);\n' +
  '  vec2 wpMag = abs(wpS);\n' +
  '  float wpM00 = wpSign.x * wpMag.x * wpA.x;\n' +
  '  float wpM01 = wpSign.x * wpMag.y * wpA.y;\n' +
  '  float wpM10 = wpSign.y * wpMag.x * wpA.z;\n' +
  '  float wpM11 = wpSign.y * wpMag.y * wpA.w;\n' +
  '  float wpSx = sqrt(wpM00 * wpM00 + wpM10 * wpM10);\n' +
  '  vec2 wpCs = wpSx > 0.0 ? vec2(wpM00, wpM10) / wpSx : vec2(1.0, 0.0);\n' +
  '  weedPieceOff = (wpP - wpPivot) * wpS;\n' +
  '  weedPieceRot = wpCs;\n' +
  '  weedPieceScale = vec2(wpSx, wpCs.x * wpM11 - wpCs.y * wpM01);\n' +
  '  weedPieceAnchor = uintBitsToFloat(wpLayer.zw);\n' +
  '  weedPieceTex = float(wpLayer.x & 0xffffu);\n' +
  '  weedPieceA8 = min(uint(float(s1.y >> 24u) * wpAlpha + 0.5), 255u);\n' +
  '  return true;\n' +
  '}\n';

/**
 * DX-GPUANIM phase 6: the by-row colour programs' piece branch: instance j of a root's row (the row word's layer) draws
 * layer j (PIECE_READ_GLSL), turned and moved by the root's pose. No layer: no texture and no size, so no quad.
 */
const PIECE_GLSL =
  'uint weedTintBits; // the tint word: the statics row\'s, or a piece layer\'s (DX-GPUANIM phase 6)\n' +
  PIECE_READ_GLSL +
  'void weedPieceLayer(uvec4 s0, uvec4 s1, uint j) {\n' +
  '  aInstScale = vec2(0.0);\n' +
  '  aInstTexId = -1.0;\n' +
  '  if (!weedPieceRead(s0, s1, j)) return;\n' +
  '  vec2 wpOff = weedPieceOff;\n' +
  '  vec2 wpCs = weedPieceRot;\n' +
  '  vec2 wpR = aInstRotCS;\n' +
  '  aInstXY += vec2(wpR.x * wpOff.x - wpR.y * wpOff.y, wpR.y * wpOff.x + wpR.x * wpOff.y);\n' +
  '  aInstRotCS = vec2(wpR.x * wpCs.x - wpR.y * wpCs.y, wpR.y * wpCs.x + wpR.x * wpCs.y);\n' +
  '  aInstScale = weedPieceScale;\n' +
  '  aInstAnchor = weedPieceAnchor;\n' +
  '  aInstTexId = weedPieceTex;\n' +
  '  weedTintBits = (s1.y & 0xffffffu) | (weedPieceA8 << 24u);\n' +
  '}\n\n';

/**
 * DX-GPUANIM phase 6: the cast terms' points (PIECE_CAST_GLSL's and ROW_PIECE_GLSL's): a layer's point from the ground
 * from weedPieceOff, weedPieceRot, weedPieceScale and weedPieceAnchor, and the height its highest corner reaches.
 */
const PIECE_POINT_GLSL =
  '// A point of the layer (q across its trimmed frame, 0 to 1) from the clip\'s ground, screen px, y down.\n' +
  'vec2 weedPiecePoint(vec2 q, vec4 trim, vec2 size) {\n' +
  '  vec2 l = (trim.xy + q * trim.zw - weedPieceAnchor * size) * weedPieceScale;\n' +
  '  return weedPieceOff + vec2(weedPieceRot.x * l.x - weedPieceRot.y * l.y, weedPieceRot.y * l.x + weedPieceRot.x * l.y);\n' +
  '}\n' +
  '// How far above the ground the layer reaches (screen px, 0 at least): its highest corner.\n' +
  'float weedPieceTop(vec4 trim, vec2 size) {\n' +
  '  float y = min(min(weedPiecePoint(vec2(0.0), trim, size).y, weedPiecePoint(vec2(1.0, 0.0), trim, size).y),\n' +
  '    min(weedPiecePoint(vec2(0.0, 1.0), trim, size).y, weedPiecePoint(vec2(1.0), trim, size).y));\n' +
  '  return max(-y, 0.0);\n' +
  '}\n\n';

/**
 * DX-GPUANIM phase 6 step 7: the keyed caster rows' piece branch. Pixi writes a piece root's caster row as a row a layer
 * (instancedSpriteBatch.js commitKeyedCasterRows), layer j's frame float PIECE_CAST_LAYER0 + j (gpuQueueLayout.js); with a
 * root's statics such a row casts layer j (PIECE_READ_GLSL) standing on its clip's ground, the root's position (the row's
 * x, y). The maps' cards take each point of it from weedPiecePoint (its offset from that ground, screen px, y down; no
 * pose: a sprite's shadow takes none either) and cast it as the whole character's card would carry it (the sun's here,
 * the lamps' in lampShadowMap.js). A root's statics with any other frame float, or an invisible layer, cast nothing.
 */
const PIECE_CAST_GLSL =
  PIECE_READ_GLSL +
  'bool weedPiece; // this row casts a piece root\'s layer (DX-GPUANIM phase 6 step 7)\n' +
  'void weedPieceCast(uvec4 s0, uvec4 s1, float code) {\n' +
  '  aInstScale = vec2(0.0);\n' +
  '  aInstTexId = -1.0;\n' +
  `  if (code < ${PIECE_CAST_LAYER0 - 0.5}) return;\n` +
  `  if (!weedPieceRead(s0, s1, uint(code - ${PIECE_CAST_LAYER0 - 0.5})) || weedPieceA8 == 0u) return;\n` +
  '  // The root\'s turn, which its caster row carries where a sprite\'s has its shadow offsets (gpuPack.c casters_keyed_scan).\n' +
  '  vec2 wpR = aInstShadow.yz;\n' +
  '  vec2 wpOff = weedPieceOff;\n' +
  '  vec2 wpCs = weedPieceRot;\n' +
  '  weedPieceOff = vec2(wpR.x * wpOff.x - wpR.y * wpOff.y, wpR.y * wpOff.x + wpR.x * wpOff.y);\n' +
  '  weedPieceRot = vec2(wpR.x * wpCs.x - wpR.y * wpCs.y, wpR.y * wpCs.x + wpR.x * wpCs.y);\n' +
  '  weedPiece = true;\n' +
  '  aInstScale = weedPieceScale;\n' +
  '  aInstAnchor = weedPieceAnchor;\n' +
  '  aInstTexId = weedPieceTex;\n' +
  '}\n' +
  PIECE_POINT_GLSL;

/**
 * DX-GPUANIM phase 6 step 7: the sun's card of a piece root's layer (PIECE_CAST_GLSL), before the card's world point is
 * taken: each point lands as the whole character's card carries it, its x across the sun and its height above the
 * ground (screen px times the caster's height over heightScaleY) along the ray, whatever the layer's turn.
 */
const PIECE_SUN_GLSL =
  '    if (weedPiece) {\n' +
  '      // DX-GPUANIM phase 6 step 7: a piece root\'s layer stands on its clip\'s ground (spriteIndexed.js PIECE_SUN_GLSL).\n' +
  '      vec2 wpPt = weedPiecePoint(aQuad, aInstTrim, aInstSize);\n' +
  '      sunZ = max(-wpPt.y, 0.0) * height / uSunK.w;\n' +
  '      vec2 wpLand = vec2(aInstXY.x, aInstXY.y * uGroundInvScaleY) + wpPt.x * uSunPerp.xy - sunZ * uSunK.xy;\n' +
  '      world = vec2(wpLand.x, wpLand.y / uGroundInvScaleY);\n' +
  '    }\n';

/**
 * DX-GPUANIM phase 6: PIECE_CAST_GLSL's terms on a full caster row. A piece the CPU expanded (preRenderEmit.c
 * piece_casters, gpuPack.c pack_piece_casters: CAST_CODE_PIECE in its row's code) casts as the keyed rows cast a root's
 * layer: standing on its root's ground (the row's x, y), its points from its own frame, scale, anchor and rotation and its
 * offset from that ground (the row's shadow offsets), never from its frame's own base.
 */
const ROW_PIECE_GLSL =
  'bool weedPiece; // this row is a piece the CPU expanded (DX-GPUANIM phase 6: spriteIndexed.js ROW_PIECE_GLSL)\n' +
  'vec2 weedPieceOff;\nvec2 weedPieceRot;\nvec2 weedPieceScale;\nvec2 weedPieceAnchor;\n' +
  PIECE_POINT_GLSL;

/** ROW_PIECE_GLSL's terms from the row, after its cast code is read (before weed:afterAnchor). */
const ROW_PIECE_SET_GLSL =
  '  // DX-GPUANIM phase 6: a piece the CPU expanded stands on its root\'s ground (spriteIndexed.js ROW_PIECE_GLSL).\n' +
  `  weedPiece = (castCode & ${CAST_CODE_PIECE}) != 0;\n` +
  '  if (weedPiece) {\n' +
  '    weedPieceOff = aInstShadow.yz;\n' +
  '    weedPieceRot = aInstRotCS;\n' +
  '    weedPieceScale = aInstScale;\n' +
  '    weedPieceAnchor = aInstAnchor;\n' +
  '    aInstBase = vec2(0.0);\n' +
  '  }\n';

/** PIECE_READ_GLSL in WGSL: the layer's terms come back in a WeedPieceTerms (`ok` false: no layer). */
const PIECE_READ_WGSL =
  'struct WeedPieceTerms {\n' +
  '  ok: bool,\n  off: vec2<f32>,\n  rot: vec2<f32>,\n  scale: vec2<f32>,\n  anchor: vec2<f32>,\n  tex: f32,\n  a8: u32,\n' +
  '}\n' +
  '// DX-GPUANIM phase 6: layer j of a piece root\'s clip in the root\'s own space (spriteIndexed.js PIECE_READ_GLSL).\n' +
  'fn weedPieceRead(s0: vec4<u32>, s1: vec4<u32>, j: u32) -> WeedPieceTerms {\n' +
  '  var wp: WeedPieceTerms;\n' +
  '  let wpHead = uAnimClips[0];\n' +
  '  let wpClip = (s1.z >> 16u) & 0x7fffu;\n' +
  '  if (wpClip >= wpHead.w) { return wp; }\n' +
  '  let wpAt = wpHead.z + wpClip * 3u;\n' +
  '  let wpTiming = uAnimClips[wpAt];\n' +
  '  let wpSteps = uAnimClips[wpAt + 1u];\n' +
  '  if (wpSteps.y == 0u) { return wp; }\n' +
  '  let wpRate = unpack2x16float(s1.z & 0xffffu).x;\n' +
  '  let wpStart = s1.x & 0x3fffffffu;\n' +
  '  var wpUnits = wpStart;\n' +
  '  if (wpRate > 0.0) {\n' +
  '    let u = f32((wpHead.x - wpStart) & 0x3fffffffu) * wpRate;\n' +
  '    wpUnits = select(1073741824u, u32(u), u < 1073741824.0);\n' +
  '  }\n' +
  '  let wpLoop = (s1.x & 0x40000000u) != 0u;\n' +
  '  var wpFrame = 0u;\n' +
  '  if (wpTiming.x == 0xffffffffu) {\n' +
  '    wpFrame = select(min(wpUnits, wpSteps.y - 1u), wpUnits % wpSteps.y, wpLoop);\n' +
  '  } else {\n' +
  '    var t = wpUnits;\n' +
  '    if (wpLoop && t >= wpTiming.z && wpTiming.z > wpTiming.w) {\n' +
  '      t = wpTiming.w + (t - wpTiming.w) % (wpTiming.z - wpTiming.w);\n' +
  '    } else if (t > wpTiming.z) {\n' +
  '      t = wpTiming.z;\n' +
  '    }\n' +
  '    let wpSlot = wpTiming.x + t / max(wpTiming.y & 0xffffu, 1u);\n' +
  '    let wpWord = uAnimClips[wpSlot >> 3u][(wpSlot >> 1u) & 3u];\n' +
  '    wpFrame = select(wpWord >> 16u, wpWord & 0xffffu, (wpSlot & 1u) == 0u);\n' +
  '  }\n' +
  '  let wpStep = wpSteps.x + wpFrame;\n' +
  '  let wpPair = uAnimClips[wpStep >> 1u];\n' +
  '  let wpLayers = select(wpPair.zw, wpPair.xy, (wpStep & 1u) == 0u);\n' +
  '  if (j >= wpLayers.y) { return wp; }\n' +
  '  let wpLayer = uAnimClips[wpLayers.x + j];\n' +
  '  var wpA: vec4<f32>;\n' +
  '  var wpP: vec2<f32>;\n' +
  '  var wpAlpha: f32;\n' +
  '  if ((wpLayer.x & 0x80000000u) != 0u) {\n' +
  '    wpA = bitcast<vec4<f32>>(uAnimClips[wpLayer.y]);\n' +
  '    let wpSide = bitcast<vec4<f32>>(uAnimClips[wpLayer.y + 1u]);\n' +
  '    wpP = wpSide.xy;\n' +
  '    wpAlpha = wpSide.z;\n' +
  '  } else {\n' +
  '    let wpForm = (wpLayer.x >> 24u) & 7u;\n' +
  '    let wpC0 = select(1.0, -1.0, (wpForm & 2u) != 0u);\n' +
  '    let wpC1 = select(1.0, -1.0, (wpForm & 4u) != 0u);\n' +
  '    wpA = select(vec4<f32>(wpC0, 0.0, 0.0, wpC1), vec4<f32>(0.0, wpC1, wpC0, 0.0), (wpForm & 1u) != 0u);\n' +
  '    wpP = vec2<f32>(f32(bitcast<i32>(wpLayer.y << 16u) >> 16u), f32(bitcast<i32>(wpLayer.y) >> 16u)) * 0.0625;\n' +
  '    wpAlpha = f32((wpLayer.x >> 16u) & 0xffu) / 255.0;\n' +
  '  }\n' +
  '  let wpS = bitcast<vec2<f32>>(s0.xy);\n' +
  '  let wpBox = bitcast<vec4<f32>>(uAnimClips[wpAt + 2u]);\n' +
  '  let wpPivot = wpBox.xy + (wpBox.zw - wpBox.xy) * bitcast<vec2<f32>>(s0.zw);\n' +
  '  let wpSign = sign(wpS);\n' +
  '  let wpMag = abs(wpS);\n' +
  '  let wpM00 = wpSign.x * wpMag.x * wpA.x;\n' +
  '  let wpM01 = wpSign.x * wpMag.y * wpA.y;\n' +
  '  let wpM10 = wpSign.y * wpMag.x * wpA.z;\n' +
  '  let wpM11 = wpSign.y * wpMag.y * wpA.w;\n' +
  '  let wpSx = sqrt(wpM00 * wpM00 + wpM10 * wpM10);\n' +
  '  let wpCs = select(vec2<f32>(1.0, 0.0), vec2<f32>(wpM00, wpM10) / max(wpSx, 1e-30), wpSx > 0.0);\n' +
  '  wp.ok = true;\n' +
  '  wp.off = (wpP - wpPivot) * wpS;\n' +
  '  wp.rot = wpCs;\n' +
  '  wp.scale = vec2<f32>(wpSx, wpCs.x * wpM11 - wpCs.y * wpM01);\n' +
  '  wp.anchor = bitcast<vec2<f32>>(wpLayer.zw);\n' +
  '  wp.tex = f32(wpLayer.x & 0xffffu);\n' +
  '  wp.a8 = min(u32(f32(s1.y >> 24u) * wpAlpha + 0.5), 255u);\n' +
  '  return wp;\n' +
  '}\n';

/** PIECE_GLSL in WGSL: the layer's terms come back in a WeedPiece (the inputs are lets there). */
const PIECE_WGSL =
  PIECE_READ_WGSL +
  'struct WeedPiece {\n' +
  '  xy: vec2<f32>,\n  rot: vec2<f32>,\n  scale: vec2<f32>,\n  anchor: vec2<f32>,\n  tex: f32,\n  tint: u32,\n' +
  '}\n' +
  '// DX-GPUANIM phase 6: a piece root\'s layer j (spriteIndexed.js PIECE_GLSL says how).\n' +
  'fn weedPieceLayer(s0: vec4<u32>, s1: vec4<u32>, j: u32, xy: vec2<f32>, rot: vec2<f32>) -> WeedPiece {\n' +
  '  var wp = WeedPiece(xy, rot, vec2<f32>(0.0), vec2<f32>(0.0), -1.0, s1.y);\n' +
  '  let t = weedPieceRead(s0, s1, j);\n' +
  '  if (!t.ok) { return wp; }\n' +
  '  let wpOff = t.off;\n' +
  '  let wpCs = t.rot;\n' +
  '  wp.xy = xy + vec2<f32>(rot.x * wpOff.x - rot.y * wpOff.y, rot.y * wpOff.x + rot.x * wpOff.y);\n' +
  '  wp.rot = vec2<f32>(rot.x * wpCs.x - rot.y * wpCs.y, rot.y * wpCs.x + rot.x * wpCs.y);\n' +
  '  wp.scale = t.scale;\n' +
  '  wp.anchor = t.anchor;\n' +
  '  wp.tex = t.tex;\n' +
  '  wp.tint = (s1.y & 0xffffffu) | (t.a8 << 24u);\n' +
  '  return wp;\n' +
  '}\n';

/** The cast terms of a layer in WGSL (`on` false: nothing casts): PIECE_CAST_WGSL's and ROW_PIECE_WGSL's. */
const WEED_CAST_WGSL =
  'struct WeedCast {\n' +
  '  on: bool,\n  off: vec2<f32>,\n  rot: vec2<f32>,\n  scale: vec2<f32>,\n  anchor: vec2<f32>,\n  tex: f32,\n' +
  '}\n';

/** PIECE_POINT_GLSL in WGSL, over a WeedCast. */
const PIECE_POINT_WGSL =
  '// A point of the layer (q across its trimmed frame, 0 to 1) from the clip\'s ground, screen px, y down.\n' +
  'fn weedPiecePoint(c: WeedCast, q: vec2<f32>, trim: vec4<f32>, size: vec2<f32>) -> vec2<f32> {\n' +
  '  let l = (trim.xy + q * trim.zw - c.anchor * size) * c.scale;\n' +
  '  return c.off + vec2<f32>(c.rot.x * l.x - c.rot.y * l.y, c.rot.y * l.x + c.rot.x * l.y);\n' +
  '}\n' +
  '// How far above the ground the layer reaches (screen px, 0 at least): its highest corner.\n' +
  'fn weedPieceTop(c: WeedCast, trim: vec4<f32>, size: vec2<f32>) -> f32 {\n' +
  '  let y = min(min(weedPiecePoint(c, vec2<f32>(0.0), trim, size).y, weedPiecePoint(c, vec2<f32>(1.0, 0.0), trim, size).y),\n' +
  '    min(weedPiecePoint(c, vec2<f32>(0.0, 1.0), trim, size).y, weedPiecePoint(c, vec2<f32>(1.0), trim, size).y));\n' +
  '  return max(-y, 0.0);\n' +
  '}\n';

/** PIECE_CAST_GLSL in WGSL: the layer's terms in a WeedCast (`on` false: nothing casts), its points by weedPiecePoint. */
const PIECE_CAST_WGSL =
  PIECE_READ_WGSL +
  WEED_CAST_WGSL +
  '// DX-GPUANIM phase 6 step 7: a keyed caster row of a piece root\'s statics (spriteIndexed.js PIECE_CAST_GLSL).\n' +
  'fn weedPieceCast(s0: vec4<u32>, s1: vec4<u32>, code: f32, r: vec2<f32>) -> WeedCast {\n' +
  '  let none = WeedCast(false, vec2<f32>(0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0), vec2<f32>(0.0), -1.0);\n' +
  `  if (code < ${PIECE_CAST_LAYER0 - 0.5}) { return none; }\n` +
  `  let t = weedPieceRead(s0, s1, u32(code - ${PIECE_CAST_LAYER0 - 0.5}));\n` +
  '  if (!t.ok || t.a8 == 0u) { return none; }\n' +
  '  // r: the root\'s turn, from its caster row (PIECE_CAST_GLSL says where).\n' +
  '  let off = vec2<f32>(r.x * t.off.x - r.y * t.off.y, r.y * t.off.x + r.x * t.off.y);\n' +
  '  let rot = vec2<f32>(r.x * t.rot.x - r.y * t.rot.y, r.y * t.rot.x + r.x * t.rot.y);\n' +
  '  return WeedCast(true, off, rot, t.scale, t.anchor, t.tex);\n' +
  '}\n' +
  PIECE_POINT_WGSL;

/** PIECE_SUN_GLSL in WGSL. */
const PIECE_SUN_WGSL =
  '    if (weedCast.on) {\n' +
  '      // DX-GPUANIM phase 6 step 7: a piece root\'s layer stands on its clip\'s ground (spriteIndexed.js PIECE_SUN_GLSL).\n' +
  '      let wpPt = weedPiecePoint(weedCast, aQuad, aInstTrim, aInstSize);\n' +
  '      sunZ = max(-wpPt.y, 0.0) * height / uniforms.uSunK.w;\n' +
  '      let wpLand = vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY) + wpPt.x * uniforms.uSunPerp.xy - sunZ * uniforms.uSunK.xy;\n' +
  '      world = vec2<f32>(wpLand.x, wpLand.y / uniforms.uGroundInvScaleY);\n' +
  '    }\n';

/** ROW_PIECE_GLSL in WGSL: the WeedCast and its points; weedCast is made from the row (ROW_PIECE_SET_WGSL). */
const ROW_PIECE_WGSL = WEED_CAST_WGSL + PIECE_POINT_WGSL;

/** ROW_PIECE_SET_GLSL in WGSL. */
const ROW_PIECE_SET_WGSL =
  '  // DX-GPUANIM phase 6: a piece the CPU expanded stands on its root\'s ground (spriteIndexed.js ROW_PIECE_GLSL).\n' +
  `  let weedCast = WeedCast((castCode & ${CAST_CODE_PIECE}) != 0, aInstShadow.yz, aInstRotCS, aInstScale, aInstAnchor, aInstTexId);\n` +
  '  if (weedCast.on) { aInstBase = vec2<f32>(0.0); }\n';

/**
 * DX-GPUANIM phase 6: instancedSpriteShadow.vert.glsl for full caster rows among which are pieces the CPU expanded
 * (ROW_PIECE_GLSL): such a row's sun card lands each point as a root's layer's does on keyed rows (PIECE_SUN_GLSL), and
 * lampShadowMap.js lampMapVertex casts its lamps' strip as one (it finds weedPiecePoint). Every other row casts as before.
 * For the maps' cards (sunMapVertex, lampMapVertex), before them.
 * @param {string} source instancedSpriteShadow.vert.glsl
 * @returns {string}
 */
export function spriteShadowRowPieces(source) {
  const main = 'void main() {\n';
  const at = source.indexOf(main);
  if (at < 0 || source.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: the sprite shadow vertex shader needs one "void main() {"');
  let out = source.slice(0, at) + ROW_PIECE_GLSL + source.slice(at);
  out = replaceOnce(out, '  // weed:afterAnchor\n', `${ROW_PIECE_SET_GLSL}  // weed:afterAnchor\n`, 'the sprite shadow vertex shader');
  return replaceOnce(out, '    // weed:sunOut\n', `${PIECE_SUN_GLSL}    // weed:sunOut\n`, 'the sprite shadow vertex shader');
}

/**
 * spriteShadowRowPieces in WGSL (instancedSpriteShadow.wgsl): the WeedCast of a full caster row (ROW_PIECE_SET_WGSL),
 * its sun card by PIECE_SUN_WGSL; lampShadowMap.js lampMapWgsl casts its lamps' strip (it finds weedPiecePoint).
 * @param {string} source instancedSpriteShadow.wgsl
 * @returns {string}
 */
export function spriteShadowRowPiecesWgsl(source) {
  const binding = '@group(2) @binding(3) var<uniform> uniforms: ShadowUniforms;\n';
  let out = replaceOnce(source, binding, `${binding}${ROW_PIECE_WGSL}`, 'the sprite shadow WGSL');
  out = replaceOnce(out, '  // weed:afterAnchor\n', `${ROW_PIECE_SET_WGSL}  // weed:afterAnchor\n`, 'the sprite shadow WGSL');
  out = replaceOnce(out, '    let sunZ = rows * rowHeight;\n', '    var sunZ = rows * rowHeight;\n', 'the sprite shadow WGSL');
  return replaceOnce(out, '    // weed:sunOut\n', `${PIECE_SUN_WGSL}    // weed:sunOut\n`, 'the sprite shadow WGSL');
}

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
 * attributes become globals filled from `uPoses` (the queue's pose columns, four blocks) by `aInstRow`. DX-GPUANIM phase
 * 6: `aInstRow` is a u32, the row and the instance's layer (ROW_LAYER_SHIFT), and a statics row of a piece root draws
 * that layer of its clip (PIECE_GLSL) in the colour forms (not `shadow`).
 * @param {string} source instancedSprite.vert.glsl (instancedSpriteShadow.vert.glsl with `shadow`)
 * @param {{ shadow?: boolean, casterRows?: boolean, light?: boolean, poseBlock?: number }} [opts]
 * @returns {string}
 */
export function spriteIndexedVertex(source, { shadow = false, casterRows = false, light = false, poseBlock = 0 } = {}) {
  let out = source;
  const byRow = poseBlock > 0;
  const pieces = byRow && !shadow;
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
    out = replaceOnce(out, 'uint tintBits = floatBitsToUint(aInstTintBits);',
      pieces ? 'uint tintBits = weedTintBits;' : 'uint tintBits = weedS1.y;', 'the sprite vertex shader');
  } else if (!light) {
    out = replaceOnce(out, 'in vec4 aInstLight;', 'const vec4 aInstLight = vec4(0.0);', 'the sprite shadow vertex shader');
  }
  if (shadow && casterRows) {
    out = replaceOnce(out, 'in vec2 aInstRotCS;', 'const vec2 aInstRotCS = vec2(1.0, 0.0);', 'the sprite shadow vertex shader');
  }
  // DX-SHADOW3D (plan §17.2): a caster row's fourth float, the frame a light sees: ±(textureId + 1), negative mirrored,
  // 0 the sprite's own (pre-render writes it for a DirectionalSprite). DX-GPUANIM phase 6 step 7: or a piece root's layer
  // (PIECE_CAST_GLSL), which stands on its clip's ground: the frame's own base is not its foot, and the sun's card takes
  // its points from that ground (PIECE_SUN_GLSL, before the card's world point; sunZ and world are the card's).
  const frame = shadow && casterRows;
  if (frame) {
    out = replaceOnce(out, '  // weed:afterAnchor\n', '  if (weedPiece) aInstBase = vec2(0.0);\n  // weed:afterAnchor\n', 'the sprite shadow vertex shader');
    out = replaceOnce(out, '    // weed:sunOut\n', `${PIECE_SUN_GLSL}    // weed:sunOut\n`, 'the sprite shadow vertex shader');
  }
  const main = 'void main() {\n';
  const at = out.indexOf(main);
  if (at < 0 || out.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: the sprite vertex shader needs one "void main() {"');
  return (
    out.slice(0, at) +
    "in float aInstSlot; // this instance's statics row (E-162; E-186: no depth, nothing draws with a depth test)\n" +
    (frame ? "in float aInstFrame; // the frame this light sees, ±(textureId + 1), - mirrored; 0: the sprite's own\n" : '') +
    "uniform highp usampler2D uStatics; // the statics in the queue's row order, three texels a row\n\n" +
    (frame ? "uniform highp usampler2D uCasterWays; // DX-ONEPATH item 4: the casters' own ways by key (casterWays.js)\n\n" : '') +
    ANIM_TEX_GLSL +
    (byRow
      ? "in uint aInstRow; // E-201: this instance's queue row, whose pose uPoses holds (DX-GPUANIM phase 6: | its layer << 24)\n" +
        "uniform highp usampler2D uPoses; // the queue's pose columns, four blocks, a float's bits a channel\n" +
        `float weedPose(int i) {\n  uvec4 t = texelFetch(uPoses, ivec2((i >> 2) & ${POSE_TEX_TEXELS - 1}, i >> ${POSE_ROW_SHIFT}), 0);\n  return uintBitsToFloat(t[i & 3]);\n}\n\n`
      : '') +
    (pieces ? PIECE_GLSL : '') +
    (frame ? PIECE_CAST_GLSL : '') +
    main +
    (byRow
      ? `  int weedPr = int(aInstRow & 0xffffffu);\n  aInstXY = vec2(weedPose(weedPr), weedPose(weedPr + ${poseBlock}));\n` +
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
      ? CASTER_WAY_GLSL +
        '  if (aInstFrame != 0.0 && !weedOwn) {\n' +
        '    aInstTexId = abs(aInstFrame) - 1.0;\n' +
        '    aInstScale.x = aInstFrame < 0.0 ? -abs(aInstScale.x) : abs(aInstScale.x);\n' +
        '  }\n' +
        '  weedPiece = false;\n' +
        '  if ((weedS1.x & 0x80000000u) != 0u) weedPieceCast(weedS0, weedS1, aInstFrame);\n'
      : '') +
    (pieces
      ? '  weedTintBits = weedS1.y;\n' +
        `  if ((weedS1.x & 0x80000000u) != 0u) weedPieceLayer(weedS0, weedS1, aInstRow >> ${ROW_LAYER_SHIFT}u);\n`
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
  // DX-GPUANIM phase 6 step 7: keyed caster rows cast piece roots' layers (spriteIndexedVertex says how).
  const frame = shadow && casterRows;
  out = replaceOnce(
    out,
    `@group(2) @binding(3) var<uniform> uniforms: ${uniforms};\n`,
    `@group(2) @binding(3) var<uniform> uniforms: ${uniforms};\n` +
      "// The statics in the queue's row order, three vec4<u32> a row (E-162).\n" +
      '@group(2) @binding(4) var<storage, read> uStatics: array<vec4<u32>>;\n' +
      ANIM_TEX_WGSL +
      (frame
        ? '// DX-ONEPATH item 4: the casters\' own ways by key (casterWays.js).\n' +
          `@group(2) @binding(${CASTER_WAYS_BINDING}) var<storage, read> uCasterWays: array<vec4<u32>>;\n` +
          PIECE_CAST_WGSL
        : ''),
    'the sprite WGSL'
  );
  if (frame) {
    out = replaceOnce(out, '  // weed:afterAnchor\n', '  if (weedCast.on) { aInstBase = vec2<f32>(0.0); }\n  // weed:afterAnchor\n', 'the sprite shadow WGSL');
    out = replaceOnce(out, '    let sunZ = rows * rowHeight;\n', '    var sunZ = rows * rowHeight;\n', 'the sprite shadow WGSL');
    out = replaceOnce(out, '    // weed:sunOut\n', `${PIECE_SUN_WGSL}    // weed:sunOut\n`, 'the sprite shadow WGSL');
  }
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
  return (
    out.slice(0, head) +
    lets +
    '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n' +
    '  let weedS0 = uStatics[weedRow];\n' +
    '  let weedS1 = uStatics[weedRow + 1u];\n' +
    '  let weedS2 = uStatics[weedRow + 2u];\n' +
    (frame
      ? '  let weedScale = bitcast<vec2<f32>>(weedS0.xy);\n' +
        '  var aInstScale = weedScale;\n' +
        '  var aInstAnchor = bitcast<vec2<f32>>(weedS0.zw);\n' +
        '  var aInstDepth = 0.0;\n' +
        '  var aInstTexId = weedAnimTex(weedS1);\n' +
        '  let aInstTileInv = bitcast<vec2<f32>>(vec2<u32>(weedS1.w, weedS2.x));\n' +
        '  var aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n' +
        CASTER_WAY_WGSL +
        // The frame a light sees, when the row carries one and the caster casts none of its own: its texture, mirrored
        // when negative.
        '  if (aInstFrame != 0.0 && !weedOwn) {\n' +
        '    aInstScale.x = select(abs(weedScale.x), -abs(weedScale.x), aInstFrame < 0.0);\n' +
        '    aInstTexId = abs(aInstFrame) - 1.0;\n' +
        '  }\n'
      : '  let aInstScale = bitcast<vec2<f32>>(weedS0.xy);\n' +
        '  let aInstAnchor = bitcast<vec2<f32>>(weedS0.zw);\n' +
        '  let aInstDepth = 0.0;\n' +
        '  let aInstTexId = weedAnimTex(weedS1);\n' +
        '  let aInstTileInv = bitcast<vec2<f32>>(vec2<u32>(weedS1.w, weedS2.x));\n' +
        '  let aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n') +
    (frame
      ? '  // DX-GPUANIM phase 6 step 7: a piece root\'s layer, or nothing for a root\'s statics with another frame float.\n' +
        '  var weedCast: WeedCast;\n' +
        '  if ((weedS1.x & 0x80000000u) != 0u) {\n' +
        '    weedCast = weedPieceCast(weedS0, weedS1, aInstFrame, aInstShadow.yz);\n' +
        '    aInstScale = weedCast.scale;\n' +
        '    aInstAnchor = weedCast.anchor;\n' +
        '    aInstTexId = weedCast.tex;\n' +
        '  }\n'
      : '') +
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
 * POSES_BINDING. The rest of the program is the indexed one's, so its draws are the same. DX-GPUANIM phase 6: aInstRow is
 * a u32, the row and the instance's layer (ROW_LAYER_SHIFT), and a statics row of a piece root draws that layer of its
 * clip (PIECE_WGSL): the inputs it places become vars, set again after the statics are read.
 * @param {string} source
 * @param {number} poseBlock the floats of a pose block (poseBlockFloats)
 * @returns {string}
 */
export function spriteRowsWgsl(source, poseBlock) {
  const block = poseBlock | 0;
  if (!(block > 0)) throw new Error('WeedJS: a sprite WGSL drawn by queue row needs its pose block');
  const what = 'the indexed sprite WGSL';
  let out = replaceOnce(source, '  @location(1) aInstXY: vec2<f32>,\n', '  @location(1) aInstRow: u32,\n', what);
  out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '', what);
  out = replaceOnce(out, STATICS_WGSL, `${STATICS_WGSL}// E-567: the queue's pose columns (x, y, rotC, rotS), four blocks of ${block} floats.\n` +
    `@group(2) @binding(${POSES_BINDING}) var<storage, read> uPoses: array<f32>;\n${PIECE_WGSL}`, what);
  out = replaceOnce(out, '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n',
    `  let weedPr = aInstRow & 0xffffffu;\n` +
    `  var aInstXY = vec2<f32>(uPoses[weedPr], uPoses[weedPr + ${block}u]);\n` +
    `  var aInstRotCS = vec2<f32>(uPoses[weedPr + ${2 * block}u], uPoses[weedPr + ${3 * block}u]);\n` +
    '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n', what);
  // DX-GPUANIM phase 6: the terms a piece layer sets, then its branch once the statics are read.
  for (const name of ['aInstScale', 'aInstAnchor', 'aInstTexId']) {
    out = replaceOnce(out, `  let ${name} = `, `  var ${name} = `, what);
  }
  out = replaceOnce(out, '  let aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n',
    '  let aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n' +
    '  var weedTint = weedS1.y;\n' +
    '  if ((weedS1.x & 0x80000000u) != 0u) {\n' +
    `    let weedPiece = weedPieceLayer(weedS0, weedS1, aInstRow >> ${ROW_LAYER_SHIFT}u, aInstXY, aInstRotCS);\n` +
    '    aInstXY = weedPiece.xy;\n' +
    '    aInstRotCS = weedPiece.rot;\n' +
    '    aInstScale = weedPiece.scale;\n' +
    '    aInstAnchor = weedPiece.anchor;\n' +
    '    aInstTexId = weedPiece.tex;\n' +
    '    weedTint = weedPiece.tint;\n' +
    '  }\n', what);
  // The tint's word where the program reads it (a program that reads none, as the face map, has no such line).
  const tint = '  let tintBits = weedS1.y;\n';
  return out.includes(tint) ? replaceOnce(out, tint, '  let tintBits = weedTint;\n', what) : out;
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

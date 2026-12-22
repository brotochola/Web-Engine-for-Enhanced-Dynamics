// E-162: an indexed sprite frame. Its statics stay in the render queue's row order and come from a texture; each
// instance carries its pose and its slot pair, the row of its statics and its depth (gpuPack.c
// the keyed packs), so a frame whose painter order moved uploads 24 bytes a sprite instead of 60. This
// turns the sprite vertex shader into one that fetches its statics, as gpuParticleTextureVertex does for GPU particle
// records (E-157).

import {
  CASTER_WAY_ANCHOR_X, CASTER_WAY_ANCHOR_Y, CASTER_WAY_CODE, CASTER_WAY_FRAME, CASTER_WAY_FRAME_BITS, CASTER_WAY_RADIUS,
  CASTER_WAY_RADIUS_LOW_SHIFT, CASTER_WAY_SCALE_X, CASTER_WAY_SCALE_Y, CASTER_WAY_VIEW_AUTO, CASTER_WAY_VIEW_FROM_CAMERA, CASTER_WAY_FOOT_SHIFT,
  CASTER_WAY_VIEW_LAMP_SHIFT, GPU_INDEXED_STATIC_FLOATS, GPU_INDEXED_TEX_ROW, KEYED_FRAME_ID, KEYED_FRAME_MIRROR, KEYED_FRAME_TURN,
  KEYED_FRAME_TURN_SHIFT, PIECE_CAST_LAYER0,
} from './gpuQueueLayout.js';
import { replaceOnce } from './shaderEdit.js';
import { GBUF_LIFT_GLSL, GBUF_LIFT_WGSL } from './faceMap.js';
import {
  PIECE_CLIP_ACTION_ROW, PIECE_CLIP_DIRECTION_SHIFT, PIECE_GROUND_SHIFT, PIECE_GROUND_ZERO, PIECE_LAYER_ALPHA_SHIFT,
  PIECE_LAYER_FORM_SHIFT, PIECE_LAYER_TEXTURE, PIECE_POSITION_SCALE, PIECE_STEP_LAYERS, PIECE_STEP_TURNED_POSE,
  PIECE_STEP_VIEW_FROM_CAMERA, PIECE_TILT_STEPS,
} from './pieceClipTable.js';
import { CASTER_WAYS_TEX_ROW, CASTER_WAYS_TEX_SHIFT } from './casterWays.js';
import { DECO_POSE_GLSL, DECO_POSE_WGSL, DECO_RUN_COUNT_SHIFT } from './decorationGpuSway.js';
import { PAINTER_STEP_GLSL, PAINTER_STEP_WGSL, PIXEL_DEPTH_PAINTER_STEPS } from './depthFootTerms.js';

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
const POSE_ROW_SHIFT = 12;

/**
 * DX-GPUANIM phase 4: the clip table every program that reads the statics binds (animClipTable.js): texel 0 the queue
 * frame's clock (x; on WebGL the uniform uAnimNowMs instead, uniform group `animClock`), then two clips a texel (the
 * clip's first frame and its frame count), ANIM_TABLE_TEXELS texels a row on WebGL (an RGBA32UI texture), an
 * array<vec4<u32>> at group 2's ANIM_CLIPS_BINDING on WebGPU.
 */
export const ANIM_TABLE_TEXELS = 1024;
const ANIM_TABLE_SHIFT = 10;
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
 * tile offset of a caster that repeats no texture. N-487: a piece root's statics (a .lpc or Adobe character) take its code
 * (a kind none collapses its layers, its opacity goes to the maps) and its base (PIECE_SUN_GLSL, lampPieceGlsl), not a
 * frame of its own: a character of layers has none to cast (shadowCaster.js refuses setSprite({ frame }) on one).
 * weedOwn: it casts a frame of its own, which the frame a light sees does not replace.
 */
const CASTER_WAY_GLSL =
  '  bool weedOwn = false;\n' +
  `  uvec4 weedW = texelFetch(uCasterWays, ivec2(weedRow & ${CASTER_WAYS_TEX_ROW - 1}, weedRow >> ${CASTER_WAYS_TEX_SHIFT}), 0);\n` +
  '  if ((weedW.x & 0x80000000u) != 0u) {\n' +
  `    aInstDepth = -float(weedW.x & ${wayBit(CASTER_WAY_CODE)}) - 1.0;\n` +
  `    if ((weedW.y & ${wayBit(CASTER_WAY_FRAME)}) != 0u && (weedS1.x & 0x80000000u) == 0u) {\n` +
  '      weedOwn = true;\n' +
  `      aInstTexId = float(weedW.y & ${wayBit(CASTER_WAY_FRAME)}) - 1.0;\n` +
  '      vec2 weedWs = unpackHalf2x16(weedW.z);\n' +
  '      vec2 weedWa = unpackHalf2x16(weedW.w);\n' +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_X)}) != 0u) aInstScale.x = aInstScale.x < 0.0 ? -weedWs.x : weedWs.x;\n` +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_Y)}) != 0u) aInstScale.y = aInstScale.y < 0.0 ? -weedWs.y : weedWs.y;\n` +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_X)}) != 0u) aInstAnchor.x = weedWa.x;\n` +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_Y)}) != 0u) aInstAnchor.y = weedWa.y;\n` +
  '    }\n' +
  `    if ((weedW.x & ${wayBit(CASTER_WAY_RADIUS)}) != 0u && aInstTileInv == vec2(0.0)) aInstTileOff.x = unpackHalf2x16(((weedW.y >> ${CASTER_WAY_FRAME_BITS}u) << 4u) | ((weedW.x >> ${CASTER_WAY_RADIUS_LOW_SHIFT}u) & 15u)).x;\n` +
  '  }\n';

/** CASTER_WAY_GLSL in WGSL (the record at the row's key in uCasterWays, a vec4<u32> a key). */
const CASTER_WAY_WGSL =
  '  var weedOwn = false;\n' +
  '  let weedW = uCasterWays[u32(aInstSlot + 0.5)];\n' +
  '  if ((weedW.x & 0x80000000u) != 0u) {\n' +
  `    aInstDepth = -f32(weedW.x & ${wayBit(CASTER_WAY_CODE)}) - 1.0;\n` +
  `    if ((weedW.y & ${wayBit(CASTER_WAY_FRAME)}) != 0u && (weedS1.x & 0x80000000u) == 0u) {\n` +
  '      weedOwn = true;\n' +
  `      aInstTexId = f32(weedW.y & ${wayBit(CASTER_WAY_FRAME)}) - 1.0;\n` +
  '      let weedWs = unpack2x16float(weedW.z);\n' +
  '      let weedWa = unpack2x16float(weedW.w);\n' +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_X)}) != 0u) { aInstScale.x = select(weedWs.x, -weedWs.x, aInstScale.x < 0.0); }\n` +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_SCALE_Y)}) != 0u) { aInstScale.y = select(weedWs.y, -weedWs.y, aInstScale.y < 0.0); }\n` +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_X)}) != 0u) { aInstAnchor.x = weedWa.x; }\n` +
  `      if ((weedW.x & ${wayBit(CASTER_WAY_ANCHOR_Y)}) != 0u) { aInstAnchor.y = weedWa.y; }\n` +
  '    }\n' +
  `    if ((weedW.x & ${wayBit(CASTER_WAY_RADIUS)}) != 0u && all(aInstTileInv == vec2<f32>(0.0))) { aInstTileOff.x = unpack2x16float(((weedW.y >> ${CASTER_WAY_FRAME_BITS}u) << 4u) | ((weedW.x >> ${CASTER_WAY_RADIUS_LOW_SHIFT}u) & 15u)).x; }\n` +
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
  '    uint ran = (weedNow - start) & 0x3fffffffu;\n' +
  '    float u = float(ran > 0x3ffeffffu ? 0u : ran) * rate; // CLOCK_AHEAD_MS\n' +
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
  '    let ran = (weedNow - start) & 0x3fffffffu;\n' +
  '    let u = f32(select(ran, 0u, ran > 0x3ffeffffu)) * rate; // CLOCK_AHEAD_MS\n' +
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
 * steps, or a j past the step's layers. N-486: with `ground` (the cast forms; the colour forms need none), the step's
 * ground code too (its count word's high half, pieceClipTable.js pieceStepGroundCodes), when it has one
 * (weedPieceGrounded): weedPieceSeamY, the y of the row it stands on from the ground in the root's own space (scaled,
 * not turned), which the shadow programs stand the layer on, and weedPieceSeamX, the seam's x there. N-489: a step whose
 * whole pose is turned (its count word's PIECE_STEP_TURNED_POSE: the generator turns a side fall about the feet, every
 * layer's pivot) stands on the code's row, under the layer's own pivot. N-515: any other grounded step is tilted
 * (weedPieceTilted): it stands on the ground point, and weedPieceTiltK is its tilt's cosine, the code's (1 for a step
 * without a tilt).
 */
const PIECE_GROUND_UNIT = (1 / PIECE_POSITION_SCALE).toFixed(4);
// N-489: how thick a body lying on the floor is (cell rows, times the root's y scale). A grounded layer's points cast
// from at least this high (PIECE_GROUND_GLSL), so a lying body's shadow sits this height's shadow length off it. Six rows
// (a lying torso, 20 to 25 cm of a 48-row body) set it apart from the body under a low sun; the owner, 2026-12-08: it
// should hug the body closer. Two rows: a limb's thickness, about a third of the gap.
const PIECE_GROUND_SLAB_ROWS = '2.0';
// The owner, 2026-12-08: a turned pose's shadow went thin as a stick mid-fall (the old fall_forward up at 55 degrees under
// lpcDeathScene's sun). A turned layer's shadow keeps at least this share of its own width across the light while it
// stands, fading as it lies (weedPieceGroundPoint's `least`).
const PIECE_TURNED_LEAST_SPAN = '0.75';
const pieceReadGlsl = (ground) =>
  'uvec4 weedClipTexel(uint at) {\n' +
  `  return texelFetch(uAnimClips, ivec2(int(at & ${ANIM_TABLE_TEXELS - 1}u), int(at >> ${ANIM_TABLE_SHIFT}u)), 0);\n` +
  '}\n' +
  'vec2 weedPieceOff;\nvec2 weedPieceRot;\nvec2 weedPieceScale;\nvec2 weedPieceAnchor;\nfloat weedPieceTex;\nuint weedPieceA8;\n' +
  (ground ? 'bool weedPieceGrounded;\nbool weedPieceTilted;\nfloat weedPieceTiltK;\nfloat weedPieceSeamX;\nfloat weedPieceSeamY;\nfloat weedPieceSlab;\n' : '') +
  '// The step clip `clip` shows now for a root of statics word s1 (its clock): its first layer and its count word (0 and\n' +
  '// 0 for a clip the table lacks or one with no steps).\n' +
  'uint weedPieceLayerCount; // N-656: how many layers the step weedPieceRead read has; 0 for any other row\n' +
  'uvec2 weedPieceStep(uvec4 s1, uint clip) {\n' +
  '  uvec4 wpHead = weedClipTexel(0u);\n' +
  '  if (clip >= wpHead.w) return uvec2(0u);\n' +
  '  uint wpAt = wpHead.z + clip * 3u;\n' +
  '  uvec4 wpTiming = weedClipTexel(wpAt);\n' +
  '  uvec4 wpSteps = weedClipTexel(wpAt + 1u);\n' +
  '  if (wpSteps.y == 0u) return uvec2(0u);\n' +
  '  float wpRate = unpackHalf2x16(s1.z & 0xffffu).x;\n' +
  '  uint wpStart = s1.x & 0x3fffffffu;\n' +
  '  uint wpUnits = wpStart;\n' +
  '  if (wpRate > 0.0) {\n' +
  '    uint wpRan = (uint(uAnimNowMs) - wpStart) & 0x3fffffffu;\n' +
  '    float u = float(wpRan > 0x3ffeffffu ? 0u : wpRan) * wpRate; // CLOCK_AHEAD_MS\n' +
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
  '  return (wpStep & 1u) == 0u ? wpPair.xy : wpPair.zw;\n' +
  '}\n' +
  'bool weedPieceRead(uvec4 s0, uvec4 s1, uint j) {\n' +
  '  uvec4 wpHead = weedClipTexel(0u);\n' +
  '  uint wpClip = (s1.z >> 16u) & 0x7fffu;\n' +
  '  if (wpClip >= wpHead.w) return false;\n' +
  '  uint wpAt = wpHead.z + wpClip * 3u;\n' +
  '  uvec2 wpLayers = weedPieceStep(s1, wpClip);\n' +
  `  weedPieceLayerCount = wpLayers.y & ${PIECE_STEP_LAYERS}u;\n` +
  '  if (j >= weedPieceLayerCount) return false;\n' +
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
  `    uint wpForm = (wpLayer.x >> ${PIECE_LAYER_FORM_SHIFT}u) & 7u;\n` +
  '    float wpC0 = (wpForm & 2u) != 0u ? -1.0 : 1.0;\n' +
  '    float wpC1 = (wpForm & 4u) != 0u ? -1.0 : 1.0;\n' +
  '    wpA = (wpForm & 1u) != 0u ? vec4(0.0, wpC1, wpC0, 0.0) : vec4(wpC0, 0.0, 0.0, wpC1);\n' +
  '    wpP = vec2(float(int(wpLayer.y << 16u) >> 16), float(int(wpLayer.y) >> 16)) * 0.0625;\n' +
  `    wpAlpha = float((wpLayer.x >> ${PIECE_LAYER_ALPHA_SHIFT}u) & 0xffu) / 255.0;\n` +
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
  `  weedPieceTex = float(wpLayer.x & ${PIECE_LAYER_TEXTURE}u);\n` +
  '  weedPieceA8 = min(uint(float(s1.y >> 24u) * wpAlpha + 0.5), 255u);\n' +
  (ground
    ? `  uint wpGround = wpLayers.y >> ${PIECE_GROUND_SHIFT}u;\n` +
      `  bool wpTurned = (wpLayers.y & ${PIECE_STEP_TURNED_POSE}u) != 0u;\n` +
      '  weedPieceGrounded = wpGround != 0u;\n' +
      '  weedPieceTilted = weedPieceGrounded && !wpTurned;\n' +
      `  weedPieceTiltK = weedPieceTilted ? float(wpGround - 1u) / ${PIECE_TILT_STEPS}.0 : 1.0;\n` +
      '  weedPieceSeamX = wpTurned ? weedPieceOff.x : 0.0;\n' +
      `  weedPieceSeamY = ((wpTurned ? float(int(wpGround) - ${PIECE_GROUND_ZERO}) * ${PIECE_GROUND_UNIT} : 0.0) - wpPivot.y) * wpS.y;\n` +
      `  weedPieceSlab = max(${PIECE_GROUND_SLAB_ROWS} * abs(wpS.y), 1e-3);\n`
    : '') +
  '  return true;\n' +
  '}\n';

/**
 * N-533: the mark faceMapVertex (faceMap.js) leaves after the G-buffer's foot (vFootY), where a by-row program that draws
 * pieces stands a piece root's layer on its character's feet (PIECE_FOOT_GLSL, PIECE_FOOT_WGSL).
 */
const PIECE_FOOT_MARK = '  // weed:pieceFoot\n';

/**
 * N-534: pixel depth stands an instance on depthFootY (pixelDepth.js DEPTH_FOOT_GLSL, DEPTH_FOOT_WGSL), its y, which on a
 * piece root's layer is the layer's pivot once weedPieceLayer has moved it: a head stood behind what stands between the
 * head and the feet. The painter sorts a character by its root, so a by-row program stands its layers there.
 */
const DEPTH_FOOT_LINE_GLSL = '  float depthFootY = aInstXY.y;\n';
const PIECE_DEPTH_FOOT_GLSL = '  float depthFootY = weedPieceRow ? weedRootXY.y : aInstXY.y;\n';
const DEPTH_FOOT_LINE_WGSL = '  var depthFootY = aInstXY.y;\n';
const PIECE_DEPTH_FOOT_WGSL = '  var depthFootY = select(aInstXY.y, weedRootXY.y, weedPieceRow);\n';
const PIECE_ROW_DECL_GLSL = 'bool weedPieceRow;';

/**
 * N-656: a piece root's layers all stand on its foot (N-534), so pixel depth's painter step alone orders them: a step is
 * an instance's low 7 bits, and a root whose layers' instances crossed a multiple of 128 drew a later layer behind an
 * earlier one (a long-haired .lpc man's hair behind his torso, walking or lying, in and out as the crowd before him in
 * the batch changed). A layer takes its root's step instead (its first layer's instance), moved down so its last layer
 * still fits, and counts on from it. Any other row has layer 0 of 0 layers: its own step, as before.
 *
 * DX-GPUDECO: an entity's attached decorations stand on its foot too (decoFootOnParentGlsl), all of them at once where their
 * sortOffsetY is one (a tree's branches, their order in their innerZ): they flickered in and out of each other as the
 * multiple of 128 moved through them. They are laid out in a run, in its order (decorationRuns.js), so each takes the step
 * the same way, its index in the run and the run's length from its attach texel's RUN word (weedDecoRun). A row that is
 * neither (index and length 0) keeps its own; a program that draws both adds the two (a row is never both).
 */
const S = PIXEL_DEPTH_PAINTER_STEPS;
/** The painter step of the row `index` of `count` that stand on one foot, laid out in order from their first instance. */
const runPainterGlsl = (index, count) =>
  `float(min(min((uint(gl_InstanceID) - ${index}) & ${S - 1}u, ${S}u - min(${count}, ${S}u)) + ${index}, ${S - 1}u))`;
const runPainterWgsl = (index, count) =>
  `f32(min(min((weedInstance - ${index}) & ${S - 1}u, ${S}u - min(${count}, ${S}u)) + ${index}, ${S - 1}u))`;
const DECO_RUN_INDEX = `(weedDecoRun & ${(1 << DECO_RUN_COUNT_SHIFT) - 1}u)`;
const DECO_RUN_COUNT = `(weedDecoRun >> ${DECO_RUN_COUNT_SHIFT}u)`;
const PIECE_PAINTER_GLSL = runPainterGlsl('weedPieceLayerIndex', 'weedPieceLayerCount');
const PIECE_PAINTER_WGSL = runPainterWgsl('weedPieceLayerIndex', 'weedPieceLayerCount');
const DECO_PAINTER_GLSL = runPainterGlsl(DECO_RUN_INDEX, DECO_RUN_COUNT);
const DECO_PAINTER_WGSL = runPainterWgsl(DECO_RUN_INDEX, DECO_RUN_COUNT);
const PIECE_DECO_PAINTER_GLSL = runPainterGlsl(`(weedPieceLayerIndex + ${DECO_RUN_INDEX})`, `(weedPieceLayerCount + ${DECO_RUN_COUNT})`);
const PIECE_DECO_PAINTER_WGSL = runPainterWgsl(`(weedPieceLayerIndex + ${DECO_RUN_INDEX})`, `(weedPieceLayerCount + ${DECO_RUN_COUNT})`);

/**
 * N-534, N-656 (GLSL): a vertex shader with pixel depth whose by-row program draws pieces stands their layers' depth on
 * the root (PIECE_DEPTH_FOOT_GLSL), in the root's painter step (PIECE_PAINTER_GLSL); DX-GPUDECO: and an attached
 * decoration's depth foot code on its parent's foot (decoFootOnParentGlsl); any other source comes back as it was.
 * pixelDepthVertex calls it over a colour program that took the pieces first; spriteIndexedVertex over a G-buffer program
 * whose depth came first.
 */
export function pieceRootDepthGlsl(source) {
  const out = source.includes(PIECE_ROW_DECL_GLSL) ? layersOnRootGlsl(source) : source;
  return out.includes(DECO_ON_PARENT_DECL_GLSL) ? decoFootOnParentGlsl(out) : out;
}

/** pieceRootDepthGlsl's edit, whether or not the source declares the pieces yet (and before or after the decorations'). */
function layersOnRootGlsl(source) {
  return source.split(DEPTH_FOOT_LINE_GLSL).join(PIECE_DEPTH_FOOT_GLSL).split(PAINTER_STEP_GLSL).join(PIECE_PAINTER_GLSL)
    .split(DECO_PAINTER_GLSL).join(PIECE_DECO_PAINTER_GLSL);
}

/**
 * DX-GPUDECO: an attached decoration's depth foot code (decorationStatics.js: its sortOffsetY) counts from its parent's
 * foot (weedDecoPose's `foot`, the line its parent sorts at, N-450), where a world row's and any other row's counts from
 * its own y: in pixel depth's foot (pixelDepth.js DEPTH_FOOT_GLSL, DEPTH_FOOT_WGSL) and in the face map's (faceMap.js
 * FOOT_SORT_GLSL, FOOT_SORT_WGSL), as a piece layer stands on its root (PIECE_DEPTH_FOOT_GLSL). A row without a code keeps
 * its drawn y. The by-row programs' locals weedDecoOnParent and weedDecoFootY say which and where, and weedDecoRun its
 * place in its parent's run, which its painter step counts from (DECO_PAINTER_GLSL).
 */
const DECO_ON_PARENT_DECL_GLSL = '  bool weedDecoOnParent = false;\n  uint weedDecoRun = 0u;\n';
const DEPTH_FOOT_ADD_GLSL = 'depthFootY += (float(dfFoot) - ';
const DECO_DEPTH_FOOT_GLSL = 'depthFootY = (weedDecoOnParent ? weedDecoFootY : depthFootY) + (float(dfFoot) - ';
const DEPTH_FOOT_ADD_WGSL = 'depthFootY += (f32(dfFoot) - ';
const DECO_DEPTH_FOOT_WGSL = 'depthFootY = select(depthFootY, weedDecoFootY, weedDecoOnParent) + (f32(dfFoot) - ';
const FOOT_SORT_ADD_GLSL = 'vFootY = aInstXY.y + (float(sortFoot) - ';
const DECO_FOOT_SORT_GLSL = 'vFootY = (weedDecoOnParent ? weedDecoFootY : aInstXY.y) + (float(sortFoot) - ';
const FOOT_SORT_ADD_WGSL = 'out.vFootY = aInstXY.y + (f32(sortFoot) - ';
const DECO_FOOT_SORT_WGSL = 'out.vFootY = select(aInstXY.y, weedDecoFootY, weedDecoOnParent) + (f32(sortFoot) - ';

/**
 * DX-GPUDECO (GLSL): the depth and face map feet of a by-row program's attached decorations on their parents' foot, and
 * their painter step from their place in their parent's run (with the pieces' where the program took them first).
 */
function decoFootOnParentGlsl(source) {
  return source.split(DEPTH_FOOT_ADD_GLSL).join(DECO_DEPTH_FOOT_GLSL).split(FOOT_SORT_ADD_GLSL).join(DECO_FOOT_SORT_GLSL)
    .split(PIECE_PAINTER_GLSL).join(PIECE_DECO_PAINTER_GLSL).split(PAINTER_STEP_GLSL).join(DECO_PAINTER_GLSL);
}

/** decoFootOnParentGlsl in WGSL. */
function decoFootOnParentWgsl(source) {
  return source.split(DEPTH_FOOT_ADD_WGSL).join(DECO_DEPTH_FOOT_WGSL).split(FOOT_SORT_ADD_WGSL).join(DECO_FOOT_SORT_WGSL)
    .split(PIECE_PAINTER_WGSL).join(PIECE_DECO_PAINTER_WGSL).split(PAINTER_STEP_WGSL).join(DECO_PAINTER_WGSL);
}

/**
 * N-533: the face map's foot for a piece root's layer (the G-buffer's programs: their source has PIECE_FOOT_MARK). A card
 * pixel's height is its rise over vFootY (faceMap.frag.glsl), and a layer's own trimmed bottom is no foot: an .lpc head
 * stood at its chin, its hair at its ears, and took the shadow of whoever stood in front as a leg would. Each point of a
 * layer is as high as the caster stands it (PIECE_SUN_GLSL, PIECE_GROUND_GLSL): its rise over the clip's ground, the root's
 * place, while the step stands; on a grounded step its rise over the seam along the turn it tips by (the layer's on a
 * turned pose, the root's on a tilted one: weedPieceGroundPoint's h), times the tilt's cosine; under the row it lies on the
 * floor (the face map's max(rise, 0)). That height is linear in the point, so vFootY carries it per vertex: its world y
 * plus the height, which the rasterizer interpolates exactly.
 */
const PIECE_FOOT_GLSL =
  'vec2 weedFootSeam; // N-533: a grounded step\'s seam from the root, turned with it (PIECE_GROUND_GLSL\'s weedPieceSeam)\n' +
  'vec2 weedFootTip; // N-533: the turn its points stand up along: none while it stands, the layer\'s turned, the root\'s tilted\n' +
  'float weedFootK; // N-533: a tilted step\'s cosine, 1 otherwise\n' +
  '// N-533: the foot under the point at `world` of the layer drawn: its world y plus its height over the floor (screen px).\n' +
  'float weedPieceFootY(vec2 world) {\n' +
  '  vec2 d = world - weedRootXY - weedFootSeam;\n' +
  '  vec2 t = weedFootTip;\n' +
  '  return world.y + weedFootK * (t.y * d.x - t.x * d.y) * t.x;\n' +
  '}\n';

/**
 * DX-GPUANIM phase 6: the by-row programs' piece branch: instance j of a root's row (the row word's layer) draws layer j
 * (pieceReadGlsl), turned and moved by the root's pose. No layer: no texture and no size, so no quad. N-533: it keeps the
 * root's place (weedRootXY, the character's feet) and that the instance is a layer (weedPieceRow); with `foot` (the
 * G-buffer's programs) it reads the step's ground and keeps the terms PIECE_FOOT_GLSL stands the layer's points on.
 * @param {boolean} foot
 */
const pieceGlsl = (foot) =>
  'uint weedTintBits; // the tint word: the statics row\'s, or a piece layer\'s (DX-GPUANIM phase 6)\n' +
  pieceReadGlsl(foot) +
  'vec2 weedRootXY; // N-533: a layer\'s root\'s place (its clip\'s ground: the character\'s feet), before the layer\'s offset\n' +
  'bool weedPieceRow; // N-533: this instance draws a piece root\'s layer\n' +
  'uint weedPieceLayerIndex; // N-656: which of its root\'s layers (PIECE_PAINTER_GLSL); 0 for any other row\n' +
  (foot ? PIECE_FOOT_GLSL : '') +
  'void weedPieceLayer(uvec4 s0, uvec4 s1, uint j) {\n' +
  '  aInstScale = vec2(0.0);\n' +
  '  aInstTexId = -1.0;\n' +
  '  if (!weedPieceRead(s0, s1, j)) return;\n' +
  '  weedRootXY = aInstXY;\n' +
  '  weedPieceRow = true;\n' +
  '  weedPieceLayerIndex = j;\n' +
  '  vec2 wpOff = weedPieceOff;\n' +
  '  vec2 wpCs = weedPieceRot;\n' +
  '  vec2 wpR = aInstRotCS;\n' +
  '  aInstXY += vec2(wpR.x * wpOff.x - wpR.y * wpOff.y, wpR.y * wpOff.x + wpR.x * wpOff.y);\n' +
  '  aInstRotCS = vec2(wpR.x * wpCs.x - wpR.y * wpCs.y, wpR.y * wpCs.x + wpR.x * wpCs.y);\n' +
  '  aInstScale = weedPieceScale;\n' +
  '  aInstAnchor = weedPieceAnchor;\n' +
  '  aInstTexId = weedPieceTex;\n' +
  '  weedTintBits = (s1.y & 0xffffffu) | (weedPieceA8 << 24u);\n' +
  (foot
    ? '  weedFootSeam = weedPieceGrounded\n' +
      '    ? vec2(wpR.x * weedPieceSeamX - wpR.y * weedPieceSeamY, wpR.y * weedPieceSeamX + wpR.x * weedPieceSeamY) : vec2(0.0);\n' +
      '  weedFootTip = !weedPieceGrounded ? vec2(1.0, 0.0) : weedPieceTilted ? wpR : aInstRotCS;\n' +
      '  weedFootK = weedPieceTiltK;\n'
    : '') +
  '}\n\n';

/**
 * N-486: a grounded step (weedPieceGrounded: a turned pose, or a tilted one) stands on its seam: weedPieceSeam is the
 * seam's point from the ground ((weedPieceSeamX, weedPieceSeamY) turned with the root), and a point's height is how far
 * above it the point stands. weedPieceGroundTop: the height of the layer's highest point (0 or less: it lies wholly on the
 * floor).
 * N-515: a tilted step's seam is the ground point and its tip t is the root's turn, not the layer's (weedPieceTip): the
 * format's card is the drawing as it is, hinged on the ground row and gone over away from the camera by the tilt, so a
 * point drawn h above the row (screen px) stands h cos(tilt) high (weedPieceTiltK), on the floor point drawn the rest of
 * h above the row, straight under it (lean is 0); one drawn below the row lies where it is drawn. At 90 degrees every
 * point lies where it is drawn, the slab's height; how much it stands (weedPieceStandShare) and its base's share
 * (weedPieceBaseShare, 1 - sin^4 of the tilt) follow its real height. A step without a tilt has weedPieceTiltK 1: each
 * term reads as it did, exactly (a product by 1, a difference less 0 times a finite).
 * N-489: every point of such a layer is somewhere over the floor and casts from there along the light
 * (weedPieceGroundPoint), as a tipping card: the standing card tipped over by the layer's turn about the seam. The tip t
 * is the layer's turn (a mirrored layer reads as turned half a turn with its y scale negative, which no term sees: each
 * is a product of two terms linear in t), so the layer's up on screen is (t.y, -t.x) and its across (t.x, t.y), and a
 * point's offset from the seam splits into v up the layer and u across it, as the layer would stand. Up: v's up part
 * (v t.x) is its height above the row; below the row (v t.x < 0) the point lies on the floor where it is drawn. Across:
 * u times cw is the standing card's width: cw goes from sign t.x (u's whole length: tipping over does not narrow a body,
 * only the screen turn of its drawing does) to t.x (u's drawn screen x share, lying) by `lean`. That width goes across
 * the light as much as the layer stands (weedPieceStandShare: x² for x its top over the slab less 1, clamped to 0..1) and
 * stays at its x for the rest. Its sense across the light is the caller's never-mirrored one while the layer stands and
 * turns to the drawing's own as it lies (facing: the sign of the across's dot with the layer's x axis, times the sign of
 * cos; by lean³): a pose turned against the across would otherwise put its width down the screen while its drawn depth
 * (u t.y) goes up it, the two cancel, and its shadow is a line (fall_backward_down's 70-degree frame under lpcDeathScene's
 * sun). Some tilt between is edge on to the light (a card turning from facing it to facing away); by lean³ it is about 62
 * degrees, between the generator's 55 and 70. That flip and the drawn depth's across share cancel near it, which left a
 * zero-thickness card's shadow a line for the frames on either side (the top edge 0.1 px of a 21 px body at 62 degrees
 * under lpcDeathScene's sun). So an untilted layer's shadow keeps an across extent of at least PIECE_TURNED_LEAST_SPAN of
 * its width (its x edge's u, du) times its stand share, fading by 1 - lean^8 as it lies (lying, its footprint is the
 * drawn one): `span` is that extent as the terms give it, the spread the rest, half each way about the layer's middle
 * (q.x - 0.5), so where span's sense turns the region is the same on both sides of it and nothing jumps (the body
 * swept 5 to 90 degrees in 0.25-degree steps under five suns moves no top end more than 0.4 px a step).
 * The rest of the drawn offset, v's screen x part
 * (v t.y, where its length leans over the floor) and u's screen y part (u t.y, depth on the floor), moves the floor point
 * under the drawn body by `lean`, sin⁴ of the tip (0.03 at 25 degrees, 0.45 at 55, 0.94 at 80, 1 lying): the drawn
 * turn is the side-view pose turned in the screen, not the body's turn in 3D, and the owner's rule (2026-12-06) is that
 * a falling body's shadow goes along the light as the standing one's, shorter as it tips, not turned with the sprite;
 * the floor point following the drawn body all the way (sin) swung it towards the body's side from the first degrees,
 * and with a sun behind and to the side laid the card edge on to the sun (a line at 55 degrees). Near the floor the
 * shadow comes under the drawn body, as the body does. Every point casts from the height of a body lying there at
 * least, weedPieceSlab (PIECE_GROUND_SLAB_ROWS cell rows), thinned as the layer stands (the base of a body standing on
 * its row touches the floor). So a layer upright on its row casts the standing card about the seam (the whole
 * character's card: its width from the anchor's x, across the light, which stands for the body's depth); a tipping one
 * its length along the light, shorter as it tips, coming under the drawn body as it nears the floor; a lying one its
 * footprint where it is drawn, the slab's height; drawn-lying art (LPC's `hurt`, tilted 90 degrees) lies where it is
 * drawn. The generator's side falls turn the whole pose about the feet: pieceClipTable.js pieceStepGroundCodes stands
 * them on the clip's ground row (every frame of a version 4 file rests there), and their step's turned-pose flag puts the seam
 * under each layer's pivot (weedPieceSeamX), where the drawn feet are, so the shadow leaves from the feet. Every term is
 * continuous in the layer's turn, its top and the tilt, so no step of a fall jumps its shadow but by the pose's own change.
 */
const PIECE_GROUND_GLSL =
  'float weedPieceGroundTop(vec4 trim, vec2 size) {\n' +
  '  float y = min(min(weedPiecePoint(vec2(0.0), trim, size).y, weedPiecePoint(vec2(1.0, 0.0), trim, size).y),\n' +
  '    min(weedPiecePoint(vec2(0.0, 1.0), trim, size).y, weedPiecePoint(vec2(1.0), trim, size).y));\n' +
  '  return (weedPieceSeam.y - y) * weedPieceTiltK;\n' +
  '}\n' +
  '// N-489: how much a grounded layer still stands (0 reaching one slab above its row or less, 1 from two), eased in.\n' +
  'float weedPieceStandShare(vec4 trim, vec2 size) {\n' +
  '  float x = clamp(weedPieceGroundTop(trim, size) / weedPieceSlab - 1.0, 0.0, 1.0);\n' +
  '  return x * x;\n' +
  '}\n' +
  '// N-489: point q of a grounded layer over the floor, from the clip\'s ground (screen px), the layer a tipping card:\n' +
  '// x and y where its lean and depth put it, by `lean` of the way from the seam to under the drawn point (or as drawn\n' +
  '// below the row); z its height (above the row times the tilt\'s cosine, the slab\'s at least); w its width\'s share of\n' +
  '// its x (from the seam\'s), which the caller turns across the light. t: its tip; u, v: its offset from the seam across\n' +
  '// and up the layer as it would stand; h: v\'s drawn height; lean: sin^4 of the tip; cw: the width\'s share of u, its full\n' +
  '// length (sign cos) leaning to cos; facing: the width\'s sense across `across` (the caller\'s, never mirrored) turning to\n' +
  '// the drawing\'s own by lean^3; spread: an untilted layer\'s across extent kept to its least (PIECE_TURNED_LEAST_SPAN of\n' +
  '// its width while it stands, none lying), half each way. N-515: a tilted point stands h cos(tilt) high, its floor\n' +
  '// point the rest of h deep.\n' +
  'vec4 weedPieceGroundPoint(vec2 q, vec4 trim, vec2 size, float stand, vec2 across) {\n' +
  '  vec2 l = (trim.xy + q * trim.zw - weedPieceAnchor * size) * weedPieceScale;\n' +
  '  vec2 d = weedPieceOff + vec2(weedPieceRot.x * l.x - weedPieceRot.y * l.y, weedPieceRot.y * l.x + weedPieceRot.x * l.y) - weedPieceSeam;\n' +
  '  vec2 t = weedPieceTip;\n' +
  '  float u = t.x * d.x + t.y * d.y;\n' +
  '  float v = t.y * d.x - t.x * d.y;\n' +
  '  float h = v * t.x;\n' +
  '  float lean = t.y * t.y * t.y * t.y;\n' +
  '  float cw = lean * t.x + (1.0 - lean) * sign(t.x);\n' +
  '  float wide = stand * u * cw;\n' +
  '  float slab = weedPieceSlab * (1.0 - stand * abs(t.x));\n' +
  '  float facing = clamp(sign(t.x) * dot(across, t) * 5.0, -1.0, 1.0);\n' +
  '  float fw = 1.0 + (facing - 1.0) * lean * lean * lean;\n' +
  '  float du = trim.z * weedPieceScale.x * dot(t, weedPieceRot);\n' +
  '  float span = (across.x * cw * (1.0 - stand) + across.y * lean * t.y + stand * cw * fw) * du;\n' +
  '  float l8 = lean * lean;\n' +
  '  l8 *= l8;\n' +
  '  l8 *= l8;\n' +
  `  float least = weedPieceTilted ? 0.0 : ${PIECE_TURNED_LEAST_SPAN} * stand * (1.0 - l8) * abs(du);\n` +
  '  float spread = (span < 0.0 ? -1.0 : 1.0) * max(least - abs(span), 0.0);\n' +
  '  return vec4(weedPieceSeam.x + lean * v * t.y + u * cw - wide, weedPieceSeam.y + max(-h, 0.0) - (1.0 - weedPieceTiltK) * max(h, 0.0) + lean * u * t.y, max(slab, weedPieceTiltK * h), wide * fw + (q.x - 0.5) * spread);\n' +
  '}\n' +
  '// N-487: the share of ShadowCaster.baseRadius a grounded layer stands on: all of it upright, none lying (1 - lean, as\n' +
  '// weedPieceGroundPoint tips it; N-515: 1 - sin^4 of a tilt), so a lying body\'s footprint stays under it.\n' +
  'float weedPieceBaseShare() {\n' +
  '  float s = weedPieceTilted ? 1.0 - weedPieceTiltK * weedPieceTiltK : weedPieceTip.y * weedPieceTip.y;\n' +
  '  return 1.0 - s * s;\n' +
  '}\n\n';

/** PIECE_GROUND_GLSL in WGSL, over a WeedCast. */
const PIECE_GROUND_WGSL =
  'fn weedPieceGroundTop(c: WeedCast, trim: vec4<f32>, size: vec2<f32>) -> f32 {\n' +
  '  let y = min(min(weedPiecePoint(c, vec2<f32>(0.0), trim, size).y, weedPiecePoint(c, vec2<f32>(1.0, 0.0), trim, size).y),\n' +
  '    min(weedPiecePoint(c, vec2<f32>(0.0, 1.0), trim, size).y, weedPiecePoint(c, vec2<f32>(1.0), trim, size).y));\n' +
  '  return (c.seam.y - y) * c.tiltK;\n' +
  '}\n' +
  '// N-489: how much a grounded layer still stands (PIECE_GROUND_GLSL\'s weedPieceStandShare).\n' +
  'fn weedPieceStandShare(c: WeedCast, trim: vec4<f32>, size: vec2<f32>) -> f32 {\n' +
  '  let x = clamp(weedPieceGroundTop(c, trim, size) / c.slab - 1.0, 0.0, 1.0);\n' +
  '  return x * x;\n' +
  '}\n' +
  '// N-489: point q of a grounded layer over the floor, a tipping card (PIECE_GROUND_GLSL\'s weedPieceGroundPoint).\n' +
  'fn weedPieceGroundPoint(c: WeedCast, q: vec2<f32>, trim: vec4<f32>, size: vec2<f32>, stand: f32, across: vec2<f32>) -> vec4<f32> {\n' +
  '  let l = (trim.xy + q * trim.zw - c.anchor * size) * c.scale;\n' +
  '  let d = c.off + vec2<f32>(c.rot.x * l.x - c.rot.y * l.y, c.rot.y * l.x + c.rot.x * l.y) - c.seam;\n' +
  '  let t = c.tip;\n' +
  '  let u = t.x * d.x + t.y * d.y;\n' +
  '  let v = t.y * d.x - t.x * d.y;\n' +
  '  let h = v * t.x;\n' +
  '  let lean = t.y * t.y * t.y * t.y;\n' +
  '  let cw = lean * t.x + (1.0 - lean) * sign(t.x);\n' +
  '  let wide = stand * u * cw;\n' +
  '  let slab = c.slab * (1.0 - stand * abs(t.x));\n' +
  '  let facing = clamp(sign(t.x) * dot(across, t) * 5.0, -1.0, 1.0);\n' +
  '  let fw = 1.0 + (facing - 1.0) * lean * lean * lean;\n' +
  '  let du = trim.z * c.scale.x * dot(t, c.rot);\n' +
  '  let span = (across.x * cw * (1.0 - stand) + across.y * lean * t.y + stand * cw * fw) * du;\n' +
  '  let l2 = lean * lean;\n' +
  '  let l8 = l2 * l2 * l2 * l2;\n' +
  `  let least = select(${PIECE_TURNED_LEAST_SPAN} * stand * (1.0 - l8) * abs(du), 0.0, c.tilted);\n` +
  '  let spread = select(1.0, -1.0, span < 0.0) * max(least - abs(span), 0.0);\n' +
  '  return vec4<f32>(c.seam.x + lean * v * t.y + u * cw - wide, c.seam.y + max(-h, 0.0) - (1.0 - c.tiltK) * max(h, 0.0) + lean * u * t.y, max(slab, c.tiltK * h), wide * fw + (q.x - 0.5) * spread);\n' +
  '}\n' +
  '// N-487: the share of ShadowCaster.baseRadius a grounded layer stands on (PIECE_GROUND_GLSL\'s weedPieceBaseShare).\n' +
  'fn weedPieceBaseShare(c: WeedCast) -> f32 {\n' +
  '  let s = select(c.tip.y * c.tip.y, 1.0 - c.tiltK * c.tiltK, c.tilted);\n' +
  '  return 1.0 - s * s;\n' +
  '}\n';

/**
 * DX-GPUANIM phase 6: the cast terms' points (PIECE_CAST_GLSL's): a layer's point from the ground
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
  '}\n' +
  PIECE_GROUND_GLSL;

/**
 * DX-LPCFACING FC-3: the clip a light sees of a piece root drawing `clip`: a `.lpc` clip's action in the direction that
 * faces the light (pieceClipTable.js action rows), as a DirectionalSprite's sun and lamp frames are picked
 * (preRenderWorker.js prepareSunFrames, gpuPack.c lamp_frame_cold): the direction drawn turned by the light's turn in
 * whole quarters, the turn -π/2 - atan2(ray) of the light's ray on the floor at the caster, from the light. The ray's
 * nearest axis gives that quarter with no arctangent. A mirrored root (scale x below 0) is drawn mirrored, so it turns
 * the other way. Any other clip, a direction its action lacks, or a light straight above casts the clip drawn. `view`,
 * the caster's setSprite({ view }) for this light (CASTER_WAY_VIEW's two bits): fromCamera casts the clip drawn; auto
 * casts it too while the step drawn says so (PIECE_STEP_VIEW_FROM_CAMERA, its frame's `shadow.view`: a body lying on the
 * floor, whose other directions are other drawings); s1 the root's statics word that clocks the step.
 */
const CAST_CLIP_GLSL =
  'uint weedCastClip(uint clip, vec2 ray, bool mirrored, uint view, uvec4 s1) {\n' +
  `  if (view == ${CASTER_WAY_VIEW_FROM_CAMERA}u) return clip;\n` +
  '  uvec4 head = weedClipTexel(0u);\n' +
  '  if (clip >= head.w) return clip;\n' +
  '  uint row = weedClipTexel(head.z + clip * 3u + 1u).w;\n' +
  '  if (row == 0u || abs(ray.x) + abs(ray.y) < 1e-4) return clip;\n' +
  `  if (view == ${CASTER_WAY_VIEW_AUTO}u && (weedPieceStep(s1, clip).y & ${PIECE_STEP_VIEW_FROM_CAMERA}u) != 0u) return clip;\n` +
  '  // The ray\'s quarter q (0 east, 1 south, 2 west, 3 north), the light\'s turn 3 - q quarters.\n' +
  '  vec2 wcA = abs(ray);\n' +
  '  uint wcQ = wcA.x >= wcA.y ? (ray.x >= 0.0 ? 0u : 2u) : (ray.y >= 0.0 ? 1u : 3u);\n' +
  `  uint wcK = row >> ${PIECE_CLIP_DIRECTION_SHIFT}u;\n` +
  '  uint wcAt = (mirrored ? wcK + wcQ + 1u : wcK + 3u - wcQ) & 3u;\n' +
  `  uint seen = weedClipTexel(row & 0x${PIECE_CLIP_ACTION_ROW.toString(16)}u)[wcAt];\n` +
  '  return seen < head.w ? seen : clip;\n' +
  '}\n';
/** CAST_CLIP_GLSL in WGSL. */
const CAST_CLIP_WGSL =
  'fn weedCastClip(clip: u32, ray: vec2<f32>, mirrored: bool, view: u32, s1: vec4<u32>) -> u32 {\n' +
  `  if (view == ${CASTER_WAY_VIEW_FROM_CAMERA}u) { return clip; }\n` +
  '  let head = uAnimClips[0];\n' +
  '  if (clip >= head.w) { return clip; }\n' +
  '  let row = uAnimClips[head.z + clip * 3u + 1u].w;\n' +
  '  if (row == 0u || abs(ray.x) + abs(ray.y) < 1e-4) { return clip; }\n' +
  `  if (view == ${CASTER_WAY_VIEW_AUTO}u && (weedPieceStep(s1, clip).y & ${PIECE_STEP_VIEW_FROM_CAMERA}u) != 0u) { return clip; }\n` +
  '  let wcA = abs(ray);\n' +
  '  let wcQ = select(select(3u, 1u, ray.y >= 0.0), select(2u, 0u, ray.x >= 0.0), wcA.x >= wcA.y);\n' +
  `  let wcK = row >> ${PIECE_CLIP_DIRECTION_SHIFT}u;\n` +
  '  let wcAt = select(wcK + 3u - wcQ, wcK + wcQ + 1u, mirrored) & 3u;\n' +
  `  let seen = uAnimClips[row & 0x${PIECE_CLIP_ACTION_ROW.toString(16)}u][wcAt];\n` +
  '  return select(clip, seen, seen < head.w);\n' +
  '}\n';
/**
 * The caster's setSprite({ view }) for the sun or the lamps (`light`), from its record (CASTER_WAY_GLSL's weedW;
 * gpuQueueLayout.js CASTER_WAY_VIEW): auto (0) for the default record and for one with a frame of its own, whose third
 * word is its scale.
 */
const castViewGlsl = (light) =>
  `((weedW.x & 0x80000000u) != 0u && (weedW.y & ${wayBit(CASTER_WAY_FRAME)}) == 0u ` +
  `? (weedW.z >> ${light ? CASTER_WAY_VIEW_LAMP_SHIFT : 0}u) & 3u : 0u)`;
const castViewWgsl = (light) =>
  `select(0u, (weedW.z >> ${light ? CASTER_WAY_VIEW_LAMP_SHIFT : 0}u) & 3u, ` +
  `(weedW.x & 0x80000000u) != 0u && (weedW.y & ${wayBit(CASTER_WAY_FRAME)}) == 0u)`;

/**
 * N-492: the caster's foot length in its frames' px (ShadowCaster.footLength), from its record's third word
 * (CASTER_WAY_FOOT_SHIFT) where it has no frame of its own; 0 otherwise. A piece cast's standing card lays the bottom
 * this many px (times the layer's y scale) on the floor where they are drawn and stands the rest above them.
 */
export const CAST_FOOT_GLSL =
  `float((weedW.x & 0x80000000u) != 0u && (weedW.y & ${wayBit(CASTER_WAY_FRAME)}) == 0u ` +
  `? (weedW.z >> ${CASTER_WAY_FOOT_SHIFT}u) & 15u : 0u)`;
export const CAST_FOOT_WGSL =
  `f32(select(0u, (weedW.z >> ${CASTER_WAY_FOOT_SHIFT}u) & 15u, ` +
  `(weedW.x & 0x80000000u) != 0u && (weedW.y & ${wayBit(CASTER_WAY_FRAME)}) == 0u))`;

/**
 * FC-3: a lamp row's ray (the lamps' map: lampShadowMap.js declares uLampTiles, whose texel is the lamp's floor point),
 * from the lamp to the caster's foot on the floor; the sun's is -uSunK.xy (the shadow's way per px of height).
 */
const LAMP_RAY_GLSL =
  'vec2(aInstXY.x, aInstXY.y * uGroundInvScaleY) - texelFetch(uLampTiles, ivec2(max(int(aInstLight.z + 0.5) - 1, 0), 0), 0).xy';
const LAMP_RAY_WGSL =
  'vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY) - ' +
  'textureLoad(uLampTiles, vec2<i32>(max(i32(aInstLight.z + 0.5) - 1, 0), 0), 0).xy';

/**
 * DX-GPUANIM phase 6 step 7: the keyed caster rows' piece branch. Pixi writes a piece root's caster row as a row a layer
 * (keyedCasterRows.js), layer j's frame word PIECE_CAST_LAYER0 + j (gpuQueueLayout.js: its bit 30); with a
 * root's statics such a row casts layer j (pieceReadGlsl) standing on its clip's ground, the root's position (the row's
 * x, y). The maps' cards take each point of it from weedPiecePoint (its offset from that ground, screen px, y down; no
 * pose: a sprite's shadow takes none either) and cast it as the whole character's card would carry it (the sun's here,
 * the lamps' in lampShadowMap.js). A root's statics with any other frame word, or an invisible layer, cast nothing.
 */
const PIECE_CAST_GLSL =
  pieceReadGlsl(true) +
  CAST_CLIP_GLSL +
  'bool weedPiece; // this row casts a piece root\'s layer (DX-GPUANIM phase 6 step 7)\n' +
  'vec2 weedPieceSeam; // N-486: its seam\'s point from the ground, turned with the root (PIECE_GROUND_GLSL)\n' +
  'vec2 weedPieceTip; // N-515: the turn its grounded points tip by: the layer\'s, or a tilted step\'s root\'s (PIECE_GROUND_GLSL)\n' +
  '// ray: the light\'s ray on the floor at the caster, view the caster\'s for this light (DX-LPCFACING FC-3: weedCastClip).\n' +
  'void weedPieceCast(uvec4 s0, uvec4 s1, uint code, vec2 ray, uint view) {\n' +
  '  aInstScale = vec2(0.0);\n' +
  '  aInstTexId = -1.0;\n' +
  `  if ((code & ${wayBit(PIECE_CAST_LAYER0)}) == 0u) return;\n` +
  '  uvec4 wpS1 = s1;\n' +
  `  wpS1.z = (s1.z & 0x8000ffffu) | (weedCastClip((s1.z >> 16u) & 0x7fffu, ray, uintBitsToFloat(s0.x) < 0.0, view, s1) << 16u);\n` +
  `  if (!weedPieceRead(s0, wpS1, code - ${wayBit(PIECE_CAST_LAYER0)}) || weedPieceA8 == 0u) return;\n` +
  '  // The root\'s turn, which its caster row carries where a sprite\'s has its shadow offsets (gpuPack.c casters_keyed_scan).\n' +
  '  vec2 wpR = aInstShadow.yz;\n' +
  '  vec2 wpOff = weedPieceOff;\n' +
  '  vec2 wpCs = weedPieceRot;\n' +
  '  weedPieceOff = vec2(wpR.x * wpOff.x - wpR.y * wpOff.y, wpR.y * wpOff.x + wpR.x * wpOff.y);\n' +
  '  weedPieceRot = vec2(wpR.x * wpCs.x - wpR.y * wpCs.y, wpR.y * wpCs.x + wpR.x * wpCs.y);\n' +
  '  weedPieceSeam = vec2(wpR.x * weedPieceSeamX - wpR.y * weedPieceSeamY, wpR.y * weedPieceSeamX + wpR.x * weedPieceSeamY);\n' +
  '  weedPieceTip = weedPieceTilted ? wpR : weedPieceRot;\n' +
  '  weedPiece = true;\n' +
  '  aInstScale = weedPieceScale;\n' +
  '  aInstAnchor = weedPieceAnchor;\n' +
  '  aInstTexId = weedPieceTex;\n' +
  '}\n' +
  PIECE_POINT_GLSL;

/**
 * DX-GPUANIM phase 6 step 7: the sun's card of a piece root's layer (PIECE_CAST_GLSL), before the card's world point is
 * taken: each point lands as the whole character's card carries it, its x across the sun and its height above the
 * ground (screen px times the caster's height over heightScaleY) along the ray, whatever the layer's turn. N-489: a
 * grounded layer's point lands from where it is over the floor (weedPieceGroundPoint), its width's share across the sun,
 * lifted by its height along the ray. N-487: ShadowCaster.baseRadius (castBaseRadius, from the caster's record) stands
 * the card where a sprite's stands, on the edge towards the sun of a round base about where the feet stand (the root's
 * ground point, or the frame's floor row: a grounded layer by how much it stands, weedPieceBaseShare).
 */
const PIECE_SUN_GLSL =
  '    if (weedPiece && weedPieceGrounded) {\n' +
  '      // N-489: from over the floor along the sun\'s ray (spriteIndexed.js PIECE_GROUND_GLSL).\n' +
  '      vec4 wpG = weedPieceGroundPoint(aQuad, aInstTrim, aInstSize, weedPieceStandShare(aInstTrim, aInstSize), uSunPerp.xy);\n' +
  '      sunZ = wpG.z * height / uSunK.w;\n' +
  '      vec2 wpLand = vec2(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uGroundInvScaleY) + wpG.w * uSunPerp.xy - sunZ * uSunK.xy;\n' +
  '      wpLand += toSun * (castBaseRadius * weedPieceBaseShare());\n' +
  '      world = vec2(wpLand.x, wpLand.y / uGroundInvScaleY);\n' +
  '    } else if (weedPiece) {\n' +
  '      // DX-GPUANIM phase 6 step 7: a piece root\'s layer stands on its clip\'s ground (spriteIndexed.js PIECE_SUN_GLSL).\n' +
  `      float wpF = ${CAST_FOOT_GLSL} * abs(weedPieceScale.y);\n` +
  '      vec2 wpPt = weedPiecePoint(aQuad, aInstTrim, aInstSize);\n' +
  '      float wpH = max(-wpPt.y, 0.0);\n' +
  '      vec2 wpFoot = vec2(aInstXY.x, (aInstXY.y - min(wpH, wpF)) * uGroundInvScaleY) + toSun * castBaseRadius;\n' +
  '      sunZ = max(wpH - wpF, 0.0) * height / uSunK.w;\n' +
  '      vec2 wpLand = wpFoot + wpPt.x * uSunPerp.xy - sunZ * uSunK.xy;\n' +
  '      world = vec2(wpLand.x, wpLand.y / uGroundInvScaleY);\n' +
  '    }\n';

/** pieceReadGlsl in WGSL: the layer's terms come back in a WeedPieceTerms (`ok` false: no layer). */
const pieceReadWgsl = (ground) =>
  'struct WeedPieceTerms {\n' +
  '  ok: bool,\n  off: vec2<f32>,\n  rot: vec2<f32>,\n  scale: vec2<f32>,\n  anchor: vec2<f32>,\n  tex: f32,\n  a8: u32,\n' +
  '  // N-656: how many layers the step has (PIECE_PAINTER_WGSL).\n  layers: u32,\n' +
  (ground ? '  grounded: bool,\n  tilted: bool,\n  tiltK: f32,\n  seamX: f32,\n  seamY: f32,\n  slab: f32,\n' : '') +
  '}\n' +
  '// The step clip `clip` shows now for a root of statics word s1 (spriteIndexed.js pieceReadGlsl\'s weedPieceStep).\n' +
  'fn weedPieceStep(s1: vec4<u32>, clip: u32) -> vec2<u32> {\n' +
  '  let wpHead = uAnimClips[0];\n' +
  '  if (clip >= wpHead.w) { return vec2<u32>(0u); }\n' +
  '  let wpAt = wpHead.z + clip * 3u;\n' +
  '  let wpTiming = uAnimClips[wpAt];\n' +
  '  let wpSteps = uAnimClips[wpAt + 1u];\n' +
  '  if (wpSteps.y == 0u) { return vec2<u32>(0u); }\n' +
  '  let wpRate = unpack2x16float(s1.z & 0xffffu).x;\n' +
  '  let wpStart = s1.x & 0x3fffffffu;\n' +
  '  var wpUnits = wpStart;\n' +
  '  if (wpRate > 0.0) {\n' +
  '    let wpRan = (wpHead.x - wpStart) & 0x3fffffffu;\n' +
  '    let u = f32(select(wpRan, 0u, wpRan > 0x3ffeffffu)) * wpRate; // CLOCK_AHEAD_MS\n' +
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
  '  return select(wpPair.zw, wpPair.xy, (wpStep & 1u) == 0u);\n' +
  '}\n' +
  '// DX-GPUANIM phase 6: layer j of a piece root\'s clip in the root\'s own space (spriteIndexed.js pieceReadGlsl).\n' +
  'fn weedPieceRead(s0: vec4<u32>, s1: vec4<u32>, j: u32) -> WeedPieceTerms {\n' +
  '  var wp: WeedPieceTerms;\n' +
  '  let wpHead = uAnimClips[0];\n' +
  '  let wpClip = (s1.z >> 16u) & 0x7fffu;\n' +
  '  if (wpClip >= wpHead.w) { return wp; }\n' +
  '  let wpAt = wpHead.z + wpClip * 3u;\n' +
  '  let wpLayers = weedPieceStep(s1, wpClip);\n' +
  `  wp.layers = wpLayers.y & ${PIECE_STEP_LAYERS}u;\n` +
  '  if (j >= wp.layers) { return wp; }\n' +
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
  `    let wpForm = (wpLayer.x >> ${PIECE_LAYER_FORM_SHIFT}u) & 7u;\n` +
  '    let wpC0 = select(1.0, -1.0, (wpForm & 2u) != 0u);\n' +
  '    let wpC1 = select(1.0, -1.0, (wpForm & 4u) != 0u);\n' +
  '    wpA = select(vec4<f32>(wpC0, 0.0, 0.0, wpC1), vec4<f32>(0.0, wpC1, wpC0, 0.0), (wpForm & 1u) != 0u);\n' +
  '    wpP = vec2<f32>(f32(bitcast<i32>(wpLayer.y << 16u) >> 16u), f32(bitcast<i32>(wpLayer.y) >> 16u)) * 0.0625;\n' +
  `    wpAlpha = f32((wpLayer.x >> ${PIECE_LAYER_ALPHA_SHIFT}u) & 0xffu) / 255.0;\n` +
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
  `  wp.tex = f32(wpLayer.x & ${PIECE_LAYER_TEXTURE}u);\n` +
  '  wp.a8 = min(u32(f32(s1.y >> 24u) * wpAlpha + 0.5), 255u);\n' +
  (ground
    ? `  let wpGround = wpLayers.y >> ${PIECE_GROUND_SHIFT}u;\n` +
      `  let wpTurned = (wpLayers.y & ${PIECE_STEP_TURNED_POSE}u) != 0u;\n` +
      '  wp.grounded = wpGround != 0u;\n' +
      '  wp.tilted = wp.grounded && !wpTurned;\n' +
      `  wp.tiltK = select(1.0, f32(wpGround - 1u) / ${PIECE_TILT_STEPS}.0, wp.tilted);\n` +
      '  wp.seamX = select(0.0, wp.off.x, wpTurned);\n' +
      `  wp.seamY = (select(0.0, f32(i32(wpGround) - ${PIECE_GROUND_ZERO}) * ${PIECE_GROUND_UNIT}, wpTurned) - wpPivot.y) * wpS.y;\n` +
      `  wp.slab = max(${PIECE_GROUND_SLAB_ROWS} * abs(wpS.y), 1e-3);\n`
    : '') +
  '  return wp;\n' +
  '}\n';

/**
 * pieceGlsl in WGSL: the layer's terms come back in a WeedPiece (the inputs are lets there). N-533: with `foot`, also the
 * terms PIECE_FOOT_WGSL stands its points on (the root's place is the caller's aInstXY before the layer moves it).
 * @param {boolean} foot
 */
const pieceWgsl = (foot) =>
  pieceReadWgsl(foot) +
  'struct WeedPiece {\n' +
  '  xy: vec2<f32>,\n  rot: vec2<f32>,\n  scale: vec2<f32>,\n  anchor: vec2<f32>,\n  tex: f32,\n  tint: u32,\n  layers: u32,\n' +
  (foot ? '  // N-533: PIECE_FOOT_GLSL\'s weedFootSeam, weedFootTip and weedFootK.\n  footSeam: vec2<f32>,\n  footTip: vec2<f32>,\n  footK: f32,\n' : '') +
  '}\n' +
  '// DX-GPUANIM phase 6: a piece root\'s layer j (spriteIndexed.js PIECE_GLSL says how).\n' +
  'fn weedPieceLayer(s0: vec4<u32>, s1: vec4<u32>, j: u32, xy: vec2<f32>, rot: vec2<f32>) -> WeedPiece {\n' +
  `  var wp = WeedPiece(xy, rot, vec2<f32>(0.0), vec2<f32>(0.0), -1.0, s1.y, 0u${foot ? ', vec2<f32>(0.0), vec2<f32>(1.0, 0.0), 1.0' : ''});\n` +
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
  '  wp.layers = t.layers;\n' +
  (foot
    ? '  wp.footSeam = select(vec2<f32>(0.0), vec2<f32>(rot.x * t.seamX - rot.y * t.seamY, rot.y * t.seamX + rot.x * t.seamY), t.grounded);\n' +
      '  wp.footTip = select(vec2<f32>(1.0, 0.0), select(wp.rot, rot, t.tilted), t.grounded);\n' +
      '  wp.footK = t.tiltK;\n'
    : '') +
  '  return wp;\n' +
  '}\n' +
  (foot
    ? '// N-533: PIECE_FOOT_GLSL\'s weedPieceFootY: the foot under the point at `world` of a layer whose root stands at `root`.\n' +
      'fn weedPieceFootY(world: vec2<f32>, root: vec2<f32>, seam: vec2<f32>, t: vec2<f32>, k: f32) -> f32 {\n' +
      '  let d = world - root - seam;\n' +
      '  return world.y + k * (t.y * d.x - t.x * d.y) * t.x;\n' +
      '}\n'
    : '');

/** The cast terms of a layer in WGSL (`on` false: nothing casts): PIECE_CAST_WGSL's. */
const WEED_CAST_WGSL =
  'struct WeedCast {\n' +
  '  on: bool,\n  off: vec2<f32>,\n  rot: vec2<f32>,\n  scale: vec2<f32>,\n  anchor: vec2<f32>,\n  tex: f32,\n' +
  '  // N-486: it is grounded, and its seam\'s point from the ground, turned (PIECE_GROUND_GLSL); N-489: its slab; N-515:\n' +
  '  // tilted or not, its tilt\'s cosine, and the turn its points tip by (the layer\'s, a tilted step\'s root\'s).\n' +
  '  grounded: bool,\n  seam: vec2<f32>,\n  slab: f32,\n  tilted: bool,\n  tiltK: f32,\n  tip: vec2<f32>,\n' +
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
  '}\n' +
  PIECE_GROUND_WGSL;

/** PIECE_CAST_GLSL in WGSL: the layer's terms in a WeedCast (`on` false: nothing casts), its points by weedPiecePoint. */
const PIECE_CAST_WGSL =
  pieceReadWgsl(true) +
  CAST_CLIP_WGSL +
  WEED_CAST_WGSL +
  '// DX-GPUANIM phase 6 step 7: a keyed caster row of a piece root\'s statics (spriteIndexed.js PIECE_CAST_GLSL); ray the\n' +
  '// light\'s on the floor at the caster, view the caster\'s for this light (DX-LPCFACING FC-3: weedCastClip).\n' +
  'fn weedPieceCast(s0: vec4<u32>, s1: vec4<u32>, code: u32, r: vec2<f32>, ray: vec2<f32>, view: u32) -> WeedCast {\n' +
  '  let none = WeedCast(false, vec2<f32>(0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0), vec2<f32>(0.0), -1.0, false, vec2<f32>(0.0), 0.0, false, 1.0, vec2<f32>(1.0, 0.0));\n' +
  `  if ((code & ${wayBit(PIECE_CAST_LAYER0)}) == 0u) { return none; }\n` +
  '  let clip = weedCastClip((s1.z >> 16u) & 0x7fffu, ray, bitcast<f32>(s0.x) < 0.0, view, s1);\n' +
  '  let wpS1 = vec4<u32>(s1.x, s1.y, (s1.z & 0x8000ffffu) | (clip << 16u), s1.w);\n' +
  `  let t = weedPieceRead(s0, wpS1, code - ${wayBit(PIECE_CAST_LAYER0)});\n` +
  '  if (!t.ok || t.a8 == 0u) { return none; }\n' +
  '  // r: the root\'s turn, from its caster row (PIECE_CAST_GLSL says where).\n' +
  '  let off = vec2<f32>(r.x * t.off.x - r.y * t.off.y, r.y * t.off.x + r.x * t.off.y);\n' +
  '  let rot = vec2<f32>(r.x * t.rot.x - r.y * t.rot.y, r.y * t.rot.x + r.x * t.rot.y);\n' +
  '  let seam = vec2<f32>(r.x * t.seamX - r.y * t.seamY, r.y * t.seamX + r.x * t.seamY);\n' +
  '  return WeedCast(true, off, rot, t.scale, t.anchor, t.tex, t.grounded, seam, t.slab, t.tilted, t.tiltK, select(rot, r, t.tilted));\n' +
  '}\n' +
  PIECE_POINT_WGSL;

/** PIECE_SUN_GLSL in WGSL. */
const PIECE_SUN_WGSL =
  '    if (weedCast.on && weedCast.grounded) {\n' +
  '      // N-489: from over the floor along the sun\'s ray (PIECE_SUN_GLSL says how).\n' +
  '      let wpG = weedPieceGroundPoint(weedCast, aQuad, aInstTrim, aInstSize, weedPieceStandShare(weedCast, aInstTrim, aInstSize),\n' +
  '        uniforms.uSunPerp.xy);\n' +
  '      sunZ = wpG.z * height / uniforms.uSunK.w;\n' +
  '      let wpLand = vec2<f32>(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uniforms.uGroundInvScaleY) + wpG.w * uniforms.uSunPerp.xy -\n' +
  '        sunZ * uniforms.uSunK.xy + toSun * (castBaseRadius * weedPieceBaseShare(weedCast));\n' +
  '      world = vec2<f32>(wpLand.x, wpLand.y / uniforms.uGroundInvScaleY);\n' +
  '    } else if (weedCast.on) {\n' +
  '      // DX-GPUANIM phase 6 step 7: a piece root\'s layer stands on its clip\'s ground (spriteIndexed.js PIECE_SUN_GLSL).\n' +
  `      let wpF = ${CAST_FOOT_WGSL} * abs(weedCast.scale.y);\n` +
  '      let wpPt = weedPiecePoint(weedCast, aQuad, aInstTrim, aInstSize);\n' +
  '      let wpH = max(-wpPt.y, 0.0);\n' +
  '      let wpFoot = vec2<f32>(aInstXY.x, (aInstXY.y - min(wpH, wpF)) * uniforms.uGroundInvScaleY) + toSun * castBaseRadius;\n' +
  '      sunZ = max(wpH - wpF, 0.0) * height / uniforms.uSunK.w;\n' +
  '      let wpLand = wpFoot + wpPt.x * uniforms.uSunPerp.xy - sunZ * uniforms.uSunK.xy;\n' +
  '      world = vec2<f32>(wpLand.x, wpLand.y / uniforms.uGroundInvScaleY);\n' +
  '    }\n';

/**
 * DX-WORLD3D 1b: the sprite programs' clip line (instancedSprite.vert.glsl, instancedSprite.wgsl), which a by-row program
 * raises by its row's lift (the fifth pose block: z times the camera's heightScaleY, gpuPack.c keyed_pose_diff). Only the
 * drawn place moves: `world` (vWorld, the tiling, the pixel depth's floor) and aInstXY (the foot the sort, the depth and
 * the G-buffer's heights start from) stay the floor's. A lift of 0 leaves every clip word as it was (y - 0 is y).
 */
const CLIP_GLSL = '  vec3 clip = mvp * vec3(world, 1.0);\n';
const CLIP_WGSL = '  let clip = mvp * vec3<f32>(world, 1.0);\n';

/**
 * N-532: what a px of z lifts a row by where the camera shows no height (heightScaleY 0: seen straight down, or from the
 * side). Too little to move a vertex (2^-40 px), and the G-buffer's programs still read the row's z from it.
 */
export const FLAT_POSE_LIFT = 2 ** -40;

/** DX-WORLD3D 1b: CLIP_GLSL raised by the lift of the row weedPr (after spriteIndexedVertex's pose fetch). */
function liftedClipGlsl(source, poseBlock, what) {
  let out = replaceOnce(source, CLIP_GLSL,
    '  vec3 clip = mvp * vec3(world.x, world.y - weedLift, 1.0);\n', what);
  // DX-WORLD3D 1c: a G-buffer program's heights rise by the row's z, its lift over heightScaleY (faceMap.js vRenderLift),
  // or over FLAT_POSE_LIFT where that is 0.
  if (out.includes(GBUF_LIFT_GLSL)) {
    out = replaceOnce(out, GBUF_LIFT_GLSL,
      `  vRenderLift = vec2(0.0, weedLift / max(uFaceSpace.x, ${FLAT_POSE_LIFT}));\n`, what);
  }
  return out;
}

/**
 * DX-WORLD3D 1b: CLIP_WGSL raised by the lift of the row weedPr, for the by-row WGSL programs (spriteRowsWgsl, the
 * opaque pass's opaqueSlotsVertexWgsl), which read uPoses.
 * @param {string} source
 * @param {number} block the floats of a pose block
 * @param {string} what
 * @returns {string}
 */
export function liftedClipWgsl(source, block, what) {
  let out = replaceOnce(source, CLIP_WGSL,
    '  let clip = mvp * vec3<f32>(world.x, world.y - weedLift, 1.0);\n', what);
  // DX-WORLD3D 1c: a G-buffer program's heights rise by the row's z (liftedClipGlsl).
  if (out.includes(GBUF_LIFT_WGSL)) {
    out = replaceOnce(out, GBUF_LIFT_WGSL,
      `  out.vRenderLift = vec2<f32>(0.0, weedLift / max(uniforms.uFaceSpace.x, ${FLAT_POSE_LIFT}));\n`, what);
  }
  return out;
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
 * carried went, as no batch draws with a depth test), per instance. E-191: `shadow` rewrites instancedSpriteShadow.vert.glsl for the sun's pass instead: no light
 * of its own (the pass's uLight decides), and the tint read nowhere but the line that keeps the attributes compiled in.
 * E-191 step 2: `casterRows` (with `shadow`) for keyed caster rows, which carry no rotation (a shadow's angle is the
 * sun's or the light's): aInstRotCS a constant; `light` keeps the row's own light attribute (a stamp row's).
 * E-201: `poseBlock` (the floats of a pose block, poseBlockFloats) draws a keyed frame by queue row: the pose
 * attributes become globals filled from `uPoses` (the queue's pose columns, four blocks) by `aInstRow`. DX-GPUANIM phase
 * 6: `aInstRow` is a u32, the row and the instance's layer (ROW_LAYER_SHIFT), and a statics row of a piece root draws
 * that layer of its clip (pieceGlsl) in the colour forms (not `shadow`). N-533: a G-buffer program's (its source has
 * faceMapVertex's PIECE_FOOT_MARK) stands each layer on its character's feet (PIECE_FOOT_GLSL).
 * @param {string} source instancedSprite.vert.glsl (instancedSpriteShadow.vert.glsl with `shadow`)
 * @param {{ shadow?: boolean, casterRows?: boolean, light?: boolean, poseBlock?: number }} [opts]
 * @returns {string}
 */
export function spriteIndexedVertex(source, { shadow = false, casterRows = false, light = false, poseBlock = 0 } = {}) {
  let out = source;
  const byRow = poseBlock > 0;
  const pieces = byRow && !shadow;
  const pieceFoot = pieces && out.includes(PIECE_FOOT_MARK);
  if (pieceFoot) {
    out = replaceOnce(out, PIECE_FOOT_MARK, '  if (weedPieceRow) vFootY = weedPieceFootY(world);\n', 'the face map vertex shader');
  }
  // N-534, N-656: a G-buffer program's depth came before the pieces (pieceRootDepthGlsl).
  if (pieces) out = layersOnRootGlsl(out);
  // DX-GPUDECO: and before the attached decorations' feet (decoFootOnParentGlsl).
  if (byRow) out = decoFootOnParentGlsl(out);
  if (byRow) {
    // DX-WORLD3D 1b: drawn raised by the row's lift (a caster row's shadow programs pass no poseBlock: their cards take
    // z in their own rows).
    out = liftedClipGlsl(out, poseBlock, 'the sprite vertex shader');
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
      pieces ? 'uint tintBits = weedTintBits;' : byRow ? 'uint tintBits = weedDecoTint(weedS1.y, weedDecoFade);' : 'uint tintBits = weedS1.y;',
      'the sprite vertex shader');
  } else if (!light) {
    out = replaceOnce(out, 'in vec4 aInstLight;', 'const vec4 aInstLight = vec4(0.0);', 'the sprite shadow vertex shader');
  }
  if (shadow && casterRows) {
    out = replaceOnce(out, 'in vec2 aInstRotCS;', 'const vec2 aInstRotCS = vec2(1.0, 0.0);', 'the sprite shadow vertex shader');
  }
  // DX-SHADOW3D (plan §17.2): a caster row's fourth float, the frame a light sees (B3: a u32 word, gpuQueueLayout.js
  // KEYED_FRAME_ID: the id + 1, mirrored, N-297's turn code; 0 the sprite's own; pre-render writes it for a
  // DirectionalSprite). DX-GPUANIM phase 6 step 7: or a piece root's layer
  // (PIECE_CAST_GLSL), which stands on its clip's ground: the frame's own base is not its foot, and the sun's card takes
  // its points from that ground (PIECE_SUN_GLSL, after the card's world point, before the caster's z lifts sunZ and world).
  const frame = shadow && casterRows;
  if (frame) {
    out = replaceOnce(out, '  // weed:afterAnchor\n', '  if (weedPiece) aInstBase = vec2(0.0);\n  // weed:afterAnchor\n', 'the sprite shadow vertex shader');
    out = replaceOnce(out, '    // weed:sunPiece\n', `${PIECE_SUN_GLSL}    // weed:sunPiece\n`, 'the sprite shadow vertex shader');
  }
  const main = 'void main() {\n';
  const at = out.indexOf(main);
  if (at < 0 || out.indexOf(main, at + 1) >= 0) throw new Error('WeedJS: the sprite vertex shader needs one "void main() {"');
  return (
    out.slice(0, at) +
    "in float aInstSlot; // this instance's statics row (E-162; E-186: no depth, nothing draws with a depth test)\n" +
    (frame ? "in uint aInstFrame; // the frame word this light sees (gpuQueueLayout.js KEYED_FRAME_ID); 0: the sprite's own\n" : '') +
    (shadow ? 'float weedTurnCode; // N-297: the frame\'s turn from the sun\'s view, its word\'s code (0: none)\n' : '') +
    "uniform highp usampler2D uStatics; // the statics in the queue's row order, three texels a row\n\n" +
    (frame ? "uniform highp usampler2D uCasterWays; // DX-ONEPATH item 4: the casters' own ways by key (casterWays.js)\n\n" : '') +
    ANIM_TEX_GLSL +
    (byRow
      ? "in uint aInstRow; // E-201: this instance's queue row, whose pose uPoses holds (DX-GPUANIM phase 6: | its layer << 24)\n" +
        "uniform highp usampler2D uPoses; // the queue's pose columns and the lift, POSE_BLOCKS blocks, a float's bits a channel\n" +
        `float weedPose(int i) {\n  uvec4 t = texelFetch(uPoses, ivec2((i >> 2) & ${POSE_TEX_TEXELS - 1}, i >> ${POSE_ROW_SHIFT}), 0);\n  return uintBitsToFloat(t[i & 3]);\n}\n\n`
      : '') +
    (byRow ? DECO_POSE_GLSL : '') +
    (pieces ? pieceGlsl(pieceFoot) : '') +
    (frame ? PIECE_CAST_GLSL : '') +
    main +
    (byRow
      // E-203: a decoration row (DECO_ROW_MARK) stands where the copy says, at its sway, without a lift. DX-GPUDECO: an
      // attached one with its parent's lift, its parent's scale (weedDecoScale, which multiplies its own) and the foot
      // its depth counts from (weedDecoFootY where weedDecoOnParent).
      ? '  int weedPr = int(aInstRow & 0xffffffu);\n  float weedLift = 0.0;\n  float weedDecoFade = 1.0;\n' +
        `  vec2 weedDecoScale = vec2(1.0);\n  float weedDecoFootY = 0.0;\n${DECO_ON_PARENT_DECL_GLSL}` +
        '  if ((aInstRow >> 24u) == 255u) {\n' +
        (shadow && casterRows
          ? '    vec2 weedDr;\n    weedDecoPose(uint(weedPr), aInstXY, weedDr, weedDecoFade, weedLift, weedDecoFootY, weedDecoScale, weedDecoOnParent, weedDecoRun);\n'
          : '    weedDecoPose(uint(weedPr), aInstXY, aInstRotCS, weedDecoFade, weedLift, weedDecoFootY, weedDecoScale, weedDecoOnParent, weedDecoRun);\n') +
        `  } else {\n    aInstXY = vec2(weedPose(weedPr), weedPose(weedPr + ${poseBlock}));\n` +
        (shadow && casterRows ? '' : `    aInstRotCS = vec2(weedPose(weedPr + ${2 * poseBlock}), weedPose(weedPr + ${3 * poseBlock}));\n`) +
        `    weedLift = weedPose(weedPr + ${4 * poseBlock});\n  }\n`
      : '') +
    '  aInstDepth = 0.0;\n' +
    // E-395: a keyed caster row's tint float holds its entity (its key), as a full row's does: the shadow maps keep it
    // (casterEntityId), and a shadow's colour does not read it.
    (shadow ? (casterRows ? '  aInstTintBits = aInstSlot;\n' : '  aInstTintBits = 0.0;\n') + '  weedTurnCode = 0.0;\n' : '') +
    '  int weedRow = int(aInstSlot + 0.5);\n' +
    `  ivec2 weedTexel = ivec2((weedRow & ${STATICS_TEX_ROW - 1}) * ${STATICS_TEXELS_PER_ROW}, weedRow >> ${STATICS_TEX_ROW_SHIFT});\n` +
    '  uvec4 weedS0 = texelFetch(uStatics, weedTexel, 0);\n' +
    '  uvec4 weedS1 = texelFetch(uStatics, weedTexel + ivec2(1, 0), 0);\n' +
    '  uvec4 weedS2 = texelFetch(uStatics, weedTexel + ivec2(2, 0), 0);\n' +
    (byRow ? '  aInstScale = uintBitsToFloat(weedS0.xy) * weedDecoScale;\n' : '  aInstScale = uintBitsToFloat(weedS0.xy);\n') +
    '  aInstAnchor = uintBitsToFloat(weedS0.zw);\n' +
    '  aInstTexId = weedAnimTex(weedS1);\n' +
    '  aInstTileInv = uintBitsToFloat(uvec2(weedS1.w, weedS2.x));\n' +
    '  aInstTileOff = uintBitsToFloat(weedS2.yz);\n' +
    // DX-GPUDECO: a face under a parent flipped in x looks the other way (its east and west swap).
    (byRow ? '  if (weedDecoScale.x < 0.0) aInstTileOff.x = weedDecoFaceMirror(aInstTileOff.x);\n' : '') +
    (frame
      ? CASTER_WAY_GLSL +
        // A piece's cast code (bit 30) is no frame: a sprite's statics with one draw nothing.
        '  if (aInstFrame != 0u && !weedOwn) {\n' +
        `    aInstTexId = (aInstFrame & ${wayBit(PIECE_CAST_LAYER0)}) != 0u ? -1.0 : float(aInstFrame & ${KEYED_FRAME_ID}u) - 1.0;\n` +
        `    aInstScale.x = (aInstFrame & ${wayBit(KEYED_FRAME_MIRROR)}) != 0u ? -abs(aInstScale.x) : abs(aInstScale.x);\n` +
        `    weedTurnCode = float((aInstFrame >> ${KEYED_FRAME_TURN_SHIFT}u) & ${KEYED_FRAME_TURN}u);\n` +
        '  }\n' +
        '  weedPiece = false;\n' +
        `  if ((weedS1.x & 0x80000000u) != 0u) weedPieceCast(weedS0, weedS1, aInstFrame, ${light ? LAMP_RAY_GLSL : '-uSunK.xy'}, ${castViewGlsl(light)});\n`
      : '') +
    (pieces
      ? '  weedTintBits = weedDecoTint(weedS1.y, weedDecoFade);\n' +
        '  weedPieceRow = false;\n' +
        '  weedPieceLayerIndex = 0u;\n' +
        '  weedPieceLayerCount = 0u;\n' +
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
    out = replaceOnce(out, '    // weed:sunPiece\n', `${PIECE_SUN_WGSL}    // weed:sunPiece\n`, 'the sprite shadow WGSL');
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
      // DX-SHADOW3D (plan §17.2): the row's fourth float, the frame a light sees (B3: a u32 word), takes the rotation's
      // free location.
      out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '  @location(4) aInstFrame: u32,\n', 'the sprite shadow WGSL');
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
        // The frame a light sees, when the row carries one and the caster casts none of its own: its texture (none for
        // a piece's cast code), mirrored by its word's bit, and N-297's turn code.
        '  var weedTurnCode = 0.0;\n' +
        '  if (aInstFrame != 0u && !weedOwn) {\n' +
        `    aInstScale.x = select(abs(weedScale.x), -abs(weedScale.x), (aInstFrame & ${wayBit(KEYED_FRAME_MIRROR)}) != 0u);\n` +
        `    aInstTexId = select(f32(aInstFrame & ${KEYED_FRAME_ID}u) - 1.0, -1.0, (aInstFrame & ${wayBit(PIECE_CAST_LAYER0)}) != 0u);\n` +
        `    weedTurnCode = f32((aInstFrame >> ${KEYED_FRAME_TURN_SHIFT}u) & ${KEYED_FRAME_TURN}u);\n` +
        '  }\n'
      : '  let aInstScale = bitcast<vec2<f32>>(weedS0.xy);\n' +
        '  let aInstAnchor = bitcast<vec2<f32>>(weedS0.zw);\n' +
        '  let aInstDepth = 0.0;\n' +
        '  let aInstTexId = weedAnimTex(weedS1);\n' +
        '  let aInstTileInv = bitcast<vec2<f32>>(vec2<u32>(weedS1.w, weedS2.x));\n' +
        '  let aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n' +
        (shadow ? '  let weedTurnCode = 0.0;\n' : '')) +
    (frame
      ? '  // DX-GPUANIM phase 6 step 7: a piece root\'s layer, or nothing for a root\'s statics with another frame float.\n' +
        '  var weedCast: WeedCast;\n' +
        '  if ((weedS1.x & 0x80000000u) != 0u) {\n' +
        `    weedCast = weedPieceCast(weedS0, weedS1, aInstFrame, aInstShadow.yz, ${light ? LAMP_RAY_WGSL : '-uniforms.uSunK.xy'}, ${castViewWgsl(light)});\n` +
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

/**
 * E-203: a by-row WGSL program's pose (aInstXY, aInstRotCS as `decl`s), lift (weedLift) and zoom fade (weedDecoFade)
 * from the row word `word` (weedPr its low 24 bits, declared before): a queue row's from uPoses, a decoration row's
 * (DECO_ROW_MARK) from the copy (decorationGpuSway.js weedDecoPose). DX-GPUDECO: an attached decoration's lift is its
 * parent's, and weedDecoScale (its parent's scale, 1, 1 for any other row), weedDecoFootY and weedDecoOnParent go to the
 * statics' reads (decoRowWgsl).
 * @param {number} block
 * @param {string} word
 * @param {string} decl
 * @returns {string}
 */
export function weedRowPoseWgsl(block, word, decl) {
  return `  ${decl} aInstXY = vec2<f32>(0.0);\n  ${decl} aInstRotCS = vec2<f32>(1.0, 0.0);\n` +
    '  var weedLift = 0.0;\n  var weedDecoFade = 1.0;\n' +
    '  var weedDecoScale = vec2<f32>(1.0);\n  var weedDecoFootY = 0.0;\n  var weedDecoOnParent = false;\n  var weedDecoRun = 0u;\n' +
    `  if ((${word} >> 24u) == 255u) {\n` +
    '    let weedDp = weedDecoPose(weedPr);\n    aInstXY = weedDp.xy;\n    aInstRotCS = weedDp.rot;\n    weedDecoFade = weedDp.fade;\n' +
    '    weedLift = weedDp.lift;\n    weedDecoScale = weedDp.scale;\n    weedDecoFootY = weedDp.foot;\n    weedDecoOnParent = weedDp.onParent;\n    weedDecoRun = weedDp.run;\n' +
    `  } else {\n    aInstXY = vec2<f32>(uPoses[weedPr], uPoses[weedPr + ${block}u]);\n` +
    `    aInstRotCS = vec2<f32>(uPoses[weedPr + ${2 * block}u], uPoses[weedPr + ${3 * block}u]);\n` +
    `    weedLift = uPoses[weedPr + ${4 * block}u];\n  }\n`;
}

/** The statics' scale and tile offsets as spriteIndexedWgsl reads them, which decoRowWgsl edits. */
const SCALE_READ_WGSL = '  let aInstScale = bitcast<vec2<f32>>(weedS0.xy);\n';
const TILE_OFF_READ_WGSL = '  let aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n';
const DECO_TILE_OFF_READ_WGSL = '  var aInstTileOff = bitcast<vec2<f32>>(weedS2.yz);\n' +
  '  // DX-GPUDECO: a face under a parent flipped in x looks the other way (its east and west swap).\n' +
  '  if (weedDecoScale.x < 0.0) { aInstTileOff.x = weedDecoFaceMirror(aInstTileOff.x); }\n';

/**
 * DX-GPUDECO: an indexed sprite WGSL whose pose comes from weedRowPoseWgsl (spriteRowsWgsl's, the opaque pass's
 * opaqueSlotsVertexWgsl): the statics' scale times weedDecoScale (an attached decoration's parent's scale and flip reach
 * its corner), a face code mirrored under a parent flipped in x, and the attached decorations' depth and face map feet on
 * their parents' (decoFootOnParentWgsl).
 * @param {string} source
 * @param {string} what
 * @returns {string}
 */
export function decoRowWgsl(source, what) {
  let out = replaceOnce(source, SCALE_READ_WGSL, '  let aInstScale = bitcast<vec2<f32>>(weedS0.xy) * weedDecoScale;\n', what);
  out = replaceOnce(out, TILE_OFF_READ_WGSL, DECO_TILE_OFF_READ_WGSL, what);
  return decoFootOnParentWgsl(out);
}

/** The statics' declaration spriteIndexedWgsl writes, after which spriteRowsWgsl declares the poses. */
const STATICS_WGSL = '@group(2) @binding(4) var<storage, read> uStatics: array<vec4<u32>>;\n';

/**
 * E-567: spriteIndexedVertex's `poseBlock` on WebGPU. An indexed sprite WGSL (spriteIndexedWgsl's, after any edit made
 * over it: pixel depth, the face map, the G-buffer's depth, the opaque pass's depth) that draws a keyed frame by queue
 * row: its pose inputs give way to the instance's queue row (aInstRow, at aInstXY's location), and the pose comes first
 * from uPoses, the queue's pose columns (x, y, rotC, rotS: four blocks of `poseBlock` floats) bound as storage at
 * POSES_BINDING. The rest of the program is the indexed one's, so its draws are the same. DX-GPUANIM phase 6: aInstRow is
 * a u32, the row and the instance's layer (ROW_LAYER_SHIFT), and a statics row of a piece root draws that layer of its
 * clip (pieceWgsl): the inputs it places become vars, set again after the statics are read. N-533: the root's place
 * stays in weedRootXY and a layer's instance sets weedPieceRow; a G-buffer program's (its source has faceMapWgsl's
 * PIECE_FOOT_MARK) stands each layer on its character's feet (PIECE_FOOT_GLSL).
 * @param {string} source
 * @param {number} poseBlock the floats of a pose block (poseBlockFloats)
 * @returns {string}
 */
export function spriteRowsWgsl(source, poseBlock) {
  const block = poseBlock | 0;
  if (!(block > 0)) throw new Error('WeedJS: a sprite WGSL drawn by queue row needs its pose block');
  const what = 'the indexed sprite WGSL';
  const foot = source.includes(PIECE_FOOT_MARK);
  let out = replaceOnce(source, '  @location(1) aInstXY: vec2<f32>,\n', '  @location(1) aInstRow: u32,\n', what);
  out = replaceOnce(out, '  @location(4) aInstRotCS: vec2<f32>,\n', '', what);
  out = liftedClipWgsl(out, block, what);
  out = replaceOnce(out, STATICS_WGSL, `${STATICS_WGSL}// E-567: the queue's pose columns (x, y, rotC, rotS) and the lift, POSE_BLOCKS blocks of ${block} floats.\n` +
    `@group(2) @binding(${POSES_BINDING}) var<storage, read> uPoses: array<f32>;\n${DECO_POSE_WGSL}${pieceWgsl(foot)}`, what);
  out = decoRowWgsl(out, what);
  out = replaceOnce(out, '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n',
    `  let weedPr = aInstRow & 0xffffffu;\n` +
    // E-203: a decoration row (DECO_ROW_MARK) stands where the copy says, at its sway, without a lift (DX-GPUDECO: an
    // attached one at its parent's).
    weedRowPoseWgsl(block, 'aInstRow', 'var') +
    '  let weedRow = u32(aInstSlot + 0.5) * 3u;\n' +
    '  // N-533: the root\'s place (a layer\'s character\'s feet), before a layer moves aInstXY; and whether it is a layer.\n' +
    '  let weedRootXY = aInstXY;\n' +
    '  var weedPieceRow = false;\n' +
    '  // N-656: which of its root\'s layers, of how many (PIECE_PAINTER_WGSL); 0 and 0 for any other row.\n' +
    '  var weedPieceLayerIndex = 0u;\n  var weedPieceLayerCount = 0u;\n' +
    (foot ? '  var weedFootSeam = vec2<f32>(0.0);\n  var weedFootTip = vec2<f32>(1.0, 0.0);\n  var weedFootK = 1.0;\n' : ''), what);
  // DX-GPUANIM phase 6: the terms a piece layer sets, then its branch once the statics are read.
  for (const name of ['aInstScale', 'aInstAnchor', 'aInstTexId']) {
    out = replaceOnce(out, `  let ${name} = `, `  var ${name} = `, what);
  }
  out = replaceOnce(out, DECO_TILE_OFF_READ_WGSL,
    DECO_TILE_OFF_READ_WGSL +
    '  var weedTint = weedDecoTint(weedS1.y, weedDecoFade);\n' +
    '  if ((weedS1.x & 0x80000000u) != 0u) {\n' +
    `    let weedPiece = weedPieceLayer(weedS0, weedS1, aInstRow >> ${ROW_LAYER_SHIFT}u, aInstXY, aInstRotCS);\n` +
    '    aInstXY = weedPiece.xy;\n' +
    '    aInstRotCS = weedPiece.rot;\n' +
    '    aInstScale = weedPiece.scale;\n' +
    '    aInstAnchor = weedPiece.anchor;\n' +
    '    aInstTexId = weedPiece.tex;\n' +
    '    weedTint = weedPiece.tint;\n' +
    '    weedPieceRow = true;\n' +
    `    weedPieceLayerIndex = aInstRow >> ${ROW_LAYER_SHIFT}u;\n` +
    '    weedPieceLayerCount = weedPiece.layers;\n' +
    (foot ? '    weedFootSeam = weedPiece.footSeam;\n    weedFootTip = weedPiece.footTip;\n    weedFootK = weedPiece.footK;\n' : '') +
    '  }\n', what);
  if (foot) {
    out = replaceOnce(out, PIECE_FOOT_MARK,
      '  if (weedPieceRow) { out.vFootY = weedPieceFootY(world, weedRootXY, weedFootSeam, weedFootTip, weedFootK); }\n', what);
  }
  out = out.split(DEPTH_FOOT_LINE_WGSL).join(PIECE_DEPTH_FOOT_WGSL).split(PAINTER_STEP_WGSL).join(PIECE_PAINTER_WGSL)
    .split(DECO_PAINTER_WGSL).join(PIECE_DECO_PAINTER_WGSL);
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
 * instance's (the mark's are those of a statics frame); N-185: every `aInstGbuf.y` reads `weedGbufY`, the band plus the
 * id's high part from the statics word's bits 24 up (gbufWord.js GBUF_STATICS_HIGH_SHIFT; its low 24 bits are the word).
 * Any other shader comes back as it is, as one already made so.
 * @param {string} source
 * @returns {string}
 */
export function gbufWordFromStaticsGlsl(source) {
  if (typeof source !== 'string' || !source.includes(GBUF_ATTR_GLSL) || !source.includes(S2_GLSL) || source.includes('weedGbufWord')) {
    return source;
  }
  return source
    .replace(/aInstGbuf\.xy(?![a-z])/g, 'vec2(weedGbufWord, weedGbufY)')
    .replace(/aInstGbuf\.x(?![a-z])/g, 'weedGbufWord')
    .replace(/aInstGbuf\.y(?![a-z])/g, 'weedGbufY')
    .replace(GBUF_ATTR_GLSL, () => `${GBUF_ATTR_GLSL}float weedGbufWord; // E-455 step 3: the instance's word, or its statics row's\n`
      + 'float weedGbufY; // N-185: its band and its id\'s high part (· 256)\n')
    .replace(S2_GLSL, () => `${S2_GLSL}  bool weedGbufStatics = aInstGbuf.x < ${GBUF_STATICS_MARK + 0.5};\n`
      + '  weedGbufWord = weedGbufStatics ? float(weedS2.w & 16777215u) : aInstGbuf.x;\n'
      + '  weedGbufY = weedGbufStatics ? aInstGbuf.y + float(weedS2.w >> 24u) * 256.0 : aInstGbuf.y;\n');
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
    .replace(/aInstGbuf\.xy(?![a-z])/g, 'vec2<f32>(weedGbufWord, weedGbufY)')
    .replace(/aInstGbuf\.x(?![a-z])/g, 'weedGbufWord')
    .replace(/aInstGbuf\.y(?![a-z])/g, 'weedGbufY')
    .replace(S2_WGSL, () => `${S2_WGSL}  // E-455 step 3: the instance's word, or its statics row's; N-185: its band and its id's high part (· 256).\n`
      + `  let weedGbufStatics = aInstGbuf.x < ${GBUF_STATICS_MARK + 0.5};\n`
      + '  let weedGbufWord = select(aInstGbuf.x, f32(weedS2.w & 16777215u), weedGbufStatics);\n'
      + '  let weedGbufY = select(aInstGbuf.y, aInstGbuf.y + f32(weedS2.w >> 24u) * 256.0, weedGbufStatics);\n');
}

// DX-GPUANIM phase 6 (docs/internal/GPU_ANIMATION_PLAN.md): the piece sections of the clip table (animClipTable.js),
// what the GPU expands a piece root's animation record with. They follow the sheet clips in the same u32 table, so every
// program that reads sheet records already binds them. All indices are absolute: a texel of the table (4 words), a step
// (2 words) or a LUT slot (a u16), counted from the table's first word.
//
//   piece clips   PIECE_CLIP_TEXELS texels a global piece clip (pieceClipBases), from the header's word 2:
//                   [0] LUT base (CLIP_UNIFORM: uniform frames), q | loop, duration, loop start  (a timing row's words)
//                   [1] first step, step count, the most layers of a step (the root's instance count), and a `.lpc`
//                       clip's action row | its direction << PIECE_CLIP_DIRECTION_SHIFT (0 for any other clip)
//                   [2] the pivot box as f32 bits: minX, minY, maxX, maxY (the root's anchor picks the pivot in it;
//                       zeros for a clip with a timing row, whose layers are placed from its ground)
//   then the side rows of each placement table (E-601: the scene's characters share one, pieceTables.js), and a block an
//   asset:
//   side rows     two texels a GENERAL placement: [A00, A01, A10, A11], [Px, Py, alpha, 0] (f32 bits)
//   action rows   DX-LPCFACING FC-3, a `.lpc` asset's: one texel an action, the global clip it plays facing each of
//                   LpcAnimComponent's LPC_FACING directions (right, down, left, up; PIECE_CLIP_NONE for one it
//                   lacks), from which the shadow programs cast the direction that faces each light
//   steps         two a texel: the step's first layer, its layer count | PIECE_STEP_VIEW_FROM_CAMERA |
//                   PIECE_STEP_TURNED_POSE | its ground code << 16 (steps that reuse a frame share its layers; the code is
//                   PIECE_GROUND_NONE, PIECE_GROUND_ZERO for a turned pose or a tilt's cosine, pieceStepGroundCodes)
//   LUT           eight u16 a texel: the step within its clip that each q-long slot shows (assets with the same LUT: once)
//   layers        one texel each: [0] texture id (20 bits) | alpha u8 << 20 | form << 28 | PIECE_LAYER_GENERAL
//                   [1] compact: Px | Py << 16, i16 in 1/16 px; GENERAL: its side row's texel
//                   [2], [3] the layer's anchor as f32 bits (the pivot in its frame is anchor * the frame's size)
//
// A layer's P is its pivot's place in the clip's space and A = R(rotation) * diag(scale) its own transform: a corner c
// of its frame is at P + A (c - pivot). A compact layer's A is a signed permutation (quarter turns and mirrors), named
// by `form`: bit 0 swaps the axes, bits 1 and 2 negate the entry of column 0 and of column 1.
//
// Under a root of scale (sx, sy), as the CPU path places the pieces (preRenderEmit.c adobe_root), a corner is
//   (P - pivot box point) * (sx, sy) + M (c - pivot),   M[i][j] = sign(s_i) * |s_j| * A[i][j]
// (diag(s) A where |sx| = |sy|), then the root's rotation and position.

import { ANIM_CLIP_MAX } from './animRecord.js';
import { CLIP_TIMING_WORDS, CLIP_UNIFORM, FRAME_VIEW_FROM_CAMERA } from '../core/animationClips.js';
import { PLACE_FLOATS } from '../core/pieceTables.js';

export const PIECE_CLIP_TEXELS = 3;
/** A layer texel's word 0: the layer has a side row. */
export const PIECE_LAYER_GENERAL = 0x80000000;
/** A layer texel's word 0: its global frame id, 20 bits (frameIds.js ATLAS_FRAME_IDS_MAX stays under it). */
export const PIECE_LAYER_TEXTURE = 0xfffff;
export const PIECE_LAYER_ALPHA_SHIFT = 20;
export const PIECE_LAYER_FORM_SHIFT = 28;
/** A compact layer's position: i16 in 1/16 px. */
export const PIECE_POSITION_SCALE = 16;
/**
 * N-486: a step's ground code (its count word's high 16 bits) for a frame that stands on its clip's ground as a card (no
 * tilt, not a turned pose).
 */
export const PIECE_GROUND_NONE = 0;
/**
 * N-489: a turned pose's code. The shaders read the code's offset from it, in 1/16 px, as the pose's floor row from the
 * clip's ground; a `.lpc` frame rests on its action's ground row (document version 4), so the offset is 0.
 */
export const PIECE_GROUND_ZERO = 0x8000;
export const PIECE_GROUND_SHIFT = 16;
/**
 * N-515: a tilted step's code is 1 + its tilt's cosine times PIECE_TILT_STEPS, rounded (1 lying flat; the shaders read
 * (code - 1) / PIECE_TILT_STEPS); a cosine that rounds to 1 is no tilt.
 */
export const PIECE_TILT_STEPS = 0xfffe;
/** A step's count word's low half: its layer count (at most PIECE_STEP_LAYERS) ... */
export const PIECE_STEP_LAYERS = 0x3fff;
/**
 * ... its frame's `shadow.view` is 'fromCamera' (animationClips.js frameShadowView): under a caster whose view is auto,
 * each light casts this step as the camera sees it, not the direction that faces the light (spriteIndexed.js
 * weedCastClip) ...
 */
export const PIECE_STEP_VIEW_FROM_CAMERA = 0x4000;
/**
 * ... and N-489's flag: the step's whole pose is turned and it has no tilt (pieceStepTurnedPoses): its ground code is
 * PIECE_GROUND_ZERO, its floor the clip's ground row, and the shadow programs tip its layers about their own pivots
 * (spriteIndexed.js weedPieceSeamX). A step with a code and no flag is tilted.
 */
export const PIECE_STEP_TURNED_POSE = 0x8000;
/**
 * DX-LPCFACING FC-3: a `.lpc` clip's row word (its clip texel [1]'s last word): its action row's texel in the low 30 bits,
 * and its own direction above (LPC_FACING's index: 0 right, 1 down, 2 left, 3 up); 0 for a clip of no action.
 */
export const PIECE_CLIP_DIRECTION_SHIFT = 30;
export const PIECE_CLIP_ACTION_ROW = 0x3fffffff;
/** An action row's word for a direction the action lacks. */
export const PIECE_CLIP_NONE = 0xffffffff;

const TEXEL_WORDS = 4;
const STEPS_PER_TEXEL = 2;
const SLOTS_PER_TEXEL = TEXEL_WORDS * 2;
const SIDE_TEXELS = 2;

const F32 = new Float32Array(1);
const F32_BITS = new Uint32Array(F32.buffer);
const f32Bits = (v) => {
  F32[0] = v;
  return F32_BITS[0];
};

/**
 * The global piece clip ids: each asset of the registry, in id order, takes as many ids as it has clips. Pre-render
 * (which writes them into the records) and the table's packer count them from the same registry. An id past
 * ANIM_CLIP_MAX does not fit a record (a scene cannot load with one: sceneLoadLimits.js).
 * @param {ArrayLike<object|null|undefined>} assets by asset id (AdobeAnimRegistry.assetById)
 * @returns {{ base: Int32Array, clips: number }} by asset id its first global clip (-1: no asset), and the ids given out
 */
export function pieceClipBases(assets) {
  const n = assets ? assets.length : 0;
  const base = new Int32Array(n).fill(-1);
  let clips = 0;
  for (let id = 0; id < n; id++) {
    const asset = assets[id];
    if (!asset || !asset.clipFrameCount) continue;
    base[id] = clips;
    clips += asset.clipFrameCount.length;
  }
  return { base, clips };
}

/**
 * The most layers a step of each clip draws: the instances a root of that clip takes, whatever its frame; 0 for a clip
 * that draws nothing (no frames or no frame rate). DX-LPCFACING FC-3: a `.lpc` clip takes the most of its action's
 * clips, since a light casts the action's clip that faces it (writeActionRows) with the drawn root's instances.
 * @param {object} asset
 * @returns {Uint16Array} by clip
 */
export function pieceClipMaxLayers(asset) {
  const clips = asset.clipFrameCount.length;
  const max = new Uint16Array(clips);
  const steps = asset.framePieceCount?.length ?? 0;
  for (let c = 0; c < clips; c++) {
    if (!(asset.clipFrameRate?.[c] > 0)) continue;
    const first = asset.clipFrameStart?.[c] ?? 0;
    const end = Math.min(first + asset.clipFrameCount[c], steps);
    for (let s = first; s < end; s++) if (asset.framePieceCount[s] > max[c]) max[c] = asset.framePieceCount[s];
  }
  const ids = asset.lpcActionClips;
  if (!ids) return max;
  for (let a = 0; a + 4 <= ids.length; a += 4) {
    let most = 0;
    for (let d = 0; d < 4; d++) if (ids[a + d] >= 0 && ids[a + d] < clips && max[ids[a + d]] > most) most = max[ids[a + d]];
    for (let d = 0; d < 4; d++) if (ids[a + d] >= 0 && ids[a + d] < clips && max[ids[a + d]] > 0) max[ids[a + d]] = most;
  }
  return max;
}

/**
 * N-489: step `s`'s whole pose is turned: its frame has a `turn` (animationClips.js frameTurn), every layer turned alike
 * in the screen's plane (the generator's side falls). The file says so; a layer's own turn may be drawn into its piece.
 */
function stepTurned(asset, s) {
  return asset.frameTurn[asset.stepFrame[s]] !== 0;
}

/**
 * N-515: step `s`'s tilt code (1 + its frame's tilt cosine times PIECE_TILT_STEPS, animationClips.js frameTiltCos), or
 * PIECE_GROUND_NONE for a frame without a tilt (or one whose cosine rounds to 1).
 */
function stepTiltCode(asset, s) {
  const code = 1 + Math.round(asset.frameTiltCos[asset.stepFrame[s]] * PIECE_TILT_STEPS);
  return code <= PIECE_TILT_STEPS ? code : PIECE_GROUND_NONE;
}

/**
 * Each step's ground code, for the `.lpc` view (an asset with animationClips.js frameTiltCos and frameTurn; every step of
 * any other, an Adobe one, PIECE_GROUND_NONE). N-515: a step whose frame has a tilt (its pose gone over away from the
 * camera, 90 lying flat) has its tilt code (stepTiltCode): it stands on its clip's ground, each point of it
 * `up * cos(tilt)` above the floor for `up` drawn above the ground, and the shadow programs lay it down by that
 * (spriteIndexed.js PIECE_GROUND_GLSL), whatever its layers' turns. A step without one stands as drawn: unturned
 * (standing, walking, a jump in the air) or partly turned (a weapon or a baton spinning) it casts as the clip's card,
 * PIECE_GROUND_NONE; N-489: a turned pose (its frame's `turn`: the generator's side falls) rests on the clip's ground row
 * as every frame of a version 4 file does, PIECE_GROUND_ZERO, and the shadow programs tip its standing card over about
 * that row, under each layer's pivot (pieceStepTurnedPoses).
 * @param {object} asset
 * @returns {Uint16Array} by step
 */
export function pieceStepGroundCodes(asset) {
  const steps = asset.framePieceCount?.length ?? 0;
  const codes = new Uint16Array(steps);
  if (!asset.frameTiltCos || !asset.frameTurn || !asset.stepFrame) return codes;
  for (let s = 0; s < steps; s++) {
    const tilt = stepTiltCode(asset, s);
    if (tilt !== PIECE_GROUND_NONE) codes[s] = tilt;
    else if (stepTurned(asset, s)) codes[s] = PIECE_GROUND_ZERO;
  }
  return codes;
}

/**
 * N-489: each step's turned-pose flag, 1 where its frame has a turn and no tilt (N-515: a tilted step lies by its tilt,
 * its turns as drawn): the generator's side falls, which turn the side-view pose about the feet, every layer's pivot. A
 * tilt's code can equal PIECE_GROUND_ZERO, so the flag tells the two apart.
 * @param {object} asset
 * @param {Uint16Array} [codes] its pieceStepGroundCodes
 * @returns {Uint8Array} by step
 */
export function pieceStepTurnedPoses(asset, codes = pieceStepGroundCodes(asset)) {
  const flags = new Uint8Array(codes.length);
  for (let s = 0; s < codes.length; s++) {
    if (codes[s] !== PIECE_GROUND_NONE && stepTiltCode(asset, s) === PIECE_GROUND_NONE && stepTurned(asset, s)) flags[s] = 1;
  }
  return flags;
}

/** The layers an asset's steps name: one past the last one. */
function layerCount(asset) {
  let n = 0;
  const steps = asset.framePieceCount?.length ?? 0;
  for (let s = 0; s < steps; s++) {
    const end = asset.framePieceStart[s] + asset.framePieceCount[s];
    if (end > n) n = end;
  }
  return n;
}

/** The compact form of A (f32 entries), or -1 when A is no signed permutation. */
function layerForm(a00, a01, a10, a11) {
  const unit = (v) => v === 1 || v === -1;
  if (unit(a00) && unit(a11) && a01 === 0 && a10 === 0) return (a00 < 0 ? 2 : 0) | (a11 < 0 ? 4 : 0);
  if (unit(a01) && unit(a10) && a00 === 0 && a11 === 0) return 1 | (a10 < 0 ? 2 : 0) | (a01 < 0 ? 4 : 0);
  return -1;
}

const fitsPosition = (v) => {
  const u = v * PIECE_POSITION_SCALE;
  return Number.isInteger(u) && u >= -32768 && u <= 32767;
};

/**
 * Each placement of a table as the layers hold it: A, P and alpha, whether they fit the compact form, and the texel of its
 * side row when they do not (from `texel` on).
 */
function readPlacements(places, texel) {
  const rows = [];
  let side = texel;
  for (let at = 0; at < places.length; at += PLACE_FLOATS) {
    const [x, y, c, s, sx, sy, alpha] = places.subarray(at, at + PLACE_FLOATS);
    const a = [Math.fround(c * sx), Math.fround(-s * sy), Math.fround(s * sx), Math.fround(c * sy)];
    const alpha8 = Math.min(Math.max(Math.round(alpha * 255), 0), 255);
    const form = layerForm(a[0], a[1], a[2], a[3]);
    const compact = form >= 0 && fitsPosition(x) && fitsPosition(y) && Math.fround(alpha8 / 255) === alpha;
    rows.push({ a, x, y, alpha, alpha8, form, compact, side: compact ? 0 : side });
    if (!compact) side += SIDE_TEXELS;
  }
  return { rows, end: side };
}

/**
 * The size of the piece sections of `assets` placed from texel `at`, and what writing them needs.
 * @param {ArrayLike<object|null|undefined>} assets by asset id
 * @param {number} at the sections' first texel
 * @returns {{ clips: number, end: number, placements: Map<Float32Array, object[]>, blocks: object[] }} the clips (at most
 *   ANIM_CLIP_MAX + 1), one past the sections' last texel, and each placement table's rows (readPlacements)
 */
export function planPieceSections(assets, at) {
  const { base, clips: given } = pieceClipBases(assets);
  const clips = Math.min(given, ANIM_CLIP_MAX + 1);
  const blocks = [];
  const placements = new Map();
  const lutTexels = new Map();
  let texel = at + clips * PIECE_CLIP_TEXELS;
  for (let id = 0; id < base.length; id++) {
    if (base[id] < 0 || base[id] >= clips) continue;
    const asset = assets[id];
    const layers = layerCount(asset);
    if (layers > 0 && !placements.has(asset.places)) {
      const { rows, end } = readPlacements(asset.places, texel);
      placements.set(asset.places, rows);
      texel = end;
    }
    const steps = asset.framePieceCount?.length ?? 0;
    const block = { asset, base: base[id], layers, steps };
    block.stepTexel = texel;
    texel += Math.ceil(steps / STEPS_PER_TEXEL);
    if (asset.lut && !lutTexels.has(asset.lut)) {
      lutTexels.set(asset.lut, texel);
      texel += Math.ceil(asset.lut.length / SLOTS_PER_TEXEL);
    }
    block.lutTexel = lutTexels.get(asset.lut) ?? texel;
    block.layerTexel = texel;
    texel += layers;
    block.actionTexel = texel;
    texel += asset.lpcActionClips ? asset.lpcActionClips.length >> 2 : 0;
    blocks.push(block);
  }
  return { clips, end: clips > 0 ? texel : at, placements, blocks };
}

/**
 * Write the piece sections `plan` into `data` (zeroed there), its clip rows from texel `at`.
 * @param {Uint32Array} data
 * @param {number} at the texel planPieceSections placed them from
 * @param {ReturnType<typeof planPieceSections>} plan
 */
export function writePieceSections(data, at, plan) {
  const slots = new Uint16Array(data.buffer, data.byteOffset, data.length * 2);
  for (const rows of plan.placements.values()) for (const row of rows) if (!row.compact) writeSideRow(data, row);
  for (const block of plan.blocks) {
    const { asset, layers, steps } = block;
    const clips = Math.min(asset.clipFrameCount.length, plan.clips - block.base);
    const max = pieceClipMaxLayers(asset);
    const T = asset.clipTiming;
    for (let c = 0; c < clips; c++) {
      const row = (at + (block.base + c) * PIECE_CLIP_TEXELS) * TEXEL_WORDS;
      const timed = !!T && (c + 1) * CLIP_TIMING_WORDS <= T.length;
      const t = c * CLIP_TIMING_WORDS;
      data[row] = timed ? block.lutTexel * SLOTS_PER_TEXEL + T[t] : CLIP_UNIFORM;
      if (timed) {
        data[row + 1] = T[t + 1];
        data[row + 2] = T[t + 2];
        data[row + 3] = T[t + 3];
      }
      // A clip with no frame rate draws nothing (pieceClipMaxLayers), so it has no steps here.
      const count = asset.clipFrameRate?.[c] > 0 ? asset.clipFrameCount[c] : 0;
      data[row + 4] = block.stepTexel * STEPS_PER_TEXEL + (asset.clipFrameStart?.[c] ?? 0);
      data[row + 5] = count;
      data[row + 6] = count > 0 ? max[c] : 0;
      if (!timed) {
        data[row + 8] = f32Bits(asset.clipBoundsMinX?.[c] ?? asset.assetBoundsMinX ?? 0);
        data[row + 9] = f32Bits(asset.clipBoundsMinY?.[c] ?? asset.assetBoundsMinY ?? 0);
        data[row + 10] = f32Bits(asset.clipBoundsMaxX?.[c] ?? asset.assetBoundsMaxX ?? 0);
        data[row + 11] = f32Bits(asset.clipBoundsMaxY?.[c] ?? asset.assetBoundsMaxY ?? 0);
      }
    }
    const ground = pieceStepGroundCodes(asset);
    const turned = pieceStepTurnedPoses(asset, ground);
    const view = asset.frameShadowView && asset.stepFrame ? asset.frameShadowView : null;
    for (let s = 0; s < steps; s++) {
      const word = block.stepTexel * TEXEL_WORDS + 2 * s;
      const count = asset.framePieceCount[s];
      if (count > PIECE_STEP_LAYERS) throw new Error(`WeedJS: a piece clip step has ${count} layers (at most ${PIECE_STEP_LAYERS})`);
      data[word] = block.layerTexel + asset.framePieceStart[s];
      const fromCamera = view !== null && view[asset.stepFrame[s]] === FRAME_VIEW_FROM_CAMERA ? PIECE_STEP_VIEW_FROM_CAMERA : 0;
      data[word + 1] = (count | fromCamera | (turned[s] ? PIECE_STEP_TURNED_POSE : 0) | (ground[s] << PIECE_GROUND_SHIFT)) >>> 0;
    }
    if (asset.lut) slots.set(asset.lut, block.lutTexel * SLOTS_PER_TEXEL);
    const placements = plan.placements.get(asset.places);
    for (let p = 0; p < layers; p++) {
      const place = placements[asset.layerPlace[p]];
      const piece = asset.layerPiece[p];
      const word = (block.layerTexel + p) * TEXEL_WORDS;
      const texture = asset.pieceTextureId[piece] & PIECE_LAYER_TEXTURE;
      if (place.compact) {
        data[word] = texture | (place.alpha8 << PIECE_LAYER_ALPHA_SHIFT) | (place.form << PIECE_LAYER_FORM_SHIFT);
        data[word + 1] = ((place.x * PIECE_POSITION_SCALE) & 0xffff) | ((place.y * PIECE_POSITION_SCALE) << 16);
      } else {
        data[word] = texture | PIECE_LAYER_GENERAL;
        data[word + 1] = place.side;
      }
      data[word + 2] = f32Bits(asset.pieceAnchor[piece * 2]);
      data[word + 3] = f32Bits(asset.pieceAnchor[piece * 2 + 1]);
    }
    writeActionRows(data, at, block, clips);
  }
}

/** A GENERAL placement's side row. */
function writeSideRow(data, { side, a, x, y, alpha }) {
  const word = side * TEXEL_WORDS;
  for (let k = 0; k < 4; k++) data[word + k] = f32Bits(a[k]);
  data[word + 4] = f32Bits(x);
  data[word + 5] = f32Bits(y);
  data[word + 6] = f32Bits(alpha);
}

/**
 * DX-LPCFACING FC-3: a `.lpc` block's action rows, and each of its clips' row word. lpcActionClips names an action's
 * clips in LPC_DIRECTIONS order (up, left, down, right); LPC_FACING's index k is direction 3 - k.
 */
function writeActionRows(data, at, block, clips) {
  const ids = block.asset.lpcActionClips;
  if (!ids) return;
  for (let a = 0; a < ids.length >> 2; a++) {
    const row = block.actionTexel + a;
    for (let k = 0; k < 4; k++) {
      const c = ids[a * 4 + 3 - k];
      const known = c >= 0 && c < clips;
      data[row * TEXEL_WORDS + k] = known ? block.base + c : PIECE_CLIP_NONE;
      if (known) data[(at + (block.base + c) * PIECE_CLIP_TEXELS) * TEXEL_WORDS + 7] = (row | (k << PIECE_CLIP_DIRECTION_SHIFT)) >>> 0;
    }
  }
}

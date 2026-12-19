// DX-LPCFACING FC-3 (moved here from tests/node/lpcShadowView.test.js by N-699): the clip table's step word and the clip a
// light casts, in JS, as spriteIndexed.js weedPieceStep and weedCastClip read the table (animClipTable.js packAnimClips's
// data). lpcShadowView.test.js holds them to the asset; spriteIndexed.test.js runs the programs' functions against them.
import { PIECE_CLIP_ACTION_ROW, PIECE_CLIP_DIRECTION_SHIFT, PIECE_CLIP_TEXELS, PIECE_STEP_VIEW_FROM_CAMERA } from '../../src/render/pieceClipTable.js';
import { CASTER_WAY_VIEW_AUTO, CASTER_WAY_VIEW_FROM_CAMERA } from '../../src/render/gpuQueueLayout.js';

/** The step word the table's clip row and LUT pick for global piece clip `g` after `units` (as the vertex shaders do). */
export function tableStepWord(data, g, units) {
  const slots = new Uint16Array(data.buffer, data.byteOffset, data.length * 2);
  const row = (data[2] + g * PIECE_CLIP_TEXELS) * 4;
  const [lut, qWord, duration, loopStart, firstStep] = data.subarray(row, row + 5);
  const loop = (qWord & 0x10000) !== 0;
  let t = units;
  if (loop && t >= duration && duration > loopStart) t = loopStart + ((t - loopStart) % (duration - loopStart));
  else if (t > duration) t = duration;
  return data[(firstStep + slots[lut + Math.floor(t / (qWord & 0xffff))]) * 2 + 1];
}

/**
 * The clip a light whose ray on the floor is (rx, ry) casts of a root drawing global clip `clip` at `units` of its clock,
 * under view `view` (CASTER_WAY_VIEW's two bits for that light), as spriteIndexed.js weedCastClip picks it.
 */
export function castClip(data, clip, rx, ry, mirrored, view, units) {
  if (view === CASTER_WAY_VIEW_FROM_CAMERA) return clip;
  const row = data[(data[2] + clip * PIECE_CLIP_TEXELS + 1) * 4 + 3];
  if (row === 0 || Math.abs(rx) + Math.abs(ry) < 1e-4) return clip;
  if (view === CASTER_WAY_VIEW_AUTO && (tableStepWord(data, clip, units) & PIECE_STEP_VIEW_FROM_CAMERA) !== 0) return clip;
  const q = Math.abs(rx) >= Math.abs(ry) ? (rx >= 0 ? 0 : 2) : (ry >= 0 ? 1 : 3);
  const k = row >>> PIECE_CLIP_DIRECTION_SHIFT;
  const seen = data[(row & PIECE_CLIP_ACTION_ROW) * 4 + ((mirrored ? k + q + 1 : k + 3 - q) & 3)];
  return seen < data[3] ? seen : clip;
}

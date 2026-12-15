// E-203: a decoration's statics row (E-188: the keyed statics row keyBase + its pool slot), written by the
// renderer from DecorationComponent when its slot is marked (decorationMarks.js), as an update of the keyed statics
// (gpuPackClient.js GPU_KEYED_ROW_WORDS: the 12 statics words, then the key), the words the keyed pack sends for a sprite
// row (gpuPack.c keyed_send). DX-GPUDECO: every decoration's statics come from here, world-owned or attached:
//
//   0..3  scaleX, scaleY, anchorX, anchorY (floats)
//   4     0 (no animation record: a decoration key is past the entities')
//   5     the packed tint: alpha · 255 rounded in the top byte, tint's 24 bits below (packed_tint). The alpha is the
//         decoration's own: the zoom's fade is in the copy's header (decorationGpuSway.js DECO_HEAD.FADE), which the
//         programs multiply in, so a zoom that fades them writes no row.
//   6     its texture: the first frame of its animation (animationFrameStart[textureId]), a float; 0xffffff for none
//   7, 8  tile multipliers 0
//   9, 10 the tile offsets / 65536: a face's normal and height (DX-FACES), or U 0 and the depth foot code (N-450:
//         where the painter sorts it, less where it is drawn, for the depth programs; DX-GPUDECO: an attached one's
//         sortOffsetY, from its parent's foot, which the shaders take from the copy: decorationGpuSway.js weedDecoPose),
//         or 0, 0
//   11    the G-buffer word (with G-buffer columns): its owner's id (N-273, N-505), else 0
//
// tests/node/decorationStatics.test.js holds these rows to the emit's and the pack's.

import { DecorationComponent } from '../components/decorationComponent.js';
import { decorationNoParent } from '../core/decorationPool.js';
import { DEPTH_FOOT_BIAS, DEPTH_FOOT_UNITS } from './depthFootTerms.js';
import { GPU_KEYED_KEY_WORD, GPU_KEYED_ROW_WORDS } from './gpuPackClient.js';

/** The emit's texture for a decoration whose animation has no first frame (preRenderEmit.c INVALID_TEXTURE, the sprites' too). */
export const DECO_INVALID_TEXTURE = 0xffffff;
const DEPTH_FOOT_MAX = 16777215;
/** gpuPack.c TILE_OFF_SCALE. */
const TILE_OFF_SCALE = 1 / 65536;

/**
 * The depth foot code (the units the depth-foot shaders read, DEPTH_FOOT_UNITS and DEPTH_FOOT_BIAS) of a foot `dy` px below the drawn y; 0 for none.
 * @param {number} dy a float32's value
 * @returns {number}
 */
export function decorationFootCode(dy) {
  const r = Math.floor(dy * DEPTH_FOOT_UNITS + 0.5);
  if (!(r !== 0 && r === r)) return 0;
  if (r <= -DEPTH_FOOT_BIAS) return 1;
  if (r >= DEPTH_FOOT_MAX - DEPTH_FOOT_BIAS) return DEPTH_FOOT_MAX;
  return DEPTH_FOOT_BIAS + r;
}

/**
 * Whether decoration rows carry their depth foot (N-450): pre-render's rule, which the renderer follows for the rows it
 * writes. `gbufOn`: the scene draws a G-buffer (gbufWord.js gbufWanted).
 * @param {boolean} sortedParticles GpuParticles.sortsWithEntities(config)
 * @param {boolean|undefined} pixelDepth config.renderer.pixelDepth
 * @param {number} floorScaleY cameraFloorScaleY(config)
 * @param {boolean} heights cameraHeightScaleY(config) > 0
 * @param {boolean} gbufOn
 * @returns {boolean}
 */
export function decorationFeetWanted(sortedParticles, pixelDepth, floorScaleY, heights, gbufOn) {
  return sortedParticles || pixelDepth === true || (pixelDepth !== false && floorScaleY < 1 && heights) || (gbufOn && heights);
}

/**
 * The terms a statics row reads besides the decoration's columns.
 * @typedef {object} DecoStaticsTerms
 * @property {number} keyBase the first decoration key (the entity count)
 * @property {ArrayLike<number>} frameStart each animation's first frame (the atlas's animationFrameStart)
 * @property {boolean} faces faces are drawn (lighting.faces on and some decoration has one: DecorationPool.facesInUse)
 * @property {boolean} feet rows carry their depth foot (decorationFeetWanted)
 * @property {boolean} ySort some layer sorts by y (Layer.anyYSorting): without, a decoration has no foot
 * @property {boolean} gbuf the statics carry G-buffer words
 * @property {number} entities the entity count (an owner past it is none)
 */

/**
 * Slot `i`'s tint word (its statics' word 5, N-521's tint update): its alpha, clamped to 0..1, in 255ths over its
 * 0xRRGGBB tint.
 * @param {number} i
 * @returns {number}
 */
export function decorationTintWord(i) {
  const D = DecorationComponent;
  let a = D.alpha[i];
  if (!(a >= 0)) a = 0;
  else if (a > 1) a = 1;
  return ((((a * 255 + 0.5) | 0) & 255) << 24 | (D.tint[i] & 0xffffff)) >>> 0;
}

/**
 * Slot `i`'s statics update into `u` (u32) and `f` (the same bytes as f32) at word `at`: GPU_KEYED_ROW_WORDS words.
 * Any live slot, world-owned or attached (DX-GPUDECO): an attached one's depth foot code is its sortOffsetY from its
 * parent's foot (the line its parent sorts at, N-450), under the same terms as a world one's. Returns whether its
 * texture was found (false: the emit's warning).
 * @param {number} i
 * @param {Uint32Array} u
 * @param {Float32Array} f
 * @param {number} at
 * @param {DecoStaticsTerms} t
 * @returns {boolean}
 */
export function writeDecorationStatics(i, u, f, at, t) {
  const D = DecorationComponent;
  f[at] = D.scaleX[i];
  f[at + 1] = D.scaleY[i];
  f[at + 2] = D.anchorX[i];
  f[at + 3] = D.anchorY[i];
  u[at + 4] = 0;
  u[at + 5] = decorationTintWord(i);
  const anim = D.textureId[i];
  const found = anim < t.frameStart.length;
  f[at + 6] = found ? t.frameStart[anim] : DECO_INVALID_TEXTURE;
  f[at + 7] = 0;
  f[at + 8] = 0;
  const oct = t.faces ? D.faceOct[i] : 0;
  let off = 0;
  if (oct !== 0 || (t.faces && !t.feet)) off = D.faceZ[i];
  else if (t.feet && t.ySort) {
    // An attached one always carries a code (0 px from its parent's foot is DEPTH_FOOT_BIAS, not "none"): without one
    // the shaders would stand it on its own drawn y.
    off = D.parentEntityIndex[i] === decorationNoParent()
      ? decorationFootCode(Math.fround((D.y[i] + D.sortOffsetY[i]) - (D.y[i] + D.offsetY[i])))
      : decorationFootCode(D.sortOffsetY[i]) || DEPTH_FOOT_BIAS;
  }
  f[at + 9] = oct * TILE_OFF_SCALE;
  f[at + 10] = off * TILE_OFF_SCALE;
  let word = 0;
  if (t.gbuf) {
    const o = D.owner[i];
    if (o !== 0 && o <= t.entities) word = (((o - 1) % 65535) + 1 | (((o - 1) / 65535) | 0) << 24) >>> 0;
  }
  u[at + 11] = word;
  u[at + GPU_KEYED_KEY_WORD] = t.keyBase + i;
  for (let k = GPU_KEYED_KEY_WORD + 1; k < GPU_KEYED_ROW_WORDS; k++) u[at + k] = 0;
  return found;
}

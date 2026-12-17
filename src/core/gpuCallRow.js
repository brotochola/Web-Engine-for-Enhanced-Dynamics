// One emit of a GPU effect (gpuEffect.js) as a row of its thread's ring: the effect's recipe with what this emit changes of
// it (emitArgs.js: its place, heading, heights and factors), when the last of its particles is gone, and a box they all
// stay inside. Nothing here runs per particle, and no double crosses a call.

import {
  ARG_ALPHA_FACTOR,
  ARG_DIR_X,
  ARG_DIR_Y,
  ARG_FLIP_X,
  ARG_FLIP_Y,
  ARG_SCALE_FACTOR,
  ARG_SPEED_FACTOR,
  ARG_VZ,
  ARG_X,
  ARG_Y,
  ARG_Z,
  EMIT_ARGS,
} from './emitArgs.js';
import { BOX, HALF_SCALE, PAIR, RANGE, packPair } from './gpuEffect.js';
import {
  GPU_CALL,
  GPU_CALL_WORDS,
  GPU_FLAG,
  GPU_FRAME_MS,
  GPU_RECIPE,
  GPU_RECIPE_HAS,
  GPU_RECIPE_UNIT,
  GPU_RECIPE_WORDS,
} from '../util/gpuParticleLayout.js';

const AIMED = GPU_RECIPE_HAS.AIMED << 16;

/** The call's birth, ms on the ring's epoch: the caller leaves it here. */
export const GPU_CALL_BIRTH = new Float64Array(1);

/** Range s of `effect` times the factor in EMIT_ARGS[arg], into word `at`. */
function packScaled(effect, s, arg, words, at) {
  const factor = EMIT_ARGS[arg];
  const low = effect.low[s] * factor;
  PAIR[0] = low * HALF_SCALE;
  PAIR[1] = (effect.high[s] * factor - low) * HALF_SCALE;
  packPair(words, at);
}

/** withScaleFactor, withAlphaFactor and withFlip, over the recipe written at word `b`. */
function writeLook(effect, words, b) {
  const a = EMIT_ARGS;
  const has = effect.words[effect.at + GPU_RECIPE.FRAME_0_HAS] >>> 16;
  if (a[ARG_SCALE_FACTOR] !== 1) {
    packScaled(effect, RANGE.SCALE_X, ARG_SCALE_FACTOR, words, b + GPU_RECIPE.SCALE_X);
    if ((has & GPU_RECIPE_HAS.SCALE_X_TO) !== 0) packScaled(effect, RANGE.SCALE_X_TO, ARG_SCALE_FACTOR, words, b + GPU_RECIPE.SCALE_X_TO);
    if ((has & GPU_RECIPE_HAS.SCALE_Y) !== 0) packScaled(effect, RANGE.SCALE_Y, ARG_SCALE_FACTOR, words, b + GPU_RECIPE.SCALE_Y);
    if ((has & GPU_RECIPE_HAS.SCALE_Y_TO) !== 0) packScaled(effect, RANGE.SCALE_Y_TO, ARG_SCALE_FACTOR, words, b + GPU_RECIPE.SCALE_Y_TO);
  }
  if (a[ARG_ALPHA_FACTOR] !== 1) {
    packScaled(effect, RANGE.ALPHA, ARG_ALPHA_FACTOR, words, b + GPU_RECIPE.ALPHA);
    if ((has & GPU_RECIPE_HAS.ALPHA_TO) !== 0) packScaled(effect, RANGE.ALPHA_TO, ARG_ALPHA_FACTOR, words, b + GPU_RECIPE.ALPHA_TO);
  }
  let eases = effect.words[effect.at + GPU_RECIPE.EASES];
  if (a[ARG_FLIP_X] === a[ARG_FLIP_X]) eases = (eases & ~GPU_FLAG.FLIP_X) | (a[ARG_FLIP_X] !== 0 ? GPU_FLAG.FLIP_X : 0);
  if (a[ARG_FLIP_Y] === a[ARG_FLIP_Y]) eases = (eases & ~GPU_FLAG.FLIP_Y) | (a[ARG_FLIP_Y] !== 0 ? GPU_FLAG.FLIP_Y : 0);
  words[b + GPU_RECIPE.EASES] = eases;
}

/** An emit's heading (EMIT_ARGS), into the recipe at word `b`. */
function writeHeading(words, b) {
  PAIR[0] = EMIT_ARGS[ARG_DIR_X] * HALF_SCALE;
  PAIR[1] = EMIT_ARGS[ARG_DIR_Y] * HALF_SCALE;
  packPair(words, b + GPU_RECIPE.DIR);
}

/**
 * Row `row` of an emit along a line (toX, toY), written already: its particles are the `n` of the emit from `before` on,
 * the first of them a step from the line's start and the last one a step from its end.
 */
export function writeAlong(effect, ring, row, before, n) {
  const { box } = effect;
  const stepX = box[BOX.LINE_X] / (n + 1);
  const stepY = box[BOX.LINE_Y] / (n + 1);
  const b = row * GPU_RECIPE_WORDS;
  // The row has the line's least x and y: the start of one that goes the other way is its far end.
  ring.recipes[b + GPU_RECIPE.X_F] += stepX * before - Math.min(box[BOX.LINE_X], 0);
  ring.recipes[b + GPU_RECIPE.Y_F] += stepY * before - Math.min(box[BOX.LINE_Y], 0);
  PAIR[0] = stepX * (HALF_SCALE / GPU_RECIPE_UNIT.SPAN_PX);
  PAIR[1] = stepY * (HALF_SCALE / GPU_RECIPE_UNIT.SPAN_PX);
  packPair(ring.recipeBits, b + GPU_RECIPE.SPAN_XY);
}

/**
 * `effect` into row `row` of `ring`, with EMIT_ARGS over it. The caller writes the rest of the row (GPU_CALL's FIRST,
 * COUNT and EPOCH_GEN, the SEED).
 * @param {import('./gpuEffect.js').GpuEffect} effect
 * @param {{ recipes: Float32Array, recipeBits: Uint32Array, calls: Float32Array }} ring
 * @param {number} row
 * @param {{ heightScaleY: number, growth: number }} info the layer's
 */
export function writeGpuCall(effect, ring, row, info) {
  const { words: recipe, at, low, high, box, used } = effect;
  const a = EMIT_ARGS;
  const words = ring.recipeBits;
  const floats = ring.recipes;
  const calls = ring.calls;
  const b = row * GPU_RECIPE_WORDS;
  if (recipe !== words) {
    for (let k = GPU_RECIPE.LIFE; k < used; k++) words[b + k] = recipe[k];
  }

  // The place: the effect's own, from where this emit is.
  const x = a[ARG_X] === a[ARG_X] ? a[ARG_X] : 0;
  const y = a[ARG_Y] === a[ARG_Y] ? a[ARG_Y] : 0;
  floats[b + GPU_RECIPE.BIRTH_F] = GPU_CALL_BIRTH[0];
  floats[b + GPU_RECIPE.X_F] = low[RANGE.X] + x;
  floats[b + GPU_RECIPE.Y_F] = low[RANGE.Y] + y;

  // The fastest it goes each way, px/frame, y down.
  const speedFactor = a[ARG_SPEED_FACTOR];
  const headed = a[ARG_DIR_X] === a[ARG_DIR_X] && a[ARG_DIR_Y] === a[ARG_DIR_Y];
  const turned = headed && effect.hasSpeed;
  if (turned || (headed && effect.faces)) writeHeading(words, b);
  let left;
  let right;
  let up;
  let down;
  if (turned || (recipe[at + GPU_RECIPE.FRAME_0_HAS] & AIMED) !== 0) {
    let heading = box[BOX.HEADING];
    if (turned) {
      const dirX = a[ARG_DIR_X];
      const dirY = a[ARG_DIR_Y];
      heading = Math.sqrt(dirX * dirX + dirY * dirY);
      words[b + GPU_RECIPE.TURN] = effect.spreadLow | (effect.spreadSpan << 16);
      words[b + GPU_RECIPE.FRAME_0_HAS] = recipe[at + GPU_RECIPE.FRAME_0_HAS] | AIMED;
    }
    const slowest = low[RANGE.SPEED] * speedFactor;
    const fastest = high[RANGE.SPEED] * speedFactor;
    if (turned || speedFactor !== 1) {
      PAIR[0] = slowest * HALF_SCALE;
      PAIR[1] = (fastest - slowest) * HALF_SCALE;
      packPair(words, b + GPU_RECIPE.SPEED);
    }
    left = Math.max(Math.abs(slowest), Math.abs(fastest)) * heading;
    right = left;
    up = left;
    down = left;
  } else {
    left = Math.max(0, -low[RANGE.VX]);
    right = Math.max(0, high[RANGE.VX]);
    up = Math.max(0, -low[RANGE.VY]);
    down = Math.max(0, high[RANGE.VY]);
  }
  let half = box[BOX.HALF];
  if (a[ARG_SCALE_FACTOR] !== 1 || a[ARG_ALPHA_FACTOR] !== 1 || a[ARG_FLIP_X] === a[ARG_FLIP_X] || a[ARG_FLIP_Y] === a[ARG_FLIP_Y]) {
    writeLook(effect, words, b);
    half *= Math.abs(a[ARG_SCALE_FACTOR]);
  }

  // Every particle inside the box and gone by the end, whatever it draws, and neither tight: what a range cannot say
  // costs no more than a draw of nothing, and a particle outside would blink.
  const gravity = box[BOX.GRAVITY];
  const life = box[BOX.LIFE];
  let moving = life; // the frames until the last of them is still
  let reach = box[BOX.REACH];
  let above;
  let below;
  if (effect.heighted) {
    let z = high[RANGE.Z];
    if (a[ARG_Z] === a[ARG_Z]) {
      z += a[ARG_Z];
      PAIR[0] = (low[RANGE.Z] + a[ARG_Z]) * HALF_SCALE;
      PAIR[1] = (high[RANGE.Z] - low[RANGE.Z]) * HALF_SCALE;
      packPair(words, b + GPU_RECIPE.Z);
    }
    if (z < 0) z = 0;
    // Thrown down counts as thrown up: the floor may send it back.
    let rise;
    if (a[ARG_VZ] === a[ARG_VZ]) {
      rise = Math.abs(a[ARG_VZ]);
      PAIR[0] = a[ARG_VZ] * HALF_SCALE;
      PAIR[1] = 0;
      packPair(words, b + GPU_RECIPE.VZ);
    } else {
      rise = Math.max(Math.abs(low[RANGE.VZ]), Math.abs(high[RANGE.VZ]));
    }
    if (effect.falls) {
      // The fall from the top, and the bounces, each at most its share of the speed before it.
      const fall = Math.sqrt(rise * rise + 2 * gravity * z) + gravity;
      let flights = (rise + fall) / gravity + 2;
      let speed = fall;
      for (let k = box[BOX.BOUNCES]; k > 0; k--) {
        speed = (speed + gravity) * box[BOX.BOUNCINESS];
        flights += (2 * speed) / gravity + 1;
      }
      if (flights < life) moving = flights;
      reach = moving;
    }
    const climb = gravity > 0 ? Math.min(rise * reach, (rise * rise) / (2 * gravity)) : rise * reach + box[BOX.PULLED];
    above = up * reach + (z + climb) * info.heightScaleY;
    half *= 1 + (z + climb) * info.growth;
    below = down * reach;
  } else if (gravity > 0) {
    above = Math.min(up * reach, (up * up) / (2 * gravity));
    below = down * reach + box[BOX.PULLED];
  } else {
    above = up * reach + box[BOX.PULLED];
    below = down * reach;
  }
  if (info.lights) half = Math.max(half, box[BOX.LIGHT]);

  // Those that leave at the floor are gone a frame after the last flight (DX-GPUDECALS: one that stays is stamped on the
  // frame it lands, gpuParticleLandings.js); an endless life has no other end.
  const end = effect.leaves ? Math.min(life, moving + 1) : life;
  const c = row * GPU_CALL_WORDS;
  calls[c + GPU_CALL.END_F] = high[RANGE.LIFE] < 65504 || end < life ? GPU_CALL_BIRTH[0] + box[BOX.DELAY] + end * GPU_FRAME_MS + 1 : Infinity;
  calls[c + GPU_CALL.MIN_X_F] = low[RANGE.X] + x - left * reach - half;
  calls[c + GPU_CALL.MAX_X_F] = high[RANGE.X] + x + right * reach + half;
  calls[c + GPU_CALL.MIN_Y_F] = low[RANGE.Y] + y - above - half;
  calls[c + GPU_CALL.MAX_Y_F] = high[RANGE.Y] + y + below + half;
}

// An emitGpu call as a row of its ring (gpuParticleLayout.js): the recipe its particles' numbers are drawn from, when the
// last of them is gone and where they can be. Nothing here runs per particle.
//
// A call makes no garbage: the config is read once into typed arrays, and no double crosses a call (TurboFan boxes one
// passed to or returned from a call it does not inline, and games call emitGpu per entity per tick).

import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { PARTICLE_EASE } from '../util/configDefaults.js';
import {
  GPU_CALL,
  GPU_CALL_WORDS,
  GPU_FLAG,
  GPU_FLIGHT,
  GPU_FLOOR,
  GPU_FRAME_MS,
  GPU_MAX_FRAMES,
  GPU_RECIPE,
  GPU_RECIPE_HAS,
  GPU_RECIPE_UNIT,
  GPU_RECIPE_WORDS,
  GPU_STAMP_HOLD_FRAMES,
} from '../util/gpuParticleLayout.js';
import { PARTICLE_EASE_SHIFT, isFromToObject, resolveEaseId } from '../util/particleTween.js';

const { LIFE_MS, SPAN_PX } = GPU_RECIPE_UNIT;
const DEG = Math.PI / 180;

/** A config's ranges: a key's value, or the { min, max } each particle draws from. DIR holds the heading's x and y. */
const S = Object.freeze({
  X: 0, Y: 1, SPEED: 2, TURN: 3, ANGLE: 4, Z: 5, VZ: 6, DRAG: 7, LIFE: 8, DELAY: 9, SCALE_X: 10, SCALE_X_TO: 11, SCALE_Y: 12,
  SCALE_Y_TO: 13, ALPHA: 14, ALPHA_TO: 15, ROT: 16, ROT_TO: 17, SPIN: 18, SPIN_TO: 19, BOUNCES: 20, BOUNCINESS: 21,
  FRICTION: 22, DIR: 23,
});
/** What a key's values are multiplied by: emit's units to the recipe's. */
const UNIT = new Float64Array(24).fill(1);
UNIT[S.DRAG] = GPU_FRAME_MS / 1000; // 1/s to 1/frame
UNIT[S.LIFE] = 1 / LIFE_MS;
UNIT[S.DELAY] = 1 / LIFE_MS;
UNIT[S.ANGLE] = DEG;
UNIT[S.ROT] = DEG;
UNIT[S.ROT_TO] = DEG;
UNIT[S.SPIN] = DEG;
UNIT[S.SPIN_TO] = DEG;
UNIT[S.BOUNCINESS] = GPU_FLOOR.SHARE_ONE;
UNIT[S.FRICTION] = GPU_FLOOR.SHARE_ONE;

/** Range s as a particle draws it: RANGE[2s] its low end, RANGE[2s + 1] its span. */
const RANGE = new Float32Array(48);
const RANGE_BITS = new Int32Array(RANGE.buffer);
/** The same range's least and greatest value. */
const LEAST = new Float64Array(24);
const GREATEST = new Float64Array(24);

/** The call's birth, ms on the ring's epoch: the caller leaves it here. */
export const GPU_CALL_BIRTH = new Float64Array(1);
/** The call's gravity (px/frame²) and the length of its heading. */
const PULL = new Float64Array(2);

/** The call's frames (_resolveFrames), most of them 1. */
const FRAME_IDS = new Uint16Array(GPU_MAX_FRAMES);
/** Half the diagonal of a frame whose size is not known, px per unit of scale. */
const UNKNOWN_HALF_DIAGONAL = 32;

/** setOverLife's answer: a tween, over its ease. */
const TWEEN = 16;

function setRange(s, value, def) {
  let low;
  let high;
  if (value === undefined || value === null) {
    low = def;
    high = def;
  } else if (typeof value === 'number') {
    low = value;
    high = value;
  } else {
    low = value.min ?? def;
    high = value.max ?? def;
  }
  const unit = UNIT[s];
  low *= unit;
  high *= unit;
  RANGE[2 * s] = low;
  RANGE[2 * s + 1] = high === low ? 0 : high - low;
  LEAST[s] = low < high ? low : high;
  GREATEST[s] = low < high ? high : low;
}

/** A key that may change over a particle's life: its range at birth, and with { from, to } its range at the end. */
function setOverLife(from, to, value, def) {
  if (value !== undefined && value !== null && typeof value !== 'number' && isFromToObject(value)) {
    setRange(from, value.from ?? value.start ?? def, def);
    setRange(to, value.to ?? value.end ?? def, def);
    return TWEEN | resolveEaseId(value.ease);
  }
  setRange(from, value, def);
  return PARTICLE_EASE.LERP;
}

/** RANGE[i] as a half float's bits, to the nearest; past the largest half, the largest. */
function halfAt(i) {
  const x = RANGE_BITS[i];
  const sign = (x >>> 16) & 0x8000;
  const exponent = ((x >>> 23) & 255) - 112;
  const mantissa = x & 0x7fffff;
  if (exponent >= 31) return sign | 0x7bff;
  if (exponent > 0) {
    const half = ((exponent << 10) | (mantissa >> 13)) + ((mantissa >> 12) & 1);
    return sign | (half < 0x7c00 ? half : 0x7bff);
  }
  if (exponent < -10) return sign;
  const shift = 14 - exponent;
  return sign | (((mantissa | 0x800000) >> shift) + (((mantissa | 0x800000) >> (shift - 1)) & 1));
}

/** Range s into a recipe's word: its low end and its span. */
function packRange(bits, at, s) {
  bits[at] = halfAt(2 * s) | (halfAt(2 * s + 1) << 16);
}

/** A tint, or the { min, max } it is drawn between, at `at`. */
function packTint(bits, at, value) {
  if (value === undefined || value === null || typeof value === 'number') {
    const color = value ?? 0xffffff;
    bits[at] = color & 0xffffff;
    bits[at + 1] = color & 0xffffff;
  } else {
    bits[at] = (value.min ?? 0xffffff) & 0xffffff;
    bits[at + 1] = (value.max ?? 0xffffff) & 0xffffff;
  }
}

/** A whole number of range s's end, inside 0 to `most`. */
function wholeOf(ends, s, most) {
  const n = Math.round(ends[s]);
  return n > 0 ? (n < most ? n : most) : 0;
}

/**
 * The bounces' bits of GPU_FLOOR: each at its least; what a particle's draws may add, at the same shifts, goes to the
 * recipe's BOUNCE_SPANS.
 */
function packBounces(cfg, bits, b) {
  setRange(S.BOUNCES, cfg.bounces, 0);
  setRange(S.BOUNCINESS, cfg.bounciness, 0.5);
  setRange(S.FRICTION, cfg.bounceFriction, 0.7);
  let least = 0;
  let spans = 0;
  for (let k = 0; k < 3; k++) {
    const s = k === 0 ? S.BOUNCES : k === 1 ? S.BOUNCINESS : S.FRICTION;
    const shift = k === 0 ? GPU_FLOOR.BOUNCES_SHIFT : k === 1 ? GPU_FLOOR.BOUNCINESS_SHIFT : GPU_FLOOR.FRICTION_SHIFT;
    const most = k === 0 ? GPU_FLOOR.MAX_BOUNCES : GPU_FLOOR.SHARE_ONE;
    const low = wholeOf(LEAST, s, most);
    const high = wholeOf(GREATEST, s, most);
    if (k === 0 && high === 0) return 0;
    least |= low << shift;
    spans |= (high - low) << shift;
  }
  bits[b + GPU_RECIPE.BOUNCE_SPANS] = spans;
  return least;
}

/** The ids of `cfg`'s frames (animation indices, as CPU particles store them) into FRAME_IDS; how many. */
function resolveFrames(cfg) {
  if (Array.isArray(cfg.frame) && cfg.spritesheet && cfg.animation !== undefined) {
    let count = 0;
    for (let f = 0; f < cfg.frame.length && count < GPU_MAX_FRAMES; f++) {
      const name = SpriteSheetRegistry.getFrameName(cfg.spritesheet, cfg.animation, cfg.frame[f]);
      if (name) FRAME_IDS[count++] = SpriteSheetRegistry.getTextureId(name);
    }
    if (count > 0) return count;
    FRAME_IDS[0] = 0;
    return 1;
  }
  let name = cfg.texture;
  if (cfg.spritesheet && cfg.animation !== undefined) {
    name = SpriteSheetRegistry.getFrameName(cfg.spritesheet, cfg.animation, cfg.frame ?? 0);
  }
  FRAME_IDS[0] = name ? SpriteSheetRegistry.getTextureId(name) : 0;
  return 1;
}

/**
 * `cfg` into row `row` of `ring`: the recipe but its seed, and the call's end and box. The caller writes the rest of the
 * row (GPU_CALL's FIRST, COUNT and EPOCH_GEN, the SEED) and leaves the birth in GPU_CALL_BIRTH.
 * @param {object} cfg emitGpu's config
 * @param {{ recipes: Float32Array, recipeBits: Uint32Array, calls: Float32Array }} ring
 * @param {number} row
 * @param {{ heightScaleY: number }} info the layer's
 */
export function writeGpuRecipe(cfg, ring, row, info) {
  const bits = ring.recipeBits;
  const floats = ring.recipes;
  const b = row * GPU_RECIPE_WORDS;
  const heighted = cfg.heighted === true;
  let has = 0;

  setRange(S.X, cfg.x, 0);
  setRange(S.Y, cfg.y, 0);
  floats[b + GPU_RECIPE.X_F] = RANGE[2 * S.X];
  floats[b + GPU_RECIPE.Y_F] = RANGE[2 * S.Y];
  RANGE[2 * S.X + 1] /= SPAN_PX;
  RANGE[2 * S.Y + 1] /= SPAN_PX;
  bits[b + GPU_RECIPE.SPAN_XY] = halfAt(2 * S.X + 1) | (halfAt(2 * S.Y + 1) << 16);
  floats[b + GPU_RECIPE.BIRTH_F] = GPU_CALL_BIRTH[0];

  let turn = S.TURN;
  if (cfg.dirX != null && cfg.dirY != null && cfg.speed !== undefined) {
    has |= GPU_RECIPE_HAS.AIMED;
    RANGE[2 * S.DIR] = cfg.dirX;
    RANGE[2 * S.DIR + 1] = cfg.dirY;
    PULL[1] = Math.sqrt(cfg.dirX * cfg.dirX + cfg.dirY * cfg.dirY);
    setRange(S.SPEED, cfg.speed, 0);
    const spread = cfg.spread;
    if (typeof spread === 'number') {
      // A number is how far it may turn either side of the heading; a range, the angle itself.
      RANGE[2 * S.TURN] = -spread;
      RANGE[2 * S.TURN + 1] = 2 * spread;
    } else {
      setRange(S.TURN, spread, 0);
    }
  } else if (cfg.angleXY !== undefined && cfg.speed !== undefined) {
    has |= GPU_RECIPE_HAS.AIMED;
    turn = S.ANGLE;
    RANGE[2 * S.DIR] = 1;
    RANGE[2 * S.DIR + 1] = 0;
    PULL[1] = 1;
    setRange(S.SPEED, cfg.speed, 0);
    setRange(S.ANGLE, cfg.angleXY, 0);
  } else {
    RANGE[2 * S.DIR] = 0;
    RANGE[2 * S.DIR + 1] = 0;
    setRange(S.SPEED, cfg.vx, 0);
    setRange(S.TURN, cfg.vy, 0);
  }
  packRange(bits, b + GPU_RECIPE.DIR, S.DIR);
  packRange(bits, b + GPU_RECIPE.SPEED, S.SPEED);
  packRange(bits, b + GPU_RECIPE.TURN, turn);

  setRange(S.Z, heighted ? cfg.z : 0, 0);
  setRange(S.VZ, heighted ? cfg.vz : 0, 0);
  packRange(bits, b + GPU_RECIPE.Z, S.Z);
  packRange(bits, b + GPU_RECIPE.VZ, S.VZ);
  PULL[0] = cfg.gravity ?? (heighted ? 0.15 : 0);
  floats[b + GPU_RECIPE.GRAVITY_F] = PULL[0];
  setRange(S.DRAG, cfg.drag, 0);
  packRange(bits, b + GPU_RECIPE.DRAG, S.DRAG);
  setRange(S.LIFE, cfg.lifespan, 1000);
  if (GREATEST[S.LIFE] < 65504) packRange(bits, b + GPU_RECIPE.LIFE, S.LIFE);
  else bits[b + GPU_RECIPE.LIFE] = 0x7c00; // endless: a half float's infinity, no span
  setRange(S.DELAY, cfg.delay, 0);
  packRange(bits, b + GPU_RECIPE.DELAY, S.DELAY);

  // The floor: the keys every particle of the call shares; each one's bounces go over them.
  let floor = 0;
  if (heighted) {
    if (cfg.stayOnTheFloor) floor |= GPU_FLOOR.STAY;
    if (cfg.despawnOnGroundContact) floor |= GPU_FLOOR.DESPAWN;
    const fade = cfg.fadeOnTheFloor;
    if (fade) floor |= Math.min(GPU_FLOOR.FADE_MASK, Math.max(1, Math.round(fade / GPU_FLOOR.FADE_MS)));
    if (cfg.bounces !== undefined && cfg.bounces !== null) {
      bits[b + GPU_RECIPE.BOUNCE_SPANS] = 0;
      floor |= packBounces(cfg, bits, b);
      if (bits[b + GPU_RECIPE.BOUNCE_SPANS] !== 0) has |= GPU_RECIPE_HAS.BOUNCE_SPANS;
    }
  }
  bits[b + GPU_RECIPE.FLOOR] = floor;

  // Over its life: the scale, the alpha, the tint, the turn and the spin.
  let eases = heighted ? GPU_FLAG.HEIGHTED : 0;
  if (cfg.flipX) eases |= GPU_FLAG.FLIP_X;
  if (cfg.flipY) eases |= GPU_FLAG.FLIP_Y;
  const twoScales = cfg.scale == null && cfg.scaleX != null && cfg.scaleY != null;
  const scaleX = setOverLife(S.SCALE_X, S.SCALE_X_TO, twoScales ? cfg.scaleX : cfg.scale ?? cfg.scaleX ?? cfg.scaleY, 1);
  packRange(bits, b + GPU_RECIPE.SCALE_X, S.SCALE_X);
  if (scaleX >= TWEEN) {
    has |= GPU_RECIPE_HAS.SCALE_X_TO;
    packRange(bits, b + GPU_RECIPE.SCALE_X_TO, S.SCALE_X_TO);
  }
  let scaleY = scaleX;
  if (twoScales) {
    has |= GPU_RECIPE_HAS.SCALE_Y;
    scaleY = setOverLife(S.SCALE_Y, S.SCALE_Y_TO, cfg.scaleY, 1);
    packRange(bits, b + GPU_RECIPE.SCALE_Y, S.SCALE_Y);
    if (scaleY >= TWEEN) {
      has |= GPU_RECIPE_HAS.SCALE_Y_TO;
      packRange(bits, b + GPU_RECIPE.SCALE_Y_TO, S.SCALE_Y_TO);
    }
  }
  const alpha = setOverLife(S.ALPHA, S.ALPHA_TO, cfg.alpha, 1);
  packRange(bits, b + GPU_RECIPE.ALPHA, S.ALPHA);
  if (alpha >= TWEEN) {
    has |= GPU_RECIPE_HAS.ALPHA_TO;
    packRange(bits, b + GPU_RECIPE.ALPHA_TO, S.ALPHA_TO);
  }
  const tint = cfg.tint;
  let tintEase = PARTICLE_EASE.LERP;
  if (tint !== undefined && tint !== null && typeof tint !== 'number' && isFromToObject(tint)) {
    has |= GPU_RECIPE_HAS.TINT_TO;
    tintEase = resolveEaseId(tint.ease);
    packTint(bits, b + GPU_RECIPE.TINT, tint.from ?? tint.start);
    packTint(bits, b + GPU_RECIPE.TINT_TO, tint.to ?? tint.end);
  } else {
    packTint(bits, b + GPU_RECIPE.TINT, tint);
  }
  if ((cfg.rotation !== undefined && cfg.rotation !== null) || (cfg.angularVelocity !== undefined && cfg.angularVelocity !== null)) {
    has |= GPU_RECIPE_HAS.TURNS;
    const rotation = setOverLife(S.ROT, S.ROT_TO, cfg.rotation, 0);
    const spin = setOverLife(S.SPIN, S.SPIN_TO, cfg.angularVelocity, 0);
    packRange(bits, b + GPU_RECIPE.ROT, S.ROT);
    packRange(bits, b + GPU_RECIPE.SPIN, S.SPIN);
    if (rotation >= TWEEN) {
      has |= GPU_RECIPE_HAS.ROT_TO;
      packRange(bits, b + GPU_RECIPE.ROT_TO, S.ROT_TO);
    }
    if (spin >= TWEEN) {
      has |= GPU_RECIPE_HAS.SPIN_TO;
      packRange(bits, b + GPU_RECIPE.SPIN_TO, S.SPIN_TO);
    }
    eases |= ((rotation & 15) << PARTICLE_EASE_SHIFT.ROT) | ((spin & 15) << PARTICLE_EASE_SHIFT.ANGULAR_VELOCITY);
  }
  eases |= ((scaleX & 15) << PARTICLE_EASE_SHIFT.SCALEX) | ((scaleY & 15) << PARTICLE_EASE_SHIFT.SCALEY);
  eases |= ((alpha & 15) << PARTICLE_EASE_SHIFT.ALPHA) | (tintEase << PARTICLE_EASE_SHIFT.TINT);

  const frames = resolveFrames(cfg);
  if (frames > 1) {
    has |= GPU_RECIPE_HAS.FRAMES;
    if (cfg.anim === 'random') has |= GPU_RECIPE_HAS.FRAME_PICK;
    eases |= (frames - 1) << GPU_FLAG.FRAMES_SHIFT;
    for (let f = frames; f < GPU_MAX_FRAMES; f++) FRAME_IDS[f] = 0;
    bits[b + GPU_RECIPE.FRAME_1] = FRAME_IDS[1];
    bits[b + GPU_RECIPE.FRAMES_23] = FRAME_IDS[2] | (FRAME_IDS[3] << 16);
    bits[b + GPU_RECIPE.FRAMES_45] = FRAME_IDS[4] | (FRAME_IDS[5] << 16);
    bits[b + GPU_RECIPE.FRAMES_67] = FRAME_IDS[6] | (FRAME_IDS[7] << 16);
  }
  bits[b + GPU_RECIPE.EASES] = eases;
  bits[b + GPU_RECIPE.FRAME_0_HAS] = FRAME_IDS[0] | (has << 16);

  const overshoots = overshoot(scaleX & 15) || overshoot(scaleY & 15);
  placeCall(ring.calls, row * GPU_CALL_WORDS, has, heighted, floor, frames, overshoots, info);
}

/** Whether an ease leaves 0 to 1 on the way. */
function overshoot(ease) {
  return ease === PARTICLE_EASE.BACK_IN || ease === PARTICLE_EASE.BACK_OUT || ease === PARTICLE_EASE.BACK_INOUT;
}

/**
 * The call's end and its box from the ranges, at `c` of the ring's calls: every particle inside them, whatever it draws,
 * and neither tight. What a range cannot say costs no more than a draw of nothing; a particle outside would blink.
 */
function placeCall(calls, c, has, heighted, floor, frames, overshoots, info) {
  const gravity = PULL[0];
  const drag = LEAST[S.DRAG];
  const dragged = drag >= GPU_FLIGHT.DRAG_MIN;
  // An endless life is a long one: the box stays a number.
  const life = Math.min((GREATEST[S.LIFE] * LIFE_MS) / GPU_FRAME_MS, 1e6);
  // A heighted one, the least and the most of its height and its climb. (Thrown down counts as thrown up: the floor may
  // send it back.)
  const z = heighted ? Math.max(0, GREATEST[S.Z]) : 0;
  const rise = heighted ? Math.max(Math.abs(LEAST[S.VZ]), Math.abs(GREATEST[S.VZ])) : 0;
  let moving = life; // the frames until the last of them is still
  if (heighted && gravity > 0 && !dragged) {
    // The fall from the top, and the bounces, each at most its share of the speed before it.
    const fall = Math.sqrt(rise * rise + 2 * gravity * z) + gravity;
    let flights = (rise + fall) / gravity + 2;
    const bouncing = (has & GPU_RECIPE_HAS.BOUNCE_SPANS) !== 0 || (floor & (GPU_FLOOR.MAX_BOUNCES << GPU_FLOOR.BOUNCES_SHIFT)) !== 0;
    const bounces = bouncing ? wholeOf(GREATEST, S.BOUNCES, GPU_FLOOR.MAX_BOUNCES) : 0;
    const share = bouncing ? wholeOf(GREATEST, S.BOUNCINESS, GPU_FLOOR.SHARE_ONE) / GPU_FLOOR.SHARE_ONE : 0;
    let speed = fall;
    for (let k = 0; k < bounces; k++) {
      speed = (speed + gravity) * share;
      flights += (2 * speed) / gravity + 1;
    }
    moving = Math.min(life, flights);
  }
  // The frames of travel at the speed it was born with.
  const reach = dragged ? (1 - Math.exp(-drag * life)) / drag : moving;
  // The most gravity moves it, either way.
  const pull = gravity < 0 ? -gravity : gravity;
  const free = (pull * (life * life + life)) / 2;
  const pulled = dragged ? Math.min(free, (pull / drag) * life) : free;

  let left;
  let right;
  let up; // speeds, y down: the fastest each way
  let down;
  if ((has & GPU_RECIPE_HAS.AIMED) !== 0) {
    const fastest = Math.max(Math.abs(LEAST[S.SPEED]), Math.abs(GREATEST[S.SPEED])) * PULL[1];
    left = fastest;
    right = fastest;
    up = fastest;
    down = fastest;
  } else {
    left = Math.max(0, -LEAST[S.SPEED]);
    right = Math.max(0, GREATEST[S.SPEED]);
    up = Math.max(0, -LEAST[S.TURN]);
    down = Math.max(0, GREATEST[S.TURN]);
  }
  let above = up * reach;
  let below = down * reach;
  if (heighted) {
    const climb = gravity > 0 ? Math.min(rise * reach, (rise * rise) / (2 * gravity)) : rise * reach + pulled;
    above += (z + climb) * info.heightScaleY;
  } else if (gravity > 0) {
    above = Math.min(above, (up * up) / (2 * gravity));
    below += pulled;
  } else {
    above += pulled;
  }

  let half = 0;
  for (let f = 0; f < frames; f++) {
    const size = SpriteSheetRegistry.textureSizeOf(FRAME_IDS[f]);
    const diagonal = size !== null ? Math.sqrt(size.w * size.w + size.h * size.h) / 2 : UNKNOWN_HALF_DIAGONAL;
    if (diagonal > half) half = diagonal;
  }
  let scale = Math.max(Math.abs(LEAST[S.SCALE_X]), Math.abs(GREATEST[S.SCALE_X]));
  if ((has & GPU_RECIPE_HAS.SCALE_X_TO) !== 0) scale = Math.max(scale, Math.abs(LEAST[S.SCALE_X_TO]), Math.abs(GREATEST[S.SCALE_X_TO]));
  if ((has & GPU_RECIPE_HAS.SCALE_Y) !== 0) scale = Math.max(scale, Math.abs(LEAST[S.SCALE_Y]), Math.abs(GREATEST[S.SCALE_Y]));
  if ((has & GPU_RECIPE_HAS.SCALE_Y_TO) !== 0) scale = Math.max(scale, Math.abs(LEAST[S.SCALE_Y_TO]), Math.abs(GREATEST[S.SCALE_Y_TO]));
  // A BACK ease takes a scale a tenth of the way past either end: a fifth of the larger one, from -s to s.
  half *= overshoots ? scale * 1.21 : scale;

  const delay = Math.max(0, GREATEST[S.DELAY]) * LIFE_MS;
  // Those that leave at the floor are gone with the last flight.
  const leaves = (floor & (GPU_FLOOR.STAY | GPU_FLOOR.DESPAWN)) !== 0;
  const end = leaves ? Math.min(life, moving + GPU_STAMP_HOLD_FRAMES) : life;
  calls[c + GPU_CALL.END_F] = GREATEST[S.LIFE] < 65504 || end < life ? GPU_CALL_BIRTH[0] + delay + end * GPU_FRAME_MS + 1 : Infinity;
  calls[c + GPU_CALL.MIN_X_F] = LEAST[S.X] - left * reach - half;
  calls[c + GPU_CALL.MAX_X_F] = GREATEST[S.X] + right * reach + half;
  calls[c + GPU_CALL.MIN_Y_F] = LEAST[S.Y] - above - half;
  calls[c + GPU_CALL.MAX_Y_F] = GREATEST[S.Y] + below + half;
}

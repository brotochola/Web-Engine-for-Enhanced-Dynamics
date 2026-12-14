// An emit's config compiled: the recipe its particles' numbers are drawn from (gpuParticleLayout.js), in the GPU's own
// units, and the numbers a call's end and box are worked out from. A literal emit compiles its config into one effect
// every call; a preset has an effect of its own, compiled once. gpuCallRow.js writes a call from it.
//
// A config is in the engine's units (px, ms, px/s, px/s², 1/s, radians, rad/s); the recipe counts in frames of
// GPU_FRAME_MS and spins in rad/ms. The compile is the one place a value goes from the first to the second (UNIT): nothing
// converts per emit of a preset, per particle or per frame.
//
// A compile makes no garbage: the config is read once, into typed arrays.

import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { scratch64 } from './emitArgs.js';
import { PARTICLE_EASE } from '../util/configDefaults.js';
import {
  GPU_FLAG,
  GPU_FLIGHT,
  GPU_FLOOR,
  GPU_FRAME_MS,
  GPU_MAX_FRAMES,
  GPU_RECIPE,
  GPU_RECIPE_HAS,
  GPU_RECIPE_UNIT,
  GPU_RECIPE_WORDS,
  GPU_STREAK,
  gpuLightBits,
} from '../util/gpuParticleLayout.js';
import { PARTICLE_EASE_SHIFT, isFromToObject, resolveEaseId } from '../util/particleTween.js';

const { LIFE_MS, SPAN_PX } = GPU_RECIPE_UNIT;
/** A frame of the recipe's, in seconds: px/s times it is px/frame. */
const FRAME_S = GPU_FRAME_MS / 1000;
/** px/s² times it is px/frame². */
const GRAVITY_UNIT = FRAME_S * FRAME_S;
/** The gravity of a config with height that gives none, px/s²: the 0.15 px a frame² it was, rounded (0.04 % more). */
const DEFAULT_GRAVITY = 540;

/** An effect's ranges: the least and the greatest value a particle draws of each key. */
export const RANGE = Object.freeze({
  X: 0, Y: 1, SPEED: 2, SPREAD: 3, ANGLE: 4, VX: 5, VY: 6, Z: 7, VZ: 8, DRAG: 9, LIFE: 10, DELAY: 11,
  SCALE_X: 12, SCALE_X_TO: 13, SCALE_Y: 14, SCALE_Y_TO: 15, ALPHA: 16, ALPHA_TO: 17,
  ROT: 18, ROT_TO: 19, SPIN: 20, SPIN_TO: 21, BOUNCES: 22, BOUNCINESS: 23, FRICTION: 24,
});
const RANGES = 25;

/** What a key's values are multiplied by: emit's units to the recipe's. The angles are radians in both (1). */
const UNIT = scratch64(RANGES).fill(1);
for (const moving of [RANGE.SPEED, RANGE.VX, RANGE.VY, RANGE.VZ]) UNIT[moving] = FRAME_S; // px/s to px/frame
UNIT[RANGE.DRAG] = FRAME_S; // 1/s to 1/frame
UNIT[RANGE.LIFE] = 1 / LIFE_MS;
UNIT[RANGE.DELAY] = 1 / LIFE_MS;
UNIT[RANGE.SPIN] = 1 / 1000; // rad/s to rad/ms
UNIT[RANGE.SPIN_TO] = 1 / 1000;
UNIT[RANGE.BOUNCINESS] = GPU_FLOOR.SHARE_ONE;
UNIT[RANGE.FRICTION] = GPU_FLOOR.SHARE_ONE;

/** The recipe's word each range goes to. */
const WORD = new Uint8Array(RANGES);
WORD[RANGE.SPEED] = GPU_RECIPE.SPEED;
WORD[RANGE.SPREAD] = GPU_RECIPE.TURN;
WORD[RANGE.ANGLE] = GPU_RECIPE.TURN;
WORD[RANGE.VX] = GPU_RECIPE.SPEED;
WORD[RANGE.VY] = GPU_RECIPE.TURN;
for (const key of ['Z', 'VZ', 'DRAG', 'LIFE', 'DELAY', 'SCALE_X', 'SCALE_X_TO', 'SCALE_Y', 'SCALE_Y_TO', 'ALPHA', 'ALPHA_TO', 'ROT',
  'ROT_TO', 'SPIN', 'SPIN_TO']) WORD[RANGE[key]] = GPU_RECIPE[key];

/** What else a call's count, end and box take (GpuEffect.box). */
export const BOX = Object.freeze({
  COUNT: 0, COUNT_TO: 1, // what `count` is drawn between
  GRAVITY: 2, // px/frame², the recipe's
  HEADING: 3, // the length of (dirX, dirY)
  LIFE: 4, // frames, at the longest
  REACH: 5, // frames of travel at the speed it was born with, for those no floor stops
  PULLED: 6, // px the gravity moves it at the most, either way
  BOUNCES: 7, BOUNCINESS: 8, // at the most; the bounciness a share
  HALF: 9, // half the sprite's diagonal at its largest, px
  DELAY: 10, // ms, at the longest
  LIGHT: 11, // the radius of the light, px, at the largest
  LINE_X: 12, LINE_Y: 13, // toX and toY from x and y, for those spread along a line
  FACING: 14, // rad: rotC and rotS, when its recipe has no room for them
});
const BOX_NUMBERS = 15;

/**
 * Two numbers times HALF_SCALE, for packPair: a float that much smaller has a half's exponent in its own bits, so the
 * half is those bits shifted.
 */
export const PAIR = new Float32Array(2);
export const HALF_SCALE = 2 ** -112;
const PAIR_BITS = new Int32Array(PAIR.buffer);
const HALF_MAX = 0x7bff;

/** PAIR as words[at]: two half floats, each to the nearest; past the largest half, the largest. */
export function packPair(words, at) {
  const a = PAIR_BITS[0];
  const b = PAIR_BITS[1];
  let low = ((a & 0x7fffffff) + 0x1000) >>> 13;
  if (low > HALF_MAX) low = HALF_MAX;
  let high = ((b & 0x7fffffff) + 0x1000) >>> 13;
  if (high > HALF_MAX) high = HALF_MAX;
  words[at] = ((a >>> 16) & 0x8000) | low | ((((b >>> 16) & 0x8000) | high) << 16);
}

/** Range s from a key's value: a number, or the { min, max } each particle draws from. */
function readRange(effect, s, value, def) {
  let low;
  let high;
  if (typeof value === 'number') {
    low = value;
    high = value;
  } else if (value === undefined || value === null) {
    low = def;
    high = def;
  } else {
    const min = value.min ?? def;
    const max = value.max ?? def;
    low = min < max ? min : max;
    high = min < max ? max : min;
  }
  const unit = UNIT[s];
  effect.low[s] = low * unit;
  effect.high[s] = high * unit;
}

/** Range s into its word of the recipe: its low end and its span. */
function packRange(effect, s) {
  const low = effect.low[s];
  PAIR[0] = low * HALF_SCALE;
  PAIR[1] = (effect.high[s] - low) * HALF_SCALE;
  packPair(effect.words, effect.at + WORD[s]);
}

/**
 * A key's range, read and packed. Most keys of a config are one number or not there: those come first, each with its word
 * at once (readRange and packRange are the same for a range).
 */
function range(effect, s, value, def) {
  if (typeof value === 'number') {
    const only = value * UNIT[s];
    effect.low[s] = only;
    effect.high[s] = only;
    PAIR[0] = only * HALF_SCALE;
    const bits = PAIR_BITS[0];
    const half = ((bits & 0x7fffffff) + 0x1000) >>> 13;
    effect.words[effect.at + WORD[s]] = ((bits >>> 16) & 0x8000) | (half > HALF_MAX ? HALF_MAX : half);
  } else if (value === undefined && def === 0) {
    effect.low[s] = 0;
    effect.high[s] = 0;
    effect.words[effect.at + WORD[s]] = 0;
  } else {
    readRange(effect, s, value, def);
    packRange(effect, s);
  }
}

/** overLife's answer: a tween, over its ease. */
const TWEEN = 16;

/** A key that may change over a particle's life: its range at birth, and with { from, to } its range at the end. */
function overLife(effect, from, to, value, def) {
  if (value !== undefined && value !== null && typeof value !== 'number' && isFromToObject(value)) {
    range(effect, from, value.from ?? value.start ?? def, def);
    range(effect, to, value.to ?? value.end ?? def, def);
    return TWEEN | resolveEaseId(value.ease);
  }
  range(effect, from, value, def);
  return PARTICLE_EASE.LERP;
}

/** Range s, of rotations, counted from BOX.FACING. */
function turnRange(effect, s) {
  effect.low[s] += effect.box[BOX.FACING];
  effect.high[s] += effect.box[BOX.FACING];
  packRange(effect, s);
}

/** Whether an ease leaves 0 to 1 on the way. */
function overshoots(ease) {
  return ease === PARTICLE_EASE.BACK_IN || ease === PARTICLE_EASE.BACK_OUT || ease === PARTICLE_EASE.BACK_INOUT;
}

/** A tint, or the { min, max } it is drawn between, at `at`. */
function packTint(words, at, value) {
  if (value === undefined || value === null || typeof value === 'number') {
    const color = value ?? 0xffffff;
    words[at] = color & 0xffffff;
    words[at + 1] = color & 0xffffff;
  } else {
    words[at] = (value.min ?? 0xffffff) & 0xffffff;
    words[at + 1] = (value.max ?? 0xffffff) & 0xffffff;
  }
}

/** The light's radius, over the two tints at `at`. */
function packLight(effect, at, value) {
  const { words, box } = effect;
  const least = typeof value === 'number' ? value : value.min ?? 0;
  const most = typeof value === 'number' ? value : value.max ?? 0;
  words[at] |= gpuLightBits(Math.min(least, most)) << 24;
  words[at + 1] |= gpuLightBits(Math.max(least, most)) << 24;
  box[BOX.LIGHT] = Math.max(least, most);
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
function packBounces(effect, cfg) {
  const { low, high, words, at, box } = effect;
  readRange(effect, RANGE.BOUNCES, cfg.bounces, 0);
  const most = wholeOf(high, RANGE.BOUNCES, GPU_FLOOR.MAX_BOUNCES);
  if (most === 0) return 0;
  readRange(effect, RANGE.BOUNCINESS, cfg.bounciness, 0.5);
  readRange(effect, RANGE.FRICTION, cfg.bounceFriction, 0.7);
  const bounces = wholeOf(low, RANGE.BOUNCES, GPU_FLOOR.MAX_BOUNCES);
  const bounciness = wholeOf(low, RANGE.BOUNCINESS, GPU_FLOOR.SHARE_ONE);
  const friction = wholeOf(low, RANGE.FRICTION, GPU_FLOOR.SHARE_ONE);
  const bounciest = wholeOf(high, RANGE.BOUNCINESS, GPU_FLOOR.SHARE_ONE);
  box[BOX.BOUNCES] = most;
  box[BOX.BOUNCINESS] = bounciest / GPU_FLOOR.SHARE_ONE;
  words[at + GPU_RECIPE.BOUNCE_SPANS] =
    ((most - bounces) << GPU_FLOOR.BOUNCES_SHIFT) |
    ((bounciest - bounciness) << GPU_FLOOR.BOUNCINESS_SHIFT) |
    ((wholeOf(high, RANGE.FRICTION, GPU_FLOOR.SHARE_ONE) - friction) << GPU_FLOOR.FRICTION_SHIFT);
  return (bounces << GPU_FLOOR.BOUNCES_SHIFT) | (bounciness << GPU_FLOOR.BOUNCINESS_SHIFT) | (friction << GPU_FLOOR.FRICTION_SHIFT);
}

/** Half the diagonal of a frame whose size is not known, px per unit of scale. */
const UNKNOWN_HALF_DIAGONAL = 32;
/** The frames of the config being compiled, and half the diagonal of the largest. */
const FRAME_IDS = new Uint16Array(GPU_MAX_FRAMES);
const FRAME_HALF = scratch64(1);
/** The last texture asked for by its name alone: calls in a row mostly have the same one. */
const lastTexture = { known: false, atlas: null, name: '', id: 0 };

function frameHalf(id) {
  const size = SpriteSheetRegistry.textureSizeOf(id);
  FRAME_HALF[0] = Math.max(FRAME_HALF[0], size !== null ? Math.sqrt(size.w * size.w + size.h * size.h) / 2 : UNKNOWN_HALF_DIAGONAL);
}

/** The ids of `cfg`'s frames, or of its list of textures (animation indices), into FRAME_IDS; how many, 1 of them 0 for none. */
function resolveFrames(cfg) {
  const { spritesheet, animation, frame, texture } = cfg;
  if (!spritesheet || animation === undefined) {
    if (Array.isArray(texture)) return resolveTextures(texture);
    const { atlas } = SpriteSheetRegistry;
    if (lastTexture.known && texture === lastTexture.name && atlas === lastTexture.atlas) {
      FRAME_IDS[0] = lastTexture.id;
      return 1;
    }
    FRAME_IDS[0] = texture ? SpriteSheetRegistry.getTextureId(texture) : 0;
    FRAME_HALF[0] = 0;
    frameHalf(FRAME_IDS[0]);
    lastTexture.known = true;
    lastTexture.atlas = atlas;
    lastTexture.name = texture;
    lastTexture.id = FRAME_IDS[0];
    return 1;
  }
  lastTexture.known = false;
  FRAME_HALF[0] = 0;
  const many = Array.isArray(frame);
  let count = 0;
  for (let f = 0; f < (many ? frame.length : 1) && count < GPU_MAX_FRAMES; f++) {
    const name = SpriteSheetRegistry.getFrameName(spritesheet, animation, many ? frame[f] : frame ?? 0);
    if (name) FRAME_IDS[count++] = SpriteSheetRegistry.getTextureId(name);
  }
  if (count === 0) FRAME_IDS[count++] = 0;
  for (let f = 0; f < count; f++) frameHalf(FRAME_IDS[f]);
  return count;
}

/** resolveFrames for a list of textures, each particle's one of them. */
function resolveTextures(names) {
  lastTexture.known = false;
  FRAME_HALF[0] = 0;
  const count = Math.min(names.length, GPU_MAX_FRAMES);
  for (let f = 0; f < count; f++) {
    FRAME_IDS[f] = SpriteSheetRegistry.getTextureId(names[f]);
    frameHalf(FRAME_IDS[f]);
  }
  if (count > 0) return count;
  FRAME_IDS[0] = 0;
  return 1;
}

/** One compiled config. The recipe's words are the GPU's, but the place, the birth and the seed, which a call writes. */
export class GpuEffect {
  constructor() {
    const memory = new ArrayBuffer(GPU_RECIPE_WORDS * 4 + (RANGES * 2 + BOX_NUMBERS) * 8);
    /** Its recipe, from word `at` of these on: its own memory, or the row of the ring it is compiled in (compileInto). */
    this.words = new Uint32Array(memory, 0, GPU_RECIPE_WORDS);
    this.floats = new Float32Array(memory, 0, GPU_RECIPE_WORDS);
    this.at = 0;
    /** The ranges by RANGE, in the recipe's units. */
    this.low = new Float64Array(memory, GPU_RECIPE_WORDS * 4, RANGES);
    this.high = new Float64Array(memory, GPU_RECIPE_WORDS * 4 + RANGES * 8, RANGES);
    this.box = new Float64Array(memory, GPU_RECIPE_WORDS * 4 + RANGES * 16, BOX_NUMBERS);
    /** How many of its words the particles read. */
    this.used = 0;
    this.heighted = false;
    /** All of it comes down to the floor: heighted, pulled down, and no drag. */
    this.falls = false;
    /** It is gone once it is at the floor (stayOnTheFloor, despawnOnGroundContact). */
    this.leaves = false;
    /** It has a `speed`, so an emit that gives a heading throws it along it. */
    this.hasSpeed = false;
    /** faceDirection: an emit that gives a heading turns it there, speed or none. */
    this.faces = false;
    /** Its particles stand along a line (toX, toY). */
    this.along = false;
    /** The spread's two half floats, for an emit that gives a heading over an angleXY. */
    this.spreadLow = 0;
    this.spreadSpan = 0;
  }

  /** compile() in the row of `ring` the call is about to take, so a literal emit has nothing to copy. */
  compileInto(ring, row, cfg) {
    this.words = ring.recipeBits;
    this.floats = ring.recipes;
    this.at = row * GPU_RECIPE_WORDS;
    this.compile(cfg);
  }

  /** @param {object} cfg emit's config */
  compile(cfg) {
    const { words, floats, at, low, high, box } = this;
    const heighted = cfg.flat !== true;
    this.heighted = heighted;

    const count = cfg.count;
    if (count === undefined || count === null || typeof count === 'number') {
      box[BOX.COUNT] = count ?? 1;
      box[BOX.COUNT_TO] = count ?? 1;
    } else {
      box[BOX.COUNT] = count.min ?? 1;
      box[BOX.COUNT_TO] = count.max ?? 1;
    }

    readRange(this, RANGE.X, cfg.x, 0);
    readRange(this, RANGE.Y, cfg.y, 0);
    this.along = cfg.toX !== undefined || cfg.toY !== undefined;
    if (this.along) {
      this._compileLine(cfg);
    } else {
      PAIR[0] = (high[RANGE.X] - low[RANGE.X]) * (HALF_SCALE / SPAN_PX);
      PAIR[1] = (high[RANGE.Y] - low[RANGE.Y]) * (HALF_SCALE / SPAN_PX);
      packPair(words, at + GPU_RECIPE.SPAN_XY);
    }

    let has = this._compileVelocity(cfg);
    if (this.along) has |= GPU_RECIPE_HAS.LINE;
    has |= this._compileFacing(cfg, (has & GPU_RECIPE_HAS.AIMED) !== 0);
    const turned = box[BOX.FACING] !== 0;
    range(this, RANGE.Z, heighted ? cfg.z : 0, 0);
    range(this, RANGE.VZ, heighted ? cfg.vz : 0, 0);
    const gravity = (cfg.gravity ?? (heighted ? DEFAULT_GRAVITY : 0)) * GRAVITY_UNIT;
    box[BOX.GRAVITY] = gravity;
    floats[at + GPU_RECIPE.GRAVITY_F] = gravity;
    range(this, RANGE.DRAG, cfg.drag, 0);
    range(this, RANGE.LIFE, cfg.lifespan, 1000);
    if (high[RANGE.LIFE] >= 65504) words[at + GPU_RECIPE.LIFE] = 0x7c00; // endless: a half float's infinity, no span
    else if (!(high[RANGE.LIFE] > 0)) this._endAtOnce();
    range(this, RANGE.DELAY, cfg.delay, 0);

    let floor = 0;
    box[BOX.BOUNCES] = 0;
    if (heighted) {
      if (cfg.stayOnTheFloor) floor |= GPU_FLOOR.STAY;
      if (cfg.despawnOnGroundContact) floor |= GPU_FLOOR.DESPAWN;
      const fade = cfg.fadeOnTheFloor;
      if (fade) floor |= Math.min(GPU_FLOOR.FADE_MASK, Math.max(1, Math.round(fade / GPU_FLOOR.FADE_MS)));
      if (cfg.bounces !== undefined && cfg.bounces !== null) {
        words[at + GPU_RECIPE.BOUNCE_SPANS] = 0;
        floor |= packBounces(this, cfg);
        if (words[at + GPU_RECIPE.BOUNCE_SPANS] !== 0) has |= GPU_RECIPE_HAS.BOUNCE_SPANS;
      }
    }
    words[at + GPU_RECIPE.FLOOR] = floor;
    this.leaves = (floor & (GPU_FLOOR.STAY | GPU_FLOOR.DESPAWN)) !== 0;

    // Over its life: the scale, the alpha, the tint, the turn and the spin.
    let eases = heighted ? GPU_FLAG.HEIGHTED : 0;
    if (cfg.flipX) eases |= GPU_FLAG.FLIP_X;
    if (cfg.flipY) eases |= GPU_FLAG.FLIP_Y;
    if (cfg.blendMode === 1) eases |= GPU_FLAG.DECAL_MULTIPLIES;
    const scale = cfg.scale;
    const ownX = cfg.scaleX;
    const ownY = cfg.scaleY;
    const twoScales = scale == null && ownX != null && ownY != null;
    const scaleX = overLife(this, RANGE.SCALE_X, RANGE.SCALE_X_TO, twoScales ? ownX : scale ?? ownX ?? ownY, 1);
    let scaleY = scaleX;
    let most = Math.max(Math.abs(low[RANGE.SCALE_X]), Math.abs(high[RANGE.SCALE_X]));
    if (scaleX >= TWEEN) {
      has |= GPU_RECIPE_HAS.SCALE_X_TO;
      most = Math.max(most, Math.abs(low[RANGE.SCALE_X_TO]), Math.abs(high[RANGE.SCALE_X_TO]));
    }
    if (twoScales) {
      has |= GPU_RECIPE_HAS.SCALE_Y;
      scaleY = overLife(this, RANGE.SCALE_Y, RANGE.SCALE_Y_TO, ownY, 1);
      most = Math.max(most, Math.abs(low[RANGE.SCALE_Y]), Math.abs(high[RANGE.SCALE_Y]));
      if (scaleY >= TWEEN) {
        has |= GPU_RECIPE_HAS.SCALE_Y_TO;
        most = Math.max(most, Math.abs(low[RANGE.SCALE_Y_TO]), Math.abs(high[RANGE.SCALE_Y_TO]));
      }
    }
    const alpha = overLife(this, RANGE.ALPHA, RANGE.ALPHA_TO, cfg.alpha, 1);
    if (alpha >= TWEEN) has |= GPU_RECIPE_HAS.ALPHA_TO;
    const tint = cfg.tint;
    let tintEase = PARTICLE_EASE.LERP;
    if (tint !== undefined && tint !== null && typeof tint !== 'number' && isFromToObject(tint)) {
      has |= GPU_RECIPE_HAS.TINT_TO;
      tintEase = resolveEaseId(tint.ease);
      packTint(words, at + GPU_RECIPE.TINT, tint.from ?? tint.start);
      packTint(words, at + GPU_RECIPE.TINT_TO, tint.to ?? tint.end);
    } else {
      packTint(words, at + GPU_RECIPE.TINT, tint);
    }
    box[BOX.LIGHT] = 0;
    if (cfg.lightRadius !== undefined && cfg.lightRadius !== null) packLight(this, at + GPU_RECIPE.TINT, cfg.lightRadius);
    const rotation = cfg.rotation;
    const spin = cfg.angularVelocity;
    this.used = GPU_RECIPE.ROT;
    if (turned || (rotation !== undefined && rotation !== null) || (spin !== undefined && spin !== null)) {
      has |= GPU_RECIPE_HAS.TURNS;
      this.used = GPU_RECIPE.FRAMES_23;
      const turns = overLife(this, RANGE.ROT, RANGE.ROT_TO, rotation, 0);
      const spins = overLife(this, RANGE.SPIN, RANGE.SPIN_TO, spin, 0);
      if (turned) turnRange(this, RANGE.ROT);
      if (turns >= TWEEN) {
        has |= GPU_RECIPE_HAS.ROT_TO;
        if (turned) turnRange(this, RANGE.ROT_TO);
      }
      if (spins >= TWEEN) has |= GPU_RECIPE_HAS.SPIN_TO;
      eases |= ((turns & 15) << PARTICLE_EASE_SHIFT.ROT) | ((spins & 15) << PARTICLE_EASE_SHIFT.ANGULAR_VELOCITY);
    }
    // DX-GPUBULLETS: a streak faces its flight, so the rotation's words are its own.
    const streak = cfg.streakMs;
    if (typeof streak === 'number' && streak > 0) {
      has = (has & ~(GPU_RECIPE_HAS.TURNS | GPU_RECIPE_HAS.ROT_TO | GPU_RECIPE_HAS.SPIN_TO | GPU_RECIPE_HAS.FACE)) | GPU_RECIPE_HAS.STREAK;
      eases &= ~((15 << PARTICLE_EASE_SHIFT.ROT) | (15 << PARTICLE_EASE_SHIFT.ANGULAR_VELOCITY));
      if (this.used < GPU_RECIPE.FRAMES_23) this.used = GPU_RECIPE.FRAMES_23;
      floats[at + GPU_STREAK.STREAK_F] = streak;
    }
    if (cfg.unshaded === true) eases |= GPU_FLAG.UNSHADED;
    eases |= ((scaleX & 15) << PARTICLE_EASE_SHIFT.SCALEX) | ((scaleY & 15) << PARTICLE_EASE_SHIFT.SCALEY);
    eases |= ((alpha & 15) << PARTICLE_EASE_SHIFT.ALPHA) | (tintEase << PARTICLE_EASE_SHIFT.TINT);

    const frames = resolveFrames(cfg);
    if (frames > 1) {
      has |= GPU_RECIPE_HAS.FRAMES;
      this.used = GPU_RECIPE_WORDS;
      // A list of textures is always each particle's own pick.
      if (cfg.anim === 'random' || !cfg.spritesheet || cfg.animation === undefined) has |= GPU_RECIPE_HAS.FRAME_PICK;
      eases |= (frames - 1) << GPU_FLAG.FRAMES_SHIFT;
      for (let f = frames; f < GPU_MAX_FRAMES; f++) FRAME_IDS[f] = 0;
      words[at + GPU_RECIPE.FRAME_1] = FRAME_IDS[1];
      words[at + GPU_RECIPE.FRAMES_23] = FRAME_IDS[2] | (FRAME_IDS[3] << 16);
      words[at + GPU_RECIPE.FRAMES_45] = FRAME_IDS[4] | (FRAME_IDS[5] << 16);
      words[at + GPU_RECIPE.FRAMES_67] = FRAME_IDS[6] | (FRAME_IDS[7] << 16);
    }
    words[at + GPU_RECIPE.EASES] = eases;
    words[at + GPU_RECIPE.FRAME_0_HAS] = FRAME_IDS[0] | (has << 16);
    // A BACK ease takes a scale a tenth of the way past either end: a fifth of the larger one, from -s to s.
    box[BOX.HALF] = FRAME_HALF[0] * (overshoots(scaleX & 15) || overshoots(scaleY & 15) ? most * 1.21 : most);
    this._boundMotion(gravity);
  }

  /** The words of its velocity: a speed along a heading or an angle, or vx and vy. Returns the HAS bits. */
  _compileVelocity(cfg) {
    const { words, at, box } = this;
    const speed = cfg.speed;
    this.hasSpeed = speed !== undefined;
    if (speed !== undefined) {
      const { dirX, dirY, spread, angleXY } = cfg;
      range(this, RANGE.SPEED, speed, 0);
      // A number is how far it may turn either side of the heading; a range, the angle itself.
      if (typeof spread === 'number') {
        this.low[RANGE.SPREAD] = -Math.abs(spread);
        this.high[RANGE.SPREAD] = Math.abs(spread);
        packRange(this, RANGE.SPREAD);
      } else {
        range(this, RANGE.SPREAD, spread, 0);
      }
      this.spreadLow = words[at + GPU_RECIPE.TURN] & 0xffff;
      this.spreadSpan = words[at + GPU_RECIPE.TURN] >>> 16;
      if (dirX != null && dirY != null) {
        PAIR[0] = dirX * HALF_SCALE;
        PAIR[1] = dirY * HALF_SCALE;
        packPair(words, at + GPU_RECIPE.DIR);
        box[BOX.HEADING] = Math.sqrt(dirX * dirX + dirY * dirY);
        return GPU_RECIPE_HAS.AIMED;
      }
      if (angleXY !== undefined) {
        range(this, RANGE.ANGLE, angleXY, 0);
        words[at + GPU_RECIPE.DIR] = 0x3c00; // (1, 0)
        box[BOX.HEADING] = 1;
        return GPU_RECIPE_HAS.AIMED;
      }
    }
    words[at + GPU_RECIPE.DIR] = 0;
    range(this, RANGE.VX, cfg.vx, 0);
    range(this, RANGE.VY, cfg.vy, 0);
    return 0;
  }

  /** Its particles along the line from (x, y) to (toX, toY), each a number: how far it goes. A call writes their steps. */
  _compileLine(cfg) {
    const { low, high, box } = this;
    const x = low[RANGE.X];
    const y = low[RANGE.Y];
    const toX = cfg.toX ?? x;
    const toY = cfg.toY ?? y;
    box[BOX.LINE_X] = toX - x;
    box[BOX.LINE_Y] = toY - y;
    low[RANGE.X] = Math.min(x, toX);
    high[RANGE.X] = Math.max(x, toX);
    low[RANGE.Y] = Math.min(y, toY);
    high[RANGE.Y] = Math.max(y, toY);
  }

  /**
   * Where its particles face, after _compileVelocity: rotC and rotS, or with faceDirection the way each is launched, or
   * dirX and dirY where they have no speed. Its rotation is counted from there. Returns the HAS bit; where DIR is the
   * heading of a speed, rotC and rotS are BOX.FACING, for the rotation to take in.
   */
  _compileFacing(cfg, aimed) {
    const { words, at, box } = this;
    const { rotC, rotS } = cfg;
    const own = rotC !== undefined && rotC !== null && rotS !== undefined && rotS !== null;
    this.faces = !own && !!cfg.faceDirection;
    box[BOX.FACING] = 0;
    if (own && this.hasSpeed) {
      box[BOX.FACING] = Math.atan2(rotS, rotC);
      return 0;
    }
    if (!own && !this.faces) return 0;
    const x = own ? rotC : cfg.dirX;
    const y = own ? rotS : cfg.dirY;
    if (!aimed && x != null && y != null) {
      PAIR[0] = x * HALF_SCALE;
      PAIR[1] = y * HALF_SCALE;
      packPair(words, at + GPU_RECIPE.DIR);
    }
    return GPU_RECIPE_HAS.FACE;
  }

  /** A life that is no number, or under 0, is one of 0: over at once. */
  _endAtOnce() {
    this.low[RANGE.LIFE] = 0;
    this.high[RANGE.LIFE] = 0;
    this.words[this.at + GPU_RECIPE.LIFE] = 0;
  }

  /** The parts of the box no emit changes: how long it moves and how far its gravity takes it. */
  _boundMotion(gravity) {
    const { low, high, box } = this;
    // An endless life is a long one: the box stays a number.
    const life = Math.min((high[RANGE.LIFE] * LIFE_MS) / GPU_FRAME_MS, 1e6);
    const drag = low[RANGE.DRAG];
    const dragged = drag >= GPU_FLIGHT.DRAG_MIN;
    const pull = gravity < 0 ? -gravity : gravity;
    const free = (pull * (life * life + life)) / 2;
    this.falls = this.heighted && gravity > 0 && !(high[RANGE.DRAG] >= GPU_FLIGHT.DRAG_MIN);
    box[BOX.LIFE] = life;
    box[BOX.REACH] = dragged ? (1 - Math.exp(-drag * life)) / drag : life;
    box[BOX.PULLED] = dragged ? Math.min(free, (pull / drag) * life) : free;
    box[BOX.DELAY] = Math.max(0, high[RANGE.DELAY]) * LIFE_MS;
  }
}

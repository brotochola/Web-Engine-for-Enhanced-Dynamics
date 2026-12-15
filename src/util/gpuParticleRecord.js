// GPU particles' numbers drawn from their call's recipe (gpuParticleLayout.js), in JS: what both vertex shaders do for each
// particle they draw (gpuParticle.vert.glsl and .wgsl), for the thread that stamps the decals of those that
// land, and for debugging. The same seed and index give the same numbers, in float32 as the GPU has them.
//
// A call's particles are drawn together, a number at a time: the recipe is read once for all of them, and what it does not
// vary (a range of no width) is not drawn. No double is passed to a call or returned from one.

import {
  GPU_DRAW,
  GPU_FLAG,
  GPU_FLOOR,
  GPU_REC,
  GPU_RECIPE,
  GPU_RECIPE_HAS,
  GPU_RECIPE_UNIT,
  GPU_RECIPE_WORDS,
  GPU_RECORD_FLOATS,
} from './gpuParticleLayout.js';

const { LIFE_MS, SPAN_PX } = GPU_RECIPE_UNIT;
const GOLDEN = 0x9e3779b9 | 0;
const MIX = 0x85ebca6b | 0;
const MIX_2 = 0xc2b2ae35 | 0;
/** A draw's 24 bits to 0 to 1. */
const SHARE = 2 ** -24;
const { fround } = Math;

/** The most particles one call of gpuParticleRecords draws. */
export const GPU_RECORDS_MOST = 128;

/** Half floats of 16 bits to their value, made once: a lookup a half (gpuParticleLandings.js reads the ranges too). */
export const GPU_HALF_VALUES = new Float32Array(1 << 16);
const HALF = GPU_HALF_VALUES;
for (let bits = 0; bits < HALF.length; bits++) {
  const exponent = (bits >> 10) & 31;
  const mantissa = bits & 1023;
  let value = exponent === 0 ? mantissa * 2 ** -24 : (1 + mantissa / 1024) * 2 ** (exponent - 15);
  if (exponent === 31) value = mantissa === 0 ? Infinity : NaN;
  HALF[bits] = bits & 0x8000 ? -value : value;
}

/** What each particle's draws are hashed from, and one draw of them all, 0 to 1. */
const BASES = new Int32Array(GPU_RECORDS_MOST);
const DRAWS = new Float32Array(GPU_RECORDS_MOST);
/** drawPlace's low end: a double on its way to a call. */
const LOW = new Float32Array(1);

/** The call's seed and each index, mixed: the bases of `count` particles from index `from` on. */
function mixBases(seed, from, count) {
  for (let p = 0; p < count; p++) {
    let h = seed ^ Math.imul(from + p, GOLDEN);
    h = Math.imul(h ^ (h >>> 16), MIX);
    h = Math.imul(h ^ (h >>> 13), MIX_2);
    BASES[p] = h ^ (h >>> 16);
  }
}

/** Draw `k` of each particle, into DRAWS. */
function drawAll(k, count) {
  const add = Math.imul(k, GOLDEN);
  for (let p = 0; p < count; p++) {
    const h = (BASES[p] + add) | 0;
    DRAWS[p] = (Math.imul(h ^ (h >>> 15), MIX) >>> 8) * SHARE;
  }
}

/** Each particle's draw `k` in the range of the word `range`, into a field of its record: `o` is the first one's. */
function drawIn(range, k, count, rec, o) {
  const low = HALF[range & 0xffff];
  const span = HALF[range >>> 16];
  if (span === 0) {
    for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) rec[at] = low;
    return;
  }
  drawAll(k, count);
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) rec[at] = low + fround(span * DRAWS[p]);
}

/** Field `to` of each record as its field `from`. */
function copyField(count, rec, from, to) {
  for (let p = 0, at = 0; p < count; p++, at += GPU_RECORD_FLOATS) rec[to + at] = rec[from + at];
}

/** Records whose recipe turns nothing. */
function clearTurns(count, rec, o) {
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) {
    rec[at + GPU_REC.ROT_FROM] = 0;
    rec[at + GPU_REC.ROT_TO] = 0;
    rec[at + GPU_REC.SPIN_FROM] = 0;
    rec[at + GPU_REC.SPIN_TO] = 0;
  }
}

/** Each particle's draw `k` between two tints, into a field of its record: each channel rounded. */
function drawTint(lowBits, highBits, k, count, recBits, o) {
  const low = lowBits & 0xffffff; // the light's radius is over it
  const high = highBits & 0xffffff;
  if (low === high) {
    for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) recBits[at] = low;
    return;
  }
  drawAll(k, count);
  const red = (low >> 16) & 255;
  const green = (low >> 8) & 255;
  const blue = low & 255;
  const redder = ((high >> 16) & 255) - red;
  const greener = ((high >> 8) & 255) - green;
  const bluer = (high & 255) - blue;
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) {
    const t = DRAWS[p];
    recBits[at] = (Math.round(red + redder * t) << 16) | (Math.round(green + greener * t) << 8) | Math.round(blue + bluer * t);
  }
}

/** The ground each particle of a line starts from: as many of its steps on as its index and one more. */
function stepPlace(step, index, count, rec, o) {
  const from = LOW[0];
  const width = HALF[step] * SPAN_PX;
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) rec[at] = from + fround(width * (index + p + 1));
}

/** The ground each particle starts from: the recipe's point, and its share of the span. */
function drawPlace(span, k, count, rec, o) {
  const from = LOW[0];
  const width = HALF[span] * SPAN_PX;
  if (width === 0) {
    for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) rec[at] = from;
    return;
  }
  drawAll(k, count);
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) rec[at] = from + fround(width * DRAWS[p]);
}

/** The speed and the turn in VX and VY, to the velocity along the heading turned. */
function aim(heading, turns, count, rec, o) {
  const dirX = HALF[heading & 0xffff];
  const dirY = HALF[heading >>> 16];
  let c = 1;
  let s = 0;
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) {
    const speed = rec[at + GPU_REC.VX];
    if (turns || p === 0) {
      const turn = rec[at + GPU_REC.VY];
      c = Math.cos(turn);
      s = Math.sin(turn);
    }
    rec[at + GPU_REC.VX] = (dirX * c - dirY * s) * speed;
    rec[at + GPU_REC.VY] = (dirX * s + dirY * c) * speed;
  }
}

/**
 * The rotations from where each particle faces (HAS.FACE), with its speed and turn, or its velocity, still in VX and VY:
 * the heading turned, the recipe's own facing, or where it goes.
 */
function turnToFacing(heading, aimed, count, rec, o) {
  const own = aimed || heading !== 0;
  const x = HALF[heading & 0xffff];
  const y = HALF[heading >>> 16];
  if (own && x === 0 && y === 0) return; // a heading of no length faces nowhere, as in the shaders
  const facing = own ? Math.atan2(y, x) : 0;
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) {
    const angle = aimed ? facing + rec[at + GPU_REC.VY] : own ? facing : Math.atan2(rec[at + GPU_REC.VY], rec[at + GPU_REC.VX]);
    rec[at + GPU_REC.ROT_FROM] += angle;
    rec[at + GPU_REC.ROT_TO] += angle;
  }
}

/** What the draws of the bounces' ranges add to the floor's bits. */
function drawBounces(more, count, recBits, o) {
  for (let range = 0; range < 3; range++) {
    const shift = range === 0 ? GPU_FLOOR.BOUNCES_SHIFT : range === 1 ? GPU_FLOOR.BOUNCINESS_SHIFT : GPU_FLOOR.FRICTION_SHIFT;
    const span = (more >>> shift) & (range === 0 ? GPU_FLOOR.MAX_BOUNCES : GPU_FLOOR.SHARE_MASK);
    if (span === 0) continue;
    drawAll(GPU_DRAW.BOUNCES + range, count);
    for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) recBits[at] += Math.floor(span * DRAWS[p] + 0.5) << shift;
  }
}

/** One of the recipe's frames for each particle, kept for its whole life. */
function pickFrames(count, recBits, o) {
  drawAll(GPU_DRAW.FRAME, count);
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) {
    const eases = recBits[at + GPU_REC.EASES_T];
    const pick = Math.floor((((eases & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT) + 1) * DRAWS[p]);
    const pair = recBits[at + GPU_REC.TEX01_T + (pick >> 1)];
    recBits[at + GPU_REC.TEX01_T] = pick & 1 ? pair >>> 16 : pair & 0xffff;
    recBits[at + GPU_REC.EASES_T] = eases & ~GPU_FLAG.FRAMES_MASK;
  }
}

/**
 * Particles `from` to `from + count` of the call in row `row`, as records (GPU_REC) from float `o` of `rec` on.
 * @param {{ recipes: Float32Array, recipeBits: Uint32Array }} ring one of GpuParticles' rings
 * @param {number} row
 * @param {number} from 0 to the call's count
 * @param {number} count at most GPU_RECORDS_MOST
 * @param {Float32Array} rec
 * @param {Uint32Array} recBits the same memory
 * @param {number} o
 */
export function gpuParticleRecords(ring, row, from, count, rec, recBits, o) {
  const bits = ring.recipeBits;
  const b = row * GPU_RECIPE_WORDS;
  mixBases(bits[b + GPU_RECIPE.SEED], from, count);
  const has = bits[b + GPU_RECIPE.FRAME_0_HAS] >>> 16;

  const spans = bits[b + GPU_RECIPE.SPAN_XY];
  const line = (has & GPU_RECIPE_HAS.LINE) !== 0;
  LOW[0] = ring.recipes[b + GPU_RECIPE.X_F];
  if (line) stepPlace(spans & 0xffff, from, count, rec, o + GPU_REC.X0);
  else drawPlace(spans & 0xffff, GPU_DRAW.X, count, rec, o + GPU_REC.X0);
  LOW[0] = ring.recipes[b + GPU_RECIPE.Y_F];
  if (line) stepPlace(spans >>> 16, from, count, rec, o + GPU_REC.Y0);
  else drawPlace(spans >>> 16, GPU_DRAW.Y, count, rec, o + GPU_REC.Y0);
  const turn = bits[b + GPU_RECIPE.TURN];
  drawIn(bits[b + GPU_RECIPE.SPEED], GPU_DRAW.SPEED, count, rec, o + GPU_REC.VX);
  drawIn(turn, GPU_DRAW.TURN, count, rec, o + GPU_REC.VY);
  const heading = bits[b + GPU_RECIPE.DIR];
  const aimed = (has & GPU_RECIPE_HAS.AIMED) !== 0;
  if ((has & GPU_RECIPE_HAS.TURNS) !== 0) {
    drawIn(bits[b + GPU_RECIPE.ROT], GPU_DRAW.ROT, count, rec, o + GPU_REC.ROT_FROM);
    if ((has & GPU_RECIPE_HAS.ROT_TO) !== 0) drawIn(bits[b + GPU_RECIPE.ROT_TO], GPU_DRAW.ROT_TO, count, rec, o + GPU_REC.ROT_TO);
    else copyField(count, rec, o + GPU_REC.ROT_FROM, o + GPU_REC.ROT_TO);
    drawIn(bits[b + GPU_RECIPE.SPIN], GPU_DRAW.SPIN, count, rec, o + GPU_REC.SPIN_FROM);
    if ((has & GPU_RECIPE_HAS.SPIN_TO) !== 0) drawIn(bits[b + GPU_RECIPE.SPIN_TO], GPU_DRAW.SPIN_TO, count, rec, o + GPU_REC.SPIN_TO);
    else copyField(count, rec, o + GPU_REC.SPIN_FROM, o + GPU_REC.SPIN_TO);
  } else {
    clearTurns(count, rec, o);
  }
  if ((has & GPU_RECIPE_HAS.FACE) !== 0) turnToFacing(heading, aimed, count, rec, o);
  if (aimed) aim(heading, turn >>> 16 !== 0, count, rec, o);

  drawIn(bits[b + GPU_RECIPE.Z], GPU_DRAW.Z, count, rec, o + GPU_REC.Z0);
  drawIn(bits[b + GPU_RECIPE.VZ], GPU_DRAW.VZ, count, rec, o + GPU_REC.VZ);
  drawIn(bits[b + GPU_RECIPE.DRAG], GPU_DRAW.DRAG, count, rec, o + GPU_REC.DRAG);
  drawIn(bits[b + GPU_RECIPE.LIFE], GPU_DRAW.LIFE, count, rec, o + GPU_REC.LIFE);
  drawIn(bits[b + GPU_RECIPE.DELAY], GPU_DRAW.DELAY, count, rec, o + GPU_REC.BIRTH);

  // What changes over a life: each number's value at birth, and at its end, which is the same without an end of its own.
  drawIn(bits[b + GPU_RECIPE.SCALE_X], GPU_DRAW.SCALE_X, count, rec, o + GPU_REC.SCALE_X_FROM);
  if ((has & GPU_RECIPE_HAS.SCALE_X_TO) !== 0) drawIn(bits[b + GPU_RECIPE.SCALE_X_TO], GPU_DRAW.SCALE_X_TO, count, rec, o + GPU_REC.SCALE_X_TO);
  else copyField(count, rec, o + GPU_REC.SCALE_X_FROM, o + GPU_REC.SCALE_X_TO);
  if ((has & GPU_RECIPE_HAS.SCALE_Y) !== 0) {
    drawIn(bits[b + GPU_RECIPE.SCALE_Y], GPU_DRAW.SCALE_Y, count, rec, o + GPU_REC.SCALE_Y_FROM);
    if ((has & GPU_RECIPE_HAS.SCALE_Y_TO) !== 0) drawIn(bits[b + GPU_RECIPE.SCALE_Y_TO], GPU_DRAW.SCALE_Y_TO, count, rec, o + GPU_REC.SCALE_Y_TO);
    else copyField(count, rec, o + GPU_REC.SCALE_Y_FROM, o + GPU_REC.SCALE_Y_TO);
  } else {
    copyField(count, rec, o + GPU_REC.SCALE_X_FROM, o + GPU_REC.SCALE_Y_FROM);
    copyField(count, rec, o + GPU_REC.SCALE_X_TO, o + GPU_REC.SCALE_Y_TO);
  }
  drawIn(bits[b + GPU_RECIPE.ALPHA], GPU_DRAW.ALPHA, count, rec, o + GPU_REC.ALPHA_FROM);
  if ((has & GPU_RECIPE_HAS.ALPHA_TO) !== 0) drawIn(bits[b + GPU_RECIPE.ALPHA_TO], GPU_DRAW.ALPHA_TO, count, rec, o + GPU_REC.ALPHA_TO);
  else copyField(count, rec, o + GPU_REC.ALPHA_FROM, o + GPU_REC.ALPHA_TO);
  drawTint(bits[b + GPU_RECIPE.TINT], bits[b + GPU_RECIPE.TINT_MAX], GPU_DRAW.TINT, count, recBits, o + GPU_REC.TINT_FROM_T);
  if ((has & GPU_RECIPE_HAS.TINT_TO) !== 0) drawTint(bits[b + GPU_RECIPE.TINT_TO], bits[b + GPU_RECIPE.TINT_TO_MAX], GPU_DRAW.TINT_TO, count, recBits, o + GPU_REC.TINT_TO_T);
  else copyField(count, recBits, o + GPU_REC.TINT_FROM_T, o + GPU_REC.TINT_TO_T);

  // What is the call's, and what each particle's draws are taken to.
  const birth = ring.recipes[b + GPU_RECIPE.BIRTH_F];
  const gravity = ring.recipes[b + GPU_RECIPE.GRAVITY_F];
  const floor = bits[b + GPU_RECIPE.FLOOR];
  const eases = bits[b + GPU_RECIPE.EASES];
  const frames = (has & GPU_RECIPE_HAS.FRAMES) !== 0;
  const frames01 = (bits[b + GPU_RECIPE.FRAME_0_HAS] & 0xffff) | (frames ? bits[b + GPU_RECIPE.FRAME_1] << 16 : 0);
  const frames23 = frames ? bits[b + GPU_RECIPE.FRAMES_23] : 0;
  const frames45 = frames ? bits[b + GPU_RECIPE.FRAMES_45] : 0;
  const frames67 = frames ? bits[b + GPU_RECIPE.FRAMES_67] : 0;
  for (let p = 0, at = o; p < count; p++, at += GPU_RECORD_FLOATS) {
    if (!(rec[at + GPU_REC.Z0] > 0)) rec[at + GPU_REC.Z0] = 0; // born under the floor is born on it
    rec[at + GPU_REC.GRAVITY] = gravity;
    rec[at + GPU_REC.LIFE] *= LIFE_MS;
    const delay = rec[at + GPU_REC.BIRTH];
    rec[at + GPU_REC.BIRTH] = birth + (delay > 0 ? delay * LIFE_MS : 0);
    recBits[at + GPU_REC.FLOOR_T] = floor;
    recBits[at + GPU_REC.EASES_T] = eases;
    recBits[at + GPU_REC.TEX01_T] = frames01;
    recBits[at + GPU_REC.TEX23_T] = frames23;
    recBits[at + GPU_REC.TEX45_T] = frames45;
    recBits[at + GPU_REC.TEX67_T] = frames67;
  }
  if ((has & GPU_RECIPE_HAS.BOUNCE_SPANS) !== 0) drawBounces(bits[b + GPU_RECIPE.BOUNCE_SPANS], count, recBits, o + GPU_REC.FLOOR_T);
  if (frames && (has & GPU_RECIPE_HAS.FRAME_PICK) !== 0) pickFrames(count, recBits, o);
}

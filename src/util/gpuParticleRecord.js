// A GPU particle's numbers drawn from its call's recipe (gpuParticleLayout.js), in JS: what both vertex shaders do for each
// particle they draw (gpuParticle.vert.glsl and .wgsl), for the thread that stamps the decals of those that
// land, and for debugging. The same seed and index give the same numbers, in float32 as the GPU has them.

import {
  GPU_DRAW,
  GPU_FLAG,
  GPU_FLOOR,
  GPU_REC,
  GPU_RECIPE,
  GPU_RECIPE_HAS,
  GPU_RECIPE_UNIT,
  GPU_RECIPE_WORDS,
} from './gpuParticleLayout.js';

const { LIFE_MS, SPAN_PX } = GPU_RECIPE_UNIT;
const GOLDEN = 0x9e3779b9 | 0;
const MIX = 0x85ebca6b | 0;
const MIX_2 = 0xc2b2ae35 | 0;

/** Half floats of 16 bits to their value, made once: a lookup a half. */
const HALF = new Float32Array(1 << 16);
for (let bits = 0; bits < HALF.length; bits++) {
  const exponent = (bits >> 10) & 31;
  const mantissa = bits & 1023;
  let value = exponent === 0 ? mantissa * 2 ** -24 : (1 + mantissa / 1024) * 2 ** (exponent - 15);
  if (exponent === 31) value = mantissa === 0 ? Infinity : NaN;
  HALF[bits] = bits & 0x8000 ? -value : value;
}

/** The particle's base (Int32) and its draws as they are taken: no double is returned from a call. */
const BASE = new Int32Array(1);
const DRAWN = new Float32Array(2);

/** Draw k of the particle, 0 to 1, into DRAWN[0]. */
function draw(k) {
  const h = (BASE[0] + Math.imul(k, GOLDEN)) | 0;
  DRAWN[0] = (Math.imul(h ^ (h >>> 15), MIX) >>> 8) / 16777216;
}

/** Its draw k in the range at word `at`, into DRAWN[0]. */
function drawIn(bits, at, k) {
  draw(k);
  const range = bits[at];
  DRAWN[1] = HALF[range >>> 16] * DRAWN[0];
  DRAWN[0] = HALF[range & 0xffff] + DRAWN[1];
}

/** Its draw k between two tints, into rec[o]: each channel rounded, as the CPU's. */
function drawTint(bits, at, k, recBits, o) {
  const low = bits[at];
  const high = bits[at + 1];
  if (low === high) {
    recBits[o] = low;
    return;
  }
  draw(k);
  const t = DRAWN[0];
  const red = (low >> 16) & 255;
  const green = (low >> 8) & 255;
  const blue = low & 255;
  recBits[o] =
    (Math.round(red + (((high >> 16) & 255) - red) * t) << 16) |
    (Math.round(green + (((high >> 8) & 255) - green) * t) << 8) |
    Math.round(blue + ((high & 255) - blue) * t);
}

/**
 * Particle `index` of the call in row `row` as a record (GPU_REC) at float `o` of `rec`.
 * @param {{ recipes: Float32Array, recipeBits: Uint32Array }} ring one of GpuParticles' rings
 * @param {number} row
 * @param {number} index 0 to the call's count
 * @param {Float32Array} rec
 * @param {Uint32Array} recBits the same memory
 * @param {number} o
 */
export function gpuParticleRecord(ring, row, index, rec, recBits, o) {
  const floats = ring.recipes;
  const bits = ring.recipeBits;
  const b = row * GPU_RECIPE_WORDS;
  let h = bits[b + GPU_RECIPE.SEED] ^ Math.imul(index, GOLDEN);
  h = Math.imul(h ^ (h >>> 16), MIX);
  h = Math.imul(h ^ (h >>> 13), MIX_2);
  BASE[0] = h ^ (h >>> 16);
  const has = bits[b + GPU_RECIPE.FRAME_0_HAS] >>> 16;

  const spans = bits[b + GPU_RECIPE.SPAN_XY];
  draw(GPU_DRAW.X);
  DRAWN[1] = HALF[spans & 0xffff] * SPAN_PX * DRAWN[0];
  rec[o + GPU_REC.X0] = floats[b + GPU_RECIPE.X_F] + DRAWN[1];
  draw(GPU_DRAW.Y);
  DRAWN[1] = HALF[spans >>> 16] * SPAN_PX * DRAWN[0];
  rec[o + GPU_REC.Y0] = floats[b + GPU_RECIPE.Y_F] + DRAWN[1];

  drawIn(bits, b + GPU_RECIPE.SPEED, GPU_DRAW.SPEED);
  const speed = DRAWN[0];
  drawIn(bits, b + GPU_RECIPE.TURN, GPU_DRAW.TURN);
  const turn = DRAWN[0];
  if ((has & GPU_RECIPE_HAS.AIMED) !== 0) {
    const heading = bits[b + GPU_RECIPE.DIR];
    const dirX = HALF[heading & 0xffff];
    const dirY = HALF[heading >>> 16];
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    rec[o + GPU_REC.VX] = (dirX * c - dirY * s) * speed;
    rec[o + GPU_REC.VY] = (dirX * s + dirY * c) * speed;
  } else {
    rec[o + GPU_REC.VX] = speed;
    rec[o + GPU_REC.VY] = turn;
  }

  drawIn(bits, b + GPU_RECIPE.Z, GPU_DRAW.Z);
  rec[o + GPU_REC.Z0] = DRAWN[0] > 0 ? DRAWN[0] : 0; // born under the floor is born on it
  drawIn(bits, b + GPU_RECIPE.VZ, GPU_DRAW.VZ);
  rec[o + GPU_REC.VZ] = DRAWN[0];
  rec[o + GPU_REC.GRAVITY] = floats[b + GPU_RECIPE.GRAVITY_F];
  drawIn(bits, b + GPU_RECIPE.DRAG, GPU_DRAW.DRAG);
  rec[o + GPU_REC.DRAG] = DRAWN[0];
  drawIn(bits, b + GPU_RECIPE.LIFE, GPU_DRAW.LIFE);
  rec[o + GPU_REC.LIFE] = DRAWN[0] * LIFE_MS;
  drawIn(bits, b + GPU_RECIPE.DELAY, GPU_DRAW.DELAY);
  rec[o + GPU_REC.BIRTH] = floats[b + GPU_RECIPE.BIRTH_F] + (DRAWN[0] > 0 ? DRAWN[0] * LIFE_MS : 0);

  drawIn(bits, b + GPU_RECIPE.SCALE_X, GPU_DRAW.SCALE_X);
  const scaleX = DRAWN[0];
  if ((has & GPU_RECIPE_HAS.SCALE_X_TO) !== 0) drawIn(bits, b + GPU_RECIPE.SCALE_X_TO, GPU_DRAW.SCALE_X_TO);
  const scaleXTo = DRAWN[0];
  let scaleY = scaleX;
  let scaleYTo = scaleXTo;
  if ((has & GPU_RECIPE_HAS.SCALE_Y) !== 0) {
    drawIn(bits, b + GPU_RECIPE.SCALE_Y, GPU_DRAW.SCALE_Y);
    scaleY = DRAWN[0];
    if ((has & GPU_RECIPE_HAS.SCALE_Y_TO) !== 0) drawIn(bits, b + GPU_RECIPE.SCALE_Y_TO, GPU_DRAW.SCALE_Y_TO);
    scaleYTo = DRAWN[0];
  }
  rec[o + GPU_REC.SCALE_X_FROM] = scaleX;
  rec[o + GPU_REC.SCALE_X_TO] = scaleXTo;
  rec[o + GPU_REC.SCALE_Y_FROM] = scaleY;
  rec[o + GPU_REC.SCALE_Y_TO] = scaleYTo;
  drawIn(bits, b + GPU_RECIPE.ALPHA, GPU_DRAW.ALPHA);
  rec[o + GPU_REC.ALPHA_FROM] = DRAWN[0];
  if ((has & GPU_RECIPE_HAS.ALPHA_TO) !== 0) drawIn(bits, b + GPU_RECIPE.ALPHA_TO, GPU_DRAW.ALPHA_TO);
  rec[o + GPU_REC.ALPHA_TO] = DRAWN[0];
  drawTint(bits, b + GPU_RECIPE.TINT, GPU_DRAW.TINT, recBits, o + GPU_REC.TINT_FROM_T);
  if ((has & GPU_RECIPE_HAS.TINT_TO) !== 0) drawTint(bits, b + GPU_RECIPE.TINT_TO, GPU_DRAW.TINT_TO, recBits, o + GPU_REC.TINT_TO_T);
  else recBits[o + GPU_REC.TINT_TO_T] = recBits[o + GPU_REC.TINT_FROM_T];

  rec[o + GPU_REC.SPIN_FROM] = 0;
  rec[o + GPU_REC.SPIN_TO] = 0;
  rec[o + GPU_REC.ROT_FROM] = 0;
  rec[o + GPU_REC.ROT_TO] = 0;
  if ((has & GPU_RECIPE_HAS.TURNS) !== 0) {
    drawIn(bits, b + GPU_RECIPE.ROT, GPU_DRAW.ROT);
    rec[o + GPU_REC.ROT_FROM] = DRAWN[0];
    if ((has & GPU_RECIPE_HAS.ROT_TO) !== 0) drawIn(bits, b + GPU_RECIPE.ROT_TO, GPU_DRAW.ROT_TO);
    rec[o + GPU_REC.ROT_TO] = DRAWN[0];
    drawIn(bits, b + GPU_RECIPE.SPIN, GPU_DRAW.SPIN);
    rec[o + GPU_REC.SPIN_FROM] = DRAWN[0];
    if ((has & GPU_RECIPE_HAS.SPIN_TO) !== 0) drawIn(bits, b + GPU_RECIPE.SPIN_TO, GPU_DRAW.SPIN_TO);
    rec[o + GPU_REC.SPIN_TO] = DRAWN[0];
  }

  let floor = bits[b + GPU_RECIPE.FLOOR];
  if ((has & GPU_RECIPE_HAS.BOUNCE_SPANS) !== 0) {
    const more = bits[b + GPU_RECIPE.BOUNCE_SPANS];
    draw(GPU_DRAW.BOUNCES);
    floor += Math.floor(((more >>> GPU_FLOOR.BOUNCES_SHIFT) & GPU_FLOOR.MAX_BOUNCES) * DRAWN[0] + 0.5) << GPU_FLOOR.BOUNCES_SHIFT;
    draw(GPU_DRAW.BOUNCINESS);
    floor += Math.floor(((more >>> GPU_FLOOR.BOUNCINESS_SHIFT) & GPU_FLOOR.SHARE_MASK) * DRAWN[0] + 0.5) << GPU_FLOOR.BOUNCINESS_SHIFT;
    draw(GPU_DRAW.FRICTION);
    floor += Math.floor(((more >>> GPU_FLOOR.FRICTION_SHIFT) & GPU_FLOOR.SHARE_MASK) * DRAWN[0] + 0.5) << GPU_FLOOR.FRICTION_SHIFT;
  }
  recBits[o + GPU_REC.FLOOR_T] = floor;

  let eases = bits[b + GPU_RECIPE.EASES];
  let frames01 = bits[b + GPU_RECIPE.FRAME_0_HAS] & 0xffff;
  let frames23 = 0;
  let frames45 = 0;
  let frames67 = 0;
  if ((has & GPU_RECIPE_HAS.FRAMES) !== 0) {
    frames01 |= bits[b + GPU_RECIPE.FRAME_1] << 16;
    frames23 = bits[b + GPU_RECIPE.FRAMES_23];
    frames45 = bits[b + GPU_RECIPE.FRAMES_45];
    frames67 = bits[b + GPU_RECIPE.FRAMES_67];
    if ((has & GPU_RECIPE_HAS.FRAME_PICK) !== 0) {
      // One of them, kept for its whole life.
      draw(GPU_DRAW.FRAME);
      const pick = Math.floor((((eases & GPU_FLAG.FRAMES_MASK) >>> GPU_FLAG.FRAMES_SHIFT) + 1) * DRAWN[0]);
      const pair = pick < 2 ? frames01 : pick < 4 ? frames23 : pick < 6 ? frames45 : frames67;
      frames01 = pick & 1 ? pair >>> 16 : pair & 0xffff;
      eases &= ~GPU_FLAG.FRAMES_MASK;
    }
  }
  recBits[o + GPU_REC.EASES_T] = eases;
  recBits[o + GPU_REC.TEX01_T] = frames01;
  recBits[o + GPU_REC.TEX23_T] = frames23;
  recBits[o + GPU_REC.TEX45_T] = frames45;
  recBits[o + GPU_REC.TEX67_T] = frames67;
}

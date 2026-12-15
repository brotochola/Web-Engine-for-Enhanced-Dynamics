// GPU particles (LAYER_KIND.PARTICLES): the shared memory one GPU layer lives in. What a writer leaves is a row a
// call of emit, its recipe: the ranges its particles' numbers are drawn from, a seed and the birth. Every thread that
// needs a particle draws the same numbers from the seed and the particle's index in its call: the vertex shaders, each
// frame (src/shaders/gpuParticle.*), and gpuParticleRecord.js, the same in JS. So a burst of 240 000 particles is written
// and sent as its calls, not as its particles (E-640, recipes against records: 45 ms of CPU to 11 on LPC Blast's
// small calls, and the GPU draws them at the same rate or faster).
//
// Weed's rule is one writer per shared region, so each layer has one ring per thread that runs game code (the main
// thread, each logic worker). A ring is a header, its recipes (what the GPU reads) and its calls (what the CPU reads of
// them: which particles, when the last is gone, where they can be).
//
// Counters are absolute (uint32, wrapping): `published` counts every particle a ring ever took, slot = count &
// (capacity - 1), capacities being powers of two; `calls` the same for calls. A writer fills its rows, then stores the
// counts (Atomics.store), so a reader that loads them (Atomics.load) sees only finished rows. The particles have no
// memory here: the renderer keeps a word each, its call and its index in it (gpuParticleCalls.js).

/**
 * Words of a recipe: nine vec4 of 32 bits, 144 bytes. The first says whether a particle is alive, and the shaders read no
 * more of one that is not; the next four every live one reads; the rest, by its HAS bits and once it is at the floor.
 */
export const GPU_RECIPE_TEXELS = 9;
export const GPU_RECIPE_WORDS = GPU_RECIPE_TEXELS * 4;

/**
 * Recipe fields, as word indices. `_F` is a float. Every other number is a range, two half floats in a word (its low
 * end, then its span): a particle's is low + span x its draw (GPU_DRAW). Lives and delays are in units of LIFE_MS and the
 * spans of x and y in units of SPAN_PX, since a half float ends at 65 504; a life past that is endless.
 */
export const GPU_RECIPE = Object.freeze({
  BIRTH_F: 0, SEED: 1, LIFE: 2, DELAY: 3, // ms on the ring's epoch, uint32; no delay is 0
  // The low ends, and the two spans (HAS.LINE: the first one's start, and a step of the line); dirX and dirY, half floats
  // (HAS.FACE without AIMED: where the particles face, 0 0 for where they go).
  X_F: 4, Y_F: 5, SPAN_XY: 6, DIR: 7,
  SPEED: 8, TURN: 9, Z: 10, VZ: 11, // with HAS.AIMED px/frame along DIR turned by TURN (rad); without, vx and vy
  DRAG: 12, SCALE_X: 13, ALPHA: 14, GRAVITY_F: 15,
  // Tints 0xRRGGBB, the light's radius over them (its low end and its high one, gpuLightBits); GPU_REC's eases; the first
  // frame, the HAS bits over it.
  TINT: 16, TINT_MAX: 17, EASES: 18, FRAME_0_HAS: 19,
  SCALE_X_TO: 20, SCALE_Y: 21, SCALE_Y_TO: 22, ALPHA_TO: 23,
  TINT_TO: 24, TINT_TO_MAX: 25, FLOOR: 26, BOUNCE_SPANS: 27, // GPU_REC's floor; what the bounces' draws add to it, at its shifts
  ROT: 28, ROT_TO: 29, SPIN: 30, SPIN_TO: 31, // rad, rad/ms
  FRAMES_23: 32, FRAMES_45: 33, FRAMES_67: 34, FRAME_1: 35, // frame ids, two a word
});
export const GPU_RECIPE_UNIT = Object.freeze({ LIFE_MS: 16, SPAN_PX: 16 });

/**
 * DX-GPUBULLETS: the eighth vec4's words for a recipe of HAS.STREAK or HAS.ENDS (it has no TURNS then), and DIR's.
 * STREAK_F: the streak's length, ms of its flight (0: the picture at its own size, facing its flight). An ENDS recipe:
 * SLOT, its bullet's slot in the table of ends; VX_F and VY_F, px/frame (floats: a half float drifts from the CPU's
 * flight); GENERATION (in DIR), the slot's count of bullets when this one was shot.
 */
export const GPU_STREAK = Object.freeze({ STREAK_F: 28, SLOT: 29, VX_F: 30, VY_F: 31, GENERATION: 7 });

/**
 * DX-GPUBULLETS: the table of ends the particle worker writes and the renderer uploads (BulletPool's ends). Per bullet
 * slot, two words: the generation of the bullet that ended there, and when it ended, ms after its birth (a float). The
 * shaders read a slot's two: the same generation is that end, a newer one means the bullet is over, an older one that it
 * has not ended. Rows are a power of two (WebGL keeps them 1 << ROW_SHIFT a row, two R32UI texels each).
 */
export const GPU_ENDS = Object.freeze({ WORDS: 2, GENERATION: 0, END_F: 1, ROW_SHIFT: 10 });

/** What a recipe has besides a point, a speed, a life and one value of each thing: the high 16 bits of FRAME_0_HAS. */
export const GPU_RECIPE_HAS = Object.freeze({
  AIMED: 1, // the speed goes along DIR turned by TURN
  SCALE_X_TO: 2, SCALE_Y: 4, SCALE_Y_TO: 8, ALPHA_TO: 16, TINT_TO: 32, BOUNCE_SPANS: 64,
  TURNS: 128, ROT_TO: 256, SPIN_TO: 512,
  FRAMES: 1024, // more frames than one, cycled over its life
  FRAME_PICK: 2048, // each particle keeps one of them
  LINE: 4096, // the particles stand a step apart, from the line's start on
  FACE: 8192, // the rotation starts from the heading each was launched along (AIMED), or from DIR
  // DX-GPUBULLETS: the picture is stretched from where the particle was STREAK_F ms ago to where it is, facing its
  // flight (the rotation's words are the streak's: a streak never turns). Its fields are in the eighth vec4.
  STREAK: 16384,
  // A bullet (BulletPool): one particle on a straight flight whose end the particle worker tells (GPU_ENDS); vx and vy
  // are floats in the eighth vec4, its generation in DIR. Never with AIMED, FACE or a floor.
  ENDS: 32768,
});
/**
 * The HAS bits whose fields are in the sixth vec4. TINT_TO's are in the seventh, with the floor's, which a particle reads
 * once it is there; TURNS has the eighth, FRAMES the ninth.
 */
export const GPU_RECIPE_HAS_MORE = 2 | 4 | 8 | 16;

/** Which of a particle's draws each number is: what the two shaders and gpuParticleRecord.js agree on. */
export const GPU_DRAW = Object.freeze({
  X: 0, Y: 1, SPEED: 2, TURN: 3, Z: 4, VZ: 5, DRAG: 6, LIFE: 7, SCALE_X: 8, ALPHA: 9, TINT: 10,
  SCALE_X_TO: 11, SCALE_Y: 12, SCALE_Y_TO: 13, ALPHA_TO: 14, TINT_TO: 15, ROT: 16, ROT_TO: 17, SPIN: 18, SPIN_TO: 19,
  DELAY: 20, FRAME: 21, BOUNCES: 22, BOUNCINESS: 23, FRICTION: 24, LIGHT: 25,
});

/** The largest radius a particle's light can have, px: 8 bits hold its square root's share of this one's. */
export const GPU_LIGHT_MOST_PX = 1024;

/** A light's radius as a recipe keeps it: 0 to 255, 0 for none; the smallest one there is takes 1. */
export function gpuLightBits(radius) {
  if (!(radius > 0)) return 0;
  const bits = Math.round(255 * Math.sqrt(Math.min(radius, GPU_LIGHT_MOST_PX) / GPU_LIGHT_MOST_PX));
  return bits > 0 ? bits : 1;
}

/** A particle's word: its call's slot over its index in the call, so a call row holds 4 096 particles. */
export const GPU_WORD_INDEX_BITS = 12;
export const GPU_CALL_PARTICLES = 1 << GPU_WORD_INDEX_BITS;

/**
 * A particle's numbers once drawn (gpuParticleRecord.js; the vertex shaders' own variables): floats, `_T` fields uint32
 * bits in the float.
 */
export const GPU_RECORD_FLOATS = 28;
export const GPU_REC = Object.freeze({
  X0: 0, Y0: 1, VX: 2, VY: 3, // px, px/frame
  Z0: 4, VZ: 5, GRAVITY: 6, DRAG: 7, // px, px/frame, px/frame², 1/frame
  BIRTH: 8, LIFE: 9, ROT_FROM: 10, ROT_TO: 11, // ms on the ring's epoch, ms, rad, rad
  SCALE_X_FROM: 12, SCALE_X_TO: 13, SCALE_Y_FROM: 14, SCALE_Y_TO: 15,
  ALPHA_FROM: 16, ALPHA_TO: 17, TINT_FROM_T: 18, TINT_TO_T: 19, // tints 0xRRGGBB as bits
  SPIN_FROM: 20, SPIN_TO: 21, EASES_T: 22, TEX01_T: 23, // rad/ms; eases and flags; texture ids 0 and 1
  TEX23_T: 24, TEX45_T: 25, TEX67_T: 26, FLOOR_T: 27, // FLOOR_T: what a heighted one does at the floor (GPU_FLOOR)
});

/**
 * Bits of GPU_REC.EASES_T and GPU_RECIPE.EASES. Bits 0-23 are six 4-bit eases at PARTICLE_EASE_SHIFT (alpha, scaleX,
 * scaleY, tint, rotation, angular velocity); then the flags.
 */
export const GPU_FLAG = Object.freeze({
  HEIGHTED: 1 << 24, // z / vz / gravity on z (px of height, positive up), drawn z x heightScaleY higher; otherwise gravity on vy
  FLIP_X: 1 << 25,
  FLIP_Y: 1 << 26,
  FRAMES_SHIFT: 27, // 3 bits: frame count - 1 (1-8 frames, cycled over life)
  FRAMES_MASK: 7 << 27,
  UNSHADED: 1 << 30, // DX-GPUBULLETS: no light touches it (as SpriteRenderer.unshaded): drawn into the unshaded target too
  DECAL_MULTIPLIES: 1 << 31, // the decal it leaves multiplies what the floor has (blendMode): the landing stamp's mode
});

/**
 * Bits of GPU_REC.FLOOR_T and GPU_RECIPE.FLOOR, what a heighted particle does at the floor (0: it rests there, no
 * bounces). Bits 23 to 30 are never all 1, so the word read as a float is never a NaN, whose bits need not be kept.
 */
export const GPU_FLOOR = Object.freeze({
  FADE_MASK: 0xfff, // bits 0-11: fadeOnTheFloor in units of FADE_MS (0: none); 4 095 of them are 65 520 ms
  FADE_MS: 16,
  BOUNCES_SHIFT: 12, // 4 bits
  MAX_BOUNCES: 15,
  FRICTION_SHIFT: 16, // 7 bits: bounceFriction in hundredths, 0 to SHARE_ONE
  STAY: 1 << 23, // stayOnTheFloor
  BOUNCINESS_SHIFT: 24, // 7 bits: bounciness in hundredths, 0 to SHARE_ONE
  SHARE_MASK: 0x7f,
  SHARE_ONE: 100, // hundredths: a share written with two decimals is kept as written
  DESPAWN: 1 << 31, // despawnOnGroundContact
});

/**
 * The floor's rule, a stepped flight's in closed form (tests/reference/steppedParticles.mjs steps one):
 * both shaders and gpuParticleEval.mjs hold these numbers. A flight ends on the first whole frame at the floor: a rebound's speed is
 * gravity times that count of frames, so a fraction of one would change the height of the next bounce, and with it how
 * many there are.
 */
export const GPU_FLIGHT = Object.freeze({
  DRAG_MIN: 1e-5, // per frame: less is no drag
  DRAG_STEPS: 4, // Newton steps to a dragged flight's end
  // Round numbers (dropped from rest, bounciness 0.5) end flights on whole frames and rebounds on the limit: these are a
  // ten-thousandth past it, so a double here and the GPU's float, rounding either way, agree on the place it lands.
  SLACK: 0.0001, // frames: a flight that ends this little past a whole frame ends on it
  MIN_REBOUND_FRAMES: 2.0002, // a rebound no faster than two frames of gravity is a landing
  MIN_REBOUND: 0.050005, // px/frame: nor one no faster than this, where gravity is tiny
  NEVER: 1e9, // frames of a flight that does not come down
});

/**
 * DX-GPUDECALS: where a ring's particles that stay on the floor (GPU_FLOOR.STAY) land, on the renderer
 * (gpuParticleLandings.js). The landing table has an RGBA32UI texel a particle slot, 1 << ROW_SHIFT slots a row: when it
 * lands (ms on the ring's epoch, its float's bits; Infinity: its life ends in the air), where (world px x and y, floats'
 * bits) and its TAG, the particle's base draw (the shaders' `base`), so a texel left by an earlier particle of the slot
 * is not taken for its own. A call's first slot (FIRST & (capacity - 1)) is in the ring's landing slots, a word a call row,
 * 1 << SLOTS_ROW_SHIFT rows a texture row on WebGL. Both shaders hold these numbers.
 */
export const GPU_LANDING_TABLE = Object.freeze({ L: 0, X: 1, Y: 2, TAG: 3, ROW_SHIFT: 11, SLOTS_ROW_SHIFT: 10 });

/** Most frames a GPU particle cycles through (texture ids packed two per float). */
export const GPU_MAX_FRAMES = 8;

/** Int32 slots of a ring header (64 bytes: one cache line). */
export const GPU_RING_HEADER_BYTES = 64;
export const GPU_RING = Object.freeze({
  PUBLISHED: 0, // particles ever emitted (uint32, wrapping)
  CALLS: 1, // calls ever written (uint32, wrapping)
  OVERFLOW: 2, // times particles still alive were lost: their call written over, or more in view than the ring draws
  EPOCH_GEN: 3, // bumped each time the writer moves the epoch
  EPOCH_F64: 2, // Float64 index (byte 16): the ring's epoch, sim ms; births are ms after it
  CLEARED: 6, // DX-GPCLEAR: the calls before this absolute count were cleared (uint32, wrapping; any thread raises it)
});

/** Words per call row: 32 bytes. */
export const GPU_CALL_WORDS = 8;
export const GPU_CALL = Object.freeze({
  FIRST: 0, // uint32: its first particle's absolute count
  COUNT: 1, // uint32, at most GPU_CALL_PARTICLES
  END_F: 2, // float: when the last of them is gone, at the latest; ms on the epoch the call was written on
  EPOCH_GEN: 3, // uint32: the ring's EPOCH_GEN when written
  MIN_X_F: 4, MIN_Y_F: 5, MAX_X_F: 6, MAX_Y_F: 7, // the world px they can be drawn in over their lives, height and all
});

/** Most call rows per ring, the emits of one thread from the oldest alive to the newest: 23 MB of them. */
const MAX_CALL_ROWS = 1 << 17;
/** Up to this many, a ring has a call row a particle; a larger one has one every two. */
const CALL_ROWS_EACH = 8192;

/** Call rows of a ring of `capacity` particles: a power of two too. Calls of two particles and more fill the ring. */
export function gpuCallRows(capacity) {
  return Math.min(Math.max(Math.min(capacity, CALL_ROWS_EACH), capacity >> 1), MAX_CALL_ROWS);
}

/** Writer slots: 0 = main thread, 1..L = logic workers 0..L-1. */
export function gpuWriterCount(numberOfLogicWorkers) {
  return Math.max(1, numberOfLogicWorkers | 0) + 1;
}

/** The writer slot of logic worker `index`. */
export function gpuLogicWriterSlot(index) {
  return 1 + (index | 0);
}

/** Particles of a ring that holds `maxParticles` (a layer's maxParticlesPerThread): a power of two, so slot = count & (capacity - 1) stays right when the counts wrap. */
export function gpuRingCapacity(maxParticles) {
  let capacity = 64;
  while (capacity < maxParticles) capacity *= 2;
  return capacity;
}

/**
 * Byte layout of one GPU layer's memory: per ring, the header, the recipes and the calls.
 * @param {number[]} capacities particles per ring
 * @returns {{ bytes: number, rings: { capacity: number, callRows: number, readableCalls: number, headerByte: number, recipesByte: number, callsByte: number }[] }}
 */
export function gpuLayerLayout(capacities) {
  const align = (b) => Math.ceil(b / 64) * 64;
  let at = 0;
  const rings = [];
  for (const cap of capacities) {
    const capacity = Math.max(1, cap | 0);
    const callRows = gpuCallRows(capacity);
    const headerByte = at;
    at = align(at + GPU_RING_HEADER_BYTES);
    const recipesByte = at;
    at = align(at + callRows * GPU_RECIPE_WORDS * 4);
    const callsByte = at;
    at = align(at + callRows * GPU_CALL_WORDS * 4);
    // The last calls published that a reader may read: the writer may be on the rows after them, as many as its largest
    // emit takes.
    const readableCalls = callRows - Math.ceil(capacity / GPU_CALL_PARTICLES);
    rings.push({ capacity, callRows, readableCalls, headerByte, recipesByte, callsByte });
  }
  return { bytes: Math.max(64, at), rings };
}

/**
 * Ms a frame of age: the recipe's unit of time for its speeds (px/frame), gravity (px/frame²) and drag (1/frame). An emit's
 * config is in px/s, px/s² and 1/s; gpuEffect.js converts it once, when it compiles it.
 */
export const GPU_FRAME_MS = 16.67;

/**
 * WebGL keeps the words and the recipes as textures: particles a row of the words' (R32UI, a texel each) and calls a row
 * of the recipes' (RGBA32UI, GPU_RECIPE_TEXELS texels each), as shifts. The vertex shader holds the same numbers.
 */
export const GPU_WORD_ROW_SHIFT = 10;
export const GPU_RECIPE_ROW_SHIFT = 7;

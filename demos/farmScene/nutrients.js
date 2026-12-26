// nutrients.js: what is in a plot of soil and what goes on in it. Nitrogen, phosphorus and potassium that a plant can take, the
// same three still in the organic matter (what fell or died there, which gives them little by little), and its pH.
//
// Nothing is lost on the way: what a plant took is in it, and goes back with its fruits and with its own body, but for
// what leaves with the harvest. What comes and goes besides is little: rain takes some nitrogen and potassium down, the rock gives phosphorus and
// potassium, and lightning and small life a little nitrogen. Beans bring in much more, from the air.

/** Numbers a plot, in this order: a plot is half a cache line. ROCK is the pH of what is under it, that it goes back to. */
export const NUMBERS = 8;
export const [N, P, K, OLD_N, OLD_P, OLD_K, PH, ROCK] = [0, 1, 2, 3, 4, 5, 6, 7];

const RELEASES = 1.1; // of what is in the organic matter, a year at a middling warmth
const COMES = [0.012, 0.01, 0.016]; // a year, of N, P and K
const LEAVES = [0.035, 0.004, 0.02]; // of what there is, a year
const BUFFERS = 0.12; // how fast the pH goes back to that of its rock, a year
/** pH a year that one that takes all its nitrogen from the air sours its soil. */
export const FIXING_SOURS = 0.5;
export const MOST = 1.5;

/** 0 to 1: how much of its phosphorus a soil lets go. Sour or limy, it holds it. */
export const freeP = (ph) => Math.exp(-((ph - 6.5) ** 2) / (2 * 0.95 * 0.95));

/** That part of what is dead there rots, and is there for the plants. */
export function rot(soil, at, part) {
  for (let e = 0; e < 3; e++) {
    const gives = soil[at + OLD_N + e] * part;
    soil[at + OLD_N + e] -= gives;
    soil[at + e] = Math.min(MOST, soil[at + e] + gives);
  }
}

/** All that is dead there. */
export const litter = (soil, at) => soil[at + OLD_N] + soil[at + OLD_P] + soil[at + OLD_K];

/** `years` go by on the soil at `at`, at that warmth. `sours`: the pH a year that its plant takes off it. */
export function age(soil, at, years, warmth, sours) {
  // The cold stops what rots.
  rot(soil, at, Math.min(1, RELEASES * years * Math.max(0.05, Math.min(1.8, warmth * 2))));
  for (let e = 0; e < 3; e++) soil[at + e] = Math.min(MOST, soil[at + e] + (COMES[e] - LEAVES[e] * soil[at + e]) * years);
  soil[at + PH] += ((soil[at + ROCK] - soil[at + PH]) * BUFFERS - sours) * years;
}

/** Takes up to `wanted` of element e, and returns what it got. */
export function take(soil, at, e, wanted) {
  const got = Math.min(Math.max(0, soil[at + e]), wanted);
  soil[at + e] -= got;
  return got;
}

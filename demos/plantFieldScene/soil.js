// soil.js: what is in a plot. Nitrogen, phosphorus and potassium that a plant can take, the same three still in the organic
// matter (what fell or died there, which gives them little by little), and its pH.
//
// Nothing is lost on the way: what a plant took is in it, and goes back to its plot with its fruits and with its own body. What
// comes and goes besides is little: rain takes some nitrogen and potassium down, the rock gives phosphorus and potassium,
// and lightning and small life a little nitrogen. Beans bring in much more, from the air.

/** Numbers a plot in Field.soil, in this order: a plot is half a cache line. */
export const SOIL_NUMBERS = 8;
export const [N, P, K, OLD_N, OLD_P, OLD_K, PH] = [0, 1, 2, 3, 4, 5, 6];

const RELEASES = 0.9; // of what is in the organic matter, a year
const COMES = [0.012, 0.01, 0.016]; // a year, of N, P and K
const LEAVES = [0.035, 0.004, 0.02]; // of what there is, a year
const BUFFERS = 0.12; // how fast the pH goes back to that of its rock, a year
const BEANS_SOUR = 0.5; // pH a year, of one that lives off the air alone

/** 0 to 1: how much of its phosphorus a soil lets go. Sour or limy, it holds it. */
export const freeP = (ph) => Math.exp(-((ph - 6.5) ** 2) / (2 * 0.95 * 0.95));

/** `years` go by on the soil at `at`, whose rock gives it the pH `rock`. `fixes`: what its plant takes from the air, 0 to 1. */
export function age(soil, at, years, rock, fixes) {
  const part = Math.min(1, RELEASES * years);
  for (let e = 0; e < 3; e++) {
    const gives = soil[at + OLD_N + e] * part;
    soil[at + OLD_N + e] -= gives;
    soil[at + e] = Math.min(1.5, soil[at + e] + gives + (COMES[e] - LEAVES[e] * soil[at + e]) * years);
  }
  soil[at + PH] += ((rock - soil[at + PH]) * BUFFERS - fixes * BEANS_SOUR) * years;
}

/** Takes up to `wanted` of element e, and returns what it got. */
export function take(soil, at, e, wanted) {
  const got = Math.min(Math.max(0, soil[at + e]), wanted);
  soil[at + e] -= got;
  return got;
}

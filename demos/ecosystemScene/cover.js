// cover.js: how well a coat hides who wears it on the ground where it stands. It has the ground's colours as its shader paints
// them (shaders/land.frag), wide pieces only: turf, green or yellow with the year; earth, red where it is sour and pale where
// it is limy; sand; and snow.

import { Clock } from './clock.js';
import { FRESH, HEIGHT, Land, ROCK, SEA, SNOW, WET } from './land.js';
import { N, NUMBERS, PH, litter } from './nutrients.js';
import { Soil, cellOf, warmOf, wetOf } from './soil.js';

/** Two colours this far apart are as easy to tell as they come. */
const PLAIN = 0.32;
/** From how far off one is seen that looks just like its ground, of how far one in plain sight is. */
const HIDDEN = 0.12;

const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const RED = [0.56, 0.31, 0.21];
const BROWN = [0.49, 0.35, 0.24];
const PALE = [0.74, 0.66, 0.5];
const DARK = [0.27, 0.2, 0.17];
const TURF = [0.37, 0.53, 0.24];
const YELLOW = [0.65, 0.57, 0.3];
const FROZEN = [0.5, 0.5, 0.38];
const SAND = [0.83, 0.75, 0.55];
const STONE = [0.42, 0.4, 0.4];
const WATER = [0.36, 0.6, 0.64];
// Not as white as it is painted: a white coat has its shades.
const WHITE = [0.8, 0.82, 0.86];

const at = new Float32Array(3);
function mix(to, t) {
  if (t <= 0) return;
  for (let c = 0; c < 3; c++) at[c] += (to[c] - at[c]) * t;
}

/** The colour of the ground of a plot now, 0 to 1 each of red, green and blue. The same array every time. */
export function groundOf(plot) {
  const soil = plot * NUMBERS;
  const warmth = warmOf(plot) + Clock.warmer[0];
  const wet = wetOf(plot);
  const { ground } = Soil;
  const dead = litter(ground, soil);
  const ph = (ground[soil + PH] - 4.6) / 3.8;
  at.set(RED);
  mix(BROWN, smooth(0.18, 0.42, ph));
  mix(PALE, smooth(0.55, 0.88, ph));
  mix(DARK, smooth(0.1, 0.8, dead / 0.7) * 0.75);
  const turf = smooth(0.38, 0.62, smooth(0.06, 0.34, ground[soil + N] + dead * 0.12) * smooth(0.16, 0.42, wet));
  if (turf > 0) {
    mix(TURF, turf);
    const year = Clock.year[0] % 1;
    const dry = (1 - smooth(0.32, 0.6, wet)) * (0.35 + 0.5 * smooth(0.02, 0.3, Clock.warmer[0]));
    const autumn = smooth(0.42, 0.55, year) * (1 - smooth(0.95, 1, year)) * (1 - smooth(0.3, 0.52, warmth)) * 0.75;
    mix(YELLOW, turf * Math.max(dry, autumn));
    mix(FROZEN, turf * (1 - smooth(0.1, 0.24, warmth)));
  }
  const cell = cellOf(plot);
  if (Land.cells[cell + WET] === FRESH) mix(WATER, 1);
  else if (Land.cells[cell + HEIGHT] >= ROCK) mix(STONE, 1);
  else if (Land.cells[cell + HEIGHT] < SEA + 6) mix(SAND, 1);
  mix(WHITE, 1 - smooth(SNOW - 0.04, SNOW + 0.04, warmth));
  return at;
}

/** From HIDDEN to 1: how far off one with a coat of that colour (0xrrggbb) is seen on a plot, of how far it could be. */
export function showsOn(plot, tint) {
  if (plot < 0) return 1;
  const [r, g, b] = groundOf(plot);
  // The coat as it is drawn: its picture is a little darker than its tint.
  const cr = ((tint >> 16) & 255) / 320;
  const cg = ((tint >> 8) & 255) / 320;
  const cb = (tint & 255) / 320;
  const light = 0.35 * (cr - r) + 0.5 * (cg - g) + 0.15 * (cb - b);
  const warm = cr - cg - (r - g);
  const grey = cg - cb - (g - b);
  // How light it is tells most: from far, eyes hardly see colour.
  const far = Math.sqrt(light * light + 0.08 * warm * warm + 0.04 * grey * grey);
  return HIDDEN + (1 - HIDDEN) * clamp(far / PLAIN);
}

/** 0 to 1: how much of the winter there is on a plot, for those who change their coat for it. */
export const wintry = (plot) => (plot < 0 ? 0 : 1 - smooth(SNOW, SNOW + 0.12, warmOf(plot) + Clock.warmer[0]));

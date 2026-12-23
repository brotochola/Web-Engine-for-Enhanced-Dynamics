// plantBody.js: what a plant's genes make of it.

import { Land, WARM, WET, cellAt } from './land.js';
import { PLANT_GENES, colour, mixer } from './genes.js';

const TRAITS = ['wet', 'warm', 'breadth', 'vigour', 'size', 'defence', 'seed', 'reach', 'adult', 'form', 'hue', 'shade'];
const express = mixer(TRAITS, PLANT_GENES, 4021);
const t = new Float32Array(TRAITS.length);

const IMG = '/demos/ecosystemScene/img/';
const CORN = '/demos/survivorsScene/img/';

/** The pictures, by texture name. The corn is Cops & Crops'. */
export const plantTextures = {
  ...Object.fromEntries(['wheat', 'tuft', 'sunflower1', 'sunflower2', 'sunflower3'].map((name) => [name, `${IMG}${name}.png`])),
  ...Object.fromEntries(['corn1', 'corn2', 'corn3', 'corn_dry'].map((name) => [name, `${CORN}${name}.png`])),
};

/** The forms a plant may have, by its `form` trait: `scale` is that of one of middling size, `foot` how far down it stands. */
const FORMS = [
  { pictures: ['tuft'], scale: 0.9, foot: 0.95 },
  { pictures: ['wheat'], scale: 0.8, foot: 0.95 },
  { pictures: ['corn1', 'corn2', 'corn3'], scale: 0.66, foot: 0.98 },
  { pictures: ['sunflower1', 'sunflower2', 'sunflower3'], scale: 0.6, foot: 0.97 },
  { pictures: ['corn_dry'], scale: 0.62, foot: 0.98 },
];

/**
 * Reads a genome into `out`, and returns it. What each thing costs is here: a plant that stands many climates is never at its
 * best in one; one that grows fast spends its soil fast; defences slow it; a big one costs more to keep; and its seeds are
 * many and weak or few and strong.
 */
export function plantBody(bytes, at, out) {
  express(bytes, at, t);
  const [wet, warm, breadth, vigour, size, defence, seed, reach, adult, form, hue, shade] = t;
  out.wet = wet;
  out.warm = warm;
  out.breadth = 0.07 + 0.26 * breadth;
  out.best = 1.4 - 0.8 * breadth;
  out.vigour = (0.5 + 1.2 * vigour) * (1 - 0.5 * defence);
  out.spends = (0.5 + 1.2 * vigour) ** 1.3;
  out.size = 0.6 + 0.9 * size;
  out.lives = 0.5 + size;
  out.defence = defence;
  out.seedLife = 0.05 + 0.22 * seed;
  out.seeds = 1 + Math.round(3 * (1 - seed));
  out.reach = 40 + 420 * reach * reach;
  out.adult = 0.3 + 0.5 * adult;
  out.form = FORMS[Math.min(FORMS.length - 1, (form * FORMS.length) | 0)];
  // Over the picture's own colours: light, and from yellow by green to blue, or it would turn them brown.
  out.tint = colour(0.1 + 0.5 * hue, 1, 0.68 + 0.27 * shade);
  return out;
}

/** How well the climate at (x, y) suits that body: 0 to `best`. */
export function suits(body, x, y) {
  const cell = cellAt(x, y) * 4;
  const wet = Land.cells[cell + WET] / 255 - body.wet;
  const warm = Land.cells[cell + WARM] / 255 - body.warm;
  return body.best * Math.exp(-(wet * wet + warm * warm) / (2 * body.breadth * body.breadth));
}

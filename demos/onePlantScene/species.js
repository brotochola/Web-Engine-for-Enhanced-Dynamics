// species.js: what a species is. A card gives, for each trait, the typical value and the least and the most that its genes can
// make of it. So a genome is not a plant from nowhere: with every gene in the middle it is the typical eggplant, each mutation
// moves it from there, and no number of them makes it another species.

import { mixer } from '../ecosystemScene/genes.js';

export const GENES = 32;

/** Times are in years. Climates and tastes go from 0 to 1, and hues round the wheel (0 is red, 0.33 green, 0.67 blue). */
export const eggplant = {
  name: 'Eggplant',
  traits: {
    //            typical, least, most
    warm:        [0.78, 0.55, 1.0], // the climate it likes
    wet:         [0.6, 0.35, 0.85],
    stands:      [0.24, 0.14, 0.4], // how far from it it still does well
    vigour:      [1, 0.7, 1.35], // the sugar its leaves make
    adult:       [0.35, 0.24, 0.55],
    old:         [1.2, 0.8, 1.9],
    size:        [1, 0.72, 1.3],
    leafHue:     [0.27, 0.16, 0.42],
    poison:      [0.35, 0, 0.95], // in its leaves; the fruit is left with some of it
    fruits:      [4, 1.6, 7.4], // how many it keeps at a time
    fruitSize:   [1, 0.6, 1.4],
    fruitLong:   [0.6, 0, 1], // from round to long
    sweet:       [0.35, 0.05, 1],
    fruitHue:    [0.79, 0.29, 1.29], // purple, and with enough mutations any other
    fruitStrong: [0.62, 0.25, 0.95], // how much of a colour it is
    fruitLight:  [0.36, 0.26, 0.74],
  },
};

const mixers = new Map();

/** The body that `genes` make of a species, in `out`: a number a trait of its card. */
export function bodyOf(species, genes, out) {
  const names = Object.keys(species.traits);
  if (!mixers.has(species)) mixers.set(species, { express: mixer(names, GENES, 9127), mix: new Float32Array(names.length) });
  const { express, mix } = mixers.get(species);
  express(genes, 0, mix);
  for (let t = 0; t < names.length; t++) {
    const [typical, least, most] = species.traits[names[t]];
    // Half and half is the typical one.
    out[names[t]] = mix[t] < 0.5 ? least + (typical - least) * mix[t] * 2 : typical + (most - typical) * (mix[t] * 2 - 1);
  }
  return out;
}

/** Every gene in the middle. */
export const typical = (genes) => genes.fill(128);

/** Changes `genes` as copying them does; `much`, 0 to 1, is how much. */
export function mutate(genes, much, rng) {
  for (let g = 0; g < genes.length; g++) {
    if (rng() < 0.15 + 0.5 * much) genes[g] = Math.max(0, Math.min(255, Math.round(genes[g] + (rng() + rng() - 1) * 200 * much)));
  }
  return genes;
}

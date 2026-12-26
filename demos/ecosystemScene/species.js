// species.js: what a species is. A card (herbarium.js, fauna.js) gives, for each trait, the typical value and the least and the
// most that its genes can make of it. So a genome is not an animal or a plant from nowhere: with every gene in the middle it is
// the typical one, each mutation moves it from there, and no number of them makes a sheep of a cow.

import { PLANT_GENES, mixer } from './genes.js';

/** Numbers of a genome. */
export const GENES = PLANT_GENES;

const mixers = new Map();

/** The body that the genome at `at` in `genes` makes of a species, in `out`: a number a trait of its card. */
export function bodyOf(species, genes, at, out) {
  const names = Object.keys(species.traits);
  if (!mixers.has(species)) mixers.set(species, { express: mixer(names, species.genes ?? GENES, 9127), mix: new Float32Array(names.length) });
  const { express, mix } = mixers.get(species);
  express(genes, at, mix);
  for (let t = 0; t < names.length; t++) {
    const [middle, least, most] = species.traits[names[t]];
    // Half and half is the typical one.
    out[names[t]] = mix[t] < 0.5 ? least + (middle - least) * mix[t] * 2 : middle + (most - middle) * (mix[t] * 2 - 1);
  }
  return out;
}

/** Where a value of a trait is on its card: 0 at the least, a half at the typical one, 1 at the most. */
export function along([middle, least, most], v) {
  if (v < middle) return (0.5 * (v - least)) / (middle - least);
  return most > middle ? 0.5 + (0.5 * (v - middle)) / (most - middle) : 0.5;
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

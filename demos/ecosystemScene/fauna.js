// fauna.js: the species of animals: a card each, as the plants' (species.js), and the body it makes of a genome.
//
// Weight sets the most: what being alive costs goes with its 3/4 power, as in real animals, so a kilo of rabbit burns more than
// a kilo of fox, and a small one has to eat all the time. What makes one better than the typical one of its species (legs,
// eyes, teeth, gut, coat) costs it more to keep: nobody is good at everything for nothing.

import { ANIMAL_GENES, colour } from './genes.js';
import { SIGHT } from './params.js';
import { bodyOf } from './species.js';

/** Times are in years, weights in kilos, speeds in px a second. */
export const rabbit = {
  name: 'Rabbit',
  many: 'Rabbits',
  picture: 'rabbit',
  color: '#5aa3ee',
  genes: ANIMAL_GENES,
  eats: { leaves: 1, fruit: 1, meat: 0 }, // how much of its gut is for each
  traits: {
    //            typical, least, most
    weight:      [2, 1.1, 3.6],
    speed:       [44, 32, 60], // walking
    sprint:      [2.7, 1.9, 3.5], // running, of its walk
    wind:        [2.4, 1.2, 4.6], // seconds it can run at a stretch
    sight:       [104, 66, 130],
    bite:        [1, 0.65, 1.5],
    digests:     [0.6, 0.42, 0.78], // of what it eats
    resists:     [0.25, 0, 0.9], // of the plants' poison
    coat:        [0.5, 0.1, 0.95], // how well it stands the cold
    adult:       [0.3, 0.2, 0.5],
    old:         [2.4, 1.6, 4],
    litter:      [4, 1.6, 7.4],
    gives:       [0.45, 0.25, 0.65], // of its energy, to its young
    hungry:      [0.78, 0.55, 0.95], // it looks for food under this share of what it can hold
    spares:      [0.22, 0, 0.5], // what it leaves of a plant, of its full size, so that it grows again; starving, it leaves less
    sweetTooth:  [0.6, 0, 1.4],
    minds:       [0.5, 0, 1], // how much it minds a bitter leaf
    bold:        [0.1, 0, 0.5], // how hard it strikes back
    fear:        [0.75, 0.2, 1], // how far off it runs from a hunter, of its sight
    social:      [0.55, 0, 1], // how much it keeps with its own
    home:        [0.5, 0, 1], // how much it keeps near where it was born
    coatHue:     [0.075, 0.03, 0.115],
    coatStrong:  [0.3, 0.02, 0.6],
    coatLight:   [0.68, 0.24, 0.96],
  },
};

export const fox = {
  name: 'Fox',
  many: 'Foxes',
  picture: 'fox',
  color: '#e8842e',
  genes: ANIMAL_GENES,
  eats: { leaves: 0, fruit: 0.6, meat: 1 },
  traits: {
    weight:      [6, 3.6, 10],
    speed:       [42, 31, 58],
    sprint:      [3.6, 2.6, 4.5],
    wind:        [3.6, 2, 6.5],
    sight:       [122, 84, 130],
    bite:        [1, 0.65, 1.5],
    digests:     [0.72, 0.55, 0.86],
    resists:     [0.2, 0, 0.8],
    coat:        [0.6, 0.15, 0.95],
    adult:       [0.8, 0.5, 1.3],
    old:         [5, 3.2, 8],
    litter:      [3, 1.4, 5.6],
    gives:       [0.45, 0.25, 0.65],
    hungry:      [0.62, 0.35, 0.9],
    spares:      [0.3, 0.1, 0.6],
    sweetTooth:  [0.5, 0, 1.4],
    minds:       [0.5, 0, 1],
    bold:        [0.6, 0.2, 1],
    fear:        [0.1, 0, 0.6],
    social:      [0.12, 0, 0.9],
    home:        [0.25, 0, 0.9],
    coatHue:     [0.062, 0.02, 0.11],
    coatStrong:  [0.8, 0.1, 0.95],
    coatLight:   [0.55, 0.2, 0.92],
  },
};

/** Their places here are what `species` is in the animals' columns: new ones go last. */
export const FAUNA = [rabbit, fox];

/** What costs to keep. */
const DEAR = ['speed', 'sprint', 'wind', 'sight', 'bite', 'digests', 'resists', 'coat'];

/** 0 at the least of the card, a half at the typical value, 1 at the most. */
function along([middle, least, most], v) {
  if (v < middle) return (0.5 * (v - least)) / (middle - least);
  return most > middle ? 0.5 + (0.5 * (v - middle)) / (most - middle) : 0.5;
}

/** The body that the genome at `at` in `genes` makes of species `kind`, in `out`. */
export function animalBody(kind, genes, at, out) {
  const card = FAUNA[kind];
  bodyOf(card, genes, at, out);
  let sum = 0;
  for (const trait of DEAR) sum += along(card.traits[trait], out[trait]);
  out.expense = 0.4 + (1.2 * sum) / DEAR.length;
  out.burns = out.weight ** 0.75;
  out.radius = 4.6 * Math.cbrt(out.weight);
  out.sight = Math.min(SIGHT, out.sight);
  out.tint = colour(out.coatHue, out.coatStrong, Math.min(0.97, out.coatLight + 0.06));
  return out;
}

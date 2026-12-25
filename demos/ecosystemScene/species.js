// species.js: what a species is. A card gives, for each trait, the typical value and the least and the most that its genes can
// make of it. So a genome is not an animal or a plant from nowhere: with every gene in the middle it is the typical one, each
// mutation moves it from there, and no number of them makes a sheep of a cow.

import { PLANT_GENES, mixer } from './genes.js';

/** Numbers of a genome. */
export const GENES = PLANT_GENES;

/**
 * Times are in years. Climates and tastes go from 0 to 1, and hues round the wheel (0 is red, 0.33 green, 0.67 blue).
 * `bears`: what its decorations are: 'fruit'; 'flower', that stays one; or null, only seeds.
 */
export const eggplant = {
  name: 'Eggplant',
  many: 'Eggplants',
  picture: 'eggplant',
  bears: 'fruit',
  hang: [[-13, -23], [12, -27], [3, -18], [-21, -17], [20, -19], [-5, -33]], // its fruits, from its foot (art/flora.py)
  seeds: 6, // of a fruit, that may come to something
  bulk: 1, // of its leaves, to who eats them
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
    // The soil. What it needs of each to do its best, of a very rich soil:
    needsN:      [0.34, 0.2, 0.5], // nitrogen, for its leaves
    needsP:      [0.3, 0.16, 0.45], // phosphorus, for its flowers and seeds
    needsK:      [0.32, 0.18, 0.5], // potassium, to take the sugar to its fruits
    ph:          [6.2, 5.3, 7.3],
    phStands:    [0.9, 0.5, 1.5],
    fixes:       [0, 0, 0], // how much of its nitrogen it gets from the air
    frost:       [0.34, 0.22, 0.46], // under this warmth it sleeps, and well under it, it dies
    keeps:       [3, 1, 6], // the years its seeds wait in the soil
    shade:       [0.12, 0, 0.4], // 0: it needs all the sun; 1: it does as well with none
  },
};

/** A bean: smaller and quicker, with long pods. The bacteria in its roots take nitrogen from the air, and it pays them in sugar. */
export const bean = {
  name: 'Bean',
  many: 'Beans',
  picture: 'bean',
  bears: 'fruit',
  hang: [[-12, -26], [11, -29], [1, -21], [-19, -19], [18, -20], [-3, -36]],
  seeds: 5,
  bulk: 0.8,
  traits: {
    warm:        [0.66, 0.45, 0.9],
    wet:         [0.55, 0.3, 0.8],
    stands:      [0.24, 0.14, 0.4],
    vigour:      [1, 0.7, 1.35],
    adult:       [0.26, 0.18, 0.42],
    old:         [0.85, 0.6, 1.4],
    size:        [0.86, 0.62, 1.15],
    leafHue:     [0.22, 0.14, 0.32],
    poison:      [0.2, 0, 0.7],
    fruits:      [5, 2.5, 7.4],
    fruitSize:   [0.72, 0.5, 1.1],
    fruitLong:   [0.95, 0.8, 1],
    sweet:       [0.12, 0, 0.4],
    fruitHue:    [0.14, -0.1, 0.3],
    fruitStrong: [0.55, 0.2, 0.9],
    fruitLight:  [0.6, 0.4, 0.8],
    needsN:      [0.34, 0.2, 0.5],
    needsP:      [0.34, 0.2, 0.5],
    needsK:      [0.28, 0.16, 0.45],
    ph:          [6.5, 5.7, 7.5],
    phStands:    [0.8, 0.45, 1.4],
    fixes:       [0.7, 0.2, 1],
    frost:       [0.3, 0.18, 0.42],
    keeps:       [4, 1.5, 8],
    shade:       [0.25, 0, 0.55],
  },
};

/** Grass: asks for little, stands the cold, and comes back when it is bitten. Its seeds fall from their heads: no fruit. */
export const grass = {
  name: 'Grass',
  many: 'Grass',
  picture: 'grass',
  bears: null,
  seeds: 5,
  bulk: 0.55,
  traits: {
    warm:        [0.52, 0.3, 0.8],
    wet:         [0.5, 0.25, 0.8],
    stands:      [0.3, 0.18, 0.46],
    vigour:      [0.72, 0.5, 1],
    adult:       [0.14, 0.09, 0.26],
    old:         [2.6, 1.6, 4.5],
    size:        [1, 0.7, 1.35],
    leafHue:     [0.21, 0.13, 0.36],
    poison:      [0.03, 0, 0.5],
    fruits:      [2, 1, 4],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.02, 0, 0.1],
    fruitHue:    [0.12, 0.12, 0.12],
    fruitStrong: [0.5, 0.5, 0.5],
    fruitLight:  [0.6, 0.6, 0.6],
    needsN:      [0.24, 0.12, 0.4],
    needsP:      [0.14, 0.08, 0.28],
    needsK:      [0.16, 0.08, 0.3],
    ph:          [6.3, 5.2, 7.5],
    phStands:    [1.2, 0.7, 1.8],
    fixes:       [0, 0, 0],
    frost:       [0.14, 0.04, 0.26],
    keeps:       [3, 1, 7],
    shade:       [0.3, 0.1, 0.6],
  },
};

/** An apple tree: years to grow and many to live, out of the reach of who grazes, with sweet fruit every year. */
export const apple = {
  name: 'Apple tree',
  many: 'Apple trees',
  picture: 'apple',
  bears: 'fruit',
  tall: true, // it shades the plots round it, and grown, its leaves are out of reach
  hang: [[-22, -58], [18, -66], [2, -48], [-6, -76], [30, -52], [-32, -46]],
  seeds: 3,
  bulk: 4,
  traits: {
    warm:        [0.5, 0.3, 0.75],
    wet:         [0.6, 0.35, 0.85],
    stands:      [0.24, 0.15, 0.38],
    vigour:      [1.1, 0.8, 1.45],
    adult:       [3, 1.8, 5],
    old:         [26, 15, 45],
    size:        [0.95, 0.7, 1.25],
    leafHue:     [0.27, 0.18, 0.4],
    poison:      [0.25, 0, 0.8],
    fruits:      [5, 2.4, 7.4],
    fruitSize:   [0.9, 0.6, 1.3],
    fruitLong:   [0.08, 0, 0.5],
    sweet:       [0.6, 0.15, 1],
    fruitHue:    [0.99, 0.69, 1.29],
    fruitStrong: [0.75, 0.35, 0.95],
    fruitLight:  [0.42, 0.3, 0.74],
    needsN:      [0.28, 0.16, 0.44],
    needsP:      [0.26, 0.14, 0.4],
    needsK:      [0.34, 0.2, 0.52],
    ph:          [6.4, 5.4, 7.4],
    phStands:    [0.9, 0.5, 1.5],
    fixes:       [0, 0, 0],
    frost:       [0.16, 0.05, 0.28],
    keeps:       [5, 2, 10],
    shade:       [0.35, 0.1, 0.6],
  },
};

/** Clover: low, and it lives where there is little nitrogen, for it takes its own from the air. Who comes after it finds more. */
export const clover = {
  name: 'Clover',
  many: 'Clover',
  picture: 'clover',
  bears: 'flower',
  hang: [[-9, -8], [8, -9], [0, -11], [14, -6], [-15, -6], [3, -5]],
  flower: 0.55, // the size of its flowers
  seeds: 4,
  bulk: 0.45,
  traits: {
    warm:        [0.5, 0.3, 0.76],
    wet:         [0.58, 0.35, 0.82],
    stands:      [0.26, 0.16, 0.42],
    vigour:      [0.78, 0.55, 1.05],
    adult:       [0.16, 0.1, 0.3],
    old:         [1.8, 1.1, 3],
    size:        [1, 0.72, 1.3],
    leafHue:     [0.25, 0.17, 0.38],
    poison:      [0.08, 0, 0.5],
    fruits:      [3, 1.5, 6],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.05, 0, 0.2],
    fruitHue:    [0.94, 0.74, 1.14],
    fruitStrong: [0.55, 0.2, 0.9],
    fruitLight:  [0.78, 0.62, 0.86],
    needsN:      [0.26, 0.14, 0.42],
    needsP:      [0.24, 0.12, 0.4],
    needsK:      [0.18, 0.1, 0.34],
    ph:          [6.5, 5.6, 7.6],
    phStands:    [0.8, 0.45, 1.4],
    fixes:       [0.62, 0.2, 0.95],
    frost:       [0.18, 0.06, 0.3],
    keeps:       [4, 1.5, 9],
    shade:       [0.35, 0.1, 0.65],
  },
};

/** A thistle: thorns and bitter leaves, that hardly anyone eats. It does well where the rest were eaten, and on poor soil. */
export const thistle = {
  name: 'Thistle',
  many: 'Thistles',
  picture: 'thistle',
  bears: 'flower',
  hang: [[0, -42], [-8, -34], [9, -36], [-13, -26], [14, -27], [3, -31]],
  flower: 0.95,
  seeds: 5,
  bulk: 0.7,
  traits: {
    warm:        [0.6, 0.35, 0.88],
    wet:         [0.4, 0.18, 0.7],
    stands:      [0.3, 0.18, 0.46],
    vigour:      [0.86, 0.6, 1.15],
    adult:       [0.32, 0.2, 0.55],
    old:         [1.5, 0.9, 2.6],
    size:        [0.95, 0.68, 1.25],
    leafHue:     [0.36, 0.26, 0.47],
    poison:      [0.8, 0.3, 1],
    fruits:      [3, 1.5, 5.5],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.04, 0, 0.15],
    fruitHue:    [0.83, 0.63, 1.03],
    fruitStrong: [0.68, 0.3, 0.95],
    fruitLight:  [0.6, 0.42, 0.8],
    needsN:      [0.16, 0.08, 0.3],
    needsP:      [0.14, 0.07, 0.28],
    needsK:      [0.16, 0.08, 0.3],
    ph:          [6.9, 5.6, 8],
    phStands:    [1.2, 0.7, 1.8],
    fixes:       [0, 0, 0],
    frost:       [0.2, 0.08, 0.34],
    keeps:       [5, 2, 10],
    shade:       [0.1, 0, 0.35],
  },
};

/** A fern: it wants rain, a sour soil and somebody else's shade. */
export const fern = {
  name: 'Fern',
  many: 'Ferns',
  picture: 'fern',
  bears: null,
  seeds: 7,
  bulk: 0.6,
  traits: {
    warm:        [0.46, 0.26, 0.72],
    wet:         [0.74, 0.52, 0.95],
    stands:      [0.22, 0.14, 0.36],
    vigour:      [0.8, 0.55, 1.05],
    adult:       [0.4, 0.25, 0.7],
    old:         [5, 3, 9],
    size:        [0.95, 0.7, 1.3],
    leafHue:     [0.28, 0.2, 0.4],
    poison:      [0.45, 0.1, 0.9],
    fruits:      [2, 1, 4],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.02, 0, 0.1],
    fruitHue:    [0.1, 0.1, 0.1],
    fruitStrong: [0.5, 0.5, 0.5],
    fruitLight:  [0.5, 0.5, 0.5],
    needsN:      [0.26, 0.14, 0.4],
    needsP:      [0.14, 0.07, 0.26],
    needsK:      [0.2, 0.1, 0.34],
    ph:          [5.5, 4.7, 6.5],
    phStands:    [0.8, 0.45, 1.3],
    fixes:       [0, 0, 0],
    frost:       [0.18, 0.06, 0.3],
    keeps:       [3, 1, 6],
    shade:       [0.92, 0.6, 1],
  },
};

/** Wild flowers: quick to come where the ground is bare, and quick to go. The colour is in their genes. */
export const wildflower = {
  name: 'Wild flower',
  many: 'Wild flowers',
  picture: 'wildflower',
  bears: 'flower',
  hang: [[0, -31], [-7, -26], [8, -25], [-10, -18], [11, -17], [2, -22]],
  flower: 0.85,
  seeds: 7,
  bulk: 0.35,
  traits: {
    warm:        [0.58, 0.34, 0.86],
    wet:         [0.5, 0.26, 0.78],
    stands:      [0.26, 0.16, 0.42],
    vigour:      [0.95, 0.68, 1.25],
    adult:       [0.12, 0.08, 0.22],
    old:         [0.6, 0.4, 1.1],
    size:        [1, 0.74, 1.3],
    leafHue:     [0.24, 0.16, 0.36],
    poison:      [0.15, 0, 0.6],
    fruits:      [4, 2, 6.4],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.1, 0, 0.3],
    fruitHue:    [0.6, 0.1, 1.1],
    fruitStrong: [0.8, 0.45, 1],
    fruitLight:  [0.62, 0.45, 0.8],
    needsN:      [0.2, 0.1, 0.34],
    needsP:      [0.2, 0.1, 0.34],
    needsK:      [0.16, 0.08, 0.3],
    ph:          [6.6, 5.4, 7.9],
    phStands:    [1, 0.6, 1.6],
    fixes:       [0, 0, 0],
    frost:       [0.28, 0.16, 0.4],
    keeps:       [8, 3, 15],
    shade:       [0.08, 0, 0.3],
  },
};

/** Reeds: by the water, and nowhere else. */
export const reed = {
  name: 'Reed',
  many: 'Reeds',
  picture: 'reed',
  bears: null,
  shore: true,
  seeds: 9,
  bulk: 0.7,
  traits: {
    warm:        [0.56, 0.34, 0.84],
    wet:         [0.6, 0.3, 0.92],
    stands:      [0.36, 0.22, 0.5],
    vigour:      [0.95, 0.7, 1.25],
    adult:       [0.3, 0.18, 0.5],
    old:         [4, 2.4, 7],
    size:        [0.95, 0.7, 1.25],
    leafHue:     [0.24, 0.16, 0.36],
    poison:      [0.1, 0, 0.5],
    fruits:      [3, 1.5, 5],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.05, 0, 0.15],
    fruitHue:    [0.1, 0.1, 0.1],
    fruitStrong: [0.5, 0.5, 0.5],
    fruitLight:  [0.5, 0.5, 0.5],
    needsN:      [0.2, 0.1, 0.34],
    needsP:      [0.16, 0.08, 0.3],
    needsK:      [0.16, 0.08, 0.3],
    ph:          [6.8, 5.4, 8],
    phStands:    [1.5, 0.9, 2],
    fixes:       [0, 0, 0],
    frost:       [0.16, 0.05, 0.28],
    keeps:       [2, 0.8, 5],
    shade:       [0.15, 0, 0.4],
  },
};

/** A pine: for the cold and the heights. What falls from it sours the soil, and few can live beside it. */
export const pine = {
  name: 'Pine',
  many: 'Pines',
  picture: 'pine',
  bears: null,
  tall: true,
  sours: 0.3, // pH a year, grown
  seeds: 5,
  bulk: 4,
  traits: {
    warm:        [0.3, 0.12, 0.52],
    wet:         [0.52, 0.28, 0.8],
    stands:      [0.22, 0.14, 0.36],
    vigour:      [0.95, 0.7, 1.25],
    adult:       [3.4, 2, 5.6],
    old:         [38, 22, 60],
    size:        [0.95, 0.72, 1.22],
    leafHue:     [0.33, 0.24, 0.44],
    poison:      [0.6, 0.2, 1],
    fruits:      [2, 1, 4],
    fruitSize:   [0.6, 0.6, 0.6],
    fruitLong:   [0, 0, 0],
    sweet:       [0.02, 0, 0.1],
    fruitHue:    [0.1, 0.1, 0.1],
    fruitStrong: [0.5, 0.5, 0.5],
    fruitLight:  [0.5, 0.5, 0.5],
    needsN:      [0.2, 0.1, 0.34],
    needsP:      [0.16, 0.08, 0.3],
    needsK:      [0.18, 0.1, 0.32],
    ph:          [5.3, 4.6, 6.4],
    phStands:    [1, 0.6, 1.5],
    fixes:       [0, 0, 0],
    frost:       [0.02, -0.05, 0.12],
    keeps:       [5, 2, 10],
    shade:       [0.5, 0.25, 0.75],
  },
};

/** A berry bush: a sour soil, and small fruit that everybody likes. */
export const berry = {
  name: 'Berry bush',
  many: 'Berry bushes',
  picture: 'berry',
  bears: 'fruit',
  hang: [[-11, -16], [10, -19], [0, -9], [-3, -25], [17, -10], [-18, -8]],
  seeds: 4,
  bulk: 1.1,
  traits: {
    warm:        [0.44, 0.24, 0.7],
    wet:         [0.62, 0.4, 0.88],
    stands:      [0.23, 0.14, 0.38],
    vigour:      [0.98, 0.7, 1.3],
    adult:       [0.8, 0.5, 1.4],
    old:         [7, 4, 13],
    size:        [1, 0.74, 1.3],
    leafHue:     [0.28, 0.19, 0.4],
    poison:      [0.3, 0, 0.85],
    fruits:      [5.6, 3, 7.4],
    fruitSize:   [0.42, 0.36, 0.66],
    fruitLong:   [0, 0, 0.29],
    sweet:       [0.7, 0.25, 1],
    fruitHue:    [0.68, 0.38, 0.98],
    fruitStrong: [0.6, 0.3, 0.95],
    fruitLight:  [0.38, 0.26, 0.68],
    needsN:      [0.26, 0.14, 0.42],
    needsP:      [0.26, 0.14, 0.42],
    needsK:      [0.24, 0.12, 0.4],
    ph:          [5.4, 4.7, 6.5],
    phStands:    [0.8, 0.45, 1.4],
    fixes:       [0, 0, 0],
    frost:       [0.12, 0.02, 0.24],
    keeps:       [5, 2, 10],
    shade:       [0.4, 0.15, 0.7],
  },
};

/** Their places here are what `species` is in the plants' columns: new ones go last. */
export const FLORA = [eggplant, bean, grass, apple, clover, thistle, fern, wildflower, reed, pine, berry];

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

/** Every gene in the middle. */
export const typical = (genes) => genes.fill(128);

/** Changes `genes` as copying them does; `much`, 0 to 1, is how much. */
export function mutate(genes, much, rng) {
  for (let g = 0; g < genes.length; g++) {
    if (rng() < 0.15 + 0.5 * much) genes[g] = Math.max(0, Math.min(255, Math.round(genes[g] + (rng() + rng() - 1) * 200 * much)));
  }
  return genes;
}

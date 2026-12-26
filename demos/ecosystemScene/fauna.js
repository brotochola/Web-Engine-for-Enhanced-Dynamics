// fauna.js: the species of animals: a card each, as the plants' (species.js), and the body it makes of a genome.
//
// Weight sets the most: what being alive costs goes with its 3/4 power, as in real animals, so a kilo of rabbit burns more than
// a kilo of fox, and a small one has to eat all the time. What makes one better than the typical one of its species (legs,
// eyes, teeth, gut, coat) costs it more to keep: nobody is good at everything for nothing.

import { ANIMAL_GENES, colour } from './genes.js';
import { FLORA } from './herbarium.js';
import { SIGHT } from './params.js';
import { along, bodyOf } from './species.js';

/**
 * Times are in years, speeds in px a second. Besides the traits, what no gene changes:
 *
 *   eats     how much good it gets of leaves (over 1, for who chews them twice), fruit and meat; `fibre`, whether its gut is made
 *            for what is tough; `best`, how much more or less it gets of the leaves of each sort of plant (herbarium.js): what
 *            keeps those who eat leaves from living off the same ones; `reaches`, that it gets to the lowest leaves of the trees; `seeds`, that it pecks them off
 *            anything that has them; `grubs`, how good it is at finding worms and the like where something is rotting
 *   diet     that, in words
 *   hunts    it kills to eat, and those smaller than it run from it. One that eats meat and does not hunt finds it
 *   guards   they close ranks: to hunt one among its own takes a bigger one, or more of them
 *   roots    (in eats) whole plants, dug up: it leaves nothing of them
 *   flies    over water and rock, out of everybody's reach until it comes down
 *   climbs   on the bare rock too, and swims, on any fresh water: neither who hunts it nor its rivals follow it there
 *   fishes   it gets who is under the water, where it is shallow
 *   wet      it swims, and does not leave the water
 *   dear     how much more being alive costs it than another of its weight
 *   keen     how much better than the rest it finds who hides
 *   drawn    how big, of its picture
 *   sleeps   the winter through
 *   kilos    real ones for each of its weight: a year here is a minute, and there would not be plants enough, nor time to get to
 *            them, for a deer of seventy
 *   starts   how many there are at first, how many together, and between how many px from the best place
 */
export const rabbit = {
  name: 'Rabbit',
  many: 'Rabbits',
  picture: 'rabbit',
  genes: ANIMAL_GENES,
  eats: { leaves: 1, fruit: 1, meat: 0, fibre: 0.4, best: { grass: 0.95, herb: 1.15, wood: 0.4, water: 0.3 } },
  diet: 'herbs, grass and fruit',
  kilos: 1,
  starts: { many: 160, together: 8, from: 0, to: 2200 },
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
    moults:      [0.25, 0, 1], // how white it turns for the winter
  },
};

export const fox = {
  name: 'Fox',
  many: 'Foxes',
  picture: 'fox',
  genes: ANIMAL_GENES,
  eats: { leaves: 0, fruit: 0.6, meat: 1 },
  diet: 'meat, and some fruit',
  hunts: true,
  dear: 1.3,
  kilos: 1,
  starts: { many: 6, together: 2, from: 500, to: 2400 },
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
    bold:        [0.3, 0.05, 0.8],
    fear:        [0.1, 0, 0.6],
    social:      [0.12, 0, 0.9],
    home:        [0.25, 0, 0.9],
    coatHue:     [0.062, 0.02, 0.11],
    coatStrong:  [0.8, 0.1, 0.95],
    coatLight:   [0.55, 0.2, 0.92],
    moults:      [0.2, 0, 1],
  },
};

/** A card like another's, but for what is said. */
const like = (card, { traits, ...rest }) => ({ ...card, ...rest, traits: { ...card.traits, ...traits } });

/** Sheep: a gut for grass and a coat for any winter. They are never far from each other. */
export const sheep = like(rabbit, {
  name: 'Sheep', many: 'Sheep', picture: 'sheep', kilos: 11, diet: 'grass, and any low leaves',
  eats: { leaves: 1.3, fruit: 0.7, meat: 0, fibre: 0.95, best: { grass: 1.1, herb: 0.85, wood: 0.35, water: 0.3 } },
  guards: true,
  starts: { many: 50, together: 10, from: 0, to: 2400 },
  traits: {
    weight: [4.6, 2.8, 7.5], speed: [40, 29, 54], sprint: [2.2, 1.6, 3], wind: [3, 1.6, 5.5], sight: [104, 70, 130], digests: [0.66, 0.48, 0.82],
    coat: [0.85, 0.3, 1], adult: [0.6, 0.4, 1], old: [6, 4, 10], litter: [1.6, 1, 3.4], gives: [0.4, 0.22, 0.6], spares: [0.2, 0, 0.5],
    bold: [0.15, 0, 0.6], fear: [0.65, 0.2, 1], social: [0.95, 0.4, 1], home: [0.3, 0, 0.9],
    coatHue: [0.1, 0.05, 0.15], coatStrong: [0.12, 0, 0.45], coatLight: [0.9, 0.16, 0.97],
  },
});

/** Deer: they get to the leaves of the trees, and to their acorns, and leave the grass to others. */
export const deer = like(rabbit, {
  name: 'Deer', many: 'Deer', picture: 'deer', kilos: 11, diet: 'leaves, off the trees too, and fruit',
  eats: { leaves: 1, fruit: 1, meat: 0, fibre: 0.75, best: { grass: 0.65, herb: 1.15, wood: 1.6, water: 0.6 }, reaches: true },
  guards: true,
  starts: { many: 30, together: 6, from: 200, to: 2600 },
  traits: {
    weight: [6.2, 3.8, 10], speed: [46, 34, 62], sprint: [3, 2.2, 3.8], wind: [4, 2.2, 7], sight: [122, 84, 130], digests: [0.62, 0.45, 0.8],
    coat: [0.65, 0.2, 0.98], adult: [0.8, 0.5, 1.3], old: [7, 4.5, 12], litter: [1.4, 1, 3], gives: [0.4, 0.22, 0.6], spares: [0.28, 0.05, 0.55],
    bold: [0.2, 0, 0.7], fear: [0.9, 0.3, 1], social: [0.7, 0.1, 1], home: [0.3, 0, 0.9],
    coatHue: [0.06, 0.025, 0.1], coatStrong: [0.48, 0.15, 0.75], coatLight: [0.58, 0.3, 0.92],
  },
});

/** A boar: it eats whatever there is, digs up plants whole, and does not run from everybody. */
export const boar = like(rabbit, {
  name: 'Boar', many: 'Boars', picture: 'boar', kilos: 12, diet: 'anything, also dead',
  eats: { leaves: 0.65, fruit: 1, meat: 0.8, fibre: 0.5, best: { grass: 0.7, wood: 0.6, water: 0.5 }, grubs: 1, roots: true }, dear: 1.2,
  guards: true,
  starts: { many: 24, together: 6, from: 300, to: 2800 },
  traits: {
    weight: [6.6, 4, 11], speed: [38, 28, 52], sprint: [2.7, 1.9, 3.5], wind: [2.8, 1.4, 5], sight: [92, 60, 126], bite: [1.2, 0.8, 1.7], digests: [0.7, 0.5, 0.86],
    resists: [0.5, 0.1, 1], coat: [0.55, 0.15, 0.95], adult: [0.7, 0.45, 1.1], old: [7, 4.5, 12], litter: [2.8, 1.3, 5.4], spares: [0.1, 0, 0.45],
    minds: [0.3, 0, 1], bold: [0.75, 0.3, 1], fear: [0.4, 0.05, 0.9], social: [0.75, 0.1, 1], home: [0.25, 0, 0.9],
    coatHue: [0.06, 0.02, 0.1], coatStrong: [0.28, 0.05, 0.6], coatLight: [0.4, 0.18, 0.8],
  },
});

/** Wolves: they go for what one of them runs after, and together they bring down what none could alone. */
export const wolf = like(fox, {
  name: 'Wolf', many: 'Wolves', picture: 'wolf', kilos: 5, diet: 'meat',
  eats: { leaves: 0, fruit: 0.2, meat: 1 }, dear: 1.5,
  starts: { many: 9, together: 3, from: 800, to: 2800 },
  traits: {
    weight: [8, 5, 13], speed: [46, 34, 62], sprint: [3.4, 2.5, 4.3], wind: [5, 3, 8.5], coat: [0.75, 0.25, 1], adult: [1.3, 0.8, 2], old: [7, 4.5, 12],
    litter: [2.4, 1.2, 4.8], hungry: [0.58, 0.32, 0.88], bold: [0.6, 0.25, 1], fear: [0.05, 0, 0.5], social: [0.9, 0.3, 1], home: [0.2, 0, 0.8],
    coatHue: [0.09, 0.03, 0.15], coatStrong: [0.1, 0, 0.45], coatLight: [0.62, 0.16, 0.96],
  },
});

/** A bear: berries, roots, mushrooms, and whoever is slow. It fills up in the autumn and sleeps till spring. */
export const bear = like(fox, {
  name: 'Bear', many: 'Bears', picture: 'bear', kilos: 13, diet: 'fruit, leaves, grubs and meat',
  eats: { leaves: 0.5, fruit: 1, meat: 1, fibre: 0.25, grubs: 0.6 }, sleeps: true, fishes: true, dear: 1.75,
  starts: { many: 6, together: 3, from: 1000, to: 3400 },
  traits: {
    weight: [12, 7.5, 19], speed: [36, 27, 50], sprint: [3.2, 2.3, 4.2], wind: [2.2, 1.2, 4], sight: [110, 74, 130], bite: [1.2, 0.8, 1.7], resists: [0.45, 0.1, 0.95],
    digests: [0.66, 0.48, 0.82], coat: [0.85, 0.35, 1], adult: [2, 1.3, 3], old: [14, 9, 24], litter: [1.3, 1, 2.6], hungry: [0.8, 0.5, 0.95],
    spares: [0.12, 0, 0.5], sweetTooth: [1, 0.2, 1.6], bold: [0.35, 0.1, 0.8], fear: [0, 0, 0.3], social: [0.02, 0, 0.5], home: [0.35, 0, 0.9],
    coatHue: [0.06, 0.02, 0.1], coatStrong: [0.45, 0.05, 0.75], coatLight: [0.42, 0.18, 0.95],
  },
});

/** A thrush: it goes from tree to tree, and over the water, with the seeds of what it ate. Its colours are free to go anywhere. */
export const thrush = like(rabbit, {
  name: 'Thrush', many: 'Thrushes', picture: 'thrush', kilos: 0.13, diet: 'fruit, seeds and worms',
  eats: { leaves: 0, fruit: 0.4, meat: 0, seeds: true, grubs: 0.4 }, flies: true,
  starts: { many: 90, together: 6, from: 0, to: 3000 },
  traits: {
    weight: [0.7, 0.42, 1.2], speed: [84, 60, 116], sprint: [1.7, 1.2, 2.3], wind: [5, 2.5, 9], sight: [126, 90, 130], coat: [0.6, 0.15, 0.95],
    adult: [0.3, 0.2, 0.5], old: [2.4, 1.5, 4.4], litter: [3, 1.6, 5.6], sweetTooth: [0.9, 0.1, 1.6], fear: [0.8, 0.3, 1], social: [0.5, 0, 1], home: [0.15, 0, 0.8],
    coatHue: [0.58, 0.08, 1.08], coatStrong: [0.4, 0.05, 0.9], coatLight: [0.6, 0.25, 0.9],
  },
});

/** A goat: it goes where the wolves do not, on the bare rock, and what grows there is enough for it. */
export const goat = like(sheep, {
  name: 'Goat', many: 'Goats', picture: 'goat', kilos: 10, diet: 'anything with leaves, on the rocks too',
  eats: { leaves: 0.9, fruit: 0.7, meat: 0, fibre: 0.9, best: { grass: 0.6, herb: 0.8, wood: 1.15, rock: 1.8, water: 0.2 } }, climbs: true,
  starts: { many: 24, together: 6, from: 0, to: 3000 },
  traits: {
    weight: [4.8, 3, 8], speed: [42, 31, 57], sprint: [2.6, 1.9, 3.4], wind: [3, 1.6, 5.5], digests: [0.66, 0.48, 0.82], resists: [0.45, 0.1, 0.95], coat: [0.8, 0.3, 1],
    adult: [0.6, 0.4, 1], old: [7, 4.5, 11], litter: [1.5, 1, 3], spares: [0.2, 0, 0.5], minds: [0.25, 0, 0.9], bold: [0.4, 0.05, 0.9], social: [0.75, 0.15, 1], home: [0.35, 0, 0.9],
    coatHue: [0.09, 0.03, 0.15], coatStrong: [0.18, 0, 0.6], coatLight: [0.76, 0.2, 0.97],
  },
});

/** A duck: it swims where nobody follows, and walks badly. */
export const duck = like(rabbit, {
  name: 'Duck', many: 'Ducks', picture: 'duck', kilos: 0.7, diet: 'water plants, seeds and grubs',
  eats: { leaves: 0.9, fruit: 0.8, meat: 0, fibre: 0.4, best: { grass: 0.5, herb: 0.6, wood: 0.1, water: 1.6 }, seeds: true, grubs: 0.8 }, swims: true, guards: true,
  starts: { many: 40, together: 8, from: 0, to: 2600 },
  traits: {
    weight: [1.3, 0.8, 2.1], speed: [38, 28, 52], sprint: [2, 1.5, 2.8], wind: [2, 1, 4], sight: [112, 74, 130], digests: [0.6, 0.42, 0.78], coat: [0.75, 0.25, 1],
    adult: [0.35, 0.22, 0.6], old: [3.4, 2.2, 5.6], litter: [4, 1.8, 7], spares: [0.25, 0, 0.55], fear: [0.8, 0.3, 1], social: [0.7, 0.1, 1], home: [0.6, 0, 1],
    coatHue: [0.12, -0.05, 0.45], coatStrong: [0.35, 0, 0.8], coatLight: [0.66, 0.25, 0.97],
  },
});

/** A hawk: all that is small and out in the open is food from up there. */
export const hawk = like(fox, {
  name: 'Hawk', many: 'Hawks', picture: 'hawk', kilos: 0.75, diet: 'mice, birds and rabbits',
  eats: { leaves: 0, fruit: 0, meat: 1.1 }, flies: true, dear: 2.3, keen: 3,
  starts: { many: 8, together: 2, from: 400, to: 3000 },
  traits: {
    weight: [1.4, 0.9, 2.3], speed: [92, 68, 124], sprint: [2.1, 1.5, 2.8], wind: [4.5, 2.4, 8], sight: [130, 100, 130], bite: [1.4, 0.9, 2], digests: [0.74, 0.56, 0.88], coat: [0.65, 0.2, 1],
    adult: [1.4, 0.9, 2.1], old: [6, 4, 10], litter: [1.4, 1, 2.8], hungry: [0.62, 0.35, 0.9], bold: [0.5, 0.2, 0.9], fear: [0, 0, 0.3], social: [0.05, 0, 0.5], home: [0.35, 0, 0.9],
    coatHue: [0.07, 0.02, 0.13], coatStrong: [0.45, 0.05, 0.8], coatLight: [0.55, 0.2, 0.95],
  },
});

/** A mouse: it lives fast, on seeds and whatever crawls, and half the others live on it. */
export const mouse = like(rabbit, {
  name: 'Mouse', many: 'Mice', picture: 'mouse', drawn: 0.62, kilos: 0.06, diet: 'seeds, fruit and grubs',
  eats: { leaves: 0, fruit: 0.8, meat: 0, seeds: true, grubs: 0.6 },
  starts: { many: 160, together: 10, from: 0, to: 2600 },
  traits: {
    weight: [0.45, 0.27, 0.8], speed: [40, 29, 55], sprint: [2.6, 1.8, 3.4], wind: [1.6, 0.8, 3.2], sight: [84, 56, 120], digests: [0.62, 0.44, 0.8], coat: [0.5, 0.1, 0.95],
    adult: [0.18, 0.12, 0.32], old: [1.5, 1, 2.6], litter: [5, 2, 7.8], spares: [0.3, 0, 0.6], fear: [0.8, 0.25, 1], social: [0.35, 0, 1], home: [0.6, 0, 1],
    coatHue: [0.07, 0.02, 0.12], coatStrong: [0.28, 0, 0.7], coatLight: [0.55, 0.2, 0.96],
  },
});

/** A fish: it never leaves the water, whoever comes to it. */
export const fish = like(rabbit, {
  name: 'Fish', many: 'Fish', picture: 'fish', drawn: 0.85, kilos: 0.6, diet: 'water plants and grubs',
  eats: { leaves: 1.1, fruit: 0, meat: 0, fibre: 0.3, best: { grass: 0, herb: 0, wood: 0, rock: 0, water: 1.4 }, grubs: 0.8 }, swims: true, wet: true,
  starts: { many: 200, together: 10, from: 0, to: Infinity },
  traits: {
    weight: [0.9, 0.5, 1.6], speed: [34, 24, 48], sprint: [3, 2.1, 4], wind: [1.4, 0.7, 3], sight: [96, 62, 130], digests: [0.6, 0.42, 0.78], coat: [0.95, 0.6, 1],
    adult: [0.5, 0.32, 0.8], old: [3.4, 2.2, 5.6], litter: [3, 1.4, 6], spares: [0.5, 0.15, 0.75], fear: [0.85, 0.3, 1], social: [0.85, 0.1, 1], home: [0.2, 0, 0.9],
    coatHue: [0.55, 0.3, 1.1], coatStrong: [0.3, 0, 0.9], coatLight: [0.62, 0.25, 0.95], moults: [0, 0, 0],
  },
});

/** Their places here are what `species` is in the animals' columns: new ones go last. */
export const FAUNA = [rabbit, fox, sheep, deer, boar, wolf, bear, thrush, goat, duck, hawk, mouse, fish];
// How much of the good of each plant's leaves gets to each of them, by the plant's species.
for (const { eats } of FAUNA) {
  const { fibre = 0, best = {} } = eats;
  eats.gets = Float32Array.from(FLORA, ({ tough, sort }) => (1 - tough * (1 - fibre)) * (best[sort] ?? 1));
}

/** The colour of a species, as it is with every gene in the middle. */
export const typicalTint = ({ traits: { coatHue, coatStrong, coatLight } }) => colour(coatHue[0], coatStrong[0], Math.min(0.97, coatLight[0] + 0.06));

/** What costs to keep; and so does to be grown early. */
const DEAR = ['speed', 'sprint', 'wind', 'sight', 'bite', 'digests', 'resists', 'coat', 'old'];

/** The body that the genome at `at` in `genes` makes of species `kind`, in `out`. */
export function animalBody(kind, genes, at, out) {
  const card = FAUNA[kind];
  bodyOf(card, genes, at, out);
  let sum = 0;
  for (const trait of DEAR) sum += along(card.traits[trait], out[trait]);
  sum += 1 - along(card.traits.adult, out.adult);
  out.expense = (card.dear ?? 1) * (0.4 + (1.2 * sum) / (DEAR.length + 1));
  out.burns = out.weight ** 0.75;
  out.radius = 4.6 * Math.cbrt(out.weight);
  out.sight = Math.min(SIGHT, out.sight);
  out.tint = colour(out.coatHue, out.coatStrong, Math.min(0.97, out.coatLight + 0.06));
  return out;
}

// herbarium.js: the species of plants, a card each, as the ecosystem has them (demos/ecosystemScene). A card gives, for each trait, the typical value and the least and the most
// that its genes can make of it (species.js). Besides the traits, what no gene changes:
//
//   bears     what its decorations are: 'fruit'; 'flower', that stays one; or null, only seeds
//   hang      where they are, from its foot (art/flora.py)
//   flower    how big its flowers and fruits are drawn, and `blossom` the picture of its flower, if it is not the plain one
//   shape     the picture of its fruit (flora.js), if it is not round, plump or long by its genes; `unripe`, its colour till then
//   seeds     of a fruit, that may come to something
//   blooms    how much of its full size it has to have for it: hardly less than all, but for what lives with who grazes it
//   share     how much of the land it has at the start, to the others'
//   tall      a tree: it shades the plots round it, and grown, its leaves are out of reach but for the lowest
//   sheds     its leaves, where the winter is cold: the two colours between which they turn before
//   sort      'grass', 'herb', 'wood', 'water' or 'rock': each animal is better at some
//   tough     0 to 1: how much of its leaves is fibre, thorns or wax, that only some guts are made for (fauna.js)
//   shore     it lives by the water and nowhere else; `floats`, on fresh water; `rocky`, on the bare rock, under the snow
//   sours     pH a year that it takes off its soil, grown
//   rots      it lives off what is dead, not off the light
//   toxic     0 to 1: how much of the poison is in its fruit too

/** Times are in years. Climates and tastes go from 0 to 1, and hues round the wheel (0 is red, 0.33 green, 0.67 blue). */
export const eggplant = {
  name: 'Eggplant',
  sort: 'herb',
  many: 'Eggplants',
  picture: 'eggplant',
  bears: 'fruit',
  hang: [[-13, -23], [12, -27], [3, -18], [-21, -17], [20, -19], [-5, -33]],
  seeds: 13,
  share: 0.1,
  tough: 0.1,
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
  sort: 'herb',
  many: 'Beans',
  picture: 'bean',
  bears: 'fruit',
  hang: [[-12, -26], [11, -29], [1, -21], [-19, -19], [18, -20], [-3, -36]],
  seeds: 13,
  share: 0.08,
  tough: 0.05,
  traits: {
    warm:        [0.66, 0.45, 0.9],
    wet:         [0.55, 0.3, 0.8],
    stands:      [0.24, 0.14, 0.4],
    vigour:      [1, 0.7, 1.35],
    adult:       [0.26, 0.18, 0.42],
    old:         [1.15, 0.8, 1.8],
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
  sort: 'grass',
  many: 'Grass',
  picture: 'grass',
  bears: null,
  seeds: 6,
  blooms: 0.5,
  share: 1.3,
  tough: 0.45,
  traits: {
    warm:        [0.52, 0.3, 0.8],
    wet:         [0.5, 0.25, 0.8],
    stands:      [0.3, 0.18, 0.46],
    vigour:      [0.72, 0.5, 1],
    adult:       [0.19, 0.12, 0.32],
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
  sort: 'wood',
  many: 'Apple trees',
  picture: 'apple',
  sheds: [0xffe9a0, 0xf08a50],
  bears: 'fruit',
  tall: true,
  hang: [[-22, -58], [18, -66], [2, -48], [-6, -76], [30, -52], [-32, -46]],
  seeds: 3,
  share: 0.08,
  tough: 0.3,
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
  sort: 'herb',
  many: 'Clover',
  picture: 'clover',
  bears: 'flower',
  hang: [[-9, -8], [8, -9], [0, -11], [14, -6], [-15, -6], [3, -5]],
  flower: 0.55,
  seeds: 6,
  blooms: 0.55,
  share: 0.22,
  tough: 0.05,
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
  sort: 'herb',
  many: 'Thistles',
  picture: 'thistle',
  bears: 'flower',
  hang: [[0, -42], [-8, -34], [9, -36], [-13, -26], [14, -27], [3, -31]],
  flower: 0.95,
  seeds: 7,
  share: 0.07,
  tough: 0.55,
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
  sort: 'herb',
  many: 'Ferns',
  picture: 'fern',
  bears: null,
  seeds: 7,
  share: 0.07,
  tough: 0.4,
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
  sort: 'herb',
  many: 'Wild flowers',
  picture: 'wildflower',
  bears: 'flower',
  hang: [[0, -31], [-7, -26], [8, -25], [-10, -18], [11, -17], [2, -22]],
  flower: 0.85,
  seeds: 16,
  blooms: 0.8,
  share: 0.08,
  tough: 0.1,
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
  sort: 'grass',
  many: 'Reeds',
  picture: 'reed',
  bears: null,
  shore: true,
  seeds: 9,
  share: 0.06,
  tough: 0.6,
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
  sort: 'wood',
  many: 'Pines',
  picture: 'pine',
  bears: null,
  tall: true,
  sours: 0.3,
  seeds: 5,
  share: 0.09,
  tough: 0.85,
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
  sort: 'wood',
  many: 'Berry bushes',
  picture: 'berry',
  sheds: [0xf0a060, 0xd85a48],
  bears: 'fruit',
  hang: [[-11, -16], [10, -19], [0, -9], [-3, -25], [17, -10], [-18, -8]],
  seeds: 4,
  share: 0.07,
  tough: 0.25,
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

/** A card like another, but for what is said; that it sheds its leaves, each says for itself. */
const like = (card, { traits, ...rest }) => ({ ...card, sheds: undefined, ...rest, traits: { ...card.traits, ...traits } });

/** An oak: slow, and it outlives everybody. Its acorns are what boars and deer live on in the autumn. */
export const oak = like(apple, {
  name: 'Oak', sort: 'wood', many: 'Oaks', picture: 'oak', sheds: [0xf0b868, 0xd07848], hang: [[-30, -62], [26, -70], [4, -50], [-12, -88], [42, -60], [-44, -66]],
  flower: 0.6, seeds: 1, share: 0.06, tough: 0.55, unripe: 0x8fae58,
  traits: {
    warm: [0.46, 0.28, 0.7], wet: [0.54, 0.32, 0.8], stands: [0.26, 0.16, 0.4], vigour: [1.05, 0.75, 1.35],
    adult: [5, 3, 8], old: [60, 35, 110], leafHue: [0.22, 0.14, 0.34], poison: [0.35, 0.1, 0.8],
    fruits: [6, 3, 7.4], fruitSize: [0.5, 0.42, 0.7], fruitLong: [0.5, 0.3, 0.77], sweet: [0.12, 0, 0.5],
    fruitHue: [0.09, 0.03, 0.15], fruitStrong: [0.45, 0.25, 0.7], fruitLight: [0.42, 0.28, 0.6],
    ph: [6, 4.9, 7.4], phStands: [1.1, 0.6, 1.7], frost: [0.14, 0.04, 0.26], shade: [0.4, 0.15, 0.65],
  },
});

/** An orange tree: heat, rain, and the sweetest fruit there is; a cold winter kills it. */
export const orange = like(apple, {
  name: 'Orange tree', sort: 'wood', many: 'Orange trees', picture: 'orange', hang: [[-18, -46], [14, -54], [0, -34], [-5, -66], [24, -42], [-25, -58]],
  seeds: 3, share: 0.05, tough: 0.4,
  traits: {
    warm: [0.8, 0.58, 1], wet: [0.56, 0.32, 0.8], adult: [2.2, 1.4, 3.8], old: [20, 12, 34], leafHue: [0.3, 0.2, 0.42],
    fruitSize: [0.86, 0.6, 1.25], fruitLong: [0.05, 0, 0.4], sweet: [0.75, 0.2, 1], fruitHue: [0.08, -0.04, 0.2],
    fruitStrong: [0.92, 0.6, 1], fruitLight: [0.44, 0.34, 0.66], ph: [6.3, 5.3, 7.3], frost: [0.38, 0.26, 0.5],
  },
});

/** A palm: on the warm beaches, where hardly anything else stands. */
export const palm = like(apple, {
  name: 'Palm', sort: 'wood', many: 'Palms', picture: 'palm', hang: [[7, -76], [15, -75], [11, -70], [3, -72], [18, -70], [11, -78]],
  shore: true, seeds: 2, share: 0.05, tough: 0.8, unripe: 0x7fa84a,
  traits: {
    warm: [0.8, 0.55, 1], wet: [0.6, 0.25, 0.95], stands: [0.3, 0.2, 0.46], vigour: [0.95, 0.7, 1.25], adult: [2.6, 1.6, 4.4], old: [30, 18, 50],
    leafHue: [0.24, 0.16, 0.36], fruits: [3, 1.4, 6.4], fruitSize: [1, 0.7, 1.35], fruitLong: [0.05, 0, 0.29], sweet: [0.4, 0.1, 0.9],
    fruitHue: [0.07, 0.02, 0.16], fruitStrong: [0.4, 0.25, 0.7], fruitLight: [0.26, 0.18, 0.5],
    needsN: [0.14, 0.06, 0.28], needsP: [0.12, 0.06, 0.26], needsK: [0.18, 0.08, 0.34], ph: [6.9, 5.6, 8.2], phStands: [1.4, 0.8, 2], frost: [0.36, 0.22, 0.48],
  },
});

/** A cactus: where it is hot and it does not rain. It asks for nothing, grows very slowly, and has sweet fruit behind its spines. */
export const cactus = like(eggplant, {
  name: 'Cactus', sort: 'wood', many: 'Cacti', picture: 'cactus', hang: [[0, -56], [-14, -41], [14, -34], [-4, -55], [4, -55], [-11, -41]],
  flower: 0.8, seeds: 4, share: 0.025, tough: 0.95,
  traits: {
    warm: [0.82, 0.55, 1], wet: [0.16, 0, 0.4], stands: [0.26, 0.17, 0.4], vigour: [0.5, 0.34, 0.75], adult: [2.4, 1.5, 4], old: [22, 12, 40],
    size: [0.95, 0.66, 1.3], leafHue: [0.3, 0.2, 0.44], poison: [0.1, 0, 0.6], fruits: [2, 1, 4.4], fruitSize: [0.6, 0.42, 0.85], fruitLong: [0.5, 0.3, 0.77],
    sweet: [0.6, 0.15, 1], fruitHue: [0.95, 0.75, 1.15], fruitStrong: [0.7, 0.4, 0.95], fruitLight: [0.46, 0.32, 0.72],
    needsN: [0.05, 0.02, 0.14], needsP: [0.06, 0.02, 0.16], needsK: [0.08, 0.03, 0.2], ph: [7.3, 6, 8.4], phStands: [1.4, 0.8, 2], frost: [0.24, 0.1, 0.4],
    keeps: [8, 3, 16], shade: [0.02, 0, 0.2],
  },
});

/** A sunflower: all the sun it can get and a rich soil, for one big head of seeds that the birds are after. */
export const sunflower = like(wildflower, {
  name: 'Sunflower', sort: 'herb', many: 'Sunflowers', picture: 'sunflower', hang: [[0, -58], [-9, -46], [10, -42], [-6, -33], [8, -29], [0, -22]],
  flower: 1, blossom: 'sun', seeds: 24, blooms: 0.92, share: 0.06, tough: 0.2,
  traits: {
    warm: [0.66, 0.44, 0.92], wet: [0.46, 0.24, 0.74], vigour: [1.15, 0.8, 1.5], adult: [0.3, 0.2, 0.5], old: [0.9, 0.6, 1.5], poison: [0.12, 0, 0.5],
    fruits: [1, 1, 3.4], fruitSize: [1.1, 0.8, 1.5], sweet: [0.15, 0, 0.4], fruitHue: [0.13, -0.05, 0.31], fruitStrong: [0.95, 0.6, 1], fruitLight: [0.5, 0.36, 0.72],
    needsN: [0.36, 0.2, 0.55], needsP: [0.34, 0.18, 0.52], needsK: [0.36, 0.2, 0.55], frost: [0.32, 0.2, 0.44], keeps: [4, 1.5, 8], shade: [0, 0, 0.2],
  },
});

/** Maize: tall and quick, and the hungriest for nitrogen of all. It does best where beans or clover were. */
export const maize = like(bean, {
  name: 'Maize', sort: 'grass', many: 'Maize', picture: 'maize', hang: [[-6, -32], [6, -39], [-5, -44], [7, -26], [0, -36], [-2, -22]],
  shape: 4, seeds: 22, share: 0.06, tough: 0.3, unripe: 0xc8d878,
  traits: {
    warm: [0.72, 0.5, 0.96], wet: [0.54, 0.32, 0.8], vigour: [1.25, 0.9, 1.6], adult: [0.32, 0.22, 0.5], old: [0.9, 0.6, 1.5], leafHue: [0.24, 0.15, 0.36], poison: [0.05, 0, 0.4],
    fruits: [2, 1, 4.4], fruitSize: [0.95, 0.6, 1.4], sweet: [0.3, 0.05, 0.9], fruitHue: [0.13, -0.1, 0.36], fruitStrong: [0.8, 0.3, 1], fruitLight: [0.55, 0.3, 0.8],
    needsN: [0.42, 0.26, 0.62], needsP: [0.32, 0.18, 0.5], needsK: [0.34, 0.2, 0.52], fixes: [0, 0, 0], frost: [0.36, 0.24, 0.48], shade: [0.02, 0, 0.25],
  },
});

/** A pumpkin: it creeps, with one or two fruits as big as itself, that take a lot of potassium. */
export const pumpkin = like(eggplant, {
  name: 'Pumpkin', sort: 'herb', many: 'Pumpkins', picture: 'pumpkin', hang: [[-13, -11], [12, -12], [0, -9], [-21, -8], [20, -8], [-4, -18]],
  shape: 3, seeds: 22, share: 0.05, tough: 0.25,
  traits: {
    warm: [0.66, 0.44, 0.9], wet: [0.58, 0.34, 0.84], vigour: [1.15, 0.8, 1.5], leafHue: [0.25, 0.16, 0.38], poison: [0.15, 0, 0.7], fruits: [1.6, 1, 4],
    fruitSize: [1.7, 1, 2.6], sweet: [0.3, 0.05, 0.9], fruitHue: [0.08, -0.08, 0.3], fruitStrong: [0.9, 0.4, 1], fruitLight: [0.48, 0.32, 0.78],
    needsN: [0.32, 0.18, 0.5], needsK: [0.44, 0.26, 0.64], frost: [0.33, 0.21, 0.45], shade: [0.2, 0.02, 0.45],
  },
});

/** Strawberries: low, at the edge of the woods, and gone as soon as they are red. */
export const strawberry = like(berry, {
  name: 'Strawberry', sort: 'herb', many: 'Strawberries', picture: 'strawberry', hang: [[-10, -10], [9, -11], [0, -7], [-15, -7], [14, -7], [-2, -14]],
  flower: 0.7, seeds: 12, share: 0.06, tough: 0.05,
  traits: {
    warm: [0.5, 0.3, 0.74], wet: [0.6, 0.38, 0.86], adult: [0.24, 0.15, 0.42], old: [2.2, 1.3, 4], leafHue: [0.27, 0.18, 0.4], poison: [0.06, 0, 0.5], fruits: [4, 2, 7.4],
    fruitSize: [0.56, 0.42, 0.86], fruitLong: [0.5, 0.3, 0.77], sweet: [0.8, 0.3, 1], fruitHue: [1, 0.8, 1.2], fruitStrong: [0.85, 0.5, 1], fruitLight: [0.44, 0.34, 0.8],
    ph: [5.9, 5, 7], frost: [0.18, 0.06, 0.3], keeps: [4, 1.5, 8], shade: [0.5, 0.2, 0.75],
  },
});

/** Lavender: poor, dry, limy ground, where the rest are pale. */
export const lavender = like(thistle, {
  name: 'Lavender', sort: 'herb', many: 'Lavender', picture: 'lavender', hang: [[-3, -37], [6, -35], [-11, -32], [13, -29], [-18, -26], [19, -23]],
  flower: 1, blossom: 'spike', seeds: 6, share: 0.06, tough: 0.5,
  traits: {
    warm: [0.66, 0.42, 0.92], wet: [0.28, 0.08, 0.54], stands: [0.24, 0.16, 0.38], vigour: [0.75, 0.52, 1.02], adult: [0.4, 0.25, 0.7], old: [4.5, 2.6, 8], size: [1, 0.72, 1.3],
    leafHue: [0.3, 0.2, 0.42], poison: [0.55, 0.15, 1], fruits: [5.4, 3, 7.4], fruitHue: [0.74, 0.54, 0.94], fruitStrong: [0.65, 0.3, 0.95], fruitLight: [0.64, 0.46, 0.84],
    needsN: [0.08, 0.03, 0.2], needsP: [0.1, 0.04, 0.22], needsK: [0.12, 0.05, 0.26], ph: [7.6, 6.5, 8.6], phStands: [0.8, 0.45, 1.3], frost: [0.2, 0.08, 0.34], shade: [0.05, 0, 0.25],
  },
});

/** Heather: it covers the sour, cold ground that nobody wants. */
export const heather = like(berry, {
  name: 'Heather', sort: 'wood', many: 'Heather', picture: 'heather', bears: 'flower', hang: [[-11, -18], [10, -21], [0, -12], [-3, -27], [17, -12], [-18, -11]],
  flower: 0.8, blossom: 'spike', seeds: 6, share: 0.06, tough: 0.6,
  traits: {
    warm: [0.34, 0.14, 0.58], wet: [0.6, 0.36, 0.86], vigour: [0.75, 0.52, 1.02], adult: [0.6, 0.38, 1], old: [8, 4.5, 14], size: [0.85, 0.62, 1.15], leafHue: [0.26, 0.16, 0.4], poison: [0.3, 0.05, 0.8],
    fruitSize: [0.6, 0.6, 0.6], fruitLong: [0, 0, 0], sweet: [0.05, 0, 0.2], fruitHue: [0.88, 0.68, 1.08], fruitStrong: [0.7, 0.25, 0.95], fruitLight: [0.66, 0.46, 0.86],
    needsN: [0.08, 0.03, 0.2], needsP: [0.08, 0.03, 0.2], needsK: [0.1, 0.04, 0.22], ph: [4.9, 4.2, 6], phStands: [0.7, 0.4, 1.2], frost: [0.06, -0.02, 0.18], shade: [0.2, 0.02, 0.45],
  },
});

/**
 * A mushroom: the light is nothing to it. It makes its sugar out of what is dead in its plot and those round it, which rots
 * sooner for it and feeds whoever grows there. Its caps are its fruit, and some of the prettiest are not to be eaten.
 */
export const mushroom = like(strawberry, {
  name: 'Mushroom', sort: 'herb', many: 'Mushrooms', picture: 'mushroom', hang: [[1, -22], [-9, -17], [10, -16], [-16, -11], [17, -10], [4, -11]],
  blossom: 'fruit50', shape: 5, rots: true, toxic: 1, seeds: 16, share: 0.08, tough: 0, unripe: 0xe8dcc4,
  traits: {
    warm: [0.5, 0.28, 0.76], wet: [0.72, 0.5, 0.96], stands: [0.24, 0.16, 0.38], vigour: [1, 0.7, 1.35], adult: [0.1, 0.06, 0.2], old: [0.9, 0.5, 1.7],
    leafHue: [0.12, 0.1, 0.16], poison: [0.4, 0, 1], fruits: [3.4, 1.4, 6.4], fruitSize: [0.9, 0.6, 1.3], fruitLong: [0, 0, 0], sweet: [0.1, 0, 0.5],
    fruitHue: [0.04, -0.2, 0.28], fruitStrong: [0.55, 0.1, 1], fruitLight: [0.5, 0.3, 0.86],
    needsN: [0.04, 0.02, 0.1], needsP: [0.04, 0.02, 0.1], needsK: [0.04, 0.02, 0.1], ph: [5.8, 4.8, 7], phStands: [1.2, 0.7, 1.8], frost: [0.24, 0.12, 0.36],
    keeps: [6, 2, 12], shade: [1, 1, 1],
  },
});

/** A water lily: its roots in the mud and its leaves on the water, where there is all the light and nobody else. */
export const lily = like(heather, {
  name: 'Water lily', sort: 'water', many: 'Water lilies', picture: 'lily', hang: [[-3, -9], [13, -3], [-15, -4], [8, -13], [-9, 4], [19, 5]],
  flower: 1, blossom: 'lotus', floats: true, seeds: 8, share: 0.07, tough: 0.1,
  traits: {
    warm: [0.62, 0.4, 0.88], wet: [1, 0.96, 1], stands: [0.24, 0.16, 0.38], vigour: [0.9, 0.62, 1.2], adult: [0.4, 0.26, 0.7], old: [4, 2.4, 7], size: [1, 0.72, 1.3], leafHue: [0.27, 0.17, 0.4],
    poison: [0.12, 0, 0.6], fruits: [2.6, 1.2, 5.4], fruitHue: [0.93, 0.68, 1.18], fruitStrong: [0.35, 0, 0.8], fruitLight: [0.88, 0.62, 0.97],
    needsN: [0.2, 0.1, 0.34], needsP: [0.16, 0.08, 0.3], needsK: [0.16, 0.08, 0.3], ph: [6.4, 5.4, 7.6], phStands: [1.3, 0.8, 1.9], frost: [0.28, 0.16, 0.4], keeps: [4, 1.5, 8], shade: [0.1, 0, 0.35],
  },
});

/** Pondweed: it lives under the water, in less light, and it is what the fish live on. */
export const pondweed = like(lily, {
  name: 'Pondweed', many: 'Pondweed', picture: 'pondweed', bears: null, seeds: 10, blooms: 0.5, share: 0.14, tough: 0.05,
  traits: {
    warm: [0.5, 0.28, 0.8], stands: [0.3, 0.2, 0.46], vigour: [0.95, 0.66, 1.28], adult: [0.13, 0.08, 0.22], old: [2.4, 1.4, 4.2], fruits: [3, 1.4, 5.4], leafHue: [0.33, 0.22, 0.45], poison: [0.03, 0, 0.4],
    needsN: [0.14, 0.07, 0.28], needsP: [0.1, 0.05, 0.22], needsK: [0.1, 0.05, 0.22], frost: [0.16, 0.04, 0.3], shade: [0.6, 0.3, 0.9],
  },
});

/** Stonecrop: fat leaves that keep their water, on bare rock, with next to no soil. */
export const stonecrop = like(heather, {
  name: 'Stonecrop', sort: 'rock', many: 'Stonecrop', picture: 'stonecrop', hang: [[-7, -9], [8, -10], [0, -13], [-14, -5], [15, -6], [2, -5]],
  flower: 0.75, blossom: 'flower', rocky: true, seeds: 9, share: 0.05, tough: 0.35,
  traits: {
    warm: [0.42, 0.2, 0.7], wet: [0.45, 0.15, 0.8], stands: [0.34, 0.22, 0.5], vigour: [0.7, 0.5, 0.95], adult: [0.35, 0.22, 0.6], old: [5, 3, 9], size: [0.9, 0.65, 1.2], leafHue: [0.33, 0.2, 0.5],
    poison: [0.15, 0, 0.7], fruits: [3.4, 1.6, 5.6], fruitHue: [0.14, -0.12, 0.4], fruitStrong: [0.7, 0.3, 0.95], fruitLight: [0.7, 0.5, 0.9],
    needsN: [0.05, 0.02, 0.14], needsP: [0.05, 0.02, 0.14], needsK: [0.05, 0.02, 0.14], ph: [6.6, 5.2, 8.2], phStands: [1.5, 0.9, 2.1], frost: [0.08, -0.02, 0.2], keeps: [6, 2, 12], shade: [0.05, 0, 0.3],
  },
});

/** Juniper: a bush of needles that holds on to the stone, where no tree does. Its berries are what birds cross a range for. */
export const juniper = like(berry, {
  name: 'Juniper', sort: 'wood', many: 'Junipers', picture: 'juniper', rocky: true, seeds: 8, share: 0.05, tough: 0.7, unripe: 0x9fb58a,
  traits: {
    warm: [0.36, 0.16, 0.62], wet: [0.5, 0.22, 0.82], stands: [0.34, 0.22, 0.5], vigour: [0.72, 0.5, 0.98], adult: [0.8, 0.5, 1.3], old: [11, 6, 18], size: [0.95, 0.7, 1.25], leafHue: [0.36, 0.24, 0.5],
    poison: [0.35, 0.05, 0.85], fruits: [4, 1.8, 6.4], fruitSize: [0.62, 0.5, 0.85], fruitHue: [0.62, 0.42, 0.82], fruitStrong: [0.4, 0.1, 0.8], fruitLight: [0.5, 0.3, 0.75], sweet: [0.3, 0, 0.8],
    needsN: [0.07, 0.03, 0.16], needsP: [0.06, 0.02, 0.15], needsK: [0.07, 0.03, 0.16], ph: [6.2, 4.8, 8], phStands: [1.5, 0.9, 2.1], frost: [0.02, -0.06, 0.14], keeps: [5, 2, 10], shade: [0.1, 0, 0.35],
  },
});

/** Their places here are what `species` is in the plants' columns: new ones go last. How long each takes is crops.js. */
export const WILD = [
  eggplant, bean, grass, apple, clover, thistle, fern, wildflower, reed, pine, berry,
  oak, orange, palm, cactus, sunflower, maize, pumpkin, strawberry, lavender, heather, mushroom,
  lily, stonecrop, juniper, pondweed,
];

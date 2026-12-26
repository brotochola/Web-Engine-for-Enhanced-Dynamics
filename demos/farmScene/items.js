// items.js: all that can be in the bag, by its number, and what it costs and does. Seeds and what the plants give go by species.

import { FLORA, speciesOf, sugarOf } from './crops.js';

/** Tools, one of each. */
export const [HOE, CAN, SCYTHE, AXE, POUCH, LENS] = [1, 2, 3, 4, 5, 6];
export const [WOOD, GREENS, COMPOST, ASH, LIME, SPRINKLER, SCARECROW, EGG, WOOL] = [10, 11, 12, 13, 14, 15, 16, 17, 18];
const SEEDS = 32;
const CROP = 64;
export const seedsOf = (species) => SEEDS + species;
export const cropOf = (species) => CROP + species;
export const isTool = (item) => item >= HOE && item <= LENS;
export const isSeed = (item) => item >= SEEDS && item < CROP;
export const isCrop = (item) => item >= CROP;
/** What the crate takes. */
export const sells = (item) => isCrop(item) || item === EGG || item === WOOL;
/** Of seeds, or of what a plant gives. */
export const kindOf = (item) => (isCrop(item) ? item - CROP : item - SEEDS);

/** What a species gives, one and many, where it is not its own name; and what it is worth, if not by its sugar. */
const GIVES = {
  'Clover': ['Clover flower', 'clover flowers', 4], 'Berry bush': ['Berries', 'berries'], 'Apple tree': ['Apple', 'apples'], 'Orange tree': ['Orange', 'oranges'],
  'Sunflower': ['Sunflower head', 'sunflower heads'], 'Oak': ['Acorn', 'acorns', 6], 'Palm': ['Coconut', 'coconuts'], 'Cactus': ['Prickly pear', 'prickly pears'],
  'Juniper': ['Juniper berries', 'juniper berries', 14], 'Grass': ['Grass seed', 'grass seed', 1], 'Fern': ['Fern spores', 'fern spores', 1], 'Reed': ['Reed heads', 'reed heads', 3],
  'Pine': ['Pine cone', 'pine cones', 4], 'Thistle': ['Thistle head', 'thistle heads', 5], 'Lavender': ['Lavender', 'lavender', 18], 'Heather': ['Heather', 'heather', 8],
  'Mushroom': ['Mushroom', 'mushrooms', 34], 'Wild flower': ['Wild flower', 'wild flowers', 5], 'Water lily': ['Water lily', 'water lilies', 12], 'Stonecrop': ['Stonecrop', 'stonecrop', 10],
};

export const givesOf = (species) => GIVES[FLORA[species].name] ?? [FLORA[species].name, FLORA[species].many.toLowerCase()];
/** The price of one, of a species, a fruit's size and its sweetness: the energy there is in it. */
export const priceOf = (species, size, sweet) => givesOf(species)[2] ?? 55 * sugarOf(size, sweet);
export const usualPrice = (species) => priceOf(species, FLORA[species].traits.fruitSize[0], FLORA[species].traits.sweet[0]);

/** How good it is, by the care its plant had: from how much, its name, and how much more it is worth. */
export const GRADES = [[0, 'plain', 1], [0.75, 'silver', 1.25], [0.9, 'gold', 1.5]];
export const gradeOf = (care) => (care >= GRADES[2][0] ? 2 : care >= GRADES[1][0] ? 1 : 0);

const OTHER = {
  [HOE]: ['Hoe', 'Tills the earth, and turns in what grows on it'], [CAN]: ['Watering can', 'Fill it at the well or in fresh water'],
  [SCYTHE]: ['Scythe', 'Cuts weeds and dry straw for greens. It spares what you sowed'], [AXE]: ['Axe', 'Fells trees and bushes'],
  [POUCH]: ['Seed pouch', 'Use it on a ripe plant to keep its seeds, with its genes'], [LENS]: ['Magnifying glass', 'Shows what a plot has, and what its plant lacks'],
  [WOOD]: ['Wood', 'Burn it in the fire pit for ash'], [GREENS]: ['Greens', 'Rot them in the heap for compost'],
  [COMPOST]: ['Compost', 'A little of everything, now and as it rots'], [ASH]: ['Wood ash', 'Potassium, and it makes the soil less sour'],
  [LIME]: ['Lime', 'Raises the pH a good deal'], [SPRINKLER]: ['Sprinkler', 'Waters the nine plots round it every dawn'],
  [SCARECROW]: ['Scarecrow', 'No rabbit comes within five plots of it'], [EGG]: ['Duck egg', 'For the crate'], [WOOL]: ['Wool', 'For the crate'],
};
export function nameOf(item) {
  if (isSeed(item)) return `${FLORA[kindOf(item)].name} ${TREES.includes(kindOf(item)) ? 'sapling' : 'seeds'}`;
  return isCrop(item) ? givesOf(kindOf(item))[0] : OTHER[item][0];
}
export const tellOf = (item) => OTHER[item]?.[1] ?? '';

const sp = speciesOf;
/** What is sold as a sapling. */
export const TREES = [sp('Berry bush'), sp('Apple tree'), sp('Orange tree')];
/** What can be sown, with the price of its seeds and what its packet says. */
export const PACKETS = [
  { species: sp('Strawberry'), price: 100, when: [0, 2], tell: 'Fruit in 6 days, and again every 4. Mild weather' },
  { species: sp('Bean'), price: 35, when: [0, 1, 2], tell: 'One crop in 5 days. Brings nitrogen to the soil, and sours it a little' },
  { species: sp('Clover'), price: 6, when: [0, 1, 2], tell: 'Not to sell: till it in after 4 days, and it feeds the soil' },
  { species: sp('Sunflower'), price: 14, when: [0, 1], tell: 'One head in 7 days' },
  { species: sp('Maize'), price: 32, when: [1], tell: 'One crop in 7 days. Very hungry for nitrogen' },
  { species: sp('Eggplant'), price: 75, when: [1], tell: 'Fruit in 8 days, and again every 4. Heat, and a rich soil' },
  { species: sp('Pumpkin'), price: 55, when: [1, 2], tell: 'Two big ones in 10 days. Asks for potassium' },
  { species: sp('Berry bush'), price: 280, when: [0, 1, 2, 3], tell: 'Grown in 20 days. Fruit twice a year. Likes a sour soil' },
  { species: sp('Apple tree'), price: 500, when: [0, 1, 2, 3], tell: 'Fruit every autumn, from its second year' },
  { species: sp('Orange tree'), price: 650, when: [0, 1, 2, 3], tell: 'Fruit twice a year, where the winter is mild' },
];

/** What each level of a tool costs, and what it is. */
export const UPGRADES = {
  [HOE]: [[400, 'Steel hoe', 'Tills three plots in a row'], [1600, 'Plough hoe', 'Tills nine plots at once']],
  [CAN]: [[400, 'Copper can', 'Waters three in a row, and holds 60'], [1600, 'Rose can', 'Waters nine at once, and holds 120']],
  [AXE]: [[500, 'Steel axe', 'Fells a tree in half the blows']],
};
/** The plots a tool of that level is for: one, three in a row, or nine. */
export const HOLDS = [30, 60, 120];
export const ENERGY = { [HOE]: 2, [CAN]: 1, [SCYTHE]: 1, [AXE]: 3 };
export const LIME_PRICE = 40;
export const SPRINKLER_PRICE = 450;
export const SCARECROW_PRICE = 160;

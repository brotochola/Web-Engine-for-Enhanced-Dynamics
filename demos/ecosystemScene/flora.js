// flora.js: how the plants look: their pictures by name, and the colours that go over them.

import { colour } from './genes.js';
import { FLORA } from './herbarium.js';

/** The pictures of a plant as it grows, and of a fruit by its size (art/flora.py). */
export const STAGES = 12;
export const SIZES = 5;
export const MOST_FRUITS = 6;
/** Everything is drawn this much smaller than its picture. */
export const SCALE = 0.82;

/** Those with a picture for each number of fruits they have, with their caps. */
const CAPS = ['eggplant', 'bean'];
const STEMS = ['mushroom'];
/** And those with one for when they seed. */
const HEADS = ['grass', 'fern', 'reed', 'pine'];

/** Of each species: its pictures from sprout to grown, and then grown with 1 to MOST_FRUITS fruits, small and big. */
export const PICTURES = FLORA.map(({ picture, sheds }) => [
  ...Array.from({ length: STAGES }, (_, k) => `flora_${picture}${k}`),
  ...Array.from({ length: MOST_FRUITS * 2 }, (_, k) => {
    if (CAPS.includes(picture)) return `flora_${picture}With${(k >> 1) + 1}${k & 1 ? 'b' : 's'}`;
    if (STEMS.includes(picture)) return `flora_${picture}With${(k >> 1) + 1}`;
    return HEADS.includes(picture) ? `flora_${picture}Seeds` : `flora_${picture}${STAGES - 1}`;
  }),
  // Of those that shed their leaves, in autumn and in winter, half as many of each.
  ...(sheds === undefined ? [] : ['Fall', 'Bare'].flatMap((when) => Array.from({ length: STAGES / 2 }, (_, k) => `flora_${picture}${when}${k}`))),
]);
/** Where in them those of autumn begin. */
export const FALLS = STAGES + MOST_FRUITS * 2;

/** The picture that says which species it is: grown, and with something on it if that is how it is known. */
export const portrait = ({ picture }) => (STEMS.includes(picture) ? `${picture}With3` : `${picture}${STAGES - 1}`);

/** From colour a to b. */
export function blend(a, b, t) {
  const part = (shift) => {
    const from = (a >> shift) & 255;
    return Math.round(from + (((b >> shift) & 255) - from) * t) << shift;
  };
  return part(16) | part(8) | part(0);
}

/** Light, over the picture's own green: poison makes it bluer and darker. */
export const leafColour = ({ leafHue, poison }) => colour(leafHue + 0.12 * poison, 0.6, 0.92 - 0.14 * poison);

/** The colour of its ripe fruit. A dark yellow is mud: near it, it is lighter. */
export function fruitColour({ fruitHue, fruitStrong, fruitLight }) {
  const yellow = Math.max(0, Math.cos((fruitHue - 0.14) * 2 * Math.PI)) ** 2;
  return colour((fruitHue + 1) % 1, Math.min(1, fruitStrong + 0.25 * yellow), Math.min(0.85, fruitLight + 0.1 + 0.1 * yellow));
}

/** Its fruit: round, plump or long. */
export const fruitShape = ({ fruitLong }) => (fruitLong < 0.3 ? 0 : fruitLong < 0.78 ? 1 : 2);

/** How many pictures of fruits there are, and which is that of a body of that card: the card's own, or by its genes. Those three
 * come with the place of their cap empty, for the plants with caps, and whole, for the rest. */
export const SHAPES = 9;
export const fruitPicture = (body, { shape, picture }) => shape ?? fruitShape(body) + (CAPS.includes(picture) ? 0 : 6);

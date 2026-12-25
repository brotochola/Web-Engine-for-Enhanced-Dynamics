// colours.js: how a plant and its fruit look, from its body (species.js).

import { colour } from '../ecosystemScene/genes.js';

/** Light, over the picture's own green: poison makes it bluer and darker. */
export const leafColour = ({ leafHue, poison }) => colour(leafHue + 0.12 * poison, 0.6, 0.92 - 0.14 * poison);
/** The colour of its ripe fruit. A dark yellow is mud: near it, it is lighter. */
export function fruitColour({ fruitHue, fruitStrong, fruitLight }) {
  const yellow = Math.max(0, Math.cos((fruitHue - 0.14) * 2 * Math.PI)) ** 2;
  return colour((fruitHue + 1) % 1, Math.min(1, fruitStrong + 0.25 * yellow), Math.min(0.85, fruitLight + 0.1 + 0.1 * yellow));
}
/** The picture of its fruit. */
export const fruitShape = (of) => (of.fruitLong < 0.3 ? 0 : of.fruitLong < 0.78 ? 1 : 2);

/** From colour a to b. */
export function blend(a, b, t) {
  const part = (shift) => {
    const from = (a >> shift) & 255;
    return Math.round(from + (((b >> shift) & 255) - from) * t) << shift;
  };
  return part(16) | part(8) | part(0);
}

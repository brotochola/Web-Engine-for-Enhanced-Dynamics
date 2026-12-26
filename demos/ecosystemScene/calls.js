// calls.js: how animals find each other farther off than they see. The world is cut in wide squares, and each keeps the last one
// of each species that was there, and the last one that was looking for a mate: its call, or its smell on the wind. Whoever
// looks for one asks the squares round it.

import { FAUNA } from './fauna.js';
import { WORLD } from './land.js';

const { SharedResource, Transform } = WEED;

/** px a side of a square. */
const FAR = 512;
const SIDE = Math.ceil(WORLD / FAR);

export class Calls extends SharedResource {
  /** Entity ids plus 1; 0, nobody. A row of squares for each species. */
  static schema = {
    is: { type: Int32Array, length: FAUNA.length * SIDE * SIDE },
    courts: { type: Int32Array, length: FAUNA.length * SIDE * SIDE },
  };
}

const square = (v) => Math.min(SIDE - 1, Math.max(0, Math.floor(v / FAR)));
const placeOf = (species, x, y) => (species * SIDE + square(y)) * SIDE + square(x);

/** Animal i, of a species, is at (x, y); `courts`, and looks for a mate. */
export function call(i, species, x, y, courts) {
  const at = placeOf(species, x, y);
  Calls.is[at] = i + 1;
  if (courts) Calls.courts[at] = i + 1;
}

/**
 * One of a species that called in `calls` and `fits` says yes to, or -1: the nearest of the first ring of squares round (x, y)
 * that has any, up to `rings` of them. Where there are many it looks no farther than next door.
 */
export function heard(calls, species, x, y, rings, fits) {
  const col = square(x);
  const row = square(y);
  let found = -1;
  let near = Infinity;
  for (let ring = 0; ring <= rings && found < 0; ring++) {
    for (let r = Math.max(0, row - ring); r <= Math.min(SIDE - 1, row + ring); r++) {
      // Of the rows between the first and the last, the ends.
      const step = Math.abs(r - row) === ring ? 1 : 2 * ring;
      for (let c = col - ring; c <= col + ring; c += step) {
        const j = c < 0 || c >= SIDE ? -1 : calls[(species * SIDE + r) * SIDE + c] - 1;
        if (j < 0 || Transform.active[j] === 0 || !fits(j)) continue;
        const d = (Transform.x[j] - x) ** 2 + (Transform.y[j] - y) ** 2;
        if (d < near) [near, found] = [d, j];
      }
    }
  }
  return found;
}

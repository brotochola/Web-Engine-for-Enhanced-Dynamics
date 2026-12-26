// land.js: the land, in shared memory. Four bytes a cell, one block: every thread reads it, and the ground's shader draws
// the same bytes as a picture. The page makes it with Perlin noise as the scene loads (makeLand), before anything spawns.
// What the plants take from the soil is soil.js.

import { LAND_SIDE, SEED } from './params.js';

const { SharedResource, Noise2D } = WEED;

/** px a side of a cell. */
export const CELL = 24;
export const WORLD = LAND_SIDE * CELL;

/** The bytes of a cell, in Land.cells[cell * 4 + …]. */
export const HEIGHT = 0;
export const WET = 1;
export const WARM = 2;
export const FERTILE = 3;

/** Heights: water below SEA, bare rock from ROCK up. Nobody walks on either. shaders/land.frag has them too. */
export const SEA = 96;
export const ROCK = 196;

export class Land extends SharedResource {
  static schema = {
    cells: { type: Uint8Array, length: LAND_SIDE * LAND_SIDE * 4 },
  };
}

/** The cell a place of the world is in (a place outside is in the nearest one, which is sea). */
export function cellAt(x, y) {
  let c = (x / CELL) | 0;
  let r = (y / CELL) | 0;
  c = c < 0 ? 0 : c >= LAND_SIDE ? LAND_SIDE - 1 : c;
  r = r < 0 ? 0 : r >= LAND_SIDE ? LAND_SIDE - 1 : r;
  return r * LAND_SIDE + c;
}

/** Whether an animal can stand at (x, y): neither water nor rock. */
export function walkable(x, y) {
  const height = Land.cells[cellAt(x, y) * 4];
  return height >= SEA && height < ROCK;
}

/** 0 to 1: how well things grow at (x, y). */
export function fertility(x, y) {
  return Land.cells[cellAt(x, y) * 4 + FERTILE] / 255;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Cells a continent's feature spans: seas and ranges are this wide whatever the land's size. */
const FEATURE = 250;
/** The noise is worked out once in this many cells a side, and between them by straight lines. */
const COARSE = 4;

/**
 * Writes a land of `side` cells a side into `cells`; the same seed makes the same land. `water` is how much higher the sea is,
 * `continents` how big the pieces of land are, `warmth` and `rain` how much more of each there is all over, and `heights` how high
 * the ranges are (options.js). The wide noise is read on a coarse grid (a sixteenth of the cells) and only its last octave on
 * every cell; or on one in `every` a side, the rest being like it: a sketch, to look at while it is chosen.
 */
export function makeLand(cells, side, seed, options, every) {
  landMaker(cells, side, seed, options, every)(0, side);
}

/** The same by parts, for a wide land takes a while: a function that makes the rows from one to another (a multiple of `every`). */
export function landMaker(cells, side, seed = SEED, { water = 0, continents = 1, warmth = 0, rain: rains = 0, heights = 1 } = {}, every = 1) {
  const wide = coarseNoise(side, seed, FEATURE * continents);
  const { points, ground, crest, wet, warm, patch } = wide;
  const fine = new Noise2D(seed * 5 + 1);
  const grain = 32 / FEATURE;
  return (first, end) => {
    for (let r = first; r < end; r += every) {
      const fr = (r % COARSE) / COARSE;
      const row = ((r / COARSE) | 0) * points;
      for (let c = 0; c < side; c += every) {
        const fc = (c % COARSE) / COARSE;
        const p = row + ((c / COARSE) | 0);
        const w00 = (1 - fr) * (1 - fc);
        const w01 = (1 - fr) * fc;
        const w10 = fr * (1 - fc);
        const w11 = fr * fc;
        const at = (field) => field[p] * w00 + field[p + 1] * w01 + field[p + points] * w10 + field[p + points + 1] * w11;

        // The sea closes the world on every side.
        const edge = Math.min(c, r, side - 1 - c, side - 1 - r) / (side * 0.09);
        const rise = at(ground) - water + fine.sample(c * grain, r * grain) * 0.033 - 1.5 * (1 - smooth(0, 1, edge));
        // Ranges stand along the lines where their noise crosses 0, inland only.
        const ridge = at(crest);
        const peaks = ridge > 0 ? ridge * ridge * smooth(0.1, 0.38, rise) * 0.6 * heights : 0;
        const lift = rise < 0 ? rise * 0.9 : rise * 0.34 + peaks;
        const height = Math.round(Math.min(255, Math.max(0, SEA + lift * 175)));

        const up = clamp01((height - SEA) / (255 - SEA));
        const heat = clamp01(0.92 + warmth - Math.abs(r / side - 0.5) * 1.25 + at(warm) - up * 0.55);
        const rain = clamp01(0.5 + rains + at(wet) + (1 - smooth(0, 0.12, up)) * 0.12);
        let fertile = 0;
        if (height >= SEA + 2 && height < ROCK) {
          // Height and bare sand take it away. Rain and warmth only help: which climate is good is each plant's own affair.
          fertile = (0.38 + 0.62 * smooth(0.16, 0.72, rain)) * (0.45 + 0.55 * smooth(0.12, 0.5, heat));
          fertile *= (1 - smooth(0.3, 0.62, up)) * smooth(0, 6, height - SEA);
          fertile *= 0.55 + 0.45 * clamp01(0.5 + at(patch));
        }
        const cell = (r * side + c) * 4;
        cells[cell + HEIGHT] = height;
        cells[cell + WET] = Math.round(rain * 255);
        cells[cell + WARM] = Math.round(heat * 255);
        cells[cell + FERTILE] = Math.round(clamp01(fertile) * 255);
        for (let more = 1; more < every; more++) cells.copyWithin(cell + more * 4, cell, cell + 4);
      }
      for (let more = 1; more < every; more++) cells.copyWithin((r + more) * side * 4, r * side * 4, (r + 1) * side * 4);
    }
  };
}

/** The wide noise on the coarse grid, a point past the land's edge on the far sides. */
function coarseNoise(side, seed, feature) {
  const shape = new Noise2D(seed * 5 + 1);
  const bend = new Noise2D(seed * 5 + 2);
  const range = new Noise2D(seed * 5 + 3);
  const rain = new Noise2D(seed * 5 + 4);
  const heat = new Noise2D(seed * 5 + 5);
  const points = Math.ceil(side / COARSE) + 1;
  const field = () => new Float32Array(points * points);
  const wide = { points, ground: field(), crest: field(), wet: field(), warm: field(), patch: field() };
  for (let r = 0, p = 0; r < points; r++) {
    const v = (r * COARSE) / feature;
    for (let c = 0; c < points; c++, p++) {
      const u = (c * COARSE) / feature;
      // The coasts wind: the noise is read at a place bent by more noise.
      const bu = u + bend.fbm(u * 1.7, v * 1.7, 3) * 0.35;
      const bv = v + bend.fbm(u * 1.7 + 41.3, v * 1.7 + 17.9, 3) * 0.35;
      wide.ground[p] = 0.16 + shape.fbm(bu, bv, 5) * 1.05;
      wide.crest[p] = 1 - Math.abs(range.fbm(bu * 0.9 + 9.1, bv * 0.9 + 3.7, 4)) * 3.4;
      wide.wet[p] = rain.fbm(u * 1.3, v * 1.3, 5) * 1.15;
      wide.warm[p] = heat.fbm(u * 0.8, v * 0.8, 3) * 0.45;
      wide.patch[p] = rain.fbm(u * 9 + 5.5, v * 9 + 8.1, 2) * 1.6;
    }
  }
  return wide;
}

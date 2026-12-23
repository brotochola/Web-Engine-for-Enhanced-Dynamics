// land.js: the land, in shared memory. Four bytes a cell, one block: every thread reads it, and the ground's shader draws
// the same bytes as a picture. Made with Perlin noise by the LandWorkers (landWorker.js), before anything spawns.

import { LAND_SIDE, SEED } from './params.js';

const { SharedResource, Noise2D } = WEED;

/** px a side of a cell. */
export const CELL = 16;
export const WORLD = LAND_SIDE * CELL;

/** The bytes of a cell, in Land.cells[cell * 4 + …]. */
export const HEIGHT = 0;
export const WET = 1;
export const WARM = 2;
export const FERTILE = 3;

/** Heights: water below SEA, bare rock from ROCK up. Nobody walks on either. shaders/land.frag and .wgsl have them too. */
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

/** Spreads a number's low 16 bits out, a 0 between each two. */
function spread(n) {
  n = (n | (n << 8)) & 0x00ff00ff;
  n = (n | (n << 4)) & 0x0f0f0f0f;
  n = (n | (n << 2)) & 0x33333333;
  return (n | (n << 1)) & 0x55555555;
}

/** Where a cell falls along a Z-order curve: cells near each other have near numbers. */
export function curveAt(column, row) {
  return (spread(row | 0) * 2 + spread(column | 0)) >>> 0;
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
const FEATURE = 420;

/**
 * Writes the rows [from, to) of a land of `side` cells a side into `cells`. The same seed makes the same land, whoever
 * writes which rows.
 */
export function makeLand(cells, side, from, to, seed = SEED) {
  const shape = new Noise2D(seed * 5 + 1);
  const bend = new Noise2D(seed * 5 + 2);
  const range = new Noise2D(seed * 5 + 3);
  const rain = new Noise2D(seed * 5 + 4);
  const heat = new Noise2D(seed * 5 + 5);
  for (let r = from; r < to; r++) {
    const v = r / FEATURE;
    for (let c = 0; c < side; c++) {
      const u = c / FEATURE;
      // The coasts wind: the noise is read at a place bent by more noise.
      const bu = u + bend.fbm(u * 1.7, v * 1.7, 3) * 0.35;
      const bv = v + bend.fbm(u * 1.7 + 41.3, v * 1.7 + 17.9, 3) * 0.35;
      // The sea closes the world on every side.
      const edge = Math.min(c, r, side - 1 - c, side - 1 - r) / (side * 0.09);
      const ground = 0.16 + shape.fbm(bu, bv, 6) * 1.05 - 1.5 * (1 - smooth(0, 1, edge));
      // Ranges stand along the lines where their noise crosses 0, inland only.
      const crest = 1 - Math.abs(range.fbm(bu * 0.9 + 9.1, bv * 0.9 + 3.7, 4)) * 3.4;
      const inland = smooth(0.1, 0.38, ground);
      const peaks = crest > 0 ? crest * crest * inland * 0.6 : 0;
      const lift = ground < 0 ? ground * 0.9 : ground * 0.34 + peaks;
      const height = Math.round(Math.min(255, Math.max(0, SEA + lift * 175)));

      const up = clamp01((height - SEA) / (255 - SEA));
      const warm = clamp01(0.92 - Math.abs(r / side - 0.5) * 1.25 + heat.fbm(u * 0.8, v * 0.8, 3) * 0.45 - up * 0.55);
      const wet = clamp01(0.5 + rain.fbm(u * 1.3, v * 1.3, 5) * 1.15 + (1 - smooth(0, 0.12, up)) * 0.12);

      let fertile = 0;
      if (height >= SEA + 2 && height < ROCK) {
        // Rain and warmth make it; height and bare sand take it away.
        fertile = smooth(0.16, 0.72, wet) * smooth(0.12, 0.5, warm) * (1 - smooth(0.3, 0.62, up)) * smooth(0, 6, height - SEA);
        fertile *= 0.55 + 0.45 * clamp01(0.5 + rain.fbm(u * 9 + 5.5, v * 9 + 8.1, 2) * 1.6);
      }
      const at = (r * side + c) * 4;
      cells[at + HEIGHT] = height;
      cells[at + WET] = Math.round(wet * 255);
      cells[at + WARM] = Math.round(warm * 255);
      cells[at + FERTILE] = Math.round(clamp01(fertile) * 255);
    }
  }
}

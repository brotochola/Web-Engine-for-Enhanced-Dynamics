// land.js: the land, in shared memory. Four bytes a cell, one block: every thread reads it, and the ground's shader draws
// the same bytes as a picture. The page makes it with Perlin noise as the scene loads (makeLand), before anything spawns.
// What the plants take from the soil is soil.js.

import { Clock } from './clock.js';
import { fixedNumbers } from './genes.js';
import { LAND_SIDE, SEED } from './params.js';
import { DRY, OPEN, riversOf } from './rivers.js';

const { SharedResource, Noise2D } = WEED;

/** px a side of a cell. */
export const CELL = 24;
export const WORLD = LAND_SIDE * CELL;

/** The bytes of a cell, in Land.cells[cell * 4 + …]. */
export const HEIGHT = 0;
export const WET = 1;
export const WARM = 2;
export const FERTILE = 3;

/** What WET says where there is fresh water, and only there. */
export const FRESH = 255;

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

/** Under this warmth the ground is white and the rivers are ice (land.frag has it too). */
export const SNOW = 0.17;

/** Whether one that climbs can: there, or on the rock. */
export const climbable = (x, y) => Land.cells[cellAt(x, y) * 4] >= ROCK || walkable(x, y);
/** Whether there is fresh water there; and whether one that swims can be there: on it, or on land. */
export const underWater = (x, y) => Land.cells[cellAt(x, y) * 4 + WET] === FRESH;
export const swimmable = (x, y) => underWater(x, y) || walkable(x, y);

/** Whether an animal can stand at (x, y): neither water nor rock. A river can be crossed where it is shallow, or when it is ice. */
export function walkable(x, y) {
  const { cells } = Land;
  const at = cellAt(x, y) * 4;
  const height = cells[at];
  if (height >= SEA) return height < ROCK;
  return cells[at + WET] === FRESH && cells[at + WARM] / 255 + Clock.warmer[0] < SNOW - 0.03;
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
 * `rivers` how much fresh water runs on it, `continents` how big the pieces of land are, `warmth` and `rain` how much more of
 * each there is all over, and `heights` how high the ranges are (options.js). The wide noise is read on a coarse grid (a sixteenth of the cells) and only its last octave on
 * every cell; or on one in `every` a side, the rest being like it: a sketch, to look at while it is chosen.
 */
export function makeLand(cells, side, seed, options, every) {
  landMaker(cells, side, seed, options, every)(0, side);
}

/** The same by parts, for a wide land takes a while: a function that makes the rows from one to another (a multiple of `every`). */
export function landMaker(cells, side, seed = SEED, { water = 0, continents = 1, warmth = 0, rain: rains = 0, heights = 1, rivers = 1 } = {}, every = 1) {
  const { points, ground, crest, wet, warm, patch } = coarseNoise(side, seed, FEATURE * continents);
  const fine = new Noise2D(seed * 5 + 1);
  const grain = 32 / FEATURE;
  // Where a cell is on the coarse grid, and what its fields are there.
  let p = 0;
  let w00 = 0;
  let w01 = 0;
  let w10 = 0;
  let w11 = 0;
  const go = (c, r) => {
    const fr = (r % COARSE) / COARSE;
    const fc = (c % COARSE) / COARSE;
    p = ((r / COARSE) | 0) * points + ((c / COARSE) | 0);
    w00 = (1 - fr) * (1 - fc);
    w01 = (1 - fr) * fc;
    w10 = fr * (1 - fc);
    w11 = fr * fc;
  };
  const at = (field) => field[p] * w00 + field[p + 1] * w01 + field[p + points] * w10 + field[p + points + 1] * w11;
  /** The height of the cell it is at, 0 to 255 and beyond. */
  const heightOf = (c, r) => {
    // The sea closes the world on every side.
    const edge = Math.min(c, r, side - 1 - c, side - 1 - r) / (side * 0.09);
    const rise = at(ground) - water + fine.sample(c * grain, r * grain) * 0.033 - 1.5 * (1 - smooth(0, 1, edge));
    // Ranges stand along the lines where their noise crosses 0, inland only.
    const ridge = at(crest);
    const peaks = ridge > 0 ? ridge * ridge * smooth(0.1, 0.38, rise) * 0.6 * heights : 0;
    return SEA + (rise < 0 ? rise * 0.9 : rise * 0.34 + peaks) * 175;
  };
  const rainOf = (up) => 0.5 + rains + at(wet) + (1 - smooth(0, 0.12, up)) * 0.12;
  const upOf = (height) => clamp01((height - SEA) / (255 - SEA));
  const riversKey = [side, seed, continents, water, heights, rains, rivers].join();
  if (lastRivers.key !== riversKey) {
    const fresh = riversOf(side, (c, r) => {
      go(c, r);
      return heightOf(c, r);
    }, (c, r) => {
      go(c, r);
      return clamp01(rainOf(upOf(heightOf(c, r))));
    }, rivers, fixedNumbers(seed * 5 + 6));
    lastRivers = { key: riversKey, fresh };
  }
  const { fresh } = lastRivers;
  /** 0 to 1: how near its cell is to the fresh water. */
  const damp = (c, r) => {
    const n = fresh.side;
    const x = Math.min(n - 1.001, c / fresh.step);
    const y = Math.min(n - 1.001, r / fresh.step);
    const [x0, y0] = [x | 0, y | 0];
    const [fx, fy] = [x - x0, y - y0];
    const q = y0 * n + x0;
    const [right, under] = [x0 + 1 < n ? 1 : 0, y0 + 1 < n ? n : 0];
    return (fresh.damp[q] * (1 - fx) + fresh.damp[q + right] * fx) * (1 - fy) + (fresh.damp[q + under] * (1 - fx) + fresh.damp[q + under + right] * fx) * fy;
  };

  return (first, end) => {
    for (let r = first; r < end; r += every) {
      for (let c = 0; c < side; c += every) {
        go(c, r);
        let height = Math.round(Math.min(255, Math.max(0, heightOf(c, r))));
        const up = upOf(height);
        const river = damp(c, r);
        const heat = clamp01(0.92 + warmth - Math.abs(r / side - 0.5) * 1.25 + at(warm) - up * 0.55);
        const rain = clamp01(rainOf(up) + river * 0.3);
        let fertile = 0;
        if (height >= SEA + 2 && height < ROCK) {
          // Height and bare sand take it away. Rain and warmth only help: which climate is good is each plant's own affair.
          fertile = (0.38 + 0.62 * smooth(0.16, 0.72, rain)) * (0.45 + 0.55 * smooth(0.12, 0.5, heat));
          fertile *= (1 - smooth(0.3, 0.62, up)) * smooth(0, 6, height - SEA);
          fertile *= Math.min(1, 0.55 + 0.45 * clamp01(0.5 + at(patch)) + river * 0.25);
        }
        let moist = Math.min(FRESH - 1, Math.round(rain * 255));
        const here = height < SEA ? DRY : fresh.water[(r >> 1) * (side / 2) + (c >> 1)];
        if (here !== DRY) {
          // Fresh water says so by its rain, and by its height whether it can be crossed.
          moist = FRESH;
          fertile = 0;
          height = here === OPEN ? SEA - 1 : Math.min(ROCK - 1, height);
        }
        const cell = (r * side + c) * 4;
        cells[cell + HEIGHT] = height;
        cells[cell + WET] = moist;
        cells[cell + WARM] = Math.round(heat * 255);
        cells[cell + FERTILE] = Math.round(clamp01(fertile) * 255);
        for (let more = 1; more < every; more++) cells.copyWithin(cell + more * 4, cell, cell + 4);
      }
      for (let more = 1; more < every; more++) cells.copyWithin((r + more) * side * 4, r * side * 4, (r + 1) * side * 4);
    }
  };
}

/** The last wide noise there was: moving the sea or the climate does not change it. */
let last = { key: '', wide: null };
/** And the last rivers: the warmth does not change them, nor does making for good what was seen in a sketch. */
let lastRivers = { key: '', fresh: null };

/** The wide noise on the coarse grid, a point past the land's edge on the far sides. */
function coarseNoise(side, seed, feature) {
  const key = `${side} ${seed} ${feature}`;
  if (last.key === key) return last.wide;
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
  last = { key, wide };
  return wide;
}

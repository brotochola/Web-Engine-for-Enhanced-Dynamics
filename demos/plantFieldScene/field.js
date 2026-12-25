// field.js: the field's plots, in rows. One plant to a plot, and a soil that it spends and that what falls on it feeds.
//
//   ?plants=<n>  about how many plants (default 100 000; to 400 000)
//   ?every=<n>   frames from one of a plant's ticks to the next (default 60)
//   ?logic=<n>, ?spatial=<n>  how many workers of each

import { GENES } from '../onePlantScene/species.js';

const { SharedResource } = WEED;

const param = (name, fallback, least, most) => {
  const raw = Number(WEED.params?.get(name) || NaN);
  return Number.isFinite(raw) ? Math.round(Math.min(most, Math.max(least, raw))) : fallback;
};

export const PLANTS = param('plants', 100_000, 10, 400_000);
export const TICK_EVERY = param('every', 60, 1, 400);
/** A third of the plots are bare at any time: a plant died there, and no seed has come yet. */
const SPARE = 1.5;
const WIDE = 62;
const TALL = 54;
/** A little wider than tall, as a screen. */
export const COLS = Math.max(4, Math.round(Math.sqrt((PLANTS * SPARE * 1.5 * TALL) / WIDE)));
export const ROWS = Math.max(4, Math.ceil((PLANTS * SPARE) / COLS));
export const PLOTS = COLS * ROWS;
const EDGE = 60;
export const WORLD_W = COLS * WIDE + EDGE * 2;
export const WORLD_H = ROWS * TALL + EDGE * 2;

/** The most fruits a plant has at a time. */
export const MOST_FRUITS = 6;

export class Field extends SharedResource {
  static schema = {
    who: { type: Int32Array, length: PLOTS, mailbox: true }, // 0: bare; 1: a seed is taking it; else its plant plus 2
    soil: { type: Float32Array, length: PLOTS }, // 0 to 1
    genes: { type: Uint8Array, length: PLOTS * GENES }, // a row a plant, by its place in the pool
    fruits: { type: Int32Array, length: PLOTS * MOST_FRUITS }, // its decorations
    yearSeconds: { type: Float32Array, length: 1 },
    mutation: { type: Float32Array, length: 1 },
    sown: { type: Int32Array, mailbox: true }, // plants there were at the start
    born: { type: Int32Array, mailbox: true },
    fell: { type: Int32Array, mailbox: true }, // fruits
  };
}

/** The same place always, a little off the middle of its plot, so that the rows are not ruled. */
const off = (plot, k) => (((Math.imul(plot + 1, k) >>> 8) & 255) / 255 - 0.5) * 16;
export const plotX = (plot) => EDGE + ((plot % COLS) + 0.5) * WIDE + off(plot, 0x9e3779b1);
export const plotY = (plot) => EDGE + (Math.floor(plot / COLS) + 0.8) * TALL + off(plot, 0x85ebca6b);

/** A plot up to `far` plots from `plot` each way, -1 off the field. */
export function near(plot, far, rng) {
  const col = (plot % COLS) + Math.floor(rng() * (2 * far + 1)) - far;
  const row = Math.floor(plot / COLS) + Math.floor(rng() * (2 * far + 1)) - far;
  return col < 0 || row < 0 || col >= COLS || row >= ROWS ? -1 : row * COLS + col;
}

/** The climate changes along the field: warmer to the right, wetter to the bottom, and by patches. */
export const warmAt = (x, y) => 0.7 + 0.14 * (x / WORLD_W) + 0.07 * Math.sin(x * 0.0021 + 1) * Math.cos(y * 0.0017);
export const wetAt = (x, y) => 0.52 + 0.14 * (y / WORLD_H) + 0.07 * Math.sin(y * 0.0024) * Math.cos(x * 0.0019 + 2);

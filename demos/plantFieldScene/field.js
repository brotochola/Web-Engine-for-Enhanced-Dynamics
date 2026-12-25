// field.js: the field's plots, in rows, one plant to a plot. soil.js has what is in each.
//
//   ?plants=<n>  about how many plants (default 100 000; to 400 000)
//   ?every=<n>   frames from one of a plant's ticks to the next (default 60)
//   ?logic=<n>, ?spatial=<n>  how many workers of each

import { GENES } from '../onePlantScene/species.js';
import { SOIL_NUMBERS } from './soil.js';

const { SharedResource } = WEED;

const param = (name, fallback, least, most) => {
  const raw = Number(WEED.params?.get(name) || NaN);
  return Number.isFinite(raw) ? Math.round(Math.min(most, Math.max(least, raw))) : fallback;
};

export const PLANTS = param('plants', 100_000, 10, 400_000);
export const TICK_EVERY = param('every', 60, 1, 400);
/** Some plots are bare at any time: a plant died there, and no seed has come yet. */
const SPARE = 1.25;
export const WIDE = 62;
export const TALL = 54;
/** A little wider than tall, as a screen. */
export const COLS = Math.max(4, Math.round(Math.sqrt((PLANTS * SPARE * 1.5 * TALL) / WIDE)));
export const ROWS = Math.max(4, Math.ceil((PLANTS * SPARE) / COLS));
export const PLOTS = COLS * ROWS;
export const EDGE = 60;
export const WORLD_W = COLS * WIDE + EDGE * 2;
export const WORLD_H = ROWS * TALL + EDGE * 2;

/** The most fruits a plant has at a time. */
export const MOST_FRUITS = 6;

export class Field extends SharedResource {
  static schema = {
    who: { type: Int32Array, length: PLOTS, mailbox: true }, // 0: bare; 1: a seed is taking it; else its plant plus 2
    soil: { type: Float32Array, length: PLOTS * SOIL_NUMBERS }, // soil.js
    genes: { type: Uint8Array, length: PLOTS * GENES }, // a row a plant, by its place in the pool
    fruits: { type: Int32Array, length: PLOTS * MOST_FRUITS }, // its decorations
    view: { type: Uint8Array, length: PLOTS * 4 }, // a colour a plot (soilView.js)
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
/** The rock under it: sour in some places and limy in others, pH 4.9 to 7.9. */
export const phAt = (x, y) => 6.4 + 1.05 * Math.sin(x * 0.00063 + 0.8) * Math.cos(y * 0.00081 + 0.3) + 0.45 * Math.sin((x + y) * 0.0017);
/** How rich it is at the start in nitrogen (0), phosphorus (1) and potassium (2): each in places of its own. */
export function richAt(x, y, e) {
  const wave = Math.sin(x * (0.0011 + 0.0003 * e) + e * 2.1) * Math.cos(y * (0.0014 - 0.0002 * e) + e * 1.3) + 0.5 * Math.sin((x - y) * 0.0023 + e);
  return 0.36 + 0.16 * wave;
}

/** The plot at (x, y), -1 off the field. */
export function plotAt(x, y) {
  const col = Math.floor((x - EDGE) / WIDE);
  const row = Math.floor((y - EDGE) / TALL);
  return col < 0 || row < 0 || col >= COLS || row >= ROWS ? -1 : row * COLS + col;
}

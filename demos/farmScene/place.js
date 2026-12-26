// place.js: where the farm is in the valley, and what stands on it. Everything goes by plots from the one before the door.

import { FRESH, HEIGHT, Land, ROCK, SEA, WET } from './land.js';
import { N, NUMBERS, PH } from './nutrients.js';
import { PLOT, PLOT_SIDE, Soil, block, cellOf, freshAt, richness, warmOf, wetOf } from './soil.js';

/** What there is to walk up to: its picture, its place in plots from the door (its foot's middle), and the plots it stands on. */
export const THINGS = [
  { kind: 'house', name: 'Your house', at: [0, -0.28], picture: 'house', plots: [-2, -3, 5, 3], door: [0, 0] },
  { kind: 'crate', name: 'Crate', at: [4, 0.7], picture: 'crate', plots: [4, 0, 1, 1] },
  { kind: 'stall', name: 'Mara’s stall', at: [-6, 0.7], picture: 'stall', plots: [-7, 0, 3, 1] },
  { kind: 'board', name: 'Notices', at: [-9, 0.7], picture: 'board', plots: [-9, 0, 1, 1] },
  { kind: 'heap', name: 'Compost heap', at: [6, 0.7], picture: 'heap', plots: [6, 0, 1, 1] },
  { kind: 'pit', name: 'Fire pit', at: [8, 0.65], picture: 'pit', plots: [8, 0, 1, 1] },
  { kind: 'well', name: 'Well', at: [2.98, -1.5], picture: 'well', plots: [3, -2, 1, 1] },
];
/** Those that only stand there. */
export const LAMPS = [[-3.5, 1.05], [9.5, 1.05], [2.5, 1.05]];
export const FOLK = [{ who: 'mara', name: 'Mara', at: [-6, -0.02] }];

/** The yard, and the field before it: columns and rows from the door, and how many. */
export const YARD = [-10, -3, 21, 5];
export const FIELD = [-9, 3, 19, 11];
/** What is tilled already the first morning. */
const PATCH = [-3, 3, 5, 3];

export const plotOf = (home, col, row) => home + row * PLOT_SIDE + col;
export const placeAt = (home, [col, row]) => [((home % PLOT_SIDE) + 0.5 + col) * PLOT, (Math.floor(home / PLOT_SIDE) + row) * PLOT];
/** Whether a plot is in a rectangle of those above, or up to `more` plots from it. */
export function within(home, plot, [col, row, wide, tall], more = 0) {
  const c = (plot % PLOT_SIDE) - (home % PLOT_SIDE);
  const r = Math.floor(plot / PLOT_SIDE) - Math.floor(home / PLOT_SIDE);
  return c >= col - more && c < col + wide + more && r >= row - more && r < row + tall + more;
}

function each([col, row, wide, tall], home, f) {
  for (let r = row; r < row + tall; r++) for (let c = col; c < col + wide; c++) f(plotOf(home, c, r));
}

/** Finds the best site for a farm: dry flat land with a mild climate and a soil that most crops can stand, and a river not far. */
export function findHome() {
  let best = -1;
  let most = -Infinity;
  const { cells } = Land;
  for (let row = 24; row < PLOT_SIDE - 30; row += 3) {
    for (let col = 24; col < PLOT_SIDE - 24; col += 3) {
      const home = row * PLOT_SIDE + col;
      let bad = 0;
      let rich = 0;
      let sour = 0;
      let poor = 0;
      let n = 0;
      for (let r = -7; r <= 16 && bad === 0; r += 2) {
        for (let c = -13; c <= 13; c += 2) {
          const cell = cellOf(plotOf(home, c, r));
          const height = cells[cell + HEIGHT];
          if (height < SEA + 4 || height >= ROCK - 12 || cells[cell + WET] === FRESH) bad++;
          const at = plotOf(home, c, r) * NUMBERS;
          rich += richness(plotOf(home, c, r));
          sour += Math.abs(Soil.ground[at + PH] - 6.2);
          poor += Math.abs(Soil.ground[at + N] - 0.4);
          n++;
        }
      }
      if (bad > 0) continue;
      let river = 40;
      for (let d = 12; d < 34; d += 2) {
        for (let k = 0; k < 16; k++) {
          const plot = plotOf(home, Math.round(Math.cos(k * 0.3927) * d), Math.round(Math.sin(k * 0.3927) * d) + 4);
          if (plot > 0 && plot < PLOT_SIDE * PLOT_SIDE && freshAt(plot)) river = Math.min(river, d);
        }
      }
      const score = (rich / n) * 2 - Math.abs(warmOf(home) - 0.55) * 9 - Math.abs(wetOf(home) - 0.56) * 3 - river * 0.02 - (sour / n) * 1.6 - (poor / n) * 2;
      if (score > most) [best, most] = [home, score];
    }
  }
  return best;
}

/** Marks out the farm on the land (on the page, before anything lives on it): what is built, what is trodden, and the first patch. */
export function layOut(home) {
  for (const { plots } of THINGS) each(plots, home, block);
  // A path from the door along the yard, wide enough for two.
  each([-10, 1, 20, 1], home, (plot) => { Soil.trodden[plot] = 1; });
  each([0, 0, 1, 3], home, (plot) => { Soil.trodden[plot] = 1; });
  each([2, -1, 2, 2], home, (plot) => { if (Soil.who[plot] === 0) Soil.trodden[plot] = 1; });
  each(PATCH, home, (plot) => {
    Soil.tilled[plot] = 1;
    Soil.trodden[plot] = 0;
  });
}

/** The thing a place is by, or -1: `reach` px from the plots it stands on. */
export function thingBy(home, x, y, reach) {
  const hx = (home % PLOT_SIDE) * PLOT;
  const hy = Math.floor(home / PLOT_SIDE) * PLOT;
  let by = -1;
  let best = reach * reach;
  for (let k = 0; k < THINGS.length; k++) {
    const { plots: [col, row, wide, tall], door } = THINGS[k];
    if (door) {
      if (Math.abs(x - hx - (door[0] + 0.5) * PLOT) < PLOT * 0.75 && y - hy - door[1] * PLOT > -8 && y - hy - door[1] * PLOT < PLOT * 1.2) return k;
      continue;
    }
    const dx = Math.max(hx + col * PLOT - x, 0, x - hx - (col + wide) * PLOT);
    const dy = Math.max(hy + row * PLOT - y, 0, y - hy - (row + tall) * PLOT);
    if (dx * dx + dy * dy >= best) continue;
    by = k;
    best = dx * dx + dy * dy;
  }
  return by;
}

// soilView.js: a colour a plot for what the panel shows of the soil.

import { Field, PLOTS } from './field.js';
import { K, N, OLD_K, OLD_N, OLD_P, P, PH, SOIL_NUMBERS } from './soil.js';

const DARK = [38, 34, 36];
/** What can be shown: its colour where there is most of it (pH goes from sour to limy, by grey). */
export const VIEWS = [
  { key: 'n', name: 'N', full: 'Nitrogen', color: [70, 150, 235], of: (soil, at) => soil[at + N] / 0.8 },
  { key: 'p', name: 'P', full: 'Phosphorus', color: [235, 130, 50], of: (soil, at) => soil[at + P] / 0.8 },
  { key: 'k', name: 'K', full: 'Potassium', color: [175, 110, 230], of: (soil, at) => soil[at + K] / 0.8 },
  { key: 'old', name: 'Organic', full: 'Organic matter', color: [225, 190, 90], of: (soil, at) => (soil[at + OLD_N] + soil[at + OLD_P] + soil[at + OLD_K]) / 0.5 },
  { key: 'ph', name: 'pH', full: 'pH', sour: [226, 84, 62], color: [66, 150, 200], of: (soil, at) => (soil[at + PH] - 4.7) / 3.6 },
];
const MIDDLE = [200, 198, 190];

/** Writes the colours of `view` in `pixels`, four bytes a plot. */
export function paint(view, pixels) {
  const { of, color, sour } = view;
  for (let plot = 0; plot < PLOTS; plot++) {
    const v = Math.max(0, Math.min(1, of(Field.soil, plot * SOIL_NUMBERS)));
    const [from, to, t] = sour ? (v < 0.5 ? [sour, MIDDLE, v * 2] : [MIDDLE, color, v * 2 - 1]) : [DARK, color, v];
    for (let c = 0; c < 3; c++) pixels[plot * 4 + c] = from[c] + (to[c] - from[c]) * t;
    pixels[plot * 4 + 3] = 255;
  }
}

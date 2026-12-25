// lookCloser.js: what the panel says of the plant or the plot that was clicked.

import { K, N, NUMBERS, OLD_K, OLD_N, OLD_P, P, PH } from './nutrients.js';
import { PlantState } from './plant.js';
import { Soil, plantOn, plotAt, warmOf, wetOf } from './soil.js';
import { Clock } from './clock.js';
import { FLORA } from './species.js';

const percent = (v) => `${Math.round(v * 100)} %`;

/** What may hold a plant back, by the column that says how much of it it has. */
const LACKS = { hasN: 'nitrogen', hasP: 'phosphorus', hasK: 'potassium', hasPh: 'the pH', hasWarm: 'the weather', hasWet: 'the rain', hasLight: 'the shade' };

/** What it says of its fruits, by what the species bears. */
const BEARS = {
  fruit: (S, i) => ['Fruit', `${S.hangs[i]}, ${S.sweet[i] > 0.6 ? 'very sweet' : S.sweet[i] > 0.25 ? 'mild' : 'bland'}`],
  flower: (S, i) => ['Flowers', String(S.hangs[i])],
  null: () => ['Fruit', 'none, only seeds'],
};

function tellPlant(i) {
  const S = PlantState;
  const least = Object.keys(LACKS).reduce((a, b) => (S[b][i] < S[a][i] ? b : a));
  const rows = [
    ['Age', S.dies[i] > 0 ? 'dead' : `${S.age[i].toFixed(1)} of ${S.old[i].toFixed(1)} years`],
    ['Held back by', S[least][i] > 0.9 ? 'nothing here' : `${LACKS[least]} (has ${percent(S[least][i])})`],
    BEARS[FLORA[S.species[i]].bears](S, i),
    ['Poison in its leaves', percent(S.poison[i])],
    ['Likes a pH of', `${S.ph[i].toFixed(1)}, give or take ${S.phStands[i].toFixed(1)}`],
  ];
  if (S.fixes[i] > 0) rows.push(['Nitrogen from the air', percent(S.fixes[i])]);
  return { title: `${FLORA[S.species[i]].name}, generation ${S.line[i]}`, rows };
}

function tellPlot(plot) {
  const g = Soil.ground;
  const at = plot * NUMBERS;
  return [
    ['Nitrogen', percent(g[at + N])],
    ['Phosphorus', percent(g[at + P])],
    ['Potassium', percent(g[at + K])],
    ['In organic matter', percent(g[at + OLD_N] + g[at + OLD_P] + g[at + OLD_K])],
    ['pH', g[at + PH].toFixed(1)],
    ['Rain', percent(wetOf(plot))],
    ['Warmth now', percent(warmOf(plot) + Clock.warmer[0])],
    ['Seed waiting', Soil.seed[plot] > 0 ? FLORA[Soil.seed[plot] - 1].name.toLowerCase() : 'none'],
  ];
}

export const look = {
  /** What is at a place of the world. */
  at(x, y) {
    // A plant stands on the lower part of its plot, and its leaves are over the plot behind.
    const below = plotAt(x, y + 18);
    return { plot: below >= 0 && plantOn(below) >= 0 ? below : plotAt(x, y) };
  },

  /** { title, rows: [name, value] } of what `at` found, as it is now. */
  tell({ plot }) {
    if (plot < 0) return { title: 'Nothing there', rows: [] };
    const i = plantOn(plot);
    const plant = i < 0 ? { title: 'Bare ground', rows: [] } : tellPlant(i);
    return { title: plant.title, rows: [...plant.rows, ...tellPlot(plot)] };
  },
};

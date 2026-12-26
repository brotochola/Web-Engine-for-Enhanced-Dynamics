// groundView.js: what the ground's shader reads of the soil, four bytes a plot, gone over a part of the plots each frame (on
// the page). As it is: how green, how much organic matter, its pH, and its nitrogen. Or one thing painted over everything, to
// see it: a colour a plot.

import { K, N, NUMBERS, OLD_K, OLD_N, OLD_P, P, PH } from './nutrients.js';
import { PLOTS, Soil, lives, wetOf } from './soil.js';

const { Layer } = WEED;

/** Frames to go over all of it. */
const FRAMES = 40;
/** And of what was done to it: it shows at once. */
const WORKED_EVERY = 6;
/** How fast the turf follows its soil: of what it is short of it, in each pass. */
const GREENS = 0.12;
const DARK = [38, 34, 36];
const MIDDLE = [200, 198, 190];

/** What can be painted: its colour where there is most of it (pH goes from sour to limy, by grey). */
export const VIEWS = [
  { name: 'N', full: 'Nitrogen', color: [70, 150, 235], of: (g, at) => g[at + N] / 0.8 },
  { name: 'P', full: 'Phosphorus', color: [235, 130, 50], of: (g, at) => g[at + P] / 0.8 },
  { name: 'K', full: 'Potassium', color: [175, 110, 230], of: (g, at) => g[at + K] / 0.8 },
  { name: 'Water', full: 'Water', color: [70, 180, 230], of: (g, at) => Soil.damp[at / NUMBERS] },
  { name: 'Organic', full: 'Organic matter', color: [225, 190, 90], of: (g, at) => (g[at + OLD_N] + g[at + OLD_P] + g[at + OLD_K]) / 0.6 },
  { name: 'pH', full: 'pH', sour: [226, 84, 62], color: [66, 150, 200], of: (g, at) => (g[at + PH] - 4.7) / 3.6 },
];
/** The colours of a view's scale, from none to most. */
export const scaleOf = ({ sour, color }) => (sour ? [sour, MIDDLE, color] : [DARK, color]);

const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export class GroundView {
  constructor() {
    this.plot = 0;
    this.view = null;
    this.first = true;
    this.frame = 0;
  }

  /** Paints one of VIEWS; null, the ground as it is. */
  show(view) {
    this.view = view;
    this.first = true;
    this.plot = 0;
    this.write(PLOTS);
    Layer.get('land').setUniform('uShown', view === null ? 0 : 1);
  }

  /** Each frame. */
  update() {
    this.write(Math.ceil(PLOTS / FRAMES));
    if (this.frame++ % WORKED_EVERY !== 0) return;
    const { tilled, damp, trodden, worked } = Soil;
    for (let plot = 0; plot < PLOTS; plot++) {
      const to = plot * 4;
      worked[to] = tilled[plot] * 255;
      worked[to + 1] = damp[plot] * 255;
      worked[to + 2] = trodden[plot] * 255;
      worked[to + 3] = 255;
    }
    Layer.get('land').updateTexture('worked', worked);
  }

  write(count) {
    const { ground, look } = Soil;
    const until = Math.min(PLOTS, this.plot + count);
    for (let plot = this.plot; plot < until; plot++) {
      const at = plot * NUMBERS;
      const to = plot * 4;
      if (this.view !== null) paint(this.view, ground, at, look, to);
      else if (lives(plot)) {
        // Turf where there is nitrogen and water for it; bare earth where the soil is spent.
        const old = ground[at + OLD_N] + ground[at + OLD_P] + ground[at + OLD_K];
        const green = smooth(0.06, 0.34, ground[at + N] + old * 0.12) * smooth(0.16, 0.42, wetOf(plot)) * (Soil.trodden[plot] === 1 ? 0 : 255);
        look[to] = this.first ? green : Math.round(look[to] + (green - look[to]) * GREENS + (green > look[to] ? 0.5 : -0.5));
        look[to + 1] = clamp(old / 0.7) * 255;
        look[to + 2] = clamp((ground[at + PH] - 4.6) / 3.8) * 255;
        look[to + 3] = clamp(ground[at + N]) * 255;
      }
    }
    this.plot = until;
    if (until < PLOTS) return;
    this.plot = 0;
    this.first = false;
    Layer.get('land').updateTexture('soil', look);
  }
}

function paint(view, ground, at, look, to) {
  const stops = scaleOf(view);
  const v = clamp(view.of(ground, at)) * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(v));
  for (let c = 0; c < 3; c++) look[to + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (v - k);
  look[to + 3] = 255;
}

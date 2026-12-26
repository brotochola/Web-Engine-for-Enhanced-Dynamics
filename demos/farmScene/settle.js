// settle.js: who grows in the valley before you come: patches of wild plants all over it, each of one species and one line that
// has been there for a time. The farm's yard is clear, and in its field there are only weeds.

import { Clock } from './clock.js';
import { FLORA, speciesOf } from './crops.js';
import { Farm } from './farm.js';
import { WORLD, fertility } from './land.js';
import { PLANTS } from './params.js';
import { next, plantAt, suits } from './plant.js';
import { FIELD, YARD, plotOf, within } from './place.js';
import { GENE_RULES } from './rules.js';
import { PLOT, PLOT_SIDE, Soil, has, plotAt, warmOf } from './soil.js';
import { GENES, bodyOf, mutate, typical } from './species.js';

const { GameObject, rng } = WEED;

/** Plants a patch has, and how far out it goes, px. */
const PATCH = 60;
const REACH = 9 * PLOT;
/** The first patches of each species are this near the farm, px. */
const HOME = 1500;
const HOMELY = 2;
/** What it works a frame, ms. */
const WORKS = 14;
/** What nobody finds wild: it was brought by who farms. And of the rest, what there is more or less of than in the ecosystem. */
const SHARES = { 'Eggplant': 0, 'Bean': 0, 'Maize': 0, 'Pumpkin': 0, 'Sunflower': 0, 'Strawberry': 0.03, 'Pine': 0.16, 'Oak': 0.13, 'Apple tree': 0.05, 'Wild flower': 0.14 };
const WEEDS = ['Grass', 'Grass', 'Grass', 'Clover', 'Wild flower', 'Thistle'];

/** Settles the valley over some frames, on the worker. */
export class Settler extends GameObject {
  static components = [];

  onSpawned() {
    this.patches = null;
    this.all = 0;
  }

  tick() {
    if (this.patches === null) {
      this.patches = patches();
      this.all = this.patches.length;
    }
    const from = performance.now();
    while (this.patches.length > 0 && performance.now() - from < WORKS) settle(this.patches.pop());
    Farm.settled[0] = Math.min(0.99, 1 - this.patches.length / (this.all + 1));
    if (this.patches.length > 0) return;
    weeds();
    Farm.settled[0] = 1;
    this.despawn();
  }
}

/** All there are to be, in any order. */
function patches() {
  const shares = FLORA.map((card) => SHARES[card.name] ?? card.share);
  const sum = shares.reduce((a, b) => a + b);
  const all = [];
  shares.forEach((share, species) => {
    const many = Math.round((share / sum) * PLANTS);
    const n = many === 0 ? 0 : Math.max(HOMELY, Math.round(many / PATCH));
    for (let k = 0; k < n; k++) all.push({ species, many: Math.round(many / n), homely: k < HOMELY });
  });
  for (let k = all.length - 1; k > 0; k--) {
    const other = Math.floor(rng() * (k + 1));
    [all[k], all[other]] = [all[other], all[k]];
  }
  return all;
}

/** Whether the wild may have that plot: not in the yard, nor under the plough; and no trees by either. */
function open(species, plot) {
  const home = Farm.home[0];
  if (within(home, plot, YARD, 1) || within(home, plot, FIELD, 1)) return false;
  return FLORA[species].sort !== 'wood' || !(within(home, plot, YARD, 3) || within(home, plot, FIELD, 2));
}

function settle({ species, many, homely }) {
  const { x, y, genes } = place(species, homely);
  for (let left = many, tries = many * 12; left > 0 && tries > 0; tries--) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * REACH;
    const plot = plotAt(x + Math.cos(a) * d, y + Math.sin(a) * d);
    if (plot < 0 || !has(FLORA[species], plot) || !open(species, plot)) continue;
    next.set(genes);
    mutate(next, Clock.mutation[0] * 0.5, rng);
    if (plantAt(plot, species, rng() * 0.9)) left--;
  }
}

/** Where to put a patch of a species, and its line: of some places and lines, the pair that goes together best. */
function place(species, homely) {
  const [hx, hy] = [((Farm.home[0] % PLOT_SIDE) + 0.5) * PLOT, Math.floor(Farm.home[0] / PLOT_SIDE) * PLOT];
  const body = {};
  let best = null;
  let most = -1;
  for (let tries = 0, found = 0; tries < 600 && found < 14; tries++) {
    // Round the farm there is some of each species that can live there; those that cannot go farther.
    const near = homely && (tries < 60 || most > 0.25);
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * HOME;
    const x = near ? hx + Math.cos(a) * d : rng() * WORLD;
    const y = near ? hy + Math.sin(a) * d : rng() * WORLD;
    const plot = plotAt(x, y);
    if (plot < 0 || !has(FLORA[species], plot)) continue;
    found++;
    const genes = typical(new Uint8Array(GENES));
    for (let g = 0; g < GENE_RULES.drift; g++) mutate(genes, 0.3, rng);
    bodyOf(FLORA[species], genes, 0, body);
    const does = suits(body, plot, warmOf(plot)) * (0.4 + fertility(x, y));
    if (does > most) [best, most] = [{ x, y, genes }, does];
  }
  return best ?? { x: hx, y: hy, genes: typical(new Uint8Array(GENES)) };
}

/** What has come up in the field since the last who worked it. */
function weeds() {
  const home = Farm.home[0];
  const [col, row, wide, tall] = FIELD;
  for (let r = row; r < row + tall; r++) {
    for (let c = col; c < col + wide; c++) {
      const plot = plotOf(home, c, r);
      if (Soil.tilled[plot] === 1 || Soil.trodden[plot] === 1 || rng() > 0.34) continue;
      const species = speciesOf(WEEDS[Math.floor(rng() * WEEDS.length)]);
      typical(next);
      mutate(next, 0.4, rng);
      plantAt(plot, species, rng() * 0.6);
    }
  }
}

// settle.js: who is there at the start (options.js), and where: patches of plants all over the land, each of one species and one
// line that has been there for a time, some of each round the best place; and the animals near it.

import { Animal, comesTo, nextAnimal } from './animal.js';
import { Clock } from './clock.js';
import { FAUNA } from './fauna.js';
import { ANIMAL_GENES } from './genes.js';
import { FLORA } from './herbarium.js';
import { WORLD, fertility } from './land.js';
import { Start } from './options.js';
import { next, plantAt, suits } from './plant.js';
import { GENE_RULES } from './rules.js';
import { PLOT, has, plotAt, warmOf } from './soil.js';
import { GENES, bodyOf, mutate, typical } from './species.js';

const { GameObject, rng } = WEED;

/** Plants a patch has, and how far out it goes, px. */
const PATCH = 80;
const REACH = 11 * PLOT;
/** The first patches of each species are this near the best place, px; nearer, if there are few plants in all. */
const HOME = 1100;
const homeOf = (all) => Math.min(HOME, 260 + Math.sqrt(all) * 8);
const HOMELY = 2;
/** What it works a frame, ms. */
const WORKS = 12;
/** How many other places it looks for those who found no room in theirs. */
const AGAIN = 3;

/** Settles the land over some frames, on a worker, with as many of each as Start says. `x`, `y`: the best place. */
export class Settler extends GameObject {
  static components = [];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.home = [x, y];
    this.patches = null;
    this.all = 0;
    this.near = HOME;
  }

  tick() {
    if (this.patches === null) {
      this.patches = patches();
      this.all = this.patches.length;
      this.near = homeOf(Start.plants.reduce((sum, many) => sum + many, 0));
    }
    const from = performance.now();
    while (this.patches.length > 0 && performance.now() - from < WORKS) {
      const one = this.patches.pop();
      const { tried = 0 } = one;
      const left = one.many - patch(one, this.home, this.near);
      if (left > 0 && tried < AGAIN) this.patches.unshift({ ...one, many: left, homely: false, tried: tried + 1 });
    }
    Start.settled[0] = 1 - this.patches.length / (this.all + 1);
    if (this.patches.length > 0) return;
    Start.settled[0] = 1;
    // With the table laid, the guests.
    FAUNA.forEach(({ starts }, species) => release({ ...starts, species, usual: starts.many, many: Start.animals[species] }, this.home));
    this.despawn();
  }
}

/** A patch of `many` of a species, of one line, `homely` within `near` px of `home`. Returns how many found room. */
export function patch({ species, many, homely }, home, near) {
  const { x, y, genes } = place(species, homely, home, near);
  const much = Clock.mutation[0] * 0.5 * Math.min(1, Start.variety[0]);
  let left = many;
  for (let tries = many * 12; left > 0 && tries > 0; tries--) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * REACH;
    const plot = plotAt(x + Math.cos(a) * d, y + Math.sin(a) * d);
    if (plot < 0 || !has(FLORA[species], plot)) continue;
    next.set(genes);
    mutate(next, much, rng);
    if (plantAt(plot, species, rng() * 0.9)) left--;
  }
  return many - left;
}

/** All there are to be, in any order. */
function patches() {
  const all = [];
  Start.plants.forEach((many, species) => {
    const n = many === 0 ? 0 : Math.max(Math.min(HOMELY, many), Math.round(many / PATCH));
    for (let k = 0; k < n; k++) all.push({ species, many: Math.floor((many * (k + 1)) / n) - Math.floor((many * k) / n), homely: k < HOMELY });
  });
  for (let k = all.length - 1; k > 0; k--) {
    const other = Math.floor(rng() * (k + 1));
    [all[k], all[other]] = [all[other], all[k]];
  }
  return all;
}

/**
 * Lets `many` of a species loose, in groups of a family each: round (hx, hy), as far out as leaves each group the room it has
 * when there are `usual` of them; or all over the land, if Start says so.
 */
function release({ species, many, usual, together, from, to }, [hx, hy]) {
  const genes = new Uint8Array(ANIMAL_GENES);
  const reach = to * Math.sqrt(Math.max(1, many / usual));
  // Water may be far from there: those who live in it are wherever it is.
  const all = Start.spread[0] === 1 || reach > WORLD * 0.45;
  let x = hx;
  let y = hy;
  for (let made = 0, tries = Math.max(3000, many * 30); made < many && tries > 0; tries--) {
    if (made % together === 0) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt((from / reach) ** 2 + rng() * (1 - (from / reach) ** 2)) * reach;
      x = all ? rng() * WORLD : hx + Math.cos(a) * d;
      y = all ? rng() * WORLD : hy + Math.sin(a) * d;
      typical(genes);
      for (let g = 0; g < Math.round((GENE_RULES.drift / 3) * Start.variety[0]); g++) mutate(genes, 0.3, rng);
    }
    const px = x + (rng() - 0.5) * together * 14;
    const py = y + (rng() - 0.5) * together * 14;
    if (!comesTo(species, px, py)) {
      // A whole group may have fallen in the water.
      if (made % together === 0) continue;
      x += (rng() - 0.5) * 40;
      y += (rng() - 0.5) * 40;
      continue;
    }
    nextAnimal.set(genes);
    mutate(nextAnimal, Clock.mutation[0] * 0.5 * Math.min(1, Start.variety[0]), rng);
    if (Animal.spawnIndex({ x: px, y: py, species, age: 0.12 + rng() * 0.4 }) < 0) return;
    made++;
  }
}

/** Where to put a patch of a species, and its line: of some places and lines, the pair that goes together best. */
function place(species, homely, [hx, hy], within) {
  const body = {};
  const drift = Math.round(GENE_RULES.drift * Start.variety[0]);
  let best = null;
  let most = -1;
  for (let tries = 0, found = 0; tries < 900 && found < 16; tries++) {
    // Round the best place there is some of each species that can live there; those that cannot go farther.
    const near = homely && (tries < 60 || most > 0.25);
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * within;
    const x = near ? hx + Math.cos(a) * d : rng() * WORLD;
    const y = near ? hy + Math.sin(a) * d : rng() * WORLD;
    const plot = plotAt(x, y);
    if (plot < 0 || !has(FLORA[species], plot)) continue;
    found++;
    const genes = typical(new Uint8Array(GENES));
    for (let g = 0; g < drift; g++) mutate(genes, 0.4, rng);
    bodyOf(FLORA[species], genes, 0, body);
    const does = suits(body, plot, warmOf(plot)) * (0.4 + fertility(x, y));
    if (does > most) [best, most] = [{ x, y, genes }, does];
  }
  return best ?? { x: hx, y: hy, genes: typical(new Uint8Array(GENES)) };
}

/** The best of some places, by the land round them, of those `fits` says yes to. */
export function greenest(random, fits = () => true) {
  let best = [WORLD / 2, WORLD / 2];
  let most = -1;
  for (let t = 0; t < 400; t++) {
    const x = WORLD * (0.2 + random() * 0.6);
    const y = WORLD * (0.2 + random() * 0.6);
    if (!fits(x, y)) continue;
    let sum = 0;
    for (let k = 0; k < 24; k++) sum += fertility(x + Math.cos(k * 2.4) * k * 60, y + Math.sin(k * 2.4) * k * 60);
    if (sum > most) {
      most = sum;
      best = [x, y];
    }
  }
  return best;
}

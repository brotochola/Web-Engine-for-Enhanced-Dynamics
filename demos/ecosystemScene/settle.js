// settle.js: who is there at the start (options.js), and where: patches of plants all over the land, each of one species and one
// line that has been there for a time, some of each round the best place; and the animals near it.

import { Animal, nextAnimal } from './animal.js';
import { Clock } from './clock.js';
import { FAUNA } from './fauna.js';
import { ANIMAL_GENES } from './genes.js';
import { FLORA } from './herbarium.js';
import { WORLD, fertility, walkable } from './land.js';
import { Start } from './options.js';
import { next, plantAt, suits } from './plant.js';
import { GENE_RULES } from './rules.js';
import { PLOT, has, plotAt, warmOf } from './soil.js';
import { GENES, bodyOf, mutate, typical } from './species.js';

const { GameObject, rng } = WEED;

/** Plants a patch has, and how far out it goes, px. */
const PATCH = 80;
const REACH = 11 * PLOT;
/** The first patches of each species are this near the best place, px. */
const HOME = 1100;
const HOMELY = 2;
/** What it works a frame, ms. */
const WORKS = 9;
/** How many other places it looks for those who found no room in theirs. */
const AGAIN = 3;

/** Settles the land over some frames, on a worker, with as many of each as Start says. `x`, `y`: the best place. */
export class Settler extends GameObject {
  static components = [];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.home = [x, y];
    this.patches = null;
  }

  tick() {
    this.patches ??= patches();
    const from = performance.now();
    while (this.patches.length > 0 && performance.now() - from < WORKS) this.plant(this.patches.pop());
    if (this.patches.length > 0) return;
    // With the table laid, the guests.
    FAUNA.forEach(({ starts }, species) => release({ ...starts, species, many: Start.animals[species] }, this.home));
    this.despawn();
  }

  /** A patch of `many` of a species, of one line. */
  plant({ species, many, homely, tried = 0 }) {
    const { x, y, genes } = place(species, homely, this.home);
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
    if (left > 0 && tried < AGAIN) this.patches.unshift({ species, many: left, homely: false, tried: tried + 1 });
  }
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

/** Lets a species loose, in groups of a family each round (hx, hy). */
function release({ species, many, together, from, to }, [hx, hy]) {
  const genes = new Uint8Array(ANIMAL_GENES);
  let x = hx;
  let y = hy;
  for (let made = 0, tries = many * 20; made < many && tries > 0; tries--) {
    if (made % together === 0) {
      const a = rng() * Math.PI * 2;
      const d = from + rng() * (to - from);
      x = hx + Math.cos(a) * d;
      y = hy + Math.sin(a) * d;
      typical(genes);
      for (let g = 0; g < Math.round((GENE_RULES.drift / 3) * Start.variety[0]); g++) mutate(genes, 0.3, rng);
    }
    const px = x + (rng() - 0.5) * together * 14;
    const py = y + (rng() - 0.5) * together * 14;
    if (!walkable(px, py)) {
      // A whole group may have fallen in the water.
      if (made % together === 0) continue;
      x += (hx - x) * 0.2;
      y += (hy - y) * 0.2;
      continue;
    }
    nextAnimal.set(genes);
    mutate(nextAnimal, Clock.mutation[0] * 0.5 * Math.min(1, Start.variety[0]), rng);
    if (Animal.spawnIndex({ x: px, y: py, species, age: 0.12 + rng() * 0.4 }) < 0) return;
    made++;
  }
}

/** Where to put a patch of a species, and its line: of some places and lines, the pair that goes together best. */
function place(species, homely, [hx, hy]) {
  const body = {};
  const drift = Math.round(GENE_RULES.drift * Start.variety[0]);
  let best = null;
  let most = -1;
  for (let tries = 0, found = 0; tries < 900 && found < 16; tries++) {
    // Round the best place there is some of each species that can live there; those that cannot go farther.
    const near = homely && (tries < 60 || most > 0.25);
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * HOME;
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

// settle.js: who is there at the start, and where: patches of plants all over the land, each of one species and one line that has
// been there for a time, more of them round the best place; and the animals near it.

import { Animal, nextAnimal } from './animal.js';
import { Clock } from './clock.js';
import { FAUNA, fox, rabbit } from './fauna.js';
import { ANIMAL_GENES } from './genes.js';
import { WORLD, fertility, walkable } from './land.js';
import { FOXES, PLANTS, RABBITS } from './params.js';
import { next, plantAt, suits } from './plant.js';
import { GENE_RULES } from './rules.js';
import { PLOT, has, plotAt, warmOf } from './soil.js';
import { FLORA, GENES, bodyOf, mutate, typical } from './species.js';

const { GameObject, rng } = WEED;

/** Plants a patch has, about; how far out it goes, px; and how likely it is of each species of FLORA. */
const PATCH = 80;
const REACH = 11 * PLOT;
const SHARES = [0.1, 0.08, 0.26, 0.08, 0.08, 0.07, 0.07, 0.08, 0.06, 0.09, 0.07];
/** The first patches are this near the best place, px. */
const HOME = 1100;
const HOMELY = FLORA.length * 2;
const PLANTS_A_FRAME = 1500;
/** The first animals: how many of each; how many live together; and how far from the best place, px. */
const GROUPS = [
  { species: FAUNA.indexOf(rabbit), many: RABBITS, together: 8, from: 0, to: 2200 },
  { species: FAUNA.indexOf(fox), many: FOXES, together: 2, from: 500, to: 2400 },
];

/** Settles the land over some frames, on a worker. `x`, `y`: the best place. */
export class Settler extends GameObject {
  static components = [];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.home = [x, y];
    this.patches = [];
    this.left = PLANTS;
    this.tries = PLANTS * 12;
  }

  tick() {
    const want = Math.max(4, Math.round(PLANTS / PATCH));
    if (this.patches.length === 0) for (let k = 0; k < want; k++) this.patches.push(patch(k, this.home));
    for (let n = 0; n < PLANTS_A_FRAME && this.left > 0 && this.tries > 0; n++, this.tries--) {
      const { x, y, species, genes } = this.patches[Math.floor(rng() * want)];
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * REACH;
      const plot = plotAt(x + Math.cos(a) * d, y + Math.sin(a) * d);
      if (plot < 0 || !has(FLORA[species], plot)) continue;
      next.set(genes);
      mutate(next, Clock.mutation[0] * 0.5, rng);
      if (plantAt(plot, species, rng() * 0.9)) this.left--;
    }
    if (this.left > 0 && this.tries > 0) return;
    // With the table laid, the guests.
    for (const group of GROUPS) release(group, this.home);
    this.despawn();
  }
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
      for (let g = 0; g < GENE_RULES.drift / 3; g++) mutate(genes, 0.3, rng);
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
    mutate(nextAnimal, Clock.mutation[0] * 0.5, rng);
    if (Animal.spawnIndex({ x: px, y: py, species, age: 0.12 + rng() * 0.4 }) < 0) return;
    made++;
  }
}

/** The k-th patch: of some places and lines, the pair that goes together best. */
function patch(k, [hx, hy]) {
  const body = {};
  let best = null;
  let most = -1;
  // Round the best place there is some of each species.
  const species = k < HOMELY ? k % FLORA.length : pick();
  for (let tries = 0, found = 0; tries < 900 && found < 16; tries++) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * HOME;
    const x = k < HOMELY ? hx + Math.cos(a) * d : rng() * WORLD;
    const y = k < HOMELY ? hy + Math.sin(a) * d : rng() * WORLD;
    const plot = plotAt(x, y);
    if (plot < 0 || !has(FLORA[species], plot)) continue;
    found++;
    const genes = typical(new Uint8Array(GENES));
    for (let g = 0; g < GENE_RULES.drift; g++) mutate(genes, 0.4, rng);
    bodyOf(FLORA[species], genes, 0, body);
    // Round the best place, wherever it does; elsewhere, where it does best.
    const does = suits(body, plot, warmOf(plot)) * (0.4 + fertility(x, y));
    if (does > most) [best, most] = [{ x, y, species, genes }, does];
  }
  return best ?? { x: hx, y: hy, species, genes: typical(new Uint8Array(GENES)) };
}

function pick() {
  let roll = rng() * SHARES.reduce((a, b) => a + b);
  return SHARES.findIndex((share) => (roll -= share) < 0);
}

/** The best of some places, by the land round them. */
export function greenest(random) {
  let best = [WORLD / 2, WORLD / 2];
  let most = -1;
  for (let t = 0; t < 400; t++) {
    const x = WORLD * (0.2 + random() * 0.6);
    const y = WORLD * (0.2 + random() * 0.6);
    let sum = 0;
    for (let k = 0; k < 24; k++) sum += fertility(x + Math.cos(k * 2.4) * k * 60, y + Math.sin(k * 2.4) * k * 60);
    if (sum > most) {
      most = sum;
      best = [x, y];
    }
  }
  return best;
}

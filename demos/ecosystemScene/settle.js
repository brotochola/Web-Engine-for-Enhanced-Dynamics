// settle.js: who is there at the start, and where: patches of plants all over the land, each of one species and one line that has
// been there for a time, more of them round the best place; and the animals near it.

import { Animal, nextAnimal } from './animal.js';
import { Clock } from './clock.js';
import { FAUNA } from './fauna.js';
import { ANIMAL_GENES } from './genes.js';
import { FLORA } from './herbarium.js';
import { WORLD, fertility, walkable } from './land.js';
import { PLANTS, startsWith } from './params.js';
import { next, plantAt, suits } from './plant.js';
import { GENE_RULES } from './rules.js';
import { PLOT, has, plotAt, warmOf } from './soil.js';
import { GENES, bodyOf, mutate, typical } from './species.js';

const { GameObject, rng } = WEED;

/** Plants a patch has, about, and how far out it goes, px. */
const PATCH = 80;
const REACH = 11 * PLOT;
/** The first patches are this near the best place, px. */
const HOME = 1100;
const HOMELY = FLORA.length * 2;
const PLANTS_A_FRAME = 2500;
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
    FAUNA.forEach(({ many, starts }, species) => release({ ...starts, species, many: startsWith(many, starts.many) }, this.home));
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
  // Round the best place there is some of each species that can live there; those that cannot go farther.
  const species = k < HOMELY ? k % FLORA.length : pick();
  for (let tries = 0, found = 0; tries < 900 && found < 16; tries++) {
    const homely = k < HOMELY && (tries < 60 || most > 0.25);
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * HOME;
    const x = homely ? hx + Math.cos(a) * d : rng() * WORLD;
    const y = homely ? hy + Math.sin(a) * d : rng() * WORLD;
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
  let roll = rng() * FLORA.reduce((sum, { share }) => sum + share, 0);
  return Math.max(0, FLORA.findIndex(({ share }) => (roll -= share) < 0));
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

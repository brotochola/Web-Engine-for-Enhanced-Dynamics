// newcomers.js: no land is the only one there is. A species that lived here and is gone comes again after some years, a few of
// them: the animals from over the sea, by the shore or by air; the plants as seeds of who knows where, on good ground for them.

import { Animal, AnimalState, comesTo, nextAnimal } from './animal.js';
import { Census } from './census.js';
import { Clock } from './clock.js';
import { FAUNA } from './fauna.js';
import { ANIMAL_GENES } from './genes.js';
import { FLORA } from './herbarium.js';
import { HEIGHT, Land, SEA, WORLD, walkable } from './land.js';
import { Start } from './options.js';
import { Plant, PlantState } from './plant.js';
import { GENE_RULES } from './rules.js';
import { patch } from './settle.js';
import { cellOf, plotAt } from './soil.js';
import { mutate, typical } from './species.js';

const { GameObject, rng } = WEED;

/** Years between two looks at who is left. */
const LOOKS = 0.1;
/** How many come of a species: animals, and plants. One alone would be the last again. */
const COME = 4;
const SEEDS = 12;

/** One of them, on a worker, while the scene goes on. */
export class Newcomers extends GameObject {
  static components = [];

  onSpawned() {
    this.next = Clock.year[0] + LOOKS;
    /** The year each is due, by its place in FAUNA and then in FLORA; 0, it is here. */
    this.due = new Float64Array(FAUNA.length + FLORA.length);
  }

  tick() {
    const year = Clock.year[0];
    const { visitors: [after], settled: [settled] } = Start;
    if (settled < 1 || year < this.next) return;
    this.next = year + LOOKS;
    const here = new Int32Array(this.due.length);
    for (const i of Animal.getAllActive()) if (AnimalState.dead[i] === 0) here[AnimalState.species[i]]++;
    for (const i of Plant.getAllActive()) here[FAUNA.length + PlantState.species[i]]++;
    for (let k = 0; k < here.length; k++) {
      const plant = k - FAUNA.length;
      const lived = plant < 0 ? Start.animals[k] : Start.plants[plant];
      // The last one cannot go on by itself either, but a plant can.
      if (after === 0 || lived === 0 || here[k] > (plant < 0 ? 1 : 0)) this.due[k] = 0;
      else if (this.due[k] === 0) this.due[k] = year + after * (0.7 + rng() * 0.6);
      // A seed that came in the cold would be the last again.
      else if (year >= this.due[k] && (plant < 0 || year % 1 < 0.3)) {
        this.due[k] = 0;
        const came = plant < 0 ? land(k) : patch({ species: plant, many: SEEDS, homely: false }, [0, 0], 0);
        if (came > 0) Census.came.add(came);
      }
    }
  }
}

/** Whether (x, y) is dry land by the sea. */
function beach(x, y) {
  if (!walkable(x, y)) return false;
  const height = Land.cells[cellOf(plotAt(x, y)) + HEIGHT];
  return height >= SEA && height < SEA + 9;
}

/** Some of an animal species come ashore together, grown. Returns how many. */
function land(species) {
  const genes = typical(new Uint8Array(ANIMAL_GENES));
  for (let g = 0; g < Math.round((GENE_RULES.drift / 3) * Start.variety[0]); g++) mutate(genes, 0.3, rng);
  const { flies, hunts, wet } = FAUNA[species];
  let place = null;
  for (let tries = 0; tries < 3000 && place === null; tries++) {
    const x = 60 + rng() * (WORLD - 120);
    const y = 60 + rng() * (WORLD - 120);
    if (flies === true || wet === true ? comesTo(species, x, y) : beach(x, y)) place = [x, y];
  }
  if (place === null) return 0;
  let came = 0;
  const many = hunts === true ? COME : COME * 2;
  for (let tries = 0; tries < 60 && came < many; tries++) {
    const x = place[0] + (rng() - 0.5) * 150;
    const y = place[1] + (rng() - 0.5) * 150;
    if (!comesTo(species, x, y)) continue;
    nextAnimal.set(genes);
    mutate(nextAnimal, Clock.mutation[0] * 0.5, rng);
    if (Animal.spawnIndex({ x, y, species, age: 0.2 + rng() * 0.2 }) < 0) break;
    came++;
  }
  return came;
}

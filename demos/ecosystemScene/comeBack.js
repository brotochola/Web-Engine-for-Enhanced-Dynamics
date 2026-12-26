// comeBack.js: what a save cannot put back by itself. It gives every plant and animal another place in its pool, and some things
// go by that place: the genomes, whom each has in mind, who stands on each plot. The rest that is not in it is of the moment:
// the calls, which last a tick, and the fruits' decorations, which each plant hangs again (plant.js).
//
// On the page, once everybody is in their new place and before the first frame.

import { Animal, AnimalState } from './animal.js';
import { Calls } from './calls.js';
import { ANIMAL_GENES, Genomes, PLANT_GENES } from './genes.js';
import { Plant, PlantState } from './plant.js';
import { PLOTS, Soil, standOn } from './soil.js';

/** The rows of `all`, `wide` numbers each, go from where those of `who` sat to where they sit now. */
function reseat(all, wide, who, seat, start) {
  const old = all.slice();
  for (const i of who) {
    const from = (seat[i] - start) * wide;
    all.set(old.subarray(from, from + wide), (i - start) * wide);
  }
}

export function comeBack() {
  const plants = Plant.getAllActive();
  const animals = Animal.getAllActive();
  reseat(Genomes.plants, PLANT_GENES, plants, PlantState.seat, Plant.startIndex);
  reseat(Genomes.animals, ANIMAL_GENES, animals, AnimalState.seat, Animal.startIndex);
  reseat(Genomes.seeds, PLANT_GENES, animals, AnimalState.seat, Animal.startIndex);

  /** Where whoever sat in a place sits now, by it. */
  const now = new Int32Array(Math.max(Plant.endIndex, Animal.endIndex)).fill(-1);
  for (const [who, { seat }] of [[plants, PlantState], [animals, AnimalState]]) {
    for (const i of who) now[seat[i]] = i;
    for (const i of who) seat[i] = i;
  }
  const { mother, foe, food } = AnimalState;
  for (const i of animals) for (const whom of [mother, foe, food]) if (whom[i] >= 0) whom[i] = now[whom[i]];

  for (let plot = 0; plot < PLOTS; plot++) Soil.who.store(0, plot);
  for (const i of plants) {
    standOn(PlantState.plot[i], i);
    PlantState.look[i] = 0;
  }
  Calls.is.fill(0);
  Calls.courts.fill(0);
}

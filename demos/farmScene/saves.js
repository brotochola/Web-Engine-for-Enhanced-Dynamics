// saves.js: the farm is kept each dawn, in this browser (WEED.SaveStore). One farm: the next dawn is written over the last.

import { YEAR_DAYS, seasonOf, SEASONS, dayOfSeason, today, yearOf } from './clock.js';
import { Farm } from './farm.js';
import { FLORA } from './crops.js';
import { Genomes, PLANT_GENES } from './genes.js';
import { LAND_SIDE, SEED } from './params.js';
import { THINGS } from './place.js';
import { Plant, PlantState } from './plant.js';
import { PLOTS, Soil, block, plantOn, standOn } from './soil.js';
import { within } from './place.js';

const { SaveStore } = WEED;

const SLOT = 'farm';
const NOTE = 'farm.save';
/** A save of another make of the game does not fit in this one: its plants, its soil and its bag are others. */
const MAKE = 1;
const STAMP = [MAKE, LAND_SIDE, SEED, FLORA.length].join();

/** What a save says of itself. */
export function keep(panel) {
  const note = { stamp: STAMP, when: `${SEASONS[seasonOf()]} ${dayOfSeason()}, year ${yearOf()}`, days: today() + 1, coins: Farm.coins[0], who: Farm.who[0], yearDays: YEAR_DAYS };
  return { panel, note };
}

/** What there is saved: its note, or null. */
export function saved() {
  try {
    const note = JSON.parse(localStorage.getItem(NOTE));
    return note?.stamp === STAMP ? note : null;
  } catch {
    return null;
  }
}

export async function save(scene) {
  const { note } = keep(null);
  await scene.saveGame(SLOT);
  localStorage.setItem(NOTE, JSON.stringify(note));
}

export const load = (scene) => scene.loadGame(SLOT);

export async function forget() {
  localStorage.removeItem(NOTE);
  await SaveStore.remove(SLOT);
}

/** What a save cannot put back by itself: it gives every plant another place in its pool, and the genomes go by that place, and so
 * does who stands on each plot. On the page, before the first frame. */
export function comeBack() {
  const plants = Plant.getAllActive();
  const old = Genomes.plants.slice();
  for (const i of plants) {
    const from = (PlantState.seat[i] - Plant.startIndex) * PLANT_GENES;
    Genomes.plants.set(old.subarray(from, from + PLANT_GENES), (i - Plant.startIndex) * PLANT_GENES);
  }
  for (let plot = 0; plot < PLOTS; plot++) if (plantOn(plot) >= 0) Soil.who[plot] = 0;
  for (const i of plants) {
    PlantState.seat[i] = i;
    PlantState.look[i] = 0;
    standOn(PlantState.plot[i], i);
  }
  for (const { plots } of THINGS) for (let plot = 0; plot < PLOTS; plot++) if (within(Farm.home[0], plot, plots)) block(plot);
}

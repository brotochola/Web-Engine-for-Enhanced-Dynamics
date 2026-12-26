// census.js: the comings and goings, counted as they happen, on whichever worker they do; and who lives off whom, and dies of
// what. The panel (hud.js) reads them.

import { FAUNA } from './fauna.js';
import { FLORA } from './herbarium.js';

const { SharedResource, rng } = WEED;

const counter = () => ({ type: Int32Array, mailbox: true });

export class Census extends SharedResource {
  static schema = {
    // Plants:
    sprouted: counter(),
    old: counter(), // died of age
    withered: counter(), // of hunger: their soil or their weather did not keep them
    frozen: counter(),
    eaten: counter(), // by an animal, whole
    // Animals:
    born: counter(),
    starved: counter(),
    aged: counter(), // died old
    killed: counter(), // by who eats meat
    bodies: counter(), // of those dead that still lie there (they hold their places in the pool)
    came: counter(), // of a species that was gone, plants and animals
    dropped: counter(), // seeds the animals left in their dung
  };
}

const MANY = FAUNA.length;
/** Rows of Web.fed: what a species eats, first the animals, then the plants, and then what it digs up. */
export const FOODS = MANY + FLORA.length + 1;
export const foodOf = { animal: (species) => species, plant: (species) => MANY + species, grubs: FOODS - 1 };
/** Rows of Web.fell: what a species dies of, first each of those who hunt, then hunger, age, and thirst. */
export const ENDS = MANY + 3;
export const [HUNGER, AGE, THIRST] = [MANY, MANY + 1, MANY + 2];

/** Who eats whom, since the start: a row for each species of animal. */
export class Web extends SharedResource {
  static schema = {
    fed: { ...counter(), length: MANY * FOODS }, // energy
    fell: { ...counter(), length: MANY * ENDS }, // bodies
  };
}

/** A mouthful may be under 1: then it counts as 1 as often as makes it up. */
export const eats = (species, food, energy) => Web.fed.add(Math.floor(energy + rng()), species * FOODS + food);
export const ends = (species, how) => Web.fell.add(1, species * ENDS + how);

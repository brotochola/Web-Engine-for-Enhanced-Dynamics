// A car's health (danos.js says what it does): in a module of its own, with no imports of the game's, so that a blast
// (explosion.js) can hurt cars without importing danos.js, which imports explosion.js.

import { AutoState } from '../buenosAiresScene/town.js';

const { Component, Transform } = WEED;

/** A car's health, 0 to 1, and whether it burns. */
export class DanoState extends Component {
  static ARRAY_SCHEMA = {
    health: Float32Array,
    burning: Uint8Array,
  };
}

/** What a bullet takes (25 bullets kill a car). */
export const BULLET_DAMAGE = 0.04;
/** Under these healths it smokes, and catches fire. */
export const SMOKES_UNDER = 0.5;
export const BURNS_UNDER = 0.25;
/** A burning car loses this much health a second (the owner's 0.001 a frame at 60 fps). */
export const BURN_PER_S = 0.06;
/** A car's blast. */
export const CAR_BLAST = { radius: 30, particles: 1000 };

/** Take `amount` of car `index`'s health (not below 0). */
export function damageCar(index, amount) {
  if (AutoState.car[index] !== 1 || Transform.active[index] !== 1) return;
  const health = DanoState.health[index] - amount;
  DanoState.health[index] = health > 0 ? health : 0;
}

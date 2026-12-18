// A car's health (danos.js says what it does): in a module of its own, with no imports of the game's, so that a blast
// (explosion.js) can hurt cars without importing danos.js, which imports explosion.js.

import { TUNE } from './ajustes.js';
import { AutoState } from '../buenosAiresScene/town.js';
import { byPlayerSide, playerIndex } from './busqueda.js';

const { Component, Transform } = WEED;

/** A car's health, 0 to 1, whether it burns, and whether the player has hurt it (its blast is the player's doing then). */
export class DanoState extends Component {
  static ARRAY_SCHEMA = {
    health: Float32Array,
    burning: Uint8Array,
    byPlayer: Uint8Array,
  };
}

/** What a bullet takes (60 bullets kill a car; facu, 2026-12-17: they were too fragile at 25). */
export const BULLET_DAMAGE = 1 / 60;
/**
 * Every hurt a car takes (bullets, crashes, blasts) is divided by this, and it burns down this much slower (facu,
 * 2026-12-17: "50 % más resistentes"). 60 bullets become 90.
 */
export const CAR_TOUGHNESS = 1.5;
/** Under these healths it smokes, and catches fire. */
export const SMOKES_UNDER = 0.5;
export const BURNS_UNDER = 0.25;
/** A burning car loses this much health a second (the owner's 0.001 a frame at 60 fps). */
export const BURN_PER_S = 0.035; // before the cars' toughness (TUNE.carToughness): danos.js divides
/** A car's blast. */
export const CAR_BLAST = { radius: 30, particles: 1000 };

/** Whether a bullet or a rocket of `ownerId` is the player's (or an ally's: theirs is the player's doing). */
export function fromPlayer(ownerId) {
  return byPlayerSide(ownerId);
}

/** Whether `other`, what a car crashed into, is the player's car (a player on foot run over is not the player's doing). */
export function rammedByPlayer(other) {
  return other >= 0 && other === playerIndex() && AutoState.car[other] === 1;
}

/** Take `amount` of car `index`'s health (not below 0); `byPlayer` when the player did it. */
export function damageCar(index, amount, byPlayer = false) {
  if (AutoState.car[index] !== 1 || Transform.active[index] !== 1) return;
  if (byPlayer) DanoState.byPlayer[index] = 1;
  const health = DanoState.health[index] - amount / TUNE.carToughness;
  DanoState.health[index] = health > 0 ? health : 0;
}

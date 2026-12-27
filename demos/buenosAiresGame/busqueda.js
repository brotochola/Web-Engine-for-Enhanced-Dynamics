// The game's state, shared by every logic worker and the main thread (the HUD): how wanted the player is (heat and its
// 0 to 5 stars), the player's health, which entity the player is now (on foot, Jugador, or a car, AutoJugador) and where
// it comes back after dying. It lives in PartidaState on one entity, the police station (policia.js's Comisaria), which
// any thread finds once (partida()).
//
// The stars follow what the player did (facu, 2026-12-18, STAR_RULES): crimes (a civilian killed, a car blown up) and
// officers killed (or patrol cars blown up); with no officer seeing the player for UNSEEN_MS they cool down a star at a
// time. Nothing here imports another of the game's modules but vida.js, which imports none: civil.js,
// jugador.js and policia.js all import this one.

import { WHOLE, healthOf, takeHealth } from './vida.js';

const { Component, GameObject, Transform } = WEED;

/**
 * What each star needs (facu, 2026-12-18): [crimes, officers killed]. 1 star from the first crime, 2 after 3 more, and
 * there it stays until an officer dies: 3; 10 officers 4, 30 more 5, 50 more 6.
 */
export const STAR_RULES = Object.freeze([[0, 0], [1, 0], [4, 0], [4, 1], [4, 10], [4, 40], [4, 90]]);
export const MAX_STARS = STAR_RULES.length - 1;
/** What the police care about (wanted(WANTED_FOR.x)): shots alone raise nothing; officers and patrol cars count apart. */
export const WANTED_FOR = Object.freeze({ SHOT: 0, CIVILIAN: 1, OFFICER: 2, CAR: 3, PATROL_CAR: 4 });
/** No officer has seen the player this long (ms): a star is lost, and then another every as long. */
export const UNSEEN_MS = 9000;
/** An officer this near the player (px) sees them. */
export const SIGHT_PX = 380;
/** After dying, the player comes back at home this much later (ms). */
export const RESPAWN_MS = 3500;

export class PartidaState extends Component {
  static ARRAY_SCHEMA = {
    /** The stars (0 to MAX_STARS) as a number (kept for whoever reads it). */
    heat: Float32Array,
    /** 0 to MAX_STARS, from crimes and copKills (STAR_RULES). */
    stars: Uint8Array,
    /** While wanted: the crimes (civilians killed, cars blown up) and the officers killed (and patrol cars blown up). */
    crimes: Uint16Array,
    copKills: Uint16Array,
    /** The police come in groups (policia.js's Comisaria): one out (1), how many of it are still to come, and when the next comes (ms, 0 none). */
    waveOn: Uint8Array,
    waveOfficers: Uint8Array,
    wavePatrols: Uint8Array,
    waveAtMs: Float32Array,
    /** The player's health (vida.js; on foot: in a car the car takes the bullets). */
    health: Int32Array,
    /** The entity the player is now (Jugador or the AutoJugador it drives), -1 none. */
    player: Int32Array,
    /** How long no officer has seen the player (ms). */
    unseenMs: Float32Array,
    /** How many the player has killed. */
    kills: Uint32Array,
    /** Officers and patrol cars after the player now. */
    officers: Uint16Array,
    patrols: Uint16Array,
    /** Where the player starts and comes back after dying. */
    homeX: Float32Array,
    homeY: Float32Array,
    /** The player's money ($). */
    money: Uint32Array,
    /** When the police may set up their next roadblock (Time.simNowMs). */
    roadblockAtMs: Float32Array,
    // This life's things (tienda.js sells them; dying loses them all, the money stays): the weapons the player has (bit
    // k: armas.js's WEAPONS[k]) and the bullets of each (a grenade or a bottle is one).
    owned: Uint8Array,
    ammo0: Uint32Array,
    ammo1: Uint32Array,
    ammo2: Uint32Array,
    ammo3: Uint32Array,
    ammo4: Uint32Array,
    ammo5: Uint32Array,
    ammo6: Uint32Array,
    ammo7: Uint32Array,
    /** 1 while the shop is open (the player is dead and buying): the main thread's tienda.js shows it and closes it. */
    shop: Uint8Array,
    /** The allies' mode (ALLY_MODE), Z and X. */
    allyMode: Uint8Array,
    /** Seconds to the police's next wave (the HUD's), -1 with no stars. */
    nextWaveS: Float32Array,
    /** What stands in front of the player does (transparencia.js SEE_THROUGH, key T). */
    seeThrough: Uint8Array,
    // The squad bought in the shop, by weapon (squad0..4 armas.js's WEAPONS 0 to 4, squadFists none) and the bullets
    // each of them carries: they come out with the player when the shop closes (aliados.js's spawnSquad).
    squad0: Uint16Array,
    squad1: Uint16Array,
    squad2: Uint16Array,
    squad3: Uint16Array,
    squad4: Uint16Array,
    squadFists: Uint16Array,
    squadAmmo0: Uint32Array,
    squadAmmo1: Uint32Array,
    squadAmmo2: Uint32Array,
    squadAmmo3: Uint32Array,
    squadAmmo4: Uint32Array,
    /** Allies still standing when the player last died: they stay in the squad for the next life (the shop says so). */
    survivors: Uint16Array,
    /** A weapon the player just picked up from the floor (its WEAPONS index + 1; 0 none): taken in hand if bare (jugador.js). */
    picked: Uint8Array,
  };
}

/**
 * Collision layers (Collider.collisionLayer): whose side a person is on. What is nobody's (houses, cars, trees, lamps) keeps the
 * engine's layer 0. They say whom a bullet hits (armas.js's HITS) and no more: every mask is still every layer.
 */
export const LAYER = Object.freeze({ THINGS: 0, TOWN: 1, POLICE: 2, PLAYER: 3 });

/** Whose side an entity is on: 1 for the player's allies (aliados.js's Aliado), whose doing is the player's. */
export class BandoState extends Component {
  static ARRAY_SCHEMA = {
    ally: Uint8Array,
  };
}

/** Whether `owner` (a bullet's or a rocket's) is the player or one of the player's allies. */
export function byPlayerSide(owner) {
  return owner >= 0 && (owner === playerIndex() || (BandoState.ally[owner] === 1 && Transform.active[owner] === 1));
}

/** The allies' modes (facu, 2026-12-17): free (money, then the police, then the people) or close by doing nothing. */
export const ALLY_MODE = Object.freeze({ LIBRE: 0, CERCA: 1 });

/** PartidaState's column of the bullets of weapon k. */
export const AMMO = Object.freeze(['ammo0', 'ammo1', 'ammo2', 'ammo3', 'ammo4', 'ammo5', 'ammo6', 'ammo7']);
/** PartidaState's columns of the squad with weapon k (WEAPONS 0 to 4), and of the bullets each carries. */
export const SQUAD = Object.freeze(['squad0', 'squad1', 'squad2', 'squad3', 'squad4']);
export const SQUAD_AMMO = Object.freeze(['squadAmmo0', 'squadAmmo1', 'squadAmmo2', 'squadAmmo3', 'squadAmmo4']);

/** Whether the player has weapon k this life. */
export function hasWeapon(k) {
  const p = partida();
  return p >= 0 && (PartidaState.owned[p] & (1 << k)) !== 0;
}

/** Weapon k's bullets left. */
export function ammoOf(k) {
  const p = partida();
  return p < 0 || k >= AMMO.length ? 0 : PartidaState[AMMO[k]][p];
}

/** One of weapon k's bullets is spent: false when there was none. */
export function spendAmmo(k) {
  const p = partida();
  if (p < 0 || k >= AMMO.length) return false;
  const column = PartidaState[AMMO[k]];
  if (column[p] === 0) return false;
  column[p]--;
  return true;
}

let station = -1;
let stationType = -1;

/** The entity holding PartidaState (the police station): -1 until it is spawned. Found once a thread. */
export function partida() {
  if (station >= 0 && Transform.active[station] === 1 && Transform.entityType[station] === stationType) return station;
  station = -1;
  const types = Transform.entityType;
  const active = Transform.active;
  for (let i = 0; i < types.length; i++) {
    if (active[i] !== 1) continue;
    const C = GameObject.classByType[types[i]];
    if (C !== undefined && C.holdsPartida === true) {
      station = i;
      stationType = types[i];
      break;
    }
  }
  return station;
}

/** The stars for `crimes` and `copKills` (STAR_RULES). */
export function starsOf(crimes, copKills = 0) {
  let stars = 0;
  while (stars < MAX_STARS && crimes >= STAR_RULES[stars + 1][0] && copKills >= STAR_RULES[stars + 1][1]) stars++;
  return stars;
}

/** The stars set to `stars` (cooled down, a mission's, a new life's): the counts at that star's least, so more raise them from there. */
export function setStars(stars) {
  const p = partida();
  if (p < 0) return;
  const level = Math.max(0, Math.min(MAX_STARS, stars));
  PartidaState.crimes[p] = STAR_RULES[level][0];
  PartidaState.copKills[p] = STAR_RULES[level][1];
  PartidaState.stars[p] = level;
  PartidaState.heat[p] = level;
}

/** The player did something the police care about (WANTED_FOR): a crime or an officer down, and the stars with it. */
export function wanted(kind) {
  const p = partida();
  // Dead or in the shop, nothing counts (facu, 2026-12-18: a new life starts with no stars): a burning man dying now
  // is not held against the next life.
  if (p < 0 || PartidaState.health[p] <= 0 || PartidaState.shop[p] === 1) return;
  if (kind === WANTED_FOR.CIVILIAN || kind === WANTED_FOR.CAR) PartidaState.crimes[p] = Math.min(65535, PartidaState.crimes[p] + 1);
  else if (kind === WANTED_FOR.OFFICER || kind === WANTED_FOR.PATROL_CAR) {
    PartidaState.copKills[p] = Math.min(65535, PartidaState.copKills[p] + 1);
    // An officer down is past any count of civilians: 3 stars at least.
    if (PartidaState.crimes[p] < STAR_RULES[3][0]) PartidaState.crimes[p] = STAR_RULES[3][0];
  } else return;
  const stars = Math.max(PartidaState.stars[p], starsOf(PartidaState.crimes[p], PartidaState.copKills[p]));
  PartidaState.stars[p] = stars;
  PartidaState.heat[p] = stars;
}

/** A kill by the player: one more on the count, and the heat (an officer's more than a civilian's). */
export function killed(officer) {
  const p = partida();
  if (p < 0) return;
  // Two may fall at once by two logic workers' hands.
  Atomics.add(PartidaState.kills, p, 1);
  wanted(officer ? WANTED_FOR.OFFICER : WANTED_FOR.CIVILIAN);
}

/** The entity the player is now, -1 none (dead, or between bodies). */
export function playerIndex() {
  const p = partida();
  if (p < 0) return -1;
  const i = PartidaState.player[p];
  return i >= 0 && Transform.active[i] === 1 ? i : -1;
}

/** Entity `index` is the player now (the Jugador on foot, or the car it drives). */
export function setPlayer(index) {
  const p = partida();
  if (p >= 0) PartidaState.player[p] = index;
}

/** The player's health, 0 to 1 (1 when there is no station yet). */
export function playerHealth() {
  const p = partida();
  return p < 0 ? 1 : healthOf(PartidaState.health, p);
}

/** The player on foot loses `damage` (of 1), from any thread. */
export function hurtPlayer(damage) {
  const p = partida();
  if (p >= 0) takeHealth(PartidaState.health, p, damage);
}

/** The player's money (0 with no station yet). */
export function money() {
  const p = partida();
  return p < 0 ? 0 : PartidaState.money[p];
}

/** `amount` $ more, from any thread (the player and its allies pick it up at once), or less, never under 0. */
export function addMoney(amount) {
  const p = partida();
  if (p < 0) return;
  const change = Math.round(amount);
  if (change >= 0) Atomics.add(PartidaState.money, p, change);
  else Atomics.sub(PartidaState.money, p, Math.min(-change, PartidaState.money[p]));
}

/**
 * The player died (facu, 2026-12-17: a roguelite): this life's weapons and bullets are lost, the money stays; full
 * health, nobody after them. The allies still standing are counted back into the squad after this (aliados.js's
 * keepSquad).
 */
export function startOver() {
  const p = partida();
  if (p < 0) return;
  PartidaState.owned[p] = 0;
  for (const column of AMMO) PartidaState[column][p] = 0;
  for (const column of SQUAD) PartidaState[column][p] = 0;
  for (const column of SQUAD_AMMO) PartidaState[column][p] = 0;
  PartidaState.squadFists[p] = 0;
  PartidaState.survivors[p] = 0;
  PartidaState.health[p] = WHOLE;
  setStars(0);
  PartidaState.unseenMs[p] = 0;
  PartidaState.waveOn[p] = 0;
  PartidaState.waveOfficers[p] = 0;
  PartidaState.wavePatrols[p] = 0;
  PartidaState.waveAtMs[p] = 0;
}

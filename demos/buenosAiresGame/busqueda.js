// The game's state, shared by every logic worker and the main thread (the HUD): how wanted the player is (heat and its
// 0 to 5 stars), the player's health, which entity the player is now (on foot, Jugador, or a car, AutoJugador) and where
// it comes back after dying. It lives in PartidaState on one entity, the police station (policia.js's Comisaria), which
// any thread finds once (partida()).
//
// Heat rises with what the player does (WANTED_FOR) and the stars follow it (STAR_HEAT); with no officer seeing the
// player for UNSEEN_MS it cools down a star at a time. Nothing here imports another of the game's modules: civil.js,
// jugador.js and policia.js all import this one.

const { Component, GameObject, Transform } = WEED;

/** The heat each star needs: 1 star from the first dead civilian, 5 for a massacre. */
export const STAR_HEAT = Object.freeze([1, 3, 6, 10, 15]);
/** What raises the heat (wanted(WANTED_FOR.x)). */
export const WANTED_FOR = Object.freeze({ SHOT: 0.04, CIVILIAN: 1, OFFICER: 2.5, CAR: 1, PATROL_CAR: 3 });
/** No officer has seen the player this long (ms): a star is lost, and then another every as long. */
export const UNSEEN_MS = 9000;
/** An officer this near the player (px) sees them. */
export const SIGHT_PX = 380;
/** After dying, the player comes back at home this much later (ms). */
export const RESPAWN_MS = 3500;

export class PartidaState extends Component {
  static ARRAY_SCHEMA = {
    /** How wanted the player is: see STAR_HEAT. */
    heat: Float32Array,
    /** 0 to 5, from the heat. */
    stars: Uint8Array,
    /** The player's health, 0 to 1 (on foot: in a car the car takes the bullets). */
    health: Float32Array,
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
    /** 1 while the shop is open (the player is dead and buying): the main thread's tienda.js shows it and closes it. */
    shop: Uint8Array,
    /** The allies' mode (ALLY_MODE), Z and X. */
    allyMode: Uint8Array,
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
export const AMMO = Object.freeze(['ammo0', 'ammo1', 'ammo2', 'ammo3', 'ammo4', 'ammo5', 'ammo6']);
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

/** The stars for `heat`. */
export function starsOf(heat) {
  let stars = 0;
  while (stars < STAR_HEAT.length && heat >= STAR_HEAT[stars]) stars++;
  return stars;
}

/** The player did something the police care about: the heat rises by `amount` (WANTED_FOR) and the stars with it. */
export function wanted(amount) {
  const p = partida();
  if (p < 0) return;
  const heat = Math.min(STAR_HEAT[STAR_HEAT.length - 1] + 5, PartidaState.heat[p] + amount);
  PartidaState.heat[p] = heat;
  PartidaState.stars[p] = starsOf(heat);
}

/** A kill by the player: one more on the count, and the heat (an officer's more than a civilian's). */
export function killed(officer) {
  const p = partida();
  if (p < 0) return;
  PartidaState.kills[p]++;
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

/** The player's health (1 when there is no station yet). */
export function playerHealth() {
  const p = partida();
  return p < 0 ? 1 : PartidaState.health[p];
}

/** The player on foot is hurt: its health after it, 0 dead. */
export function hurtPlayer(damage) {
  const p = partida();
  if (p < 0) return 1;
  const health = Math.max(0, PartidaState.health[p] - damage);
  PartidaState.health[p] = health;
  return health;
}

/** The player's money (0 with no station yet). */
export function money() {
  const p = partida();
  return p < 0 ? 0 : PartidaState.money[p];
}

/** `amount` $ more (or less, never under 0): the money after it. */
export function addMoney(amount) {
  const p = partida();
  if (p < 0) return 0;
  const after = Math.max(0, Math.round(PartidaState.money[p] + amount));
  PartidaState.money[p] = after;
  return after;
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
  PartidaState.health[p] = 1;
  PartidaState.heat[p] = 0;
  PartidaState.stars[p] = 0;
  PartidaState.unseenMs[p] = 0;
}

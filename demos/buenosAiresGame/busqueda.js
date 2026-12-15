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
  };
}

/** Coming back after dying costs this share of the money (the hospital's bill). */
export const HOSPITAL_SHARE = 0.1;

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

/** The player comes back (from the hospital: HOSPITAL_SHARE of the money): full health, nobody after them. */
export function startOver() {
  const p = partida();
  if (p < 0) return;
  PartidaState.money[p] = Math.floor(PartidaState.money[p] * (1 - HOSPITAL_SHARE));
  PartidaState.health[p] = 1;
  PartidaState.heat[p] = 0;
  PartidaState.stars[p] = 0;
  PartidaState.unseenMs[p] = 0;
}

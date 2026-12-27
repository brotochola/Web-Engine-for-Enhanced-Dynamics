// The police: how many come after the player and what they do.
//
//   Comisaria   the police station: one entity, nowhere to be seen, that holds the game's state (busqueda.js's
//               PartidaState) and runs the police. By the player's stars it brings officers on foot and patrol cars
//               from out of view, cools the stars down when no officer sees the player, and sends home those left far
//               behind (all of them once the player is wanted by nobody).
//   Policia     an officer on foot: an .lpc police character (a Civil, so it dies, bleeds and bursts as anyone does) that
//               runs to the player along the barrio's navigation grid, stops in range, aims and shoots its pistol.
//               Its stray bullets kill whoever they hit, but that is not the player's doing (civil.js).
//   Patrullero  a patrol car (the barrio's police car, with its beacon) that drives at the player with the player's own
//               handling (jugador.js's driveCar) and, near them, stops and lets out two officers. Then it is a parked car
//               like any: shot, it burns and blows up; E takes it.

import { AjustesState, TUNE, resetTuning, tuneByStar, tuningDefault } from './ajustes.js';
import { Auto, Baliza } from '../buenosAiresScene/cars.js';
import { POLICE_SHEET } from '../buenosAiresScene/carModels.js';
import { META, AutoState, BeaconState, PersonaState } from '../buenosAiresScene/town.js';
import { PERSON_RADIUS } from '../buenosAiresScene/walkers.js';
import {
  Civil, CivilState, CIVILIANS, DEATH, GUN_PEOPLE_ACTIONS, POLICE_CHARACTERS, RIOT_CHARACTERS, SCARE, actionId, bornAs, killCivil, livingCount,
  friendInLane, livingOf, ofTheTown, playAction, scare, setUpBody,
} from './civil.js';
import { hitPerson } from './effects.js';
import { WEAPONS, fire } from './armas.js';
import { DanoState, BULLET_DAMAGE, carDamageTick, crashDamage, damageCar } from './danos.js';
import { crashSparks, hitCar } from './effects.js';
import { fromPlayer, rammedByPlayer } from './vidaAuto.js';
import { driveCar, handleLikeCarScene, rollToStop } from './jugador.js';
import { Granada, throwAt } from './arrojables.js';
import { ENEMY_DOT, addDot } from './marcas.js';
import {
  BandoState, LAYER, MAX_STARS, PartidaState, SIGHT_PX, partida, playerHealth, playerIndex, setStars,
} from './busqueda.js';
import { WHOLE, takeHealth } from './vida.js';

const {
  Camera, Collider, Component, Decoration, FSM, FSMState, GameObject, Grid, LightEmitter, LpcAnimComponent, NavGrid, Ray, RigidBody, Time,
  Transform, rng,
} = WEED;

/** The actions an officer plays: a civilian's (its deaths) and every gun's poses (its gun goes with the stars). */
const THROW = actionId('throw');
export const POLICE_ACTIONS = GUN_PEOPLE_ACTIONS;

/**
 * The officers' guns by stars (facu, 2026-12-17: the more wanted, the better armed): each a WEAPONS index and its chance,
 * and from RIOT_STARS the riot police come too (RIOT_SHARE of them), armoured.
 */
export const GUNS_BY_STAR = Object.freeze([
  [[0, 1]],
  [[0, 1]],
  [[0, 0.7], [3, 0.3]],
  [[0, 0.3], [3, 0.4], [2, 0.3]],
  [[3, 0.3], [2, 0.35], [1, 0.35]],
  [[2, 0.45], [1, 0.55]],
  [[2, 0.5], [1, 0.5]],
]);
export const RIOT_STARS = 4;
/**
 * No bazooka, flamethrower nor molotov for the police (facu, 2026-12-18); from GRENADE_STARS an officer within
 * GRENADE_PX of the player (and past GRENADE_MIN_PX, out of its own blast) throws a grenade now and then.
 */
export const GRENADE_STARS = 4;
const GRENADE_PX = 230;
const GRENADE_MIN_PX = 90;
const GRENADE_EVERY_MS = 7000;
const GRENADE_MORE_MS = 7000;
/** A riot officer: a bullet takes this much of its health (three kill it), and it runs a little slower. */
const RIOT_BULLET = 0.34;
const RIOT_SLOWER = 0.85;

/** Each gun in an officer's hands: how near it shoots (px), how often (ms, and as much more at random), how far off true. */
const OFFICER_GUNS = [
  { shootPx: 190, everyMs: 700, moreMs: 700, aimError: 0.12 },
  { shootPx: 240, everyMs: 160, moreMs: 220, aimError: 0.1 },
  { shootPx: 250, everyMs: 150, moreMs: 200, aimError: 0.08 },
  { shootPx: 130, everyMs: 1100, moreMs: 700, aimError: 0.05 },
  { shootPx: 280, everyMs: 2600, moreMs: 1600, aimError: 0.04 },
];

/** A gun for an officer of `stars` stars (rng in, a WEAPONS index out). */
export function officerGun(stars, roll) {
  const table = GUNS_BY_STAR[Math.min(stars, GUNS_BY_STAR.length - 1)];
  let sum = 0;
  for (const [weapon, chance] of table) {
    sum += chance;
    if (roll < sum) return weapon;
  }
  return table[table.length - 1][0];
}

/**
 * The police come in waves of patrol cars, each with its crew (facu, 2026-12-18, late): 1★ one car with 2 officers,
 * 2★ two with 3, 3★ four with 4, up to 6★: ten cars of 5, about 50 officers on screen. The first wave comes
 * TUNE.firstWaveS after the player is wanted, then one every TUNE.waveS<stars> seconds, whoever is still up (at most
 * TUNE.mostOfficers at once). All of it is tunable on the panel (ajustes.js: patrols<n>, crew<n>, waveS<n>).
 */
export const PATROLS_BY_STAR = Object.freeze([0, ...[1, 2, 3, 4, 5, 6].map((stars) => tuningDefault(`patrols${stars}`))]);
export const CREW_BY_STAR = Object.freeze([0, ...[1, 2, 3, 4, 5, 6].map((stars) => tuningDefault(`crew${stars}`))]);
/** The pools: the most officers and patrol cars there may be (the panel's caps stay under them). */
export const MAX_OFFICERS = 90;
export const MAX_PATROLS = 18;
/** A crew gets out round its car: beside each door, then behind and ahead. */
const CREW_SPOTS = Object.freeze([[0, -1], [0, 1], [-1, -0.5], [-1, 0.5], [1, 0]]);

/** An officer runs this fast (px/s across the screen; up and down it covers SYN of it): the player walks 55, runs 242. */
const OFFICER_GRIP = 8;
/** Wanted by nobody, it walks off this fast (px/s), out of view, where the station sends it home. */
const OFFICER_WALK = 45;
const GUN_HEIGHT = 20;
/** A rocket is not fired at the player this near (px): the officer would be in the blast. */
const ROCKET_MIN_PX = 110;
/**
 * It shoots only along a clear line to the player (Ray.hasLineOfSight: no car, house, tree, other officer or anyone else
 * in between). Without one this long (ms) it stops aiming and moves to find one: round the side (FLANK_SIDE of its
 * speed, the rest toward the player along the grid), changing sides every FLANK_SWAP_MS.
 */
const BLOCKED_MS = 250;
const FLANK_SIDE = 0.8;
const FLANK_SWAP_MS = 1600;
/** An officer's size, of a 64 px LPC frame: a little taller than most. */
const OFFICER_SIZE = 0.6;

/** A patrol car lets its officers out this near the player (px). */
/** Stuck (slower than STUCK_SPEED this long, ms), it backs up for BACK_UP_MS turning the other way. */
const STUCK_SPEED = 15;
const STUCK_MS = 1200;
const BACK_UP_MS = 900;

/**
 * Roadblocks: from ROADBLOCK_STARS, with the player driving faster than ROADBLOCK_SPEED (px/s), a patrol car parked
 * across a street ROADBLOCK_AHEAD px ahead of it (out of view), its two officers out, every ROADBLOCK_EVERY_MS.
 */
const ROADBLOCK_STARS = 4;
const ROADBLOCK_SPEED = 150;
const ROADBLOCK_AHEAD = { min: 700, max: 1100 };
const ROADBLOCK_EVERY_MS = 6000;

/** The police come from this far past the edge of the view (px), and go home past DESPAWN_PX from the player. */
const SPAWN_MARGIN = 90;
const DESPAWN_PX = 1900;
/** The station looks after the police this often (frames). */
const STATION_EVERY = 6;

const _way = { x: 0, y: 0 };
const _heading = { frontX: 0, frontY: 0, rightX: 0, rightY: 0 };

/**
 * (outX, outY) set toward (toX, toY) from (x, y) along the navigation grid, a unit vector on the floor; straight at it
 * where the grid has no answer yet (the same cell, or a field being worked out).
 */
function wayTo(x, y, toX, toY, out) {
  NavGrid.requestVector(x, y, toX, toY, out);
  let wx = out.x;
  let wy = out.y;
  if (wx === 0 && wy === 0) {
    wx = toX - x;
    wy = toY - y;
  }
  const length = Math.sqrt(wx * wx + wy * wy) || 1;
  out.x = wx / length;
  out.y = wy / length;
}

// The officers' actions with each gun, after the people's (civil.js's ACTIONS: the same playAction plays both).
const GUN_NAMES = OFFICER_GUNS.map((_, w) => WEAPONS[w].anim);
const P_RUN = GUN_NAMES.map((gun) => actionId(`${gun}_run`));
const P_AIM = GUN_NAMES.map((gun) => actionId(`${gun}_aim`));
const P_SHOOT = GUN_NAMES.map((gun) => actionId(`${gun}_shoot`));
const P_WALK = actionId('walk');

/**
 * Each officer's next shot (Time.simNowMs); how long its line to the player has been blocked (ms) and the side (-1 or 1)
 * it goes round to find a clear one.
 */
export class PoliciaState extends Component {
  static ARRAY_SCHEMA = {
    nextShotMs: Float32Array,
    /** When it may next throw a grenade (Time.simNowMs). */
    nextGrenadeMs: Float32Array,
    /** Who it shoots at: the player, or one of the player's allies in the way (-1 none). */
    aim: Int32Array,
    blockedMs: Float32Array,
    side: Float32Array,
    /** Its gun (WEAPONS 0 to 4), and 1 for the riot police (armoured: RIOT_BULLET). */
    weapon: Uint8Array,
    riot: Uint8Array,
  };
}

/**
 * A shot is held while a civilian or an officer stands in its line up to this far past the target (px). Short: their
 * bullets pass the town by anyway (civil.js), and in a crowd a long, wide lane kept them from ever shooting.
 */
const LANE_PAST_PX = 24;

/**
 * Whether officer i has a clear line to `target`: nothing in between (Ray.hasLineOfSight) and nobody of the town in the
 * line of its shot, its gun's scatter and a miss's flight past the target included (facu, 2026-12-18: the police never
 * kill a civilian or an officer). It adds up (or clears) how long it has had none.
 */
function clearShot(i, target, dtRatio) {
  if (Ray.hasLineOfSight(i, target) && !townInLane(i, target)) {
    PoliciaState.blockedMs[i] = 0;
    return true;
  }
  PoliciaState.blockedMs[i] += 16.67 * dtRatio;
  return false;
}

/** Whether a civilian or an officer stands in the line of officer i's shot at `target`. */
function townInLane(i, target) {
  const dx = Transform.x[target] - Transform.x[i];
  const dy = Transform.y[target] - Transform.y[i];
  const distance = Math.sqrt(dx * dx + dy * dy) || 1;
  const w = PoliciaState.weapon[i];
  const spread = OFFICER_GUNS[w].aimError;
  return friendInLane(i, dx / distance, dy / distance, distance + LANE_PAST_PX, spread, ofTheTown);
}

const NEAR_ALLIES = new Int32Array(128);

/**
 * An ally of the player that officer i can shoot (within `reach`, a clear line, nobody of the town in it): the
 * nearest, -1 none. The allies stand round the player and hide them: the police shoot their way through them.
 */
function allyInSight(i, reach) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const count = Math.min(NEAR_ALLIES.length, Grid.overlapCircle(x, y, reach, NEAR_ALLIES));
  let best = -1;
  let bestSq = reach * reach;
  for (let k = 0; k < count; k++) {
    const t = NEAR_ALLIES[k];
    if (BandoState.ally[t] !== 1 || PersonaState.person[t] !== 1 || Transform.active[t] !== 1) continue;
    const dx = Transform.x[t] - x;
    const dy = Transform.y[t] - y;
    const sq = dx * dx + dy * dy;
    if (sq < bestSq) {
      bestSq = sq;
      best = t;
    }
  }
  return best >= 0 && Ray.hasLineOfSight(i, best) && !townInLane(i, best) ? best : -1;
}

/** Whether ally t is still worth shooting. */
function allyStanding(t) {
  return t >= 0 && Transform.active[t] === 1 && BandoState.ally[t] === 1 && PersonaState.person[t] === 1;
}

/** Whether anyone is wanted now, and the player to go for (-1 none, or dead). */
function quarry() {
  const p = partida();
  if (p < 0 || PartidaState.stars[p] === 0) return -2;
  const target = playerIndex();
  return target >= 0 && playerHealth() > 0 ? target : -1;
}

/**
 * It runs to the player round the houses (the navigation grid), until in range with a clear line; in range with none (a
 * car, a house or another officer in the way) it goes round the side to find one.
 */
class Perseguir extends FSMState {
  static onUpdate(i, dtRatio) {
    const target = quarry();
    if (target === -2) return this.fsm.changeState(i, this.fsm.states.IRSE);
    if (target < 0) return standStill(i);
    const dx = Transform.x[target] - Transform.x[i];
    const dy = Transform.y[target] - Transform.y[i];
    const distanceSq = dx * dx + dy * dy;
    const gun = OFFICER_GUNS[PoliciaState.weapon[i]];
    wayTo(Transform.x[i], Transform.y[i], Transform.x[target], Transform.y[target], _way);
    if (distanceSq < gun.shootPx * gun.shootPx) {
      if (clearShot(i, target, dtRatio)) {
        PoliciaState.aim[i] = target;
        return this.fsm.changeState(i, this.fsm.states.DISPARAR);
      }
      // The player hidden: an ally in the way, if it can shoot one.
      const ally = PoliciaState.blockedMs[i] >= BLOCKED_MS ? allyInSight(i, gun.shootPx) : -1;
      if (ally >= 0) {
        PoliciaState.aim[i] = ally;
        PoliciaState.blockedMs[i] = 0;
        return this.fsm.changeState(i, this.fsm.states.DISPARAR);
      }
      flank(i, dx, dy, Math.sqrt(distanceSq) || 1);
    }
    const speed = PoliciaState.riot[i] === 1 ? TUNE.officerSpeed * RIOT_SLOWER : TUNE.officerSpeed;
    RigidBody.addAcceleration(i, (_way.x * speed - RigidBody.vx[i]) * OFFICER_GRIP, (_way.y * speed * META.SYN - RigidBody.vy[i]) * OFFICER_GRIP);
    RigidBody.sleeping[i] = 0;
    LpcAnimComponent.setFacing(i, Math.atan2(_way.y, _way.x));
    playAction(i, P_RUN[PoliciaState.weapon[i]]);
  }
}

/** In range with a clear line: it stands, aims at the player and fires its pistol now and then. */
class Disparar extends FSMState {
  static onUpdate(i, dtRatio) {
    const target = quarry();
    if (target === -2) return this.fsm.changeState(i, this.fsm.states.IRSE);
    if (target < 0) return standStill(i);
    const w = PoliciaState.weapon[i];
    const gun = OFFICER_GUNS[w];
    // The player when it can see them, else the ally it was shooting while that one stands in sight.
    let aim = PoliciaState.aim[i];
    if (aim !== target && (!allyStanding(aim) || Ray.hasLineOfSight(i, target))) aim = target;
    PoliciaState.aim[i] = aim;
    if (aim !== target) {
      const pdx = Transform.x[target] - Transform.x[i];
      const pdy = Transform.y[target] - Transform.y[i];
      if (pdx * pdx + pdy * pdy > gun.shootPx * gun.shootPx * 1.69) return this.fsm.changeState(i, this.fsm.states.PERSEGUIR);
    }
    const dx = Transform.x[aim] - Transform.x[i];
    const dy = Transform.y[aim] - Transform.y[i];
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    if (distance > gun.shootPx * 1.3) return this.fsm.changeState(i, this.fsm.states.PERSEGUIR);
    const clear = clearShot(i, aim, dtRatio);
    if (!clear && PoliciaState.blockedMs[i] >= BLOCKED_MS) return this.fsm.changeState(i, this.fsm.states.PERSEGUIR);
    RigidBody.addAcceleration(i, -RigidBody.vx[i] * OFFICER_GRIP, -RigidBody.vy[i] * OFFICER_GRIP);
    LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
    const now = Time.simNowMs;
    if (clear && throwsGrenade(i, aim, distance, now)) return;
    // A rocket only where its blast leaves the officer out of it.
    const rocketTooNear = WEAPONS[w].rocket && distance < ROCKET_MIN_PX;
    if (clear && !rocketTooNear && now >= PoliciaState.nextShotMs[i]) {
      PoliciaState.nextShotMs[i] = now + gun.everyMs + rng() * gun.moreMs;
      shoot(i, dx / distance, dy / distance);
      CivilState.action[i] = 0; // the shot plays from its first frame
      playAction(i, P_SHOOT[w], false);
    } else if (CivilState.action[i] !== P_SHOOT[w] || LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i)) {
      playAction(i, P_AIM[w]);
    }
  }
}

/** Nobody is wanted: it walks away from the player, out of view, where the station sends it home. */
class Irse extends FSMState {
  static onUpdate(i) {
    if (quarry() !== -2) return this.fsm.changeState(i, this.fsm.states.PERSEGUIR);
    const target = playerIndex();
    if (target < 0) return standStill(i);
    const dx = Transform.x[i] - Transform.x[target];
    const dy = Transform.y[i] - Transform.y[target];
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    RigidBody.addAcceleration(i, ((dx / distance) * OFFICER_WALK - RigidBody.vx[i]) * OFFICER_GRIP, ((dy / distance) * OFFICER_WALK * META.SYN - RigidBody.vy[i]) * OFFICER_GRIP);
    RigidBody.sleeping[i] = 0;
    LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
    playAction(i, P_WALK);
  }
}

/**
 * _way turned to go round the side of the line to the player (dx, dy, distance long): mostly across it, on the officer's
 * side, a little toward the player; the side changes after FLANK_SWAP_MS blocked, then again after as long.
 */
function flank(i, dx, dy, distance) {
  if (PoliciaState.side[i] === 0) PoliciaState.side[i] = rng() < 0.5 ? -1 : 1;
  if (PoliciaState.blockedMs[i] >= FLANK_SWAP_MS) {
    PoliciaState.side[i] = -PoliciaState.side[i];
    PoliciaState.blockedMs[i] = BLOCKED_MS;
  }
  const side = PoliciaState.side[i];
  let wx = (-dy / distance) * side * FLANK_SIDE + _way.x * (1 - FLANK_SIDE);
  let wy = (dx / distance) * side * FLANK_SIDE + _way.y * (1 - FLANK_SIDE);
  const length = Math.sqrt(wx * wx + wy * wy) || 1;
  _way.x = wx / length;
  _way.y = wy / length;
}

function standStill(i) {
  RigidBody.addAcceleration(i, -RigidBody.vx[i] * OFFICER_GRIP, -RigidBody.vy[i] * OFFICER_GRIP);
  playAction(i, P_AIM[PoliciaState.weapon[i]]);
}

/** From GRENADE_STARS, now and then, a grenade at `target` (distance px away): whether it threw one. */
function throwsGrenade(i, target, distance, now) {
  const p = partida();
  if (p < 0 || PartidaState.stars[p] < GRENADE_STARS || distance > GRENADE_PX || distance < GRENADE_MIN_PX) return false;
  if (now < PoliciaState.nextGrenadeMs[i]) return false;
  PoliciaState.nextGrenadeMs[i] = now + GRENADE_EVERY_MS + rng() * GRENADE_MORE_MS;
  if (!throwAt(Granada, Transform.x[i], Transform.y[i], Transform.x[target], Transform.y[target], i)) return false;
  CivilState.action[i] = 0;
  playAction(i, THROW, false);
  return true;
}

/** Officer i's gun along (ux, uy), a little off; the people round it are scared. */
function shoot(i, ux, uy) {
  const w = PoliciaState.weapon[i];
  const turn = (rng() * 2 - 1) * OFFICER_GUNS[w].aimError;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const dirX = ux * c - uy * s;
  const dirY = ux * s + uy * c;
  const fromX = Transform.x[i] + dirX * (PERSON_RADIUS + 2);
  const fromY = Transform.y[i] + dirY * (PERSON_RADIUS + 2);
  fire(WEAPONS[w], fromX, fromY, GUN_HEIGHT, dirX, dirY, i);
  scare(fromX, fromY, SCARE.POLICE_SHOT, false);
}

export class PoliciaFSM extends FSM {
  static states = { PERSEGUIR: Perseguir, DISPARAR: Disparar, IRSE: Irse };
  static initial = this.states.PERSEGUIR;
}

/**
 * An officer: a person (Civil: it bleeds, dies and bursts as anyone, its death and body the same) whose behaviour is
 * the police's (PoliciaFSM) instead of a civilian's.
 */
export class Policia extends Civil {
  static components = [PoliciaFSM, PoliciaState];
  /** Every frame (a civilian ticks every CIVIL_EVERY): it aims and shoots. */
  static tickInterval = 1;

  onSpawned() {
    const i = this.index;
    const p = partida();
    const stars = p >= 0 ? PartidaState.stars[p] : 1;
    // From RIOT_STARS maybe the riot police (helmet and armour: their own characters).
    const riot = stars >= RIOT_STARS && rng() < TUNE.riotShare;
    const characters = riot ? RIOT_CHARACTERS : POLICE_CHARACTERS;
    const k = Math.floor(rng() * characters.length);
    setUpBody(this, characters[k], OFFICER_SIZE);
    bornAs(i, CIVILIANS.length + (riot ? POLICE_CHARACTERS.length : 0) + k, OFFICER_SIZE);
    CivilState.officer[i] = 1;
    Collider.setCollisionLayer(i, LAYER.POLICE);
    // Red over its head (marcas.js): an enemy.
    CivilState.dot[i] = addDot(i, ENEMY_DOT);
    // Not scared, not a civilian's behaviour: scare() and the people's FSM leave it be.
    CivilState.courage[i] = 1;
    // Its gun by the stars now.
    const w = officerGun(stars, rng());
    PoliciaState.weapon[i] = w;
    PoliciaState.riot[i] = riot ? 1 : 0;
    CivilState.armed[i] = w + 1;
    PoliciaState.nextShotMs[i] = Time.simNowMs + OFFICER_GUNS[w].everyMs + rng() * OFFICER_GUNS[w].moreMs;
    PoliciaState.nextGrenadeMs[i] = Time.simNowMs + rng() * GRENADE_EVERY_MS;
    PoliciaState.blockedMs[i] = 0;
    PoliciaState.side[i] = 0;
  }

  /** A riot officer takes three bullets; the rest die of one, as anyone. */
  onGotShot(damage, hitX, hitY, ownerId) {
    const i = this.index;
    if (PoliciaState.riot[i] !== 1 || PersonaState.person[i] !== 1) return super.onGotShot(damage, hitX, hitY, ownerId);
    hitPerson(this.x, this.y, ownerId);
    if (takeHealth(CivilState.health, i, RIOT_BULLET) > 0) return;
    super.onGotShot(damage, hitX, hitY, ownerId);
  }

  /** Every officer of this worker: the dying die (as anyone), the living run the police's machine alone. */
  static tickAll(list, count, dtRatio) {
    const living = livingOf(list, count, dtRatio);
    PoliciaFSM.tickAll(living, livingCount(), dtRatio, this);
  }
}

/** A patrol car's chase: 0 after the player, 1 its officers out (a parked car); how long it has been stuck or backing up. */
export class PatrulleroState extends Component {
  static ARRAY_SCHEMA = {
    phase: Uint8Array,
    /** How many officers it brings (its wave's TUNE.crew<stars>; 2 for a roadblock). */
    crew: Uint8Array,
    stuckMs: Float32Array,
    backUpMs: Float32Array,
  };
}

/**
 * A patrol car's beacon in the game (facu, 2026-12-18): no turning beam. Each lamp of the light bar shines to its own side
 * of the car (red to the left, blue to the right), the two blinking in turn, and only while the police are after the
 * player (stars); otherwise the bar is dark. Its beam lights at night only, as the barrio's (the car's lightsOn).
 */
const SIDE_BLINKS_PER_S = 2.5;
const SIDE_BEAM_RADIUS = 260;
export class BalizaJuego extends Baliza {
  tick() {
    const index = this.index;
    if (!Transform.active[index]) return;
    const car = BeaconState.car[index];
    const blue = BeaconState.blue[index];
    const p = partida();
    const chasing = p >= 0 && PartidaState.stars[p] > 0 && Transform.active[car] === 1;
    const phase = (performance.now() / 1000) * SIDE_BLINKS_PER_S + AutoState.beaconPhase[car];
    const lit = chasing && (phase - Math.floor(phase) < 0.5) === (blue === 0);
    // To its side of the car (the beam's direction is the car's, turned).
    this.lightEmitter.direction = blue ? Math.PI / 2 : -Math.PI / 2;
    const beam = lit && AutoState.lightsOn[car] === 1 ? 1 : 0;
    LightEmitter.active[index] = beam;
    LightEmitter.radius[index] = beam ? SIDE_BEAM_RADIUS : 0;
    const spark = (blue ? AutoState.beaconSparkRight[car] : AutoState.beaconSparkLeft[car]) - 1;
    const flash = (blue ? AutoState.beaconFlashRight[car] : AutoState.beaconFlashLeft[car]) - 1;
    if (spark >= 0) Decoration.setAlpha(spark, lit ? 1 : chasing ? 0.35 : 0);
    if (flash >= 0) Decoration.setAlpha(flash, lit ? 0.8 : 0);
  }
}

/** Swaps the barrio's turning beacon lamps of patrol car `car` for the game's (BalizaJuego), at the same spots. */
function sideBeacon(car) {
  for (const column of ['beaconLeft', 'beaconRight']) {
    const old = AutoState[column][car] - 1;
    if (old < 0) continue;
    const localX = Transform.localX[old];
    const localY = Transform.localY[old];
    const height = LightEmitter.elevation[old];
    const blue = BeaconState.blue[old];
    GameObject.despawn(old);
    const lamp = BalizaJuego.spawn({
      blue, height, parent: car, localX, localY, x: Transform.x[car] + localX, y: Transform.y[car] + localY,
    });
    AutoState[column][car] = lamp ? lamp.index + 1 : 0;
  }
}

export class Patrullero extends Auto {
  static components = [...Auto.components, DanoState, PatrulleroState];

  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitCar(hitX, hitY, ownerId);
    damageCar(i, BULLET_DAMAGE, fromPlayer(ownerId));
  }

  onSpawned(config = {}) {
    super.onSpawned({ ...config, sheet: POLICE_SHEET, drives: 1 });
    const index = this.index;
    sideBeacon(index);
    handleLikeCarScene(index);
    // It reads nobody's lane: it goes for the player.
    this.collider.visualRange = 0;
    DanoState.health[index] = WHOLE;
    DanoState.burning[index] = 0;
    DanoState.byPlayer[index] = 0;
    PatrulleroState.phase[index] = 0;
    PatrulleroState.crew[index] = config.crew ?? 2;
    PatrulleroState.stuckMs[index] = 0;
    PatrulleroState.backUpMs[index] = 0;
    // A roadblock: parked across the street, its officers out already.
    if (config.roadblock) this.letOut();
  }

  tick(dtRatio, deltaTime) {
    super.tick();
    const index = this.index;
    if (!Transform.active[index]) return;
    const deltaMs = deltaTime || 16;
    if (carDamageTick(index, deltaMs)) return;
    const target = playerIndex();
    const p = partida();
    if (PatrulleroState.phase[index] !== 0 || target < 0 || playerHealth() <= 0 || p < 0 || PartidaState.stars[p] === 0) {
      rollToStop(index, dtRatio);
      return;
    }
    const dx = Transform.x[target] - this.x;
    const dy = Transform.y[target] - this.y;
    const stopPx = TUNE.patrolStopPx;
    if (dx * dx + dy * dy < stopPx * stopPx) {
      this.letOut();
      return;
    }
    // Backing up out of where it got stuck, the wheel the other way.
    GameObject.getHeadingAxes(index, _heading);
    wayTo(this.x, this.y, Transform.x[target], Transform.y[target], _way);
    const cross = _heading.frontX * _way.y - _heading.frontY * _way.x;
    const turn = Math.max(-1, Math.min(1, cross * 3));
    if (PatrulleroState.backUpMs[index] > 0) {
      PatrulleroState.backUpMs[index] -= deltaMs;
      driveCar(index, -1, -turn, false, dtRatio);
      return;
    }
    if (RigidBody.speed[index] < STUCK_SPEED) PatrulleroState.stuckMs[index] += deltaMs;
    else PatrulleroState.stuckMs[index] = 0;
    if (PatrulleroState.stuckMs[index] > STUCK_MS) {
      PatrulleroState.stuckMs[index] = 0;
      PatrulleroState.backUpMs[index] = BACK_UP_MS;
    }
    // Facing away, it turns hard and slows; facing the way, full ahead.
    const along = _heading.frontX * _way.x + _heading.frontY * _way.y;
    driveCar(index, along > -0.2 ? 1 : 0.5, turn, along < 0.3 && RigidBody.speed[index] > 160, dtRatio);
  }

  /** Near the player: it brakes and two officers get out, one by each door. */
  letOut() {
    const index = this.index;
    PatrulleroState.phase[index] = 1;
    AutoState.drives[index] = 0;
    GameObject.getHeadingAxes(index, _heading);
    const side = AutoState.halfWidth[index] + 8;
    const length = AutoState.halfLength[index] + 8;
    const crew = PatrulleroState.crew[index];
    for (let k = 0; k < crew; k++) {
      const [ahead, aside] = CREW_SPOTS[k % CREW_SPOTS.length];
      const x = this.x + _heading.frontX * length * ahead + _heading.rightX * side * aside;
      const y = this.y + _heading.frontY * length * ahead + _heading.rightY * side * aside;
      Policia.spawn({ x, y });
    }
  }

  onCollisionEnter(other) {
    const index = this.index;
    const dvx = RigidBody.vx[other] - RigidBody.vx[index];
    const dvy = RigidBody.vy[other] - RigidBody.vy[index];
    const speed = Math.sqrt(dvx * dvx + dvy * dvy);
    if (PersonaState.person[other] !== 1) crashSparks(index, other, speed, AutoState.halfLength[index]);
    const damage = crashDamage(speed);
    if (damage > 0) damageCar(index, damage, rammedByPlayer(other));
  }
}

/**
 * The police station: the game's state (PartidaState) and the police. Spawned once, where the player starts (its home).
 */
export class Comisaria extends GameObject {
  /** busqueda.js's partida() finds the entity whose class says this. */
  static holdsPartida = true;
  static components = [PartidaState, AjustesState];
  static tickInterval = STATION_EVERY;

  onSpawned({ x = 0, y = 0 } = {}) {
    const i = this.index;
    PartidaState.heat[i] = 0;
    PartidaState.stars[i] = 0;
    PartidaState.health[i] = WHOLE;
    PartidaState.player[i] = -1;
    PartidaState.unseenMs[i] = 0;
    PartidaState.kills[i] = 0;
    PartidaState.officers[i] = 0;
    PartidaState.patrols[i] = 0;
    PartidaState.homeX[i] = x;
    PartidaState.homeY[i] = y;
    PartidaState.money[i] = 0;
    PartidaState.roadblockAtMs[i] = 0;
    PartidaState.crimes[i] = 0;
    PartidaState.copKills[i] = 0;
    PartidaState.waveOn[i] = 0;
    PartidaState.waveOfficers[i] = 0;
    PartidaState.wavePatrols[i] = 0;
    PartidaState.waveAtMs[i] = 0;
    PartidaState.nextWaveS[i] = -1;
    resetTuning(i);
  }

  tick(dtRatio, deltaTime) {
    const p = this.index;
    const deltaMs = (deltaTime || 16) * STATION_EVERY;
    const target = playerIndex();
    const stars = PartidaState.stars[p];
    const px = target >= 0 ? Transform.x[target] : PartidaState.homeX[p];
    const py = target >= 0 ? Transform.y[target] : PartidaState.homeY[p];

    // Count them, send home the ones left behind (all of them out of view once nobody is wanted), see who sees the player.
    const officerType = Policia.entityType;
    const patrolType = Patrullero.entityType;
    const types = Transform.entityType;
    const active = Transform.active;
    let officers = 0;
    let patrols = 0;
    let crewed = 0;
    let seen = false;
    for (let i = 0; i < types.length; i++) {
      if (active[i] !== 1) continue;
      const type = types[i];
      if (type !== officerType && type !== patrolType) continue;
      const dx = Transform.x[i] - px;
      const dy = Transform.y[i] - py;
      const distanceSq = dx * dx + dy * dy;
      if (distanceSq > DESPAWN_PX * DESPAWN_PX || (stars === 0 && !inView(Transform.x[i], Transform.y[i], 0))) {
        if (type === officerType ? CivilState.dying[i] !== 1 : true) GameObject.despawn(i);
        continue;
      }
      if (type === officerType) {
        if (CivilState.dying[i] === 1) continue;
        officers++;
        // Seen: near, with nothing in between (hidden behind a house or a car, the player is not).
        if (!seen && target >= 0 && distanceSq < SIGHT_PX * SIGHT_PX && Ray.hasLineOfSight(i, target)) seen = true;
      } else {
        patrols++;
        if (PatrulleroState.phase[i] === 0) crewed++;
      }
    }
    PartidaState.officers[p] = officers;
    PartidaState.patrols[p] = patrols;

    // Unseen long enough, a star is lost.
    if (stars > 0 && !seen) {
      PartidaState.unseenMs[p] += deltaMs;
      if (PartidaState.unseenMs[p] >= TUNE.unseenS * 1000) {
        PartidaState.unseenMs[p] = 0;
        setStars(stars - 1);
      }
    } else {
      PartidaState.unseenMs[p] = 0;
    }

    // More of them, one at a time, from out of view.
    if (target < 0 || playerHealth() <= 0) return;
    if (stars >= ROADBLOCK_STARS && patrols < MAX_PATROLS && AutoState.car[target] === 1 && Time.simNowMs >= PartidaState.roadblockAtMs[p]) {
      if (roadblock(target)) PartidaState.roadblockAtMs[p] = Time.simNowMs + ROADBLOCK_EVERY_MS;
    }
    this.groups(p, stars, officers, patrols, crewed, px, py);
  }

  /**
   * The police's waves: one every TUNE.waveS<stars> seconds while the player is wanted, its patrol cars a tick apart, from
   * out of view, each with its crew; none past TUNE.mostOfficers (the officers up and those still in their cars).
   */
  groups(p, stars, officers, patrols, crewed, px, py) {
    const now = Time.simNowMs;
    if (stars === 0) {
      PartidaState.waveOn[p] = 0;
      PartidaState.waveOfficers[p] = 0;
      PartidaState.wavePatrols[p] = 0;
      PartidaState.waveAtMs[p] = 0;
      PartidaState.nextWaveS[p] = -1;
      return;
    }
    if (PartidaState.waveAtMs[p] === 0) PartidaState.waveAtMs[p] = now + TUNE.firstWaveS * 1000;
    if (PartidaState.waveOn[p] === 0 && now >= PartidaState.waveAtMs[p]) {
      PartidaState.waveOn[p] = 1;
      PartidaState.wavePatrols[p] = Math.round(tuneByStar('patrols', stars));
      PartidaState.waveOfficers[p] = Math.round(tuneByStar('crew', stars));
    }
    if (PartidaState.waveOn[p] === 1) {
      if (PartidaState.wavePatrols[p] > 0) {
        const crew = PartidaState.waveOfficers[p];
        const room = Math.min(MAX_OFFICERS, TUNE.mostOfficers) - officers - crewed * crew;
        // No room (pool or cap): that car counts as sent; the wave is what fits.
        if (patrols >= MAX_PATROLS || room < crew || spawnOutOfView(Patrullero, px, py, true, { crew })) PartidaState.wavePatrols[p]--;
      } else {
        PartidaState.waveOn[p] = 0;
        PartidaState.waveAtMs[p] = now + tuneByStar('waveS', stars) * 1000;
      }
    }
    PartidaState.nextWaveS[p] = PartidaState.waveOn[p] === 1 ? 0 : Math.max(0, (PartidaState.waveAtMs[p] - now) / 1000);
  }
}

/**
 * A roadblock ahead of the player's car (it drives faster than ROADBLOCK_SPEED): a patrol car across a street, out of
 * view, along the way it goes. False when it goes slower or no street was found this time.
 */
function roadblock(car) {
  const vx = RigidBody.vx[car];
  const vy = RigidBody.vy[car];
  const speed = Math.sqrt(vx * vx + vy * vy);
  if (speed < ROADBLOCK_SPEED) return false;
  const ux = vx / speed;
  const uy = vy / speed;
  for (let tries = 0; tries < 12; tries++) {
    const ahead = ROADBLOCK_AHEAD.min + rng() * (ROADBLOCK_AHEAD.max - ROADBLOCK_AHEAD.min);
    const side = (rng() - 0.5) * 120;
    const x = Transform.x[car] + ux * ahead - uy * side;
    const y = Transform.y[car] + uy * ahead + ux * side;
    if (x < 0 || y < 0 || x > META.WW || y > META.WH || inView(x, y, 40)) continue;
    NavGrid.requestVectorFromStaticFlowfield('calles', x, y, _way);
    if (_way.x === 0 && _way.y === 0) continue;
    // Across the lane.
    const rotation = Math.atan2(_way.y, _way.x) + Math.PI / 2;
    return !!Patrullero.spawn({ x, y, rotation, roadblock: true });
  }
  return false;
}

/** Whether (x, y) is in the camera's view, grown by `margin` px. */
function inView(x, y, margin) {
  const minX = Camera.minX;
  if (!Number.isFinite(minX)) return false;
  return x > minX - margin && x < Camera.maxX + margin && y > Camera.minY - margin && y < Camera.maxY + margin;
}

/**
 * One of `EntityClass` just out of view around (px, py): on a street (a car) or anywhere the navigation grid can walk
 * (an officer), facing the player. False when no place was found this time.
 */
function spawnOutOfView(EntityClass, px, py, onStreet, extra = null) {
  const halfW = Number.isFinite(Camera.minX) ? (Camera.maxX - Camera.minX) / 2 : 400;
  const halfH = Number.isFinite(Camera.minY) ? (Camera.maxY - Camera.minY) / 2 : 240;
  const radius = Math.sqrt(halfW * halfW + halfH * halfH) + SPAWN_MARGIN;
  const start = rng() * Math.PI * 2;
  for (let k = 0; k < 16; k++) {
    const angle = start + (k / 16) * Math.PI * 2;
    const reach = radius + rng() * 120;
    const x = px + Math.cos(angle) * reach;
    const y = py + Math.sin(angle) * reach * META.SYN;
    if (x < 0 || y < 0 || x > META.WW || y > META.WH) continue;
    if (inView(x, y, SPAWN_MARGIN * 0.5)) continue;
    if (onStreet) {
      NavGrid.requestVectorFromStaticFlowfield('calles', x, y, _way);
      if (_way.x === 0 && _way.y === 0) continue;
    } else if (!NavGrid.isPositionWalkable(x, y)) {
      continue;
    }
    const rotation = Math.atan2(py - y, px - x);
    return !!EntityClass.spawn(extra ? { x, y, rotation, ...extra } : { x, y, rotation });
  }
  return false;
}

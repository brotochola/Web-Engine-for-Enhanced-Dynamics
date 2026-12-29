// The player's allies (facu, 2026-12-17): hired in the shop after dying (tienda.js), each with one weapon and its
// bullets, or bare-handed; with no bullets left they punch. They come out with the player and are lost when the player
// dies (busqueda.js's startOver); those still standing then go back into the squad for the next life (keepSquad here).
//
// Aliado is a person (a Civil, as the police's Policia: it bleeds, dies and leaves its body as anyone) with a behaviour of
// its own, AliadoFSM. It gives the player their space (facu, 2026-12-18): nearer than 2 m it steps away, from 2 to 20 m
// it stays where it is, past 20 m it comes back (along the navigation grid's flowfield to the player, the police's:
// policia.js's wayTo) to its own room (AliadoState.room, 4 to 10 m). In the free mode (X) it goes off on errands, in
// this order:
//   PLATA     money on the floor near it: it picks it up, and the money is the player's at once.
//   PELEAR    an officer it can see near it, else a civilian: it shoots them from its weapon's reach with a clear line
//             (Ray.hasLineOfSight, round the side when it has none), or runs at them and punches.
// The farther from the player, the more it wants to go back: past FREE_PX each look round may send it back (VOLVER),
// surely past LEASH_PX. In the close mode (Z) it only follows, and attacks nobody.
//
// What it does is the player's doing (busqueda.js's BandoState: its kills, its blasts, the stars), and neither the player's
// bullets nor its fellows' hurt it.

import { TUNE } from './ajustes.js';
import { META, PersonaState } from '../buenosAiresScene/town.js';
import { metresPerWorldPx } from '../buenosAiresScene/traffic.js';
import { PERSON_RADIUS } from '../buenosAiresScene/walkers.js';
import {
  Civil, CivilFSM, CivilState, GUN_BUTTS, RED_ASSETS, RED_CHARACTERS, GUN_PEOPLE_ACTIONS, PEOPLE, SCARE, actionId, bornAs, go, killCivil, livingCount,
  friendInLane, livingOf, playAction, punchAt, scare, setUpBody, DEATH,
} from './civil.js';
import { PUNCHES } from './animacion.js';
import { FRIEND_DOT, addDot } from './marcas.js';
import { ALLY_WEAPONS, FISTS, MAX_ALLIES, WEAPONS, fire } from './armas.js';
import { hitPerson } from './effects.js';
import {
  ALLY_MODE, BandoState, LAYER, PartidaState, SQUAD, SQUAD_AMMO, WANTED_FOR, addMoney, partida, playerIndex, wanted,
} from './busqueda.js';
import { Plata, PlataState } from './plata.js';
import { takeHealth } from './vida.js';

const {
  Collider, Component, FSM, FSMState, GameObject, Grid, LpcAnimComponent, NavGrid, Ray, RigidBody, Time, Transform, rng,
} = WEED;

/** The characters an ally may be: in red, as the player (civil.js's RED_CHARACTERS), with the guns' poses. */
export const ALLY_CHARACTERS = RED_CHARACTERS;
export const ALLY_ASSETS = RED_ASSETS;
/** The guns an ally may carry, by their LPC prefix (WEAPONS 0 to ALLY_WEAPONS - 1). */
const ALLY_GUNS = WEAPONS.slice(0, ALLY_WEAPONS).map((weapon) => weapon.anim);
/** Every action an ally plays: a civilian's (its deaths, its flight), the guns' poses and the punches. */
export const ALLY_ACTIONS = GUN_PEOPLE_ACTIONS;
const RUN = actionId('run');
const WALK = actionId('walk');
const IDLE = actionId('idle');
const PUNCH = PUNCHES.map(actionId);
const GUN_RUN = ALLY_GUNS.map((gun) => actionId(`${gun}_run`));
const GUN_WALK = ALLY_GUNS.map((gun) => actionId(`${gun}_walk`));
const GUN_AIM = ALLY_GUNS.map((gun) => actionId(`${gun}_aim`));
const GUN_SHOOT = ALLY_GUNS.map((gun) => actionId(`${gun}_shoot`));
/** Each ally gun's butt stroke (-1: none, it punches). */
const GUN_BUTT = ALLY_GUNS.map((gun) => (GUN_BUTTS[gun] ? actionId(GUN_BUTTS[gun]) : -1));

/** It thinks (and moves) every this many frames: a squad may be hundreds. */
export const ALLY_EVERY = 3;
/** Its size, of a 64 px LPC frame. */
const ALLY_SIZE = 0.6;
/** It runs this fast (px/s across the screen; the player walks 55 and runs 242), and walks this fast (facu, 2026-12-18: they ran too fast at 230). */
/**
 * The player's own space (facu, 2026-12-18), in metres on the floor: nearer than CROWD_M an ally steps away, between it
 * and CALL_M it stays where it is, past CALL_M it comes back, to its own room (ROOM_MIN_M to + ROOM_MORE_M, each one's).
 */
const ROOM_MIN_M = 4;
const ROOM_MORE_M = 6;
/** Going anywhere within this of the player (m), its way bends away from them (keepOffPlayer). */
const SPACE_M = 3.5;
/** Free within FREE_PX of the player; past it the pull back grows, and past LEASH_PX it goes back for sure. */
const FREE_PX = 200;
const LEASH_PX = 560;
/** Each look round, a chance of going back of this times the pull squared. */
const PULL_CHANCE = 0.35;
/** It looks round every this long (ms), this far (px) for money and for someone to fight. */
const LOOK_EVERY_MS = 400;
const SEEK_PX = 320;
/** A civilian is worth it this near only (px): the police first, from farther. */
const CIVILIAN_SEEK_PX = 220;
/** It picks up money this near (px). */
const PICK_PX = 12;
/** Its punch: this near (px), this often (ms), this much of a person's health (three kill). */
const PUNCH_PX = 13;
const PUNCH_EVERY_MS = 600;
const PUNCH_DAMAGE = 0.36;
/**
 * Defending the player (facu, 2026-12-18): a civilian fighting the player (its CivilFSM in PELEAR) within DEFEND_PX of
 * them, that an ally sees within SEE_PX, has up to DEFENDERS_EACH allies run at it and hit it up close: a long gun's butt
 * (BUTT_DAMAGE), else the fists. In either mode (Z or X): the player comes first.
 */
const DEFEND_PX = 260;
const SEE_PX = 340;
const DEFENDERS_EACH = 3;
const DEFEND_LOOK_MS = 300;
const BUTT_DAMAGE = 0.55;
const ATTACKERS = new Int32Array(8);
const DEFENDED = new Uint8Array(8);
const NEAR_PLAYER = new Int32Array(256);
/** Its gun: from this high (px of height), each shot this far off true (radians, either way), half as often as the player. */
const GUN_HEIGHT = 20;
const SHOT_SLOWER = 2;
/** It holds fire this long (ms) blocked before it goes round the side (as an officer, policia.js). */
const BLOCKED_MS = 250;
const FLANK_SWAP_MS = 1600;
/** A rocket is not fired at someone this near the player, nor this near itself (px). */
const ROCKET_SPARES_PX = 110;
const ROCKET_MIN_PX = 70;
/** A shot is held while the player or a fellow stands in its line up to this far past the target (px). */
const LANE_PAST_PX = 60;
/** Whether `t` is the player's side (the player, an ally): an ally never shoots them. */
const ourSide = (t) => t === playerIndex() || BandoState.ally[t] === 1;
/** A bullet takes this much of its health (four from the police kill it). */

const _way = { x: 0, y: 0 };
const NEAR = new Int32Array(512);

/** Each ally's weapon (WEAPONS, FISTS), bullets, room, errand's target, and its timers. */
export class AliadoState extends Component {
  static ARRAY_SCHEMA = {
    weapon: Uint8Array,
    ammo: Uint32Array,
    room: Float32Array,
    /** Who or what it goes for: an officer, a civilian or a bill (-1 nothing). */
    target: Int32Array,
    /** When it next looks round, shoots or punches (Time.simNowMs). */
    lookMs: Float32Array,
    nextShotMs: Float32Array,
    /** How long its line to the target has been blocked (ms), and the side it goes round (-1, 1). */
    blockedMs: Float32Array,
    side: Float32Array,
    /** When it next looks for someone fighting the player (Time.simNowMs). */
    defendLookMs: Float32Array,
  };
}

/** The allies' mode now (LIBRE when there is no station yet). */
function mode() {
  const p = partida();
  return p < 0 ? ALLY_MODE.LIBRE : PartidaState.allyMode[p];
}

/** _way: a unit vector toward (toX, toY) from (x, y) along the navigation grid (straight where it has no answer). */
function wayTo(x, y, toX, toY) {
  NavGrid.requestVector(x, y, toX, toY, _way);
  let wx = _way.x;
  let wy = _way.y;
  if (wx === 0 && wy === 0) {
    wx = toX - x;
    wy = toY - y;
  }
  const length = Math.sqrt(wx * wx + wy * wy) || 1;
  _way.x = wx / length;
  _way.y = wy / length;
}

/**
 * The player's space, on any errand (facu, 2026-12-18: free, a big squad crowded them): within SPACE_M of the player _way
 * bends away from them, more the nearer, and under CROWD_M it points straight away. Returns whether it bent it.
 */
function keepOffPlayer(i) {
  const player = playerIndex();
  if (player < 0) return false;
  const dx = Transform.x[i] - Transform.x[player];
  const dy = Transform.y[i] - Transform.y[player];
  const px = Math.sqrt(dx * dx + dy * dy);
  if (px < 0.01) return false;
  const metres = px * metresPerWorldPx(META, dx / px, dy / px);
  if (metres >= SPACE_M) return false;
  const away = metres <= TUNE.allyCrowdM ? 1 : (SPACE_M - metres) / (SPACE_M - TUNE.allyCrowdM);
  const wx = _way.x * (1 - away) + (dx / px) * away;
  const wy = _way.y * (1 - away) + (dy / px) * away;
  const length = Math.sqrt(wx * wx + wy * wy);
  if (length < 0.01) {
    _way.x = dx / px;
    _way.y = dy / px;
  } else {
    _way.x = wx / length;
    _way.y = wy / length;
  }
  return true;
}

/** Ally i runs (or walks) along _way, never into the player's space: its velocity, its facing and its legs. */
function move(i, speed, keepOff = true) {
  if (keepOff) keepOffPlayer(i);
  go(i, _way.x * speed, _way.y * speed * META.SYN);
  LpcAnimComponent.setFacing(i, Math.atan2(_way.y, _way.x));
  const w = AliadoState.weapon[i];
  const gun = w < ALLY_WEAPONS && AliadoState.ammo[i] > 0;
  if (speed > TUNE.allyWalk * 1.5) {
    playAction(i, gun ? GUN_RUN[w] : RUN);
    LpcAnimComponent.setPlaybackRate(i, Math.min(2.4, speed / 110));
  } else {
    playAction(i, gun ? GUN_WALK[w] : WALK);
    LpcAnimComponent.setPlaybackRate(i, 1);
  }
}

/** Ally i stands still (or, under CROWD_M of the player, walks off out of their way). */
function stand(i) {
  _way.x = 0;
  _way.y = 0;
  if (crowding(i)) {
    keepOffPlayer(i);
    move(i, TUNE.allyWalk);
    return;
  }
  go(i, 0, 0);
  const w = AliadoState.weapon[i];
  playAction(i, w < ALLY_WEAPONS && AliadoState.ammo[i] > 0 ? GUN_AIM[w] : IDLE);
  LpcAnimComponent.setPlaybackRate(i, 1);
}

/** How far ally i is from the player (px; 0 with no player). */
function fromPlayer(i, player) {
  if (player < 0) return 0;
  const dx = Transform.x[player] - Transform.x[i];
  const dy = Transform.y[player] - Transform.y[i];
  return Math.sqrt(dx * dx + dy * dy);
}

/** Whether ally i is nearer the player than CROWD_M. */
function crowding(i) {
  const player = playerIndex();
  return player >= 0 && metresFromPlayer(i, player) < TUNE.allyCrowdM;
}

/** How far ally i is from the player in metres on the floor (the barrio's px are not square: it goes by the way). */
function metresFromPlayer(i, player) {
  if (player < 0) return 0;
  const dx = Transform.x[player] - Transform.x[i];
  const dy = Transform.y[player] - Transform.y[i];
  const px = Math.sqrt(dx * dx + dy * dy);
  return px > 0.01 ? px * metresPerWorldPx(META, dx / px, dy / px) : 0;
}

/** Whether ally i, `distance` from the player, should go back now (sure past LEASH_PX, more likely the farther). */
function pulledBack(distance) {
  if (distance >= LEASH_PX) return true;
  if (distance <= FREE_PX) return false;
  const pull = (distance - FREE_PX) / (LEASH_PX - FREE_PX);
  return rng() < pull * pull * PULL_CHANCE;
}

/** Whether `t` is someone to fight: a living person, not the player's side. Officers: `officer` 1. */
function foe(t, officer) {
  return Transform.active[t] === 1 && PersonaState.person[t] === 1 && CivilState.maxSpeed[t] > 0 && CivilState.dying[t] !== 1
    && CivilState.officer[t] === officer && BandoState.ally[t] !== 1;
}

/**
 * What ally i goes for now, in facu's order: money near it, an officer near it (one it sees first), a civilian nearer;
 * each no farther than LEASH_PX from the player. The state for it (or null: nothing), with AliadoState.target set.
 */
function errandFor(i, player, states) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const px = player >= 0 ? Transform.x[player] : x;
  const py = player >= 0 ? Transform.y[player] : y;
  const within = (tx, ty, reach) => {
    const dx = tx - x;
    const dy = ty - y;
    const ex = tx - px;
    const ey = ty - py;
    return dx * dx + dy * dy < reach * reach && ex * ex + ey * ey < LEASH_PX * LEASH_PX;
  };
  // Money: the nearest bill.
  const bills = Plata.getAllActive();
  let best = -1;
  let bestSq = Infinity;
  for (let k = 0; k < bills.length; k++) {
    const b = bills[k];
    if (Transform.active[b] !== 1 || !(PlataState.amount[b] > 0)) continue;
    const dx = Transform.x[b] - x;
    const dy = Transform.y[b] - y;
    const sq = dx * dx + dy * dy;
    if (sq < bestSq && within(Transform.x[b], Transform.y[b], SEEK_PX)) {
      bestSq = sq;
      best = b;
    }
  }
  if (best >= 0) {
    AliadoState.target[i] = best;
    return states.PLATA;
  }
  // Someone to fight: an officer (one in sight before one out of it), else a civilian.
  const count = Math.min(NEAR.length, Grid.overlapCircle(x, y, SEEK_PX, NEAR));
  let officer = -1;
  let officerSq = Infinity;
  let seen = false;
  let civilian = -1;
  let civilianSq = Infinity;
  for (let k = 0; k < count; k++) {
    const t = NEAR[k];
    if (t === i) continue;
    const dx = Transform.x[t] - x;
    const dy = Transform.y[t] - y;
    const sq = dx * dx + dy * dy;
    if (foe(t, 1)) {
      if (!within(Transform.x[t], Transform.y[t], SEEK_PX)) continue;
      const sees = sq < officerSq || !seen ? Ray.hasLineOfSight(i, t) : false;
      if ((sees && !seen) || (sees === seen && sq < officerSq)) {
        officer = t;
        officerSq = sq;
        seen = sees;
      }
    } else if (officer < 0 && sq < civilianSq && foe(t, 0) && within(Transform.x[t], Transform.y[t], CIVILIAN_SEEK_PX)) {
      civilian = t;
      civilianSq = sq;
    }
  }
  const target = officer >= 0 ? officer : civilian;
  if (target < 0) return null;
  AliadoState.target[i] = target;
  AliadoState.blockedMs[i] = 0;
  return states.PELEAR;
}

/** Whether it is time for ally i to look round (and when it next will). */
function looksRound(i, now) {
  if (now < AliadoState.lookMs[i]) return false;
  AliadoState.lookMs[i] = now + LOOK_EVERY_MS * (0.75 + rng() * 0.5);
  return true;
}

/** By the player: back to its room round them, out of their way, and off on an errand now and then (free mode). */
class Seguir extends FSMState {
  static onEnter(i) {
    AliadoState.target[i] = -1;
  }

  static onUpdate(i) {
    const player = playerIndex();
    if (player < 0) return stand(i);
    const now = Time.simNowMs;
    const distance = fromPlayer(i, player);
    if (mode() === ALLY_MODE.LIBRE && distance < LEASH_PX && looksRound(i, now)) {
      const next = errandFor(i, player, this.fsm.states);
      if (next) return this.fsm.changeState(i, next);
    }
    const metres = metresFromPlayer(i, player);
    // Past CALL_M it comes back (Volver, to its room); nearer than CROWD_M it gives them room; between, it stays put.
    if (metres > TUNE.allyCallM) return this.fsm.changeState(i, this.fsm.states.VOLVER);
    if (metres < TUNE.allyCrowdM && distance > 0.01) {
      // Too near: a step away from them.
      _way.x = (Transform.x[i] - Transform.x[player]) / distance;
      _way.y = (Transform.y[i] - Transform.y[player]) / distance;
      move(i, TUNE.allyWalk);
      return;
    }
    stand(i);
    // Facing where the player faces (it watches their back) when they stand, else them.
    const dx = Transform.x[player] - Transform.x[i];
    const dy = Transform.y[player] - Transform.y[i];
    LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
  }
}

/** Back to the player, running, until within its room (and then some). */
class Volver extends FSMState {
  static onEnter(i) {
    AliadoState.target[i] = -1;
  }

  static onUpdate(i) {
    const player = playerIndex();
    if (player < 0) return stand(i);
    const metres = metresFromPlayer(i, player);
    if (metres < AliadoState.room[i]) return this.fsm.changeState(i, this.fsm.states.SEGUIR);
    wayTo(Transform.x[i], Transform.y[i], Transform.x[player], Transform.y[player]);
    // Running, it walks the last two metres of it.
    move(i, metres > AliadoState.room[i] + 2 ? TUNE.allyRun : TUNE.allyWalk);
  }
}

/** To a bill on the floor: picked up, its money the player's. */
class JuntarPlata extends FSMState {
  static onUpdate(i) {
    const player = playerIndex();
    const b = AliadoState.target[i];
    if (mode() !== ALLY_MODE.LIBRE || b < 0 || Transform.active[b] !== 1 || !GameObject.is(b, Plata) || !(PlataState.amount[b] > 0)) {
      return this.fsm.changeState(i, this.fsm.states.SEGUIR);
    }
    const now = Time.simNowMs;
    if (looksRound(i, now) && pulledBack(fromPlayer(i, player))) return this.fsm.changeState(i, this.fsm.states.VOLVER);
    const dx = Transform.x[b] - Transform.x[i];
    const dy = Transform.y[b] - Transform.y[i];
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < PICK_PX) {
      // Unless the player or a fellow took it first (plata.js).
      const amount = PlataState.amount[b];
      if (Plata.despawn(b)) addMoney(amount);
      return this.fsm.changeState(i, this.fsm.states.SEGUIR);
    }
    wayTo(Transform.x[i], Transform.y[i], Transform.x[b], Transform.y[b]);
    move(i, distance > 40 ? TUNE.allyRun : TUNE.allyWalk * 1.5);
  }
}

/** Whether civilian t is fighting the player now (and alive, not on the player's side). */
function attacking(t) {
  return foe(t, 0) && CivilFSM.isInState(t, CivilFSM.states.PELEAR);
}

/** The civilians fighting the player near them, into ATTACKERS (their count). */
function attackersOf(player) {
  if (player < 0) return 0;
  const near = Math.min(NEAR_PLAYER.length, Grid.overlapCircle(Transform.x[player], Transform.y[player], DEFEND_PX, NEAR_PLAYER));
  let n = 0;
  for (let k = 0; k < near && n < ATTACKERS.length; k++) {
    const t = NEAR_PLAYER[k];
    if (attacking(t)) ATTACKERS[n++] = t;
  }
  return n;
}

/** Up close to a civilian fighting the player: runs at it (into the player's space if it must) and hits it. */
class Defender extends FSMState {
  static onUpdate(i) {
    const t = AliadoState.target[i];
    if (t < 0 || !attacking(t)) return this.fsm.changeState(i, this.fsm.states.SEGUIR);
    const x = Transform.x[i];
    const y = Transform.y[i];
    const dx = Transform.x[t] - x;
    const dy = Transform.y[t] - y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    if (distance > PUNCH_PX) {
      wayTo(x, y, Transform.x[t], Transform.y[t]);
      move(i, TUNE.allyRun, false);
      return;
    }
    go(i, 0, 0);
    LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
    const now = Time.simNowMs;
    if (now < AliadoState.nextShotMs[i]) return;
    AliadoState.nextShotMs[i] = now + PUNCH_EVERY_MS;
    const w = AliadoState.weapon[i];
    const butt = w < ALLY_WEAPONS && AliadoState.ammo[i] > 0 ? GUN_BUTT[w] : -1;
    const punch = PUNCH[CivilState.action[i] === PUNCH[0] ? 1 : 0];
    CivilState.action[i] = 0; // the stroke plays from its first frame
    playAction(i, butt >= 0 ? butt : punch, false);
    punchAt(i, x, y, dx / distance, dy / distance, (butt >= 0 ? BUTT_DAMAGE : PUNCH_DAMAGE) * CivilState.strength[i], true);
  }
}

/**
 * At its target (an officer or a civilian): with bullets, it shoots from its weapon's reach along a clear line, going
 * round the side when blocked; without, it runs at them and punches. Money seen meanwhile comes first (it looks round).
 */
class Pelear extends FSMState {
  static onUpdate(i) {
    const player = playerIndex();
    const t = AliadoState.target[i];
    const free = mode() === ALLY_MODE.LIBRE;
    if (!free || t < 0 || !(foe(t, 1) || foe(t, 0))) return this.fsm.changeState(i, this.fsm.states.SEGUIR);
    const now = Time.simNowMs;
    const distanceToPlayer = fromPlayer(i, player);
    if (looksRound(i, now)) {
      if (pulledBack(distanceToPlayer)) return this.fsm.changeState(i, this.fsm.states.VOLVER);
      // Something better (money, or an officer while it goes for a civilian)?
      const was = t;
      const next = errandFor(i, player, this.fsm.states);
      if (next && next !== this.fsm.states.PELEAR) return this.fsm.changeState(i, next);
      if (!next) AliadoState.target[i] = was;
    }
    const target = AliadoState.target[i];
    const x = Transform.x[i];
    const y = Transform.y[i];
    const dx = Transform.x[target] - x;
    const dy = Transform.y[target] - y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    const w = AliadoState.weapon[i];
    const armed = w < ALLY_WEAPONS && AliadoState.ammo[i] > 0;
    if (!armed) {
      if (distance > PUNCH_PX) {
        wayTo(x, y, Transform.x[target], Transform.y[target]);
        move(i, TUNE.allyRun);
        return;
      }
      go(i, 0, 0);
      LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
      if (now >= AliadoState.nextShotMs[i]) {
        AliadoState.nextShotMs[i] = now + PUNCH_EVERY_MS;
        const k = (CivilState.action[i] === PUNCH[0]) ? 1 : 0;
        CivilState.action[i] = 0; // the punch plays from its first frame
        playAction(i, PUNCH[k], false);
        if (punchAt(i, x, y, dx / distance, dy / distance, PUNCH_DAMAGE * CivilState.strength[i], true) >= 0) wanted(WANTED_FOR.SHOT);
      }
      return;
    }
    const weapon = WEAPONS[w];
    if (distance > weapon.reach) {
      wayTo(x, y, Transform.x[target], Transform.y[target]);
      move(i, TUNE.allyRun);
      return;
    }
    // In reach: a clear line (nobody in between, and neither the player nor a fellow in the line of the shot, its
    // scatter and a miss's flight past the target included: facu, 2026-12-18), else round the side.
    if (!Ray.hasLineOfSight(i, target) || friendInLane(i, dx / distance, dy / distance, distance + LANE_PAST_PX, TUNE.allyAimError + (weapon.spread || 0), ourSide, player)) {
      AliadoState.blockedMs[i] += 16.67 * ALLY_EVERY;
      if (AliadoState.blockedMs[i] < BLOCKED_MS) return stand(i);
      flank(i, x, y, target, dx, dy, distance);
      move(i, TUNE.allyRun * 0.8);
      return;
    }
    AliadoState.blockedMs[i] = 0;
    // Too near the player to shoot from: it walks off first.
    if (crowding(i)) return stand(i);
    go(i, 0, 0);
    LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
    if (weapon.rocket && (distance < ROCKET_MIN_PX || nearPlayer(Transform.x[target], Transform.y[target], player))) return stand(i);
    if (now < AliadoState.nextShotMs[i]) {
      if (CivilState.action[i] !== GUN_SHOOT[w] || LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i) - 1) playAction(i, GUN_AIM[w]);
      return;
    }
    AliadoState.nextShotMs[i] = now + weapon.everyMs * SHOT_SLOWER * (0.8 + rng() * 0.4);
    AliadoState.ammo[i]--;
    if (AliadoState.ammo[i] === 0) CivilState.armed[i] = 0;
    shoot(i, weapon, dx / distance, dy / distance);
    CivilState.action[i] = 0;
    playAction(i, GUN_SHOOT[w], false);
  }
}

/** Whether (x, y) is within ROCKET_SPARES_PX of the player. */
function nearPlayer(x, y, player) {
  if (player < 0) return false;
  const dx = Transform.x[player] - x;
  const dy = Transform.y[player] - y;
  return dx * dx + dy * dy < ROCKET_SPARES_PX * ROCKET_SPARES_PX;
}

/** _way round the side of the line to the target (as an officer's flank, policia.js), the side changing now and then. */
function flank(i, x, y, target, dx, dy, distance) {
  if (AliadoState.side[i] === 0) AliadoState.side[i] = rng() < 0.5 ? -1 : 1;
  if (AliadoState.blockedMs[i] >= FLANK_SWAP_MS) {
    AliadoState.side[i] = -AliadoState.side[i];
    AliadoState.blockedMs[i] = BLOCKED_MS;
  }
  wayTo(x, y, Transform.x[target], Transform.y[target]);
  const side = AliadoState.side[i];
  const wx = (-dy / distance) * side * 0.8 + _way.x * 0.2;
  const wy = (dx / distance) * side * 0.8 + _way.y * 0.2;
  const length = Math.sqrt(wx * wx + wy * wy) || 1;
  _way.x = wx / length;
  _way.y = wy / length;
}

/** Ally i's weapon along (ux, uy), a little off; the people round it are scared, and the police care. */
function shoot(i, weapon, ux, uy) {
  const turn = (rng() * 2 - 1) * TUNE.allyAimError;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const dirX = ux * c - uy * s;
  const dirY = ux * s + uy * c;
  const fromX = Transform.x[i] + dirX * (PERSON_RADIUS + 2);
  const fromY = Transform.y[i] + dirY * (PERSON_RADIUS + 2);
  fire(weapon, fromX, fromY, GUN_HEIGHT, dirX, dirY, i);
  wanted(WANTED_FOR.SHOT);
  scare(fromX, fromY, SCARE.SHOT);
}

export class AliadoFSM extends FSM {
  static states = { SEGUIR: Seguir, VOLVER: Volver, PLATA: JuntarPlata, PELEAR: Pelear, DEFENDER: Defender };
  static initial = this.states.SEGUIR;
}

/** Sends the allies that see a civilian fighting the player at it (DEFENDER), DEFENDERS_EACH to each at most. */
function defend(living, n) {
  const attackers = attackersOf(playerIndex());
  if (attackers === 0) return;
  DEFENDED.fill(0);
  const states = AliadoFSM.states;
  // Those already at it count.
  for (let k = 0; k < n; k++) {
    const i = living[k];
    if (!AliadoFSM.isInState(i, states.DEFENDER)) continue;
    for (let a = 0; a < attackers; a++) if (ATTACKERS[a] === AliadoState.target[i]) DEFENDED[a]++;
  }
  const now = Time.simNowMs;
  for (let k = 0; k < n; k++) {
    const i = living[k];
    if (AliadoFSM.isInState(i, states.DEFENDER) || now < AliadoState.defendLookMs[i]) continue;
    AliadoState.defendLookMs[i] = now + DEFEND_LOOK_MS * (0.75 + rng() * 0.5);
    let best = -1;
    let bestSq = SEE_PX * SEE_PX;
    for (let a = 0; a < attackers; a++) {
      if (DEFENDED[a] >= DEFENDERS_EACH) continue;
      const dx = Transform.x[ATTACKERS[a]] - Transform.x[i];
      const dy = Transform.y[ATTACKERS[a]] - Transform.y[i];
      const sq = dx * dx + dy * dy;
      if (sq < bestSq) {
        bestSq = sq;
        best = a;
      }
    }
    if (best < 0 || !Ray.hasLineOfSight(i, ATTACKERS[best])) continue;
    DEFENDED[best]++;
    AliadoState.target[i] = ATTACKERS[best];
    AliadoFSM.changeState(i, states.DEFENDER);
  }
}

/** An ally: a person (Civil) whose behaviour is its own (AliadoFSM), on the player's side (BandoState). */
export class Aliado extends Civil {
  static components = [AliadoFSM, AliadoState, BandoState];
  static tickInterval = ALLY_EVERY;

  /** spawnConfig: its weapon (WEAPONS 0 to ALLY_WEAPONS - 1, else the fists) and its bullets. */
  onSpawned({ weapon = FISTS, ammo = 0 } = {}) {
    const k = Math.floor(rng() * ALLY_ASSETS.length);
    setUpBody(this, ALLY_ASSETS[k], ALLY_SIZE);
    bornAs(this.index, PEOPLE.indexOf(ALLY_ASSETS[k]), ALLY_SIZE);
    const i = this.index;
    BandoState.ally[i] = 1;
    Collider.setCollisionLayer(i, LAYER.PLAYER);
    // Braver and stronger than most: it does not run from anything (its own machine), and it hits harder.
    CivilState.courage[i] = 1;
    CivilState.strength[i] = 1 + rng() * 0.5;
    CivilState.keep[i] = 1;
    const armed = weapon < ALLY_WEAPONS;
    AliadoState.weapon[i] = armed ? weapon : FISTS;
    AliadoState.ammo[i] = armed ? ammo : 0;
    // Its gun drops where it dies, while it has bullets (armasTiradas.js).
    CivilState.armed[i] = armed && ammo > 0 ? weapon + 1 : 0;
    AliadoState.room[i] = ROOM_MIN_M + rng() * ROOM_MORE_M;
    AliadoState.target[i] = -1;
    AliadoState.lookMs[i] = Time.simNowMs + rng() * LOOK_EVERY_MS;
    AliadoState.nextShotMs[i] = 0;
    AliadoState.blockedMs[i] = 0;
    AliadoState.side[i] = 0;
    // Green over its head (marcas.js).
    CivilState.dot[i] = addDot(i, FRIEND_DOT);
  }

  onDespawned() {
    super.onDespawned();
    BandoState.ally[this.index] = 0;
  }

  /** Every ally of this worker: the dying die (as anyone), the living run their machine. */
  static tickAll(list, count, dtRatio) {
    const living = livingOf(list, count, dtRatio, ALLY_EVERY);
    const n = livingCount();
    defend(living, n);
    AliadoFSM.tickAll(living, n, dtRatio, this);
  }

  /** Four bullets kill it: the player's and the squad's fly through it (armas.js's HITS). */
  onGotShot(damage, hitX, hitY, ownerId) {
    const i = this.index;
    if (PersonaState.person[i] !== 1) return;
    hitPerson(this.x, this.y, ownerId);
    if (takeHealth(CivilState.health, i, TUNE.allyBulletHurts) > 0) return;
    const shooter = ownerId >= 0 && Transform.active[ownerId] === 1;
    killCivil(i, shooter ? this.x - Transform.x[ownerId] : 0, shooter ? this.y - Transform.y[ownerId] : 0, DEATH.SHOT, false);
  }
}

/** The squad comes out this far from the player and farther (px, about 3 m). */
const SPAWN_FROM_PX = 40;

/** The squad hired in the shop (PartidaState's squad columns) comes out round (x, y): a ring at a time, each spot walkable. */
export function spawnSquad(x, y) {
  const p = partida();
  if (p < 0) return 0;
  const hired = [];
  for (let w = 0; w < SQUAD.length; w++) {
    const n = PartidaState[SQUAD[w]][p];
    for (let k = 0; k < n; k++) hired.push([w, PartidaState[SQUAD_AMMO[w]][p]]);
  }
  for (let k = 0; k < PartidaState.squadFists[p]; k++) hired.push([FISTS, 0]);
  let placed = 0;
  let ring = 1;
  let step = 0;
  let tries = 0;
  while (placed < hired.length && placed < MAX_ALLIES && tries < hired.length * 6 + 200) {
    tries++;
    const around = Math.max(6, Math.floor(ring * 6.5));
    const angle = (step / around) * Math.PI * 2 + ring * 0.37;
    // From about 3 m out (the player's space, CROWD_M), a ring every 14 px.
    const sx = x + Math.cos(angle) * (SPAWN_FROM_PX + ring * 14);
    const sy = y + Math.sin(angle) * (SPAWN_FROM_PX + ring * 14) * META.SYN;
    step++;
    if (step >= around) {
      step = 0;
      ring++;
    }
    if (!NavGrid.isPositionWalkable(sx, sy)) continue;
    const [weapon, ammo] = hired[placed];
    if (!Aliado.spawn({ x: sx, y: sy, weapon, ammo })) break;
    placed++;
  }
  // They are out: the squad bought is spent (they die or go with this life).
  for (const column of SQUAD) PartidaState[column][p] = 0;
  for (const column of SQUAD_AMMO) PartidaState[column][p] = 0;
  PartidaState.squadFists[p] = 0;
  return placed;
}

/**
 * The player died: the allies still standing leave the street and go back into the squad (facu, 2026-12-17: they stay
 * for the next life), each with its weapon; a group's bullets are what its survivors carried, on average. Returns how
 * many stayed (PartidaState.survivors, the shop shows it).
 */
export function keepSquad() {
  const p = partida();
  // A copy: the list shrinks as they go.
  const allies = Array.from(Aliado.getAllActive());
  const count = new Array(SQUAD.length).fill(0);
  const bullets = new Array(SQUAD.length).fill(0);
  let kept = 0;
  for (const i of allies) {
    if (Transform.active[i] !== 1) continue;
    if (p >= 0 && PersonaState.person[i] === 1 && kept < MAX_ALLIES) {
      const w = AliadoState.weapon[i];
      if (w < SQUAD.length) {
        count[w]++;
        bullets[w] += AliadoState.ammo[i];
      } else PartidaState.squadFists[p]++;
      kept++;
    }
    GameObject.despawn(i);
  }
  if (p < 0) return 0;
  for (let w = 0; w < SQUAD.length; w++) {
    if (count[w] === 0) continue;
    PartidaState[SQUAD[w]][p] += count[w];
    PartidaState[SQUAD_AMMO[w]][p] = Math.max(PartidaState[SQUAD_AMMO[w]][p], Math.round(bullets[w] / count[w]));
  }
  PartidaState.survivors[p] = kept;
  return kept;
}

/** Z keeps the allies close and quiet, X lets them free (from the player's tick, on foot or at the wheel). */
export function readAllyKeys(Keyboard) {
  const p = partida();
  if (p < 0) return;
  if (Keyboard.isPressed('z')) PartidaState.allyMode[p] = ALLY_MODE.CERCA;
  else if (Keyboard.isPressed('x')) PartidaState.allyMode[p] = ALLY_MODE.LIBRE;
}

/** How many allies are up (any thread). */
export function alliesUp() {
  const allies = Aliado.getAllActive();
  let n = 0;
  for (let k = 0; k < allies.length; k++) if (Transform.active[allies[k]] === 1 && PersonaState.person[allies[k]] === 1) n++;
  return n;
}

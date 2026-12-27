// The player: on foot (Jugador), an .lpc character that walks with WASD, aims with the mouse, shoots, throws or punches
// with its left button and picks its weapon with the number keys (armas.js: those it bought this life, 0 the fists);
// at the wheel (AutoJugador), any car of the barrio. E next to a car gets in: the person is gone and the car is the
// player's (a driving car or a parked one is taken out of the barrio and an AutoJugador put in its place, the same model at
// the same pose and speed). E again gets out by the driver's door and leaves the car where it stopped; E next to it takes
// it again. No animation between the two yet.
//
// Both follow the camera themselves, and only the one the player is in does: a player who left a car leaves it standing.
// The car drives and moves the camera as Car Scene's PlayerCar does (its forces, its controls, its zoom out with speed),
// and runs people over as Car Scene's people are: fast enough, they die (civil.js's killCivil); slower, they are pushed.

import { TUNE } from './ajustes.js';
import { Auto, AutoIA } from '../buenosAiresScene/cars.js';
import { META, AutoState, PersonaState } from '../buenosAiresScene/town.js';
import { PERSON_RADIUS } from '../buenosAiresScene/walkers.js';
import { crashSparks, hitCar, hitPerson } from './effects.js';
import { DanoState, BULLET_DAMAGE, carDamageTick, crashDamage, damageCar } from './danos.js';
import { fromPlayer } from './vidaAuto.js';
import { Civil, DEATH, SCARE, killCivil, punchAt, scare, stampLyingBody } from './civil.js';
import {
  BandoState, LAYER, RESPAWN_MS, WANTED_FOR, addMoney, ammoOf, setStars, hasWeapon, hurtPlayer, partida, PartidaState, playerHealth, setPlayer, spendAmmo, startOver, wanted,
} from './busqueda.js';
import { FISTS, WEAPONS, fire } from './armas.js';
import { AnimFsm, POSE, actionsOf } from './animacion.js';
import { throwAt, Granada, Molotov } from './arrojables.js';
import { keepSquad, readAllyKeys, spawnSquad } from './aliados.js';
import { setPlayerClass } from './armasTiradas.js';
import { WHOLE, healthOf } from './vida.js';

const {
  Component, GameObject, RigidBody, Collider, LpcAnimComponent, ShadowCaster, SpriteRenderer, Transform, Keyboard, Mouse,
  Camera,
} = WEED;

/** The player's .lpc character, by its asset name (buenosAiresGameScene.js loads it). */
export const PLAYER_CHARACTER = 'jugador';
/** A throw lets go by this long after it starts at the latest (its `release` comes at about 320 ms). */
const RELEASE_LATEST_MS = 600;
/** How the player dies. */
const PLAYER_DEATH = 'die_shot_gut';
/** Every action the player plays: the rest of the file's take no room in the atlas. */
export const PLAYER_ACTIONS = [...actionsOf([...new Set(WEAPONS.map((weapon) => weapon.anim).filter(Boolean))]), PLAYER_DEATH];
/** A police bullet takes this much of the player's health (17 hits). */
/** The player's size: a little taller than the barrio's people (0.56 to 0.64 of a 64 px LPC frame). */
const PLAYER_SCALE = 0.64;
/** Walking speed, px/s across the screen; up and down the screen it covers the floor's SYN of it, the same metres. */
/** Running (Shift held): this many times as fast. */
/** How fast it gets to that speed (a share of the difference a second). */
const WALK_GRIP = 10;
/** The gun's height over the feet, px of height (the muzzle's flash and the tracer start there). */
const GUN_HEIGHT = 20;
/**
 * The pointer is on a body, not on its feet: the shot aims at the floor this far under the pointer (screen px), where
 * the body under the pointer stands. A person's collider is a 4.5 px circle round the feet.
 */
const CHEST_TO_FEET = 16;
/** E gets in a car whose edge is this close (px). */
const REACH_PX = 26;
/** Where the driver gets out: this far beside the car's edge (px). */
const DOOR_GAP = 10;
/** The fists: a punch this often (ms), this much of a person's health (three punches kill). */
const PUNCH_EVERY_MS = 420;
/** The camera's smoothing toward its target, on foot. */
const FOLLOW_SMOOTH = 0.12;

// The car's handling and camera: Car Scene's (carComponent.js's CAR_DEFAULTS, playerCar.js), its px numbers over 1.5,
// since Car Scene draws its cars 1.5 times as large as the barrio's.
/**
 * facu, 2026-12-17 ("los autos van demasiado rápido"): a driven car tops out here (px/s, about 70 km/h in the barrio's
 * 13.5 px a metre), and backs up at REVERSE_SHARE of it.
 */
const REVERSE_SHARE = 0.35;
const CAR_GRIP = 8;
const CAR_TURN_TORQUE = 12;
const MIN_STEER_SPEED = 27;
const MIN_STEER_FACTOR = 0.5;
const MAX_STEER_SPEED = 160;
/** At rest the camera keeps the zoom the player had on foot; at this speed (px/s) and over, half of it. */
const SPEED_FOR_MAX_ZOOM_OUT = 800;
const ZOOM_OUT_AT_SPEED = 0.5;
const CAR_LOOK_AHEAD_S = 0;
const CAR_FOLLOW_SMOOTH = 0.1;
/** A person hit by the player's car going this fast (px/s, about 32 km/h in the barrio) or faster dies; slower, is pushed. */
const RUN_OVER_SPEED = 120;
/** The share of the car's velocity a person it pushes takes (Car Scene's 0.35). */
const PUSH_SHARE = 0.35;
/** The hand brake (Space): the tyres keep this share of their grip (the editor's agarreMano, 0.12) and the car slows. */
const HANDBRAKE_GRIP_SHARE = 0.12;
const HANDBRAKE_SLOW_PER_FRAME = 0.97;
/** An empty car rolls to a stop (its speed times this a frame). */
const EMPTY_CAR_SLOW_PER_FRAME = 0.95;

const _heading = { frontX: 0, frontY: 0, rightX: 0, rightY: 0 };
/** The fists' poses: empty hands, no aim (animacion.js). */
const FIST_POSES = { anim: '', thrown: 'fists' };
const _doing = { moving: false, running: false, aiming: false, firing: false };

/** The nearest car (AutoState.car) whose edge is within REACH_PX of (x, y), other than `except`: its index, or -1. */
export function nearestCar(x, y, except = -1) {
  const cars = AutoState.car;
  const active = Transform.active;
  let best = -1;
  let bestGap = REACH_PX;
  for (let index = 0; index < cars.length; index++) {
    if (cars[index] !== 1 || active[index] !== 1 || index === except) continue;
    const dx = Transform.x[index] - x;
    const dy = Transform.y[index] - y;
    const reach = AutoState.halfLength[index] + bestGap;
    if (dx * dx + dy * dy > reach * reach) continue;
    // The gap to its box on the screen, roughly: the distance less the half side it faces.
    const distance = Math.sqrt(dx * dx + dy * dy);
    const half = Math.abs(dx) > Math.abs(dy) * 2 ? AutoState.halfLength[index] : AutoState.halfWidth[index];
    const gap = distance - half;
    if (gap < bestGap) {
      bestGap = gap;
      best = index;
    }
  }
  return best;
}

/** The player's car's own state: the zoom the player had on foot, given back when it gets out, and its weapon. */
export class ConduccionState extends Component {
  static ARRAY_SCHEMA = {
    footZoom: Float32Array,
    weapon: Uint8Array,
  };
}

/** The player's weapon (an index in WEAPONS), in shared memory: its tick may run on any logic worker. */
/** M, a debug key (facu, 2026-12-17, to try the shop): a million pesos more, on foot or at the wheel. */
const DEBUG_MONEY = 1_000_000;

export class JugadorState extends Component {
  static ARRAY_SCHEMA = {
    weapon: Uint8Array,
  };
}

export class Jugador extends GameObject {
  static deriveSpeed = true;
  // Its next shot, its pose machine and its death are this thread's fields: it ticks on the first logic worker.
  static forceProcessOnLogicWorker = 0;
  // PersonaState: the barrio's cars brake for the player as for anyone in their lane.
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, PersonaState, JugadorState];

  /** performance.now() of the next shot or throw it may make. */
  nextShot = 0;
  /** Whether it fired this tick. */
  fired = false;
  /** Its poses with its weapon (animacion.js). */
  fsm = new AnimFsm();
  /** How long it has been dead (ms), -1 alive. */
  deadMs = -1;
  /** What it is throwing (Granada or Molotov, null nothing), where to, and the latest it lets go (performance.now()). */
  throwing = null;
  throwToX = 0;
  throwToY = 0;
  throwBy = 0;

  /** spawnConfig.weapon: the weapon it holds (an index in WEAPONS; the fists, FISTS, when none). */
  onSpawned({ weapon = FISTS } = {}) {
    const index = this.index;
    LpcAnimComponent.setAsset(index, PLAYER_CHARACTER, 'idle');
    LpcAnimComponent.setFacingFrom(index, 'manual');
    LpcAnimComponent.setFacing(index, Math.PI / 2);
    ShadowCaster.setFootLength(index, 3);
    this.setScale(PLAYER_SCALE, PLAYER_SCALE);
    this.rigidBody.linearDamping = 3;
    this.setFixedRotation(1);
    this.collider.radius = PERSON_RADIUS;
    this.collider.visualRange = 0;
    this.collider.collisionLayer = LAYER.PLAYER;
    this.personaState.person = 1;
    JugadorState.weapon[index] = weapon < WEAPONS.length ? weapon : FISTS;
    this.nextShot = 0;
    this.fired = false;
    this.deadMs = -1;
    this.throwing = null;
    this.fsm.reset();
    setPlayer(index);
    // The camera follows the player on foot from its first drawn frame: one call, since a follow is a mode the engine
    // keeps and eases every drawn frame (the start, or getting out of a car).
    Camera.followEntity(index, FOLLOW_SMOOTH);
  }

  /** A bullet of the police's or of an armed neighbour's: blood, and less health. Its own side's fly through it (armas.js's HITS). */
  onGotShot(damage, hitX, hitY, ownerId) {
    if (this.deadMs >= 0) return;
    hitPerson(this.x, this.y, ownerId);
    hurtPlayer(TUNE.playerBulletHurts);
  }

  onDespawned() {
    this.personaState.person = 0;
  }

  tick(dtRatio, deltaTime) {
    if (!Transform.active[this.index]) return;
    setPlayer(this.index);
    if (this.deadMs >= 0 || playerHealth() <= 0) {
      this.dead(deltaTime || 16);
      return;
    }
    readAllyKeys(Keyboard);
    if (Keyboard.isPressed('m')) addMoney(DEBUG_MONEY);
    this.takePicked();
    if (Keyboard.isPressed('e') && this.getIn()) return;
    this.pickWeapon();
    const aiming = Mouse.isButton0Down;
    this.walk();
    this.fired = aiming && this.attack();
    // A throw whose release event did not come (an action without it) lets go anyway.
    if (this.throwing && performance.now() >= this.throwBy) this.letGo();
    this.animate(aiming);
  }

  /** WASD: a velocity it reaches quickly; up and down the screen at the floor's scale. */
  walk() {
    const index = this.index;
    let x = 0;
    let y = 0;
    if (Keyboard.isDown('a')) x -= 1;
    if (Keyboard.isDown('d')) x += 1;
    if (Keyboard.isDown('w')) y -= 1;
    if (Keyboard.isDown('s')) y += 1;
    const length = Math.sqrt(x * x + y * y) || 1;
    const speed = Keyboard.isDown('shift') ? TUNE.playerWalk * TUNE.playerRun : TUNE.playerWalk;
    const wantX = (x / length) * speed;
    const wantY = (y / length) * speed * META.SYN;
    this.addAcceleration((wantX - RigidBody.vx[index]) * WALK_GRIP, (wantY - RigidBody.vy[index]) * WALK_GRIP);
  }

  /** The number keys: 1 the first weapon of WEAPONS, 2 the second, and so on, if it has it; 0 the fists. */
  pickWeapon() {
    if (Keyboard.isPressed('0')) {
      JugadorState.weapon[this.index] = FISTS;
      return;
    }
    for (let k = 0; k < WEAPONS.length; k++) {
      if (!Keyboard.isPressed(String(k + 1)) || !hasWeapon(k)) continue;
      JugadorState.weapon[this.index] = k;
      this.nextShot = 0;
      return;
    }
  }

  /** A weapon just picked up from the floor (armasTiradas.js) goes in its hand if it was punching. */
  takePicked() {
    const p = partida();
    if (p < 0 || PartidaState.picked[p] === 0) return;
    const w = PartidaState.picked[p] - 1;
    PartidaState.picked[p] = 0;
    if (this.inHand() === FISTS) JugadorState.weapon[this.index] = w;
  }

  /** The weapon it uses now: the one in its hand while it has bullets, else its fists (FISTS). */
  inHand() {
    const k = JugadorState.weapon[this.index];
    return k < WEAPONS.length && ammoOf(k) > 0 ? k : FISTS;
  }

  /** Its weapon toward the floor under the body the pointer is on: a shot, a rocket or a throw, as often as it allows. */
  attack() {
    const now = performance.now();
    if (now < this.nextShot) return false;
    const k = this.inHand();
    const toX = Mouse.x;
    const toY = Mouse.y + CHEST_TO_FEET;
    if (k === FISTS) return this.punch(now, toX, toY);
    const weapon = WEAPONS[k];
    // A gun fires once it is up (its raise played: animacion.js).
    if (!weapon.thrown && !this.fsm.ready()) return false;
    if (!spendAmmo(k)) return false;
    this.nextShot = now + weapon.everyMs;
    if (weapon.thrown) {
      // The throw plays; the grenade or the bottle leaves the hand at its `release` event (onAnimationEvent).
      this.throwing = weapon.thrown === 'granada' ? Granada : Molotov;
      this.throwToX = toX;
      this.throwToY = toY;
      this.throwBy = now + RELEASE_LATEST_MS;
      this.fsm.threw(now);
      return true;
    }
    const dx = toX - this.x;
    const dy = toY - this.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length < 1) return false;
    const ux = dx / length;
    const uy = dy / length;
    // From just past its own collider, so the bullet does not hit the shooter.
    const fromX = this.x + ux * (PERSON_RADIUS + 2);
    const fromY = this.y + uy * (PERSON_RADIUS + 2);
    fire(weapon, fromX, fromY, GUN_HEIGHT, ux, uy, this.index);
    wanted(WANTED_FOR.SHOT);
    scare(this.x, this.y, SCARE.SHOT);
    return true;
  }

  /** A punch toward (toX, toY): whoever is right there is hit (civil.js's punchAt). */
  punch(now, toX, toY) {
    this.nextShot = now + PUNCH_EVERY_MS;
    const dx = toX - this.x;
    const dy = toY - this.y;
    const length = Math.sqrt(dx * dx + dy * dy) || 1;
    this.fsm.punched(now);
    if (punchAt(this.index, this.x, this.y, dx / length, dy / length, TUNE.playerPunch, true) >= 0) wanted(WANTED_FOR.SHOT);
    return false;
  }

  /** The throw's `release`: the grenade or the bottle leaves its hand. */
  onAnimationEvent(name) {
    if (name === 'release' && this.throwing) this.letGo();
  }

  letGo() {
    throwAt(this.throwing, this.x, this.y, this.throwToX, this.throwToY);
    this.throwing = null;
  }

  /**
   * Dead: it falls (its death plays once) and slides to a stop. RESPAWN_MS later this life's things are lost (the weapons,
   * the bullets, the allies: the money stays, busqueda.js's startOver) and the shop opens (tienda.js, on the main
   * thread). Once it closes, its body stays on the floor and the player starts over at home, healthy and wanted by nobody,
   * with what it bought and the squad it hired (aliados.js).
   */
  dead(deltaMs) {
    const index = this.index;
    if (this.deadMs < 0) {
      this.deadMs = 0;
      this.personaState.person = 0;
      LpcAnimComponent.resume(index);
      LpcAnimComponent.play(index, PLAYER_DEATH, false);
    }
    this.addAcceleration(-RigidBody.vx[index] * 4, -RigidBody.vy[index] * 4);
    const before = this.deadMs;
    this.deadMs += deltaMs;
    if (this.deadMs < RESPAWN_MS) return;
    const p = partida();
    if (p < 0) return;
    if (before < RESPAWN_MS) {
      startOver();
      keepSquad();
      PartidaState.shop[p] = 1;
      return;
    }
    if (PartidaState.shop[p] === 1) return;
    // Its body, lying on its back, back from where it faced.
    const side = LpcAnimComponent.directionName(index);
    const fallX = side === 'left' ? 1 : side === 'right' ? -1 : 0;
    const fallY = side === 'up' ? 1 : side === 'down' ? -1 : 0;
    stampLyingBody(PLAYER_CHARACTER, true, this.x, this.y, fallX, fallY || (fallX ? 0 : -1), PLAYER_SCALE);
    // The best weapon it bought in hand (the last of WEAPONS with bullets), else the fists.
    let weapon = FISTS;
    for (let k = 0; k < WEAPONS.length; k++) if (hasWeapon(k) && ammoOf(k) > 0 && !WEAPONS[k].thrown) weapon = k;
    this.despawn();
    // A new life: no stars, whatever happened while the player lay dead or shopped.
    setStars(0);
    PartidaState.unseenMs[p] = 0;
    Jugador.spawn({ x: PartidaState.homeX[p], y: PartidaState.homeY[p], weapon });
    spawnSquad(PartidaState.homeX[p], PartidaState.homeY[p]);
  }

  /**
   * Its pose (animacion.js's state machine): with a gun it stands, walks and runs with it, aims and shoots it; with
   * empty hands (a grenade, a molotov) it stands, walks, runs and throws. Aiming, it faces the pointer (the floor is
   * drawn SYN tall: a screen px down is 1 / SYN on the floor); otherwise where it goes.
   */
  animate(aiming) {
    const index = this.index;
    const vx = RigidBody.vx[index];
    const vy = RigidBody.vy[index];
    const speed = Math.sqrt(vx * vx + vy * vy);
    const moving = speed > 4;
    const running = speed > TUNE.playerWalk * 1.3;
    const k = this.inHand();
    const weapon = k === FISTS ? FIST_POSES : WEAPONS[k];
    if (aiming) LpcAnimComponent.setFacing(index, Math.atan2((Mouse.y + CHEST_TO_FEET - this.y) / META.SYN, Mouse.x - this.x));
    else if (moving) LpcAnimComponent.setFacing(index, Math.atan2(vy / META.SYN, vx));
    _doing.moving = moving;
    _doing.running = running;
    _doing.aiming = aiming && !weapon.thrown;
    _doing.firing = this.fired && !weapon.thrown;
    const pose = this.fsm.next(index, performance.now(), weapon.anim, _doing);
    // Running twice as fast as before (facu, 2026-12-17), its legs keep up.
    LpcAnimComponent.setPlaybackRate(index, pose === POSE.RUN ? Math.min(2.4, speed / 121) : 1);
  }

  /** E beside a car: the player is in it (an AutoJugador at its pose), and this person is gone. */
  getIn() {
    const car = nearestCar(this.x, this.y);
    if (car < 0) return false;
    if (!takeCar(car, Camera.targetZoom, JugadorState.weapon[this.index])) return false;
    this.despawn();
    return true;
  }
}

/**
 * The car at `car` becomes the player's. An AutoJugador already is (one the player left): it is taken again. Any other
 * (AutoIA, AutoEstacionado: their lights and beacons go with them) is despawned and an AutoJugador of its model spawned
 * at its pose, with its speed. Returns whether the player is in a car now.
 */
export function takeCar(car, footZoom, weapon = 0) {
  if (GameObject.is(car, AutoJugador)) {
    AutoState.drives[car] = 1;
    ConduccionState.footZoom[car] = footZoom;
    ConduccionState.weapon[car] = weapon;
    RigidBody.sleeping[car] = 0;
    Camera.followEntity(car, CAR_FOLLOW_SMOOTH, CAR_LOOK_AHEAD_S);
    return true;
  }
  const sheet = SpriteRenderer.getSpritesheetName(car);
  if (!sheet) return false;
  const x = Transform.x[car];
  const y = Transform.y[car];
  const rotation = Math.atan2(Transform.rotS[car], Transform.rotC[car]);
  const vx = RigidBody.vx[car];
  const vy = RigidBody.vy[car];
  const health = healthOf(DanoState.health, car);
  if (!GameObject.is(car, Auto) || !GameObject.despawn(car)) return false;
  const taken = AutoJugador.spawn({ x, y, rotation, sheet, vx, vy, footZoom, weapon, health });
  return !!taken;
}

/** Car Scene's handling (its force, grip and steering) on car `index`. */
export function handleLikeCarScene(index) {
  AutoState.driveForce[index] = TUNE.carDriveForce;
  AutoState.lateralGrip[index] = CAR_GRIP;
  AutoState.turnTorque[index] = CAR_TURN_TORQUE;
  AutoState.minSteerSpeed[index] = MIN_STEER_SPEED;
  AutoState.minSteerFactor[index] = MIN_STEER_FACTOR;
  AutoState.maxSteerSpeed[index] = MAX_STEER_SPEED;
}

/** Car `index` with nobody driving: the tyres hold and it rolls to a stop. */
export function rollToStop(index, dtRatio) {
  const vx = RigidBody.vx[index];
  const vy = RigidBody.vy[index];
  if (vx * vx + vy * vy < 1) return;
  GameObject.getHeadingAxes(index, _heading);
  const sideways = vx * _heading.rightX + vy * _heading.rightY;
  RigidBody.ax[index] -= _heading.rightX * sideways * CAR_GRIP;
  RigidBody.ay[index] -= _heading.rightY * sideways * CAR_GRIP;
  const slow = Math.pow(EMPTY_CAR_SLOW_PER_FRAME, dtRatio || 1);
  RigidBody.vx[index] = vx * slow;
  RigidBody.vy[index] = vy * slow;
}

/**
 * Car `index` driven for a frame: `forward` the throttle (1 ahead, -1 reverse, 0 none), `turn` the wheel (-1 left to 1
 * right), `handbrake` less grip and slowing; the tyres' grip either way. The player's car (AutoJugador) and the police's
 * (policia.js's Patrullero) drive with it.
 */
export function driveCar(index, forward, turn, handbrake, dtRatio) {
  GameObject.getHeadingAxes(index, _heading);
  const vx = RigidBody.vx[index];
  const vy = RigidBody.vy[index];
  const sideways = vx * _heading.rightX + vy * _heading.rightY;
  const grip = AutoState.lateralGrip[index] * (handbrake ? HANDBRAKE_GRIP_SHARE : 1);
  RigidBody.ax[index] -= _heading.rightX * sideways * grip;
  RigidBody.ay[index] -= _heading.rightY * sideways * grip;
  if (handbrake) {
    const slow = Math.pow(HANDBRAKE_SLOW_PER_FRAME, dtRatio || 1);
    RigidBody.vx[index] = vx * slow;
    RigidBody.vy[index] = vy * slow;
  }
  if (forward) {
    // No more push past its top speed (backing up, past a share of it).
    const speedAlong = vx * _heading.frontX + vy * _heading.frontY;
    const top = forward > 0 ? TUNE.carTopSpeed : TUNE.carTopSpeed * REVERSE_SHARE;
    const room = Math.max(0, Math.min(1, (top - speedAlong * Math.sign(forward)) / (top * 0.15)));
    const push = AutoState.driveForce[index] * forward * room;
    RigidBody.ax[index] += _heading.frontX * push;
    RigidBody.ay[index] += _heading.frontY * push;
  }
  if (turn) {
    const speedAlong = vx * _heading.frontX + vy * _heading.frontY;
    const speed = Math.abs(speedAlong);
    if (speed >= AutoState.minSteerSpeed[index]) {
      const least = AutoState.minSteerFactor[index];
      const steering = least + (1 - least) * Math.min(speed / AutoState.maxSteerSpeed[index], 1);
      RigidBody.angularAccel[index] += turn * AutoState.turnTorque[index] * steering * (speedAlong >= 0 ? 1 : -1);
    }
  }
  if (forward || turn) RigidBody.sleeping[index] = 0;
}

/**
 * The player's car: the barrio's car (its sheet, its body, its headlights, a police car's beacon) driven by the keyboard.
 * W and S (or the arrows) throttle and reverse, A and D steer, Space the hand brake. AutoState.drives is 1 while the
 * player is in it.
 */
export class AutoJugador extends Auto {
  static components = [...Auto.components, ConduccionState, DanoState];

  /** A bullet in a car the player left: sparks and glass, as any car's. */
  static onGotShot(i, damage, hitX, hitY, ownerId) {
    hitCar(hitX, hitY, ownerId);
    damageCar(i, BULLET_DAMAGE, fromPlayer(ownerId));
  }

  onSpawned(config = {}) {
    super.onSpawned({ ...config, drives: 1 });
    handleLikeCarScene(this.index);
    // Driven from the first frame; its neighbours are not read (the driver is the player).
    this.collider.visualRange = 0;
    this.conduccionState.footZoom = config.footZoom || 2;
    this.conduccionState.weapon = config.weapon || 0;
    DanoState.health[this.index] = (config.health ?? 1) * WHOLE;
    DanoState.burning[this.index] = 0;
    DanoState.byPlayer[this.index] = 0;
    if (config.vx || config.vy) {
      this.rigidBody.vx = config.vx || 0;
      this.rigidBody.vy = config.vy || 0;
    }
    // The camera follows the car the player got in, as Car Scene's: once; tick only moves the zoom (zoomWithSpeed).
    Camera.followEntity(this.index, CAR_FOLLOW_SMOOTH, CAR_LOOK_AHEAD_S);
  }

  tick(dtRatio, deltaTime) {
    super.tick();
    const index = this.index;
    if (!Transform.active[index]) return;
    // About to blow up: the player jumps out first.
    if (AutoState.drives[index] === 1 && healthOf(DanoState.health, index) < 0.02) this.getOut();
    if (carDamageTick(index, deltaTime || 16)) return;
    if (AutoState.drives[index] !== 1) {
      this.roll(dtRatio);
      return;
    }
    setPlayer(index);
    if (Keyboard.isPressed('e') && this.getOut()) return;
    this.drive(dtRatio);
    this.zoomWithSpeed();
  }

  /** Car Scene's camera: it zooms out as the car goes faster, to half the zoom on foot (the follow eases toward it). */
  zoomWithSpeed() {
    const index = this.index;
    const speedShare = Math.min(1, RigidBody.speed[index] / SPEED_FOR_MAX_ZOOM_OUT);
    Camera.targetZoom = ConduccionState.footZoom[index] * (1 - speedShare * (1 - ZOOM_OUT_AT_SPEED));
  }

  onCollisionEnter(other) {
    this.runOver(other, true);
    this.crash(other);
  }

  /** A crash into anything but a person hurts this car, and the other one if it is a car, by how fast they met. */
  crash(other) {
    if (PersonaState.person[other] === 1) return;
    const index = this.index;
    const dvx = RigidBody.vx[other] - RigidBody.vx[index];
    const dvy = RigidBody.vy[other] - RigidBody.vy[index];
    const speed = Math.sqrt(dvx * dvx + dvy * dvy);
    crashSparks(index, other, speed, AutoState.halfLength[index]);
    const damage = crashDamage(speed);
    if (damage <= 0) return;
    const byPlayer = AutoState.drives[index] === 1;
    damageCar(index, damage, byPlayer);
    // A parked car hears no collisions: it is hurt from here. A driving one hurts itself (AutoIAJuego).
    if (AutoState.car[other] === 1 && !GameObject.is(other, AutoIA) && !GameObject.is(other, AutoJugador)) damageCar(other, damage, byPlayer);
  }

  onCollisionStay(other) {
    this.runOver(other, false);
  }

  /**
   * A person under the car: dead when the car goes RUN_OVER_SPEED or faster (its blood thrown the way the car goes), else
   * pushed on first contact with a share of the car's velocity (Car Scene's run-over, without its health).
   */
  runOver(other, firstContact) {
    if (!GameObject.is(other, Civil) || PersonaState.person[other] !== 1) return;
    const index = this.index;
    const vx = RigidBody.vx[index];
    const vy = RigidBody.vy[index];
    // The player's allies are pushed, never run over.
    if (vx * vx + vy * vy >= RUN_OVER_SPEED * RUN_OVER_SPEED && BandoState.ally[other] !== 1) {
      killCivil(other, vx, vy, DEATH.PUSHED);
    } else if (firstContact) {
      RigidBody.vx[other] += vx * PUSH_SHARE;
      RigidBody.vy[other] += vy * PUSH_SHARE;
    }
  }

  /** The keyboard's throttle and steering, the tyres' grip (less with the hand brake), as AutoIA drives. */
  drive(dtRatio) {
    const index = this.index;
    let forward = 0;
    let turn = 0;
    readAllyKeys(Keyboard);
    if (Keyboard.isPressed('m')) addMoney(DEBUG_MONEY);
    // Car Scene's controls: W or up throttle, S or down reverse at the same force, A/D or the arrows steer.
    const ahead = Keyboard.isDown('w') || Keyboard.isDown('arrowup');
    const back = Keyboard.isDown('s') || Keyboard.isDown('arrowdown');
    if (ahead && !back) forward = 1;
    else if (back && !ahead) forward = -1;
    if (Keyboard.isDown('a') || Keyboard.isDown('arrowleft')) turn -= 1;
    if (Keyboard.isDown('d') || Keyboard.isDown('arrowright')) turn += 1;
    driveCar(index, forward, turn, Keyboard.isDown(' '), dtRatio);
  }

  /** Nobody in it: the tyres hold and it rolls to a stop. */
  roll(dtRatio) {
    rollToStop(this.index, dtRatio);
  }

  /** E: the player gets out by the driver's door (the left of its heading), or the other one if that side is blocked. */
  getOut() {
    const index = this.index;
    GameObject.getHeadingAxes(index, _heading);
    const side = AutoState.halfWidth[index] + DOOR_GAP;
    // The left of the heading is minus its right.
    const x = this.x - _heading.rightX * side;
    const y = this.y - _heading.rightY * side;
    if (!Jugador.spawn({ x, y, weapon: ConduccionState.weapon[index] })) return false;
    AutoState.drives[index] = 0;
    Camera.targetZoom = ConduccionState.footZoom[index];
    return true;
  }
}

setPlayerClass(Jugador);

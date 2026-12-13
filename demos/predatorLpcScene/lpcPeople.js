// lpcPeople.js – Predator LPC's people: civilians who stroll and run from the police, and police who hunt and shoot them.
//
// They are .lpc characters (LpcAnimComponent), so a body that falls casts the short shadow its lying frames give
// (the frames' tilt), and a dead body stays an entity on the floor: it keeps its shadow under the sun and the lamps.
// Predator's own people are sprites (whole frames, no floor row), so this scene has its own, smaller and simpler.
//
// How they move, so that a crowd does not shake:
// - Each looks where it means to go (its stroll point, its flight, its target), never where the crowd pushes it.
// - A tick asks the body for part of the way to the speed it wants, so the collisions' pushes are kept.
// - People keep a little room between them; one held back by a wall, a tree or a pile turns aside.
// - A civilian who saw police runs on a moment after losing sight of them, then walks on away from them.
// - A dead body is no obstacle: the living walk over it and bullets fly through it.
//
// Everything is static and by entity index, as Predator's people are: no instance is made for them.

import WEED from '/src/index.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { DEATH_BLOOD, MUZZLE_FLASH, PISTOL_BULLET, WOUND_BLOOD } from '../predatorScene/effectPresets.js';

const {
  GameObject, Component, RigidBody, Collider, LpcAnimComponent, ShadowCaster, Transform, Grid, Time,
  ParticleEmitter, BulletPool, Flash, SoundManager, rng,
} = WEED;

// ---------------------------------------------------------------------------------------------------------------------
// The characters and their actions
// ---------------------------------------------------------------------------------------------------------------------

const two = (k) => String(k).padStart(2, '0');
/** demos/img/lpc's civilians: 22 men and 21 women. */
const CIVILIAN_CHARACTERS = [
  ...Array.from({ length: 22 }, (_, k) => `m${two(k + 1)}`),
  ...Array.from({ length: 21 }, (_, k) => `w${two(k + 1)}`),
];
const POLICE_CHARACTERS = ['police-man', 'police-woman', 'police-classic-man', 'police-classic-woman'];

/** The three deaths a shot can give; each ends lying on the floor. */
const DEATHS = ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
/** Every action the people play: the rest of the files' actions take no room in the atlas. */
const ACTIONS_PLAYED = ['idle', 'walk', 'panic_run', 'pistol_walk', 'pistol_aim', 'pistol_shoot', 'hit_front', ...DEATHS];

/**
 * The scene's LpcCharacters: the first `civilianCount` of the 43 civilians (each a character of its own in the atlas)
 * and the four police.
 */
export function lpcCharacterAssets(civilianCount) {
  const excludedActions = allActionsBut(ACTIONS_PLAYED);
  const names = [...CIVILIAN_CHARACTERS.slice(0, civilianCount), ...POLICE_CHARACTERS];
  return Object.fromEntries(names.map((name) => [name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions }]));
}

/** A random civilian character among the first `count` (the ones the scene loaded). */
export function randomCivilianCharacter(count) {
  return CIVILIAN_CHARACTERS[Math.floor(rng() * Math.min(count, CIVILIAN_CHARACTERS.length))];
}

/** A random police character. */
export function randomPoliceCharacter() {
  return POLICE_CHARACTERS[Math.floor(rng() * POLICE_CHARACTERS.length)];
}

// ---------------------------------------------------------------------------------------------------------------------
// Each person's state
// ---------------------------------------------------------------------------------------------------------------------

/** What each person plays now (an index in ACTION_NAMES), so a tick asks for a new action only when it changes. */
const ACTION_NAMES = ['idle', 'walk', 'panic_run', 'pistol_walk', 'pistol_aim', 'pistol_shoot', 'hit_front', ...DEATHS];
const ACTION = Object.fromEntries(ACTION_NAMES.map((name, k) => [name, k]));

export class LpcPersonState extends Component {
  static ARRAY_SCHEMA = {
    health: Float32Array,
    dead: Uint8Array,
    action: Uint8Array,
    // Where a person strolls to (NaN once it got there: it stands), and until when (Time.simNowMs) before it picks
    // another place.
    strollX: Float32Array,
    strollY: Float32Array,
    strollUntilMs: Float32Array,
    // A civilian's flight: the way it runs (a unit vector), until when, and the side it turned to when something held
    // it back (-1, 0 for none, 1).
    fleeX: Float32Array,
    fleeY: Float32Array,
    fleeUntilMs: Float32Array,
    dodgeSide: Float32Array,
    // How many of its ticks in a row its body went much slower than it asked (a wall, a tree, a pile).
    heldBackTicks: Uint8Array,
    // A police officer's civilian (an entity index, -1 for none), and its last shot on the scene's clock.
    target: Int32Array,
    lastShotMs: Float32Array,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// How people move
// ---------------------------------------------------------------------------------------------------------------------

/** People keep this much room between their centres (px; their bodies touch at 14): closer, they step apart. */
const PERSONAL_SPACE = 22;
/** How fast two people who touch step apart (px/s); slower the more room they have. */
const STEP_APART_SPEED = 40;
/**
 * The share of the way to the velocity it wants that a tick asks of the body. Not all of it: the rest is what the
 * collisions gave the body, so a crowd pushing on a wall is not shoved back in every tick (the shaking).
 */
const STEERING = 0.5;
/** A body that goes slower than this share of the speed asked of it is held back (a wall, a tree, a pile)... */
const HELD_BACK_SHARE = 0.3;
/** ...and held back for this many of its ticks in a row (about half a second at a tick every two frames), it turns aside. */
const HELD_BACK_TICKS = 15;
/** A stroll point nearer than this (px) is reached: the person stands there until it is time to pick another. */
const ARRIVED_DISTANCE = 8;

/** The step apart from the people too close, summed by stepApartFrom for the person a tick is on (px/s). */
const STEP_APART = new Float64Array(2);

/** Person i plays `action` (looping as its file says, or once when `loop` is false), unless it plays it already. */
function playAction(i, action, loop) {
  const id = ACTION[action];
  if (LpcPersonState.action[i] === id) return;
  LpcPersonState.action[i] = id;
  LpcAnimComponent.play(i, action, loop);
}

/** Whether `other` is a living person of this scene, other than i (the ones to keep room from). */
function isLivingPerson(i, other, civilianType, policeType) {
  const type = Transform.entityType[other];
  return other !== i && (type === civilianType || type === policeType) && LpcPersonState.dead[other] === 0;
}

/** Person i steps away from `other` when it stands closer than PERSONAL_SPACE: added into STEP_APART. */
function stepApartFrom(i, other) {
  const dx = Transform.x[i] - Transform.x[other];
  const dy = Transform.y[i] - Transform.y[other];
  const distanceSq = dx * dx + dy * dy;
  if (distanceSq >= PERSONAL_SPACE * PERSONAL_SPACE || distanceSq === 0) return;
  const distance = Math.sqrt(distanceSq);
  const speedPerPx = ((1 - distance / PERSONAL_SPACE) * STEP_APART_SPEED) / distance;
  STEP_APART[0] += dx * speedPerPx;
  STEP_APART[1] += dy * speedPerPx;
}

/** Person i's body heads for the velocity (vx, vy) px/s, STEERING of the way each tick. */
function steer(i, vx, vy) {
  const bodyVx = RigidBody.vx[i];
  const bodyVy = RigidBody.vy[i];
  RigidBody.setVelocity(i, bodyVx + (vx - bodyVx) * STEERING, bodyVy + (vy - bodyVy) * STEERING);
}

/**
 * Person i looks along (dx, dy): where it means to go, not where it is pushed. An .lpc character has four directions,
 * and one that took them from its body's velocity flipped between them every frame in a pile. (0, 0) changes nothing.
 */
function face(i, dx, dy) {
  if (dx !== 0 || dy !== 0) LpcAnimComponent.setFacing(i, Math.atan2(dy, dx));
}

/** Whether person i, asking for `speed` px/s, has been held back for HELD_BACK_TICKS ticks in a row (the count restarts then). */
function heldBack(i, speed) {
  const vx = RigidBody.vx[i];
  const vy = RigidBody.vy[i];
  const slowest = speed * HELD_BACK_SHARE;
  if (vx * vx + vy * vy >= slowest * slowest) {
    LpcPersonState.heldBackTicks[i] = 0;
    return false;
  }
  const ticks = LpcPersonState.heldBackTicks[i] + 1;
  LpcPersonState.heldBackTicks[i] = ticks < HELD_BACK_TICKS ? ticks : 0;
  return ticks >= HELD_BACK_TICKS;
}

/** A new place for person i to stroll to, within `radius` px of where it stands, for 3 to 9 seconds. */
function pickStroll(i, radius) {
  LpcPersonState.strollX[i] = Transform.x[i] + (rng() * 2 - 1) * radius;
  LpcPersonState.strollY[i] = Transform.y[i] + (rng() * 2 - 1) * radius;
  LpcPersonState.strollUntilMs[i] = Time.simNowMs + 3000 + rng() * 6000;
}

/** After a flight: a place 150 to 300 px further along (dirX, dirY), so the civilian walks on away and not back. */
function pickStrollAlong(i, dirX, dirY) {
  const ahead = 150 + rng() * 150;
  LpcPersonState.strollX[i] = Transform.x[i] + dirX * ahead;
  LpcPersonState.strollY[i] = Transform.y[i] + dirY * ahead;
  LpcPersonState.strollUntilMs[i] = Time.simNowMs + 3000 + rng() * 6000;
}

/**
 * Person i strolls to its stroll point at `speed` px/s playing `walkAction`, then stands there (idle) until its time is
 * up, even if the crowd moves it a little; held back on the way, it picks another point. STEP_APART goes with it.
 */
function stroll(i, speed, walkAction) {
  if (Time.simNowMs > LpcPersonState.strollUntilMs[i]) pickStroll(i, 300);
  const dx = LpcPersonState.strollX[i] - Transform.x[i];
  const dy = LpcPersonState.strollY[i] - Transform.y[i];
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (!(distance >= ARRIVED_DISTANCE)) {
    LpcPersonState.strollX[i] = Number.NaN; // got there (or got there before): it stands
    LpcPersonState.heldBackTicks[i] = 0;
    steer(i, STEP_APART[0], STEP_APART[1]);
    playAction(i, 'idle');
    return;
  }
  if (heldBack(i, speed)) pickStroll(i, 300);
  steer(i, (dx / distance) * speed + STEP_APART[0], (dy / distance) * speed + STEP_APART[1]);
  face(i, dx, dy);
  playAction(i, walkAction);
}

/** The setup both kinds share: a small round body at the feet, a short foot for the standing shadow. */
function setUpPerson(i, character, visualRange, footLength) {
  Collider.setRadius(i, 7);
  Collider.visualRange[i] = visualRange;
  RigidBody.setFixedRotation(i, 1); // an .lpc character does not turn: it changes direction
  RigidBody.setLinearDamping(i, 2);
  LpcAnimComponent.setAsset(i, character, 'idle');
  // The standing shadow starts under both feet (N-492): the LPC people's feet are about 3 px long.
  ShadowCaster.setFootLength(i, footLength ?? 3);
  const state = LpcPersonState;
  state.health[i] = 1;
  state.dead[i] = 0;
  state.action[i] = ACTION.idle;
  state.fleeX[i] = 0;
  state.fleeY[i] = 0;
  state.fleeUntilMs[i] = 0;
  state.dodgeSide[i] = 0;
  state.heldBackTicks[i] = 0;
  state.target[i] = -1;
  state.lastShotMs[i] = 0;
  pickStroll(i, 300);
}

// ---------------------------------------------------------------------------------------------------------------------
// Civilians
// ---------------------------------------------------------------------------------------------------------------------

const CIVILIAN_WALK_SPEED = 30;
const CIVILIAN_RUN_SPEED = 120;
/** A civilian runs from police closer than this (px). */
const FLEE_DISTANCE = 220;
/**
 * A civilian runs on this long (ms) after the last tick it saw police: at the edge of its sight it no longer runs off
 * and strolls back in turn.
 */
const FLEE_MEMORY_MS = 1500;
/** A civilian held back while it runs turns this far aside (about 66 degrees): it slides along the wall or the pile. */
const DODGE_COS = 0.4;
const DODGE_SIN = 0.92;

export class LpcCivilian extends GameObject {
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, LpcPersonState];
  static tickInterval = 2;

  /** spawnConfig.character: its .lpc character; spawnConfig.footLength: its feet's length for the shadow. */
  static onSpawned(i, spawnConfig = {}) {
    setUpPerson(i, spawnConfig.character, FLEE_DISTANCE, spawnConfig.footLength);
  }

  /**
   * Each tick, for every civilian: a dead one lies where it fell; a live one runs from the officers in sight (and a
   * moment after), or strolls. Every one keeps a little room from the people around it.
   */
  static tickAll(list, count) {
    const civilianType = LpcCivilian.entityType;
    const policeType = LpcPolice.entityType;
    const state = LpcPersonState;
    const now = Time.simNowMs;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (state.dead[i] === 1) continue;

      // Away from every officer in sight, the nearer ones more: a sum, so it does not turn round when the nearest of
      // two changes. And the room from the people around.
      let awayX = 0;
      let awayY = 0;
      let seen = false;
      STEP_APART[0] = 0;
      STEP_APART[1] = 0;
      const neighbors = Grid.getNeighborCount(i);
      for (let n = 0; n < neighbors; n++) {
        const other = Grid.getNeighbor(i, n);
        if (!isLivingPerson(i, other, civilianType, policeType)) continue;
        stepApartFrom(i, other);
        if (Transform.entityType[other] !== policeType) continue;
        const dx = Transform.x[i] - Transform.x[other];
        const dy = Transform.y[i] - Transform.y[other];
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq >= FLEE_DISTANCE * FLEE_DISTANCE) continue;
        const distance = Math.sqrt(distanceSq) || 1;
        const weight = (1 - distance / FLEE_DISTANCE) / distance;
        awayX += dx * weight;
        awayY += dy * weight;
        seen = true;
      }

      if (seen) {
        if (now >= state.fleeUntilMs[i]) state.dodgeSide[i] = 0; // a new flight
        const length = Math.sqrt(awayX * awayX + awayY * awayY);
        if (length > 0) {
          state.fleeX[i] = awayX / length;
          state.fleeY[i] = awayY / length;
        }
        state.fleeUntilMs[i] = now + FLEE_MEMORY_MS;
      }
      if (now < state.fleeUntilMs[i]) {
        this.run(i);
        continue;
      }
      // The flight is over: it walks on, away from where the police were.
      if (state.action[i] === ACTION.panic_run) pickStrollAlong(i, state.fleeX[i], state.fleeY[i]);
      stroll(i, CIVILIAN_WALK_SPEED, 'walk');
    }
  }

  /** Civilian i runs along its flight; held back, it turns aside (to the other side if it had turned already). */
  static run(i) {
    const state = LpcPersonState;
    if (heldBack(i, CIVILIAN_RUN_SPEED)) state.dodgeSide[i] = state.dodgeSide[i] === 1 ? -1 : 1;
    let dirX = state.fleeX[i];
    let dirY = state.fleeY[i];
    const side = state.dodgeSide[i];
    if (side !== 0) {
      // The flight turned towards its side: (dirX, dirY) and its perpendicular (-dirY, dirX).
      const turnedX = dirX * DODGE_COS - side * dirY * DODGE_SIN;
      const turnedY = dirY * DODGE_COS + side * dirX * DODGE_SIN;
      dirX = turnedX;
      dirY = turnedY;
    }
    steer(i, dirX * CIVILIAN_RUN_SPEED + STEP_APART[0], dirY * CIVILIAN_RUN_SPEED + STEP_APART[1]);
    face(i, dirX, dirY);
    playAction(i, 'panic_run');
  }

  /** A bullet hit civilian i: it bleeds, and the shot that empties its health kills it. */
  static onGotShot(i, damage, hitX, hitY) {
    if (LpcPersonState.dead[i] === 1) return;
    LpcPersonState.health[i] -= damage;
    ParticleEmitter.emitPreset(WOUND_BLOOD, Transform.x[i], Transform.y[i], 30, Math.floor(4 + rng() * 6));
    if (LpcPersonState.health[i] > 0) return;
    this.die(i, hitX, hitY);
  }

  /**
   * Civilian i dies: one of the three deaths, facing the shot, played once to its last frame, where the body lies. The
   * body stays an entity, so its shadow stays with it. It no longer moves (high damping), and it is no obstacle: the
   * living walk over it (they piled up against the dead) and bullets fly through it.
   */
  static die(i, hitX, hitY) {
    LpcPersonState.dead[i] = 1;
    RigidBody.setVelocity(i, 0, 0);
    RigidBody.setLinearDamping(i, 20);
    Collider.setIsTrigger(i, 1);
    face(i, hitX - Transform.x[i], hitY - Transform.y[i]);
    playAction(i, DEATHS[Math.floor(rng() * DEATHS.length)], false);
    SoundManager.play('dolor', Transform.x[i], Transform.y[i]);
    ParticleEmitter.emitPreset(DEATH_BLOOD, Transform.x[i], Transform.y[i], 10, Math.floor(10 + rng() * 5));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Police
// ---------------------------------------------------------------------------------------------------------------------

const POLICE_WALK_SPEED = 45;
/** An officer sees civilians this far (px), and shoots at those closer than SHOOT_DISTANCE. */
const POLICE_SIGHT = 360;
/** An officer keeps its civilian until it is this far (px), a little past its sight, so it does not swap targets back and forth. */
const POLICE_KEEP_DISTANCE = POLICE_SIGHT * 1.2;
const SHOOT_DISTANCE = 200;
const SHOT_COOLDOWN_MS = 700;
const BULLET_SPEED = 2500;
/** The gun's height above the floor and how far in front of the body it is (px). */
const MUZZLE_HEIGHT = 30;
const MUZZLE_DISTANCE = 12;

export class LpcPolice extends GameObject {
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, LpcPersonState];
  static tickInterval = 2;

  /** spawnConfig.character: its .lpc character; spawnConfig.footLength: its feet's length for the shadow. */
  static onSpawned(i, spawnConfig = {}) {
    setUpPerson(i, spawnConfig.character, POLICE_SIGHT, spawnConfig.footLength);
  }

  /**
   * Each tick, for every officer: it keeps its civilian while it lives and stays near, else takes the nearest living one
   * in sight; walks to it, then stands and shoots. None, it strolls. Every one keeps a little room from the people around.
   */
  static tickAll(list, count) {
    const civilianType = LpcCivilian.entityType;
    const policeType = LpcPolice.entityType;
    const state = LpcPersonState;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      let target = state.target[i];
      if (target >= 0) {
        const dx = Transform.x[target] - Transform.x[i];
        const dy = Transform.y[target] - Transform.y[i];
        if (state.dead[target] === 1 || dx * dx + dy * dy > POLICE_KEEP_DISTANCE * POLICE_KEEP_DISTANCE) target = -1;
      }

      let nearest = -1;
      let nearestSq = POLICE_SIGHT * POLICE_SIGHT;
      STEP_APART[0] = 0;
      STEP_APART[1] = 0;
      const neighbors = Grid.getNeighborCount(i);
      for (let n = 0; n < neighbors; n++) {
        const other = Grid.getNeighbor(i, n);
        if (!isLivingPerson(i, other, civilianType, policeType)) continue;
        stepApartFrom(i, other);
        if (target >= 0 || Transform.entityType[other] !== civilianType) continue;
        const dx = Transform.x[other] - Transform.x[i];
        const dy = Transform.y[other] - Transform.y[i];
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq < nearestSq) {
          nearestSq = distanceSq;
          nearest = other;
        }
      }
      if (target < 0) target = nearest;
      state.target[i] = target;

      if (target < 0) {
        stroll(i, POLICE_WALK_SPEED, 'pistol_walk');
        continue;
      }
      const dx = Transform.x[target] - Transform.x[i];
      const dy = Transform.y[target] - Transform.y[i];
      const distance = Math.sqrt(dx * dx + dy * dy) || 1;
      face(i, dx, dy);
      if (distance > SHOOT_DISTANCE) {
        steer(i, (dx / distance) * POLICE_WALK_SPEED + STEP_APART[0], (dy / distance) * POLICE_WALK_SPEED + STEP_APART[1]);
        playAction(i, 'pistol_walk');
        continue;
      }
      steer(i, STEP_APART[0], STEP_APART[1]); // it stands to aim
      if (Time.simNowMs - state.lastShotMs[i] >= SHOT_COOLDOWN_MS) this.shoot(i, dx / distance, dy / distance);
      else if (state.action[i] !== ACTION.pistol_shoot) playAction(i, 'pistol_aim');
    }
  }

  /** Officer i fires along (dirX, dirY): the shot's action, a bullet from the muzzle, its flash and its sound. */
  static shoot(i, dirX, dirY) {
    LpcPersonState.lastShotMs[i] = Time.simNowMs;
    LpcPersonState.action[i] = ACTION.pistol_aim; // so the shot plays again from its first frame
    playAction(i, 'pistol_shoot', false);
    const muzzleX = Transform.x[i] + dirX * MUZZLE_DISTANCE;
    const muzzleY = Transform.y[i] + dirY * MUZZLE_DISTANCE;
    BulletPool.spawnPreset(PISTOL_BULLET, muzzleX, muzzleY, MUZZLE_HEIGHT, dirX * BULLET_SPEED, dirY * BULLET_SPEED, i);
    Flash.spawnPreset(MUZZLE_FLASH, muzzleX, muzzleY, MUZZLE_HEIGHT);
    SoundManager.play('pistola_disparo', muzzleX, muzzleY, MUZZLE_HEIGHT);
  }
}

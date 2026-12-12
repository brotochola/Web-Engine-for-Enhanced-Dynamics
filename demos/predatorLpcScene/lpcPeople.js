// lpcPeople.js – Predator LPC's people: civilians who stroll and run from the police, and police who hunt and shoot them.
//
// They are .lpc characters (LpcAnimComponent), so a body that falls casts the short shadow its lying frames give
// (the frames' tilt), and a dead body stays an entity on the floor: it keeps its shadow under the sun and the lamps.
// Predator's own people are sprites (whole frames, no floor row), so this scene has its own, smaller and simpler.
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
    // Where a person strolls to, and until when (Time.simNowMs) before it picks another place.
    strollX: Float32Array,
    strollY: Float32Array,
    strollUntilMs: Float32Array,
    // A police officer's last shot, on the scene's clock.
    lastShotMs: Float32Array,
  };
}

/** Person i plays `action` (looping as its file says, or once when `loop` is false), unless it plays it already. */
function playAction(i, action, loop) {
  const id = ACTION[action];
  if (LpcPersonState.action[i] === id) return;
  LpcPersonState.action[i] = id;
  LpcAnimComponent.play(i, action, loop);
}

/** Person i's body moves at (vx, vy) px/s. */
function move(i, vx, vy) {
  RigidBody.setVelocity(i, vx, vy);
}

/** A new place for person i to stroll to, within `radius` px of where it stands, for 3 to 9 seconds. */
function pickStroll(i, radius) {
  LpcPersonState.strollX[i] = Transform.x[i] + (rng() * 2 - 1) * radius;
  LpcPersonState.strollY[i] = Transform.y[i] + (rng() * 2 - 1) * radius;
  LpcPersonState.strollUntilMs[i] = Time.simNowMs + 3000 + rng() * 6000;
}

/** Person i strolls (or stands, a third of the time) towards its stroll point at `speed` px/s, playing `walkAction`. */
function stroll(i, speed, walkAction) {
  if (Time.simNowMs > LpcPersonState.strollUntilMs[i]) pickStroll(i, 300);
  const dx = LpcPersonState.strollX[i] - Transform.x[i];
  const dy = LpcPersonState.strollY[i] - Transform.y[i];
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance < 8) {
    move(i, 0, 0);
    playAction(i, 'idle');
    return;
  }
  move(i, (dx / distance) * speed, (dy / distance) * speed);
  playAction(i, walkAction);
}

/** The setup both kinds share: a small round body at the feet, the character facing where it walks, a short foot. */
function setUpPerson(i, character, visualRange, footLength) {
  Collider.setRadius(i, 7);
  Collider.visualRange[i] = visualRange;
  RigidBody.setFixedRotation(i, 1); // an .lpc character does not turn: it changes direction
  RigidBody.setLinearDamping(i, 4);
  LpcAnimComponent.setAsset(i, character, 'idle');
  LpcAnimComponent.setFacingFrom(i, 'velocity');
  // The standing shadow starts under both feet (N-492): the LPC people's feet are about 3 px long.
  ShadowCaster.setFootLength(i, footLength ?? 3);
  LpcPersonState.health[i] = 1;
  LpcPersonState.dead[i] = 0;
  LpcPersonState.action[i] = ACTION.idle;
  LpcPersonState.lastShotMs[i] = 0;
  pickStroll(i, 300);
}

// ---------------------------------------------------------------------------------------------------------------------
// Civilians
// ---------------------------------------------------------------------------------------------------------------------

const CIVILIAN_WALK_SPEED = 30;
const CIVILIAN_RUN_SPEED = 120;
/** A civilian runs from police closer than this (px). */
const FLEE_DISTANCE = 220;

export class LpcCivilian extends GameObject {
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, LpcPersonState];
  static tickInterval = 2;

  /** spawnConfig.character: its .lpc character; spawnConfig.footLength: its feet's length for the shadow. */
  static onSpawned(i, spawnConfig = {}) {
    setUpPerson(i, spawnConfig.character, FLEE_DISTANCE, spawnConfig.footLength);
  }

  /** Each tick, for every civilian: a dead one lies where it fell; a live one runs from the nearest officer, or strolls. */
  static tickAll(list, count) {
    const policeType = LpcPolice.entityType;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (LpcPersonState.dead[i] === 1) continue;

      // The nearest officer in its neighbour list.
      let nearestSq = FLEE_DISTANCE * FLEE_DISTANCE;
      let fromX = 0;
      let fromY = 0;
      let seen = false;
      const neighbors = Grid.getNeighborCount(i);
      for (let n = 0; n < neighbors; n++) {
        const other = Grid.getNeighbor(i, n);
        if (Transform.entityType[other] !== policeType) continue;
        const dx = Transform.x[i] - Transform.x[other];
        const dy = Transform.y[i] - Transform.y[other];
        const dSq = dx * dx + dy * dy;
        if (dSq < nearestSq) {
          nearestSq = dSq;
          fromX = dx;
          fromY = dy;
          seen = true;
        }
      }

      if (!seen) {
        stroll(i, CIVILIAN_WALK_SPEED, 'walk');
        continue;
      }
      const distance = Math.sqrt(nearestSq) || 1;
      move(i, (fromX / distance) * CIVILIAN_RUN_SPEED, (fromY / distance) * CIVILIAN_RUN_SPEED);
      playAction(i, 'panic_run');
    }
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
   * body stays an entity, so its shadow stays with it; it no longer moves (high damping) nor runs.
   */
  static die(i, hitX, hitY) {
    LpcPersonState.dead[i] = 1;
    move(i, 0, 0);
    RigidBody.setLinearDamping(i, 20);
    LpcAnimComponent.setFacingFrom(i, 'manual');
    LpcAnimComponent.setFacing(i, Math.atan2(hitY - Transform.y[i], hitX - Transform.x[i]));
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
const SHOOT_DISTANCE = 200;
const SHOT_COOLDOWN_MS = 700;
const BULLET_SPEED = 1500;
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

  /** Each tick, for every officer: the nearest living civilian in sight is walked to, then shot; none in sight, it strolls. */
  static tickAll(list, count) {
    const civilianType = LpcCivilian.entityType;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      let target = -1;
      let nearestSq = POLICE_SIGHT * POLICE_SIGHT;
      const neighbors = Grid.getNeighborCount(i);
      for (let n = 0; n < neighbors; n++) {
        const other = Grid.getNeighbor(i, n);
        if (Transform.entityType[other] !== civilianType || LpcPersonState.dead[other] === 1) continue;
        const dx = Transform.x[other] - Transform.x[i];
        const dy = Transform.y[other] - Transform.y[i];
        const dSq = dx * dx + dy * dy;
        if (dSq < nearestSq) {
          nearestSq = dSq;
          target = other;
        }
      }

      if (target < 0) {
        LpcAnimComponent.setFacingFrom(i, 'velocity');
        stroll(i, POLICE_WALK_SPEED, 'pistol_walk');
        continue;
      }
      const dx = Transform.x[target] - Transform.x[i];
      const dy = Transform.y[target] - Transform.y[i];
      const distance = Math.sqrt(nearestSq) || 1;
      if (distance > SHOOT_DISTANCE) {
        LpcAnimComponent.setFacingFrom(i, 'velocity');
        move(i, (dx / distance) * POLICE_WALK_SPEED, (dy / distance) * POLICE_WALK_SPEED);
        playAction(i, 'pistol_walk');
        continue;
      }
      move(i, 0, 0);
      LpcAnimComponent.setFacingFrom(i, 'manual');
      LpcAnimComponent.setFacing(i, Math.atan2(dy, dx));
      if (Time.simNowMs - LpcPersonState.lastShotMs[i] >= SHOT_COOLDOWN_MS) this.shoot(i, dx / distance, dy / distance);
      else if (LpcPersonState.action[i] !== ACTION.pistol_shoot) playAction(i, 'pistol_aim');
    }
  }

  /** Officer i fires along (dirX, dirY): the shot's action, a bullet from the muzzle, its flash and its sound. */
  static shoot(i, dirX, dirY) {
    LpcPersonState.lastShotMs[i] = Time.simNowMs;
    LpcPersonState.action[i] = ACTION.pistol_aim; // so the shot plays again from its first frame
    playAction(i, 'pistol_shoot', false);
    const muzzleX = Transform.x[i] + dirX * MUZZLE_DISTANCE;
    const muzzleY = Transform.y[i] + dirY * MUZZLE_DISTANCE;
    BulletPool.spawnPreset(PISTOL_BULLET, muzzleX, muzzleY, -MUZZLE_HEIGHT, dirX * BULLET_SPEED, dirY * BULLET_SPEED, i);
    Flash.spawnPreset(MUZZLE_FLASH, muzzleX, muzzleY, MUZZLE_HEIGHT);
    SoundManager.play('pistola_disparo', muzzleX, muzzleY, MUZZLE_HEIGHT);
  }
}

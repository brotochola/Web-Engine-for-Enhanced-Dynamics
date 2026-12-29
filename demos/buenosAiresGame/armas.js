// The player's weapons, picked with the number keys (0: the fists), those bought in the shop (tienda.js) this life,
// each with its bullets: with none left, the player punches (as with no weapon at all).
//
//   1 pistola    one shot at a time, straight
//   2 AK-47      fast, and it spreads a little
//   3 M16        faster still, straighter
//   4 escopeta   a spray of pellets that do not reach far
//   5 bazooka    a rocket (Cohete) that blows up on the first thing it touches, or at the end of its flight
//   6 granada    thrown (arrojables.js): it bounces and blows up after a fuse
//   7 molotov    thrown: it breaks on the floor and sets it on fire
//   8 lanzallamas  a stream of fire held down (flameStream): whoever it reaches burns, cars get hurt, the floor catches
//
// Each weapon names the LPC actions the player plays with it (`anim`): the .lpc characters have pistol, ak47, m16 and
// shotgun ones, and the bazooka its own; a throw plays `throw` and lets go at its `release` event (jugador.js).

import { PersonaState } from '../buenosAiresScene/town.js';
import { MUZZLE_FLASH } from './effects.js';
import { explosion } from './explosion.js';
import { BandoState, LAYER, byPlayerSide, playerIndex } from './busqueda.js';
import { AutoState } from '../buenosAiresScene/town.js';
import { ignite } from './quemados.js';
import { floorFire } from './flamas.js';
import { damageCar } from './vidaAuto.js';
import { byPolice } from './civil.js';

const {
  GameObject, Component, RigidBody, Collider, CollisionListener, SpriteRenderer, Transform, BulletPool, Flash, Grid, ParticleEmitter, rng,
} = WEED;

/**
 * The layers a bullet hits, by its shooter's: the player's and the allies' fly through their own side, the police's through the
 * whole town, an armed neighbour's through nobody.
 */
const HITS = [];
HITS[LAYER.TOWN] = [LAYER.THINGS, LAYER.TOWN, LAYER.POLICE, LAYER.PLAYER];
HITS[LAYER.POLICE] = [LAYER.THINGS, LAYER.PLAYER];
HITS[LAYER.PLAYER] = [LAYER.THINGS, LAYER.TOWN, LAYER.POLICE];
/** A gun's bullet: a preset for each side, by the shooter's layer. */
const bulletOf = (look) => HITS.map((hits) => BulletPool.define({ ...look, hits }));
/** A pistol's, an AK-47's or an M16's: it flies 0.9 s (about 1 300 px). */
const RIFLE_BULLET = bulletOf({ damage: 1, lifespan: 900, speedFactor: { min: 0.95, max: 1.05 } });
/** A shotgun's pellet: it flies 0.3 s (about 400 px). */
const PELLET = bulletOf({ damage: 1, lifespan: 300, speedFactor: { min: 0.8, max: 1.1 } });

/**
 * The weapons in their keys' order (key 1 is the first). In the shop (tienda.js, facu's prices of 2026-12-17, halved the same night: "todo más barato"): `price`
 * the weapon (it comes with one `pack`), `bullet$` each bullet, sold `pack` at a time. A grenade or a bottle is its own
 * bullet: buying one gives the weapon. An ally (aliados.js) carries one of the first ALLY_WEAPONS and shoots it from
 * `reach` px.
 */
export const WEAPONS = [
  { name: 'pistola', anim: 'pistol', everyMs: 320, pellets: 1, spread: 0.015, speed: 1400, bullet: RIFLE_BULLET, price: 50, bullet$: 1, pack: 12, reach: 260 },
  { name: 'AK-47', anim: 'ak47', everyMs: 100, pellets: 1, spread: 0.07, speed: 1500, bullet: RIFLE_BULLET, price: 300, bullet$: 1, pack: 30, reach: 300 },
  { name: 'M16', anim: 'm16', everyMs: 80, pellets: 1, spread: 0.035, speed: 1600, bullet: RIFLE_BULLET, price: 350, bullet$: 1, pack: 30, reach: 320 },
  { name: 'escopeta', anim: 'shotgun', everyMs: 750, pellets: 9, spread: 0.3, speed: 1300, bullet: PELLET, price: 150, bullet$: 2, pack: 8, reach: 150 },
  { name: 'bazooka', anim: 'bazooka', everyMs: 1100, rocket: true, price: 750, bullet$: 30, pack: 1, reach: 320 },
  { name: 'granada', anim: '', everyMs: 700, thrown: 'granada', price: 0, bullet$: 20, pack: 1 },
  { name: 'molotov', anim: '', everyMs: 700, thrown: 'molotov', price: 0, bullet$: 15, pack: 1 },
  // Held as the shotgun (the LPC characters have no flamethrower of their own); a bullet is a puff of fuel.
  { name: 'lanzallamas', anim: 'shotgun', everyMs: 60, flame: true, price: 600, bullet$: 1, pack: 100, reach: 120 },
];
/** No weapon (or none with bullets): the fists (JugadorState.weapon, an ally's weapon). Key 0. */
export const FISTS = WEAPONS.length;
/** The weapons an ally may carry: WEAPONS 0 to 4 (no grenade or bottle). */
export const ALLY_WEAPONS = 5;
/**
 * An ally, bare-handed; armed, half its weapon's and first pack's prices more (facu, 2026-12-17: allies at a quarter of
 * the first prices, 250 + the weapon's full price).
 */
export const ALLY_PRICE = 60;
/** The most allies at once (facu, 2026-12-17). */
export const MAX_ALLIES = 999;

/**
 * Fire `weapon` from (fromX, fromY), `height` px over the floor, along the unit vector (ux, uy): its bullets, or its
 * rocket. `owner` is the shooter (its own bullets do not hit it).
 */
export function fire(weapon, fromX, fromY, height, ux, uy, owner) {
  if (weapon.flame) {
    flameStream(fromX, fromY, height, ux, uy, owner);
    return;
  }
  if (weapon.rocket) {
    Cohete.spawn({ x: fromX + ux * 6, y: fromY + uy * 6, ux, uy, height, owner });
    Flash.spawnPreset(MUZZLE_FLASH, fromX + ux * 6, fromY + uy * 6, height);
    ParticleEmitter.emitPreset(BACKBLAST, fromX - ux * 8, fromY - uy * 8, height, 10, -ux, -uy);
    return;
  }
  const angle = Math.atan2(uy, ux);
  const bullet = weapon.bullet[Collider.collisionLayer[owner]];
  for (let k = 0; k < weapon.pellets; k++) {
    const a = angle + (rng() * 2 - 1) * weapon.spread;
    const vx = Math.cos(a) * weapon.speed;
    const vy = Math.sin(a) * weapon.speed;
    BulletPool.spawnPreset(bullet, fromX, fromY, height, vx, vy, owner);
  }
  Flash.spawnPreset(MUZZLE_FLASH, fromX + ux * 6, fromY + uy * 6, height);
}

// ---- the flamethrower (facu, 2026-12-18) ----

/** The blasts' additive fire layer (flamas.js GLOW_LAYER; a literal here: flamas.js is not loaded yet when this runs). */
const GLOW_LAYER = 'blastFire';

/**
 * Its jet (facu, 2026-12-18: a better flamethrower, its fire lighting round it): a white-hot core, orange tongues that
 * widen and redden, dark smoke where it ends, all of the fire additive; one particle a puff lights the floor.
 */
const FLAME_CORE = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW_LAYER,
  spread: 0.07,
  speed: { min: 260, max: 340 },
  vz: { min: 0, max: 8 },
  lifespan: { min: 160, max: 280 },
  rotation: { min: 0, max: Math.PI * 2 },
  scale: { from: { min: 0.025, max: 0.04 }, to: { min: 0.1, max: 0.15 } },
  tint: { from: 0xfff6d0, to: 0xffa030 },
  alpha: { from: 1, to: 0 },
});
const FLAME_JET = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW_LAYER,
  spread: 0.17,
  speed: { min: 200, max: 310 },
  vz: { min: 0, max: 18 },
  gravity: -40,
  rotation: { min: 0, max: Math.PI * 2 },
  lifespan: { min: 280, max: 460 },
  scale: { from: { min: 0.05, max: 0.08 }, to: { min: 0.24, max: 0.36 } },
  tint: { from: 0xffc050, to: 0xa01800 },
  alpha: { from: 0.85, to: 0 },
});
const FLAME_JET_LIGHT = ParticleEmitter.define({
  texture: 'smoke',
  layer: GLOW_LAYER,
  spread: 0.12,
  speed: { min: 180, max: 280 },
  lifespan: { min: 260, max: 400 },
  scale: { from: 0.06, to: 0.2 },
  tint: { from: 0xffd070, to: 0xff4010 },
  alpha: { from: 0.7, to: 0 },
  lightRadius: { min: 80, max: 130 },
});
const FLAME_JET_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  spread: 0.22,
  speed: { min: 150, max: 220 },
  vz: { min: 10, max: 30 },
  gravity: -25,
  rotation: { min: 0, max: Math.PI * 2 },
  lifespan: { min: 600, max: 1000 },
  scale: { from: { min: 0.1, max: 0.14 }, to: { min: 0.4, max: 0.6 } },
  tint: { min: 0x1a1a1a, max: 0x3a3a3a },
  alpha: { from: 0.3, to: 0 },
});
/** How far it reaches (px), how wide its cone opens (radians either way) past a body's width, what it does to a car a puff. */
const FLAME_REACH = 120;
const FLAME_CONE = 0.28;
const FLAME_BODY_PX = 10;
const FLAME_CAR_DAMAGE = 0.012;
/** A puff now and then leaves a fire on the floor where the stream ends: this share of them, this long (ms). */
const FLAME_FLOOR_SHARE = 0.18;
const FLAME_FLOOR_MS = 2600;
const FLAME_NEAR = new Int32Array(256);

/**
 * A puff of the flamethrower from (fromX, fromY) along (ux, uy): its flames, and whoever is in its cone up to FLAME_REACH
 * catches fire (quemados.js's ignite), cars get hurt; nobody on the shooter's own side (as bullets and blasts).
 */
export function flameStream(fromX, fromY, height, ux, uy, owner) {
  const mouthX = fromX + ux * 4;
  const mouthY = fromY + uy * 4;
  ParticleEmitter.emitPreset(FLAME_CORE, mouthX, mouthY, height, 4, ux, uy);
  ParticleEmitter.emitPreset(FLAME_JET, mouthX, mouthY, height, 4, ux, uy);
  ParticleEmitter.emitPreset(FLAME_JET_LIGHT, mouthX, mouthY, height, 1, ux, uy);
  if (rng() < 0.5) ParticleEmitter.emitPreset(FLAME_JET_SMOKE, mouthX + ux * 40, mouthY + uy * 40, height + 6, 1, ux, uy);
  const half = FLAME_REACH * 0.5;
  const count = Math.min(FLAME_NEAR.length, Grid.overlapCircle(fromX + ux * half, fromY + uy * half, half + FLAME_BODY_PX, FLAME_NEAR));
  const ours = byPlayerSide(owner);
  const police = byPolice(owner);
  const byPlayer = ours;
  const player = playerIndex();
  for (let k = 0; k < count; k++) {
    const t = FLAME_NEAR[k];
    if (t === owner || Transform.active[t] !== 1) continue;
    const dx = Transform.x[t] - fromX;
    const dy = Transform.y[t] - fromY;
    const along = dx * ux + dy * uy;
    if (along < -FLAME_BODY_PX || along > FLAME_REACH) continue;
    if (Math.abs(dx * uy - dy * ux) > FLAME_BODY_PX + Math.max(0, along) * FLAME_CONE) continue;
    if (AutoState.car[t] === 1) {
      if (t !== player) damageCar(t, FLAME_CAR_DAMAGE, byPlayer);
      continue;
    }
    if (PersonaState.person[t] !== 1 || t === player) continue;
    if (BandoState.ally[t] === 1 ? ours : police) continue;
    ignite(t, byPlayer);
  }
  if (rng() < FLAME_FLOOR_SHARE) floorFire(fromX + ux * FLAME_REACH * 0.8, fromY + uy * FLAME_REACH * 0.8, 10, 1, FLAME_FLOOR_MS);
}

// ---- the bazooka's rocket ----

/** The smoke a rocket leaves behind it. */
const ROCKET_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  spread: 0.5,
  speed: { min: 5, max: 25 },
  vz: { min: 2, max: 14 },
  gravity: 0,
  lifespan: { min: 600, max: 1200 },
  scale: { from: { min: 0.08, max: 0.14 }, to: { min: 0.3, max: 0.45 } },
  tint: { min: 0x8a8a8a, max: 0xd0d0d0 },
  alpha: { from: { min: 0.35, max: 0.55 }, to: 0 },
});

/** Its flame at the tail. */
const ROCKET_FLAME = ParticleEmitter.define({
  texture: 'smoke',
  spread: 0.3,
  speed: { min: 20, max: 60 },
  gravity: 0,
  lifespan: { min: 60, max: 120 },
  scale: { min: 0.05, max: 0.09 },
  tint: { min: 0xffa020, max: 0xffe080 },
  alpha: { from: 1, to: 0 },
  unshaded: true,
});

/** The bazooka's blast backwards when it fires. */
const BACKBLAST = ParticleEmitter.define({
  texture: 'smoke',
  spread: 0.6,
  speed: { min: 40, max: 160 },
  vz: { min: 0, max: 20 },
  gravity: 0,
  lifespan: { min: 300, max: 700 },
  scale: { from: { min: 0.1, max: 0.18 }, to: { min: 0.3, max: 0.5 } },
  tint: { min: 0x9a9a9a, max: 0xe0e0e0 },
  alpha: { from: 0.5, to: 0 },
});

/** A rocket's speed, px/s, and how long it flies before it blows up by itself (ms). */
const ROCKET_SPEED = 650;
const ROCKET_LIFE_MS = 1800;
/** The rocket's blast: its fireball's radius (px) and how many particles it throws. */
export const ROCKET_BLAST = { radius: 26, particles: 1000 };

/** A rocket's state: where it goes, who fired it, how long it has flown. */
export class CoheteState extends Component {
  static ARRAY_SCHEMA = {
    ux: Float32Array,
    uy: Float32Array,
    owner: Int32Array,
    flownMs: Float32Array,
    exploded: Uint8Array,
  };
}

/** The bazooka's rocket: a small body that flies straight and blows up on the first thing it touches. */
export class Cohete extends GameObject {
  static components = [RigidBody, Collider, CollisionListener, SpriteRenderer, CoheteState];

  onSpawned({ ux = 1, uy = 0, height = 20, owner = -1 } = {}) {
    const i = this.index;
    SpriteRenderer.setSprite(i, 'square');
    this.spriteRenderer.tint = 0x4a5530;
    this.spriteRenderer.scaleX = 0.7;
    this.spriteRenderer.scaleY = 0.25;
    Transform.setZ(i, height);
    Collider.setRadius(i, 2);
    RigidBody.setFixedRotation(i, 1);
    Transform.setRotation(i, Math.atan2(uy, ux));
    RigidBody.setVelocity(i, ux * ROCKET_SPEED, uy * ROCKET_SPEED);
    CoheteState.ux[i] = ux;
    CoheteState.uy[i] = uy;
    CoheteState.owner[i] = owner;
    CoheteState.flownMs[i] = 0;
    CoheteState.exploded[i] = 0;
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    if (CoheteState.exploded[i] === 1) return;
    const ux = CoheteState.ux[i];
    const uy = CoheteState.uy[i];
    // Straight on, whatever it brushed.
    RigidBody.setVelocity(i, ux * ROCKET_SPEED, uy * ROCKET_SPEED);
    const z = Transform.z[i];
    ParticleEmitter.emitPreset(ROCKET_FLAME, this.x - ux * 4, this.y - uy * 4, z, 2, -ux, -uy);
    ParticleEmitter.emitPreset(ROCKET_SMOKE, this.x - ux * 6, this.y - uy * 6, z, 2, -ux, -uy);
    CoheteState.flownMs[i] += deltaTimeMs;
    if (CoheteState.flownMs[i] >= ROCKET_LIFE_MS) this.blowUp();
  }

  onCollisionEnter(other) {
    // Not the one who fired it, nor another rocket.
    if (other === CoheteState.owner[this.index] || GameObject.is(other, Cohete)) return;
    this.blowUp();
  }

  blowUp() {
    const i = this.index;
    if (CoheteState.exploded[i] === 1) return;
    CoheteState.exploded[i] = 1;
    explosion(this.x, this.y, ROCKET_BLAST.radius, ROCKET_BLAST.particles, byPlayerSide(CoheteState.owner[i]), CoheteState.owner[i]);
    this.despawn();
  }
}

/** Whether entity `i` is a living person of the barrio (a civilian or the player). */
export function isPerson(i) {
  return PersonaState.person[i] === 1 && Transform.active[i] === 1;
}

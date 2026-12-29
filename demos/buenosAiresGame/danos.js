// Cars that get hurt: every car of the barrio (driving, parked, the player's) has its health, 1 when new. Bullets,
// crashes and blasts take it away. Moving, a car leaves a little dust and exhaust behind it (as Car Scene's cars did).
//
//   under 50 %   smoke from the bonnet
//   under 25 %   it catches fire (flames, as particles) and burns down on its own, BURN_PER_S a second
//   0            it blows up (explosion.js: a blast that hurts by distance and pushes) and a burnt wreck takes its place
//                (AutoQuemado: the pack's quemado_* sheets, a body that a blast can push and turn)
//
// A blast hurts a car by how near it is; the car blows up on its own tick, never inside another blast, so blasts
// chain from one car to the next a frame apart.

import { TUNE } from './ajustes.js';
import { AutoState, META } from '../buenosAiresScene/town.js';
import { CARS } from '../img/autos/index.js';
import { explosion } from './explosion.js';
import { DanoState, BULLET_DAMAGE, SMOKES_UNDER, BURNS_UNDER, BURN_PER_S, CAR_BLAST, damageCar, fromPlayer } from './vidaAuto.js';
import { WANTED_FOR, wanted } from './busqueda.js';
import { Flama, FLAME_ON, floorFire } from './flamas.js';
import { healthOf, takeHealth } from './vida.js';

export { DanoState, BULLET_DAMAGE, SMOKES_UNDER, BURNS_UNDER, BURN_PER_S, CAR_BLAST, damageCar };

/** A crash takes this much health a px/s of the speed it hits at past CRASH_FREE. */
const CRASH_FREE = 150;
const CRASH_DAMAGE_PER_SPEED = 1 / 7000;

const {
  GameObject, RigidBody, Collider, DirectionalSprite, ShadowCaster, Transform, ParticleEmitter, enums, rng,
} = WEED;
const { ShapeType } = enums;

/** A crash at `speed` px/s (relative): the health it takes. */
export function crashDamage(speed) {
  return speed > CRASH_FREE ? (speed - CRASH_FREE) * CRASH_DAMAGE_PER_SPEED : 0;
}

// ---- what a car leaves behind ----

/** Dust and exhaust behind a moving car: grey-white, slow, faint (Car Scene's). */
const EXHAUST = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 14 },
  z: { min: 2, max: 8 },
  vz: { min: 2, max: 18 },
  gravity: 0,
  rotation: { min: 0, max: Math.PI * 2 },
  lifespan: { min: 500, max: 1600 },
  scale: { from: { min: 0.1, max: 0.2 }, to: { min: 0.35, max: 0.7 } },
  tint: { min: 0x9a9a9a, max: 0xe0e0e0 },
  alpha: { from: { min: 0.08, max: 0.16 }, to: 0 },
});

/** Smoke from a hurt car's bonnet: grey to black, rising. */
const ENGINE_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 10 },
  z: { min: 14, max: 20 },
  vz: { min: 18, max: 40 },
  gravity: 0,
  rotation: { min: 0, max: Math.PI * 2 },
  lifespan: { min: 900, max: 1800 },
  scale: { from: { min: 0.08, max: 0.14 }, to: { min: 0.35, max: 0.6 } },
  tint: { min: 0x2a2a2a, max: 0x8a8a8a },
  alpha: { from: { min: 0.25, max: 0.45 }, to: 0 },
});

/** A burning car's flames. */
const CAR_FLAMES = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 12 },
  z: { min: 10, max: 20 },
  vz: { min: 25, max: 70 },
  gravity: -20,
  lifespan: { min: 250, max: 600 },
  scale: { from: { min: 0.07, max: 0.14 }, to: 0.02 },
  tint: { min: 0xff5a00, max: 0xffc040 },
  alpha: { from: { min: 0.7, max: 1 }, to: 0 },
  unshaded: true,
});

const _heading = { frontX: 0, frontY: 0, rightX: 0, rightY: 0 };

/**
 * A car's tick of damage: the dust it leaves moving, its smoke and fire, its burning down. True when it blew up this
 * tick (it is gone: a wreck took its place).
 */
export function carDamageTick(index, deltaMs) {
  const health = healthOf(DanoState.health, index);
  const speed = RigidBody.speed[index];
  const moving = speed > 12;
  if (health >= SMOKES_UNDER && !moving) return false;
  GameObject.getHeadingAxes(index, _heading);
  const half = AutoState.floorHalfLength[index] || 20;
  const x = Transform.x[index];
  const y = Transform.y[index];
  if (moving && rng() < 0.5) {
    ParticleEmitter.emitPreset(EXHAUST, x - _heading.frontX * half, y - _heading.frontY * half * META.SYN, undefined, 1);
  }
  if (health >= SMOKES_UNDER) return false;
  const bonnetX = x + _heading.frontX * half * 0.6;
  const bonnetY = y + _heading.frontY * half * 0.6 * META.SYN;
  if (rng() < (health < BURNS_UNDER ? 0.9 : 0.5)) ParticleEmitter.emitPreset(ENGINE_SMOKE, bonnetX, bonnetY, undefined, 1);
  if (health >= BURNS_UNDER) return false;
  if (DanoState.burning[index] !== 1) {
    DanoState.burning[index] = 1;
    // Drawn flames on its bonnet (flamas.js), riding on it while it burns.
    Flama.spawn({ x: bonnetX, y: bonnetY, kind: FLAME_ON.CAR, on: index, along: 0.55, across: -0.3, lit: 1 });
    Flama.spawn({ x: bonnetX, y: bonnetY, kind: FLAME_ON.CAR, on: index, along: 0.7, across: 0.35, size: 0.75 });
  }
  if (rng() < 0.5) ParticleEmitter.emitPreset(CAR_FLAMES, bonnetX, bonnetY, undefined, 1);
  if (takeHealth(DanoState.health, index, (BURN_PER_S / TUNE.carToughness * (deltaMs || 16)) / 1000) > 0) return false;
  blowUp(index);
  return true;
}

/** Car `index` blows up: a blast where it stands, and its wreck in its place, turned as it was and moving as it went. */
export function blowUp(index) {
  const x = Transform.x[index];
  const y = Transform.y[index];
  const rotation = Math.atan2(Transform.rotS[index], Transform.rotC[index]);
  const sheet = wreckOf(WEED.SpriteRenderer.getSpritesheetName(index));
  const vx = RigidBody.vx[index];
  const vy = RigidBody.vy[index];
  // The player's doing when the player hurt it (shot, rammed, blown); then the police want them more.
  const byPlayer = DanoState.byPlayer[index] === 1;
  if (byPlayer) wanted(AutoState.police[index] === 1 ? WANTED_FOR.PATROL_CAR : WANTED_FOR.CAR);
  GameObject.despawn(index);
  AutoQuemado.spawn({ x, y, rotation, sheet, vx, vy });
  // The wreck burns a while.
  floorFire(x, y, 14, 4, 5000, true);
  explosion(x, y, CAR_BLAST.radius, CAR_BLAST.particles, byPlayer);
}

// ---- the wrecks ----

/** The pack's burnt cars, and which a model becomes. */
export const WRECK_SHEETS = ['quemado_coupe', 'quemado_hatch', 'quemado_pickup', 'quemado_rural', 'quemado_sedan', 'quemado_utilitario'];
const WRECK_BY_MODEL = {
  hatch: 'quemado_hatch', sedan: 'quemado_sedan', pickup: 'quemado_pickup', suv: 'quemado_rural', taxi: 'quemado_sedan',
  camion: 'quemado_utilitario', colectivo: 'quemado_utilitario', policia: 'quemado_sedan', coupe: 'quemado_coupe',
  compacto: 'quemado_hatch',
};

/** The wreck a car's sheet becomes (by its model, the sheet's name up to its colour). */
export function wreckOf(sheet) {
  if (!sheet) return 'quemado_sedan';
  if (sheet.startsWith('quemado_')) return sheet;
  return WRECK_BY_MODEL[sheet.split('_')[0]] ?? 'quemado_sedan';
}

/** A burnt car: a body a blast can push and turn, its picture picked by its rotation (as the cars'). */
export class AutoQuemado extends GameObject {
  static components = [RigidBody, Collider, DirectionalSprite, ShadowCaster];
  static tickInterval = 8;

  onSpawned({ sheet = 'quemado_sedan', rotation = 0, vx = 0, vy = 0 } = {}) {
    const model = CARS[sheet] ? sheet : 'quemado_sedan';
    this.setSpritesheet(model);
    const anchor = CARS[model].anchor;
    this.spriteRenderer.anchorX = anchor[0];
    this.spriteRenderer.anchorY = anchor[1];
    this.directionalSprite.facingFrom = 'rotation';
    this.setAnimation('drive');
    const box = CARS[model].box;
    // Its footprint on the floor, the depth drawn SYN deep: one box that turns with the body.
    this.collider.shapeType = ShapeType.Box;
    this.collider.width = box[1] - box[0];
    this.collider.height = (box[3] - box[2]) * (0.5 + META.SYN * 0.5);
    this.collider.radius = 0;
    this.collider.friction = 0.6;
    this.collider.visualRange = 0;
    this.rigidBody.static = 0;
    this.rigidBody.linearDamping = 2.5;
    this.rigidBody.angularDamping = 3;
    this.setFixedRotation(0);
    this.rotation = rotation;
    this.rigidBody.vx = vx;
    this.rigidBody.vy = vy;
  }

  /** It smoulders a while: a little smoke now and then. */
  tick() {
    if (rng() < 0.3) ParticleEmitter.emitPreset(ENGINE_SMOKE, this.x, this.y, undefined, 1);
  }
}

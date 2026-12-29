// arms.js: the weapons at work, whoever holds them: what each looks like, whom it hurts, and what it leaves in the world
// (shells, rockets, grenades and fires). From any logic worker.
//
// Bullets are the engine's: they fly, and hit the first thing on their way. They know no sides, so nobody fires with one of its
// own before it (aim.js's `barrier`); whoever crosses later is hit.
//
// In a war for two (room.js) nothing here goes over the network: each page makes its own shots, blasts and fires from what it is told
// of the units, and only the host's hurt anybody.

import { BUILDINGS } from './buildings.js';
import { watched } from './fog.js';
import { bigBlast } from '../bigBlastScene/bigBlast.js';
import { flatten } from '../survivorsScene/crops.js';
import {
  BLUE as SPARK_BLUE, DRIP, GLOW, JET, JET_CORE, JET_LIGHT, LEAST_BLOOD, ROCKET_FLAME, ROCKET_SMOKE, bleed, drawBeam,
} from '../survivorsScene/effects.js';
import { BLUE, FLOOR_Y, HEIGHT_Y, MEN_MASK, QUERY_BIT, RED, SIDE_MASK, WRECK_LAYER, WRECK_MASK } from './params.js';
import { feedFire } from './flames.js';
import { onKnobs } from './knobs.js';
import { GUNS } from './tuning.js';
import { CAUSE, Unit, hurt } from './unit.js';
import { ARM, ARMOR, FIRST_BUILDING, SOLDIERS, VEHICLES, VERSUS } from './units.js';

const {
  BulletPool, Camera, Collider, Component, Flash, GameObject, Grid, LightEmitter, Network, ParticleEmitter, RigidBody, SoundManager, SpriteRenderer, Time, Transform, rng,
} = WEED;

const TAU = Math.PI * 2;
const _near = new Int32Array(4096);
/** How far up a person is hit, px of height. */
const CHEST = 15;

// ---- bullets ----

/** Px it flies past its gun's reach. */
const PAST = 50;
const LOOK = { texture: '_tracer', layer: GLOW, streakMs: 48, scale: 0.8, alpha: 0.85 };
/** Each gun's bullet, by its weapon as its rank has it. */
const bullets = new Map();
/** By damage and lifespan, so that a number turned back and forth (knobs.js) makes no new ones. */
const made = new Map();
function loadGuns() {
  for (const { weapon } of [...SOLDIERS, ...VEHICLES, ...BUILDINGS]) {
    if (weapon?.arm !== ARM.GUN) continue;
    for (const one of weapon.ranks ?? [weapon]) {
      const lifespan = ((one.range + PAST) / GUNS.bullet) * 1000;
      const as = `${one.damage}|${lifespan}`;
      if (!made.has(as)) made.set(as, BulletPool.define({ ...LOOK, damage: one.damage, lifespan, speedFactor: { min: 0.94, max: 1.06 } }));
      bullets.set(one, made.get(as));
    }
  }
}
loadGuns();
onKnobs(loadGuns);
export const MUZZLE = Flash.define({ lifespan: 36, color: 0xffaa30, radius: 120, glow: 0 });
const MUZZLE_FIRE = ParticleEmitter.define({
  texture: 'smoke', layer: GLOW, spread: 0.3, speed: { min: 20, max: 90 }, gravity: 0, lifespan: { min: 40, max: 90 },
  scale: { from: { min: 0.03, max: 0.06 }, to: 0.02 }, tint: { min: 0xffa030, max: 0xffe8a0 }, alpha: { from: 1, to: 0 },
});
const DUST = ParticleEmitter.define({
  texture: 'smoke', angleXY: { min: 0, max: TAU }, speed: { min: 4, max: 26 }, vz: { min: 14, max: 60 }, gravity: 90,
  lifespan: { min: 180, max: 420 }, scale: { from: { min: 0.02, max: 0.05 }, to: 0.1 }, tint: { min: 0x7a6a48, max: 0xa89468 },
  alpha: { from: 0.5, to: 0 },
});
export const SPARKS = ParticleEmitter.define({
  texture: '_white', layer: GLOW, flat: true, angleXY: { min: 0, max: TAU }, speed: { min: 40, max: 170 }, gravity: 320,
  lifespan: { min: 80, max: 240 }, scale: { min: 0.12, max: 0.25 }, tint: { min: 0xffb040, max: 0xfff0c0 }, alpha: { from: 1, to: 0 },
});
export const CHIPS = ParticleEmitter.define({
  texture: '_white', angleXY: { min: 0, max: TAU }, speed: { min: 15, max: 90 }, vz: { min: 30, max: 130 }, gravity: 620,
  lifespan: { min: 300, max: 600 }, scale: { min: 0.12, max: 0.35 }, tint: { min: 0x6e685c, max: 0xb4ab98 },
});

/** What a bullet strikes off steel or stone: streaks of light that fall, and bounce once on the floor. */
const HIT_SPARKS = ParticleEmitter.define({
  texture: '_white', layer: GLOW, spread: 1.15, speed: { min: 40, max: 290 }, vz: { min: 0, max: 210 }, gravity: 640, drag: 1.4,
  bounces: 1, bounciness: 0.35, streakMs: 34, lifespan: { min: 130, max: 460 }, scale: { min: 0.1, max: 0.2 },
  tint: { from: 0xfff6d0, to: 0xff7a1c }, alpha: { from: 1, to: 0 },
});
/** And its flash: gone in a blink, with a light of its own on the floor. */
const HIT_FLASH = ParticleEmitter.define({
  texture: 'smoke', layer: GLOW, gravity: 0, lifespan: { min: 45, max: 95 }, scale: { from: { min: 0.09, max: 0.17 }, to: 0.02 },
  tint: { min: 0xffc458, max: 0xfff6d8 }, alpha: { from: 1, to: 0 }, lightRadius: { min: 60, max: 110 },
});
/** Off a wall of wood. */
const SPLINTERS = ParticleEmitter.define({
  texture: '_white', spread: 1, speed: { min: 20, max: 110 }, vz: { min: 30, max: 140 }, gravity: 620, rotation: { min: 0, max: TAU },
  lifespan: { min: 300, max: 600 }, scaleX: { min: 0.2, max: 0.6 }, scaleY: { min: 0.08, max: 0.16 }, tint: { min: 0x6a4526, max: 0xc09058 },
});

/** `count` sparks and a flash where something hard is hit, at (x, y) and `z` px up, that fly off along (dx, dy), a unit vector. */
export function strike(x, y, z, dx, dy, count) {
  ParticleEmitter.emitPreset(HIT_FLASH, x, y, z, 1);
  ParticleEmitter.emitPreset(HIT_SPARKS, x, y, z, count, dx, dy);
}

/** A share of the shots is heard and lights the floor: thousands fire at once. */
let shotsFrame = -1;
let shotsNow = 0;
function crowdShare() {
  const now = Time.simNowMs;
  if (now !== shotsFrame) {
    shotsFrame = now;
    shotsNow = 0;
  }
  shotsNow++;
  return shotsNow < 5 ? 0.5 : 5 / shotsNow / 2;
}

/**
 * One bullet of `weapon` from (x, y), `z` px up, at unit `target`, up to `spread` rad off: the engine's (BulletPool), which hits
 * whoever is on its way, of either side, or whatever: a tree, a rock, a wall.
 */
export function shoot(x, y, z, shooter, target, weapon, spread) {
  const angle = Math.atan2(Transform.y[target] - y, Transform.x[target] - x) + (rng() - rng()) * spread;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  BulletPool.spawnPreset(bullets.get(weapon), x, y, z, c * GUNS.bullet, s * GUNS.bullet, shooter);
  if (!watched(x, y, 120)) return;
  const share = crowdShare();
  if (rng() < share) Flash.spawnPreset(MUZZLE, x, y, z);
  if (rng() < 0.4) ParticleEmitter.emitPreset(MUZZLE_FIRE, x, y, z, 1, c, s);
  if (rng() < share * 0.7) SoundManager.play(weapon.sound, x, y);
}

/** A bullet of `shooter`'s (-1: it died since) hit unit `i` at (x, y): the onGotShot of whoever can be hurt. */
export function takeBullet(i, damage, x, y, shooter) {
  let dx = Transform.x[i] - (shooter >= 0 ? Transform.x[shooter] : x);
  let dy = Transform.y[i] - (shooter >= 0 ? Transform.y[shooter] : y);
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= d;
  dy /= d;
  hurt(i, damage * (0.8 + rng() * 0.4), ARM.GUN, dx * 26, dy * 26, CAUSE.SHOT);
  if (!watched(x, y, 60)) return;
  const armor = Unit.armor[i];
  if (armor === ARMOR.MAN) {
    if (rng() < 0.35) bleed(Transform.x[i], Transform.y[i], CHEST, dx, dy, 14 + Math.floor(rng() * 30));
    return;
  }
  const z = 8 + rng() * 16;
  if (armor === ARMOR.BASE) {
    const wooden = BUILDINGS[Unit.kind[i] - FIRST_BUILDING].wall === 'wood';
    if (wooden) ParticleEmitter.emitPreset(SPLINTERS, x, y, z, 4, -dx, -dy);
    else if (rng() < 0.5) ParticleEmitter.emitPreset(CHIPS, x, y, z, 3);
    // The nails of a wooden one give a few.
    strike(x, y, z, -dx, -dy, wooden ? 2 : 6);
    return;
  }
  strikeSteel(x, y, z, -dx, -dy);
}

/** A bullet on a tank, or on what is left of one. */
export function strikeSteel(x, y, z, dx, dy) {
  strike(x, y, z, dx, dy, 7);
  if (rng() < 0.05) SoundManager.play('metal', x, y);
}

// ---- blasts ----

const BLAST_FLASH = Flash.define({ lifespan: 170, color: 0xffa040, radius: 480, glow: 0.45, elevation: 30 });
const BLAST_PARTICLES = 420;
/** What a shell strikes off a tank or a wall, every way. */
export const BLAST_SPARKS = ParticleEmitter.define({
  texture: '_white', layer: GLOW, angleXY: { min: 0, max: TAU }, speed: { min: 40, max: 330 }, vz: { min: 40, max: 420 }, gravity: 640, drag: 0.8,
  bounces: 2, bounciness: 0.4, streakMs: 46, lifespan: { min: 300, max: 1150 }, scale: { min: 0.12, max: 0.28 },
  tint: { from: 0xfff2c0, to: 0xff5a10 }, alpha: { from: 1, to: 0 },
});
const PARTICLE_BUDGET = 5200;
let budgetUntil = 0;
let budget = 0;

/**
 * A blast at (x, y) of a fireball `radius` px wide, `arm`'s: it hurts the enemies of `side` in 2.2 times that (all of the
 * damage out to the fireball, less past it) and throws them. `direct`: the one it was aimed at, hurt in full. `side` -1: it is
 * nobody's, and hurts both.
 */
export function explode(x, y, radius, damage, side, arm = ARM.SHELL, direct = -1) {
  const now = Time.simNowMs;
  if (now > budgetUntil) {
    budgetUntil = now + 100;
    budget = PARTICLE_BUDGET;
  }
  const seen = watched(x, y, radius * 5);
  if (seen) {
    const wanted = Math.round(BLAST_PARTICLES * Math.min(4, (radius / 20) ** 1.4));
    const particles = Math.max(70, Math.min(wanted, budget));
    budget -= particles;
    bigBlast(x, y, { particles, radius });
    Flash.spawnPreset(BLAST_FLASH, x, y, 20);
    if (particles > 140) SoundManager.play('explosion', x, y);
    if (direct >= 0 && Unit.armor[direct] !== ARMOR.MAN) ParticleEmitter.withSpeedFactor(1.5).emitPreset(BLAST_SPARKS, x, y, 14, 16);
  }
  flatten(x, y, radius * 1.5, false);
  flatten(x, y, radius * 0.8, true);
  // Whom it hurts is the host's to say (unit.js, hurt).
  if (!Network.isHost) return;
  const reach = radius * 2.2;
  const foes = side < 0 ? SIDE_MASK[BLUE] | SIDE_MASK[RED] : SIDE_MASK[1 - side];
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, reach, _near, foes | WRECK_MASK, QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const i = _near[k];
    if (Collider.collisionLayer[i] === WRECK_LAYER) {
      shove(i, x, y, radius);
      continue;
    }
    if (Unit.alive[i] !== 1) continue;
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    const gap = i === direct ? 0 : Math.max(0, distance - (Unit.armor[i] === ARMOR.MAN ? 0 : Unit.radius[i]));
    const share = 1 - Math.max(0, gap - radius) / (reach - radius + 4);
    if (share <= 0) continue;
    // A blast that was not meant for a tank or a wall does it little.
    const meant = i === direct || Unit.armor[i] === ARMOR.MAN ? 1 : 0.5;
    const kick = (220 + 300 * share) * Math.min(1.5, radius / 20);
    hurt(i, damage * (0.3 + 0.7 * share) * meant, arm, (dx / distance) * kick, (dy / distance) * kick, CAUSE.BLAST);
  }
}

/** A blast of `radius` px at (x, y) moves wreck `i` (wreck.js) off it: a shell some px, the great bomb a good way. */
function shove(i, x, y, radius) {
  const dx = Transform.x[i] - x;
  const dy = Transform.y[i] - y;
  const push = (radius * 2.4) / (Math.sqrt(dx * dx + dy * dy) || 1);
  RigidBody.addVelocity(i, dx * push, dy * push);
}

// ---- what flies ----

export const SHOT = Object.freeze({ SHELL: 0, ROCKET: 1, GRENADE: 2, MISSILE: 3, BOMB: 4 });
const GRAVITY = 700;

export class ShotState extends Component {
  static ARRAY_SCHEMA = {
    kind: Uint8Array,
    side: Uint8Array,
    arm: Uint8Array,
    target: Int32Array,
    vx: Float32Array, // px/s
    vy: Float32Array,
    vz: Float32Array,
    leftMs: Float32Array, // till it is there
    damage: Float32Array,
    area: Float32Array,
    toX: Float32Array,
    toY: Float32Array,
  };
}

export class Shot extends GameObject {
  static components = [SpriteRenderer, ShotState];

  onSpawned({ kind = SHOT.SHELL, side = 0, arm = ARM.SHELL, target = -1, vx = 0, vy = 0, vz = 0, height = 0, ms = 500, damage = 10, area = 16, toX = 0, toY = 0 } = {}) {
    const i = this.index;
    SpriteRenderer.setSprite(i, '_white');
    SpriteRenderer.setAnchor(i, 0.5, 0.5);
    const long = kind === SHOT.MISSILE ? 1.6 : kind === SHOT.ROCKET ? 1.1 : kind === SHOT.BOMB ? 2.4 : kind === SHOT.SHELL ? 0.9 : 0.5;
    SpriteRenderer.setScale(i, long, kind === SHOT.BOMB ? 0.9 : kind === SHOT.GRENADE ? 0.45 : 0.42);
    SpriteRenderer.setTint(i, kind === SHOT.SHELL ? 0xffd890 : kind === SHOT.GRENADE ? 0x3c4a28 : 0x8c98a6);
    Transform.setZ(i, height);
    Transform.setRotation(i, Math.atan2(vy, vx));
    ShotState.kind[i] = kind;
    ShotState.side[i] = side;
    ShotState.arm[i] = arm;
    ShotState.target[i] = target;
    ShotState.vx[i] = vx;
    ShotState.vy[i] = vy;
    ShotState.vz[i] = vz;
    ShotState.leftMs[i] = ms;
    ShotState.damage[i] = damage;
    ShotState.area[i] = area;
    ShotState.toX[i] = toX;
    ShotState.toY[i] = toY;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const left = (ShotState.leftMs[i] -= ms);
      if (left <= 0) {
        land(i);
        continue;
      }
      const kind = ShotState.kind[i];
      Transform.setPosition(i, Transform.x[i] + ShotState.vx[i] * s, Transform.y[i] + ShotState.vy[i] * s);
      if (kind === SHOT.SHELL) continue;
      if (kind !== SHOT.ROCKET) {
        const vz = ShotState.vz[i] - GRAVITY * s;
        ShotState.vz[i] = vz;
        Transform.setZ(i, Math.max(0, Transform.z[i] + vz * s));
        Transform.setRotation(i, Math.atan2(ShotState.vy[i] - vz * HEIGHT_Y, ShotState.vx[i]));
      }
      if (kind === SHOT.ROCKET || kind === SHOT.MISSILE) trail(i, s);
    }
  }
}

/** A rocket's fire and smoke. */
function trail(i, s) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  if (!watched(x, y, 200)) return;
  const c = Math.cos(Transform.rotation[i]);
  const n = Math.sin(Transform.rotation[i]);
  ParticleEmitter.emitPreset(ROCKET_FLAME, x - c * 7, y - n * 4, Transform.z[i], 1, -c, -n);
  if (rng() < 26 * s) ParticleEmitter.emitPreset(ROCKET_SMOKE, x - c * 9, y - n * 5, Transform.z[i], 1, -c, -n);
}

function land(i) {
  const target = ShotState.target[i];
  const side = ShotState.side[i];
  let x = ShotState.toX[i];
  let y = ShotState.toY[i];
  const direct = target >= 0 && Unit.alive[target] === 1 && Unit.side[target] !== side ? target : -1;
  // What flies straight follows whom it was meant for, a few px.
  if (direct >= 0 && Unit.armor[direct] !== ARMOR.BASE && ShotState.kind[i] <= SHOT.ROCKET) {
    x += clamp(Transform.x[direct] - x, 26);
    y += clamp(Transform.y[direct] - y, 26);
  }
  const area = ShotState.area[i];
  const damage = ShotState.damage[i];
  const hits = direct >= 0 && nearEnough(direct, x, y, area) ? direct : -1;
  explode(x, y, area, damage, side, ShotState.arm[i], hits);
  if (ShotState.kind[i] === SHOT.BOMB && area > 60) {
    Camera.shake(16, 700);
    for (let n = 0; n < 7; n++) setFire(x + Math.cos((n / 7) * TAU) * area * 1.1, y + Math.sin((n / 7) * TAU) * area * 1.1 * FLOOR_Y, 34, 9, 5000, side);
  }
  Shot.despawn(i);
}
const clamp = (v, most) => (v > most ? most : v < -most ? -most : v);
function nearEnough(i, x, y, area) {
  const dx = Transform.x[i] - x;
  const dy = Transform.y[i] - y;
  return Math.sqrt(dx * dx + dy * dy) < Unit.radius[i] + area + 6;
}

/** Straight at (toX, toY), from `height` px up: a shell or a rocket. */
export function fireStraight(kind, x, y, height, target, toX, toY, weapon, side) {
  const dx = toX - x;
  const dy = toY - y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const speed = kind === SHOT.ROCKET ? GUNS.rocket : GUNS.shell;
  Shot.spawn({
    kind, x, y, height, target, side, arm: weapon.arm, toX, toY, ms: Math.max(30, (d / speed) * 1000),
    vx: (dx / d) * speed, vy: (dy / d) * speed, damage: weapon.damage, area: weapon.area,
  });
}

/** Up and down on (toX, toY) in `seconds`: a grenade or a missile. */
export function lob(kind, x, y, height, target, toX, toY, seconds, weapon, side) {
  Shot.spawn({
    kind, x, y, height, target, side, arm: weapon.arm, toX, toY, ms: seconds * 1000, damage: weapon.damage, area: weapon.area,
    vx: (toX - x) / seconds, vy: (toY - y) / seconds, vz: (GRAVITY * seconds) / 2 - height / seconds,
  });
}

/** The fire and the smoke out of a cannon's mouth. */
const CANNON_SMOKE = ParticleEmitter.define({
  texture: 'smoke', spread: 0.6, speed: { min: 10, max: 90 }, vz: { min: 2, max: 22 }, gravity: -8, lifespan: { min: 300, max: 800 },
  scale: { from: { min: 0.06, max: 0.12 }, to: { min: 0.22, max: 0.38 } }, tint: { min: 0x9a9488, max: 0xd8d2c4 }, alpha: { from: 0.55, to: 0 },
});
const CANNON_FLASH = Flash.define({ lifespan: 60, color: 0xffb040, radius: 260, glow: 0.12, elevation: 30 });
export function cannonFire(x, y, z, dx, dy, big = 1) {
  if (!watched(x, y, 160)) return;
  ParticleEmitter.withScaleFactor(1.6 * big).emitPreset(MUZZLE_FIRE, x, y, z, 6, dx, dy);
  ParticleEmitter.withScaleFactor(big).emitPreset(CANNON_SMOKE, x, y, z, 5, dx, dy);
  Flash.spawnPreset(CANNON_FLASH, x, y, z);
  SoundManager.play('cannon', x, y);
}

// ---- fire ----

/** One tick of a flamethrower from (x, y) towards unit `target`: the flames; and, `burns`, everyone in the cone hurt. */
export function flame(x, y, z, target, weapon, side, burns) {
  let ux = Transform.x[target] - x;
  let uy = Transform.y[target] - y;
  const d = Math.sqrt(ux * ux + uy * uy) || 1;
  ux /= d;
  uy /= d;
  const nx = x + ux * 13;
  const ny = y + uy * 9;
  if (watched(x, y, 120)) {
    ParticleEmitter.withSpeedFactor(0.8).emitPreset(JET_CORE, nx, ny, z, 1, ux, uy);
    ParticleEmitter.withSpeedFactor(0.8).emitPreset(JET, nx, ny, z, 2, ux, uy);
    if (rng() < 0.12) ParticleEmitter.emitPreset(JET_LIGHT, nx, ny, z, 1, ux, uy);
  }
  if (!burns) return;
  const { range } = weapon;
  const count = Math.min(_near.length, Grid.overlapCircle(x + ux * range * 0.5, y + uy * range * 0.5, range * 0.5 + 14, _near, SIDE_MASK[1 - side], QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const i = _near[k];
    if (Unit.alive[i] !== 1) continue;
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const along = dx * ux + dy * uy;
    if (i !== target && (along < 0 || Math.abs(dx * uy - dy * ux) > 8 + Unit.radius[i] + along * weapon.area)) continue;
    hurt(i, weapon.damage, ARM.FLAME, ux * 6, uy * 6, CAUSE.FIRE);
  }
  if (rng() < 0.03) setFire(x + ux * range * 0.85, y + uy * range * 0.85, 12, weapon.damage, 1600, side);
}

export class FireState extends Component {
  static ARRAY_SCHEMA = {
    side: Uint8Array, ms: Float32Array, lastMs: Float32Array, hurtMs: Float32Array, damage: Float32Array, area: Float32Array,
    feedMs: Float32Array, phase: Float32Array,
  };
}
const FIRE_HURTS_MS = 250;
const FEED_MS = 110;

/** Flames on the floor: they burn the enemies of whoever set them. */
export class Fire extends GameObject {
  static components = [LightEmitter, FireState];

  onSpawned({ damage = 5, area = 22, lastMs = 3000, side = 0 } = {}) {
    const i = this.index;
    FireState.side[i] = side;
    FireState.ms[i] = 0;
    FireState.lastMs[i] = lastMs;
    FireState.hurtMs[i] = rng() * FIRE_HURTS_MS;
    FireState.damage[i] = damage;
    FireState.area[i] = area;
    FireState.feedMs[i] = rng() * FEED_MS;
    FireState.phase[i] = rng() * TAU;
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8a3c;
    LightEmitter.radius[i] = 210;
    LightEmitter.brightness[i] = 0;
    LightEmitter.elevation[i] = 20;
    LightEmitter.castShadows[i] = 0;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    for (let k = 0; k < count; k++) burn(list[k], ms);
  }
}

function burn(i, ms) {
  const age = (FireState.ms[i] += ms);
  const left = FireState.lastMs[i] - age;
  if (left <= 0) {
    Fire.despawn(i);
    return;
  }
  const x = Transform.x[i];
  const y = Transform.y[i];
  const strength = Math.min(1, age / 200, left / 500);
  const t = Time.simNowMs * 0.001 + FireState.phase[i];
  LightEmitter.brightness[i] = strength * (0.75 + Math.sin(t * 11) * 0.1 + Math.sin(t * 27) * 0.05);
  if ((FireState.feedMs[i] -= ms) <= 0) {
    FireState.feedMs[i] = FEED_MS;
    if (rng() < strength && watched(x, y, 150)) feedFire(x + (rng() - 0.5) * 12, y + (rng() - 0.5) * 6, 0, 0.5 + 0.4 * strength, 0.09);
  }
  const { damage } = { damage: FireState.damage[i] };
  if (damage <= 0 || (FireState.hurtMs[i] -= ms) > 0) return;
  FireState.hurtMs[i] = FIRE_HURTS_MS;
  flatten(x, y, FireState.area[i] * 0.8, true);
  if (!Network.isHost) return;
  const found = Math.min(_near.length, Grid.overlapCircle(x, y, FireState.area[i], _near, SIDE_MASK[1 - FireState.side[i]], QUERY_BIT));
  for (let k = 0; k < found; k++) hurt(_near[k], damage, ARM.FLAME, 0, 0, CAUSE.FIRE);
}

/** A pool of fire `radius` px wide round (x, y), `side`'s. `damage` 0: only to be seen. */
export function setFire(x, y, radius, damage, lastMs, side) {
  const flames = Math.min(9, Math.max(1, Math.round((radius * radius) / 420)));
  for (let k = 0; k < flames; k++) {
    const reach = Math.sqrt((k + 0.3) / flames) * radius * 0.8;
    const angle = k * 2.4 + rng() * 0.6;
    Fire.spawn({
      x: x + Math.cos(angle) * reach, y: y + Math.sin(angle) * reach * FLOOR_Y, side,
      damage, area: Math.max(14, radius * 0.45), lastMs: lastMs * (0.75 + rng() * 0.35),
    });
  }
}

// ---- lightning ----

const _hit = new Set();
/** Lightning from (x, y) on the screen's plane to `target`, then on to the next nearest, `weapon.jumps` of them. */
export function lightning(x, y, target, weapon, side) {
  _hit.clear();
  let next = target;
  let damage = weapon.damage;
  for (let jump = 0; jump < weapon.jumps && next >= 0; jump++) {
    _hit.add(next);
    const tx = Transform.x[next];
    const ty = Transform.y[next];
    bolt(x, y, tx, ty - 12, jump === 0 ? 5 : 3.2);
    hurt(next, damage, ARM.BOLT, (tx - x) * 0.6, (ty - y) * 0.3, CAUSE.BOLT);
    damage *= 0.8;
    x = tx;
    y = ty - 12;
    next = nextOne(tx, ty, weapon.area, side);
  }
  SoundManager.play('zap', Transform.x[target], Transform.y[target]);
}
function nextOne(x, y, radius, side) {
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, radius, _near, SIDE_MASK[1 - side], QUERY_BIT));
  let best = -1;
  let bestD2 = Infinity;
  for (let k = 0; k < count; k++) {
    const i = _near[k];
    if (Unit.alive[i] !== 1 || _hit.has(i)) continue;
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const d2 = dx * dx + dy * dy + (dx * dx + dy * dy < 500 ? 1e4 : 0);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = i;
    }
  }
  return best;
}
function bolt(x0, y0, x1, y1, width) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const bits = Math.max(2, Math.min(9, Math.round(d / 26)));
  let px = x0;
  let py = y0;
  for (let k = 1; k <= bits; k++) {
    const off = k === bits ? 0 : (rng() - 0.5) * 24;
    const x = x0 + (dx * k) / bits - (dy / d) * off;
    const y = y0 + (dy * k) / bits + (dx / d) * off;
    drawBeam(px, py, x, y, width, SPARK_BLUE, 0.8);
    px = x;
    py = y;
  }
}

// ---- whom the few with long arms aim at ----

/** A soldier of the other side within `range` of (x, y), farther than `least`, one of the thick of them; -1 for none. */
export function manInReach(x, y, range, side, least = 0) {
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, range, _near, MEN_MASK[1 - side], QUERY_BIT));
  for (let tries = 0; tries < 6 && count > 0; tries++) {
    const i = _near[Math.floor(rng() * count)];
    if (Unit.alive[i] !== 1) continue;
    if (least > 0 && (Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2 < least * least) continue;
    return i;
  }
  return -1;
}

export const armorShare = (arm, armor) => VERSUS[arm][armor];
export { DRIP, LEAST_BLOOD, bleed };

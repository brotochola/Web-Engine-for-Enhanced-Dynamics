// What the player throws: a grenade and a molotov. Both fly the same way (Arrojable): a height over the floor
// (Transform.z) that gravity pulls down, and a place on the floor that moves on at the speed it was thrown. They differ
// in what happens when they reach the floor (onFloor):
//
//   Granada   bounces, rolls to a stop, and blows up when its fuse is out (explosion.js)
//   Molotov   breaks at once and sets the floor on fire (Fuego): a few seconds of flames that kill whoever is in them
//
// They have no body: they fly over people, cars and walls. Box2D does not know about them.

import { META, PersonaState } from '../buenosAiresScene/town.js';
import { Civil } from './civil.js';
import { ignite } from './quemados.js';
import { GLASS_BITS } from './effects.js';
import { explosion } from './explosion.js';
import { playerIndex } from './busqueda.js';
import { floorFire } from './flamas.js';

const { GameObject, Component, SpriteRenderer, LightEmitter, Transform, Grid, ParticleEmitter, rng } = WEED;
/** Ids out of Grid.overlapCircle (nothing allocated a call). */
const FIRE_NEAR = new Int32Array(1024);

/** px of height a second², down. */
const GRAVITY = 700;
/** The farthest a throw lands, px on the floor. */
const MAX_THROW = 280;
/** The height a throw leaves the hand at (px). */
const HAND_HEIGHT = 22;

/** A thrown thing's flight: its velocity on the floor and up, how long it has been out, and whether it is done. */
export class ArrojableState extends Component {
  static ARRAY_SCHEMA = {
    vx: Float32Array,
    vy: Float32Array,
    vz: Float32Array,
    spin: Float32Array,
    outMs: Float32Array,
    done: Uint8Array,
    /** Who threw it (-1: the player, the default): an officer's grenade spares the town, the player's the allies. */
    owner: Int32Array,
  };
}

/**
 * Throw `Kind` (Granada, Molotov) from (fromX, fromY) to land at (toX, toY), or as far as MAX_THROW toward it. Up the
 * screen the floor is drawn SYN tall, so a throw's reach is measured on the floor, not on the screen.
 */
export function throwAt(Kind, fromX, fromY, toX, toY, owner = -1) {
  let dx = toX - fromX;
  let dy = (toY - fromY) / META.SYN;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance > MAX_THROW) {
    dx *= MAX_THROW / distance;
    dy *= MAX_THROW / distance;
  }
  // Longer throws fly longer and higher.
  const flightS = 0.35 + Math.min(distance, MAX_THROW) / 700;
  return Kind.spawn({
    x: fromX,
    y: fromY,
    vx: dx / flightS,
    vy: (dy * META.SYN) / flightS,
    vz: (GRAVITY * flightS) / 2 - HAND_HEIGHT / flightS,
    owner,
  });
}

/** A thing in flight: gravity on its height, its floor speed on its place, and onFloor when it reaches the floor. */
export class Arrojable extends GameObject {
  static components = [SpriteRenderer, ArrojableState];

  /** Its look: subclasses set a tint and a size of the white square. */
  static tint = 0xffffff;
  static scaleX = 0.4;
  static scaleY = 0.4;

  onSpawned({ vx = 0, vy = 0, vz = 0, owner = -1 } = {}) {
    const i = this.index;
    ArrojableState.owner[i] = owner;
    const Kind = this.constructor;
    SpriteRenderer.setSprite(i, 'square');
    this.spriteRenderer.tint = Kind.tint;
    this.spriteRenderer.scaleX = Kind.scaleX;
    this.spriteRenderer.scaleY = Kind.scaleY;
    Transform.setZ(i, HAND_HEIGHT);
    ArrojableState.vx[i] = vx;
    ArrojableState.vy[i] = vy;
    ArrojableState.vz[i] = vz;
    ArrojableState.spin[i] = (rng() < 0.5 ? -1 : 1) * (8 + rng() * 8);
    ArrojableState.outMs[i] = 0;
    ArrojableState.done[i] = 0;
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    if (ArrojableState.done[i] === 1) return;
    const dt = deltaTimeMs / 1000;
    ArrojableState.outMs[i] += deltaTimeMs;
    let z = Transform.z[i];
    if (z > 0 || ArrojableState.vz[i] > 0) {
      ArrojableState.vz[i] -= GRAVITY * dt;
      z += ArrojableState.vz[i] * dt;
      Transform.setRotation(i, Math.atan2(Transform.rotS[i], Transform.rotC[i]) + ArrojableState.spin[i] * dt);
    }
    this.x += ArrojableState.vx[i] * dt;
    this.y += ArrojableState.vy[i] * dt;
    if (z <= 0) {
      z = 0;
      Transform.setZ(i, 0);
      this.onFloor(i);
    } else {
      Transform.setZ(i, z);
    }
    if (ArrojableState.done[i] === 0) this.flying(i, dt);
  }

  /** It reached the floor (its height is 0 now; ArrojableState.vz the speed it came down at). */
  onFloor(_i) {}

  /** Each tick it is not done: what it does on the way (a fuse, a flame). */
  flying(_i, _dt) {}

  /** It is gone (its blast or its fire is out): no more ticks from it. */
  finish() {
    ArrojableState.done[this.index] = 1;
    this.despawn();
  }
}

// ---- the grenade ----

/** A grenade's fuse (ms from the throw). */
const FUSE_MS = 2200;
/** It bounces when it comes down faster than this (px/s), keeping this share of its fall; and its floor speed keeps a share. */
const BOUNCE_SPEED = 40;
const BOUNCE_KEEP = 0.45;
const BOUNCE_ROLL = 0.55;
/** Rolling on the floor it keeps this share of its speed a second. */
const ROLL_KEEP_PER_S = 0.08;
/** Its blast. */
export const GRENADE_BLAST = { radius: 22, particles: 900 };

export class Granada extends Arrojable {
  static tint = 0x3d4a2a;
  static scaleX = 0.45;
  static scaleY = 0.55;

  onFloor(i) {
    const fall = -ArrojableState.vz[i];
    if (fall > BOUNCE_SPEED) {
      ArrojableState.vz[i] = fall * BOUNCE_KEEP;
      ArrojableState.vx[i] *= BOUNCE_ROLL;
      ArrojableState.vy[i] *= BOUNCE_ROLL;
      ArrojableState.spin[i] *= 0.6;
    } else {
      ArrojableState.vz[i] = 0;
    }
  }

  flying(i, dt) {
    if (Transform.z[i] === 0) {
      const keep = ROLL_KEEP_PER_S ** dt;
      ArrojableState.vx[i] *= keep;
      ArrojableState.vy[i] *= keep;
    }
    if (ArrojableState.outMs[i] < FUSE_MS) return;
    // The player's (no owner) spares the allies; an officer's the town, and is not the player's doing.
    const owner = ArrojableState.owner[this.index];
    const by = owner >= 0 ? owner : playerIndex();
    explosion(this.x, this.y, GRENADE_BLAST.radius, GRENADE_BLAST.particles, owner < 0, by);
    this.finish();
  }
}

// ---- the molotov and its fire ----

/** The burning rag on a molotov in flight. */
const RAG_FLAME = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 10 },
  vz: { min: 10, max: 40 },
  gravity: 0,
  lifespan: { min: 120, max: 260 },
  scale: { from: { min: 0.04, max: 0.07 }, to: 0.01 },
  tint: { min: 0xff7a10, max: 0xffd060 },
  alpha: { from: 0.9, to: 0 },
  unshaded: true,
});

export class Molotov extends Arrojable {
  static tint = 0x6b4f1d;
  static scaleX = 0.3;
  static scaleY = 0.75;

  onFloor(i) {
    ParticleEmitter.emitPreset(GLASS_BITS, this.x, this.y, 2, 14, 0, -1);
    Fuego.spawn({ x: this.x, y: this.y });
    ArrojableState.done[i] = 1;
    this.despawn();
  }

  flying(i) {
    ParticleEmitter.emitPreset(RAG_FLAME, this.x, this.y, Transform.z[i] + 4, 2);
  }
}

/** A fire's flames: they lick up from anywhere in it and burn out. */
const FLAMES = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 14 },
  vz: { min: 25, max: 70 },
  gravity: -20,
  lifespan: { min: 250, max: 650 },
  scale: { from: { min: 0.08, max: 0.16 }, to: 0.02 },
  tint: { min: 0xff5a00, max: 0xffc040 },
  alpha: { from: { min: 0.7, max: 1 }, to: 0 },
  unshaded: true,
});

/** Its smoke, dark, rising slowly. */
const FIRE_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 10 },
  z: { min: 20, max: 40 },
  vz: { min: 20, max: 45 },
  gravity: 0,
  lifespan: { min: 1200, max: 2200 },
  scale: { from: { min: 0.12, max: 0.2 }, to: { min: 0.4, max: 0.6 } },
  tint: { min: 0x1e1e1e, max: 0x505050 },
  alpha: { from: { min: 0.25, max: 0.4 }, to: 0 },
});

/** A fire's state: how long it has left (ms), and the time to its next look for people in it. */
export class FuegoState extends Component {
  static ARRAY_SCHEMA = {
    leftMs: Float32Array,
    burnInMs: Float32Array,
  };
}

/** How long a fire burns (ms), how far it reaches (px on the floor, across the screen), and how often it burns people (ms). */
const FIRE_MS = 7000;
const FIRE_RADIUS = 30;
const BURN_EVERY_MS = 150;

/** A molotov's fire on the floor: flames, smoke and its light; whoever stands in it catches fire (quemados.js). */
export class Fuego extends GameObject {
  static components = [LightEmitter, FuegoState];

  onSpawned() {
    const i = this.index;
    FuegoState.leftMs[i] = FIRE_MS;
    FuegoState.burnInMs[i] = 0;
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8a30;
    LightEmitter.radius[i] = 320;
    LightEmitter.brightness[i] = 1;
    LightEmitter.elevation[i] = 18;
    LightEmitter.castShadows[i] = 0;
    // Its flames (flamas.js): drawn fire over the puddle, each its own size and pace.
    floorFire(this.x, this.y, FIRE_RADIUS * 0.85, 8, FIRE_MS);
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    const left = (FuegoState.leftMs[i] -= deltaTimeMs);
    if (left <= 0) {
      this.despawn();
      return;
    }
    // It burns down over its last second and a half.
    const strength = Math.min(1, left / 1500);
    LightEmitter.brightness[i] = strength * (0.75 + rng() * 0.4);
    for (let k = 0; k < Math.ceil(2 * strength); k++) {
      const angle = rng() * Math.PI * 2;
      const reach = Math.sqrt(rng()) * FIRE_RADIUS;
      ParticleEmitter.emitPreset(FLAMES, this.x + Math.cos(angle) * reach, this.y + Math.sin(angle) * reach * META.SYN, 0, 1);
    }
    if (rng() < 0.35 * strength) ParticleEmitter.emitPreset(FIRE_SMOKE, this.x, this.y, 30, 1);
    FuegoState.burnInMs[i] -= deltaTimeMs;
    if (FuegoState.burnInMs[i] > 0) return;
    FuegoState.burnInMs[i] = BURN_EVERY_MS;
    this.burn();
  }

  /** Whoever of the barrio's people is in the fire catches fire. */
  burn() {
    const nearCount = Math.min(FIRE_NEAR.length, Grid.overlapCircle(this.x, this.y, FIRE_RADIUS, FIRE_NEAR));
    const near = FIRE_NEAR;
    for (let k = 0; k < nearCount; k++) {
      const other = near[k];
      if (PersonaState.person[other] !== 1 || !GameObject.is(other, Civil)) continue;
      const dy = (Transform.y[other] - this.y) / META.SYN;
      const dx = Transform.x[other] - this.x;
      if (dx * dx + dy * dy <= FIRE_RADIUS * FIRE_RADIUS) ignite(other);
    }
  }
}

// shots.js: what the weapons leave in the world for a while: rockets, grenades, molotovs, bolas and mines (Shot), the
// fires (Fire), and the knives that circle the hero (Blade, moved by arsenal.js).

import { FIRE_SMOKE, FLAMES, ROCKET_FLAME, ROCKET_SMOKE, blast } from './effects.js';
import { CAUSE, hurtCop } from './cops.js';
import { cropsAt, flatten } from './crops.js';
import { COPS_MASK, FLOOR_Y, HEIGHT_Y, QUERY_BIT, SOLIDS_MASK } from './params.js';
import { heroIndex, playing } from './run.js';

const {
  Component, GameObject, Grid, LightEmitter, ParticleEmitter, Ray, ShadowCaster, SoundManager, SpriteRenderer, Time, Transform,
  rng,
} = WEED;

export const SHOT = Object.freeze({ ROCKET: 0, GRENADE: 1, MOLOTOV: 2, BOLAS: 3, MINE: 4 });
const LOOKS = [
  { picture: '_white', tint: 0x4a5530, x: 0.95, y: 0.32 },
  { picture: '_whiteCircle', tint: 0x3d4a2a, x: 0.6, y: 0.7 },
  { picture: '_white', tint: 0x6b4f1d, x: 0.4, y: 0.95 },
  { picture: 'bolas', tint: 0xffffff, x: 0.85, y: 0.85 },
  { picture: 'mine', tint: 0xffffff, x: 0.72, y: 0.72 },
];
const GRAVITY = 700;
const FUSE_MS = 900;
const MINE_ARMS_MS = 500;
export const ROCKET_SPEED = 520;
const BOLAS_SPEED = 330;
const _near = new Int32Array(2048);

export class ShotState extends Component {
  static ARRAY_SCHEMA = {
    kind: Uint8Array,
    ms: Float32Array,
    lastMs: Float32Array,
    vx: Float32Array, // px/s
    vy: Float32Array,
    vz: Float32Array,
    damage: Float32Array,
    area: Float32Array,
    spin: Float32Array,
    range: Float32Array,
  };
}

const byBlast = (i, damage, kickX, kickY) => hurtCop(i, damage, kickX, kickY, CAUSE.BLAST);

/** When each cop was last hit by a bola or a knife on this thread (Time.simNowMs): one hit a pass. */
let lastHit = new Float64Array(0);
export function hitAgain(i, everyMs) {
  if (lastHit.length < Transform.active.length) lastHit = new Float64Array(Transform.active.length).fill(-1e9);
  const now = Time.simNowMs;
  if (now - lastHit[i] < everyMs) return false;
  lastHit[i] = now;
  return true;
}

export class Shot extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, ShotState];

  onSpawned({ kind = SHOT.ROCKET, vx = 0, vy = 0, vz = 0, height = 0, damage = 10, area = 20, range = 300, lastMs = 3000 } = {}) {
    const i = this.index;
    const look = LOOKS[kind];
    SpriteRenderer.setSprite(i, look.picture);
    SpriteRenderer.setAnchor(i, 0.5, kind === SHOT.MINE ? 0.8 : 0.5);
    SpriteRenderer.setTint(i, look.tint);
    SpriteRenderer.setScale(i, look.x, look.y);
    Transform.setRotation(i, kind === SHOT.ROCKET ? Math.atan2(vy, vx) : 0);
    Transform.setZ(i, height);
    ShotState.kind[i] = kind;
    ShotState.ms[i] = 0;
    ShotState.lastMs[i] = lastMs;
    ShotState.vx[i] = vx;
    ShotState.vy[i] = vy;
    ShotState.vz[i] = vz;
    ShotState.damage[i] = damage;
    ShotState.area[i] = area;
    ShotState.range[i] = range;
    ShotState.spin[i] = 9 + rng() * 6;
  }

  static tickAll(list, count, dtRatio) {
    if (!playing()) return;
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      ShotState.ms[i] += ms;
      const kind = ShotState.kind[i];
      if (kind === SHOT.ROCKET) rocket(i, s);
      else if (kind === SHOT.BOLAS) bolas(i, s);
      else if (kind === SHOT.MINE) mine(i);
      else thrown(i, s, kind);
    }
  }
}

function goOff(i) {
  blast(Transform.x[i], Transform.y[i], ShotState.area[i], ShotState.damage[i], byBlast);
  Shot.despawn(i);
}

function rocket(i, s) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const vx = ShotState.vx[i];
  const vy = ShotState.vy[i];
  const ux = vx / ROCKET_SPEED;
  const uy = vy / ROCKET_SPEED;
  const z = Transform.z[i];
  ParticleEmitter.emitPreset(ROCKET_FLAME, x - ux * 5, y - uy * 5 - z * HEIGHT_Y, 0, 2, -ux, -uy);
  ParticleEmitter.emitPreset(ROCKET_SMOKE, x - ux * 7, y - uy * 7, z, 2, -ux, -uy);
  const step = ROCKET_SPEED * s;
  const hitsCop = Grid.overlapCircle(x, y, 7, _near, COPS_MASK, QUERY_BIT) > 0;
  const hitsWall = Ray.castDir(x, y, ux, uy, step + 4, SOLIDS_MASK, QUERY_BIT) >= 0;
  if (hitsCop || hitsWall || ShotState.ms[i] * ROCKET_SPEED > ShotState.range[i] * 1000) goOff(i);
  else Transform.setPosition(i, x + vx * s, y + vy * s);
}

/** A grenade bounces, rolls and goes off; a molotov breaks where it lands. */
function thrown(i, s, kind) {
  let vz = ShotState.vz[i] - GRAVITY * s;
  let z = Transform.z[i] + vz * s;
  const x = Transform.x[i] + ShotState.vx[i] * s;
  const y = Transform.y[i] + ShotState.vy[i] * s;
  Transform.setPosition(i, x, y);
  Transform.setRotation(i, (ShotState.ms[i] / 1000) * ShotState.spin[i]);
  if (z <= 0) {
    if (kind === SHOT.MOLOTOV) {
      setFire(x, y, ShotState.area[i], ShotState.damage[i], ShotState.lastMs[i]);
      SoundManager.play('burst', x, y);
      Shot.despawn(i);
      return;
    }
    z = 0;
    vz = vz < -60 ? -vz * 0.4 : 0;
    ShotState.vx[i] *= 0.55;
    ShotState.vy[i] *= 0.55;
    ShotState.spin[i] *= 0.6;
  } else if (kind === SHOT.MOLOTOV) {
    ParticleEmitter.emitPreset(FLAMES, x, y, z + 4, 1);
  }
  ShotState.vz[i] = vz;
  Transform.setZ(i, z);
  if (kind === SHOT.GRENADE && ShotState.ms[i] >= FUSE_MS) goOff(i);
}

/** Out as far as they reach, then back to the hero, through everyone both ways. */
function bolas(i, s) {
  const hero = heroIndex();
  const ms = ShotState.ms[i];
  const outMs = (ShotState.range[i] / BOLAS_SPEED) * 1000;
  let x = Transform.x[i];
  let y = Transform.y[i];
  if (ms < outMs) {
    x += ShotState.vx[i] * s;
    y += ShotState.vy[i] * s;
  } else {
    const dx = Transform.x[hero] - x;
    const dy = Transform.y[hero] - y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    if (d < 12 || ms > outMs * 6) {
      Shot.despawn(i);
      return;
    }
    x += (dx / d) * BOLAS_SPEED * 1.25 * s;
    y += (dy / d) * BOLAS_SPEED * 1.25 * s;
  }
  Transform.setPosition(i, x, y);
  Transform.setRotation(i, (ms / 1000) * 17);
  const area = ShotState.area[i];
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, area, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const cop = _near[k];
    if (!hitAgain(cop, 260)) continue;
    const dx = Transform.x[cop] - x;
    const dy = Transform.y[cop] - y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    hurtCop(cop, ShotState.damage[i], (dx / d) * 150, (dy / d) * 150, CAUSE.BLADE);
  }
  if ((Math.floor(ms / 50) & 1) === 0) flatten(x, y, area * 0.7);
}

function mine(i) {
  const ms = ShotState.ms[i];
  if (ms < MINE_ARMS_MS) return;
  if (ms > ShotState.lastMs[i] || Grid.overlapCircle(Transform.x[i], Transform.y[i], 11, _near, COPS_MASK, QUERY_BIT) > 0) {
    goOff(i);
    return;
  }
  // Its light blinks.
  SpriteRenderer.setTint(i, Math.floor(ms / 350) % 2 === 0 ? 0xffffff : 0xffb0a0);
}

// ---- fire ----

export class FireState extends Component {
  static ARRAY_SCHEMA = {
    ms: Float32Array,
    lastMs: Float32Array,
    hurtMs: Float32Array,
    damage: Float32Array,
    area: Float32Array,
    size: Float32Array,
    phase: Float32Array,
    age: Uint8Array, // how many fires it comes from: a spreading one weakens
  };
}
const FIRE_HURTS_MS = 250;
const FADE_MS = 500;
const SPREADS = 5;

/** Flames on the floor: they burn whoever stands in them, and in the crops they spread. */
export class Fire extends GameObject {
  static components = [SpriteRenderer, LightEmitter, FireState];

  onSpawned({ damage = 5, area = 22, lastMs = 3000, size = 1, age = 0 } = {}) {
    const i = this.index;
    FireState.ms[i] = 0;
    FireState.lastMs[i] = lastMs;
    FireState.hurtMs[i] = rng() * FIRE_HURTS_MS;
    FireState.damage[i] = damage;
    FireState.area[i] = area;
    FireState.size[i] = (0.19 + rng() * 0.09) * size;
    FireState.phase[i] = rng() * Math.PI * 2;
    FireState.age[i] = age;
    SpriteRenderer.setSpritesheet(i, 'fire');
    SpriteRenderer.setAnimation(i, 'fire');
    SpriteRenderer.setAnimationSpeed(i, 0.8 + rng() * 0.5);
    SpriteRenderer.setAnchor(i, 0.5, 0.92);
    SpriteRenderer.setUnshaded(i, true);
    SpriteRenderer.setScale(i, 0.01, 0.01);
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8a30;
    LightEmitter.radius[i] = 190;
    LightEmitter.brightness[i] = 0;
    LightEmitter.elevation[i] = 20;
    LightEmitter.castShadows[i] = 0;
  }

  static tickAll(list, count, dtRatio) {
    if (!playing()) return;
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
  const strength = Math.min(1, age / 200, left / FADE_MS);
  const t = Time.simNowMs * 0.001 + FireState.phase[i];
  const size = FireState.size[i] * strength * (1 + Math.sin(t * 9.1) * 0.07);
  SpriteRenderer.setScale(i, FireState.phase[i] > Math.PI ? -size : size, size * (1 + Math.sin(t * 6.3) * 0.08));
  LightEmitter.brightness[i] = strength * (0.5 + Math.sin(t * 17) * 0.1);
  if (rng() < 0.3) ParticleEmitter.emitPreset(FLAMES, x + (rng() - 0.5) * 16, y + 1, 2 + rng() * 12, 1);
  if (rng() < 0.05) ParticleEmitter.emitPreset(FIRE_SMOKE, x, y, 14, 1);
  if ((FireState.hurtMs[i] -= ms) > 0) return;
  FireState.hurtMs[i] = FIRE_HURTS_MS;
  const area = FireState.area[i];
  const found = Math.min(_near.length, Grid.overlapCircle(x, y, area, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < found; k++) hurtCop(_near[k], FireState.damage[i], 0, 0, CAUSE.FIRE);
  flatten(x, y, area * 0.8, true);
  // Dry crops catch.
  if (FireState.age[i] >= SPREADS || age < 500 || rng() > 0.34) return;
  const angle = rng() * Math.PI * 2;
  const sx = x + Math.cos(angle) * area * 1.5;
  const sy = y + Math.sin(angle) * area * 1.5 * FLOOR_Y;
  if (cropsAt(sx, sy, 9)) {
    Fire.spawn({ x: sx, y: sy, damage: FireState.damage[i] * 0.85, area, lastMs: 2600, size: 0.85, age: FireState.age[i] + 1 });
  }
}

/** A pool of fire `radius` px wide round (x, y). */
export function setFire(x, y, radius, damage, lastMs) {
  const flames = Math.min(12, Math.max(3, Math.round((radius * radius) / 260)));
  for (let k = 0; k < flames; k++) {
    const reach = Math.sqrt((k + 0.3) / flames) * radius * 0.8;
    const angle = k * 2.4 + rng() * 0.6;
    Fire.spawn({
      x: x + Math.cos(angle) * reach, y: y + Math.sin(angle) * reach * FLOOR_Y,
      damage, area: Math.max(14, radius * 0.45), lastMs: lastMs * (0.75 + rng() * 0.35),
    });
  }
}

// ---- the knives ----

/** One of the knives round the hero; arsenal.js moves them all. */
export class Blade extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned() {
    SpriteRenderer.setSprite(this.index, 'knife');
    SpriteRenderer.setAnchor(this.index, 0.5, 0.5);
    SpriteRenderer.setScale(this.index, 0.95, 0.95);
    Transform.setZ(this.index, 13);
  }
}

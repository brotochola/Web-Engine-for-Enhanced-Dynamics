// shots.js: what the towers and the player leave in the world for a while: shells, saw blades and fires.

import { blast } from '../survivorsScene/effects.js';
import { flatten } from '../survivorsScene/crops.js';
import { feedFire } from '../mistyFieldScene/mist.js';
import { CAUSE, CopState, hurtCop } from './cops.js';
import { COPS_MASK, FLOOR_Y, QUERY_BIT } from './params.js';

const { Component, GameObject, Grid, LightEmitter, ShadowCaster, SpriteRenderer, Time, Transform, rng } = WEED;

const _near = new Int32Array(4096);
const byBlast = (i, damage, kickX, kickY) => hurtCop(i, damage, kickX, kickY, CAUSE.BLAST);

/** A blast that hurts and throws the police: Cops & Crops', with no bodies of a physics engine to push. */
export function explode(x, y, radius, damage) {
  blast(x, y, radius, damage, byBlast, false);
}

export const SHOT = Object.freeze({ SHELL: 0, SAW: 1 });
const GRAVITY = 700;
const SAW_SPEED = 340;
const SAW_AGAIN_MS = 260;

export class ShotState extends Component {
  static ARRAY_SCHEMA = {
    kind: Uint8Array,
    ms: Float32Array,
    outMs: Float32Array, // a saw blade turns back after this
    vx: Float32Array, // px/s
    vy: Float32Array,
    vz: Float32Array,
    fromX: Float32Array,
    fromY: Float32Array,
    damage: Float32Array,
    area: Float32Array,
  };
}

/** When each cop was last cut by a blade on this thread (Time.simNowMs): one cut a pass. */
let lastCut = new Float64Array(0);
function cutAgain(i) {
  if (lastCut.length < Transform.active.length) lastCut = new Float64Array(Transform.active.length).fill(-1e9);
  const now = Time.simNowMs;
  if (now - lastCut[i] < SAW_AGAIN_MS) return false;
  lastCut[i] = now;
  return true;
}

export class Shot extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, ShotState];

  onSpawned({ kind = SHOT.SHELL, vx = 0, vy = 0, vz = 0, height = 0, damage = 10, area = 20, outMs = 900 } = {}) {
    const i = this.index;
    const shell = kind === SHOT.SHELL;
    SpriteRenderer.setSprite(i, shell ? '_white' : 'saw');
    SpriteRenderer.setAnchor(i, 0.5, 0.5);
    SpriteRenderer.setTint(i, shell ? 0x4a5530 : 0xffffff);
    const size = shell ? 1 : (area * 2.1) / 64;
    SpriteRenderer.setScale(i, shell ? 1.1 : size, shell ? 0.7 : size);
    Transform.setZ(i, height);
    ShotState.kind[i] = kind;
    ShotState.ms[i] = 0;
    ShotState.outMs[i] = outMs;
    ShotState.vx[i] = vx;
    ShotState.vy[i] = vy;
    ShotState.vz[i] = vz;
    ShotState.fromX[i] = Transform.x[i];
    ShotState.fromY[i] = Transform.y[i];
    ShotState.damage[i] = damage;
    ShotState.area[i] = area;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      ShotState.ms[i] += ms;
      if (ShotState.kind[i] === SHOT.SHELL) shell(i, ms * 0.001);
      else saw(i, ms * 0.001);
    }
  }
}

function shell(i, s) {
  const vz = ShotState.vz[i] - GRAVITY * s;
  const z = Transform.z[i] + vz * s;
  const x = Transform.x[i] + ShotState.vx[i] * s;
  const y = Transform.y[i] + ShotState.vy[i] * s;
  Transform.setPosition(i, x, y);
  ShotState.vz[i] = vz;
  if (z <= 0) {
    explode(x, y, ShotState.area[i], ShotState.damage[i]);
    Shot.despawn(i);
    return;
  }
  Transform.setZ(i, z);
  Transform.setRotation(i, Math.atan2(ShotState.vy[i] - vz, ShotState.vx[i]));
}

/** What a shell needs to come down on (x, y) in `seconds`, thrown from `height`. */
export function lob(fromX, fromY, height, x, y, seconds, damage, area) {
  Shot.spawn({
    kind: SHOT.SHELL, x: fromX, y: fromY, height, damage, area,
    vx: (x - fromX) / seconds, vy: (y - fromY) / seconds, vz: (GRAVITY * seconds) / 2 - height / seconds,
  });
}

/** Along the floor as far as it reaches, then back to its thresher, through everyone both ways. */
function saw(i, s) {
  const ms = ShotState.ms[i];
  const outMs = ShotState.outMs[i];
  let x = Transform.x[i];
  let y = Transform.y[i];
  if (ms < outMs) {
    x += ShotState.vx[i] * s;
    y += ShotState.vy[i] * s;
  } else {
    const dx = ShotState.fromX[i] - x;
    const dy = ShotState.fromY[i] - y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    if (d < 16 || ms > outMs * 5) {
      Shot.despawn(i);
      return;
    }
    x += (dx / d) * SAW_SPEED * 1.2 * s;
    y += (dy / d) * SAW_SPEED * 1.2 * s;
  }
  Transform.setPosition(i, x, y);
  Transform.setZ(i, 9);
  Transform.setRotation(i, (ms / 1000) * 26);
  const area = ShotState.area[i];
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, area, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const cop = _near[k];
    if (CopState.alive[cop] !== 1 || !cutAgain(cop)) continue;
    const dx = Transform.x[cop] - x;
    const dy = Transform.y[cop] - y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    hurtCop(cop, ShotState.damage[i], (dx / d) * 120, (dy / d) * 120, CAUSE.BLADE);
  }
  if ((Math.floor(ms / 60) & 1) === 0) flatten(x, y, area * 0.7);
}

export const sawSpeed = SAW_SPEED;

// ---- fire ----

export class FireState extends Component {
  static ARRAY_SCHEMA = {
    ms: Float32Array, lastMs: Float32Array, hurtMs: Float32Array, damage: Float32Array, area: Float32Array, feedMs: Float32Array,
    phase: Float32Array,
  };
}
const FIRE_HURTS_MS = 250;
const FADE_MS = 500;
/** Misty Field's camp fire, with a share of its smoke: many burn side by side. */
const FEED_MS = 190;
const SMOKE = 0.12;

/** Flames on the floor: they burn whoever walks through them. */
export class Fire extends GameObject {
  static components = [LightEmitter, FireState];

  onSpawned({ damage = 5, area = 22, lastMs = 3000 } = {}) {
    const i = this.index;
    FireState.ms[i] = 0;
    FireState.lastMs[i] = lastMs;
    FireState.hurtMs[i] = rng() * FIRE_HURTS_MS;
    FireState.damage[i] = damage;
    FireState.area[i] = area;
    FireState.feedMs[i] = rng() * FEED_MS;
    FireState.phase[i] = rng() * Math.PI * 2;
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8a3c;
    LightEmitter.radius[i] = 230;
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
  const strength = Math.min(1, age / 200, left / FADE_MS);
  const t = Time.simNowMs * 0.001 + FireState.phase[i];
  LightEmitter.brightness[i] = strength * (0.75 + Math.sin(t * 11) * 0.1 + Math.sin(t * 27) * 0.05);
  if ((FireState.feedMs[i] -= ms) <= 0) {
    FireState.feedMs[i] = FEED_MS;
    if (rng() < strength) feedFire(x + (rng() - 0.5) * 12, y + (rng() - 0.5) * 6, SMOKE);
  }
  if ((FireState.hurtMs[i] -= ms) > 0) return;
  FireState.hurtMs[i] = FIRE_HURTS_MS;
  const area = FireState.area[i];
  const found = Math.min(_near.length, Grid.overlapCircle(x, y, area, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < found; k++) hurtCop(_near[k], FireState.damage[i], 0, 0, CAUSE.FIRE);
  flatten(x, y, area * 0.8, true);
}

/** A pool of fire `radius` px wide round (x, y). */
export function setFire(x, y, radius, damage, lastMs) {
  const flames = Math.min(9, Math.max(2, Math.round((radius * radius) / 420)));
  for (let k = 0; k < flames; k++) {
    const reach = Math.sqrt((k + 0.3) / flames) * radius * 0.8;
    const angle = k * 2.4 + rng() * 0.6;
    Fire.spawn({
      x: x + Math.cos(angle) * reach, y: y + Math.sin(angle) * reach * FLOOR_Y,
      damage, area: Math.max(14, radius * 0.45), lastMs: lastMs * (0.75 + rng() * 0.35),
    });
  }
}

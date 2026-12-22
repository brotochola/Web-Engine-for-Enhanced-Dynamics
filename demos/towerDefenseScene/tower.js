// tower.js: the towers at work. The page builds, upgrades and sells them (building.js); each logic worker runs its share.
// Every tower holds its target for a moment, so a crowd of thousands is not looked through at each shot.

import {
  BLUE, JET, JET_CORE, JET_LIGHT, MUZZLE, RED, VIOLET, drawBeam, drawOrbital, drawSparks,
} from '../survivorsScene/effects.js';
import { flatten } from '../survivorsScene/crops.js';
import { CAUSE, CopState, hurtCop, soak } from './cops.js';
import { COPS_MASK, HEIGHT_Y, QUERY_BIT } from './params.js';
import { LEFT, cellAt } from './route.js';
import { lob, SHOT, Shot, sawSpeed, setFire } from './shots.js';
import { playing } from './siege.js';
import { GROWN, TOWERS, TOWER_SCALE, towerStats } from './towers.js';

const {
  BulletPool, Collider, Component, Flash, GameObject, Grid, LightEmitter, ParticleEmitter, ShadowCaster, SoundManager,
  SpriteRenderer, Sun, Transform, rng,
} = WEED;

const TAU = Math.PI * 2;
const BULLET_SPEED = 700;
const HOLD_MS = 450;
/** How far up a cop is hit, px of screen. */
const CHEST = 12;
const _near = new Int32Array(8192);

export class TowerState extends Component {
  static ARRAY_SCHEMA = {
    kind: Uint8Array, // in TOWERS
    level: Uint8Array, // the page writes it
    shown: Uint8Array, // the level its picture and numbers are of
    waitMs: Float32Array, // till it attacks again
    goingMs: Float32Array, // how long this attack has lasted
    holdMs: Float32Array, // till it looks for another target
    target: Int32Array,
    side: Int8Array, // -1 aims left, as its picture; 1 mirrored
    turn: Float32Array, // the windmill's angle
    lampAt: Float32Array,
  };
}

/** The numbers of every tower at every level, worked out once. */
const NUMBERS = TOWERS.map((tower, k) => tower.count.map((count, up) => towerStats(k, up + 1)));

export class Tower extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, Collider, LightEmitter, TowerState];

  onSpawned({ kind = 0, level = 1 } = {}) {
    const i = this.index;
    TowerState.kind[i] = kind;
    TowerState.level[i] = level;
    TowerState.shown[i] = 0;
    TowerState.waitMs[i] = 250;
    TowerState.goingMs[i] = 0;
    TowerState.holdMs[i] = 0;
    TowerState.target[i] = -1;
    TowerState.side[i] = -1;
    TowerState.turn[i] = rng() * TAU;
    TowerState.lampAt[i] = 0.12 + rng() * 0.2;
    Collider.visualRange[i] = 0;
    Collider.setRadius(i, 20);
    LightEmitter.color[i] = 0xffc070;
    LightEmitter.radius[i] = 330;
    LightEmitter.elevation[i] = 46;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.active[i] = 1;
    wear(i);
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const go = playing();
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (TowerState.shown[i] !== TowerState.level[i]) wear(i);
      LightEmitter.brightness[i] = Sun.nightFactor > TowerState.lampAt[i] ? 0.9 : 0;
      if (go) FIRE[TowerState.kind[i]](i, NUMBERS[TowerState.kind[i]][TowerState.level[i] - 1], ms);
    }
  }
}

/** Puts on the picture of its level. */
function wear(i) {
  const level = TowerState.level[i];
  const tower = TOWERS[TowerState.kind[i]];
  TowerState.shown[i] = level;
  SpriteRenderer.setSprite(i, `${tower.key}${level >= GROWN ? 2 : 1}`);
  SpriteRenderer.setAnchor(i, tower.anchor[0], tower.anchor[1]);
  SpriteRenderer.setScale(i, TOWER_SCALE * -TowerState.side[i], TOWER_SCALE);
}

/** Turns it to where it aims: `dx` > 0, to the right. */
function face(i, dx) {
  const side = dx > 0 ? 1 : -1;
  if (side === TowerState.side[i]) return;
  TowerState.side[i] = side;
  SpriteRenderer.setScale(i, TOWER_SCALE * -side, TOWER_SCALE);
}

/** Where its fire comes out, on the screen's plane, into _from. */
const _from = { x: 0, y: 0 };
function muzzle(i) {
  const [mx, my] = TOWERS[TowerState.kind[i]].muzzle;
  _from.x = Transform.x[i] - mx * TowerState.side[i];
  _from.y = Transform.y[i] + my;
  return _from;
}

// ---- whom it aims at ----

function inReach(i, cop, range) {
  if (cop < 0 || CopState.alive[cop] !== 1) return false;
  const dx = Transform.x[cop] - Transform.x[i];
  const dy = Transform.y[cop] - Transform.y[i];
  return dx * dx + dy * dy < range * range;
}

/** The cop nearest to the barn of those in reach (of a crowd, of a share of it); held for a moment. -1 for none. */
function leader(i, range, ms) {
  if ((TowerState.holdMs[i] -= ms) > 0 && inReach(i, TowerState.target[i], range)) return TowerState.target[i];
  const count = Math.min(_near.length, Grid.overlapCircle(Transform.x[i], Transform.y[i], range, _near, COPS_MASK, QUERY_BIT));
  const step = count > 400 ? Math.ceil(count / 400) : 1;
  let best = -1;
  let bestLeft = Infinity;
  for (let k = step > 1 ? Math.floor(rng() * step) : 0; k < count; k += step) {
    const cop = _near[k];
    if (CopState.alive[cop] !== 1) continue;
    const left = LEFT[cellAt(Transform.x[cop], Transform.y[cop])];
    if (left < bestLeft) {
      bestLeft = left;
      best = cop;
    }
  }
  TowerState.target[i] = best;
  // With nobody there it looks again a little later.
  TowerState.holdMs[i] = best < 0 ? 200 : HOLD_MS * (0.8 + rng() * 0.4);
  return best;
}

const _few = new Int32Array(2048);
/** Where they stand thickest, of a few places looked at: a cop in the middle of it. -1 with nobody in reach. */
function thickest(i, range, area) {
  const count = Math.min(_near.length, Grid.overlapCircle(Transform.x[i], Transform.y[i], range, _near, COPS_MASK, QUERY_BIT));
  let best = -1;
  let most = 0;
  for (let tries = 0; tries < 7 && count > 0; tries++) {
    const cop = _near[Math.floor(rng() * count)];
    if (CopState.alive[cop] !== 1) continue;
    const round = Grid.overlapCircle(Transform.x[cop], Transform.y[cop], area, _few, COPS_MASK, QUERY_BIT);
    if (round <= most) continue;
    most = round;
    best = cop;
  }
  return best;
}

/** Whether it attacks now: it has waited, and there is somebody. Waiting for somebody, it stays ready. */
function ready(i, ms) {
  return (TowerState.waitMs[i] -= ms) <= 0;
}
function rest(i, n) {
  TowerState.waitMs[i] = Math.max(TowerState.waitMs[i] + n.everyMs, n.everyMs * 0.5);
}

// ---- each tower ----

const FIRE = [];
const at = (key) => TOWERS.findIndex((tower) => tower.key === key);

const BULLET = { x: 0, y: 0, z: 18, vx: 0, vy: 0, damage: 1, lifespan: 1000, ownerId: -1 };
FIRE[at('scarecrow')] = (i, n, ms) => {
  if (!ready(i, ms)) return;
  const cop = leader(i, n.range, ms + n.everyMs);
  if (cop < 0) return;
  rest(i, n);
  const x = Transform.x[i];
  const y = Transform.y[i];
  face(i, Transform.x[cop] - x);
  const from = muzzle(i);
  // The floor under the muzzle: the bullet is drawn at its height over it.
  const fy = from.y + BULLET.z * HEIGHT_Y;
  const angle = Math.atan2(Transform.y[cop] + CopState.vy[cop] * 0.2 - fy, Transform.x[cop] + CopState.vx[cop] * 0.2 - from.x);
  for (let b = 0; b < n.count; b++) {
    const a = angle + (rng() - 0.5) * 0.09 + (b - (n.count - 1) / 2) * 0.05;
    const speed = BULLET_SPEED * (0.94 + rng() * 0.12);
    BULLET.x = from.x;
    BULLET.y = fy;
    BULLET.vx = Math.cos(a) * speed;
    BULLET.vy = Math.sin(a) * speed;
    BULLET.damage = n.damage;
    BULLET.lifespan = ((n.range + 60) / speed) * 1000;
    BULLET.ownerId = i;
    BulletPool.spawn(BULLET);
  }
  if (rng() < 0.6) Flash.spawnPreset(MUZZLE, from.x, fy, BULLET.z);
  if (rng() < 0.35) SoundManager.play('rifle', x, y);
};

/** Water: drops along the jet, and where it falls. */
const WATER = {
  flat: true,
  x: 0, y: 0, toX: 0, toY: 0,
  vx: { min: -16, max: 16 }, vy: { min: -22, max: 10 },
  count: 0,
  texture: '_whiteCircle',
  gravity: 260,
  lifespan: { min: 120, max: 420 },
  scale: { from: { min: 0.25, max: 0.7 }, to: 0.15 },
  tint: { min: 0x5a9ce0, max: 0xe8f6ff },
  alpha: { from: { min: 0.5, max: 0.9 }, to: 0 },
};
const SPLASH = ParticleEmitter.define({
  texture: '_whiteCircle',
  angleXY: { min: 0, max: TAU },
  speed: { min: 20, max: 130 },
  vz: { min: 40, max: 190 },
  gravity: 620,
  lifespan: { min: 300, max: 700 },
  scale: { from: { min: 0.2, max: 0.55 }, to: 0.1 },
  tint: { min: 0x6aa8e8, max: 0xf0faff },
  alpha: { from: { min: 0.5, max: 0.9 }, to: 0.1 },
});
FIRE[at('tank')] = (i, n, ms) => {
  // The jet is seen for the first part of its wait.
  if (TowerState.goingMs[i] > 0) {
    TowerState.goingMs[i] -= ms;
    const cop = TowerState.target[i];
    if (cop >= 0 && CopState.alive[cop] === 1) jet(i, Transform.x[cop], Transform.y[cop] - CHEST, n.count);
  }
  if (!ready(i, ms)) return;
  const cop = leader(i, n.range, ms + HOLD_MS * 2);
  if (cop < 0) return;
  rest(i, n);
  TowerState.goingMs[i] = 330;
  const x = Transform.x[cop];
  const y = Transform.y[cop];
  const dx = x - Transform.x[i];
  const dy = y - Transform.y[i];
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  face(i, dx);
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, n.area, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < count; k++) {
    soak(_near[k], n.lastMs);
    hurtCop(_near[k], n.damage, (dx / d) * 34, (dy / d) * 34, CAUSE.WATER);
  }
  ParticleEmitter.emitPreset(SPLASH, x, y, 8, Math.round(n.area * 1.3));
  if (rng() < 0.6) SoundManager.play('water', Transform.x[i], Transform.y[i]);
};
function jet(i, x, y, count) {
  const from = muzzle(i);
  WATER.x = from.x;
  WATER.y = from.y;
  WATER.toX = x + (rng() - 0.5) * 10;
  WATER.toY = y + (rng() - 0.5) * 8;
  WATER.count = 12 + 8 * count;
  ParticleEmitter.emit(WATER);
}

/** Up in the air (px of height), or the flames would stop on the floor as they start. */
const JET_Z = 20;
FIRE[at('grill')] = (i, n, ms) => {
  const cop = leader(i, n.range * 0.92, ms);
  if (cop < 0) return;
  const x = Transform.x[i];
  const y = Transform.y[i];
  let ux = Transform.x[cop] - x;
  let uy = Transform.y[cop] - y;
  const d = Math.sqrt(ux * ux + uy * uy) || 1;
  ux /= d;
  uy /= d;
  face(i, ux);
  // Down from the nozzle to the road.
  const from = muzzle(i);
  const tx = x + ux * n.range * 0.8 - from.x;
  const ty = y + uy * n.range * 0.8 - 8 - from.y;
  const td = Math.sqrt(tx * tx + ty * ty) || 1;
  const faster = Math.min(1.9, n.range / 135);
  const thick = n.damage > 4 ? 2 : 1;
  const fy = from.y + JET_Z * HEIGHT_Y;
  ParticleEmitter.withSpeedFactor(faster).emitPreset(JET_CORE, from.x, fy, JET_Z, 2 + thick, tx / td, ty / td);
  ParticleEmitter.withSpeedFactor(faster).emitPreset(JET, from.x, fy, JET_Z, 2 + 2 * thick, tx / td, ty / td);
  if (rng() < 0.5) ParticleEmitter.emitPreset(JET_LIGHT, from.x, fy, JET_Z, 1, tx / td, ty / td);
  if (!ready(i, ms)) return;
  rest(i, n);
  const count = Math.min(_near.length, Grid.overlapCircle(x + ux * n.range * 0.5, y + uy * n.range * 0.5, n.range * 0.5 + 12, _near, COPS_MASK, QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const c = _near[k];
    const dx = Transform.x[c] - x;
    const dy = Transform.y[c] - y;
    const along = dx * ux + dy * uy;
    if (along < 0 || along > n.range || Math.abs(dx * uy - dy * ux) > 9 + along * n.area) continue;
    hurtCop(c, n.damage, ux * 7, uy * 7, CAUSE.FIRE);
  }
  if (rng() < 0.07) setFire(x + ux * n.range * 0.85, y + uy * n.range * 0.85, 14, n.damage * 1.2, 1800);
};

FIRE[at('silo')] = (i, n, ms) => {
  if (!ready(i, ms)) return;
  let fired = false;
  const from = muzzle(i);
  const height = (Transform.y[i] - from.y) / HEIGHT_Y;
  for (let b = 0; b < n.count; b++) {
    const cop = thickest(i, n.range, n.area * 1.5);
    if (cop < 0) break;
    // Where they will be when it comes down.
    const flight = 0.95 + rng() * 0.25;
    face(i, Transform.x[cop] - Transform.x[i]);
    lob(from.x, Transform.y[i], height, Transform.x[cop] + CopState.vx[cop] * flight, Transform.y[cop] + CopState.vy[cop] * flight, flight, n.damage, n.area);
    fired = true;
  }
  if (!fired) {
    TowerState.waitMs[i] = 200;
    return;
  }
  rest(i, n);
  Flash.spawnPreset(MUZZLE, from.x, Transform.y[i], height);
  SoundManager.play('mortar', Transform.x[i], Transform.y[i]);
};

FIRE[at('thresher')] = (i, n, ms) => {
  if (!ready(i, ms)) return;
  const cop = leader(i, n.range, ms + n.everyMs);
  if (cop < 0) return;
  rest(i, n);
  const x = Transform.x[i];
  const y = Transform.y[i];
  const middle = Math.atan2(Transform.y[cop] - y, Transform.x[cop] - x);
  for (let b = 0; b < n.count; b++) {
    const angle = middle + (b - (n.count - 1) / 2) * 0.3;
    Shot.spawn({
      kind: SHOT.SAW, x, y: y + 2, vx: Math.cos(angle) * sawSpeed, vy: Math.sin(angle) * sawSpeed,
      damage: n.damage, area: n.area, outMs: ((n.range + 60) / sawSpeed) * 1000,
    });
  }
  if (rng() < 0.7) SoundManager.play('saw', x, y);
};

const _skip = new Set();
/** The living cop nearest to (x, y) within `radius` that _skip does not have; -1 for none. */
function nextOne(x, y, radius) {
  const count = Math.min(_few.length, Grid.overlapCircle(x, y, radius, _few, COPS_MASK, QUERY_BIT));
  let best = -1;
  let bestD2 = Infinity;
  for (let k = 0; k < count; k++) {
    const cop = _few[k];
    if (CopState.alive[cop] !== 1 || _skip.has(cop)) continue;
    const dx = Transform.x[cop] - x;
    const dy = Transform.y[cop] - y;
    // Not the one right beside: lightning takes strides.
    const d2 = dx * dx + dy * dy + (dx * dx + dy * dy < 500 ? 1e4 : 0);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = cop;
    }
  }
  return best;
}
FIRE[at('pole')] = (i, n, ms) => {
  if (!ready(i, ms)) return;
  let cop = leader(i, n.range, ms + n.everyMs);
  if (cop < 0) return;
  rest(i, n);
  const from = muzzle(i);
  let x = from.x;
  let y = from.y;
  _skip.clear();
  for (let jump = 0; jump < n.count && cop >= 0; jump++) {
    _skip.add(cop);
    const cx = Transform.x[cop];
    const cy = Transform.y[cop];
    bolt(x, y, cx, cy - CHEST, jump === 0 ? 5 : 3.4);
    if (jump < 8) drawSparks(cx, cy, 15, BLUE);
    hurtCop(cop, n.damage, (cx - x) * 0.6, (cy - y) * 0.3, CAUSE.LASER);
    x = cx;
    y = cy - CHEST;
    cop = nextOne(cx, cy, 95);
  }
  if (rng() < 0.7) SoundManager.play('zap', Transform.x[i], Transform.y[i]);
};
/** Lightning: a beam broken in a few places. */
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
    drawBeam(px, py, x, y, width, BLUE, 0.8);
    px = x;
    py = y;
  }
}

/** The windmill's beams start past its feet, and cut every CUT_MS. */
const CUT_MS = 60;
FIRE[at('windmill')] = (i, n, ms) => {
  // It starts with somebody in reach, and goes round for as long as it lasts.
  const going = TowerState.goingMs[i] > 0;
  if (!going) {
    if (!ready(i, ms)) return;
    if (leader(i, n.range, ms + HOLD_MS) < 0) return;
    TowerState.waitMs[i] = n.everyMs - n.lastMs;
    TowerState.goingMs[i] = n.lastMs;
    TowerState.holdMs[i] = 0;
    SoundManager.play('laser', Transform.x[i], Transform.y[i]);
  }
  TowerState.goingMs[i] -= ms;
  const before = TowerState.turn[i];
  TowerState.turn[i] = before + (ms / 1000) * 2.4;
  const cuts = (TowerState.holdMs[i] -= ms) <= 0;
  if (cuts) TowerState.holdMs[i] = CUT_MS;
  const x = Transform.x[i];
  const y = Transform.y[i];
  const from = muzzle(i);
  for (let b = 0; b < n.count; b++) {
    const angle = TowerState.turn[i] + (b / n.count) * TAU;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const ex = x + ux * n.range;
    const ey = y + uy * n.range;
    drawBeam(from.x, from.y, ex, ey - 6, n.area, RED, 0.34, true);
    if (rng() < 0.3) drawSparks(ex, ey, 4, RED);
    if (!cuts) continue;
    cut(x, y, ux, uy, n.range, n.area, n.damage);
  }
};

/** Everyone on a line from (x, y) along (ux, uy), and the crops: looked up in circles end to end. */
function cut(x, y, ux, uy, length, width, damage) {
  const step = 80;
  const radius = Math.sqrt((step / 2) ** 2 + width * width) + 4;
  for (let from = 0; from < length; from += step) {
    const mx = x + ux * (from + step / 2);
    const my = y + uy * (from + step / 2);
    const count = Math.min(_near.length, Grid.overlapCircle(mx, my, radius, _near, COPS_MASK, QUERY_BIT));
    for (let k = 0; k < count; k++) {
      const cop = _near[k];
      const dx = Transform.x[cop] - x;
      const dy = Transform.y[cop] - y;
      const along = dx * ux + dy * uy;
      if (along < from || along >= from + step || along > length) continue;
      if (Math.abs(dx * uy - dy * ux) > width + 6) continue;
      hurtCop(cop, damage, ux * 16, uy * 16, CAUSE.LASER);
      if (rng() < 0.12) drawSparks(Transform.x[cop], Transform.y[cop], 14, RED);
    }
    if (rng() < 0.5) flatten(mx + ux * (rng() - 0.5) * step, my + uy * (rng() - 0.5) * step, 9);
  }
}

FIRE[at('dish')] = (i, n, ms) => {
  if (!ready(i, ms)) return;
  let fired = false;
  for (let b = 0; b < n.count; b++) {
    const cop = thickest(i, n.range, n.area);
    if (cop < 0) break;
    fired = true;
    const x = Transform.x[cop];
    const y = Transform.y[cop];
    drawOrbital(x, y, n.area);
    const count = Math.min(_near.length, Grid.overlapCircle(x, y, n.area, _near, COPS_MASK, QUERY_BIT));
    for (let k = 0; k < count; k++) {
      const c = _near[k];
      const dx = Transform.x[c] - x;
      const dy = Transform.y[c] - y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      hurtCop(c, n.damage, (dx / d) * 240, (dy / d) * 240, CAUSE.LASER);
    }
    flatten(x, y, n.area, true);
    drawSparks(x, y, 2, VIOLET);
    SoundManager.play('orbital', x, y);
  }
  if (fired) rest(i, n);
  else TowerState.waitMs[i] = 250;
};

for (const [k, tower] of TOWERS.entries()) if (!FIRE[k]) throw new Error(`tower.js: ${tower.key} has no attack`);

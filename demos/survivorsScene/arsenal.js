// arsenal.js: how each weapon of catalog.js attacks. fireAll() runs every frame on the hero's thread, for the weapons the
// hero has: each waits its time, then goes off. The gun in hand, the laser and the flamethrower follow the pointer; the rest find
// their own targets.

import { WEAPONS, weaponIndex, weaponStats } from './catalog.js';
import { CAUSE, CopState, hurtCop } from './cops.js';
import { CREW_MOST, Mate, mateAims } from './crew.js';
import { flatten, mow } from './crops.js';
import {
  BLUE, GAS, GREEN, JET, JET_CORE, JET_LIGHT, MUZZLE, RED, SPURT, VIOLET, drawBeam, drawOrbital, drawSparks,
} from './effects.js';
import { COPS_MASK, FLOOR_Y, GUN_HEIGHT, HEIGHT_Y, QUERY_BIT, SOLIDS_MASK } from './params.js';
import { Run } from './run.js';
import { Blade, ROCKET_SPEED, SHOT, Shot, hitAgain, setFire } from './shots.js';

const { BulletPool, Flash, GameObject, Grid, Keyboard, ParticleEmitter, Ray, SoundManager, Time, Transform, rng } = WEED;

const TAU = Math.PI * 2;
const BULLET_SPEED = 640;
const CRITICAL = 2.5;
/** A bullet leaves this far ahead of the feet (px). */
const MUZZLE_PX = 13;

const _near = new Int32Array(4096);
const _beam = [];
/** ms till each weapon attacks again; and, of those that last a while, how long this attack has lasted. */
let wait = [];
let going = [];
let numbers = [];
let known = '';
let blades = [];
let mates = [];
let strikes = [];
let turned = 0;
let hurtIn = 0;

/** A new run: nothing loaded, nothing in the air. */
export function forgetArsenal() {
  wait = WEAPONS.map(() => 300);
  going = WEAPONS.map(() => 0);
  numbers = WEAPONS.map(() => null);
  known = '';
  blades = [];
  mates = [];
  strikes = [];
  turned = 0;
  hurtIn = 0;
}

/** The hero's weapons and upgrades changed: each weapon's numbers again, the knives and the crew it calls for. */
function learn(hero, stats) {
  const now = `${Run.weapons.join()}|${Run.upgrades.join()}|${hero.index}`;
  if (now === known) return;
  known = now;
  for (let k = 0; k < WEAPONS.length; k++) numbers[k] = Run.weapons[k] > 0 ? weaponStats(k, Run.weapons[k], stats) : null;
  keep(blades, Blade, numbers[K.blades]?.count ?? 0, () => ({ x: hero.x, y: hero.y }));
  keep(mates, Mate, Math.min(CREW_MOST, numbers[K.crew]?.count ?? 0), (place) => ({ x: hero.x + 10, y: hero.y + 6, place }));
  if (Run.inHand[0] < 0 || !numbers[Run.inHand[0]]) Run.inHand[0] = GUNS.find((k) => numbers[k]) ?? -1;
}

/** Brings `list` (entity indices of Class) to `count`. */
function keep(list, Class, count, config) {
  while (list.length < count) {
    const one = Class.spawn(config(list.length));
    if (!one) break;
    list.push(one.index);
  }
  while (list.length > count) GameObject.despawn(list.pop());
}

const K = Object.fromEntries(WEAPONS.map((weapon) => [weapon.key, weaponIndex(weapon.key)]));
const GUNS = WEAPONS.map((weapon, k) => (weapon.gun ? k : -1)).filter((k) => k >= 0);

export function fireAll(hero, stats, ms) {
  learn(hero, stats);
  if (Keyboard.isPressed('q')) swapGun();
  for (let k = 0; k < WEAPONS.length; k++) {
    const n = numbers[k];
    if (n) FIRE[k](hero, n, stats, ms, k);
  }
  dropStrikes(ms, stats);
}

/** Q: the next gun it has, in hand. */
function swapGun() {
  const owned = GUNS.filter((k) => numbers[k]);
  if (owned.length < 2) return;
  Run.inHand[0] = owned[(owned.indexOf(Run.inHand[0]) + 1) % owned.length];
}

/** Whether weapon `k` attacks now; then it waits its time again. */
function due(k, n, ms) {
  if ((wait[k] -= ms) > 0) return false;
  wait[k] = Math.max(wait[k] + n.everyMs, 0);
  return true;
}

/** The living cop nearest to (x, y) within `radius` that `skip` does not have; -1 for none. */
function nearest(x, y, radius, skip = null) {
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, radius, _near, COPS_MASK, QUERY_BIT));
  let best = -1;
  let bestD2 = Infinity;
  for (let k = 0; k < count; k++) {
    const i = _near[k];
    if (CopState.alive[i] !== 1 || skip?.has(i)) continue;
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = i;
    }
  }
  return best;
}

/** Any living cop within `radius` of (x, y), -1 for none. */
function anyCop(x, y, radius) {
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, radius, _near, COPS_MASK, QUERY_BIT));
  for (let tries = 0; tries < 6 && count > 0; tries++) {
    const i = _near[Math.floor(rng() * count)];
    if (CopState.alive[i] === 1) return i;
  }
  return -1;
}

const roll = (damage, stats) => (rng() < stats.critical ? damage * CRITICAL : damage);

const _aim = { x: 1, y: 0 };
/** Where a weapon points: the pointer for the one in hand, the nearest cop for another. False with nobody to shoot. */
function aimFor(k, hero, range) {
  if (k === Run.inHand[0] || !WEAPONS[k].gun) {
    _aim.x = Run.aimX[0];
    _aim.y = Run.aimY[0];
    return true;
  }
  const cop = nearest(hero.x, hero.y, Math.min(range, 330));
  if (cop < 0) return false;
  const dx = Transform.x[cop] - hero.x;
  const dy = Transform.y[cop] - hero.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  _aim.x = dx / d;
  _aim.y = dy / d;
  return true;
}

// ---- bullets ----

const BULLET = { x: 0, y: 0, z: GUN_HEIGHT, vx: 0, vy: 0, damage: 1, lifespan: 1000, ownerId: -1 };

function bullet(x, y, angle, n, stats, ownerId) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const speed = BULLET_SPEED * (0.94 + rng() * 0.12);
  BULLET.x = x + c * MUZZLE_PX;
  BULLET.y = y + s * MUZZLE_PX;
  BULLET.vx = c * speed;
  BULLET.vy = s * speed;
  BULLET.damage = roll(n.damage, stats);
  BULLET.lifespan = (n.range / speed) * 1000;
  BULLET.ownerId = ownerId;
  BulletPool.spawn(BULLET);
}

function gun(sound) {
  return (hero, n, stats, ms, k) => {
    if (!due(k, n, ms) || !aimFor(k, hero, n.range)) return;
    const angle = Math.atan2(_aim.y, _aim.x);
    for (let b = 0; b < n.count; b++) {
      // Side by side when they are few; a fan when the gun scatters.
      const fan = n.count > 1 ? (b / (n.count - 1) - 0.5) * Math.max(n.spread * 2, 0.055 * n.count) : 0;
      bullet(hero.x, hero.y, angle + fan + (rng() - 0.5) * n.spread * 0.7, n, stats, hero.index);
    }
    bang(hero, sound);
  };
}

function bang(hero, sound) {
  Flash.spawnPreset(MUZZLE, hero.x + _aim.x * MUZZLE_PX, hero.y + _aim.y * MUZZLE_PX, GUN_HEIGHT);
  SoundManager.play(sound, hero.x, hero.y);
}

// ---- lines: the beams, and the rounds that go through ----

const byAlong = (a, b) => a.along - b.along;

/**
 * The living cops on a line from (x, y) along (ux, uy), `length` px long and `width` either side, nearest first, into
 * _beam ({ i, along }). Looked up in circles end to end; each cop belongs to the one its place on the line falls in.
 */
function onLine(x, y, ux, uy, length, width) {
  _beam.length = 0;
  const step = 90;
  const radius = Math.sqrt((step / 2) ** 2 + width * width) + 2;
  for (let from = 0; from < length; from += step) {
    const mid = from + step / 2;
    const count = Math.min(_near.length, Grid.overlapCircle(x + ux * mid, y + uy * mid, radius, _near, COPS_MASK, QUERY_BIT));
    for (let k = 0; k < count; k++) {
      const i = _near[k];
      const dx = Transform.x[i] - x;
      const dy = Transform.y[i] - y;
      const along = dx * ux + dy * uy;
      if (along < from || along >= from + step || along > length) continue;
      if (Math.abs(dx * uy - dy * ux) > width + 5 || CopState.alive[i] !== 1) continue;
      _beam.push({ i, along });
    }
  }
  return _beam;
}

/** How far a beam goes before a wall or a trunk stops it. */
function clearTo(x, y, ux, uy, length) {
  const hit = Ray.castDir(x, y, ux, uy, length, SOLIDS_MASK, QUERY_BIT);
  return hit >= 0 ? hit : length;
}

/**
 * A laser: drawn as particles along the line, cutting everyone on it and the crops under it. `thick`: how full the beam
 * is drawn; `held`: a beam that stays on, drawn every frame (one that does no harm this frame is drawn all the same).
 */
function laser(x, y, ux, uy, length, width, damage, stats, colour, thick = 1, held = false) {
  const reach = clearTo(x, y, ux, uy, length);
  const lift = GUN_HEIGHT * HEIGHT_Y * 0.8;
  drawBeam(x + ux * 9, y + uy * 9 - lift, x + ux * reach, y + uy * reach - lift, width, colour, thick, held);
  if (reach < length && (!held || rng() < 0.3)) drawSparks(x + ux * reach, y + uy * reach, GUN_HEIGHT, colour);
  if (damage <= 0) return;
  const kick = held ? 25 : 60;
  const hits = onLine(x, y, ux, uy, reach, width);
  for (let k = 0; k < hits.length; k++) {
    const { i } = hits[k];
    hurtCop(i, roll(damage, stats), ux * kick, uy * kick, CAUSE.LASER);
    if (k < 12) drawSparks(Transform.x[i], Transform.y[i], 14, colour);
  }
  mow(x, y, ux, uy, reach, Math.max(6, width));
}

// ---- each weapon ----

const FIRE = [];

FIRE[K.pistol] = gun('pistol');
FIRE[K.shotgun] = gun('shotgun');
FIRE[K.ak47] = gun('rifle');

/** The M16's rounds hit everyone in line at once, up to `pierce` of them. */
const TRACE = { low: 0xffd060, high: 0xfff2b0 };
FIRE[K.m16] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms) || !aimFor(k, hero, n.range)) return;
  const middle = Math.atan2(_aim.y, _aim.x);
  for (let b = 0; b < n.count; b++) {
    const angle = middle + (b - (n.count - 1) / 2) * 0.09;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    let reach = clearTo(hero.x, hero.y, ux, uy, n.range);
    const hits = onLine(hero.x, hero.y, ux, uy, reach, n.area).sort(byAlong);
    const most = Math.min(hits.length, Math.round(n.pierce));
    if (hits.length > most && most > 0) reach = hits[most - 1].along;
    for (let h = 0; h < most; h++) {
      const { i } = hits[h];
      hurtCop(i, roll(n.damage, stats), ux * 90, uy * 90, CAUSE.SHOT);
      if (h < 10) ParticleEmitter.emitPreset(SPURT, Transform.x[i], Transform.y[i], 14, 4, ux, uy);
    }
    const lift = GUN_HEIGHT * HEIGHT_Y;
    drawBeam(hero.x + ux * MUZZLE_PX, hero.y + uy * MUZZLE_PX - lift, hero.x + ux * reach, hero.y + uy * reach - lift, 2.4, TRACE, 0.7);
  }
  bang(hero, 'rifle');
};

const ROCKET = { kind: SHOT.ROCKET, x: 0, y: 0, vx: 0, vy: 0, height: GUN_HEIGHT, damage: 0, area: 0, range: 0 };
FIRE[K.bazooka] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms) || !aimFor(k, hero, n.range)) return;
  const middle = Math.atan2(_aim.y, _aim.x);
  for (let b = 0; b < n.count; b++) {
    const angle = middle + (b - (n.count - 1) / 2) * 0.3;
    ROCKET.x = hero.x + Math.cos(angle) * MUZZLE_PX;
    ROCKET.y = hero.y + Math.sin(angle) * MUZZLE_PX;
    ROCKET.vx = Math.cos(angle) * ROCKET_SPEED;
    ROCKET.vy = Math.sin(angle) * ROCKET_SPEED;
    ROCKET.damage = roll(n.damage, stats);
    ROCKET.area = n.area;
    ROCKET.range = n.range;
    Shot.spawn({ ...ROCKET });
  }
  bang(hero, 'shotgun');
};

/** Throws `n.count` of a kind, each at a cop of its own (or ahead, with nobody near). */
function throwAll(kind, flightS) {
  return (hero, n, stats, ms, k) => {
    if (!due(k, n, ms)) return;
    for (let b = 0; b < n.count; b++) {
      const cop = anyCop(hero.x, hero.y, n.range);
      const angle = rng() * TAU;
      const x = cop >= 0 ? Transform.x[cop] : hero.x + Math.cos(angle) * n.range * 0.6;
      const y = cop >= 0 ? Transform.y[cop] : hero.y + Math.sin(angle) * n.range * 0.6;
      Shot.spawn({
        kind, x: hero.x, y: hero.y, height: 26,
        vx: (x - hero.x) / flightS, vy: (y - hero.y) / flightS, vz: 350 * flightS - 26 / flightS,
        damage: roll(n.damage, stats), area: n.area, range: n.range, lastMs: n.lastMs,
      });
    }
  };
}
FIRE[K.grenade] = throwAll(SHOT.GRENADE, 0.55);
FIRE[K.molotov] = throwAll(SHOT.MOLOTOV, 0.7);

/** On for `lastMs`, off till `everyMs` have gone since it started. True while it is on. */
function burning(k, n, ms) {
  going[k] += ms;
  if (going[k] >= Math.max(n.everyMs, n.lastMs)) going[k] = 0;
  return going[k] < n.lastMs;
}

const FLAME_CONE = 0.28;
FIRE[K.flamethrower] = (hero, n, stats, ms, k) => {
  if (!burning(k, n, ms)) return;
  const ux = Run.aimX[0];
  const uy = Run.aimY[0];
  const x = hero.x + ux * 10;
  const y = hero.y + uy * 10;
  const reach = clearTo(hero.x, hero.y, ux, uy, n.range);
  const faster = Math.min(1.6, n.range / 120);
  ParticleEmitter.withSpeedFactor(faster).emitPreset(JET_CORE, x, y, 17, 3, ux, uy);
  ParticleEmitter.withSpeedFactor(faster).emitPreset(JET, x, y, 17, 4, ux, uy);
  if (rng() < 0.7) ParticleEmitter.emitPreset(JET_LIGHT, x, y, 17, 1, ux, uy);
  if ((wait[k] -= ms) > 0) return;
  wait[k] = 90;
  const count = Math.min(_near.length, Grid.overlapCircle(hero.x + ux * reach * 0.5, hero.y + uy * reach * 0.5, reach * 0.5 + 12, _near, COPS_MASK, QUERY_BIT));
  for (let c = 0; c < count; c++) {
    const i = _near[c];
    const dx = Transform.x[i] - hero.x;
    const dy = Transform.y[i] - hero.y;
    const along = dx * ux + dy * uy;
    if (along < -4 || along > reach + 6 || Math.abs(dx * uy - dy * ux) > 10 + Math.max(0, along) * FLAME_CONE) continue;
    hurtCop(i, roll(n.damage, stats), ux * 8, uy * 8, CAUSE.FIRE);
  }
  flatten(hero.x + ux * reach * 0.75, hero.y + uy * reach * 0.75, 18, true);
  if (rng() < 0.2) setFire(hero.x + ux * reach * 0.85, hero.y + uy * reach * 0.85, 12, n.damage * 0.8, 1700);
};

FIRE[K.laser] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms)) return;
  const middle = Math.atan2(Run.aimY[0], Run.aimX[0]);
  // A few fan out a little; many go every way.
  const apart = n.count >= 8 ? TAU / n.count : 0.2;
  for (let b = 0; b < n.count; b++) {
    const angle = middle + (n.count >= 8 ? b : b - (n.count - 1) / 2) * apart;
    laser(hero.x, hero.y, Math.cos(angle), Math.sin(angle), n.range, n.area, n.damage, stats, BLUE, n.count > 4 ? 0.7 : 1);
  }
  SoundManager.play('laser', hero.x, hero.y);
};

FIRE[K.wheel] = (hero, n, stats, ms, k) => {
  if (!burning(k, n, ms)) return;
  turned += (ms / 1000) * 2.3;
  const cuts = (hurtIn -= ms) <= 0;
  if (cuts) hurtIn = 55;
  const thick = 0.4;
  for (let b = 0; b < n.count; b++) {
    const angle = turned + (b / n.count) * TAU;
    laser(hero.x, hero.y, Math.cos(angle), Math.sin(angle), n.range, n.area, cuts ? n.damage : 0, stats, RED, thick, true);
  }
};

const _skip = new Set();
FIRE[K.ricochet] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms)) return;
  _skip.clear();
  let fired = false;
  for (let b = 0; b < n.count; b++) {
    let x = hero.x;
    let y = hero.y;
    let height = GUN_HEIGHT;
    let reach = n.range;
    for (let jump = 0; jump < n.pierce; jump++) {
      const cop = nearest(x, y, reach, _skip);
      if (cop < 0) break;
      _skip.add(cop);
      const cx = Transform.x[cop];
      const cy = Transform.y[cop];
      const d = Math.sqrt((cx - x) ** 2 + (cy - y) ** 2) || 1;
      drawBeam(x, y - height * HEIGHT_Y, cx, cy - 15 * HEIGHT_Y, n.area, GREEN, 0.9);
      drawSparks(cx, cy, 15, GREEN);
      hurtCop(cop, roll(n.damage, stats), ((cx - x) / d) * 70, ((cy - y) / d) * 70, CAUSE.LASER);
      x = cx;
      y = cy;
      height = 15;
      reach = n.range * 0.62;
      fired = true;
    }
  }
  if (fired) SoundManager.play('laser', hero.x, hero.y);
};

FIRE[K.orbital] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms)) return;
  for (let b = 0; b < n.count; b++) {
    const cop = anyCop(hero.x, hero.y, n.range);
    if (cop < 0) return;
    strikes.push({ x: Transform.x[cop], y: Transform.y[cop], inMs: b * 90, damage: n.damage, area: n.area });
  }
};
function dropStrikes(ms, stats) {
  for (let k = strikes.length - 1; k >= 0; k--) {
    const strike = strikes[k];
    if ((strike.inMs -= ms) > 0) continue;
    strikes.splice(k, 1);
    drawOrbital(strike.x, strike.y, strike.area);
    const count = Math.min(_near.length, Grid.overlapCircle(strike.x, strike.y, strike.area, _near, COPS_MASK, QUERY_BIT));
    for (let c = 0; c < count; c++) {
      const i = _near[c];
      const dx = Transform.x[i] - strike.x;
      const dy = Transform.y[i] - strike.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      hurtCop(i, roll(strike.damage, stats), (dx / d) * 260, (dy / d) * 260, CAUSE.LASER);
    }
    flatten(strike.x, strike.y, strike.area, true);
    drawSparks(strike.x, strike.y, 2, VIOLET);
    SoundManager.play('orbital', strike.x, strike.y);
  }
}

FIRE[K.blades] = (hero, n, stats, ms) => {
  const t = Time.simNowMs * 0.0042;
  const cuts = (Math.floor(Time.simNowMs / 45) & 1) === 0;
  for (let b = 0; b < blades.length; b++) {
    const angle = t + (b / blades.length) * TAU;
    const x = hero.x + Math.cos(angle) * n.range;
    const y = hero.y + Math.sin(angle) * n.range * FLOOR_Y;
    Transform.setPosition(blades[b], x, y);
    Transform.setRotation(blades[b], angle + Math.PI / 2);
    if (!cuts) continue;
    const count = Math.min(_near.length, Grid.overlapCircle(x, y, n.area, _near, COPS_MASK, QUERY_BIT));
    for (let c = 0; c < count; c++) {
      const i = _near[c];
      if (CopState.alive[i] !== 1 || !hitAgain(i, n.everyMs)) continue;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      hurtCop(i, roll(n.damage, stats), ux * 110, uy * 110, CAUSE.BLADE);
      ParticleEmitter.emitPreset(SPURT, Transform.x[i], Transform.y[i], 13, 3, ux, uy);
    }
    if (rng() < 0.15) flatten(x, y, 8);
  }
};

FIRE[K.bolas] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms)) return;
  const cop = nearest(hero.x, hero.y, n.range + 60);
  const middle = cop >= 0 ? Math.atan2(Transform.y[cop] - hero.y, Transform.x[cop] - hero.x) : Math.atan2(Run.aimY[0], Run.aimX[0]);
  for (let b = 0; b < n.count; b++) {
    const angle = middle + (n.count > 5 ? (b / n.count) * TAU : (b - (n.count - 1) / 2) * 0.5);
    Shot.spawn({
      kind: SHOT.BOLAS, x: hero.x, y: hero.y, height: 14, vx: Math.cos(angle) * 330, vy: Math.sin(angle) * 330,
      damage: roll(n.damage, stats), area: n.area, range: n.range,
    });
  }
};

FIRE[K.mines] = (hero, n, stats, ms, k) => {
  if (!due(k, n, ms)) return;
  for (let b = 0; b < n.count; b++) {
    const angle = rng() * TAU;
    const away = n.count > 1 ? 14 + rng() * 26 : 4;
    Shot.spawn({
      kind: SHOT.MINE, x: hero.x + Math.cos(angle) * away, y: hero.y + Math.sin(angle) * away,
      damage: roll(n.damage, stats), area: n.area, lastMs: n.lastMs,
    });
  }
};

FIRE[K.gas] = (hero, n, stats, ms, k) => {
  const puffs = (ms / 1000) * Math.min(110, 0.7 * n.area);
  for (let p = Math.floor(puffs + rng()); p > 0; p--) {
    const angle = rng() * TAU;
    const reach = Math.sqrt(rng()) * n.area * 0.92;
    GAS.x = hero.x + Math.cos(angle) * reach;
    GAS.y = hero.y + Math.sin(angle) * reach * FLOOR_Y;
    ParticleEmitter.emit(GAS);
  }
  if (!due(k, n, ms)) return;
  const count = Math.min(_near.length, Grid.overlapCircle(hero.x, hero.y, n.area, _near, COPS_MASK, QUERY_BIT));
  for (let c = 0; c < count; c++) {
    hurtCop(_near[c], roll(n.damage, stats), 0, 0, CAUSE.SHOT);
    CopState.slowMs[_near[c]] = n.everyMs + 200;
  }
};

FIRE[K.crew] = (hero, n, stats, ms, k) => {
  if (mates.length === 0) return;
  // They take turns, so their shots do not fall together.
  if ((wait[k] -= ms) > 0) return;
  wait[k] = n.everyMs / mates.length;
  const mate = mates[(going[k] = (going[k] + 1) % mates.length)];
  const x = Transform.x[mate];
  const y = Transform.y[mate];
  const cop = nearest(x, y, n.range);
  if (cop < 0) return;
  mateAims(mate, cop);
  bullet(x, y, Math.atan2(Transform.y[cop] - y, Transform.x[cop] - x) + (rng() - 0.5) * n.spread, n, stats, mate);
  SoundManager.play('rifle', x, y);
};

for (const [k, weapon] of WEAPONS.entries()) if (!FIRE[k]) throw new Error(`arsenal.js: ${weapon.key} has no attack`);

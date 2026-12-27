// specials.js: what the money is for. Six special weapons on the number keys: a number chooses one, a click fires it where
// the pointer is. The click that finds it empty buys a load first, and each load of the same one costs a little more.

import { CAUSE, hurtCop } from './cops.js';
import { VIOLET, blast, drawSparks } from './effects.js';
import { COPS_MASK, FLOOR_Y, HERO_SHOOTS, QUERY_BIT } from './params.js';
import { Run } from './run.js';
import { setFire } from './shots.js';
import { SPECIALS, priceOf } from './catalog.js';

const {
  BulletPool, Camera, Component, Flash, GameObject, Grid, Keyboard, Mouse, ShadowCaster, SoundManager, SpriteRenderer, Transform, rng,
} = WEED;

const byBlast = (i, damage, kickX, kickY) => hurtCop(i, damage, kickX, kickY, CAUSE.BLAST);
const _near = new Int32Array(1024);
const BULLET = { x: 0, y: 0, z: 20, vx: 0, vy: 0, damage: 1, lifespan: 1300, hits: HERO_SHOOTS, ownerId: -1, scale: 1.2 };
const BIG_FLASH = Flash.define({ lifespan: 700, color: 0xfff0c0, radius: 1500, glow: 0.8, elevation: 120 });

let waitMs = 0;
let rayMs = 0;
let falling = [];
/** The button was down when a screen closed: that click was the screen's. */
let letGo = false;
/** Since then, ms the number keys are not heard. */
let quietMs = 0;

export function forgetSpecials() {
  waitMs = 0;
  rayMs = 0;
  falling = [];
  letGo = true;
  Run.clicks.store(0);
}

const _at = { x: 0, y: 0 };

/** Every frame on the hero's thread: the numbers, the click, and what is still falling. `laser`: arsenal.js's. */
export function runSpecials(hero, stats, ms, laser) {
  if (Run.closed.exchange(0) > 0) {
    letGo = true;
    quietMs = 200;
    Run.clicks.store(0);
  }
  // The key that picked a card chooses no weapon.
  if ((quietMs -= ms) <= 0) {
    for (let k = 0; k < SPECIALS.length; k++) if (Keyboard.isPressed(String(k + 1))) Run.special[0] = k;
  }
  dropBombs(ms);
  if (rayMs > 0) {
    rayMs -= ms;
    ray(hero, stats, ms, laser);
  }
  waitMs -= ms;
  // A tap on the bar fires at once, at whoever is near; the mouse with each click, or while its button is down.
  const tapped = Run.tapped.load() > 0 && Run.tapped.exchange(0) > 0;
  const k = Run.special[0];
  const special = SPECIALS[k];
  const down = special.held && Mouse.isButton0Down && Run.touch[0] === 0;
  if (!down) letGo = false;
  // A click counts however short it was.
  const clicked = Run.clicks.load() > 0 && waitMs <= 0 && Run.clicks.exchange(0) > 0;
  if (waitMs > 0 || !(tapped || clicked || (down && !letGo))) return;
  if (Run.ammo[k] <= 0 && !buy(k)) {
    waitMs = 350;
    return;
  }
  Run.ammo[k]--;
  waitMs = special.everyMs;
  if (tapped) {
    _at.x = hero.x + Run.aimX[0] * 150;
    _at.y = hero.y + Run.aimY[0] * 150;
  } else {
    _at.x = Mouse.x;
    _at.y = Mouse.y;
  }
  USE[special.key](hero, _at.x, _at.y, stats);
}

/** A load of special `k`, when there is money for it. */
function buy(k) {
  const price = priceOf(k, Run.bought[k]);
  if (Run.money.load() < price) {
    Run.broke.add(1);
    SoundManager.play('empty');
    return false;
  }
  Run.money.add(-price);
  Run.bought[k]++;
  Run.ammo[k] = SPECIALS[k].load;
  SoundManager.play('buy');
  return true;
}

const USE = {
  minigun(hero, x, y, stats) {
    const angle = Math.atan2(Run.aimY[0], Run.aimX[0]);
    for (let b = 0; b < 3; b++) {
      const a = angle + (rng() - 0.5) * 0.13;
      const speed = 760 * (0.9 + rng() * 0.2);
      BULLET.x = hero.x + Math.cos(a) * 14;
      BULLET.y = hero.y + Math.sin(a) * 14;
      BULLET.vx = Math.cos(a) * speed;
      BULLET.vy = Math.sin(a) * speed;
      BULLET.damage = 26 * stats.damage;
      BULLET.ownerId = hero.index;
      BulletPool.spawn(BULLET);
    }
    Camera.shake(1.6, 60);
    SoundManager.play('rifle', hero.x, hero.y);
  },
  napalm(hero, x, y, stats) {
    // A row of it across the way from the hero.
    const angle = Math.atan2(y - hero.y, x - hero.x) + Math.PI / 2;
    for (let k = -2; k <= 2; k++) {
      falling.push({ kind: 'napalm', inMs: 60 * (k + 2), x: x + Math.cos(angle) * k * 52, y: y + Math.sin(angle) * k * 52 * FLOOR_Y, damage: 11 * stats.damage });
    }
  },
  sentry(hero, x, y, stats) {
    Sentry.spawn({ x, y, damage: 13 * stats.damage });
    SoundManager.play('buy', x, y);
  },
  strike(hero, x, y, stats) {
    // Eleven bombs along the way the hero looks, through the pointer.
    const angle = Math.atan2(y - hero.y, x - hero.x);
    for (let k = 0; k < 11; k++) {
      const along = (k - 3) * 52;
      falling.push({
        kind: 'bomb', inMs: 350 + k * 75, x: x + Math.cos(angle) * along + (rng() - 0.5) * 34, y: y + Math.sin(angle) * along + (rng() - 0.5) * 26,
        area: 34, damage: 130 * stats.damage,
      });
    }
  },
  ray() {
    rayMs = 4200;
  },
  big(hero, x, y, stats) {
    falling.push({ kind: 'big', inMs: 700, x, y, area: 120, damage: 900 * stats.damage });
  },
};

function dropBombs(ms) {
  for (let k = falling.length - 1; k >= 0; k--) {
    const it = falling[k];
    if ((it.inMs -= ms) > 0) continue;
    falling.splice(k, 1);
    if (it.kind === 'napalm') {
      blast(it.x, it.y, 20, it.damage * 2, byBlast);
      setFire(it.x, it.y, 58, it.damage, 7000);
      continue;
    }
    blast(it.x, it.y, it.area, it.damage, byBlast);
    if (it.kind !== 'big') continue;
    Flash.spawnPreset(BIG_FLASH, it.x, it.y, 60);
    Camera.shake(16, 700);
    SoundManager.play('explosion', it.x, it.y);
    for (let n = 0; n < 7; n++) {
      const angle = (n / 7) * Math.PI * 2;
      setFire(it.x + Math.cos(angle) * 130, it.y + Math.sin(angle) * 130 * FLOOR_Y, 34, it.damage * 0.01, 5000);
    }
  }
}

let cutIn = 0;
function ray(hero, stats, ms, laser) {
  const cuts = (cutIn -= ms) <= 0;
  if (cuts) cutIn = 55;
  laser(hero.x, hero.y, Run.aimX[0], Run.aimY[0], 640, 15, cuts ? 40 * stats.damage : 0, stats, VIOLET, 1.5, true);
  drawSparks(hero.x + Run.aimX[0] * 12, hero.y + Run.aimY[0] * 12, 20, VIOLET);
  Camera.shake(2.5, 60);
}

// ---- the sentry gun ----

export class SentryState extends Component {
  static ARRAY_SCHEMA = { leftMs: Float32Array, waitMs: Float32Array, damage: Float32Array };
}
const SENTRY_MS = 24000;
const SENTRY_RANGE = 330;

/** It stands where it was put and shoots whoever is nearest, till it runs dry and blows up. */
export class Sentry extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, SentryState];

  onSpawned({ damage = 10 } = {}) {
    const i = this.index;
    SpriteRenderer.setSprite(i, 'sentry');
    SpriteRenderer.setAnchor(i, 0.5, 0.94);
    SpriteRenderer.setScale(i, 0.95, 0.95);
    SentryState.leftMs[i] = SENTRY_MS;
    SentryState.waitMs[i] = 0;
    SentryState.damage[i] = damage;
  }

  static tickAll(list, count, dtRatio) {
    if (Run.phase[0] !== 1) return;
    const ms = dtRatio * 16.667;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const x = Transform.x[i];
      const y = Transform.y[i];
      if ((SentryState.leftMs[i] -= ms) <= 0) {
        blast(x, y, 24, SentryState.damage[i] * 4, byBlast);
        Sentry.despawn(i);
        continue;
      }
      if ((SentryState.waitMs[i] -= ms) > 0) continue;
      SentryState.waitMs[i] = 85;
      const found = Math.min(_near.length, Grid.overlapCircle(x, y, SENTRY_RANGE, _near, COPS_MASK, QUERY_BIT));
      let best = -1;
      let bestD2 = Infinity;
      for (let n = 0; n < found; n++) {
        const dx = Transform.x[_near[n]] - x;
        const dy = Transform.y[_near[n]] - y;
        if (dx * dx + dy * dy < bestD2) {
          bestD2 = dx * dx + dy * dy;
          best = _near[n];
        }
      }
      if (best < 0) continue;
      const a = Math.atan2(Transform.y[best] - y, Transform.x[best] - x) + (rng() - 0.5) * 0.1;
      SpriteRenderer.setScale(i, Math.cos(a) < 0 ? -0.95 : 0.95, 0.95);
      BULLET.x = x + Math.cos(a) * 12;
      BULLET.y = y + Math.sin(a) * 12;
      BULLET.vx = Math.cos(a) * 700;
      BULLET.vy = Math.sin(a) * 700;
      BULLET.damage = SentryState.damage[i];
      BULLET.ownerId = i;
      BulletPool.spawn(BULLET);
      if (rng() < 0.5) SoundManager.play('rifle', x, y);
    }
  }
}

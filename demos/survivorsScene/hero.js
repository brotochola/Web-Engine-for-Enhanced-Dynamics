// hero.js: you. The character, the keys and the camera are Buenos Aires: el juego's; the weapons fire by themselves
// (arsenal.js): the one in hand where the pointer is, the others at whoever is near.

import { AnimFsm, actionsOf } from '../buenosAiresGame/animacion.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { fireAll, forgetArsenal, laser } from './arsenal.js';
import { bot } from './bot.js';
import { WEAPONS, heroStats, xpFor } from './catalog.js';
import { clearView, flatten } from './crops.js';
import { BOT, COPS_MASK, EDGE, FLOOR_Y, GOD, LAYER, PERSON_RADIUS, QUERY_BIT, WORLD_H, WORLD_W, ZOOM } from './params.js';
import { PHASE, Run, minutes, playing } from './run.js';
import { forgetSpecials, runSpecials } from './specials.js';
import { Cop } from './cops.js';

const {
  Camera, Collider, Grid, GameObject, Keyboard, LightEmitter, LpcAnimComponent, Mouse, RigidBody, ShadowCaster, SoundManager,
  Sun, Transform,
} = WEED;

export const HERO_CHARACTER = 'player-red';
export const HERO_SIZE = 0.64;
const SPEED = 118; // px/s
const GRIP = 10;
const FOLLOW_SMOOTH = 0.12;
/** The pointer is on a body, not on its feet: the shot goes to the floor this far under it (screen px). */
const CHEST_TO_FEET = 16;
/** No more than one blow in this time (ms), and no more than this of it at once: a crowd does not kill at a touch. */
const SPARED_MS = 210;
const MOST_AT_ONCE = 26;
const DEATH = 'die_shot_gut';
const GUNS = [...new Set(WEAPONS.map((weapon) => weapon.gun).filter(Boolean))];

export const heroAssets = {
  [HERO_CHARACTER]: { url: `/demos/img/lpc/${HERO_CHARACTER}.lpc`, excludedActions: allActionsBut([...actionsOf(GUNS), DEATH]) },
};

const _doing = { moving: false, running: false, aiming: false, firing: false };
const _going = { x: 0, y: 0 };
const _near = new Int32Array(512);

/** The living cop nearest to (x, y) within `radius`, -1 for none. */
export function nearestCop(x, y, radius) {
  const count = Math.min(_near.length, Grid.overlapCircle(x, y, radius, _near, COPS_MASK, QUERY_BIT));
  let best = -1;
  let bestD2 = Infinity;
  for (let k = 0; k < count; k++) {
    const i = _near[k];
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

export class Hero extends GameObject {
  static components = [RigidBody, Collider, ShadowCaster, LpcAnimComponent, LightEmitter];
  static forceProcessOnLogicWorker = 0;

  fsm = new AnimFsm();
  stats = null;
  revision = -1;
  sparedMs = 0;
  redMs = 0;

  onSpawned() {
    const i = this.index;
    LpcAnimComponent.setAsset(i, HERO_CHARACTER, 'idle');
    LpcAnimComponent.setFacingFrom(i, 'manual');
    LpcAnimComponent.setFacing(i, Math.PI / 2);
    this.setScale(HERO_SIZE, HERO_SIZE);
    ShadowCaster.setFootLength(i, 3);
    RigidBody.setLinearDamping(i, 0);
    RigidBody.setFixedRotation(i, 1);
    Collider.setRadius(i, PERSON_RADIUS);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, LAYER.HERO);
    // It weighs as much as a squad: it shoulders its way through a crowd.
    RigidBody.setMass(i, RigidBody.mass[i] * 14);
    // By night the hero is just seen, whatever way the torch points (torches.js).
    LightEmitter.color[i] = 0xffe2b0;
    LightEmitter.radius[i] = 170;
    LightEmitter.elevation[i] = 30;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
    LightEmitter.active[i] = 1;
    this.fsm.reset();
    this.revision = -1;
    this.sparedMs = 0;
    this.redMs = 0;
    forgetArsenal();
    forgetSpecials();
    Run.hero[0] = i;
    Camera.followEntity(i, FOLLOW_SMOOTH);
    if (ZOOM > 0) Camera.setZoom(ZOOM);
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    const ms = Math.min(deltaTimeMs || 16.67, 100);
    LightEmitter.brightness[i] = 0.55 * Sun.nightFactor;
    clearView(i);
    if (!playing()) {
      this.go(0, 0, ms);
      if (Run.phase[0] === PHASE.TITLE) this.animate(false);
      return;
    }
    if (this.revision !== Run.revision[0] || !this.stats) this.learn();
    this.pickUp(ms);
    if (this.takeHits(ms)) return;

    this.steer(_going);
    this.go(_going.x, _going.y, ms);
    this.aim();
    this.zoom();
    fireAll(this, this.stats, ms);
    runSpecials(this, this.stats, ms, laser);
    this.animate(Run.inHand[0] >= 0);
    flatten(this.x, this.y, 8);
  }

  /** Its levels changed: what it is now. */
  learn() {
    const before = Run.maxHealth[0];
    this.revision = Run.revision[0];
    this.stats = heroStats(Run.upgrades);
    Run.maxHealth[0] = this.stats.maxHealth;
    if (before > 0 && before < this.stats.maxHealth) Run.health[0] += this.stats.maxHealth - before;
    Run.pickup[0] = this.stats.pickup;
  }

  /** What it picked up since the last frame: experience, and the levels it makes; health. */
  pickUp(ms) {
    const health = Run.health[0] + Run.healed.exchange(0) + (this.stats.healPerS * ms) / 1000;
    Run.health[0] = Math.min(Run.maxHealth[0], health);
    let xp = Run.xp[0] + Run.gained.exchange(0);
    let gained = 0;
    while (xp >= Run.xpNeeded[0]) {
      xp -= Run.xpNeeded[0];
      Run.level[0]++;
      Run.xpNeeded[0] = xpFor(Run.level[0]);
      gained++;
    }
    Run.xp[0] = xp;
    if (gained > 0) {
      Run.levelUps.add(gained);
      SoundManager.play('levelUp');
    }
  }

  /** The blows since the last frame. True when they killed it. */
  takeHits(ms) {
    this.sparedMs -= ms;
    this.redMs -= ms;
    LpcAnimComponent.tint[this.index] = this.redMs > 0 ? 0xff7060 : 0xffffff;
    const hits = Run.hits.exchange(0) / 100;
    if (hits <= 0 || this.sparedMs > 0 || GOD) return false;
    this.sparedMs = SPARED_MS;
    this.redMs = 90;
    Run.health[0] -= Math.min(hits, MOST_AT_ONCE * (1 + minutes() * 0.03)) * this.stats.damageTaken;
    Camera.shake(3, 110);
    if (Run.health[0] > 0) return false;
    Run.health[0] = 0;
    Run.phase[0] = PHASE.DEAD;
    LpcAnimComponent.setPlaybackRate(this.index, 1);
    LpcAnimComponent.play(this.index, DEATH, false);
    SoundManager.play('hurt', this.x, this.y);
    return true;
  }

  /** A bullet: a cop's hurts it, its own side's does nothing. */
  onGotShot(damage, hitX, hitY, ownerId) {
    if (ownerId >= 0 && GameObject.is(ownerId, Cop)) Run.hits.add(Math.round(damage * 100));
  }

  /** Where the keys, the touch stick or the bot want it to go: up to a unit vector. */
  steer(out) {
    let x = 0;
    let y = 0;
    if (BOT) {
      bot(this, out);
      return;
    }
    if (Keyboard.isDown('a') || Keyboard.isDown('arrowleft')) x--;
    if (Keyboard.isDown('d') || Keyboard.isDown('arrowright')) x++;
    if (Keyboard.isDown('w') || Keyboard.isDown('arrowup')) y--;
    if (Keyboard.isDown('s') || Keyboard.isDown('arrowdown')) y++;
    x += Run.stickX[0];
    y += Run.stickY[0];
    const length = Math.max(1, Math.sqrt(x * x + y * y));
    out.x = x / length;
    out.y = y / length;
  }

  go(x, y, ms) {
    const i = this.index;
    const top = SPEED * (this.stats ? this.stats.speed : 1);
    // The world ends at the woods.
    if ((this.x < EDGE && x < 0) || (this.x > WORLD_W - EDGE && x > 0)) x = 0;
    if ((this.y < EDGE && y < 0) || (this.y > WORLD_H - EDGE && y > 0)) y = 0;
    const share = Math.min(1, (GRIP * ms) / 1000);
    const vx = RigidBody.vx[i];
    const vy = RigidBody.vy[i];
    RigidBody.setVelocity(i, vx + (x * top - vx) * share, vy + (y * top * FLOOR_Y - vy) * share);
  }

  /** The gun in hand points at the pointer; by touch (and for the bot) at the nearest cop. */
  aim() {
    if (Run.touch[0] === 1 || BOT) {
      const cop = nearestCop(this.x, this.y, 260);
      if (cop < 0) return;
      this.look(Transform.x[cop] - this.x, Transform.y[cop] - this.y);
    } else {
      this.look(Mouse.x - this.x, Mouse.y + CHEST_TO_FEET - this.y);
    }
  }

  look(dx, dy) {
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 1) return;
    Run.aimX[0] = dx / d;
    Run.aimY[0] = dy / d;
  }

  /** The bigger the crowd, the farther back the camera; and as far as the wheel says. */
  zoom() {
    if (ZOOM > 0) return;
    const across = Math.max(Camera.canvasWidth / 760, Camera.canvasHeight / 430);
    const back = 1 / (1 + 0.55 * Math.min(1, Cop.activeCount / 6000));
    Camera.targetZoom = Math.max(0.35, across * back * Run.zoom[0]);
  }

  animate(aiming) {
    const i = this.index;
    const vx = RigidBody.vx[i];
    const vy = RigidBody.vy[i];
    const speed = Math.sqrt(vx * vx + vy * vy);
    const moving = speed > 6;
    const gun = Run.inHand[0] >= 0 ? WEAPONS[Run.inHand[0]].gun : '';
    if (aiming) LpcAnimComponent.setFacing(i, Math.atan2(Run.aimY[0] / FLOOR_Y, Run.aimX[0]));
    else if (moving) LpcAnimComponent.setFacing(i, Math.atan2(vy, vx));
    _doing.moving = moving;
    _doing.running = speed > 70;
    _doing.aiming = aiming;
    _doing.firing = aiming;
    this.fsm.next(i, performance.now(), gun, _doing);
    // It aims as it runs: its legs keep up.
    LpcAnimComponent.setPlaybackRate(i, aiming && moving ? speed / 62 : moving ? Math.max(0.8, speed / 121) : 1);
  }
}

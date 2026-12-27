// cops.js: the police. Up to 10 000 at once, so they are written over the components' columns (tickAll), not as
// objects: every frame each pushes the way it goes, and one in STEER_EVERY frames it looks again where the hero is. They
// find their way round the barn by the engine's flowfield.
//
// Any logic worker may hurt a cop (hurtCop), several at once; only its own tick kills it, so it dies once.

import { blownParts, bleedInFlight, bleedOnLanding, burstIntoGibs } from '../lpcBlastScene/gore.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { DRIP, LEAST_BLOOD, MOST_BLOOD, bleed, bloodPool, stampBody } from './effects.js';
import { flatten } from './crops.js';
import { drop } from './pickups.js';
import { COPS_SHOOT, FLOOR_Y, LAYER, MAX_COPS } from './params.js';
import { Run, heroIndex, hitHero, minutes, playing } from './run.js';
import { ringSpot, viewHalf } from './ring.js';
import { COP_CHARACTERS, KIND, KINDS, gunShare, strength, toughness } from './waves.js';

const {
  BulletPool, Collider, Component, GameObject, LpcAnimComponent, NavGrid, ParticleEmitter, RigidBody, ShadowCaster,
  SoundManager, Transform, rng,
} = WEED;

const WALK = 0;
const STRIKE = 1;
const AIM = 2;
const DYING = 3;
const FLYING = 4;
/** What killed it: how it falls. */
export const CAUSE = Object.freeze({ SHOT: 0, BLAST: 1, FIRE: 2, LASER: 3, BLADE: 4 });

const STEER_EVERY = 7;
const DAMPING = 3;
const REACH = 19; // a baton's, from middle to middle, px
const STRIKE_LANDS_MS = 260;
const STRIKE_MS = 520;
const REST_MS = 420;
const GUN_RANGE = 230;
const AIM_MS = 620;
const DYING_MS = 1500;
const GRAVITY = 720;
/**
 * A blast's kick (px/s) that tears a cop apart; the share of the others that come apart, by what killed them (CAUSE); and
 * how many each worker tears in a frame at most (about 800 particles each).
 */
const GIB_KICK = 400;
const TORN = [0.28, 0, 0, 0.45, 0.45];
const GIBS_PER_FRAME = 8;
const DEATHS = ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
const LEGS = ['walk', 'run', 'walk'];

const ACTIONS = ['idle', 'walk', 'run', 'baton_strike', 'pistol_aim', 'pistol_shoot', 'fall_forward', 'fall_backward', 'blast_launch', 'blast_fly', 'blast_land', ...DEATHS];
/** The cops' characters, for the scene's assets. */
export const copAssets = Object.fromEntries(COP_CHARACTERS.map((name) => [
  name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(ACTIONS) },
]));

export class CopState extends Component {
  static ARRAY_SCHEMA = {
    alive: Uint8Array,
    kind: Uint8Array, // KIND
    character: Uint8Array, // in COP_CHARACTERS
    act: Uint8Array, // WALK … FLYING
    steerIn: Uint8Array, // frames till it looks again
    struck: Uint8Array, // this strike or shot has landed
    cause: Uint8Array, // CAUSE of its last hurt
    armed: Uint8Array,
    health: Int32Array, // in hundredths (hurtCop)
    speed: Float32Array, // px/s
    pushX: Float32Array, // its acceleration, px/s²
    pushY: Float32Array,
    kickX: Float32Array, // the push of what hurt it since its last tick, px/s
    kickY: Float32Array,
    ms: Float32Array, // in this act
    restMs: Float32Array, // till it can strike again
    flashMs: Float32Array, // red from a hit
    slowMs: Float32Array, // in the gas
    size: Float32Array,
    vz: Float32Array,
  };
}

/**
 * Hurts cop `i`: from any logic worker. (kickX, kickY), px/s, pushes it, and throws it if it dies.
 *
 * Two workers may hit it in the same instant. With `health[i] -= damage` both would read the same health, and one hit would
 * be lost; Atomics.sub reads and writes in one step, so both count. It takes whole numbers only: hence the hundredths. The
 * push is a plain +=: nobody sees one that is lost.
 */
export function hurtCop(i, damage, kickX, kickY, cause) {
  if (CopState.alive[i] !== 1) return;
  Atomics.sub(CopState.health, i, Math.round(damage * 100));
  CopState.kickX[i] += kickX;
  CopState.kickY[i] += kickY;
  CopState.cause[i] = cause;
  CopState.flashMs[i] = 90;
}

const _way = { x: 0, y: 0 };
const _spot = { x: 0, y: 0 };
const SHOT = {
  x: 0, y: 0, z: 20, vx: 0, vy: 0, damage: 6, lifespan: 1500, hits: COPS_SHOOT, tint: 0xff5040, scale: 0.8, ownerId: -1,
};
let gibs = 0;

export class Cop extends GameObject {
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, CopState];

  onSpawned({ kind = KIND.BEAT } = {}) {
    const i = this.index;
    const is = KINDS[kind];
    const minute = minutes();
    const character = kind * 2 + (rng() < 0.5 ? 1 : 0);
    const size = 0.56 + rng() * 0.07;
    CopState.kind[i] = kind;
    CopState.character[i] = character;
    CopState.size[i] = size;
    CopState.health[i] = Math.round(is.health * toughness(minute) * (85 + rng() * 30));
    CopState.speed[i] = is.speed * (0.85 + rng() * 0.3);
    CopState.armed[i] = kind === KIND.FAST && rng() < gunShare(minute) ? 1 : 0;
    CopState.act[i] = WALK;
    CopState.steerIn[i] = Math.floor(rng() * STEER_EVERY);
    CopState.struck[i] = 0;
    CopState.pushX[i] = CopState.pushY[i] = CopState.kickX[i] = CopState.kickY[i] = 0;
    CopState.ms[i] = CopState.restMs[i] = CopState.flashMs[i] = CopState.slowMs[i] = CopState.vz[i] = 0;
    LpcAnimComponent.setAsset(i, COP_CHARACTERS[character], 'walk');
    LpcAnimComponent.setFacingFrom(i, 'manual');
    LpcAnimComponent.tint[i] = 0xffffff;
    playLegs(i);
    ShadowCaster.setFootLength(i, 3);
    this.setScale(size, size);
    Transform.setZ(i, 0);
    RigidBody.setLinearDamping(i, DAMPING);
    RigidBody.setFixedRotation(i, 1);
    Collider.setRadius(i, is.radius);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, LAYER.COP);
    Collider.setCollisionMask(i, ALIVE_MASK);
    CopState.alive[i] = 1;
  }

  static onDespawned(i) {
    CopState.alive[i] = 0;
  }

  static onGotShot(i, damage, hitX, hitY, ownerId) {
    if (CopState.alive[i] !== 1) return;
    const dx = ownerId >= 0 ? Transform.x[i] - Transform.x[ownerId] : 0;
    const dy = ownerId >= 0 ? Transform.y[i] - Transform.y[ownerId] : 1;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    hurtCop(i, damage, (dx / d) * 75, (dy / d) * 75, CAUSE.SHOT);
    // One that dies bleeds all it has (die); one that lives, a little.
    if (CopState.health[i] > 0) bleed(hitX, hitY, 15, dx / d, dy / d, 20 + Math.floor(rng() * 60));
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    const hero = heroIndex();
    const up = hero >= 0 && playing();
    const hx = hero >= 0 ? Transform.x[hero] : 0;
    const hy = hero >= 0 ? Transform.y[hero] : 0;
    const hits = strength(minutes());
    viewHalf(_view);
    const farX = _view.x + 420;
    const farY = _view.y + 420;
    gibs = 0;
    const { act, alive, flashMs, health, kickX, kickY, pushX, pushY, restMs, slowMs, steerIn } = CopState;
    const { ax, ay } = RigidBody;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (act[i] >= DYING) {
        ax[i] = 0;
        ay[i] = 0;
        if (act[i] === FLYING) fly(i, ms, s);
        else if ((CopState.ms[i] += ms) >= DYING_MS || LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i)) layDown(i);
        else if (CopState.cause[i] !== CAUSE.FIRE && rng() < 0.16) ParticleEmitter.emitPreset(DRIP, Transform.x[i], Transform.y[i], 14, 6);
        continue;
      }
      if (alive[i] !== 1) continue;
      if (health[i] <= 0) {
        die(i, kickX[i], kickY[i]);
        continue;
      }
      if (flashMs[i] > 0) {
        // Just hurt: pushed, and red for a moment.
        const kx = kickX[i];
        const ky = kickY[i];
        if (kx !== 0 || ky !== 0) {
          const push = KINDS[CopState.kind[i]].push;
          RigidBody.addVelocity(i, kx * push, ky * push);
          kickX[i] = 0;
          kickY[i] = 0;
        }
        LpcAnimComponent.tint[i] = (flashMs[i] -= ms) > 0 ? 0xff8070 : 0xffffff;
      }
      if (restMs[i] > 0) restMs[i] -= ms;
      if (act[i] !== WALK) {
        attack(i, ms, hx, hy, up, hits);
        ax[i] = 0;
        ay[i] = 0;
        continue;
      }
      if (steerIn[i] === 0) {
        steerIn[i] = STEER_EVERY;
        steer(i, hx, hy, up, farX, farY);
      }
      steerIn[i]--;
      let slow = 1;
      if (slowMs[i] > 0) {
        slowMs[i] -= ms;
        slow = 0.5;
      }
      ax[i] = pushX[i] * slow;
      ay[i] = pushY[i] * slow;
    }
  }
}
const ALIVE_MASK = (1 << LAYER.COP) | (1 << LAYER.HERO) | (1 << LAYER.SOLID) | 1;
/** The dead lie among the living: only the walls stop them. */
const DEAD_MASK = 1 << LAYER.SOLID;
const _view = { x: 0, y: 0 };

function playLegs(i) {
  const kind = CopState.kind[i];
  const speed = CopState.speed[i];
  LpcAnimComponent.play(i, LEGS[kind], true);
  LpcAnimComponent.setPlaybackRate(i, kind === KIND.FAST ? speed / 105 : speed / 34);
}

/** Where cop `i` goes from here; or, near enough, its attack. */
function steer(i, hx, hy, up, farX, farY) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const dx = hx - x;
  const dy = hy - y;
  if (!up) {
    // The hero is down: they stand about.
    CopState.pushX[i] = CopState.pushY[i] = 0;
    LpcAnimComponent.play(i, 'idle', true);
    return;
  }
  if (Math.abs(dx) > farX || Math.abs(dy) > farY) {
    // Left behind, it comes in from another side.
    if (ringSpot(_spot, 0)) Transform.setPosition(i, _spot.x, _spot.y);
    return;
  }
  const d2 = dx * dx + dy * dy;
  if (d2 < REACH * REACH && CopState.restMs[i] <= 0) {
    LpcAnimComponent.setFacing(i, Math.atan2(dy / FLOOR_Y, dx));
    LpcAnimComponent.setPlaybackRate(i, 1);
    LpcAnimComponent.play(i, 'baton_strike', false);
    begin(i, STRIKE);
    return;
  }
  if (CopState.armed[i] === 1 && d2 < GUN_RANGE * GUN_RANGE && CopState.restMs[i] <= 0) {
    LpcAnimComponent.setFacing(i, Math.atan2(dy / FLOOR_Y, dx));
    LpcAnimComponent.setPlaybackRate(i, 1);
    LpcAnimComponent.play(i, 'pistol_aim', true);
    begin(i, AIM);
    return;
  }
  // Straight at the hero when near; from farther, round what stands in the way.
  let ux = dx;
  let uy = dy;
  if (d2 > 90 * 90) {
    _way.x = 0;
    _way.y = 0;
    NavGrid.requestVector(x, y, hx, hy, _way);
    if (_way.x !== 0 || _way.y !== 0) {
      ux = _way.x;
      uy = _way.y;
    }
  }
  const d = Math.sqrt(ux * ux + uy * uy) || 1;
  // Each a little off the straight line, so a crowd comes in wide.
  const lean = ((i % 17) - 8) * 0.022;
  const vx = (ux / d) - (uy / d) * lean;
  const vy = (uy / d) + (ux / d) * lean;
  const push = CopState.speed[i] * DAMPING;
  CopState.pushX[i] = vx * push;
  CopState.pushY[i] = vy * push * (0.5 + 0.5 * FLOOR_Y);
  LpcAnimComponent.setFacing(i, Math.atan2(vy, vx));
  // They tread the crops down, each a little.
  if (rng() < 0.012) flatten(x, y, 7);
}

function begin(i, act) {
  CopState.act[i] = act;
  CopState.ms[i] = 0;
  CopState.struck[i] = 0;
  CopState.pushX[i] = CopState.pushY[i] = 0;
}

function attack(i, ms, hx, hy, up, hits) {
  const t = (CopState.ms[i] += ms);
  const shoots = CopState.act[i] === AIM;
  if (up && CopState.struck[i] === 0 && t >= (shoots ? AIM_MS : STRIKE_LANDS_MS)) {
    CopState.struck[i] = 1;
    const dx = hx - Transform.x[i];
    const dy = hy - Transform.y[i];
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    if (!shoots) {
      if (d < REACH + 5) hitHero(KINDS[CopState.kind[i]].hits * hits);
    } else {
      const off = (rng() - 0.5) * 0.12;
      SHOT.x = Transform.x[i] + (dx / d) * 9;
      SHOT.y = Transform.y[i] + (dy / d) * 9;
      SHOT.vx = (dx / d - (dy / d) * off) * 330;
      SHOT.vy = (dy / d + (dx / d) * off) * 330;
      SHOT.damage = 6 * hits;
      SHOT.ownerId = i;
      BulletPool.spawn(SHOT);
      LpcAnimComponent.play(i, 'pistol_shoot', false);
      SoundManager.play('pistol', SHOT.x, SHOT.y);
    }
  }
  if (t < (shoots ? AIM_MS + 300 : STRIKE_MS)) return;
  CopState.act[i] = WALK;
  CopState.restMs[i] = shoots ? 1600 + rng() * 1200 : REST_MS;
  CopState.steerIn[i] = 0;
  playLegs(i);
}

function die(i, kx, ky) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const cause = CopState.cause[i];
  const kick = Math.sqrt(kx * kx + ky * ky);
  CopState.alive[i] = 0;
  CopState.flashMs[i] = 0;
  CopState.ms[i] = 0;
  Run.kills.add(1);
  drop(x, y, KINDS[CopState.kind[i]].xp);
  const ux = kick > 0 ? kx / kick : 0;
  const uy = kick > 0 ? ky / kick : 1;
  if (cause !== CAUSE.FIRE) bleed(x, y, 16, ux, uy, LEAST_BLOOD + Math.floor(rng() * (MOST_BLOOD - LEAST_BLOOD + 1)));
  if (gibs < GIBS_PER_FRAME && (cause === CAUSE.BLAST ? kick > GIB_KICK : rng() < TORN[cause])) {
    gibs++;
    // A shot or a blade throws the pieces less far than a blast.
    const more = cause === CAUSE.BLAST || kick < 1 ? 1 : 330 / kick;
    burstIntoGibs({
      x, y, character: COP_CHARACTERS[CopState.character[i]], direction: LpcAnimComponent.directionName(i) || 'down',
      kickX: kx * more, kickY: ky * more, gibKick: 330, bloodAmount: 0.5, size: CopState.size[i],
    });
    Cop.despawn(i);
    return;
  }
  Collider.setCollisionMask(i, DEAD_MASK);
  LpcAnimComponent.setPlaybackRate(i, 1);
  LpcAnimComponent.tint[i] = cause === CAUSE.FIRE ? 0x5a5048 : cause === CAUSE.LASER ? 0x8a7a70 : 0xffffff;
  LpcAnimComponent.setFacing(i, Math.atan2(-uy, -ux));
  if (cause === CAUSE.BLAST) {
    // Thrown through the air.
    CopState.act[i] = FLYING;
    CopState.vz[i] = 110 + kick * 0.28;
    RigidBody.setLinearDamping(i, 0.6);
    RigidBody.setVelocity(i, kx * 0.55, ky * 0.55);
    LpcAnimComponent.play(i, 'blast_launch', false);
    return;
  }
  CopState.act[i] = DYING;
  RigidBody.addVelocity(i, kx, ky);
  LpcAnimComponent.play(i, cause === CAUSE.FIRE || cause === CAUSE.LASER ? 'fall_backward' : DEATHS[Math.floor(rng() * DEATHS.length)], false);
  if (rng() < 0.06) SoundManager.play('hurt', x, y);
}

function fly(i, ms, s) {
  const before = CopState.ms[i];
  CopState.ms[i] = before + ms;
  CopState.vz[i] -= GRAVITY * s;
  const z = Transform.z[i] + CopState.vz[i] * s;
  const x = Transform.x[i];
  const y = Transform.y[i];
  const vx = RigidBody.vx[i];
  const vy = RigidBody.vy[i];
  if (z > 0 || CopState.vz[i] > 0) {
    Transform.setZ(i, Math.max(0, z));
    bleedInFlight({ x, y, z, vx, vy, vz: CopState.vz[i], dtMs: ms, amount: 1 });
    if (before < 280 && before + ms >= 280) LpcAnimComponent.play(i, 'blast_fly', true);
    return;
  }
  bleedOnLanding({ x, y, vx, vy, impactSpeed: -CopState.vz[i], amount: 0.9 });
  Transform.setZ(i, 0);
  CopState.act[i] = DYING;
  CopState.ms[i] = 0;
  RigidBody.setLinearDamping(i, 6);
  LpcAnimComponent.play(i, 'blast_land', false);
  flatten(x, y, 10);
}

/** The end of its death: its body on the floor for good, as the last frame shows it, and the cop back to the pool. */
function layDown(i) {
  const side = LpcAnimComponent.directionName(i);
  // It faces what killed it and lies away from it.
  const fallX = side === 'left' ? 1 : side === 'right' ? -1 : 0;
  const fallY = side === 'up' ? 1 : side === 'down' ? -1 : 0;
  if (CopState.cause[i] !== CAUSE.FIRE) bloodPool(Transform.x[i], Transform.y[i], CopState.size[i]);
  const pieces = blownParts(COP_CHARACTERS[CopState.character[i]], 'down');
  stampBody(pieces, Transform.x[i], Transform.y[i], fallX, fallY || (fallX ? 0 : -1), CopState.size[i], LpcAnimComponent.tint[i]);
  Cop.despawn(i);
}

/** The pool: the living, and the dying of a few seconds. */
export const COP_POOL = MAX_COPS + Math.min(2500, 400 + Math.round(MAX_COPS * 0.2));

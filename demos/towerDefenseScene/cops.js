// cops.js: the police, up to 15 000 at once. There is no physics engine in this scene: each cop looks up the way its cell
// of the road goes (route.js) and is pushed off its neighbours by the boids' separation, which the spatial workers sum
// for it (NeighborAggregates). That costs half what Box2D's bodies did for the same crowd, and frees a thread: README.md
// has the numbers.
//
// Any logic worker may hurt a cop (hurtCop), several at once; only its own tick kills it, so it dies once.

import { blownParts, bleedInFlight, bleedOnLanding, burstIntoGibs } from '../lpcBlastScene/gore.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { flatten } from '../survivorsScene/crops.js';
import { DRIP, LEAST_BLOOD, MOST_BLOOD, bleed, bloodPool, stampBody } from '../survivorsScene/effects.js';
import { GOD, LAYER, MAX_COPS } from './params.js';
import { BARN, BARN_REACH, CELL, COLUMNS, LEFT, OFF, ROAD_HALF, ROWS, WAY_X, WAY_Y } from './route.js';
import { Siege, playing } from './siege.js';
import { COPS, COP_CHARACTERS, KIND, payOf } from './waves.js';

const {
  Collider, Component, GameObject, LpcAnimComponent, NeighborAggregates, ParticleEmitter, ShadowCaster, SoundManager, Transform,
  rng,
} = WEED;

const WALK = 0;
const DYING = 1;
const FLYING = 2;
/** What killed it: how it falls. */
export const CAUSE = Object.freeze({ SHOT: 0, BLAST: 1, FIRE: 2, LASER: 3, BLADE: 4, WATER: 5 });

/** How hard the separation pushes, px/s for a sum of 1/px, and the most px it moves a cop a frame, however fast the game goes. */
const PUSH_APART = 700;
const MOST_PUSH = 2.2;
/** How fast a cop takes to the speed it wants, a second. */
const TAKES_TO = 6;
/**
 * Six stand round one that has its room. With more than ROOM within its reach it is in a jam: it slows down, as people do,
 * and with FULL it stops. Without this the ones behind push till all of them stand in one another.
 */
const ROOM = 8;
const FULL = 14;
const LOOK_EVERY = 9;
const DYING_MS = 1500;
const GRAVITY = 720;
/** A blast's kick (px/s) that tears a cop apart; the share of the others that come apart, by CAUSE; how many a frame. */
const GIB_KICK = 400;
const TORN = [0.2, 0, 0, 0.35, 0.6, 0];
const GIBS_PER_FRAME = 6;
const DEATHS = ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
const LEGS = ['walk', 'run', 'walk'];

const ACTIONS = ['walk', 'run', 'idle', 'fall_backward', 'blast_launch', 'blast_fly', 'blast_land', ...DEATHS];
export const copAssets = Object.fromEntries(COP_CHARACTERS.map((name) => [
  name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(ACTIONS) },
]));

export class CopState extends Component {
  static ARRAY_SCHEMA = {
    alive: Uint8Array,
    kind: Uint8Array, // KIND
    character: Uint8Array, // in COP_CHARACTERS
    act: Uint8Array, // WALK, DYING, FLYING
    lookIn: Uint8Array, // frames till it turns its face to where it goes
    cause: Uint8Array, // CAUSE of its last hurt
    health: Int32Array, // in hundredths (hurtCop)
    speed: Float32Array, // px/s it walks at
    vx: Float32Array, // px/s it goes at
    vy: Float32Array,
    kickX: Float32Array, // the push of what hurt it since its last tick, px/s
    kickY: Float32Array,
    ms: Float32Array, // in this act
    flashMs: Float32Array, // red from a hit
    slowMs: Float32Array, // soaked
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

let gibs = 0;

export class Cop extends GameObject {
  static components = [Collider, LpcAnimComponent, ShadowCaster, CopState];

  static get neighborAggregates() {
    return { separation: { radius: 13, floor: 3, falloff: 'linear', ofType: Cop } };
  }

  onSpawned({ kind = KIND.BEAT, tough = 1 } = {}) {
    const i = this.index;
    const is = COPS[kind];
    const character = kind * 2 + (rng() < 0.5 ? 1 : 0);
    const size = 0.56 + rng() * 0.07;
    CopState.kind[i] = kind;
    CopState.character[i] = character;
    CopState.size[i] = size;
    CopState.health[i] = Math.round(is.health * tough * (85 + rng() * 30));
    CopState.speed[i] = is.speed * (0.86 + rng() * 0.28);
    CopState.act[i] = WALK;
    CopState.lookIn[i] = Math.floor(rng() * LOOK_EVERY);
    CopState.vx[i] = CopState.speed[i];
    CopState.vy[i] = CopState.kickX[i] = CopState.kickY[i] = 0;
    CopState.ms[i] = CopState.flashMs[i] = CopState.slowMs[i] = CopState.vz[i] = 0;
    LpcAnimComponent.setAsset(i, COP_CHARACTERS[character], 'walk');
    LpcAnimComponent.setFacingFrom(i, 'manual');
    LpcAnimComponent.setFacing(i, 0);
    LpcAnimComponent.tint[i] = 0xffffff;
    LpcAnimComponent.play(i, LEGS[kind], true);
    LpcAnimComponent.setPlaybackRate(i, pace(i, 1));
    ShadowCaster.setFootLength(i, 3);
    this.setScale(size, size);
    Transform.setZ(i, 0);
    Collider.setRadius(i, 4.8);
    Collider.visualRange[i] = 13;
    Collider.setCollisionLayer(i, LAYER.COP);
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
    hurtCop(i, damage, (dx / d) * 55, (dy / d) * 55, CAUSE.SHOT);
    if (CopState.health[i] > 0) bleed(hitX, hitY, 15, dx / d, dy / d, 12 + Math.floor(rng() * 40));
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    const go = playing();
    gibs = 0;
    const { act, alive, flashMs, health, kickX, kickY, lookIn, slowMs, speed, vx, vy } = CopState;
    const { x: X, y: Y } = Transform;
    const { separationX, separationY, separationCount } = NeighborAggregates;
    const takes = Math.min(1, TAKES_TO * s);
    const mostPush = MOST_PUSH / Math.max(s, 0.001);
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (act[i] !== WALK) {
        if (act[i] === FLYING) fly(i, ms, s);
        else fall(i, ms, s);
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
          const { push } = COPS[CopState.kind[i]];
          vx[i] += kx * push;
          vy[i] += ky * push;
          kickX[i] = 0;
          kickY[i] = 0;
        }
        LpcAnimComponent.tint[i] = (flashMs[i] -= ms) > 0 ? 0xff8070 : slowMs[i] > 0 ? 0x9cc4ff : 0xffffff;
      }
      const x = X[i];
      const y = Y[i];
      if (!go) continue;
      let c = (x / CELL) | 0;
      let r = (y / CELL) | 0;
      c = c < 0 ? 0 : c >= COLUMNS ? COLUMNS - 1 : c;
      r = r < 0 ? 0 : r >= ROWS ? ROWS - 1 : r;
      const cell = r * COLUMNS + c;
      let pace1 = speed[i];
      if (slowMs[i] > 0) {
        pace1 *= 0.5;
        if ((slowMs[i] -= ms) <= 0) dry(i);
      }
      const round = separationCount[i];
      if (round > ROOM) pace1 *= round >= FULL ? 0.05 : (FULL - round) / (FULL - ROOM);
      const wx = WAY_X[cell] * pace1;
      const wy = WAY_Y[cell] * pace1;
      let px = separationX[i] * PUSH_APART;
      let py = separationY[i] * PUSH_APART;
      const push = Math.sqrt(px * px + py * py);
      if (push > mostPush) {
        px *= mostPush / push;
        py *= mostPush / push;
      }
      const nx = vx[i] + (wx + px - vx[i]) * takes;
      const ny = vy[i] + (wy + py - vy[i]) * takes;
      vx[i] = nx;
      vy[i] = ny;
      // Nothing throws them back out of the field: past its edge they would pile up.
      const to = x + nx * s;
      Transform.setPosition(i, to < 2 ? 2 : to, y + ny * s);
      if (lookIn[i]-- !== 0) continue;
      lookIn[i] = LOOK_EVERY;
      LpcAnimComponent.setFacing(i, Math.atan2(wy, wx));
      // They storm the whole front of the barn, not its door alone: a point would hold them all up.
      if (LEFT[cell] < BARN_REACH) getIn(i);
      // At the road's edge they tread the crops down.
      else if (OFF[cell] > ROAD_HALF * 0.9 && rng() < 0.08) flatten(x, y, 8);
    }
  }
}

/** Its legs' pace for its speed, `share` of it. */
function pace(i, share) {
  const speed = CopState.speed[i] * share;
  return CopState.kind[i] === KIND.FAST ? speed / 105 : speed / 36;
}

/** Soaks cop `i` for `ms`: it goes at half its speed. */
export function soak(i, ms) {
  if (CopState.alive[i] !== 1) return;
  if (CopState.slowMs[i] <= 0) LpcAnimComponent.setPlaybackRate(i, pace(i, 0.5));
  CopState.slowMs[i] = Math.max(CopState.slowMs[i], ms);
}
function dry(i) {
  LpcAnimComponent.setPlaybackRate(i, pace(i, 1));
  LpcAnimComponent.tint[i] = 0xffffff;
}

/** Into the barn. */
function getIn(i) {
  if (!GOD) Siege.barn.add(-COPS[CopState.kind[i]].harm);
  if (rng() < 0.15) SoundManager.play('gate', BARN.doorX, BARN.doorY);
  Cop.despawn(i);
}

function die(i, kx, ky) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const cause = CopState.cause[i];
  const kick = Math.sqrt(kx * kx + ky * ky);
  CopState.alive[i] = 0;
  CopState.flashMs[i] = 0;
  CopState.ms[i] = 0;
  Siege.kills.add(1);
  // Cents by chance: over a wave they add up.
  const pay = COPS[CopState.kind[i]].pays * payOf(Siege.wave[0]);
  const whole = Math.floor(pay + rng());
  if (whole > 0) Siege.money.add(whole);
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
  Collider.visualRange[i] = 0;
  LpcAnimComponent.setPlaybackRate(i, 1);
  LpcAnimComponent.tint[i] = cause === CAUSE.FIRE ? 0x5a5048 : cause === CAUSE.LASER ? 0x8a7a70 : 0xffffff;
  LpcAnimComponent.setFacing(i, Math.atan2(-uy, -ux));
  if (cause === CAUSE.BLAST) {
    // Thrown through the air.
    CopState.act[i] = FLYING;
    CopState.vz[i] = 110 + kick * 0.28;
    CopState.vx[i] = kx * 0.55;
    CopState.vy[i] = ky * 0.55;
    LpcAnimComponent.play(i, 'blast_launch', false);
    return;
  }
  CopState.act[i] = DYING;
  CopState.vx[i] += kx;
  CopState.vy[i] += ky;
  LpcAnimComponent.play(i, cause === CAUSE.FIRE || cause === CAUSE.LASER ? 'fall_backward' : DEATHS[Math.floor(rng() * DEATHS.length)], false);
  if (rng() < 0.03) SoundManager.play('hurt', x, y);
}

/** Falling: it slides to a stop, bleeds, and lies down. */
function fall(i, ms, s) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const slows = Math.exp(-4 * s);
  CopState.vx[i] *= slows;
  CopState.vy[i] *= slows;
  Transform.setPosition(i, x + CopState.vx[i] * s, y + CopState.vy[i] * s);
  if ((CopState.ms[i] += ms) >= DYING_MS || LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i)) layDown(i);
  else if (CopState.cause[i] !== CAUSE.FIRE && rng() < 0.12) ParticleEmitter.emitPreset(DRIP, x, y, 14, 6);
}

function fly(i, ms, s) {
  const before = CopState.ms[i];
  CopState.ms[i] = before + ms;
  CopState.vz[i] -= GRAVITY * s;
  const z = Transform.z[i] + CopState.vz[i] * s;
  const vx = CopState.vx[i];
  const vy = CopState.vy[i];
  const x = Transform.x[i] + vx * s;
  const y = Transform.y[i] + vy * s;
  Transform.setPosition(i, x, y);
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
export const COP_POOL = MAX_COPS + Math.min(3000, 400 + Math.round(MAX_COPS * 0.2));

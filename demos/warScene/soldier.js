// soldier.js: the people of both sides, thousands of each: how they walk, fight, work and die.
//
// There is no physics engine here. A soldier goes the way its order's flow field says (nav.js), is pushed off its own by the
// boids' separation, which the spatial workers sum for it, and asks a scout who is near (scouts.js). It thinks a few times a
// second and moves every frame. Any logic worker may hurt one (unit.js's hurt); only its own tick kills it, so it dies once.

import { veil, watched } from './fog.js';
import { blownParts, bleedInFlight, bleedOnLanding, burstIntoGibs } from '../lpcBlastScene/gore.js';
import { flatten } from '../survivorsScene/crops.js';
import { bloodPool, stampBody } from '../survivorsScene/effects.js';
import { ROLL, pick } from './aim.js';
import { DRIP, SHOT, bleed, fireStraight, flame, lob, shoot } from './arms.js';
import { BLUE, RED, WORLD_H, WORLD_W, menLayer } from './params.js';
import { Building } from './base.js';
import { isFree, wayTo } from './nav.js';
import { RIPPLE, wetAt } from './river.js';
import { NAMED, SIGHT_PAST_REACH, Scout, mark } from './scouts.js';
import { CAUSE, ORDER, Unit, enlist, gapTo, hurt, isEnemy, learn, listen } from './unit.js';
import { ARM, ARMOR, FIRST_VEHICLE, FOOD, GOLD, GOODS, SOLDIERS, VEHICLES, WOOD, WORKER } from './units.js';
import { Wheels } from './vehicle.js';
import { Nodes, War, nearestNode, playing } from './war.js';

const {
  Camera, Collider, Component, Decal, GameObject, LpcAnimComponent, NeighborAggregates, ParticleEmitter, ShadowCaster, SoundManager,
  SpriteRenderer, Transform, rng,
} = WEED;
const TAU = Math.PI * 2;

const READY = 0;
const DYING = 1;
const FLYING = 2;
/** Inside a vehicle, Unit.aim. */
const RIDING = 4;

/** What it is seen doing. */
const POSE = Object.freeze({ NONE: 0, STAND: 1, GO: 2, AIM: 3, SHOOT: 4, WORK: 5, CARRY: 6, DIG: 7 });
const DEATHS = ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
/** The action of each pose for each kind, [name, loop, whether its pace is that of its legs]. */
const POSES = SOLDIERS.map(({ gun, key }) => {
  if (key === 'worker') {
    return { 1: ['idle', true], 2: ['walk', true, 34], 5: ['slash', true], 6: ['bag_walk', true, 34], 7: ['thrust', true] };
  }
  if (!gun) return { 1: ['idle', true], 2: ['run', true, 88], 3: ['idle', true], 4: ['throw', false] };
  return { 1: [`${gun}_walk`, true, 0], 2: [`${gun}_run`, true, 88], 3: [`${gun}_aim`, true], 4: [gun === 'shotgun' ? `${gun}_aim` : `${gun}_shoot`, gun === 'shotgun'] };
});
/** Every character: its asset's name, by side and kind; and what each loads. */
const LOOKS = [BLUE, RED].map((side) => SOLDIERS.map(({ look }) => look.map((name) => `${side === BLUE ? 'blue' : 'red'}-${name}`)));
/**
 * The files hold just what is played here, each frame one picture (tools/flatten_lpc.py), so a soldier is one quad and not a
 * dozen; and the walk, for where the loose parts rest.
 */
export const armyAssets = Object.fromEntries(LOOKS.flatMap((kinds) => kinds.flatMap((names) => names.map((name) => [
  name, { url: `/demos/warScene/lpc/${name}.lpc`, excludedActions: name.includes('-work') ? [] : ['walk'] },
]))));
const CHARACTERS = Object.keys(armyAssets);

/** How hard the separation pushes, px/s for a sum of 1/px, and the most px it moves one a frame. */
const PUSH_APART = 760;
const MOST_PUSH = 2;
const TAKES_TO = 8;
/** With more than ROOM touching it a walker slows down, as people do in a crowd. */
const ROOM = 9;
const FULL = 18;
/** Ms from one thought to the next, by the war's clock: a fast screen or a slow one changes nothing. */
const THINK_MS = 165;
/** Near enough to its place; and how far it is pushed off it before it walks back. */
const THERE = 7;
const OFF = 17;
/** A guard chases this far from its place. */
const LEASH = 230;
/** Of its pace, in water. */
const WADES = 0.62;
const DYING_MS = 1500;
const GRAVITY = 720;
const GIB_KICK = 330;
/** The share of the dead that come apart, by CAUSE; how many a frame on each worker. */
const TORN = [0.08, 0, 0, 0.3, 1];
const GIBS_PER_FRAME = 7;
const LOAD = 30;
/** What a worker takes at a time, and how often, ms. */
const TAKES = 6;
const TAKES_MS = [620, 760, 820, 1000];

export class Man extends Component {
  static ARRAY_SCHEMA = {
    act: Uint8Array,
    pose: Uint8Array, // POSE
    character: Uint8Array, // in CHARACTERS
    sinceMs: Float32Array, // since it last thought
    fights: Uint8Array, // it stands and fires at Unit.target
    vx: Float32Array, // px/s it goes at
    vy: Float32Array,
    vz: Float32Array,
    wayX: Float32Array, // where it wants to go, a unit vector; 0, 0 to stand
    wayY: Float32Array,
    coolMs: Float32Array,
    ms: Float32Array,
    size: Float32Array,
    wasX: Float32Array,
    wasY: Float32Array,
    wet: Uint8Array, // it wades
    still: Uint8Array, // thinks in a row it did not get on
    /** A worker's: 0 to the node, 1 at it, 2 to a depot; the node it holds; the depot; what it carries. */
    phase: Uint8Array,
    node: Int32Array,
    depot: Int32Array,
    load: Uint8Array,
    good: Uint8Array,
  };
}

let gibs = 0;
const _way = new Float64Array(2);

function setPose(i, pose) {
  if (Man.pose[i] === pose) return;
  Man.pose[i] = pose;
  const [action, loop, stride] = POSES[Unit.kind[i]][pose];
  LpcAnimComponent.play(i, action, loop);
  LpcAnimComponent.setPlaybackRate(i, stride === undefined ? 0.9 + ((i * 7) % 10) * 0.02 : stride === 0 ? 0 : SOLDIERS[Unit.kind[i]].speed / stride);
}

class Soldier extends GameObject {
  static components = [Collider, LpcAnimComponent, ShadowCaster, Unit, Man];

  static onSpawned(i, { side = BLUE, kind = 1, goalX = NaN, goalY = NaN, order = ORDER.GUARD, aim = -1, health = 1, facing = Math.PI / 2 } = {}) {
    const is = SOLDIERS[kind];
    enlist(i, side, kind, ARMOR.MAN, is.health * (0.9 + rng() * 0.2) * health, 5);
    if (goalX === goalX) {
      Unit.goalX[i] = Unit.viaX[i] = goalX;
      Unit.goalY[i] = Unit.viaY[i] = goalY;
    }
    Unit.order[i] = order;
    Unit.aim[i] = aim;
    const looks = LOOKS[side][kind];
    const name = looks[Math.floor(rng() * looks.length)];
    Man.character[i] = CHARACTERS.indexOf(name);
    Man.act[i] = READY;
    Man.pose[i] = POSE.NONE;
    Man.sinceMs[i] = rng() * THINK_MS;
    Man.fights[i] = Man.phase[i] = Man.load[i] = Man.still[i] = 0;
    Man.vx[i] = Man.vy[i] = Man.vz[i] = Man.wayX[i] = Man.wayY[i] = Man.ms[i] = 0;
    Man.coolMs[i] = rng() * 500;
    Man.node[i] = Man.depot[i] = -1;
    Man.wasX[i] = Man.wasY[i] = 0;
    const size = 0.57 + rng() * 0.06;
    Man.size[i] = size;
    LpcAnimComponent.setAsset(i, name, POSES[kind][1][0], { scaleX: size, scaleY: size });
    LpcAnimComponent.setFacingFrom(i, 'manual');
    LpcAnimComponent.setFacing(i, facing);
    LpcAnimComponent.tint[i] = 0xffffff;
    setPose(i, POSE.STAND);
    veil(i, side, Transform.x[i], Transform.y[i]);
    ShadowCaster.setFootLength(i, 3);
    Transform.setZ(i, 0);
    Collider.setRadius(i, 4.8);
    Collider.visualRange[i] = 15;
    Collider.setCollisionLayer(i, menLayer(side));
    if (order !== ORDER.GATHER) return;
    Man.good[i] = Nodes.good[aim];
    take(i, aim);
  }

  static onDespawned(i) {
    Unit.alive[i] = 0;
    Unit.chosen[i] = 0;
    letGo(i);
  }

  static onAnimationEvent(i, name) {
    if (Man.act[i] !== READY || Man.fights[i] === 0) return;
    if (name === 'fire') fire(i);
    else if (name === 'release') throwOne(i);
  }

  static onAnimationEnd(i) {
    if (Man.act[i] === READY && Man.pose[i] === POSE.SHOOT) setPose(i, POSE.AIM);
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    const go = playing();
    gibs = 0;
    const { act, wet, sinceMs, fights, vx, vy, wayX, wayY, coolMs } = Man;
    const { alive, flashMs, health, kickX, kickY, kind, ask, done } = Unit;
    const { x: X, y: Y } = Transform;
    const { separationX, separationY, separationCount } = NeighborAggregates;
    const takes = Math.min(1, TAKES_TO * s);
    const mostPush = MOST_PUSH / Math.max(s, 0.001);
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (act[i] !== READY) {
        if (act[i] === RIDING) ride(i);
        else if (act[i] === FLYING) fly(i, ms, s);
        else fall(i, ms, s);
        continue;
      }
      if (alive[i] !== 1) continue;
      if (flashMs[i] > 0) {
        const kx = kickX[i];
        const ky = kickY[i];
        if (health[i] <= 0) {
          die(i, kx, ky);
          continue;
        }
        if (kx !== 0 || ky !== 0) {
          vx[i] += kx * 0.8;
          vy[i] += ky * 0.8;
          kickX[i] = 0;
          kickY[i] = 0;
        }
        LpcAnimComponent.tint[i] = (flashMs[i] -= ms) > 0 ? 0xff8070 : 0xffffff;
      }
      if (!go) continue;
      if (ask[i] !== done[i]) {
        listen(i);
        heed(i);
      }
      const since = sinceMs[i] + ms;
      sinceMs[i] = since;
      if (since >= THINK_MS) {
        sinceMs[i] = 0;
        think(i, since);
      }
      if (fights[i] === 1) attack(i, ms);
      else if (coolMs[i] > 0) coolMs[i] -= ms;
      // Where it goes: its way, and off its neighbours.
      let px = separationX[i] * PUSH_APART;
      let py = separationY[i] * PUSH_APART;
      const push = Math.sqrt(px * px + py * py);
      const wx = wayX[i];
      const wy = wayY[i];
      const walks = wx !== 0 || wy !== 0;
      // One that stands puts up with being touched: a rank that fires does not jostle.
      if (push < (walks ? 1 : 9)) px = py = 0;
      else if (push > mostPush) {
        px *= mostPush / push;
        py *= mostPush / push;
      }
      if (!walks && px === 0 && py === 0 && vx[i] * vx[i] + vy[i] * vy[i] < 9) {
        vx[i] = vy[i] = 0;
        continue;
      }
      let pace = 0;
      if (walks) {
        pace = SPEEDS[kind[i]] * (wet[i] === 1 ? WADES : 1);
        const round = separationCount[i];
        if (round > ROOM) pace *= round >= FULL ? 0.3 : 1 - (0.7 * (round - ROOM)) / (FULL - ROOM);
      }
      const nx = vx[i] + (wx * pace + px - vx[i]) * takes;
      const ny = vy[i] + (wy * pace + py - vy[i]) * takes;
      vx[i] = nx;
      vy[i] = ny;
      step(i, X[i], Y[i], nx * s, ny * s);
    }
  }
}
const SPEEDS = Float32Array.from(SOLDIERS, (is) => is.speed);

/** Moves it, along what is solid and never into it. */
function step(i, x, y, dx, dy) {
  let tx = x + dx;
  let ty = y + dy;
  if (!isFree(tx, ty) && isFree(x, y)) {
    if (isFree(tx, y)) ty = y;
    else if (isFree(x, ty)) tx = x;
    else return;
  }
  Transform.setPosition(i, tx < 60 ? 60 : tx > WORLD_W - 60 ? WORLD_W - 60 : tx, ty < 90 ? 90 : ty > WORLD_H - 40 ? WORLD_H - 40 : ty);
}

function stand(i) {
  Man.wayX[i] = 0;
  Man.wayY[i] = 0;
}

/** Sets off for (x, y), and says how far it is. */
function goTo(i, x, y, viaX, viaY, pose = POSE.GO) {
  const d = wayTo(Transform.x[i], Transform.y[i], x, y, viaX, viaY, _way);
  Man.wayX[i] = _way[0];
  Man.wayY[i] = _way[1];
  LpcAnimComponent.setFacing(i, Math.atan2(_way[1], _way[0]));
  setPose(i, pose);
  return d;
}

/** A new order: it does not wait for its next thought. */
function heed(i) {
  Man.fights[i] = 0;
  Man.still[i] = 0;
  // At once, but not ten thousand in one frame.
  Man.sinceMs[i] = THINK_MS * (0.45 + rng() * 0.55);
  const gathers = Unit.order[i] === ORDER.GATHER && Unit.kind[i] === WORKER;
  if (!gathers) {
    if (Unit.order[i] === ORDER.GATHER) Unit.order[i] = ORDER.MOVE;
    letGo(i);
    return;
  }
  take(i, Unit.aim[i]);
  // With its hands full of something else, it lets it fall.
  if (Man.load[i] > 0 && Man.node[i] >= 0 && Man.good[i] !== Nodes.good[Man.node[i]]) Man.load[i] = 0;
  Man.phase[i] = Man.load[i] >= LOAD ? 2 : 0;
}

/** Through the water it goes slower, and leaves rings. */
function wade(i, x, y) {
  const wet = wetAt(x, y) > 0 ? 1 : 0;
  Man.wet[i] = wet;
  if (wet === 1 && rng() < (Man.wayX[i] !== 0 || Man.wayY[i] !== 0 ? 0.55 : 0.1) && watched(x, y)) ParticleEmitter.emitPreset(RIPPLE, x, y, 0, 1);
}

/** `ms` since the last time. */
function think(i, ms) {
  const kind = Unit.kind[i];
  const x = Transform.x[i];
  const y = Transform.y[i];
  const side = Unit.side[i];
  mark(side, x, y);
  veil(i, side, x, y);
  wade(i, x, y);
  if (kind === WORKER && Unit.order[i] === ORDER.GATHER) {
    work(i, ms);
    return;
  }
  const order = Unit.order[i];
  if (order === ORDER.BOARD) {
    board(i, x, y);
    return;
  }
  if (Unit.rank[i] === 2 && Unit.health[i] < Unit.full[i]) Unit.health[i] = Math.min(Unit.full[i], Unit.health[i] + ms * 0.0025);
  const { weapon } = SOLDIERS[kind];
  let target = Unit.target[i];
  if (!weapon || order === ORDER.MOVE) target = -1;
  else if (order === ORDER.ATTACK) {
    target = Unit.aim[i];
    if (!isEnemy(target, side)) {
      // Done: it hunts on round there.
      target = -1;
      Unit.order[i] = ORDER.HUNT;
      Unit.goalX[i] = x;
      Unit.goalY[i] = y;
    }
  } else {
    const sight = weapon.range + (order === ORDER.HOLD ? 0 : SIGHT_PAST_REACH);
    if (!isEnemy(target, side) || gapTo(target, x, y) > sight || rng() < 0.12) target = pick(x, y, side, weapon, sight);
    // A guard does not follow far.
    if (target >= 0 && order === ORDER.GUARD && gapTo(target, x, y) > weapon.range
      && (x - Unit.goalX[i]) ** 2 + (y - Unit.goalY[i]) ** 2 > LEASH * LEASH) target = -1;
  }
  Unit.target[i] = target;
  if (target >= 0) {
    if (gapTo(target, x, y) <= weapon.range) {
      Man.fights[i] = 1;
      stand(i);
      LpcAnimComponent.setFacing(i, Math.atan2(Transform.y[target] - y, Transform.x[target] - x));
      if (Man.pose[i] !== POSE.SHOOT) setPose(i, POSE.AIM);
      return;
    }
    Man.fights[i] = 0;
    // Round what is in between by the order's own field: one for each target would keep the navigation busy for nothing. A
    // guard has none, and takes that of the place the target is in.
    const guards = order === ORDER.GUARD;
    goTo(i, Transform.x[target], Transform.y[target], guards ? placeOf(Transform.x[target]) : Unit.viaX[i], guards ? placeOf(Transform.y[target]) : Unit.viaY[i]);
    return;
  }
  Man.fights[i] = 0;
  const walks = Man.wayX[i] !== 0 || Man.wayY[i] !== 0;
  const dx = Unit.goalX[i] - x;
  const dy = Unit.goalY[i] - y;
  const d2 = dx * dx + dy * dy;
  if (d2 < (walks ? THERE * THERE : OFF * OFF) || order === ORDER.HOLD) {
    arrive(i);
    return;
  }
  goTo(i, Unit.goalX[i], Unit.goalY[i], Unit.viaX[i], Unit.viaY[i], Man.load[i] > 0 ? POSE.CARRY : POSE.GO);
  // Somebody has its place, or the way is full: near enough is there.
  const on = (x - Man.wasX[i]) ** 2 + (y - Man.wasY[i]) ** 2;
  Man.wasX[i] = x;
  Man.wasY[i] = y;
  if (on > 9) Man.still[i] = 0;
  else if (++Man.still[i] > 5 && d2 < 170 * 170) {
    Unit.goalX[i] = x;
    Unit.goalY[i] = y;
    arrive(i);
  }
}
/** On its way to the vehicle Unit.aim, and in, if there is room. */
function board(i, x, y) {
  const car = Unit.aim[i];
  Man.fights[i] = 0;
  const { seats = 0 } = VEHICLES[Unit.kind[car] - FIRST_VEHICLE] ?? {};
  const slot = car - ROLL.vehicles.startIndex;
  if (car < 0 || Unit.alive[car] !== 1 || Unit.side[car] !== Unit.side[i] || War.seats.load(slot) >= seats) {
    Unit.order[i] = ORDER.GUARD;
    Unit.goalX[i] = x;
    Unit.goalY[i] = y;
    arrive(i);
    return;
  }
  if (gapTo(car, x, y) > 16) {
    goTo(i, Transform.x[car], Transform.y[car], placeOf(Transform.x[car]), placeOf(Transform.y[car]));
    return;
  }
  // Two that take the last seat at once: one gives it back.
  if (War.seats.add(1, slot) >= seats) {
    War.seats.add(-1, slot);
    return;
  }
  stand(i);
  Unit.alive[i] = 2;
  Unit.chosen[i] = 0;
  Man.act[i] = RIDING;
  Man.phase[i] = Wheels.opens[car];
  Man.vx[i] = Man.vy[i] = 0;
  Collider.visualRange[i] = 0;
  SpriteRenderer.setVisible(i, false);
}

/** Inside: out when the vehicle opens, or is no more. */
function ride(i) {
  const car = Unit.aim[i];
  const lives = Unit.alive[car] === 1 && Unit.side[car] === Unit.side[i];
  if (lives && Wheels.opens[car] === Man.phase[i]) {
    Man.wasX[i] = Transform.x[car];
    Man.wasY[i] = Transform.y[car];
    // Out of everybody's way meanwhile.
    Transform.setPosition(i, 60 + (i % 50) * 18, 30);
    return;
  }
  const x = Man.wasX[i];
  const y = Man.wasY[i];
  const angle = rng() * TAU;
  let toX = x + Math.cos(angle) * 40;
  let toY = y + Math.sin(angle) * 30;
  if (!isFree(toX, toY)) [toX, toY] = [x, y];
  if (lives) War.seats.add(-1, car - ROLL.vehicles.startIndex);
  Transform.setPosition(i, toX, toY);
  Man.act[i] = READY;
  Man.phase[i] = 0;
  Unit.alive[i] = 1;
  Unit.done[i] = Unit.ask[i];
  Unit.order[i] = ORDER.GUARD;
  Unit.goalX[i] = Unit.viaX[i] = x + Math.cos(angle) * (62 + rng() * 26);
  Unit.goalY[i] = Unit.viaY[i] = y + Math.sin(angle) * (50 + rng() * 22);
  Unit.target[i] = -1;
  Collider.visualRange[i] = 15;
  veil(i, Unit.side[i], toX, toY);
  // A burning one lets go of few unhurt.
  if (!lives) hurt(i, Unit.full[i] * (0.5 + rng() * 2.6), ARM.SHELL, Math.cos(angle) * 160, Math.sin(angle) * 160, CAUSE.BLAST);
}

/** The middle of the 128 px a place is in: whoever goes near there shares a field. */
const placeOf = (v) => Math.floor(v / 128) * 128 + 64;

function arrive(i) {
  stand(i);
  Man.still[i] = 0;
  if (Unit.order[i] === ORDER.MOVE || Unit.order[i] === ORDER.HUNT) Unit.order[i] = ORDER.GUARD;
  setPose(i, POSE.STAND);
}

// ---- it fires ----

function attack(i, ms) {
  const kind = Unit.kind[i];
  const weapon = SOLDIERS[kind].weapon.ranks[Unit.rank[i]];
  const target = Unit.target[i];
  if (target < 0 || Unit.alive[target] !== 1) {
    Man.fights[i] = 0;
    Man.sinceMs[i] = THINK_MS;
    return;
  }
  Man.coolMs[i] -= ms;
  if (weapon.arm === ARM.FLAME) {
    const burns = Man.coolMs[i] <= 0;
    if (burns) {
      Man.coolMs[i] = weapon.every;
      learn(i, weapon.every);
    }
    flame(Transform.x[i], Transform.y[i], 17, target, weapon, Unit.side[i], burns);
    return;
  }
  if (Man.coolMs[i] > 0 || Man.pose[i] === POSE.SHOOT) return;
  Man.coolMs[i] = weapon.every * (0.85 + rng() * 0.3);
  learn(i, weapon.every);
  LpcAnimComponent.setFacing(i, Math.atan2(Transform.y[target] - Transform.y[i], Transform.x[target] - Transform.x[i]));
  setPose(i, POSE.SHOOT);
}

const GUN_HEIGHT = 18;
/** A shot leaves the gun: the animation says when. */
function fire(i) {
  const target = Unit.target[i];
  if (target < 0 || Unit.alive[target] !== 1) return;
  const weapon = SOLDIERS[Unit.kind[i]].weapon.ranks[Unit.rank[i]];
  const x = Transform.x[i];
  const y = Transform.y[i];
  const dx = Transform.x[target] - x;
  const dy = Transform.y[target] - y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const mx = x + (dx / d) * 14;
  const my = y + (dy / d) * 8;
  if (weapon.arm === ARM.GUN) {
    shoot(mx, my, GUN_HEIGHT, target, weapon, 0.85);
    return;
  }
  // From afar a rocket goes a little wide of a man.
  const off = Unit.armor[target] === ARMOR.MAN ? d * 0.06 : d * 0.03;
  fireStraight(SHOT.ROCKET, mx, my, GUN_HEIGHT + 4, target, Transform.x[target] + (rng() - 0.5) * off, Transform.y[target] + (rng() - 0.5) * off, weapon, Unit.side[i]);
  if (watched(x, y, 80) && rng() < 0.5) SoundManager.play('rocket', x, y);
}

function throwOne(i) {
  const target = Unit.target[i];
  if (target < 0 || Unit.alive[target] !== 1) return;
  const weapon = SOLDIERS[Unit.kind[i]].weapon.ranks[Unit.rank[i]];
  const x = Transform.x[i];
  const y = Transform.y[i];
  const seconds = 0.65 + gapTo(target, x, y) / 420;
  lob(SHOT.GRENADE, x, y, 20, target, Transform.x[target] + (rng() - 0.5) * 26, Transform.y[target] + (rng() - 0.5) * 20, seconds, weapon, Unit.side[i]);
}

// ---- it works ----

/** Holds node `node` (-1: none). */
function take(i, node) {
  if (Man.node[i] === node) return;
  letGo(i);
  if (node < 0) return;
  Man.node[i] = node;
  Nodes.hands.add(1, node);
}
function letGo(i) {
  if (Man.node[i] < 0) return;
  Nodes.hands.add(-1, Man.node[i]);
  Man.node[i] = -1;
}

function work(i, ms) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  let node = Man.node[i];
  if (Man.phase[i] < 2 && (node < 0 || Nodes.left.view[node] <= 0)) {
    // Its patch is done: the next of the same, or home with what it has.
    const good = node >= 0 ? Nodes.good[node] : Man.good[i];
    if (Man.load[i] > 0 && node >= 0 && Man.load[i] >= LOAD / 2) Man.phase[i] = 2;
    else {
      node = nearestNode(good, x, y, 1500);
      if (node < 0) {
        letGo(i);
        Unit.order[i] = ORDER.GUARD;
        Unit.goalX[i] = x;
        Unit.goalY[i] = y;
        arrive(i);
        return;
      }
      take(i, node);
      Man.phase[i] = 0;
    }
  }
  if (Man.phase[i] === 2) {
    bring(i, x, y);
    return;
  }
  // Each has its own spot round it.
  const reach = Nodes.reach[node];
  const angle = i * 2.399;
  const spotX = Nodes.x[node] + Math.cos(angle) * reach;
  const spotY = Nodes.y[node] + Math.sin(angle) * reach * 0.7;
  const good = Nodes.good[node];
  if (Man.phase[i] === 0) {
    const d = goTo(i, spotX, spotY, Nodes.x[node], Nodes.y[node] + reach);
    const near = (Nodes.x[node] - x) ** 2 + (Nodes.y[node] - y) ** 2 < (reach + 26) ** 2;
    if (d > 12 && !(near && stuck(i, x, y))) return;
    Man.phase[i] = 1;
    Man.good[i] = good;
    Man.ms[i] = 0;
    stand(i);
    LpcAnimComponent.setFacing(i, Math.atan2(Nodes.y[node] - y, Nodes.x[node] - x));
    setPose(i, good === GOLD ? POSE.DIG : POSE.WORK);
    return;
  }
  Man.ms[i] += ms;
  if (Man.ms[i] < TAKES_MS[good]) return;
  Man.ms[i] -= TAKES_MS[good];
  const before = Nodes.left.add(-TAKES, node);
  // Two at the last of it: both take, and one of them finishes it.
  if (before > 0 && before <= TAKES) finish(node, good);
  Man.load[i] += TAKES;
  if (good === FOOD) flatten(x + (rng() - 0.5) * 34, y + (rng() - 0.5) * 24, 9);
  if (rng() < 0.12 && watched(x, y)) SoundManager.play(good === WOOD ? 'chop' : good === GOLD ? 'dig' : 'reap', x, y);
  if (Man.load[i] >= LOAD) Man.phase[i] = 2;
}

function stuck(i, x, y) {
  const on = (x - Man.wasX[i]) ** 2 + (y - Man.wasY[i]) ** 2;
  Man.wasX[i] = x;
  Man.wasY[i] = y;
  if (on > 4) Man.still[i] = 0;
  else if (++Man.still[i] > 3) {
    Man.still[i] = 0;
    return true;
  }
  return false;
}

/** Nothing is left of `node`: a tree falls, a rock is gone; a patch grows back (director.js). */
function finish(node, good) {
  if (good === FOOD) {
    flatten(Nodes.x[node], Nodes.y[node], 40);
    Nodes.backMs[node] = 65000 + rng() * 25000;
    return;
  }
  const entity = Nodes.entity[node];
  Nodes.entity[node] = -1;
  if (entity < 0) return;
  if (good === WOOD) {
    Decal.stamp({ texture: '_whiteCircle_64x64', x: Nodes.x[node], y: Nodes.y[node], scaleX: 0.16, scaleY: 0.1, tint: 0x6a4a28, alpha: 1 });
    Decal.stamp({ texture: '_whiteCircle_64x64', x: Nodes.x[node], y: Nodes.y[node], scaleX: 0.11, scaleY: 0.065, tint: 0xb08a54, alpha: 1 });
  }
  GameObject.despawn(entity);
  War.solids.add(1);
}

/** Home with the load, to the nearest place that takes it. */
function bring(i, x, y) {
  let depot = Man.depot[i];
  const side = Unit.side[i];
  if (depot < 0 || Unit.alive[depot] !== 1 || Unit.side[depot] !== side) {
    depot = Man.depot[i] = Building.nearestDepot(side, Transform.x[i], Transform.y[i]);
    if (depot < 0) {
      stand(i);
      setPose(i, POSE.STAND);
      return;
    }
  }
  const doorX = Building.doorX(depot);
  const doorY = Building.doorY(depot);
  const spread = Building.wide(depot) * 0.36;
  const toX = doorX + (((i * 37) % 100) / 50 - 1) * spread;
  const d = goTo(i, toX, doorY, doorX, doorY, POSE.CARRY);
  if (d > 16 && !(d < 60 && stuck(i, x, y))) return;
  const good = Man.good[i];
  War.stock.add(Man.load[i], side * GOODS.length + good);
  War.earned.add(Man.load[i], side * GOODS.length + good);
  Man.load[i] = 0;
  Man.phase[i] = 0;
  Man.depot[i] = -1;
}

// ---- it dies ----

function die(i, kx, ky) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const cause = Unit.cause[i];
  const kick = Math.sqrt(kx * kx + ky * ky);
  Unit.alive[i] = 0;
  Unit.chosen[i] = 0;
  Unit.flashMs[i] = 0;
  letGo(i);
  Man.ms[i] = 0;
  Man.fights[i] = 0;
  War.lostMen.add(1, Unit.side[i]);
  const seen = watched(x, y, 200);
  const ux = kick > 0 ? kx / kick : 0;
  const uy = kick > 0 ? ky / kick : 1;
  if (seen && cause !== CAUSE.FIRE) bleed(x, y, 16, ux, uy, 60 + Math.floor(rng() * 260));
  const character = CHARACTERS[Man.character[i]];
  if (seen && gibs < GIBS_PER_FRAME && (cause === CAUSE.BLAST ? kick > GIB_KICK : rng() < TORN[cause])) {
    gibs++;
    const more = cause === CAUSE.BLAST || kick < 1 ? 1 : 330 / kick;
    burstIntoGibs({
      x, y, character, direction: LpcAnimComponent.directionName(i) || 'down', kickX: kx * more, kickY: ky * more, gibKick: 330,
      bloodAmount: 0.45, size: Man.size[i],
    });
    GameObject.despawn(i);
    return;
  }
  Collider.visualRange[i] = 0;
  Man.pose[i] = POSE.NONE;
  LpcAnimComponent.setPlaybackRate(i, 1);
  LpcAnimComponent.tint[i] = cause === CAUSE.FIRE ? 0x5a5048 : cause === CAUSE.BOLT ? 0x8a7a70 : 0xffffff;
  LpcAnimComponent.setFacing(i, Math.atan2(-uy, -ux));
  if (cause === CAUSE.BLAST) {
    Man.act[i] = FLYING;
    Man.vz[i] = 100 + kick * 0.28;
    Man.vx[i] = kx * 0.5;
    Man.vy[i] = ky * 0.5;
    LpcAnimComponent.play(i, 'blast_launch', false);
    return;
  }
  Man.act[i] = DYING;
  Man.vx[i] += kx;
  Man.vy[i] += ky;
  LpcAnimComponent.play(i, cause === CAUSE.FIRE || cause === CAUSE.BOLT ? 'fall_backward' : DEATHS[Math.floor(rng() * DEATHS.length)], false);
  if (seen && rng() < 0.05) SoundManager.play('hurt', x, y);
}

/** Falling: it slides to a stop, bleeds, and lies down. */
function fall(i, ms, s) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const slows = Math.exp(-4 * s);
  Man.vx[i] *= slows;
  Man.vy[i] *= slows;
  Transform.setPosition(i, x + Man.vx[i] * s, y + Man.vy[i] * s);
  if ((Man.ms[i] += ms) >= DYING_MS || LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i)) layDown(i);
  else if (Unit.cause[i] !== CAUSE.FIRE && rng() < 0.08 && watched(x, y)) ParticleEmitter.emitPreset(DRIP, x, y, 14, 5);
}

function fly(i, ms, s) {
  const before = Man.ms[i];
  Man.ms[i] = before + ms;
  Man.vz[i] -= GRAVITY * s;
  const z = Transform.z[i] + Man.vz[i] * s;
  const vx = Man.vx[i];
  const vy = Man.vy[i];
  const x = Transform.x[i] + vx * s;
  const y = Transform.y[i] + vy * s;
  Transform.setPosition(i, x, y);
  if (z > 0 || Man.vz[i] > 0) {
    Transform.setZ(i, Math.max(0, z));
    if (watched(x, y)) bleedInFlight({ x, y, z, vx, vy, vz: Man.vz[i], dtMs: ms, amount: 0.7 });
    if (before < 280 && before + ms >= 280) LpcAnimComponent.play(i, 'blast_fly', true);
    return;
  }
  if (watched(x, y)) bleedOnLanding({ x, y, vx, vy, impactSpeed: -Man.vz[i], amount: 0.7 });
  Transform.setZ(i, 0);
  Man.act[i] = DYING;
  Man.ms[i] = 0;
  LpcAnimComponent.play(i, 'blast_land', false);
}

/** The end of its death: its body on the floor for good, and the soldier back to the pool. */
function layDown(i) {
  const side = LpcAnimComponent.directionName(i);
  const fallX = side === 'left' ? 1 : side === 'right' ? -1 : 0;
  const fallY = side === 'up' ? 1 : side === 'down' ? -1 : 0;
  if (Unit.cause[i] !== CAUSE.FIRE) bloodPool(Transform.x[i], Transform.y[i], Man.size[i]);
  stampBody(blownParts(CHARACTERS[Man.character[i]], 'down'), Transform.x[i], Transform.y[i], fallX, fallY || (fallX ? 0 : -1), Man.size[i], LpcAnimComponent.tint[i]);
  GameObject.despawn(i);
}

// ---- the two sides ----

/** Kept apart from its own alone: what is solid is the navigation's, and a scout that stands among them pushes nobody. */
const apart = (own) => ({ separation: { radius: 15, floor: 3, falloff: 'linear', ofType: own } });

export class BlueSoldier extends Soldier {
  static get neighborAggregates() {
    return apart(BlueSoldier);
  }
}
export class RedSoldier extends Soldier {
  static get neighborAggregates() {
    return apart(RedSoldier);
  }
}
export const ARMY = [BlueSoldier, RedSoldier];

export class BlueScout extends Scout {
  static get neighborAggregates() {
    return { nearest: { ofType: RedSoldier, count: NAMED } };
  }
}
export class RedScout extends Scout {
  static get neighborAggregates() {
    return { nearest: { ofType: BlueSoldier, count: NAMED } };
  }
}

// soldier.js: the people of both sides, thousands of each: how they walk, fight, work and die.
//
// A soldier is a circle of Box2D's, so nobody stands on anybody. It goes the way its order's flow field says (nav.js), and knows
// the enemies nearest to it: the spatial workers find them (neighborAggregates, at the end of this file). It thinks a few times a
// second and leans to its way every frame. Any logic worker may hurt one (unit.js's hurt); only its own tick kills it, so it dies
// once.
//
// In a war for two (room.js) all that is the host's. The other page is told where each one is, its health, at whom it aims and what
// it is seen doing (networkSync), and shows it from that: "the other page's", further down.

import { veil, watched } from './fog.js';
import { blownParts, bleedInFlight, bleedOnLanding, burstIntoGibs } from '../lpcBlastScene/gore.js';
import { flatten } from '../survivorsScene/crops.js';
import { bloodPool, stampBody } from '../survivorsScene/effects.js';
import { ROLL, barrier, line, pick, shutBy } from './aim.js';
import { CHIPS, DRIP, SHOT, SPARKS, bleed, fireStraight, flame, lob, shoot, takeBullet } from './arms.js';
import { BLUE, CELL, GHOST_LAYER, MEN_MASK, QUERY_BIT, RED, WALL_MASK, menLayer } from './params.js';
import { BUILDINGS } from './buildings.js';
import { look, openSide, seen } from './dodge.js';
import { heedKnobs, onKnobs } from './knobs.js';
import { Building } from './base.js';
import { freeNear, isFree, treads, viaNear, wayTo } from './nav.js';
import { RIPPLE, wetAt } from './river.js';
import { CROWD, GORE, GUNS, WORK } from './tuning.js';
import { CAUSE, ORDER, TOLD, Unit, enlist, gapTo, hurt, isEnemy, learn, leave, leaves, listen, mend, wasHurt } from './unit.js';
import { ARM, ARMOR, FIRST_BUILDING, FIRST_VEHICLE, FOOD, GOLD, GOODS, SOLDIERS, VEHICLES, WOOD, WORKER } from './units.js';
import { Wheels } from './vehicle.js';
import { Nodes, War, nearestNode, playing } from './war.js';
import { SIGHT_PAST_REACH, mark } from './watch.js';

const {
  Camera, Collider, Component, Decal, GameObject, Grid, LpcAnimComponent, Network, ParticleEmitter, RigidBody, ShadowCaster, SoundManager,
  SpriteRenderer, Transform, rng,
} = WEED;
const TAU = Math.PI * 2;

const READY = 0;
const DYING = 1;
const FLYING = 2;
/** Its end was seen, and it keeps its place for a moment (unit.js, leave). */
const GONE = 3;
/** Inside a vehicle, Unit.aim. */
const RIDING = 4;

/** What it is seen doing. A worker goes to its work with the tool in its hand. */
const POSE = Object.freeze({
  NONE: 0, STAND: 1, GO: 2, AIM: 3, SHOOT: 4, CARRY: 5, REAP: 6, CHOP: 7, DIG: 8, GO_REAP: 9, GO_CHOP: 10, GO_DIG: 11,
  /** Who mends people, tanks or walls, at it. */
  MEND: 12,
});
/** By good (units.js): what one does with it, and how one goes to it. */
const WORKS = { [FOOD]: POSE.REAP, [WOOD]: POSE.CHOP, [GOLD]: POSE.DIG };
const TOOLED = { [FOOD]: POSE.GO_REAP, [WOOD]: POSE.GO_CHOP, [GOLD]: POSE.GO_DIG };
const DEATHS = ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
/** The action of each pose for each kind, [name, loop, whether its pace is that of its legs]. */
const POSES = SOLDIERS.map(({ gun, key, mends }) => {
  if (key === 'worker') {
    return {
      1: ['idle', true], 2: ['walk', true, 34], 5: ['bag_walk', true, 34], 6: ['reap', true], 7: ['chop', true], 8: ['dig', true],
      9: ['reap_walk', true, 34], 10: ['chop_walk', true, 34], 11: ['dig_walk', true, 34],
    };
  }
  if (key === 'medic') return { 1: ['idle', true], 2: ['run', true, 88], 12: ['spellcast', false] };
  if (mends) return { 1: ['idle', true], 2: ['run', true, 88], 12: ['mend', true] };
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

/** Its circle's radius, px. */
const BODY = 6;
/** Whoever mends does not walk up to an enemy it sees this near, px. */
const WARY = 215;
/** How far a kind sees, px: a little farther than it shoots, and whoever has nothing to shoot with, as far as it is wary. */
const seesOf = ({ weapon }) => (weapon ? weapon.range + SIGHT_PAST_REACH : WARY);
const SEES = SOLDIERS.map(seesOf);
/** How many of the enemies nearest to it the engine names to each: more than one, so that a rank spreads its fire (aim.js). */
const NAMED = 8;
/** Turned this much past the diagonal, rad, it is drawn from another side. */
const TURNS_PAST = 0.32;
/** Near enough to its place; and how far it is pushed off it before it walks back. */
const THERE = 7;
const OFF = 17;
/** Thinks that it gets on before it takes its whole room again. */
const SLIM_FOR = 5;
const DYING_MS = 1500;
const GRAVITY = 720;
/** A worker's blow lands this long after it starts, ms; and with its tool it reaches over what the grid keeps free of a building, px. */
const BLOW_LANDS = 320;
const OVER_WALLS = 32;

export class Man extends Component {
  static ARRAY_SCHEMA = {
    act: Uint8Array,
    pose: Uint8Array, // POSE
    seems: Uint8Array, // on a page that is told it, the pose it is shown in
    character: Uint8Array, // in CHARACTERS
    sinceMs: Float32Array, // since it last thought
    fights: Uint8Array, // it stands and fires at Unit.target
    barred: Uint8Array, // looks in a row that found one of its own, or a wall, in its line of fire
    walled: Uint8Array, // 1: a wall; 2: one of its own side's walls, which it can go up to and shoot over: `patient`
    aside: Int8Array, // the side it steps to for a clear line
    vx: Float32Array, // px/s it was thrown at
    vy: Float32Array,
    vz: Float32Array,
    wayX: Float32Array, // where it wants to go, a unit vector; 0, 0 to stand
    wayY: Float32Array,
    /** How it gets by the others (dodge.js): the share of its pace it goes at; the way and for how long it steps aside, ms, and whether it did. */
    pace: Float32Array,
    yieldX: Float32Array,
    yieldY: Float32Array,
    yieldMs: Float32Array,
    gave: Uint8Array,
    /** It squeezes through: thinks till it takes its whole room again, 0 when it has it. */
    slim: Uint8Array,
    /** Thinks in a row that it found no way through; and thinks it still waits, or goes along who shuts it (to its left, under 0). */
    shut: Uint8Array,
    waits: Uint8Array,
    flank: Int8Array,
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
    /** Who mends: whom it goes to, -1. Who fires: the wall it goes up to. */
    patient: Int32Array,
  };
}

/** What flies from under a pick, an axe. */
const chips = (low, high) => ParticleEmitter.define({
  texture: '_white', angleXY: { min: 0, max: TAU }, speed: { min: 8, max: 46 }, vz: { min: 40, max: 120 }, gravity: 520,
  lifespan: { min: 300, max: 560 }, scale: { min: 0.1, max: 0.26 }, tint: { min: low, max: high }, alpha: { from: 1, to: 0 },
});
/** What rises from whoever is mended. */
const CURE = ParticleEmitter.define({
  texture: 'sign_cross', speed: { min: 0, max: 5 }, vz: { min: 16, max: 26 }, gravity: 0, lifespan: { min: 620, max: 900 },
  scale: { from: 0.34, to: 0.62 }, tint: 0x7dff6a, alpha: { from: 1, to: 0 },
});
const STONE = chips(0x8a8478, 0xffd050);
const SPLINTERS = chips(0x7a5030, 0xd0a060);

let gibs = 0;
const _way = new Float64Array(2);
const _via = new Float64Array(2);
const _spot = new Float64Array(2);
const _near = new Int32Array(1024);
const _hurt = new Int32Array(8);

function setPose(i, pose) {
  if (Man.pose[i] === pose) return;
  Man.pose[i] = pose;
  play(i, pose);
}
function play(i, pose) {
  const [action, loop, stride] = POSES[Unit.kind[i]][pose];
  LpcAnimComponent.play(i, action, loop);
  LpcAnimComponent.setPlaybackRate(i, stride === undefined ? 0.9 + ((i * 7) % 10) * 0.02 : stride === 0 ? 0 : SOLDIERS[Unit.kind[i]].speed / stride);
}

class Soldier extends GameObject {
  static components = [RigidBody, Collider, LpcAnimComponent, ShadowCaster, Unit, Man];
  static networkSync = { Unit: TOLD, Man: ['pose'] };

  /** Its side is its class's, whoever spawns it. */
  static onSpawned(i, { kind = 1, goalX = NaN, goalY = NaN, order = ORDER.GUARD, aim = -1, health = 1, rank = 0, facing = Math.PI / 2 } = {}) {
    heedKnobs();
    const { side } = this;
    const is = SOLDIERS[kind];
    enlist(i, side, kind, ARMOR.MAN, is.health * (0.9 + rng() * 0.2) * health, 5, rank);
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
    Man.pose[i] = Man.seems[i] = POSE.NONE;
    Man.sinceMs[i] = rng() * CROWD.thinkMs;
    Man.fights[i] = Man.phase[i] = Man.load[i] = Man.still[i] = Man.barred[i] = 0;
    Man.aside[i] = i % 2 === 0 ? 1 : -1;
    Man.vx[i] = Man.vy[i] = Man.vz[i] = Man.wayX[i] = Man.wayY[i] = Man.ms[i] = 0;
    Man.pace[i] = 1;
    Man.yieldMs[i] = Man.gave[i] = Man.shut[i] = Man.waits[i] = Man.flank[i] = Man.slim[i] = 0;
    Man.coolMs[i] = rng() * 500;
    Man.node[i] = Man.depot[i] = Man.patient[i] = -1;
    Man.good[i] = WOOD;
    Man.wasX[i] = Man.wasY[i] = 0;
    const size = 0.57 + rng() * 0.06;
    Man.size[i] = size;
    LpcAnimComponent.setAsset(i, name, POSES[kind][1][0], { scaleX: size, scaleY: size });
    LpcAnimComponent.setFacingFrom(i, 'manual');
    LpcAnimComponent.setTurnMargin(i, TURNS_PAST);
    LpcAnimComponent.setFacing(i, facing);
    LpcAnimComponent.tint[i] = 0xffffff;
    setPose(i, POSE.STAND);
    veil(i, side, Transform.x[i], Transform.y[i]);
    ShadowCaster.setFootLength(i, 3);
    Transform.setZ(i, 0);
    Collider.setRadius(i, BODY);
    RigidBody.fixedRotation[i] = 1;
    Collider.visualRange[i] = SEES[kind];
    ghost(i, false);
    if (order !== ORDER.GATHER) return;
    Man.good[i] = Nodes.good[aim];
    take(i, aim);
  }

  static onDespawned(i) {
    // The host's word may come before it has fallen on this page.
    if (!Network.isHost && !Network.isCatchingUp && (Man.act[i] === DYING || Man.act[i] === FLYING)) stain(i);
    Unit.alive[i] = 0;
    Unit.chosen[i] = 0;
    letGo(i);
  }

  static onGotShot(i, damage, x, y, shooter) {
    takeBullet(i, damage, x, y, shooter);
  }

  static onAnimationEvent(i, name) {
    if (Man.act[i] !== READY || (Network.isHost ? Man.fights[i] === 0 : Man.seems[i] !== POSE.SHOOT)) return;
    if (name === 'fire') fire(i);
    else if (name === 'release') throwOne(i);
  }

  static onAnimationEnd(i) {
    if (Man.act[i] !== READY) return;
    if (!Network.isHost) {
      // Its pose is the host's to say: here it only stops looking so.
      if (Man.seems[i] === POSE.SHOOT) play(i, POSE.AIM);
      else if (Man.seems[i] === POSE.MEND) play(i, POSE.STAND);
      return;
    }
    if (Man.pose[i] === POSE.SHOOT) setPose(i, POSE.AIM);
    else if (Man.pose[i] === POSE.MEND) setPose(i, POSE.STAND);
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    const go = playing();
    gibs = 0;
    heedKnobs();
    const { thinkMs, wades } = CROWD;
    const { act, wet, sinceMs, fights, wayX, wayY, coolMs, pace, yieldX, yieldY, yieldMs, gave } = Man;
    const { alive, flashMs, health, kickX, kickY, kind, ask, done } = Unit;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (act[i] !== READY) {
        if (act[i] === RIDING) ride(i);
        else if (act[i] === FLYING) fly(i, ms, s);
        else if (act[i] === DYING) fall(i, ms);
        else leaves(i, ms);
        continue;
      }
      if (alive[i] !== 1) continue;
      if (health[i] <= 0) {
        die(i, kickX[i], kickY[i]);
        continue;
      }
      if (flashMs[i] > 0) {
        const kx = kickX[i];
        const ky = kickY[i];
        if (kx !== 0 || ky !== 0) {
          RigidBody.setVelocity(i, RigidBody.vx[i] + kx * 0.8, RigidBody.vy[i] + ky * 0.8);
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
      if (since >= thinkMs) {
        sinceMs[i] = 0;
        think(i, since);
      }
      if (fights[i] === 1) attack(i, ms);
      else if (coolMs[i] > 0) coolMs[i] -= ms;
      const own = SPEEDS[kind[i]] * (wet[i] === 1 ? wades : 1);
      if (yieldMs[i] > 0) {
        yieldMs[i] -= ms;
        gave[i] = 1;
        push(i, yieldX[i], yieldY[i], own * 0.75);
      } else push(i, wayX[i], wayY[i], own * pace[i]);
    }
  }

  /** On a page that is told of them, every frame: what is seen and heard of each. The host's own tick does it as it goes. */
  static tickAllOnAllScreens(list, count, dtRatio) {
    if (Network.isHost) return;
    gibs = 0;
    heedKnobs();
    const ms = dtRatio * 16.667;
    for (let k = 0; k < count; k++) appear(list[k], ms);
  }
}

// ---- the other page's ----

/** Soldier `i` as the host's word leaves it: alive, dying, or inside a vehicle. */
function appear(i, ms) {
  const act = Man.act[i];
  if (act === FLYING) fly(i, ms, ms * 0.001);
  else if (act === DYING) fall(i, ms);
  if (act === FLYING || act === DYING || act === GONE) return;
  if (Unit.alive[i] === 2) {
    if (act !== RIDING) SpriteRenderer.setVisible(i, false);
    Man.act[i] = RIDING;
    return;
  }
  if (act === RIDING) {
    Man.act[i] = READY;
    Man.sinceMs[i] = CROWD.thinkMs;
  }
  if (Unit.health[i] <= 0 || Unit.alive[i] === 0) {
    // What threw it is not told: a blast, any way; the rest, off whom it faced.
    const angle = Unit.cause[i] === CAUSE.BLAST ? rng() * TAU : LpcAnimComponent.facing[i] + Math.PI;
    const kick = Unit.cause[i] === CAUSE.BLAST ? 220 + rng() * 300 : 26;
    die(i, Math.cos(angle) * kick, Math.sin(angle) * kick);
    return;
  }
  if (wasHurt(i)) Unit.flashMs[i] = 90;
  if (Unit.flashMs[i] > 0) LpcAnimComponent.tint[i] = (Unit.flashMs[i] -= ms) > 0 ? 0xff8070 : 0xffffff;
  const pose = Man.pose[i];
  const target = Unit.target[i];
  const stands = pose === POSE.AIM || pose === POSE.SHOOT || WORKS_AT[pose] === 1;
  if (pose !== Man.seems[i]) {
    Man.seems[i] = pose;
    if (pose !== POSE.NONE) play(i, pose);
    LpcAnimComponent.setFacingFrom(i, POSES[Unit.kind[i]][pose]?.[2] > 0 ? 'velocity' : 'manual');
    if (stands && target >= 0) LpcAnimComponent.lookAt(i, Transform.x[target], Transform.y[target]);
  }
  // Its flames, and a worker's blows: no picture of theirs says when.
  const arm = SOLDIERS[Unit.kind[i]].weapon?.arm;
  if (stands && target >= 0 && (arm === ARM.FLAME || arm === ARM.BLOW)) attack(i, ms);
  if ((Man.sinceMs[i] += ms) < CROWD.thinkMs) return;
  Man.sinceMs[i] = 0;
  const x = Transform.x[i];
  const y = Transform.y[i];
  mark(Unit.side[i], x, y);
  veil(i, Unit.side[i], x, y);
  wade(i, x, y);
  if (stands && target >= 0) LpcAnimComponent.lookAt(i, Transform.x[target], Transform.y[target]);
}
/** The poses in which a worker is at something. */
const WORKS_AT = Uint8Array.from({ length: 13 }, (_, pose) => (pose >= POSE.REAP && pose <= POSE.DIG ? 1 : 0));

/** Box2D moves it, and keeps it off whoever and whatever it touches: here it only leans to its way at `pace`, or brakes. */
function push(i, wx, wy, pace) {
  const vx = RigidBody.vx[i];
  const vy = RigidBody.vy[i];
  if (wx === 0 && wy === 0) {
    if (vx * vx + vy * vy < 4) return;
    RigidBody.ax[i] = -vx * CROWD.stops;
    RigidBody.ay[i] = -vy * CROWD.stops;
    return;
  }
  let toX = wx * pace;
  let toY = wy * pace;
  const x = Transform.x[i];
  const y = Transform.y[i];
  const side = Unit.side[i];
  // The water is no body.
  if (!treads(side, x + toX * 0.08, y + toY * 0.08) && treads(side, x, y)) {
    if (treads(side, x + toX * 0.08, y)) toY = 0;
    else if (treads(side, x, y + toY * 0.08)) toX = 0;
  }
  let ax = (toX - vx) * CROWD.takesTo;
  let ay = (toY - vy) * CROWD.takesTo;
  // It leans on whoever is before it, and no harder; what threw it, it brakes with all it has.
  const a = Math.sqrt(ax * ax + ay * ay);
  if (a > CROWD.leans && vx * vx + vy * vy < 9000) {
    ax *= CROWD.leans / a;
    ay *= CROWD.leans / a;
  }
  RigidBody.ax[i] = ax;
  RigidBody.ay[i] = ay;
}
const SPEEDS = Float32Array.from(SOLDIERS, (is) => is.speed);
onKnobs(() => SPEEDS.set(SOLDIERS.map((is) => is.speed)));

/** The dying, and who is inside a vehicle: bullets fly through. */
function ghost(i, on) {
  Collider.isTrigger[i] = on ? 1 : 0;
  Collider.setCollisionLayer(i, on ? GHOST_LAYER : menLayer(Unit.side[i]));
  Collider.setCollisionMask(i, on ? 0 : 0xffffffff);
}

function stand(i) {
  Man.wayX[i] = 0;
  Man.wayY[i] = 0;
}

/** Sets off for (x, y), and says how far it is. It takes a turn in two or three thoughts, and gets by who is in its way. */
function goTo(i, x, y, viaX, viaY, pose = POSE.GO) {
  const atX = Transform.x[i];
  const atY = Transform.y[i];
  const d = wayTo(i, atX, atY, x, y, viaX, viaY, _way);
  seen.arrived = false;
  if (Man.waits[i] > 0) {
    Man.waits[i]--;
    stand(i);
    setPose(i, pose === POSE.GO ? POSE.STAND : pose);
    if (pose !== POSE.GO) LpcAnimComponent.setPlaybackRate(i, 0);
    return d;
  }
  let [wx, wy] = _way;
  const ox = Man.wayX[i];
  const oy = Man.wayY[i];
  if (d > 40 && ox * wx + oy * wy > 0.2) {
    wx = wx * 0.6 + ox * 0.4;
    wy = wy * 0.6 + oy * 0.4;
    const w = Math.sqrt(wx * wx + wy * wy);
    wx /= w;
    wy /= w;
  }
  if (d > 14) {
    look(i, atX, atY, wx, wy, SPEEDS[Unit.kind[i]]);
    Man.pace[i] = seen.pace;
    if (seen.comes) squeeze(i);
    if (Man.flank[i] !== 0) [wx, wy] = along(i, atX, atY, wx, wy);
    else {
      if (seen.shut) searches(i, atX, atY, wx, wy);
      else Man.shut[i] = 0;
      wx = seen.wayX;
      wy = seen.wayY;
    }
  } else Man.pace[i] = 1;
  Man.wayX[i] = wx;
  Man.wayY[i] = wy;
  const vx = RigidBody.vx[i] / SPEEDS[Unit.kind[i]];
  const vy = RigidBody.vy[i] / SPEEDS[Unit.kind[i]];
  LpcAnimComponent.setFacing(i, Math.atan2(wy + vy, wx + vx));
  legs(i, pose, Math.sqrt(vx * vx + vy * vy));
  return d;
}

/** Its legs go as it does, `share` of its pace; and one that is held stands. */
function legs(i, pose, share) {
  if (share < 0.15 && Man.still[i] > 1) {
    setPose(i, pose === POSE.GO ? POSE.STAND : pose);
    if (pose !== POSE.GO) LpcAnimComponent.setPlaybackRate(i, 0);
    return;
  }
  setPose(i, pose);
  LpcAnimComponent.setPlaybackRate(i, (SPEEDS[Unit.kind[i]] / POSES[Unit.kind[i]][pose][2]) * Math.min(1.2, Math.max(0.3, share)));
}

/** Along a line that shuts its way, a think more. */
function along(i, x, y, wx, wy) {
  const to = Math.sign(Man.flank[i]);
  Man.flank[i] -= to;
  const c = 0.94;
  const s = 0.34;
  const ax = -wy * to * c + wx * s;
  const ay = wx * to * c + wy * s;
  if (isFree(x + ax * 20, y + ay * 20)) return [ax, ay];
  Man.flank[i] = 0;
  return [wx, wy];
}

/** Nobody lets it through: after a moment it goes round by the end of the line, if it sees one, or waits a while. */
function searches(i, x, y, wx, wy) {
  if (++Man.shut[i] < 3) return;
  Man.shut[i] = 0;
  const to = openSide(x, y, wx, wy);
  if (to !== 0) Man.flank[i] = to * 9;
  else Man.waits[i] = 4 + Math.floor(rng() * 6);
}

/** A new order: it does not wait for its next thought. */
function heed(i) {
  Man.fights[i] = 0;
  Man.still[i] = 0;
  // At once, but not ten thousand in one frame.
  Man.sinceMs[i] = CROWD.thinkMs * (0.45 + rng() * 0.55);
  const gathers = Unit.order[i] === ORDER.GATHER && Unit.kind[i] === WORKER;
  Man.patient[i] = -1;
  // With nothing to fight with it goes where the others do.
  if (Unit.order[i] === ORDER.ATTACK && !SOLDIERS[Unit.kind[i]].weapon) Unit.order[i] = ORDER.HUNT;
  if (!gathers) {
    if (Unit.order[i] === ORDER.GATHER) Unit.order[i] = ORDER.MOVE;
    letGo(i);
    return;
  }
  take(i, Unit.aim[i]);
  // With its hands full of something else, it lets it fall.
  if (Man.load[i] > 0 && Man.node[i] >= 0 && Man.good[i] !== Nodes.good[Man.node[i]]) Man.load[i] = 0;
  Man.phase[i] = Man.load[i] >= WORK.load ? 2 : 0;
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
  if (Unit.rank[i] === 2) mend(i, ms * 0.0025);
  const { mends, weapon } = SOLDIERS[kind];
  if (mends && order !== ORDER.MOVE && tend(i, x, y, side, order, mends)) return;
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
    if (!isEnemy(target, side) || gapTo(target, x, y) > sight || rng() < 0.12) target = pick(i, weapon, sight);
    // A guard does not follow far.
    if (target >= 0 && order === ORDER.GUARD && gapTo(target, x, y) > weapon.range
      && (x - Unit.goalX[i]) ** 2 + (y - Unit.goalY[i]) ** 2 > CROWD.leash * CROWD.leash) target = -1;
  }
  // One that fires already lets it go a little farther: at the edge of its reach it would set off and stop all the time.
  let reaches = target >= 0 && gapOf(target, x, y, weapon) <= weapon.range + (Man.fights[i] === 1 ? 12 : 0);
  if (!reaches && weapon && (order === ORDER.HUNT || order === ORDER.ATTACK)) {
    // A wall of theirs shuts the way: through it.
    const wall = shutBy(i, target >= 0 ? Transform.x[target] : Unit.goalX[i], target >= 0 ? Transform.y[target] : Unit.goalY[i], Man.wayX[i], Man.wayY[i]);
    if (wall >= 0) {
      target = wall;
      reaches = gapOf(wall, x, y, weapon) <= weapon.range;
    }
  }
  Unit.target[i] = target;
  const tool = kind === WORKER;
  if (target >= 0) {
    if (reaches) {
      if (Man.barred[i] > 1 && order !== ORDER.HOLD && findLine(i, x, y, target, weapon)) return;
      if (tool && Man.fights[i] === 0) Man.coolMs[i] = BLOW_LANDS;
      Man.fights[i] = 1;
      stand(i);
      LpcAnimComponent.setFacing(i, Math.atan2(Transform.y[target] - y, Transform.x[target] - x));
      if (tool) setPose(i, WORKS[Man.good[i]]);
      else if (Man.pose[i] !== POSE.SHOOT) setPose(i, POSE.AIM);
      return;
    }
    Man.fights[i] = 0;
    goNear(i, Transform.x[target], Transform.y[target], tool ? TOOLED[Man.good[i]] : POSE.GO);
    getsOn(i, x, y);
    return;
  }
  Man.fights[i] = 0;
  const walks = Man.wayX[i] !== 0 || Man.wayY[i] !== 0;
  const dx = Unit.goalX[i] - x;
  const dy = Unit.goalY[i] - y;
  const d2 = dx * dx + dy * dy;
  // It made room for somebody: where it is now is as good.
  if (!walks && Man.gave[i] === 1 && order === ORDER.GUARD && d2 < 70 * 70) {
    if (Man.yieldMs[i] > 0) setPose(i, POSE.GO);
    else {
      Man.gave[i] = 0;
      if (isFree(x, y)) {
        Unit.goalX[i] = x;
        Unit.goalY[i] = y;
      }
      setPose(i, POSE.STAND);
    }
    return;
  }
  if (d2 < (walks ? THERE * THERE : OFF * OFF) || order === ORDER.HOLD) {
    if (isFree(x, y)) arrive(i);
    else {
      // Drawn up on a rock, or something was built over it.
      freeNear(x, y, _spot, 6);
      Unit.goalX[i] = _spot[0];
      Unit.goalY[i] = _spot[1];
      if (order === ORDER.HOLD) Unit.order[i] = ORDER.GUARD;
    }
    return;
  }
  goTo(i, Unit.goalX[i], Unit.goalY[i], Unit.viaX[i], Unit.viaY[i], Man.load[i] > 0 ? POSE.CARRY : tool && order !== ORDER.MOVE ? TOOLED[Man.good[i]] : POSE.GO);
  // Somebody has its place, or the way is full: near enough is there; and behind those who are there, it is too.
  if (!getsOn(i, x, y) && ((Man.still[i] > 5 && d2 < 170 * 170) || (seen.arrived && d2 < 300 * 300))) {
    Unit.goalX[i] = x;
    Unit.goalY[i] = y;
    arrive(i);
  }
}

const ownWall = (i, side) => i >= 0 && Unit.alive[i] === 1 && Unit.side[i] === side && BUILDINGS[Unit.kind[i] - FIRST_BUILDING]?.wall !== undefined;

/** Looks in a row it steps aside for a clear line, and then waits for one as many more. */
const STEPS_ASIDE = 13;
/**
 * One of its own, or a wall, is in its line of fire: it goes round the wall, or steps aside, nearer if it is far. False when
 * the line is clear, or it had better wait where it is.
 */
function findLine(i, x, y, target, weapon) {
  const tx = Transform.x[target];
  const ty = Transform.y[target];
  const guards = Unit.order[i] === ORDER.GUARD;
  if (guards && (x - Unit.goalX[i]) ** 2 + (y - Unit.goalY[i]) ** 2 > 90 * 90) return false;
  if (Man.fights[i] === 0 && barrier(i, target) < 0) {
    Man.barred[i] = 0;
    return false;
  }
  if (++Man.barred[i] % (2 * STEPS_ASIDE) >= STEPS_ASIDE) return false;
  Man.fights[i] = 0;
  if (Man.walled[i] === 2 && ownWall(Man.patient[i], Unit.side[i])) {
    // Up to it, on this side.
    const wx = Transform.x[Man.patient[i]];
    const wy = Transform.y[Man.patient[i]];
    const far = Math.sqrt((x - wx) ** 2 + (y - wy) ** 2) || 1;
    const atX = wx + ((x - wx) / far) * CELL;
    const atY = wy + ((y - wy) / far) * CELL;
    if (goTo(i, atX, atY, atX, atY) < 8) stand(i);
    return true;
  }
  if (Man.walled[i] === 1) {
    goNear(i, tx, ty);
    getsOn(i, x, y);
    return true;
  }
  const dx = tx - x;
  const dy = ty - y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const nearer = d > weapon.range * 0.5 ? 0.5 : 0;
  // By the side where its own are thinner.
  if (Man.barred[i] === 3) Man.aside[i] = openSide(x, y, dx / d, dy / d) || Man.aside[i];
  const side = Man.aside[i];
  let wx = -dy * side + dx * nearer;
  let wy = dx * side + dy * nearer;
  const w = Math.sqrt(wx * wx + wy * wy) || 1;
  wx /= w;
  wy /= w;
  if (!isFree(x + wx * 26, y + wy * 26) || (!getsOn(i, x, y) && Man.still[i] % 5 === 4)) Man.aside[i] = -side;
  Man.wayX[i] = wx;
  Man.wayY[i] = wy;
  LpcAnimComponent.setFacing(i, Math.atan2(wy, wx));
  setPose(i, POSE.GO);
  return true;
}

/** Sets off for somebody or something at (x, y) that other people go to as well: by a field they share. */
function goNear(i, x, y, pose = POSE.GO) {
  viaNear(x, y, _via);
  return goTo(i, x, y, _via[0], _via[1], pose);
}

/** From (x, y) to `target` for one with `weapon`, px: to a building's own wall for a tool, not to the circle others aim at. */
function gapOf(target, x, y, weapon) {
  if (weapon.arm !== ARM.BLOW || Unit.armor[target] !== ARMOR.BASE) return gapTo(target, x, y);
  return Math.max(0, gapToBase(target, x, y) - OVER_WALLS);
}
function gapToBase(target, x, y) {
  const { wide, deep } = BUILDINGS[Unit.kind[target] - FIRST_BUILDING];
  const dx = Math.max(0, Math.abs(Transform.x[target] - x) - wide / 2);
  const dy = Math.max(0, Math.abs(Transform.y[target] - y) - deep / 2);
  return Math.sqrt(dx * dx + dy * dy);
}

// ---- it mends ----

/** What whoever mends looks for an enemy with: it has no weapon, and only keeps away. */
const LOOKOUT = { arm: ARM.GUN, range: 0 };

/**
 * Its own round (x, y) that are hurt, `reach` px away at most, of the kind `what`: the worst `most` of them into _hurt.
 * Returns how many.
 */
function hurtNear(i, side, x, y, what, reach, most) {
  let n = 0;
  const add = (j) => {
    if (j === i || Unit.alive[j] !== 1 || Unit.side[j] !== side) return;
    const share = Unit.health[j] / Unit.full[j];
    if (share > 0.985) return;
    let k = n < most ? n++ : most;
    for (; k > 0 && Unit.health[_hurt[k - 1]] / Unit.full[_hurt[k - 1]] > share; k--) if (k < most) _hurt[k] = _hurt[k - 1];
    if (k < most) _hurt[k] = j;
  };
  if (what !== 'steel') {
    const count = Math.min(_near.length, Grid.overlapCircle(x, y, reach + (what === 'base' ? 16 : 0), _near, (what === 'men' ? MEN_MASK : WALL_MASK)[side], QUERY_BIT));
    for (let k = 0; k < count; k++) add(_near[k]);
    if (what === 'men') return n;
  }
  const all = (what === 'steel' ? ROLL.vehicles : ROLL.buildings).getAllActive();
  for (let k = 0; k < all.length; k++) {
    const j = all[k];
    if ((what === 'steel' ? gapTo(j, x, y) : gapToBase(j, x, y)) <= reach) add(j);
  }
  return n;
}

/** A medic, a mechanic or an engineer: mends whoever is hurt round it, and goes to who is farther. False when it has nobody. */
function tend(i, x, y, side, order, mends) {
  const { what, amount, most, every, range, sight } = mends;
  const wary = order !== ORDER.GUARD && pick(i, LOOKOUT, WARY) >= 0;
  const passes = order === ORDER.HUNT && !wary;
  if (Man.coolMs[i] <= 0) {
    const n = hurtNear(i, side, x, y, what, range, most);
    for (let k = 0; k < n; k++) cure(_hurt[k], amount, what);
    if (n > 0) {
      Man.coolMs[i] = every;
      Man.patient[i] = -1;
      if (!passes) {
        stand(i);
        LpcAnimComponent.setFacing(i, Math.atan2(Transform.y[_hurt[0]] - y, Transform.x[_hurt[0]] - x));
        setPose(i, POSE.MEND);
        return true;
      }
    } else if (Man.pose[i] === POSE.MEND) setPose(i, POSE.STAND);
  } else if (Man.pose[i] === POSE.MEND) return true;
  if (passes) return false;
  if (order !== ORDER.HOLD) {
    let patient = Man.patient[i];
    if (patient >= 0 && (Unit.alive[patient] !== 1 || Unit.health[patient] >= Unit.full[patient] * 0.985)) patient = -1;
    // The wide look, now and then; and never far from its place.
    if (patient < 0 && rng() < 0.3) {
      const n = hurtNear(i, side, x, y, what, sight, 1);
      if (n > 0 && (Transform.x[_hurt[0]] - Unit.goalX[i]) ** 2 + (Transform.y[_hurt[0]] - Unit.goalY[i]) ** 2 < (sight * 1.3) ** 2) patient = _hurt[0];
    }
    Man.patient[i] = patient;
    if (patient >= 0) {
      let toX = Transform.x[patient];
      let toY = Transform.y[patient];
      if (what === 'base') {
        // To its nearest side.
        const { wide, deep } = BUILDINGS[Unit.kind[patient] - FIRST_BUILDING];
        toX = Math.max(toX - wide / 2 - 14, Math.min(toX + wide / 2 + 14, x));
        toY = Math.max(toY - deep / 2 - 14, Math.min(toY + deep / 2 + 14, y));
        if (freeNear(toX, toY, _spot, 4)) [toX, toY] = _spot;
      }
      const d = goNear(i, toX, toY);
      if (getsOn(i, x, y) || Man.still[i] < 12) {
        if (d < 8) stand(i);
        return true;
      }
      Man.patient[i] = -1;
    }
  }
  if (!wary) return false;
  stand(i);
  setPose(i, POSE.STAND);
  return true;
}

/** Gives `j` some of its health back. */
function cure(j, amount, what) {
  mend(j, amount);
  const x = Transform.x[j];
  const y = Transform.y[j];
  if (!watched(x, y)) return;
  const wide = what === 'men' ? 6 : 34;
  ParticleEmitter.emitPreset(CURE, x + (rng() - 0.5) * wide, y + 2, what === 'men' ? 30 : 34 + rng() * 14, 1);
  if (what === 'men') return;
  ParticleEmitter.emitPreset(SPARKS, x + (rng() - 0.5) * wide * 1.4, y - 8 - rng() * 14, 0, 3);
  if (rng() < 0.4) SoundManager.play('metal', x, y);
}

/** It turns a shoulder: narrower for some thoughts, it gets through where it would not. */
function squeeze(i) {
  if (CROWD.slim >= BODY) return;
  if (Man.slim[i] === 0) Collider.setRadius(i, CROWD.slim);
  Man.slim[i] = SLIM_FOR;
}

/** Whether it moved since its last thought. One that does not for a while tries the field, and the other side. */
function getsOn(i, x, y) {
  const on = (x - Man.wasX[i]) ** 2 + (y - Man.wasY[i]) ** 2;
  Man.wasX[i] = x;
  Man.wasY[i] = y;
  if (on > 9) {
    Man.still[i] = 0;
    if (Man.slim[i] > 0 && --Man.slim[i] === 0) Collider.setRadius(i, BODY);
    return true;
  }
  if (Man.still[i] > 0) squeeze(i);
  if (++Man.still[i] % 9 === 0) {
    Unit.onField[i] = 14;
    Unit.round[i] = Unit.round[i] > 0 || (Unit.round[i] === 0 && rng() < 0.5) ? -6 : 6;
  }
  if (Man.still[i] > 200) Man.still[i] = 20;
  return false;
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
    goNear(i, Transform.x[car], Transform.y[car]);
    getsOn(i, x, y);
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
  Collider.visualRange[i] = 0;
  ghost(i, true);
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
    if (Transform.y[i] !== 30) Transform.setPosition(i, 60 + (i % 50) * 18, 30);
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
  Collider.visualRange[i] = SEES[Unit.kind[i]];
  ghost(i, false);
  veil(i, Unit.side[i], toX, toY);
  // A burning one lets go of few unhurt.
  if (!lives) hurt(i, (Unit.full[i] / 100) * (0.5 + rng() * 2.6), ARM.SHELL, Math.cos(angle) * 160, Math.sin(angle) * 160, CAUSE.BLAST);
}

function arrive(i) {
  stand(i);
  if (Man.slim[i] > 0) {
    Man.slim[i] = 0;
    Collider.setRadius(i, BODY);
  }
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
    Man.sinceMs[i] = CROWD.thinkMs;
    return;
  }
  Man.coolMs[i] -= ms;
  if (weapon.arm === ARM.BLOW) {
    if (Man.coolMs[i] > 0) return;
    Man.coolMs[i] += weapon.every;
    strike(i, target, weapon);
    return;
  }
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
  if (weapon.arm === ARM.GUN) {
    const by = barrier(i, target);
    if (by >= 0) {
      Man.barred[i]++;
      Man.walled[i] = Unit.alive[by] === 1 && Unit.kind[by] < FIRST_VEHICLE ? 0 : 1;
      if (ownWall(by, Unit.side[i])) {
        Man.walled[i] = 2;
        Man.patient[i] = by;
      }
      Man.coolMs[i] = 200 + rng() * 200;
      return;
    }
    Man.barred[i] = 0;
  }
  Man.coolMs[i] = weapon.every * (0.85 + rng() * 0.3);
  learn(i, weapon.every);
  LpcAnimComponent.setFacing(i, Math.atan2(Transform.y[target] - Transform.y[i], Transform.x[target] - Transform.x[i]));
  setPose(i, POSE.SHOOT);
}

/** A worker's tool comes down on `target`. */
function strike(i, target, weapon) {
  const x = Transform.x[target];
  const y = Transform.y[target];
  const dx = x - Transform.x[i];
  const dy = y - Transform.y[i];
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  hurt(target, weapon.damage * (0.8 + rng() * 0.4), ARM.BLOW, (dx / d) * 34, (dy / d) * 34, CAUSE.SHOT);
  learn(i, weapon.every);
  const hx = Transform.x[i] + (dx / d) * 14;
  const hy = Transform.y[i] + (dy / d) * 12;
  if (!watched(hx, hy)) return;
  const armor = Unit.armor[target];
  if (armor === ARMOR.MAN) bleed(x, y, 15, dx / d, dy / d, 24 + Math.floor(rng() * 40));
  else ParticleEmitter.emitPreset(armor === ARMOR.BASE ? CHIPS : SPARKS, hx, hy, 12, 4);
  if (rng() < 0.5) SoundManager.play(armor === ARMOR.MAN ? 'chop' : armor === ARMOR.BASE ? 'dig' : 'metal', x, y);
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
    // Somebody may have stepped in since it took aim.
    if (barrier(i, target) >= 0) Man.barred[i]++;
    else shoot(x + (dx / d) * Math.max(9, line.from), y + (dy / d) * Math.max(9, line.from), GUN_HEIGHT, i, target, weapon, GUNS.spread);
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
    if (Man.load[i] > 0 && node >= 0 && Man.load[i] >= WORK.load / 2) Man.phase[i] = 2;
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
  const good = Nodes.good[node];
  const away = Math.sqrt((Nodes.x[node] - x) ** 2 + (Nodes.y[node] - y) ** 2) - Nodes.reach[node];
  if (Man.phase[i] === 0) {
    spotAt(node, i, good, _spot);
    viaNear(_spot[0], _spot[1], _via);
    const d = goTo(i, _spot[0], _spot[1], _via[0], _via[1], TOOLED[good]);
    const on = getsOn(i, x, y);
    if (d > 12 && (on || Man.still[i] < 2 || away > 70)) return;
    Man.still[i] = 0;
    Man.phase[i] = 1;
    Man.good[i] = good;
    Man.ms[i] = 0;
    stand(i);
    LpcAnimComponent.setFacing(i, Math.atan2(Nodes.y[node] - y, Nodes.x[node] - x));
    setPose(i, WORKS[good]);
    return;
  }
  // Somebody pushed it off.
  if (away > 95) Man.phase[i] = 0;
  Man.ms[i] += ms;
  if (Man.ms[i] < WORK.every[good]) return;
  Man.ms[i] -= WORK.every[good];
  const before = Nodes.left.add(-WORK.takes, node);
  // Two at the last of it: both take, and one of them finishes it.
  if (before > 0 && before <= WORK.takes) finish(node, good);
  Man.load[i] += WORK.takes;
  if (good === FOOD) flatten(x + (rng() - 0.5) * 34, y + (rng() - 0.5) * 24, 9);
  else if (watched(x, y)) {
    const share = 0.3 + 10 / Math.max(20, away + Nodes.reach[node]);
    ParticleEmitter.emitPreset(good === GOLD ? STONE : SPLINTERS, x + (Nodes.x[node] - x) * share, y + (Nodes.y[node] - y) * share, 8, 4);
  }
  if (rng() < 0.12 && watched(x, y)) SoundManager.play(good === WOOD ? 'chop' : good === GOLD ? 'dig' : 'reap', x, y);
  if (Man.load[i] >= WORK.load) Man.phase[i] = 2;
}

/** Where worker `i` stands to work at `node`, into out[0], out[1]: a place of its own, before it or beside it, where it is seen. */
function spotAt(node, i, good, out) {
  const share = (i * 0.618034) % 1;
  const angle = good === FOOD ? share * TAU : share * (Math.PI + 0.7) - 0.35;
  const reach = Nodes.reach[node];
  for (let r = reach; r < reach + 70; r += 7) {
    out[0] = Nodes.x[node] + Math.cos(angle) * r;
    out[1] = Nodes.y[node] + Math.sin(angle) * r * 0.75;
    if (isFree(out[0], out[1])) return;
  }
  freeNear(Nodes.x[node], Nodes.y[node] + reach, out, 6);
}

/** Nothing is left of `node`: a tree falls, a rock is gone; a patch grows back (director.js). */
function finish(node, good) {
  if (good === FOOD) {
    flatten(Nodes.x[node], Nodes.y[node], 40);
    Nodes.backMs[node] = WORK.growsMs + rng() * WORK.growsMore;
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
  const on = getsOn(i, x, y);
  // It hands it over from behind who is at the door.
  if (d > 34 && (d > 90 || on || Man.still[i] < 2)) return;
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
  if (Network.isHost) War.lostMen.add(1, Unit.side[i]);
  const seen = watched(x, y, 200);
  const ux = kick > 0 ? kx / kick : 0;
  const uy = kick > 0 ? ky / kick : 1;
  if (seen && cause !== CAUSE.FIRE) bleed(x, y, 16, ux, uy, 60 + Math.floor(rng() * 260));
  const character = CHARACTERS[Man.character[i]];
  if (seen && gibs < GORE.gibsPerFrame && (cause === CAUSE.BLAST ? kick > GORE.gibKick : rng() < GORE.torn[cause])) {
    gibs++;
    const more = cause === CAUSE.BLAST || kick < 1 ? 1 : 330 / kick;
    burstIntoGibs({
      x, y, character, direction: LpcAnimComponent.directionName(i) || 'down', kickX: kx * more, kickY: ky * more, gibKick: 330,
      bloodAmount: 0.45, size: Man.size[i],
    });
    ghost(i, true);
    Collider.visualRange[i] = 0;
    Man.act[i] = GONE;
    leave(i);
    return;
  }
  Collider.visualRange[i] = 0;
  ghost(i, true);
  Man.pose[i] = POSE.NONE;
  LpcAnimComponent.setPlaybackRate(i, 1);
  LpcAnimComponent.tint[i] = cause === CAUSE.FIRE ? 0x5a5048 : cause === CAUSE.BOLT ? 0x8a7a70 : 0xffffff;
  LpcAnimComponent.setFacingFrom(i, 'manual');
  LpcAnimComponent.setFacing(i, Math.atan2(-uy, -ux));
  if (cause === CAUSE.BLAST) {
    Man.act[i] = FLYING;
    Man.vz[i] = 100 + kick * 0.28;
    Man.vx[i] = kx * 0.5;
    Man.vy[i] = ky * 0.5;
    RigidBody.setVelocity(i, kx * 0.5, ky * 0.5);
    LpcAnimComponent.play(i, 'blast_launch', false);
    return;
  }
  Man.act[i] = DYING;
  if (Network.isHost) RigidBody.setVelocity(i, RigidBody.vx[i] + kx, RigidBody.vy[i] + ky);
  LpcAnimComponent.play(i, cause === CAUSE.FIRE || cause === CAUSE.BOLT ? 'fall_backward' : DEATHS[Math.floor(rng() * DEATHS.length)], false);
  if (seen && rng() < 0.05) SoundManager.play('hurt', x, y);
}

/** Falling: it slides to a stop, bleeds, and lies down. */
function fall(i, ms) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  // Where it slides to is told to the other page, which has no bodies.
  if (Network.isHost) {
    RigidBody.ax[i] = -4 * RigidBody.vx[i];
    RigidBody.ay[i] = -4 * RigidBody.vy[i];
  }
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
  const x = Transform.x[i];
  const y = Transform.y[i];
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
  stain(i);
  Man.act[i] = GONE;
  leave(i);
}
function stain(i) {
  const side = LpcAnimComponent.directionName(i);
  const fallX = side === 'left' ? 1 : side === 'right' ? -1 : 0;
  const fallY = side === 'up' ? 1 : side === 'down' ? -1 : 0;
  if (Unit.cause[i] !== CAUSE.FIRE) bloodPool(Transform.x[i], Transform.y[i], Man.size[i]);
  stampBody(blownParts(CHARACTERS[Man.character[i]], 'down'), Transform.x[i], Transform.y[i], fallX, fallY || (fallX ? 0 : -1), Man.size[i], LpcAnimComponent.tint[i]);
}

// ---- the two sides ----

/**
 * What the engine finds for each soldier: the enemies nearest to it within its visualRange. No code here reads its list of
 * neighbours, so the engine need not make one as long as its sight.
 */
const finds = (enemy) => ({ list: false, nearest: { ofType: enemy, count: NAMED } });

export class BlueSoldier extends Soldier {
  static side = BLUE;

  static get neighborAggregates() {
    return finds(RedSoldier);
  }
}
export class RedSoldier extends Soldier {
  static side = RED;

  static get neighborAggregates() {
    return finds(BlueSoldier);
  }
}
export const ARMY = [BlueSoldier, RedSoldier];

// A reach that was turned: whoever is on the field sees as far from now on. Who is dying, or rides, sees nothing meanwhile.
onKnobs(() => {
  SOLDIERS.forEach((it, kind) => { SEES[kind] = seesOf(it); });
  for (const type of ARMY) for (const i of type.getAllActive()) if (Collider.visualRange[i] > 0) Collider.visualRange[i] = SEES[Unit.kind[i]];
});

// vehicle.js: the vehicles: the APC of demos/apcScene in the side's colour, with one of five turrets that is its child and
// turns by itself. They steer with their wheels, keep off one another, and drive over whoever is in the way.
//
// In a war for two (room.js) the other page is told where each is, where its hull points and at whom it aims; its turret, its shots,
// its prints and its end are made there from that, by the same functions.

import { veil, watched } from './fog.js';
import { flatten } from '../survivorsScene/crops.js';
import { ROCKET_SMOKE } from '../survivorsScene/effects.js';
import { ROLL, barrier, line, pick, shutBy } from './aim.js';
import { SHOT, cannonFire, explode, fireStraight, lob, setFire, shoot, takeBullet } from './arms.js';
import { BLUE, GHOST_LAYER, MEN_MASK, MOST_VEHICLES, QUERY_BIT, SIDE_NAMES, WORLD_H, WORLD_W, steelLayer } from './params.js';
import { ask } from './dodge.js';
import { isFree, treads, viaNear, wayTo } from './nav.js';
import { heedKnobs } from './knobs.js';
import { SPLASH, wetAt } from './river.js';
import { STEEL } from './tuning.js';
import { CAUSE, ORDER, TOLD, Unit, enlist, gapTo, hurt, isEnemy, learn, leave, leaves, listen, mend, wasHurt } from './unit.js';
import { ARM, ARMOR, FIRST_VEHICLE, HULL_RADIUS, VEHICLES } from './units.js';
import { War, playing } from './war.js';
import { mark } from './watch.js';

const {
  Camera, Collider, Component, Decal, DirectionalSprite, GameObject, Grid, LightEmitter, Network, ParticleEmitter, RigidBody, SoundManager, SpriteRenderer, Sun,
  Transform, rng,
} = WEED;

const TAU = Math.PI * 2;
/** Every cell of the sheets: 144 px, the vehicle's point on the floor at (70, 84) (apcScene.js). */
const CELL_PX = 144;
const ANCHOR_X = 70 / CELL_PX;
const ANCHOR_Y = 84 / CELL_PX;
/** The art was drawn from 30 degrees over the floor: a barrel as long comes this much down the screen. */
const ART_FLOOR = 0.5;
const LOOKS_EVERY = 4; // thinks
/** Px of way between two prints of its wheels. */
const PRINT_PX = 13;
/** Its guns are over a wall this near, px. */
const LEANS = 78;
/** The floor is seen this much shorter. */
const FLOOR = 0.62;
/** Its own that stand in its way walk aside for so long, ms. */
const MAKES_WAY_MS = 340;
const _way = new Float64Array(2);
const _via = new Float64Array(2);
const _near = new Int32Array(1024);

export class Wheels extends Component {
  static ARRAY_SCHEMA = {
    turret: Int32Array, // its entity
    heading: Float32Array, // rad, where the hull points
    aim: Float32Array, // rad, where the turret does
    speed: Float32Array, // px/s now
    wet: Uint8Array, // it wades
    /** Counted up to let everybody out: who is inside sees it change. */
    opens: Uint8Array,
    rolls: Float32Array, // the wheels' animation speed, as last set
    wayX: Float32Array,
    wayY: Float32Array,
    sinceMs: Float32Array,
    lookIn: Uint8Array,
    coolMs: Float32Array,
    /** Shots of this salvo still to go, and ms to the next. */
    salvo: Uint8Array,
    salvoMs: Float32Array,
    recoilMs: Float32Array,
    printPx: Float32Array,
    wasX: Float32Array,
    wasY: Float32Array,
    still: Uint8Array,
  };
}

/** The turret: rides on its hull, drawn right after it. No tick: the hull turns it. */
export class Turret extends GameObject {
  static components = [DirectionalSprite];

  static onSpawned(i, { sheet = 'turret_apc_blue', size = 1, facing = 0 } = {}) {
    SpriteRenderer.setSpritesheet(i, sheet);
    SpriteRenderer.inheritTransformRotation[i] = 0;
    // It stands a px in front of the hull, so it is sorted over it, and is drawn that px higher.
    SpriteRenderer.setAnchor(i, ANCHOR_X, ANCHOR_Y + 1 / (CELL_PX * size));
    SpriteRenderer.setScale(i, size, size);
    DirectionalSprite.setFacingFrom(i, 'manual');
    DirectionalSprite.setFacing(i, facing);
    SpriteRenderer.setAnimation(i, 'aim');
  }
}

export class Vehicle extends GameObject {
  static components = [RigidBody, Collider, DirectionalSprite, LightEmitter, Unit, Wheels];
  static networkSync = { Unit: TOLD, Wheels: { heading: { smooth: 'angle', tolerance: 0.02 } } };

  static onSpawned(i, { side = BLUE, vehicle = 0, goalX = NaN, goalY = NaN, order = ORDER.GUARD, facing = 0, health = 1, rank = 0 } = {}) {
    heedKnobs();
    const is = VEHICLES[vehicle];
    enlist(i, side, FIRST_VEHICLE + vehicle, is.armor, is.health * health, HULL_RADIUS * is.size, rank);
    if (goalX === goalX) {
      Unit.goalX[i] = Unit.viaX[i] = goalX;
      Unit.goalY[i] = Unit.viaY[i] = goalY;
    }
    Unit.order[i] = order;
    Wheels.heading[i] = Wheels.aim[i] = facing;
    Wheels.speed[i] = Wheels.wayX[i] = Wheels.wayY[i] = Wheels.rolls[i] = 0;
    Wheels.coolMs[i] = rng() * 600;
    Wheels.salvo[i] = Wheels.still[i] = 0;
    Wheels.salvoMs[i] = Wheels.recoilMs[i] = Wheels.printPx[i] = 0;
    Wheels.sinceMs[i] = rng() * STEEL.thinkMs;
    Wheels.lookIn[i] = 0;
    SpriteRenderer.setSpritesheet(i, `apc_${SIDE_NAMES[side]}`);
    SpriteRenderer.inheritTransformRotation[i] = 0;
    SpriteRenderer.setAnchor(i, ANCHOR_X, ANCHOR_Y);
    SpriteRenderer.setScale(i, is.size, is.size);
    SpriteRenderer.setTint(i, 0xffffff);
    DirectionalSprite.setFacingFrom(i, 'manual');
    DirectionalSprite.setFacing(i, facing);
    SpriteRenderer.setAnimation(i, 'move');
    SpriteRenderer.setAnimationSpeed(i, 0);
    RigidBody.setKinematic(i, 1);
    RigidBody.fixedRotation[i] = 1;
    shape(i, facing, is.size);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, steelLayer(side));
    Collider.setCollisionMask(i, 0xffffffff);
    Wheels.wasX[i] = Transform.x[i];
    Wheels.wasY[i] = Transform.y[i];
    // Its headlights, by night.
    LightEmitter.color[i] = 0xffe2b0;
    LightEmitter.radius[i] = 330;
    LightEmitter.elevation[i] = 26;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.setConeAngle(i, 1.15);
    LightEmitter.setConeSoftness(i, 0.7);
    LightEmitter.setTilt(i, 0.16);
    LightEmitter.setDirection(i, facing);
    LightEmitter.brightness[i] = 0;
    LightEmitter.active[i] = 1;
    const turret = Turret.spawn({ parent: i, localX: 0, localY: 1, sheet: `turret_${is.turret}_${SIDE_NAMES[side]}`, size: is.size, facing });
    Wheels.turret[i] = turret ? turret.index : -1;
    War.seats.store(0, i - Vehicle.startIndex);
    veil(i, side, Transform.x[i], Transform.y[i]);
  }

  static onGotShot(i, damage, x, y, shooter) {
    takeBullet(i, damage, x, y, shooter);
  }

  static onDespawned(i) {
    Unit.alive[i] = 0;
    Unit.chosen[i] = 0;
    if (Wheels.turret[i] >= 0) GameObject.despawn(Wheels.turret[i]);
    Wheels.turret[i] = -1;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    const go = playing();
    heedKnobs();
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (Unit.alive[i] !== 1) {
        leaves(i, ms);
        continue;
      }
      if (Unit.health[i] <= 0) {
        wreck(i);
        continue;
      }
      if (Unit.flashMs[i] > 0) {
        Unit.kickX[i] = Unit.kickY[i] = 0;
        SpriteRenderer.setTint(i, (Unit.flashMs[i] -= ms) > 0 ? 0xffc8b8 : 0xffffff);
      }
      if (!go) continue;
      if (Unit.ask[i] !== Unit.done[i]) {
        listen(i);
        Wheels.sinceMs[i] = STEEL.thinkMs;
        Wheels.still[i] = 0;
      }
      if ((Wheels.sinceMs[i] += ms) >= STEEL.thinkMs) {
        Wheels.sinceMs[i] = 0;
        think(i);
      }
      drive(i, s);
      gun(i, ms, s);
    }
  }

  /** On a page that is told of them, every frame: what is seen and heard of each. The host's own tick does it as it goes. */
  static tickAllOnAllScreens(list, count, dtRatio) {
    if (Network.isHost) return;
    heedKnobs();
    const ms = dtRatio * 16.667;
    for (let k = 0; k < count; k++) if (Unit.goneMs[list[k]] === 0) appear(list[k], ms, ms * 0.001);
  }
}
ROLL.vehicles = Vehicle;

/** Vehicle `i` as the host's word leaves it. */
function appear(i, ms, s) {
  if (Unit.health[i] <= 0 || Unit.alive[i] === 0) {
    wreck(i);
    return;
  }
  if (wasHurt(i)) Unit.flashMs[i] = 90;
  if (Unit.flashMs[i] > 0) SpriteRenderer.setTint(i, (Unit.flashMs[i] -= ms) > 0 ? 0xffc8b8 : 0xffffff);
  if (!playing()) return;
  const x = Transform.x[i];
  const y = Transform.y[i];
  if ((Wheels.sinceMs[i] += ms) >= STEEL.thinkMs) {
    Wheels.sinceMs[i] = 0;
    surroundings(i, x, y);
  }
  // How fast it goes, by where it was: the floor is seen shorter than it is.
  const dx = x - Wheels.wasX[i];
  const dy = (y - Wheels.wasY[i]) / 0.86;
  Wheels.wasX[i] = x;
  Wheels.wasY[i] = y;
  const speed = Wheels.speed[i] + (Math.min(200, Math.sqrt(dx * dx + dy * dy) / Math.max(s, 0.001)) - Wheels.speed[i]) * Math.min(1, 8 * s);
  Wheels.speed[i] = speed;
  turnWheels(i, speed);
  const heading = Wheels.heading[i];
  DirectionalSprite.setFacing(i, heading);
  if (LightEmitter.brightness[i] > 0) LightEmitter.setDirection(i, heading);
  if (speed > 4) roll(i, x, y, Math.cos(heading), Math.sin(heading), speed, s, VEHICLES[Unit.kind[i] - FIRST_VEHICLE]);
  gun(i, ms, s);
}

/** How many are inside. */
export const seated = (i) => War.seats.load(i - Vehicle.startIndex);

/** On by night, each at its own hour, where it is seen. */
function headlights(i, x, y) {
  const on = Sun.nightFactor > 0.25 + (i % 8) * 0.04 && watched(x, y, 200);
  if (on === LightEmitter.brightness[i] > 0) return;
  LightEmitter.brightness[i] = on ? 3.4 : 0;
  if (on) LightEmitter.setDirection(i, Wheels.heading[i]);
}

/** Where it is: whether it is seen, wades, or needs its lights. */
function surroundings(i, x, y) {
  const side = Unit.side[i];
  mark(side, x, y);
  veil(i, side, x, y);
  Wheels.wet[i] = wetAt(x, y) > 0 ? 1 : 0;
  headlights(i, x, y);
  if (Wheels.wet[i] === 1 && Wheels.speed[i] > 8 && watched(x, y)) ParticleEmitter.emitPreset(SPLASH, x, y, 0, 5);
  if (Wheels.turret[i] >= 0) veil(Wheels.turret[i], side, x, y);
}

function think(i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const side = Unit.side[i];
  surroundings(i, x, y);
  const is = VEHICLES[Unit.kind[i] - FIRST_VEHICLE];
  const { weapon } = is;
  const order = Unit.order[i];
  let target = Unit.target[i];
  const sight = weapon.range + (order === ORDER.GUARD || order === ORDER.HUNT ? 50 : 0);
  if (order === ORDER.ATTACK) {
    target = Unit.aim[i];
    if (!isEnemy(target, side)) {
      target = -1;
      Unit.order[i] = ORDER.HUNT;
      Unit.goalX[i] = x;
      Unit.goalY[i] = y;
    }
  } else if (!isEnemy(target, side) || gapTo(target, x, y) > sight || tooNear(target, x, y, weapon) || rng() < 0.06) {
    if (Wheels.lookIn[i]-- === 0) {
      Wheels.lookIn[i] = LOOKS_EVERY - 1;
      target = pick(i, weapon, sight);
    } else if (!isEnemy(target, side) || gapTo(target, x, y) > sight * 1.1) target = -1;
  }
  // A wall of theirs shuts the way: through it.
  if (order === ORDER.HUNT || order === ORDER.ATTACK) {
    const wall = target >= 0 && gapTo(target, x, y) <= weapon.range ? -1 : shutBy(i, Unit.goalX[i], Unit.goalY[i], Wheels.wayX[i], Wheels.wayY[i]);
    if (wall >= 0) target = wall;
  }
  Unit.target[i] = target;
  // A carrier that meets somebody on the way lets its people out.
  if (is.seats && order === ORDER.HUNT && target >= 0 && gapTo(target, x, y) < weapon.range && seated(i) > 0) Wheels.opens[i]++;
  // It fires on the move; it stops for a target only when it hunts, or was sent for it.
  let toX = Unit.goalX[i];
  let toY = Unit.goalY[i];
  _via[0] = Unit.viaX[i];
  _via[1] = Unit.viaY[i];
  let there = Wheels.wayX[i] === 0 && Wheels.wayY[i] === 0 ? 34 : 12;
  if (target >= 0 && order !== ORDER.MOVE) {
    const gap = gapTo(target, x, y);
    const inReach = gap <= weapon.range * 0.94;
    if (inReach || order === ORDER.HOLD) {
      halt(i);
      return;
    }
    const strays = order === ORDER.GUARD && (x - toX) ** 2 + (y - toY) ** 2 > STEEL.leash * STEEL.leash;
    if (!strays) {
      toX = Transform.x[target];
      toY = Transform.y[target];
      viaNear(toX, toY, _via);
      there = 0;
    }
  }
  const dx = toX - x;
  const dy = toY - y;
  if (order === ORDER.HOLD || dx * dx + dy * dy < there * there) {
    arrive(i);
    return;
  }
  wayTo(i, x, y, toX, toY, _via[0], _via[1], _way, 13 * is.size);
  // Off the others of its side, the harder the nearer.
  let ox = 0;
  let oy = 0;
  const own = HULL_RADIUS * is.size;
  const all = Vehicle.getAllActive();
  for (let k = 0; k < all.length; k++) {
    const j = all[k];
    if (j === i || Unit.alive[j] !== 1) continue;
    const ax = x - Transform.x[j];
    const ay = (y - Transform.y[j]) * 1.25;
    const room = own + Unit.radius[j] + 12;
    const d2 = ax * ax + ay * ay;
    if (d2 > room * room || d2 < 1e-3) continue;
    const d = Math.sqrt(d2);
    const push = (1 - d / room) * 2.4;
    ox += (ax / d) * push;
    oy += (ay / d) * push;
  }
  let wx = _way[0] + ox;
  let wy = _way[1] + oy;
  const w = Math.sqrt(wx * wx + wy * wy) || 1;
  wx /= w;
  wy /= w;
  Wheels.wayX[i] = wx;
  Wheels.wayY[i] = wy;
  makeWay(i, x, y, is.size);
  const on = (x - Wheels.wasX[i]) ** 2 + (y - Wheels.wasY[i]) ** 2;
  Wheels.wasX[i] = x;
  Wheels.wasY[i] = y;
  if (on > 6) Wheels.still[i] = 0;
  else if (++Wheels.still[i] > 9 && dx * dx + dy * dy < 260 * 260 && there > 0) {
    Unit.goalX[i] = x;
    Unit.goalY[i] = y;
    arrive(i);
  } else if (Wheels.still[i] % 12 === 0) {
    // Held by something for a second and a half: by the field, and round it by the other side.
    Unit.onField[i] = 16;
    Unit.round[i] = Unit.round[i] > 0 ? -8 : 8;
    if (Wheels.still[i] > 200) Wheels.still[i] = 12;
  }
}
/** Its own that are where it is about to pass step aside, each to the side it is on. */
function makeWay(i, x, y, size) {
  const c = Math.cos(Wheels.heading[i]);
  const n = Math.sin(Wheels.heading[i]);
  const count = Math.min(_near.length, Grid.overlapCircle(x + c * 62 * size, y + n * 62 * FLOOR * size, 34 * size, _near, MEN_MASK[Unit.side[i]], QUERY_BIT));
  for (let k = 0; k < count; k++) {
    const j = _near[k];
    if (Unit.alive[j] === 1) ask(j, c, n, (Transform.y[j] - y) * c - (Transform.x[j] - x) * n > 0 ? 1 : -1, MAKES_WAY_MS);
  }
}
const tooNear = (target, x, y, weapon) => weapon.least !== undefined && gapTo(target, x, y) < weapon.least;
function halt(i) {
  Wheels.wayX[i] = Wheels.wayY[i] = 0;
}
function arrive(i) {
  halt(i);
  Wheels.still[i] = 0;
  if (Unit.order[i] === ORDER.MOVE || Unit.order[i] === ORDER.HUNT) Unit.order[i] = ORDER.GUARD;
}

/** Its wheels go round as fast as it goes. */
function turnWheels(i, speed) {
  const rolls = Math.round((speed / 130) * 9) / 18;
  if (rolls === Wheels.rolls[i]) return;
  Wheels.rolls[i] = rolls;
  SpriteRenderer.setAnimationSpeed(i, rolls);
}

const near0 = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

function drive(i, s) {
  const is = VEHICLES[Unit.kind[i] - FIRST_VEHICLE];
  const wx = Wheels.wayX[i];
  const wy = Wheels.wayY[i];
  let x = Transform.x[i];
  let y = Transform.y[i];
  let wants = 0;
  let heading = Wheels.heading[i];
  if (wx !== 0 || wy !== 0) {
    const off = near0(Math.atan2(wy, wx) - heading);
    const turn = is.turn * s;
    heading += off > turn ? turn : off < -turn ? -turn : off;
    Wheels.heading[i] = near0(heading);
    // It brakes for a sharp turn.
    wants = is.speed * (Wheels.wet[i] === 1 ? STEEL.wades : 1) * Math.max(0.12, Math.cos(Math.min(Math.abs(off), 1.5)));
    DirectionalSprite.setFacing(i, heading);
    if (LightEmitter.brightness[i] > 0) LightEmitter.setDirection(i, heading);
  }
  const speed = Wheels.speed[i] + (wants - Wheels.speed[i]) * Math.min(1, (wants > Wheels.speed[i] ? 2.6 : 7) * s);
  Wheels.speed[i] = speed;
  turnWheels(i, speed);
  const r = 17 * is.size;
  if (speed > 1.5) {
    const c = Math.cos(heading);
    const n = Math.sin(heading);
    let tx = x + c * speed * s;
    let ty = y + n * speed * 0.86 * s;
    // Along what is solid, not into it.
    const side = Unit.side[i];
    if (!treads(side, tx + c * r, ty + n * r * 0.7) && treads(side, x, y)) {
      if (treads(side, tx + Math.sign(c) * r, y)) ty = y;
      else if (treads(side, x, ty + Math.sign(n) * r * 0.7)) tx = x;
      else {
        tx = x;
        ty = y;
      }
    }
    x = tx;
    y = ty;
    roll(i, x, y, c, n, speed, s, is);
  }
  // Pushed out of what its sides touch.
  if (!isFree(x - r, y)) x += 40 * s;
  if (!isFree(x + r, y)) x -= 40 * s;
  if (!isFree(x, y - r * 0.6)) y += 40 * s;
  if (!isFree(x, y + r * 0.6)) y -= 40 * s;
  x = x < 90 ? 90 : x > WORLD_W - 90 ? WORLD_W - 90 : x;
  y = y < 120 ? 120 : y > WORLD_H - 70 ? WORLD_H - 70 : y;
  if (Math.abs(near0(Wheels.heading[i] - shaped[i - Vehicle.startIndex])) > 0.1) shape(i, Wheels.heading[i], is.size);
  RigidBody.moveKinematicTo(i, x, y);
}

/** The hull's place on the floor, eight corners, as it points; and where it pointed when it was last worked out. */
const shaped = new Float32Array(MOST_VEHICLES);
const HULL = [[44, 10], [38, 17], [-38, 17], [-44, 10], [-44, -10], [-38, -17], [38, -17], [44, -10]];
function shape(i, heading, size) {
  shaped[i - Vehicle.startIndex] = heading;
  const c = Math.cos(heading) * size;
  const n = Math.sin(heading) * size;
  Collider.makePolygon(i, HULL.flatMap(([a, b]) => [a * c - b * n, (a * n + b * c) * FLOOR]));
}

const PRINT = { texture: '_whiteCircle_64x64', x: 0, y: 0, scaleX: 0.13, scaleY: 0.07, rotation: 0, tint: 0x2c2214, alpha: 0.16 };
/** What it does to the ground, and to whoever is on it. */
function roll(i, x, y, c, n, speed, s, is) {
  if ((Wheels.printPx[i] += speed * s) > PRINT_PX) {
    Wheels.printPx[i] = 0;
    // The crops go down under it, seen or not.
    flatten(x + c * 26 * is.size, y + n * 26 * FLOOR * is.size, 19 * is.size);
    if (watched(x, y, 60)) {
      for (const side of [-1, 1]) {
        PRINT.x = x - n * side * 13 * is.size - c * 26 * is.size;
        PRINT.y = y + (c * side * 13 - n * 26) * 0.62 * is.size;
        PRINT.rotation = Math.atan2(n, c);
        Decal.stamp(PRINT);
      }
      if (rng() < 0.4) ParticleEmitter.withScaleFactor(0.7).emitPreset(ROCKET_SMOKE, x - c * 34 * is.size, y - n * 20 * is.size, 3, 1, -c, -n);
    }
    if (!Network.isHost) return;
    const side = Unit.side[i];
    const count = Math.min(_near.length, Grid.overlapCircle(x + c * 32 * is.size, y + n * 20 * is.size, 24 * is.size, _near, MEN_MASK[1 - side], QUERY_BIT));
    for (let k = 0; k < count; k++) {
      const j = _near[k];
      if (Unit.alive[j] !== 1) continue;
      if (speed > 22) hurt(j, 1e4, ARM.CRUSH, c * speed * 1.6, n * speed * 1.6, CAUSE.CRUSH);
    }
  }
}

function gun(i, ms, s) {
  const is = VEHICLES[Unit.kind[i] - FIRST_VEHICLE];
  const weapon = is.weapon.ranks[Unit.rank[i]];
  const target = Unit.target[i];
  const x = Transform.x[i];
  const y = Transform.y[i];
  const armed = target >= 0 && Unit.alive[target] === 1;
  const wants = armed ? Math.atan2(Transform.y[target] - y, Transform.x[target] - x) : Wheels.heading[i];
  const off = near0(wants - Wheels.aim[i]);
  const turn = (armed ? STEEL.turretTurn : 1.6) * s;
  const aim = near0(Wheels.aim[i] + (off > turn ? turn : off < -turn ? -turn : off));
  Wheels.aim[i] = aim;
  const turret = Wheels.turret[i];
  if (turret >= 0) DirectionalSprite.setFacing(turret, aim);
  if (Wheels.recoilMs[i] > 0 && (Wheels.recoilMs[i] -= ms) <= 0 && turret >= 0) SpriteRenderer.setAnimation(turret, 'aim');
  const mends = (is.mends ?? 0) + (Unit.rank[i] === 2 ? 6 : 0);
  if (mends > 0) mend(i, mends * s);
  const worn = Unit.health[i] / Unit.full[i];
  if (worn < 0.5 && rng() < (worn < 0.25 ? 0.16 : 0.06) && watched(x, y, 60)) {
    ParticleEmitter.emitPreset(ROCKET_SMOKE, x + (rng() - 0.5) * 24, y - 4, 34, 1, 0.2, -0.4);
  }
  if (Wheels.salvo[i] > 0) {
    if ((Wheels.salvoMs[i] -= ms) <= 0) {
      Wheels.salvoMs[i] = 150;
      Wheels.salvo[i]--;
      if (armed) launch(i, is, target, aim);
      else Wheels.salvo[i] = 0;
    }
    return;
  }
  if (Wheels.coolMs[i] > 0) Wheels.coolMs[i] -= ms;
  if (!armed || Wheels.coolMs[i] > 0 || Math.abs(off) > 0.22) return;
  const gap = gapTo(target, x, y);
  if (gap > weapon.range || (weapon.least !== undefined && gap < weapon.least)) return;
  if (weapon.arm === ARM.GUN && barrier(i, target, LEANS) >= 0) {
    // One of its own before it: it waits a moment, or finds another.
    Wheels.coolMs[i] = 140;
    if (rng() < 0.3 && Network.isHost) Unit.target[i] = -1;
    return;
  }
  Wheels.coolMs[i] = weapon.every * (0.9 + rng() * 0.2);
  learn(i, weapon.every);
  if (weapon.arm === ARM.MISSILE) {
    Wheels.salvo[i] = weapon.burst;
    Wheels.salvoMs[i] = 0;
    return;
  }
  const c = Math.cos(aim);
  const n = Math.sin(aim);
  const reach = is.muzzle * is.size;
  let mx = x + c * reach;
  let my = y + n * reach * ART_FLOOR;
  const height = is.height * is.size * 1.1;
  if (weapon.arm === ARM.GUN) {
    if (line.from > reach) {
      // From over the wall it stands at.
      const d = Math.sqrt((Transform.x[target] - x) ** 2 + (Transform.y[target] - y) ** 2) || 1;
      mx = x + ((Transform.x[target] - x) / d) * line.from;
      my = y + ((Transform.y[target] - y) / d) * line.from;
    }
    shoot(mx, my, height, i, target, weapon, 0.12);
    if (rng() < 0.5) recoil(i, turret, 70);
    return;
  }
  if (is.twin) {
    const side = Wheels.still[i] % 2 === 0 && rng() < 0.5 ? 1 : -1;
    mx += -n * side * is.twin * is.size;
    my += c * side * is.twin * is.size * ART_FLOOR;
  }
  const wide = Unit.armor[target] === ARMOR.MAN ? gap * 0.05 : gap * 0.03;
  fireStraight(SHOT.SHELL, mx, my, height, target, Transform.x[target] + (rng() - 0.5) * wide, Transform.y[target] + (rng() - 0.5) * wide, weapon, Unit.side[i]);
  cannonFire(mx, my, height, c, n, is.size);
  recoil(i, turret, 130);
}
function recoil(i, turret, ms) {
  Wheels.recoilMs[i] = ms;
  if (turret >= 0) SpriteRenderer.setAnimation(turret, 'fire');
}

/** One rocket of a salvo, up and over. */
function launch(i, is, target, aim) {
  const weapon = is.weapon.ranks[Unit.rank[i]];
  const x = Transform.x[i];
  const y = Transform.y[i];
  const d = gapTo(target, x, y);
  const wide = 34 + d * 0.09;
  const seconds = 0.8 + d / 460;
  const mx = x + Math.cos(aim) * is.muzzle;
  const my = y + Math.sin(aim) * is.muzzle * ART_FLOOR;
  lob(SHOT.MISSILE, mx, my, is.height, -1, Transform.x[target] + (rng() - 0.5) * 2 * wide, Transform.y[target] + (rng() - 0.5) * 1.6 * wide, seconds, weapon, Unit.side[i]);
  recoil(i, Wheels.turret[i], 400);
  if (watched(x, y, 100)) SoundManager.play('rocket', x, y);
}

const HUSK = { texture: '', x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, tint: 0x2a2623, alpha: 1 };
/** Its end: a blast that hurts nobody, and what is left of it burnt on the ground. */
function wreck(i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const side = Unit.side[i];
  const is = VEHICLES[Unit.kind[i] - FIRST_VEHICLE];
  Unit.alive[i] = 0;
  LightEmitter.brightness[i] = 0;
  if (Network.isHost) War.lostSteel.add(1, side);
  explode(x, y - 4, 26 * is.size, 0, side);
  // The sheet's rows go the other way round from the directions': east is its row 6 (apcScene's hull.json).
  const row = (((6 - Math.round((((Wheels.heading[i] % TAU) + TAU) % TAU) / (TAU / 16))) % 16) + 16) % 16;
  HUSK.texture = `apc_${SIDE_NAMES[side]}_hull_${String(row).padStart(2, '0')}_0`;
  HUSK.x = x + 2 * is.size;
  HUSK.y = y - 12 * is.size;
  HUSK.scaleX = HUSK.scaleY = is.size;
  Decal.stamp(HUSK);
  setFire(x, y, 20, 0, 7000, side);
  if (watched(x, y, 100)) Camera.shake(4, 200);
  Collider.setCollisionLayer(i, GHOST_LAYER);
  Collider.setCollisionMask(i, 0);
  if (Wheels.turret[i] >= 0) SpriteRenderer.setVisible(Wheels.turret[i], false);
  leave(i);
}

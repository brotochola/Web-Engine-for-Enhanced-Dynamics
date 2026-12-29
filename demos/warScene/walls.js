// walls.js: the walls: pieces as wide as a cell of the navigation, each joined to its neighbours. They stop whoever walks and
// every bullet, but whoever stands at one shoots over it (aim.js). A gate is some pieces in a row that go down into the ground
// when somebody of its side is near, and that nobody else treads on. The page puts them, a line at a time (commander.js).

import { Fog, shown, watched } from './fog.js';
import { ROCKET_SMOKE } from '../survivorsScene/effects.js';
import { ROLL } from './aim.js';
import { takeBullet } from './arms.js';
import { BaseState } from './base.js';
import { BUILDINGS } from './buildings.js';
import { COLUMNS, Gates, ROWS } from './nav.js';
import { BLUE, CELL, MEN_MASK, QUERY_BIT, SIDE_NAMES, STEEL_MASK, wallLayer } from './params.js';
import { ORDER, Unit, enlist } from './unit.js';
import { ARMOR, FIRST_BUILDING } from './units.js';
import { War } from './war.js';

const {
  Collider, Component, Decal, GameObject, Grid, ParticleEmitter, ShadowCaster, ShapeType, SharedResource, SoundManager, SpriteRenderer, Transform, rng,
} = WEED;

const RISES_MS = 420;
/** Of its health, under which it looks broken; a gate only darkens. */
const BROKEN = 0.5;
const WORN = 0xb8a090;
/** A gate: its pictures from shut to open (tools/walls.py). */
const OPENINGS = 5;
/** How long it takes; how near its own have to be, px; and every how many frames it looks for them. */
const OPENS_MS = 240;
const COMES = 84;
const LOOKS = 7;
const _near = new Int32Array(8);

/** By cell of the navigation: one more than the side whose wall stands there, 0 for none; and that piece. */
export class Walls extends SharedResource {
  /** Each page has it from the walls themselves. */
  static networkSync = false;

  static schema = {
    of: { type: Uint8Array, length: COLUMNS * ROWS },
    entity: { type: Int32Array, length: COLUMNS * ROWS },
  };
}

export class WallState extends Component {
  /** Its cell; the picture it shows. A gate's: whether it goes up the screen; and how open it is, 0 to 1. */
  static ARRAY_SCHEMA = { cell: Int32Array, shows: Uint16Array, upward: Uint8Array, open: Float32Array };
}

export class Wall extends GameObject {
  static isStatic = true;
  static components = [SpriteRenderer, ShadowCaster, Collider, Unit, BaseState, WallState];

  static onSpawned(i, { side = BLUE, building = 0, cell = 0, upward = 0, ready = 0, health = 1 } = {}) {
    const b = BUILDINGS[building];
    enlist(i, side, FIRST_BUILDING + building, ARMOR.BASE, b.health * health, CELL / 2);
    Unit.order[i] = ORDER.HOLD;
    WallState.cell[i] = cell;
    WallState.shows[i] = 65535;
    WallState.upward[i] = upward;
    WallState.open[i] = 0;
    Walls.of[cell] = side + 1;
    Walls.entity[cell] = i;
    Gates.of[cell] = b.gate ? side + 1 : 0;
    Gates.entity[cell] = i;
    BaseState.ms[i] = ready ? RISES_MS : 0;
    BaseState.up[i] = 1;
    BaseState.turret[i] = BaseState.node[i] = BaseState.rallyNode[i] = -1;
    BaseState.known[i] = side === Fog.mine[0] ? 1 : 0;
    SpriteRenderer.setVisible(i, BaseState.known[i] === 1);
    look(i);
    SpriteRenderer.setAnchor(i, 0.5, (b.size[1] - b.rise) / b.size[1]);
    SpriteRenderer.setScale(i, b.scale, ready ? b.scale : b.scale * 0.1);
    SpriteRenderer.setTint(i, 0xffffff);
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, CELL - 0.5, CELL - 0.5);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, wallLayer(side));
    // Its own go through a gate.
    Collider.setCollisionMask(i, b.gate ? ~(MEN_MASK[side] | STEEL_MASK[side]) >>> 0 : 0xffffffff);
    War.solids.add(1);
  }

  static onGotShot(i, damage, x, y, shooter) {
    takeBullet(i, damage, x, y, shooter);
  }

  static onDespawned(i) {
    Unit.alive[i] = 0;
    Unit.chosen[i] = 0;
    const cell = WallState.cell[i];
    if (Walls.entity[cell] !== i) return;
    Walls.of[cell] = Gates.of[cell] = Gates.near[cell] = 0;
    Walls.entity[cell] = Gates.entity[cell] = -1;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    turns++;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (Unit.alive[i] !== 1) continue;
      if (Unit.health[i] <= 0) {
        crumble(i);
        continue;
      }
      if (Unit.flashMs[i] > 0) {
        Unit.kickX[i] = Unit.kickY[i] = 0;
        SpriteRenderer.setTint(i, (Unit.flashMs[i] -= ms) > 0 ? 0xffd8cc : Gates.of[WallState.cell[i]] !== 0 && Unit.health[i] < Unit.full[i] * BROKEN ? WORN : 0xffffff);
      }
      if (BaseState.known[i] === 0 && shown(Transform.x[i], Transform.y[i])) {
        BaseState.known[i] = 1;
        SpriteRenderer.setVisible(i, true);
      }
      if (BaseState.ms[i] < RISES_MS) {
        BaseState.ms[i] += ms;
        const part = Math.min(1, BaseState.ms[i] / RISES_MS);
        SpriteRenderer.setScaleY(i, BUILDINGS[Unit.kind[i] - FIRST_BUILDING].scale * (1 - (1 - part) ** 3));
      }
      if (Gates.of[WallState.cell[i]] !== 0) opens(i, ms);
      look(i);
    }
  }
}
ROLL.walls = Wall;

/** Which of its four neighbours the piece of `side` at `cell` joins: 1 up, 2 right, 4 down, 8 left. */
export function joins(side, cell) {
  const { of } = Walls;
  const own = side + 1;
  const column = cell % COLUMNS;
  return (of[cell - COLUMNS] === own ? 1 : 0) | (column < COLUMNS - 1 && of[cell + 1] === own ? 2 : 0)
    | (of[cell + COLUMNS] === own ? 4 : 0) | (column > 0 && of[cell - 1] === own ? 8 : 0);
}

/** The frames of this thread. */
let turns = 0;
/** A piece of a gate goes down for its own, all of them together: when one is near it or the next two each way. */
function opens(i, ms) {
  const cell = WallState.cell[i];
  const side = Unit.side[i];
  if ((i + turns) % LOOKS === 0) Gates.near[cell] = Grid.overlapCircle(Transform.x[i], Transform.y[i], COMES, _near, MEN_MASK[side] | STEEL_MASK[side], QUERY_BIT) > 0 ? 1 : 0;
  const next = WallState.upward[i] === 1 ? COLUMNS : 1;
  let wants = Gates.near[cell];
  for (const way of [next, -next]) {
    for (let k = 1; k <= 2 && Gates.of[cell + way * k] === side + 1; k++) wants |= Gates.near[cell + way * k];
  }
  const open = WallState.open[i] + (wants === 1 ? ms : -ms) / OPENS_MS;
  WallState.open[i] = open < 0 ? 0 : open > 1 ? 1 : open;
}

/** Which posts a piece of a gate has, by the pieces before and after it: 1 its first, 2 its last. */
const posts = (side, cell, upward) => (Gates.of[cell - (upward ? COLUMNS : 1)] === side + 1 ? 0 : 1) | (Gates.of[cell + (upward ? COLUMNS : 1)] === side + 1 ? 0 : 2);

/**
 * The name in walls.json of picture `n` of a wall of `wall`: the neighbours it joins, 16 more when it is broken; or GATE_PICTURES
 * more than a gate's `gatePicture`.
 */
export function pictureOf(wall, n) {
  if (n < GATE_PICTURES) return `${wall}${n >= 16 ? '_broken' : ''}_${n % 16}`;
  const g = n - GATE_PICTURES;
  return `${wall}_gate_${Math.floor(g / 20)}_${Math.floor(g / 5) % 4}_${g % 5}`;
}
const GATE_PICTURES = 32;
export const gatePicture = (upward, ends, step = 0) => GATE_PICTURES + upward * 20 + ends * 5 + step;

/** Its picture: by the neighbours it joins, how worn it is and how open. What it casts goes with it, by the picture's heights. */
function look(i) {
  const side = Unit.side[i];
  const cell = WallState.cell[i];
  const { wall, gate } = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
  const upward = WallState.upward[i];
  const n = gate
    ? gatePicture(upward, posts(side, cell, upward), Math.round(WallState.open[i] * (OPENINGS - 1)))
    : joins(side, cell) + (Unit.health[i] < Unit.full[i] * BROKEN ? 16 : 0);
  const shows = n + (wall === 'wood' ? 0 : 128);
  if (shows === WallState.shows[i]) return;
  WallState.shows[i] = shows;
  SpriteRenderer.setSprite(i, `walls_${SIDE_NAMES[side]}`, pictureOf(wall, n), 0);
}

const RUBBLE = { texture: '_whiteCircle_64x64', x: 0, y: 0, scaleX: 0.1, scaleY: 0.06, rotation: 0, tint: 0xffffff, alpha: 0.9 };
const HUES = { wood: [0x6a4526, 0x8a5e36, 0x4a301a], concrete: [0x9a9484, 0x7c766a, 0xb4ad9c] };
/** Its end: dust, and pieces on the floor. */
function crumble(i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  Unit.alive[i] = 0;
  const hues = HUES[BUILDINGS[Unit.kind[i] - FIRST_BUILDING].wall];
  for (let k = 0; k < 9; k++) {
    RUBBLE.x = x + (rng() - 0.5) * CELL;
    RUBBLE.y = y + (rng() - 0.5) * CELL * 0.7;
    RUBBLE.scaleX = 0.05 + rng() * 0.11;
    RUBBLE.scaleY = RUBBLE.scaleX * (0.45 + rng() * 0.3);
    RUBBLE.rotation = rng() * 3;
    RUBBLE.tint = hues[k % hues.length];
    Decal.stamp(RUBBLE);
  }
  if (watched(x, y, 60)) {
    ParticleEmitter.withScaleFactor(1.1).emitPreset(ROCKET_SMOKE, x, y, 10, 5, 0, -0.4);
    SoundManager.play('raise', x, y);
  }
  War.solids.add(1);
  GameObject.despawn(i);
}

// ---- where they go: the page's ----

/** Pieces a line has at most. */
export const LONGEST = 70;
const clamp = (v, most) => Math.max(0, Math.min(most, Math.floor(v / CELL)));

/**
 * The cells from (x0, y0) to (x1, y1), along the longer way first and then round one corner: [{ cell, x, y }], side by side, so
 * nobody slips through.
 */
export function wallLine(x0, y0, x1, y1) {
  let c = clamp(x0, COLUMNS - 1);
  let r = clamp(y0, ROWS - 1);
  const c1 = clamp(x1, COLUMNS - 1);
  const r1 = clamp(y1, ROWS - 1);
  const across = Math.abs(c1 - c) >= Math.abs(r1 - r);
  const line = [];
  const put = () => line.push({ cell: r * COLUMNS + c, x: (c + 0.5) * CELL, y: (r + 0.5) * CELL });
  put();
  while ((c !== c1 || r !== r1) && line.length < LONGEST) {
    if (across ? c !== c1 : r === r1) c += Math.sign(c1 - c);
    else r += Math.sign(r1 - r);
    put();
  }
  return line;
}

/** Pieces a gate has at least: a tank goes through three; and at most. */
export const NARROW = 3;
const WIDE = 6;
/**
 * The cells of a gate of `side` from (x0, y0) to (x1, y1), as many as a tank needs at least: { line, upward }, in a row, across
 * the screen or up it. With no drag, round the first and the way the walls there go.
 */
export function gateLine(side, x0, y0, x1, y1) {
  const c0 = clamp(x0, COLUMNS - 1);
  const r0 = clamp(y0, ROWS - 1);
  const dc = clamp(x1, COLUMNS - 1) - c0;
  const dr = clamp(y1, ROWS - 1) - r0;
  const drag = Math.max(Math.abs(dc), Math.abs(dr));
  const mask = joins(side, r0 * COLUMNS + c0);
  const upward = (drag > 0 ? Math.abs(dr) > Math.abs(dc) : (mask & 5) !== 0 && (mask & 10) === 0) ? 1 : 0;
  const long = Math.min(WIDE, Math.max(NARROW, drag + 1));
  const back = drag === 0 ? 1 : (upward ? dr : dc) < 0 ? long - 1 : 0;
  const first = Math.max(0, Math.min((upward ? ROWS : COLUMNS) - long, (upward ? r0 : c0) - back));
  const line = [];
  for (let k = 0; k < long; k++) {
    const c = upward ? c0 : first + k;
    const r = upward ? first + k : r0;
    line.push({ cell: r * COLUMNS + c, x: (c + 0.5) * CELL, y: (r + 0.5) * CELL });
  }
  return { line, upward };
}

/** The pieces of the gate that piece `i` is of; only itself for a wall. */
export function wholeOf(i) {
  const cell = WallState.cell[i];
  const own = Gates.of[cell];
  if (own === 0) return [i];
  const pieces = [i];
  const next = WallState.upward[i] === 1 ? COLUMNS : 1;
  for (const way of [next, -next]) for (let at = cell + way; Gates.of[at] === own; at += way) pieces.push(Gates.entity[at]);
  return pieces;
}

/** Those that are solid to the navigation: a gate is floor. */
export const solidWalls = () => [...Wall.getAllActive()].filter((i) => Gates.of[WallState.cell[i]] === 0);

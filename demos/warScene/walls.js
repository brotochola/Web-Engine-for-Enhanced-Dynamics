// walls.js: the walls: pieces as wide as a cell of the navigation, each joined to its neighbours. They stop whoever walks and
// every bullet, but whoever stands at one shoots over it (aim.js). The page puts them, a line at a time (commander.js).

import { Fog, shown, watched } from './fog.js';
import { ROCKET_SMOKE } from '../survivorsScene/effects.js';
import { ROLL } from './aim.js';
import { takeBullet } from './arms.js';
import { BaseState } from './base.js';
import { BUILDINGS } from './buildings.js';
import { COLUMNS, ROWS } from './nav.js';
import { BLUE, CELL, SIDE_NAMES, wallLayer } from './params.js';
import { ORDER, Unit, enlist } from './unit.js';
import { ARMOR, FIRST_BUILDING } from './units.js';
import { War } from './war.js';

const {
  Collider, Component, Decal, GameObject, ParticleEmitter, ShadowCaster, ShapeType, SharedResource, SoundManager, SpriteRenderer, Sun, Transform, rng,
} = WEED;

const RISES_MS = 420;
/** How thick one is on the floor, px. */
const THICK = 17;
/** Px of its shadow's height; and the steps the sun's way is told in: between two the shadows stay. */
const SHADE_HIGH = 21;
const SUN_STEPS = 8;
/** `_white` is 8 px. */
const SHADE = { frame: '_white', anchorX: 0.5, anchorY: 1, scaleX: 1, scaleY: SHADE_HIGH / 8 };
/** Of its health, under which it looks broken. */
const BROKEN = 0.5;

/** By cell of the navigation: one more than the side whose wall stands there, 0 for none; and that piece. */
export class Walls extends SharedResource {
  static schema = {
    of: { type: Uint8Array, length: COLUMNS * ROWS },
    entity: { type: Int32Array, length: COLUMNS * ROWS },
  };
}

export class WallState extends Component {
  /** Its cell; and the picture it shows, as pictureOf numbers them. */
  static ARRAY_SCHEMA = { cell: Int32Array, shows: Uint16Array };
}

export class Wall extends GameObject {
  static isStatic = true;
  static components = [SpriteRenderer, ShadowCaster, Collider, Unit, BaseState, WallState];

  static onSpawned(i, { side = BLUE, building = 0, cell = 0, ready = 0 } = {}) {
    const b = BUILDINGS[building];
    enlist(i, side, FIRST_BUILDING + building, ARMOR.BASE, b.health, CELL / 2);
    Unit.order[i] = ORDER.HOLD;
    WallState.cell[i] = cell;
    WallState.shows[i] = 65535;
    Walls.of[cell] = side + 1;
    Walls.entity[cell] = i;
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
    Walls.of[cell] = 0;
    Walls.entity[cell] = -1;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    sunX = Math.round(Math.abs(Sun.shadowDirX) * SUN_STEPS);
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (Unit.alive[i] !== 1) continue;
      if (Unit.flashMs[i] > 0) {
        if (Unit.health[i] <= 0) {
          crumble(i);
          continue;
        }
        Unit.kickX[i] = Unit.kickY[i] = 0;
        SpriteRenderer.setTint(i, (Unit.flashMs[i] -= ms) > 0 ? 0xffd8cc : 0xffffff);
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

/** How much of the way of the shadows goes across the screen, in SUN_STEPS. */
let sunX = 0;
/** Its picture, by its neighbours and its wear; and its shadow, a plain block as wide as the piece is seen from the sun. */
function look(i) {
  const side = Unit.side[i];
  const { wall } = BUILDINGS[Unit.kind[i] - FIRST_BUILDING];
  const mask = joins(side, WallState.cell[i]);
  const broken = Unit.health[i] < Unit.full[i] * BROKEN;
  const shows = mask + (broken ? 16 : 0) + (wall === 'wood' ? 0 : 32) + sunX * 64;
  if (shows === WallState.shows[i]) return;
  WallState.shows[i] = shows;
  const across = sunX / SUN_STEPS;
  const along = Math.sqrt(1 - across * across);
  const w = (mask & 10) !== 0 || mask === 0 ? CELL : THICK;
  const d = (mask & 5) !== 0 ? CELL : THICK;
  SHADE.scaleX = (w * along + d * across + 2) / 8;
  ShadowCaster.setSprite(i, SHADE);
  SpriteRenderer.setSprite(i, `walls_${SIDE_NAMES[side]}`, `${wall}${broken ? '_broken' : ''}_${mask}`, 0);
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

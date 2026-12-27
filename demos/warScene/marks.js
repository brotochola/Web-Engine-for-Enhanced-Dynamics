// marks.js: what is drawn over the war to play it: the ring under each selected unit, the health bars, where an order went,
// the goals' arrows, the corners of the selected building and its rally flag, and what is about to be put, under the pointer. All of it is the engine's, sprites that hang from
// their unit or stand on the land: drawn by the page, they would run ahead of the world as the view moves, for the renderer is
// a frame or two behind the page.

import { ROLL } from './aim.js';
import { BaseState } from './base.js';
import { BUILDINGS } from './buildings.js';
import { shown } from './fog.js';
import { SIDE_NAMES } from './params.js';
import { pictureOf } from './walls.js';
import { Unit } from './unit.js';
import { FIRST_BUILDING, FIRST_VEHICLE, VEHICLES } from './units.js';
import { seated } from './vehicle.js';
import { War } from './war.js';

const { Camera, Component, GameObject, SpriteRenderer, Transform } = WEED;

export const RINGS = 5000;
export const BARS = 1800;
export const SIGNS = 260;
/** With more soldiers selected than this, their rings' colours tell enough. */
const FEW = 90;

/** Over the fog, and in no light (warScene.js puts the fog's between). */
export const markLayers = { signs: { zIndex: 5.6, maxItems: 4096, ySort: true } };
export const markTextures = Object.fromEntries(
  ['ring_man', 'ring_steel', 'sign_arrow', 'sign_corner', 'sign_cross', 'sign_flag', 'sign_rank1', 'sign_rank2'].map((name) => [name, `/demos/warScene/img/${name}.png`]),
);

/** What makes something: it has a flag, and a bar of how far it is. */
const TRAINS = ['hq', 'barracks', 'factory'];
const RED = 0xff4a3a;
const YELLOW = 0xffd23a;
const HUES = [RED, YELLOW, 0x7dff6a];
const hueOf = (share) => (share > 0.6 ? 2 : share > 0.3 ? 1 : 0);
/** `_white` is so many px. */
const WHITE = 8;

/** Up on the marks' layer, sorted there by `z`. */
function overAll(i, texture, z, tint = 0xffffff, alpha = 1) {
  SpriteRenderer.setSprite(i, texture);
  GameObject.setLayer(i, 'signs');
  SpriteRenderer.setZIndex(i, z);
  SpriteRenderer.setTint(i, tint);
  SpriteRenderer.setAlpha(i, alpha);
}

// ---- the rings ----

export class RingState extends Component {
  static ARRAY_SCHEMA = { of: Int32Array, shows: Uint8Array };
}

export class Ring extends GameObject {
  static components = [SpriteRenderer, RingState];

  static onSpawned(i, { of = -1 } = {}) {
    RingState.of[i] = of;
    RingState.shows[i] = 255;
    const steel = Unit.kind[of] >= FIRST_VEHICLE;
    SpriteRenderer.setSprite(i, steel ? 'ring_steel' : 'ring_man');
    SpriteRenderer.setAnchor(i, 0.5, 0.5);
    const size = steel ? (Unit.radius[of] * 3.1) / 148 : 0.56;
    SpriteRenderer.setScale(i, size, size);
    // On the ground, under everybody; and seen by night.
    SpriteRenderer.setZIndex(i, -1);
    SpriteRenderer.setUnshaded(i, true);
  }

  static tickAll(list, count) {
    const { of, shows } = RingState;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const unit = of[i];
      if (Unit.chosen[unit] !== 1 || Unit.alive[unit] !== 1) {
        GameObject.despawn(i);
        continue;
      }
      const hue = hueOf(Unit.health[unit] / Unit.full[unit]);
      if (hue === shows[i]) continue;
      shows[i] = hue;
      SpriteRenderer.setTint(i, HUES[hue]);
    }
  }
}

/** Selects `unit` (on the page): its ring comes up. */
export function choose(unit) {
  if (Unit.chosen[unit] === 1) return;
  Unit.chosen[unit] = 1;
  // A building has corners.
  if (Unit.kind[unit] >= FIRST_BUILDING || Ring.activeCount >= RINGS - 8) return;
  Ring.spawn({ parent: unit, of: unit, localX: 0, localY: 0 });
}

// ---- the health bars ----

/** The pieces of a bar: its dark ground, the health, its rank, who is inside, and how far what a building makes is. */
const PIECE = Object.freeze({ GROUND: 0, HEALTH: 1, RANK: 2, SEATS: 3, MAKES: 4 });
const PIECE_HUES = [0x05080c, 0xffffff, 0xffffff, 0x7fd0ff, 0xffd24a];

/** How wide a unit's bar is, and how far over its place, px. */
function wideOf(kind) {
  if (kind >= FIRST_BUILDING) return Math.max(50, BUILDINGS[kind - FIRST_BUILDING].wide * 0.8);
  return kind >= FIRST_VEHICLE ? 46 : 16;
}
function overOf(kind) {
  if (kind >= FIRST_BUILDING) {
    const { size, rise, scale } = BUILDINGS[kind - FIRST_BUILDING];
    return (size[1] - rise) * scale + 8;
  }
  return kind >= FIRST_VEHICLE ? 56 : 36;
}

/** Whether unit `i` has a bar over it now: War.eyes is what the page has its eyes on. */
function hasBar(i) {
  if (Unit.alive[i] !== 1) return false;
  const kind = Unit.kind[i];
  const [hovered, few, building] = War.eyes;
  if (kind < FIRST_VEHICLE) return i === hovered || (few === 1 && Unit.chosen[i] === 1);
  if (kind >= FIRST_BUILDING) {
    // A line of walls would be a line of bars.
    if (BUILDINGS[kind - FIRST_BUILDING].wall) return i === hovered || i === building;
    if (BaseState.makes[i] > 0 && Unit.side[i] === War.eyes[3]) return true;
  }
  if (Unit.health[i] >= Unit.full[i] && (kind >= FIRST_BUILDING ? i !== building : Unit.chosen[i] !== 1 && Unit.rank[i] === 0)) return false;
  return Unit.chosen[i] === 1 || i === building || Unit.side[i] === War.eyes[3] || shown(Transform.x[i], Transform.y[i]);
}

export class BarState extends Component {
  static ARRAY_SCHEMA = { of: Int32Array, kind: Uint8Array, piece: Uint8Array, wide: Float32Array, shows: Uint8Array };
}

export class Bar extends GameObject {
  static components = [SpriteRenderer, BarState];

  static onSpawned(i, { of = -1, piece = 0 } = {}) {
    const kind = Unit.kind[of];
    BarState.of[i] = of;
    BarState.kind[i] = kind;
    BarState.piece[i] = piece;
    BarState.wide[i] = wideOf(kind);
    BarState.shows[i] = 255;
    overAll(i, '_white', piece, PIECE_HUES[piece], piece === PIECE.GROUND ? 0.82 : 1);
    SpriteRenderer.setAnchor(i, piece === PIECE.GROUND ? 0.5 : 0, piece === PIECE.SEATS || piece === PIECE.MAKES ? 2.1 : 0.5);
    SpriteRenderer.setScale(i, 0, 0);
  }

  static tickAll(list, count) {
    const { of, kind, piece, wide, shows } = BarState;
    const { zoom } = Camera;
    // Never thinner than what can be read, however far the view is.
    const tall = Math.max(3, Math.min(6, 4 * zoom)) / zoom / WHITE;
    const edge = 2.4 / zoom / WHITE;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const unit = of[i];
      if (Unit.kind[unit] !== kind[i] || !hasBar(unit)) {
        GameObject.despawn(i);
        if (Unit.bars[unit] > 0 && piece[i] === PIECE.GROUND) Unit.bars[unit] = 0;
        continue;
      }
      const w = wide[i] / WHITE;
      if (piece[i] === PIECE.GROUND) SpriteRenderer.setScale(i, w + edge, tall + edge);
      else if (piece[i] === PIECE.HEALTH) {
        const share = Math.max(0, Unit.health[unit] / Unit.full[unit]);
        SpriteRenderer.setScale(i, w * share, tall);
        const hue = hueOf(share);
        if (hue !== shows[i]) SpriteRenderer.setTint(i, HUES[(shows[i] = hue)]);
      } else if (piece[i] === PIECE.MAKES) SpriteRenderer.setScale(i, w * BaseState.makes[unit], tall * 0.8);
      else if (piece[i] === PIECE.SEATS) {
        // A thin one over the other.
        SpriteRenderer.setScale(i, (w * seated(unit)) / VEHICLES[kind[i] - FIRST_VEHICLE].seats, tall * 0.8);
      } else {
        const rank = Unit.rank[unit];
        if (rank !== shows[i] && rank > 0) SpriteRenderer.setSprite(i, `sign_rank${(shows[i] = rank)}`);
        const size = rank > 0 && zoom > 0.5 ? 0.36 * Math.min(1.5, Math.max(1, 1 / zoom)) : 0;
        SpriteRenderer.setScale(i, size, size);
      }
    }
  }
}

function raiseBar(unit) {
  const kind = Unit.kind[unit];
  const localY = -overOf(kind);
  const wide = wideOf(kind);
  Unit.bars[unit] = 1;
  const add = (piece, localX) => Bar.spawn({ parent: unit, of: unit, piece, localX, localY });
  add(PIECE.GROUND, 0);
  add(PIECE.HEALTH, -wide / 2);
  if (kind < FIRST_BUILDING) add(PIECE.RANK, wide / 2 + 3);
  else if (TRAINS.includes(BUILDINGS[kind - FIRST_BUILDING].key)) add(PIECE.MAKES, -wide / 2);
  if (kind >= FIRST_VEHICLE && kind < FIRST_BUILDING && VEHICLES[kind - FIRST_VEHICLE].seats) add(PIECE.SEATS, -wide / 2);
}

// ---- what stands on the land ----

const SIGN = Object.freeze({ PING: 0, GOAL_RING: 1, GOAL_ARROW: 2, CORNER: 3, LINE: 4, FLAG: 5, GHOST: 6 });
const PING_MS = 520;
const PING_HUES = { go: 0x8dff7a, hunt: 0xff9a3a, attack: RED, gather: 0xffe06a };
const GOLDEN = 0xffd24a;
const RING_PX = 148;
/** By a clock that all threads have. */
const now = () => Date.now() % 1e8;

export class SignState extends Component {
  static ARRAY_SCHEMA = {
    sign: Uint8Array, bornAt: Float64Array, x: Float32Array, y: Float32Array, sizeX: Float32Array, sizeY: Float32Array,
    /** A ghost's: whether it could be put there; what building of whose it is; a wall's neighbours, and those it is drawn with. */
    fits: Uint8Array,
    building: Uint8Array,
    side: Uint8Array,
    mask: Uint8Array,
    drawn: Uint8Array,
  };
}

export class Sign extends GameObject {
  static components = [SpriteRenderer, SignState];

  static onSpawned(i, { sign = 0, texture = '_white', building = 0, side = 0, mask = 0, tint = 0xffffff, alpha = 1, sizeX = 1, sizeY = 1, anchorX = 0.5, anchorY = 0.5 } = {}) {
    SignState.sign[i] = sign;
    SignState.bornAt[i] = now();
    SignState.x[i] = Transform.x[i];
    SignState.y[i] = Transform.y[i];
    SignState.sizeX[i] = sizeX;
    SignState.sizeY[i] = sizeY;
    SignState.building[i] = building;
    SignState.side[i] = side;
    SignState.mask[i] = mask;
    SignState.drawn[i] = 255;
    overAll(i, texture, sign === SIGN.LINE ? -1 : 1, tint, alpha);
    SpriteRenderer.setAnchor(i, anchorX, anchorY);
    SpriteRenderer.setScale(i, 0, 0);
  }

  static tickAll(list, count) {
    const { sign, bornAt, x, y, sizeX, sizeY, fits, mask, drawn } = SignState;
    const { zoom } = Camera;
    const at = now();
    for (let k = 0; k < count; k++) {
      const i = list[k];
      switch (sign[i]) {
        case SIGN.PING: {
          const age = (at - bornAt[i]) / PING_MS;
          if (age >= 1 || age < 0) {
            GameObject.despawn(i);
            break;
          }
          ring(i, (26 - 20 * age) * sizeX[i] * Math.max(0.7, zoom), zoom);
          SpriteRenderer.setAlpha(i, 1 - age * age);
          break;
        }
        case SIGN.GOAL_RING: {
          const beat = (at * 0.0011) % 1;
          Transform.setPosition(i, x[i], y[i]);
          ring(i, 24 * Math.max(0.6, zoom) * (1 + beat * 0.9), zoom);
          SpriteRenderer.setAlpha(i, 1 - beat);
          break;
        }
        case SIGN.GOAL_ARROW: {
          const size = 0.8 / zoom;
          Transform.setPosition(i, x[i], y[i]);
          SpriteRenderer.setScale(i, size, size);
          SpriteRenderer.setAnchor(i, 0.5, 1 + (17 + 6 * Math.sin(at * 0.006)) / 52);
          break;
        }
        case SIGN.GHOST:
          Transform.setPosition(i, x[i], y[i]);
          SpriteRenderer.setScale(i, sizeX[i], sizeY[i]);
          SpriteRenderer.setTint(i, fits[i] === 1 ? 0xffffff : 0xff5a48);
          if (mask[i] !== drawn[i]) {
            drawn[i] = mask[i];
            const { key, wall } = BUILDINGS[SignState.building[i]];
            const side = SIDE_NAMES[SignState.side[i]];
            if (wall) SpriteRenderer.setSprite(i, `walls_${side}`, pictureOf(wall, mask[i]), 0);
            else SpriteRenderer.setSprite(i, `${key}_${side}`);
          }
          break;
        case SIGN.LINE:
          SpriteRenderer.setScale(i, sizeX[i], sizeY[i] / zoom);
          break;
        default:
          SpriteRenderer.setScale(i, sizeX[i] / zoom, sizeY[i] / zoom);
      }
    }
  }
}

/** A ring `r` px of the screen wide each way from its middle. */
function ring(i, r, zoom) {
  const size = (2 * r) / RING_PX / zoom;
  SpriteRenderer.setScale(i, size, size);
}

/** The page's: puts them up and takes them down. */
export class Marks {
  constructor() {
    this.reset();
  }

  /** For another war: the scene has taken them all away. */
  reset() {
    this.goals = [];
    this.corners = [];
    this.ghosts = [];
    this.ghostIs = '';
    this.building = -1;
    this.rallyX = 0;
    this.rallyY = 0;
    Unit.bars.fill(0);
  }

  /** Where an order went: 'go', 'hunt', 'attack' or 'gather'. */
  ping(x, y, kind) {
    for (const sizeX of [1, 0.4]) Sign.spawn({ x, y, sign: SIGN.PING, texture: 'ring_steel', tint: PING_HUES[kind], sizeX });
  }

  /** `scene`: { units, building, hover, side, places } */
  update({ units, building, hover, side, places }) {
    const { eyes } = War;
    eyes[0] = hover;
    eyes[1] = units.length <= FEW ? 1 : 0;
    eyes[2] = building;
    eyes[3] = side;
    const room = BARS - 8;
    const look = (i) => {
      if (Unit.bars[i] === 0 && hasBar(i) && Bar.activeCount < room) raiseBar(i);
    };
    for (const i of ROLL.vehicles.getAllActive()) look(i);
    for (const i of ROLL.buildings.getAllActive()) look(i);
    if (eyes[1] === 1) for (const i of units) look(i);
    if (hover >= 0) look(hover);
    this.corner(building, side);
    this.point(places);
  }

  /** The corners of `building` (-1: none), and the way to its flag. */
  corner(building, side) {
    const alive = building >= 0 && Unit.alive[building] === 1;
    const at = alive ? building : -1;
    const rallyX = alive ? BaseState.rallyX[at] : 0;
    const rallyY = alive ? BaseState.rallyY[at] : 0;
    if (at === this.building && rallyX === this.rallyX && rallyY === this.rallyY) return;
    this.building = at;
    this.rallyX = rallyX;
    this.rallyY = rallyY;
    for (const i of this.corners) GameObject.despawn(i);
    this.corners = [];
    if (!alive) return;
    const put = (config) => {
      const sign = Sign.spawn(config);
      if (sign) this.corners.push(sign.index);
    };
    const { key, wide, deep, wall } = BUILDINGS[Unit.kind[at] - FIRST_BUILDING];
    const x = Transform.x[at];
    const y = Transform.y[at];
    const w = wide * 0.56;
    const h = deep * 0.72;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      put({ x: x + sx * w, y: y + sy * h, sign: SIGN.CORNER, texture: 'sign_corner', sizeX: -sx * 0.55, sizeY: -sy * 0.55, anchorX: 0.1, anchorY: 0.1 });
    }
    if (wall || !TRAINS.includes(key)) return;
    const dx = rallyX - x;
    const dy = rallyY - y - h;
    const far = Math.sqrt(dx * dx + dy * dy);
    put({ x: x + dx / 2, y: y + h + dy / 2, rotation: Math.atan2(dy, dx), sign: SIGN.LINE, alpha: 0.45, sizeX: far / WHITE, sizeY: 2 / WHITE });
    put({ x: rallyX, y: rallyY, sign: SIGN.FLAG, texture: 'sign_flag', tint: side === 0 ? 0x4c86ff : 0xff5140, sizeX: 0.72, sizeY: 0.72, anchorX: 5 / 44, anchorY: 47 / 50 });
  }

  /**
   * What would be put: building `b` of `side`, on each of `places`: { x, y, ok, mask? }, `mask` the neighbours a piece of wall
   * joins. -1: nothing.
   */
  ghost(b, side, places = []) {
    const is = b < 0 ? '' : `${b}|${side}`;
    if (is !== this.ghostIs) {
      this.ghostIs = is;
      for (const i of this.ghosts) GameObject.despawn(i);
      this.ghosts = [];
    }
    while (this.ghosts.length > places.length) GameObject.despawn(this.ghosts.pop());
    places.forEach(({ x, y, ok, mask = 0 }, k) => {
      if (k >= this.ghosts.length) {
        const { size, scale, rise } = BUILDINGS[b];
        const sign = Sign.spawn({ x, y, sign: SIGN.GHOST, building: b, side, mask, alpha: 0.72, sizeX: scale, sizeY: scale, anchorY: (size[1] - rise) / size[1] });
        if (!sign) return;
        this.ghosts.push(sign.index);
      }
      const i = this.ghosts[k];
      SignState.x[i] = x;
      SignState.y[i] = y;
      SignState.mask[i] = mask;
      SignState.fits[i] = ok ? 1 : 0;
    });
  }

  /** An arrow over each of `places`, { x, y }. */
  point(places) {
    while (this.goals.length > places.length) for (const i of this.goals.pop()) GameObject.despawn(i);
    places.forEach(({ x, y }, k) => {
      if (!this.goals[k]) {
        const pair = [
          Sign.spawn({ x, y, sign: SIGN.GOAL_RING, texture: 'ring_steel', tint: GOLDEN }),
          Sign.spawn({ x, y, sign: SIGN.GOAL_ARROW, texture: 'sign_arrow', tint: GOLDEN }),
        ];
        if (!pair[0] || !pair[1]) return;
        this.goals[k] = pair.map((sign) => sign.index);
        return;
      }
      for (const i of this.goals[k]) {
        SignState.x[i] = x;
        SignState.y[i] = y;
      }
    });
  }
}

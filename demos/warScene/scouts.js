// scouts.js: who is near. A crowd of thousands that each look for the nearest enemy is the dearest thing a war has, so few
// look: a scout stands on each SCOUT_CELL px where soldiers of a side have the other's within reach, and the spatial workers
// name for it the enemies nearest to it (static neighborAggregates.nearest). A soldier asks the scout of its cell and takes the
// nearest to itself. README.md has the numbers of the four ways that were tried.
//
// Every soldier says where it is as it thinks (`mark`); a few times a second the director (director.js) sends the scouts where
// both sides are, so the thousands behind a front cost nobody anything, however large the armies are.

import { BODIES, MOST_BUILDINGS, MOST_VEHICLES, SCOUT_LAYER, WORLD_H, WORLD_W } from './params.js';
import { MOST_REACH } from './units.js';

const { Collider, GameObject, NeighborAggregates, SharedResource, Transform } = WEED;

export const SCOUT_CELL = 80;
export const COLUMNS = Math.ceil(WORLD_W / SCOUT_CELL);
export const ROWS = Math.ceil(WORLD_H / SCOUT_CELL);
export const CELLS = COLUMNS * ROWS;
/** Scouts a side has. */
export const SCOUTS = 2400;
/** How many enemies each names. */
export const NAMED = 16;
/** A guard looks a little farther than it shoots; and a cell's corner is this far from its middle. */
export const SIGHT_PAST_REACH = 50;
const SEES = MOST_REACH + SIGHT_PAST_REACH + SCOUT_CELL * 0.71;
/** As far, in cells. */
const REACH = Math.ceil(SEES / SCOUT_CELL);
export const MOST_STEEL = MOST_VEHICLES + MOST_BUILDINGS;
/** Rounds of the director a mark, and a scout's post, last. */
const LASTS = 3;

export class Watch extends SharedResource {
  static schema = {
    /** The scouts, blue's then red's: their entities. */
    scouts: { type: Int32Array, length: 2 * SCOUTS },
    /** One more than the scout on each cell, blue's cells then red's; 0 for none. */
    post: { type: Int32Array, length: 2 * CELLS },
    /** Set by a soldier that stands there. */
    here: { type: Uint8Array, length: 2 * CELLS },
    /** Not 0 where a vehicle or a building of the other side may be in sight. */
    steel: { type: Uint8Array, length: 2 * CELLS },
    /** Each side's vehicles and buildings, blue's then red's: how many, and which. */
    steelCount: { type: Int32Array, length: 2 },
    steelList: { type: Int32Array, length: 2 * MOST_STEEL },
  };
}

export class Scout extends GameObject {
  static components = [Collider];

  static onSpawned(i, { side = 0, number = 0 } = {}) {
    Collider.setRadius(i, 1);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, SCOUT_LAYER);
    // A body that meets nothing costs less than one that looks for whoever it touches.
    if (BODIES) Collider.setCollisionMask(i, 0);
    else Collider.isTrigger[i] = 1;
    Watch.scouts[side * SCOUTS + number] = i;
  }
}

const columnOf = (x) => Math.min(COLUMNS - 1, Math.max(0, (x / SCOUT_CELL) | 0));
const rowOf = (y) => Math.min(ROWS - 1, Math.max(0, (y / SCOUT_CELL) | 0));
export const cellOf = (x, y) => rowOf(y) * COLUMNS + columnOf(x);

/** One of `side` stands at (x, y). */
export function mark(side, x, y) {
  Watch.here[side * CELLS + cellOf(x, y)] = 1;
}

/**
 * The scout that sees round (x, y) for `side`: the row of enemies it names starts at NeighborAggregates.nearestOffset(scout).
 * -1 where there is none.
 */
export function scoutFor(side, x, y) {
  const scout = Watch.post[side * CELLS + cellOf(x, y)] - 1;
  return scout >= 0 && NeighborAggregates.nearestCount[scout] > 0 ? scout : -1;
}

/** Whether a vehicle or a building of the enemy of `side` may be in sight from (x, y). */
export const steelNear = (side, x, y) => Watch.steel[side * CELLS + cellOf(x, y)] !== 0;

/** Spawns both sides' (on the page). `Blue` and `Red` are the scouts' classes (soldier.js). */
export function postScouts(Blue, Red) {
  for (let number = 0; number < SCOUTS; number++) {
    // Till they are sent for they stand all over the map, a few to a cell of the grid.
    const x = ((number % 60) + 0.5) * (WORLD_W / 60);
    const y = (Math.floor(number / 60) + 0.5) * (WORLD_H / 40);
    Blue.spawn({ x, y, side: 0, number });
    Red.spawn({ x, y, side: 1, number });
  }
}

/** What the director keeps, on its own thread: who is where. */
export class Posting {
  constructor() {
    /** Rounds since a soldier of each side stood in a cell, counted down. */
    this.seen = new Uint8Array(2 * CELLS);
    this.wide = new Uint8Array(CELLS);
    this.near = new Uint8Array(CELLS);
    /** Of each scout: its cell, -1 for none, and the rounds it stays. */
    this.cell = new Int32Array(2 * SCOUTS).fill(-1);
    this.stays = new Uint8Array(2 * SCOUTS);
    this.free = [0, 1].map((side) => Array.from({ length: SCOUTS }, (_, k) => side * SCOUTS + SCOUTS - 1 - k));
  }

  /** A round, a few times a second. */
  tend() {
    const { here } = Watch;
    const { seen } = this;
    for (let c = 0; c < 2 * CELLS; c++) {
      if (here[c] !== 0) {
        here[c] = 0;
        seen[c] = LASTS;
      } else if (seen[c] !== 0) seen[c]--;
    }
    for (let side = 0; side < 2; side++) this.send(side);
  }

  /** `side`'s scouts to where it has somebody with the enemy near. */
  send(side) {
    const { seen, near, cell, stays } = this;
    const { post, scouts } = Watch;
    this.spread((1 - side) * CELLS);
    const from = side * CELLS;
    for (let k = side * SCOUTS; k < (side + 1) * SCOUTS; k++) {
      const at = cell[k];
      if (at < 0) continue;
      if (near[at] !== 0 && seen[from + at] !== 0) {
        stays[k] = LASTS;
        continue;
      }
      if (--stays[k] !== 0) continue;
      post[from + at] = 0;
      cell[k] = -1;
      Collider.visualRange[scouts[k]] = 0;
      this.free[side].push(k);
    }
    const free = this.free[side];
    for (let c = 0; c < CELLS && free.length > 0; c++) {
      if (near[c] === 0 || seen[from + c] === 0 || post[from + c] !== 0) continue;
      const k = free.pop();
      const i = scouts[k];
      cell[k] = c;
      stays[k] = LASTS;
      Transform.setPosition(i, ((c % COLUMNS) + 0.5) * SCOUT_CELL, (Math.floor(c / COLUMNS) + 0.5) * SCOUT_CELL);
      Collider.visualRange[i] = SEES;
      post[from + c] = i + 1;
    }
  }

  /** `near`: the cells within REACH of one that is seen, of the side whose cells start at `from`: along the rows, then the columns. */
  spread(from) {
    const { seen, wide, near } = this;
    for (let r = 0; r < ROWS; r++) {
      let left = 0;
      const row = r * COLUMNS;
      for (let c = -REACH; c < COLUMNS; c++) {
        if (c + REACH < COLUMNS && seen[from + row + c + REACH] !== 0) left = 2 * REACH + 1;
        if (c >= 0) wide[row + c] = left > 0 ? 1 : 0;
        if (left > 0) left--;
      }
    }
    for (let c = 0; c < COLUMNS; c++) {
      let left = 0;
      for (let r = -REACH; r < ROWS; r++) {
        if (r + REACH < ROWS && wide[(r + REACH) * COLUMNS + c] !== 0) left = 2 * REACH + 1;
        if (r >= 0) near[r * COLUMNS + c] = left > 0 ? 1 : 0;
        if (left > 0) left--;
      }
    }
  }

  /** Marks where a vehicle or a building at (x, y) of `side` may be seen from, `reach` px round it. */
  static show(side, x, y, reach) {
    const from = (1 - side) * CELLS;
    const c1 = columnOf(x + reach);
    const r1 = rowOf(y + reach);
    for (let r = rowOf(y - reach); r <= r1; r++) for (let c = columnOf(x - reach); c <= c1; c++) Watch.steel[from + r * COLUMNS + c] = LASTS;
  }

  static fade() {
    const { steel } = Watch;
    for (let c = 0; c < 2 * CELLS; c++) if (steel[c] !== 0) steel[c]--;
  }
}
/** How far from its middle a vehicle or a building may be fought from by a soldier, px. */
export const SHOWS = MOST_REACH + SIGHT_PAST_REACH + 130;

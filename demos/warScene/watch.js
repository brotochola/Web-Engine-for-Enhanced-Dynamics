// watch.js: who is where, on a coarse map. Every soldier, tank and tower says where it is as it thinks (`mark`); a few times a
// second the director (director.js) gathers that for the fog (fog.js), and says from where a vehicle or a building may be in
// sight, so that a soldier with none near does not look for them.
//
// Who the nearest enemy soldiers are is not here: the engine names them to each soldier (soldier.js, neighborAggregates).

import { MOST_BUILDINGS, MOST_VEHICLES, WORLD_H, WORLD_W } from './params.js';
import { MOST_REACH } from './units.js';

const { SharedResource } = WEED;

export const WATCH_CELL = 80;
export const COLUMNS = Math.ceil(WORLD_W / WATCH_CELL);
export const ROWS = Math.ceil(WORLD_H / WATCH_CELL);
export const CELLS = COLUMNS * ROWS;
/** A guard looks a little farther than it shoots. */
export const SIGHT_PAST_REACH = 50;
export const MOST_STEEL = MOST_VEHICLES + MOST_BUILDINGS;
/** How far from its middle a vehicle or a building may be fought from by a soldier, px. */
export const SHOWS = MOST_REACH + SIGHT_PAST_REACH + 130;
/** Rounds of the director a mark lasts. */
const LASTS = 3;

export class Watch extends SharedResource {
  /** Each page works out its own. */
  static networkSync = false;

  static schema = {
    /** Set by whoever stands there, blue's cells then red's. */
    here: { type: Uint8Array, length: 2 * CELLS },
    /** Not 0 where a vehicle or a building of the other side may be in sight. */
    steel: { type: Uint8Array, length: 2 * CELLS },
    /** Each side's vehicles and buildings, blue's then red's: how many, and which. */
    steelCount: { type: Int32Array, length: 2 },
    steelList: { type: Int32Array, length: 2 * MOST_STEEL },
  };
}

const columnOf = (x) => Math.min(COLUMNS - 1, Math.max(0, (x / WATCH_CELL) | 0));
const rowOf = (y) => Math.min(ROWS - 1, Math.max(0, (y / WATCH_CELL) | 0));
export const cellOf = (x, y) => rowOf(y) * COLUMNS + columnOf(x);

/** One of `side` stands at (x, y). */
export function mark(side, x, y) {
  Watch.here[side * CELLS + cellOf(x, y)] = 1;
}

/** Whether a vehicle or a building of the enemy of `side` may be in sight from (x, y). */
export const steelNear = (side, x, y) => Watch.steel[side * CELLS + cellOf(x, y)] !== 0;

/** The director's, a few times a second: the marks since the last round. `seen`: rounds since somebody stood in each cell, counted down. */
export function gather(seen) {
  const { here, steel } = Watch;
  for (let c = 0; c < 2 * CELLS; c++) {
    if (here[c] !== 0) {
      here[c] = 0;
      seen[c] = LASTS;
    } else if (seen[c] !== 0) seen[c]--;
    if (steel[c] !== 0) steel[c]--;
  }
}

/** Marks where a vehicle or a building at (x, y) of `side` may be seen from. */
export function showSteel(side, x, y) {
  const from = (1 - side) * CELLS;
  const c1 = columnOf(x + SHOWS);
  const r1 = rowOf(y + SHOWS);
  for (let r = rowOf(y - SHOWS); r <= r1; r++) for (let c = columnOf(x - SHOWS); c <= c1; c++) Watch.steel[from + r * COLUMNS + c] = LASTS;
}

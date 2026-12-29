// maze.js: ?maze=1: the field of a battle full of walls: halls, corners and dead ends, the same ones each time. To measure what
// a crowd costs, and how it walks, where there is something to go round everywhere (bench.js, tools/compare.mjs).

import { CELL, WORLD_H, WORLD_W } from './params.js';

/** Cells of floor from one wall to the next: a tank goes through three. */
const HALL = 4;
const PITCH = HALL + 1;
/** From one room's middle to the next one's, px. */
export const ROOM = PITCH * CELL;
/** Cells from the world's edge to the maze's outer wall: nobody goes nearer than this (soldier.js, `step`). */
const LEFT = 2;
const TOP = 3;
/** The share of the walls taken away once every room can be reached: with none there is one way to each place, and it jams. */
const LOOPS = 0.15;

const COLUMNS = Math.ceil(WORLD_W / CELL);
const ROWS = Math.ceil(WORLD_H / CELL);
export const ROOMS_X = Math.floor((COLUMNS - 2 * LEFT - 1) / PITCH);
export const ROOMS_Y = Math.floor((ROWS - 2 * TOP - 1) / PITCH);

/** The middle of the room (x, y) is in, or of the nearest one, px. */
export function roomAt(x, y) {
  const at = (v, first, rooms) => {
    const room = Math.max(0, Math.min(rooms - 1, Math.floor((v / CELL - first - 0.5) / PITCH)));
    return (first + 1 + room * PITCH + HALL / 2) * CELL;
  };
  return { x: at(x, LEFT, ROOMS_X), y: at(y, TOP, ROOMS_Y) };
}

/**
 * The cells of the navigation that are wall: [{ cell, x, y }]. `random`: numbers from 0 to 1. Pure: no engine, so the tests can
 * look at it.
 */
export function mazeWalls(random) {
  const rooms = ROOMS_X * ROOMS_Y;
  // Whether there is a wall to the right of each room, and under it.
  const right = new Uint8Array(rooms).fill(1);
  const under = new Uint8Array(rooms).fill(1);
  const open = (from, to) => {
    const first = Math.min(from, to);
    if (Math.abs(from - to) === 1) right[first] = 0;
    else under[first] = 0;
  };
  // From room to room that nobody was in, and back where there is none left: long halls that turn.
  const seen = new Uint8Array(rooms);
  const way = [Math.floor(random() * rooms)];
  seen[way[0]] = 1;
  while (way.length > 0) {
    const room = way[way.length - 1];
    const c = room % ROOMS_X;
    const r = Math.floor(room / ROOMS_X);
    const next = [];
    if (c > 0) next.push(room - 1);
    if (c < ROOMS_X - 1) next.push(room + 1);
    if (r > 0) next.push(room - ROOMS_X);
    if (r < ROOMS_Y - 1) next.push(room + ROOMS_X);
    const fresh = next.filter((n) => seen[n] === 0);
    if (fresh.length === 0) {
      way.pop();
      continue;
    }
    const to = fresh[Math.floor(random() * fresh.length)];
    open(room, to);
    seen[to] = 1;
    way.push(to);
  }
  for (let room = 0; room < rooms; room++) {
    if (right[room] === 1 && random() < LOOPS) right[room] = 0;
    if (under[room] === 1 && random() < LOOPS) under[room] = 0;
  }

  const solid = new Uint8Array(COLUMNS * ROWS);
  /** A wall as long as a room, and the posts at its two ends: across from (c, r), or down from it. */
  const line = (c, r, across) => {
    for (let k = 0; k <= PITCH; k++) solid[(r + (across ? 0 : k)) * COLUMNS + c + (across ? k : 0)] = 1;
  };
  for (let r = 0; r < ROOMS_Y; r++) {
    for (let c = 0; c < ROOMS_X; c++) {
      const left = LEFT + c * PITCH;
      const top = TOP + r * PITCH;
      if (c === 0) line(left, top, false);
      if (r === 0) line(left, top, true);
      if (c === ROOMS_X - 1 || right[r * ROOMS_X + c] === 1) line(left + PITCH, top, false);
      if (r === ROOMS_Y - 1 || under[r * ROOMS_X + c] === 1) line(left, top + PITCH, true);
    }
  }
  const walls = [];
  solid.forEach((is, cell) => {
    if (is === 1) walls.push({ cell, x: ((cell % COLUMNS) + 0.5) * CELL, y: (Math.floor(cell / COLUMNS) + 0.5) * CELL });
  });
  return walls;
}

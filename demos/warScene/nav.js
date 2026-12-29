// nav.js: the way there. The engine's flow fields (NavGrid): one field an order, shared by everyone it was given to, worked
// out on the misc worker; near the end, or with nothing in between, straight. Whatever is just ahead, one goes round.

import { CELL, WORLD_H, WORLD_W } from './params.js';
import { Unit } from './unit.js';

const { NavGrid, SharedResource } = WEED;

export const COLUMNS = Math.ceil(WORLD_W / CELL);
export const ROWS = Math.ceil(WORLD_H / CELL);
/**
 * The gates (walls.js), by cell: one more than the side whose gate stands there, 0 for none; its piece; and whether somebody of
 * its own is near. The navigation has one floor for both sides, and a gate is floor to it: who may not tread there stops at it.
 */
export class Gates extends SharedResource {
  /** Each page has it from the gates themselves. */
  static networkSync = false;

  static schema = {
    of: { type: Uint8Array, length: COLUMNS * ROWS },
    entity: { type: Int32Array, length: COLUMNS * ROWS },
    near: { type: Uint8Array, length: COLUMNS * ROWS },
  };
}
/** Nearer than this one looks whether it can go straight: an army keeps its ranks over open ground. */
const STRAIGHT = 1200;

let walk = null;
const grid = () => (walk ??= NavGrid.getWalkabilityArray());
/** A scene that loads again has another grid. */
export function forgetGrid() {
  walk = null;
}

export function isFree(x, y) {
  const cells = grid();
  if (!cells) return true;
  const c = (x / CELL) | 0;
  const r = (y / CELL) | 0;
  return c >= 0 && r >= 0 && c < COLUMNS && r < ROWS && cells[r * COLUMNS + c] !== 0;
}

/** The piece of the other side's gate at (x, y) for one of `side`, -1 for none. */
export function gateAt(side, x, y) {
  const cell = ((y / CELL) | 0) * COLUMNS + ((x / CELL) | 0);
  const of = Gates.of[cell];
  return of === undefined || of === 0 || of === side + 1 ? -1 : Gates.entity[cell];
}
/** Whether one of `side` may tread at (x, y). */
export const treads = (side, x, y) => isFree(x, y) && gateAt(side, x, y) < 0;

/** Whether nothing stands between the two points. */
export function isClear(x0, y0, x1, y1) {
  const cells = grid();
  if (!cells) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.ceil(Math.sqrt(dx * dx + dy * dy) / 24);
  if (steps < 2) return true;
  const sx = dx / steps / CELL;
  const sy = dy / steps / CELL;
  let c = x0 / CELL;
  let r = y0 / CELL;
  for (let k = 1; k < steps; k++) {
    c += sx;
    r += sy;
    if (cells[(r | 0) * COLUMNS + (c | 0)] === 0) return false;
  }
  return true;
}

/** Thoughts one keeps to the field after its goal came in sight: at each trunk it passes it would change its mind. */
const KEEPS = 4;
/**
 * How far ahead one looks where it treads, px, and by a field, which knows its next cells free; the turns it tries when
 * something is there; how long it goes round by one side.
 */
const FEELS = 44;
const FEELS_BY_FIELD = 22;
const TURNS = [0.45, 0.9, 1.35, 1.8, 2.3];
const MINDS = 5;

/** Whether the next steps from (x, y) towards (dx, dy), a unit vector, are free, for one `wide` px to each side. */
function opens(x, y, dx, dy, wide, far = FEELS) {
  for (let r = 14; r <= far + wide; r += 14) if (!isFree(x + dx * r, y + dy * r)) return false;
  if (wide === 0) return true;
  const r = far * 0.6 + wide;
  return isFree(x + dx * r - dy * wide, y + dy * r + dx * wide) && isFree(x + dx * r + dy * wide, y + dy * r - dx * wide);
}

const _flow = { x: 0, y: 0 };
const _out = [0, 0];
/**
 * The way at once for unit `i` from (x, y) to (toX, toY), a unit vector into out[0], out[1]. Returns how far it is. By the field
 * of (viaX, viaY) when the goal is far or hidden, until it is past that place; and round what is just ahead, always by the
 * side it began with. `wide`: what it keeps free to each side, px.
 */
export function wayTo(i, x, y, toX, toY, viaX, viaY, out, wide = 0) {
  let dx = toX - x;
  let dy = toY - y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= d;
  dy /= d;
  const { onField, round, lost } = Unit;
  if (d <= STRAIGHT && (d < 26 || isClear(x, y, toX, toY))) {
    if (onField[i] > 0) onField[i]--;
    lost[i] = 0;
  } else onField[i] = KEEPS;
  let feels = FEELS;
  if (onField[i] > 0) {
    // The field leads to the order's place, not to each one's: whoever is there, or nearer to its own than that, finds the rest.
    const ox = toX - viaX;
    const oy = toY - viaY;
    const off = Math.sqrt(ox * ox + oy * oy);
    const vx = viaX - x;
    const vy = viaY - y;
    if (d > off * (off < 300 ? 1.3 : 1) && vx * vx + vy * vy > 50 * 50) {
      NavGrid.requestVector(x, y, viaX, viaY, _flow);
      const f = Math.sqrt(_flow.x * _flow.x + _flow.y * _flow.y);
      // No field yet: straight on.
      if (f > 0.05) {
        dx = _flow.x / f;
        dy = _flow.y / f;
        feels = FEELS_BY_FIELD;
        lost[i] = 0;
      } else if (lost[i] < 250) lost[i]++;
    }
  }
  out[0] = dx;
  out[1] = dy;
  if (d < 26) return d;
  if (!isFree(x, y)) {
    // It stands in something: out of it first.
    if (freeNear(x, y, _out, 5)) {
      const ox = _out[0] - x;
      const oy = _out[1] - y;
      const o = Math.sqrt(ox * ox + oy * oy) || 1;
      out[0] = ox / o;
      out[1] = oy / o;
    }
    return d;
  }
  if (opens(x, y, dx, dy, wide, feels)) {
    round[i] -= Math.sign(round[i]);
    return d;
  }
  const first = round[i] !== 0 ? Math.sign(round[i]) : dx * (toY - y) - dy * (toX - x) >= 0 ? 1 : -1;
  for (const turn of TURNS) {
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? first : -first;
      // Round by the other side only if this one asks for a much greater turn.
      if (k === 1 && round[i] !== 0 && turn < 1.8) continue;
      const wx = dx * c - dy * s * side;
      const wy = dy * c + dx * s * side;
      if (!opens(x, y, wx, wy, wide)) continue;
      out[0] = wx;
      out[1] = wy;
      round[i] = side * MINDS;
      return d;
    }
  }
  return d;
}

const COARSE = [256, 128];
const middle = (v, cell) => Math.floor(v / cell) * cell + cell / 2;
/**
 * The place whose field leads near (x, y), into out[0], out[1]: the middle of the largest square it is in that has nothing
 * between. Whoever goes near there shares it: the navigation holds a few dozen fields, and with one for each target it would
 * throw away those that armies are walking by.
 */
export function viaNear(x, y, out) {
  for (const cell of COARSE) {
    if (freeNear(Math.min(WORLD_W - 40, middle(x, cell)), Math.min(WORLD_H - 40, middle(y, cell)), out, 2) && isClear(out[0], out[1], x, y)) return;
  }
  freeNear(x, y, out, 5);
}

/** The free place nearest to (x, y), into out[0], out[1]. */
export function freeNear(x, y, out, rings = 14) {
  out[0] = x;
  out[1] = y;
  if (isFree(x, y)) return true;
  for (let ring = 1; ring <= rings; ring++) {
    for (let k = 0; k < ring * 8; k++) {
      const angle = (k / (ring * 8)) * Math.PI * 2;
      const px = x + Math.cos(angle) * ring * CELL * 0.8;
      const py = y + Math.sin(angle) * ring * CELL * 0.8;
      if (!isFree(px, py)) continue;
      out[0] = px;
      out[1] = py;
      return true;
    }
  }
  return false;
}

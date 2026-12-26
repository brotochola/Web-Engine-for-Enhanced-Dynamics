// nav.js: the way there. The engine's flow fields (NavGrid): one field an order, shared by everyone it was given to, worked
// out on the misc worker; near the end, or with nothing in between, straight.

import { CELL, WORLD_H, WORLD_W } from './params.js';

const { NavGrid } = WEED;

export const COLUMNS = Math.ceil(WORLD_W / CELL);
export const ROWS = Math.ceil(WORLD_H / CELL);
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

/** Whether nothing stands between the two points. */
export function isClear(x0, y0, x1, y1) {
  const cells = grid();
  if (!cells) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.ceil(Math.sqrt(dx * dx + dy * dy) / 30);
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

const _flow = { x: 0, y: 0 };
/** The way at once from (x, y) to (toX, toY), a unit vector into out[0], out[1]; by the field of (viaX, viaY) when it is far or hidden. */
export function wayTo(x, y, toX, toY, viaX, viaY, out) {
  let dx = toX - x;
  let dy = toY - y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  if (d > 40 && (d > STRAIGHT || !isClear(x, y, toX, toY))) {
    NavGrid.requestVector(x, y, viaX, viaY, _flow);
    const f = Math.sqrt(_flow.x * _flow.x + _flow.y * _flow.y);
    // No field yet, or its very cell: straight on.
    if (f > 0.05) {
      out[0] = _flow.x / f;
      out[1] = _flow.y / f;
      return d;
    }
  }
  dx /= d;
  dy /= d;
  out[0] = dx;
  out[1] = dy;
  return d;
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

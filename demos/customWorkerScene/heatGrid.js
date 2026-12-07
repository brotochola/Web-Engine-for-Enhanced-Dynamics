import WEED from '/src/index.js';

const { SharedResource } = WEED;

// The world, in px, and its heat: a coarse grid of cells from 0 (cold) to 1 (hot). One writer, HeatWorker; every Dot
// reads it. A SharedResource is one block of shared memory: the worker's writes are there for the logic workers at
// once, with no message.
export const WORLD_W = 1920;
export const WORLD_H = 1080;
export const HEAT_COLS = 32;
export const HEAT_ROWS = 18;

export class HeatGrid extends SharedResource {
  static schema = {
    heat: { type: Float32Array, length: HEAT_COLS * HEAT_ROWS },
  };
}

/** The cell a world position falls in, clamped to the grid. */
export function heatCellAt(x, y) {
  const col = Math.min(HEAT_COLS - 1, Math.max(0, Math.floor((x / WORLD_W) * HEAT_COLS)));
  const row = Math.min(HEAT_ROWS - 1, Math.max(0, Math.floor((y / WORLD_H) * HEAT_ROWS)));
  return row * HEAT_COLS + col;
}

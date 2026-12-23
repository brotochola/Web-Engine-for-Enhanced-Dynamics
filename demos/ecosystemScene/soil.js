// soil.js: what the plants take from the land. The land is cut in plots, and a plot holds one plant: only that plant writes
// its plot's numbers, so no two workers do. A bare plot rests and comes back, and nobody goes over the plots for that: each
// keeps when it was left, and what it got back since is counted when the next seed falls on it.

import { CELL, FERTILE, Land, WORLD } from './land.js';
import { LAND_SIDE } from './params.js';
import { SOIL_RULES } from './rules.js';

const { SharedResource } = WEED;

/** Cells a side of a plot, and px. */
const PLOT_CELLS = 2;
export const PLOT = CELL * PLOT_CELLS;
export const PLOT_SIDE = LAND_SIDE / PLOT_CELLS;

const RENEWS_IN = SOIL_RULES.renewsIn;
/** `spent` is kept in 16 bits. */
const WHOLE = 65535;

export class Soil extends SharedResource {
  static schema = {
    who: { type: Int32Array, length: PLOT_SIDE * PLOT_SIDE, mailbox: true }, // the plant that stands there + 2; 1: one is about to; 0: none
    spent: { type: Uint16Array, length: PLOT_SIDE * PLOT_SIDE }, // of what it can give, 0 to WHOLE
    seen: { type: Uint16Array, length: PLOT_SIDE * PLOT_SIDE }, // the second it was worked out, the clock's low 16 bits
  };
}

/** The plot a place is in, or -1 outside the world. */
export function plotAt(x, y) {
  if (!(x >= 0 && y >= 0 && x < WORLD && y < WORLD)) return -1;
  return ((y / PLOT) | 0) * PLOT_SIDE + ((x / PLOT) | 0);
}

/** 0 to 1: what the land of a plot gives when nothing was taken from it. */
export function richness(plot) {
  const c = (plot % PLOT_SIDE) * PLOT_CELLS;
  const r = ((plot / PLOT_SIDE) | 0) * PLOT_CELLS;
  return Land.cells[(r * LAND_SIDE + c) * 4 + FERTILE] / 255;
}

/** Takes the plot for one plant, as of `second`: false when another has it. Any worker may ask. */
export function takePlot(plot, second) {
  if (Soil.who.compareExchange(0, 1, plot) !== 0) return false;
  setSpent(plot, rested(plot, second), second);
  return true;
}

/** Plant i stands on the plot it took. */
export function standOn(plot, i) {
  Soil.who.store(i + 2, plot);
}

/** The plant on a plot, or -1. */
export function plantOn(plot) {
  return Soil.who.load(plot) - 2 >= 0 ? Soil.who.load(plot) - 2 : -1;
}

export function leavePlot(plot) {
  Soil.who.store(0, plot);
}

/** 0 to 1: how much of the plot is spent at `second`. It comes back only while nothing stands on it. */
export function spentAt(plot, second) {
  return Soil.who.load(plot) !== 0 ? Soil.spent[plot] / WHOLE : rested(plot, second);
}

/** What is left spent of a plot that nobody used since it was last worked out. */
function rested(plot, second) {
  const since = (second - Soil.seen[plot]) & 0xffff;
  const back = (since / RENEWS_IN) * (0.25 + 0.75 * richness(plot));
  const left = Soil.spent[plot] / WHOLE - back;
  return left > 0 ? left : 0;
}

/** Gives a bare plot some of itself back. Two that do it at the same instant may count as one. */
export function feed(plot, share, second) {
  if (Soil.who.load(plot) === 0) setSpent(plot, rested(plot, second) - share, second);
}

/** Writes how much of it is spent, 0 to 1, as of `second`. Only the plant that holds the plot does (feed, on a bare one). */
export function setSpent(plot, share, second) {
  Soil.spent[plot] = Math.round((share < 0 ? 0 : share > 1 ? 1 : share) * WHOLE);
  Soil.seen[plot] = second & 0xffff;
}

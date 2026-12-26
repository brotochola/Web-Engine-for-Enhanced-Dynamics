// weather.js: what the sky does. The weather of each day comes from its number and the valley's, so it is known beforehand by
// who asks (the panel tells of tomorrow's), and a farm that is opened again has the same.

import { SEASON_DAYS, seasonOf } from './clock.js';
import { SEED } from './params.js';

const { SharedResource } = WEED;

export class Weather extends SharedResource {
  static schema = {
    falls: { type: Float32Array, length: 1 }, // 0 to 1: how much it rains now
    flash: { type: Float32Array, length: 1 }, // 0 to 1: of a lightning
  };
}

/** How many of ten days it rains in each season, and how many of those there is a storm. */
const RAINS = [0.36, 0.24, 0.36, 0.3];
const STORMS = [0.15, 0.5, 0.2, 0];

/** 0 to 1, always the same for a day and a question. */
export function chance(day, question) {
  let h = Math.imul(day + 1, 0x9e3779b1) ^ Math.imul(SEED + 7, 0x85ebca6b) ^ Math.imul(question + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** { rains, storm, from, to, much }: hours of that day, from 0. It never rains on the first two, and always on the third. */
export function weatherOf(day) {
  const season = seasonOf(day);
  const rains = day < 2 ? false : day === 2 || chance(day, 0) < RAINS[season];
  const from = 4 + chance(day, 2) * 10;
  return { rains, storm: rains && day > SEASON_DAYS && chance(day, 1) < STORMS[season], from, to: from + 5 + chance(day, 3) * 9, much: 0.55 + 0.45 * chance(day, 4) };
}

/** 0 to 1: how much it rains at that hour of that day. */
export function rainAt(day, hour) {
  const { rains, from, to, much } = weatherOf(day);
  if (!rains) return 0;
  return much * Math.min(1, Math.max(0, (hour - from) * 1.5)) * Math.min(1, Math.max(0, (to - hour) * 1.5));
}

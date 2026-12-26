// options.js: what a world can start from, each with its limits: the start menu (startMenu.js) shows them all, and the page's URL
// gives them by their `key`. What the workers have to know of them is in Start; what the land and the soil are like, they
// read in the land and the soil.

import { FAUNA } from './fauna.js';
import { FLORA } from './herbarium.js';
import { AREA, LAND_SIDE, PLANTS, SEED, numberParam } from './params.js';

const { SharedResource } = WEED;

export class Start extends SharedResource {
  static schema = {
    plants: { type: Int32Array, length: FLORA.length },
    animals: { type: Int32Array, length: FAUNA.length },
    variety: { type: Float32Array, length: 1 }, // how different the first of a species are, of what is normal
    growth: { type: Float32Array, length: 1 }, // the sugar that the leaves make, of what they would
    spread: { type: Uint8Array, length: 1 }, // 1: the animals start all over the land, and not round one place
    cost: { type: Float32Array, length: 1 }, // what living costs the animals, of what it would
    visitors: { type: Float32Array, length: 1 }, // the years after which a species that is gone comes again; 0, never
    thirst: { type: Float32Array, length: 1 }, // 1: the animals have to drink; 0, as in a land with no fresh water, not
    settled: { type: Float32Array, length: 1 }, // 0 to 1: how much of the land the Settler has gone over
    due: { type: Float64Array, length: FAUNA.length + FLORA.length }, // the year a species that is gone comes again (newcomers.js); 0, it is here
  };
}

const percent = (v) => `${Math.round(v * 100)} %`;
const more = (v, unit = '') => (Math.abs(v) < 1e-6 ? 'normal' : `${v > 0 ? '+' : '−'}${Math.abs(v)}${unit}`);
const time = (v) => (v < 60 ? `${v} s` : `${+(v / 60).toFixed(1)} min`);
/** A name as it goes in the URL. */
export const keyOf = ({ many }) => many.toLowerCase().replaceAll(' ', '-');

const allShares = FLORA.reduce((sum, { share }) => sum + share, 0);
/** In round numbers. */
const round = (n) => (n < 100 ? Math.round(n) : Math.round(n / 10) * 10);

/**
 * `at`: what it is if nobody says; `power`: how much finer the slider is where there is little; `say`: its value in words. Those
 * with `many` are how many there are of a species. `redo`: what has to be made again when it changes.
 */
export const GROUPS = [
  {
    name: 'Land', open: true, options: [
      { key: 'water', name: 'Sea level', least: -0.3, most: 0.3, step: 0.01, at: 0, say: (v) => more(Math.round(v * 100)), redo: 'land' },
      { key: 'continents', name: 'Continents', least: 0.3, most: 2.5, step: 0.05, at: 1, say: percent, redo: 'land' },
      { key: 'heights', name: 'Mountains', least: 0, most: 2.5, step: 0.05, at: 1, say: percent, redo: 'land' },
      { key: 'rivers', name: 'Rivers', least: 0, most: 3, step: 0.05, at: 1, say: (v) => (v === 0 ? 'none' : percent(v)), redo: 'land' },
      { key: 'warmth', name: 'Warmth', least: -0.4, most: 0.4, step: 0.02, at: 0, say: (v) => more(Math.round(v * 45), '°'), redo: 'land' },
      { key: 'rain', name: 'Rain', least: -0.4, most: 0.4, step: 0.02, at: 0, say: (v) => more(Math.round(v * 200), ' %'), redo: 'land' },
    ],
  },
  {
    name: 'Soil', options: [
      { key: 'nitrogen', name: 'Nitrogen', least: 0, most: 3, step: 0.05, at: 1, say: percent, redo: 'soil' },
      { key: 'phosphorus', name: 'Phosphorus', least: 0, most: 3, step: 0.05, at: 1, say: percent, redo: 'soil' },
      { key: 'potassium', name: 'Potassium', least: 0, most: 3, step: 0.05, at: 1, say: percent, redo: 'soil' },
      { key: 'organic', name: 'Organic matter', least: 0, most: 4, step: 0.05, at: 1, say: percent, redo: 'soil' },
      { key: 'ph', name: 'pH', least: -1.5, most: 1.5, step: 0.1, at: 0, say: (v) => more(+v.toFixed(1)), redo: 'soil' },
    ],
  },
  {
    name: 'Animals', open: true,
    options: FAUNA.map((card) => ({ key: keyOf(card), name: card.many, many: 'animals', least: 0, most: 20_000, step: 1, at: card.starts.many, power: 3.2 })),
  },
  {
    name: 'Plants',
    options: FLORA.map((card) => ({ key: keyOf(card), name: card.many, many: 'plants', least: 0, most: Math.min(400_000, Math.round(60_000 * Math.max(1, AREA))), step: 1, at: round((PLANTS * card.share) / allShares), power: 2.6 })),
  },
  {
    name: 'Time and genes', options: [
      { key: 'year', name: 'A year lasts', least: 20, most: 300, step: 5, at: 60, say: time },
      { key: 'begins', name: 'It begins in', least: 0, most: 3, step: 1, at: 0, say: (v) => ['spring', 'summer', 'autumn', 'winter'][v] },
      { key: 'seasons', name: 'Seasons', least: 0, most: 1, step: 0.05, at: 0.6, say: percent },
      { key: 'mutation', name: 'Mutation', least: 0, most: 1, step: 0.05, at: 0.2, say: percent },
      { key: 'variety', name: 'Starting variety', least: 0, most: 3, step: 0.1, at: 1, say: (v) => (v === 0 ? 'all alike' : percent(v)) },
    ],
  },
  {
    name: 'Rules', options: [
      { key: 'spread', name: 'Animals start', least: 0, most: 1, step: 1, at: 0, say: (v) => (v === 0 ? 'round the pin' : 'all over') },
      { key: 'growth', name: 'Plants grow', least: 0.4, most: 2.5, step: 0.05, at: 1, say: percent },
      { key: 'visitors', name: 'The lost return', least: 0, most: 30, step: 1, at: 4, say: (v) => (v === 0 ? 'never' : `in ${v} years`) },
      { key: 'cost', name: 'Living costs', least: 0.3, most: 2.5, step: 0.05, at: 1, say: percent },
    ],
  },
];
export const OPTIONS = GROUPS.flatMap(({ options }) => options);

/** The sizes of land there are, in cells a side: another one takes another start of the engine, for all its memory hangs on it. */
export const SIZES = [['Small', 512], ['Medium', 768], ['Large', 1024], ['Huge', 1536], ['Giant', 2048], ['Immense', 3072], ['A planet', 4096], ['The limit', 8192]];

/** What the menu opens with: the URL's, or the usual. */
export function fromUrl() {
  const world = { seed: SEED };
  for (const { key, at, least, most } of OPTIONS) world[key] = numberParam(key, at, least, most);
  return world;
}

/** The place in the URL where life begins, or null. */
export function homeFromUrl() {
  const at = WEED.params?.get('from')?.split(',').map(Number) ?? [];
  return at.length === 2 && at.every(Number.isFinite) ? at : null;
}

const animals = (many) => Object.fromEntries(FAUNA.map((card) => [keyOf(card), many]));
const plants = (many) => Object.fromEntries(FLORA.map((card) => [keyOf(card), many]));
const HUNTERS = Object.fromEntries(FAUNA.filter(({ hunts }) => hunts).map((card) => [keyOf(card), 0]));

/** Worlds to start from: what each changes of the usual one. `any`: something of everything, by chance. */
export const PRESETS = [
  { name: 'Usual', set: {} },
  { name: 'Paradise', set: { warmth: 0.06, rain: 0.12, nitrogen: 1.8, phosphorus: 1.8, potassium: 1.8, organic: 2, seasons: 0.2, growth: 1.3 } },
  { name: 'Ice age', set: { warmth: -0.24, seasons: 0.8, heights: 1.3 } },
  { name: 'Drought', set: { rain: -0.26, rivers: 0.6, warmth: 0.1, organic: 0.4, nitrogen: 0.7 } },
  { name: 'Islands', set: { continents: 0.45, water: 0.06, heights: 0.7 } },
  { name: 'No hunters', set: HUNTERS },
  { name: 'Two of each', set: { ...animals(2), mutation: 0.4 } },
  { name: 'Only plants', set: animals(0) },
  {
    // Spent ground, one tree, some weeds and a handful of animals: whether it comes to anything.
    name: 'One tree', set: {
      ...plants(0), ...animals(0), 'apple-trees': 1, grass: 60, clover: 40, thistles: 20, rabbits: 6, thrushes: 4,
      nitrogen: 0.15, phosphorus: 0.2, potassium: 0.2, organic: 0.05, visitors: 0,
    },
  },
  { name: 'Surprise', any: true },
];

/** The world a preset makes, on that seed. */
export function worldOf({ set, any = false }, seed, random) {
  const world = { seed };
  for (const option of OPTIONS) {
    const { key, at, least, most, many } = option;
    if (!any) world[key] = set[key] ?? at;
    // Near the usual oftener than far from it; and of the living, now and then none at all.
    else if (many !== undefined) world[key] = random() < 0.15 ? 0 : Math.min(most, round(at * 6 ** (random() * 2 - 1)));
    else {
      const swing = (random() + random() - 1) * 0.9;
      world[key] = snap(option, at + swing * (swing < 0 ? at - least : most - at));
    }
  }
  return world;
}

/** The value of an option nearest to v that it can have. */
export function snap({ least, most, step }, v) {
  return Math.min(most, Math.max(least, +(least + Math.round((v - least) / step) * step).toFixed(4)));
}

/** The page's URL, for that world: only what is not as usual. */
export function urlOf(world, home, side = LAND_SIDE) {
  const url = new URL(location.href);
  const put = (key, value, usual) => (value === usual ? url.searchParams.delete(key) : url.searchParams.set(key, value));
  put('seed', world.seed, 7);
  put('land', side, 1024);
  // How many there are of the plants goes with the land's size: on another one, those nobody chose start from its own.
  for (const { key, at } of OPTIONS) put(key, world[key], at);
  put('from', home === null || side !== LAND_SIDE ? null : home.map(Math.round).join(), null);
  return url.href;
}

/** Tells the workers how many there are of each, and their rules. */
export function writeStart(world) {
  FLORA.forEach((card, k) => { Start.plants[k] = world[keyOf(card)]; });
  FAUNA.forEach((card, k) => { Start.animals[k] = world[keyOf(card)]; });
  for (const key of ['variety', 'growth', 'cost', 'spread', 'visitors']) Start[key][0] = world[key];
}

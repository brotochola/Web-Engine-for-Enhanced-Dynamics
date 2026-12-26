// soil.js: the land cut in plots, one plant to each. What a plot holds is nutrients.js; besides, one seed may lie in it, asleep
// until nothing stands there and the weather is right for it.
//
// Only what stands on a plot writes its numbers, or, on a bare one, the Rain that goes over it (plant.js). Who eats, dies or
// leaves its dung there adds to its organic matter from any worker: two at the same instant may count as one.

import { CELL, FERTILE, FRESH, HEIGHT, Land, ROCK as BARE, SEA, WARM, WET, WORLD } from './land.js';
import { PLANT_GENES } from './genes.js';
import { K, N, NUMBERS, OLD_K, OLD_N, OLD_P, P, PH, ROCK, litter, rot } from './nutrients.js';
import { LAND_SIDE, SEED } from './params.js';
import { FLORA } from './herbarium.js';

const { SharedResource, Noise2D } = WEED;

/** Cells a side of a plot, and px. */
const PLOT_CELLS = 2;
export const PLOT = CELL * PLOT_CELLS;
export const PLOT_SIDE = LAND_SIDE / PLOT_CELLS;
export const PLOTS = PLOT_SIDE * PLOT_SIDE;

export class Soil extends SharedResource {
  static schema = {
    who: { type: Int32Array, length: PLOTS, mailbox: true }, // the plant that stands there + 2; 1: one is about to; 0: none
    ground: { type: Float32Array, length: PLOTS * NUMBERS }, // nutrients.js
    shade: { type: Uint8Array, length: PLOTS }, // that the trees round it cast on it, 0 to 255
    // The seed that lies in it:
    seed: { type: Uint8Array, length: PLOTS }, // its species in FLORA, plus 1; 0: none
    seedYears: { type: Float32Array, length: PLOTS }, // it can still wait
    seedGenes: { type: Uint8Array, length: PLOTS * PLANT_GENES },
    seedLine: { type: Uint16Array, length: PLOTS }, // its generation
    toWater: { type: Uint8Array, length: PLOTS }, // the way to the nearest fresh water, over land: 1 to 8 of ROUND; 9, here; 0, none
    waterFar: { type: Uint8Array, length: PLOTS }, // and how many plots off it is, to 255
    was: { type: Uint8Array, length: PLOTS }, // the species that stood there last, plus 1
    look: { type: Uint8Array, length: PLOTS * 4 }, // what the ground's shader reads (groundView.js)
  };
}

/** The plot a place is in, or -1 outside the world. */
export function plotAt(x, y) {
  if (!(x >= 0 && y >= 0 && x < WORLD && y < WORLD)) return -1;
  return ((y / PLOT) | 0) * PLOT_SIDE + ((x / PLOT) | 0);
}

/** Where a plant stands in a plot: the same place always, a little off its middle, so that nothing is in rows. */
const off = (plot, k) => (((Math.imul(plot + 1, k) >>> 8) & 255) / 255 - 0.5) * PLOT * 0.62;
export const plotX = (plot) => ((plot % PLOT_SIDE) + 0.5) * PLOT + off(plot, 0x9e3779b1);
export const plotY = (plot) => (Math.floor(plot / PLOT_SIDE) + 0.6) * PLOT + off(plot, 0x85ebca6b);

/** A plot up to `far` plots from `plot`, -1 off the world. */
export function near(plot, far, rng) {
  const a = rng() * Math.PI * 2;
  const d = Math.sqrt(rng()) * (far + 0.5);
  const col = (plot % PLOT_SIDE) + Math.round(Math.cos(a) * d);
  const row = Math.floor(plot / PLOT_SIDE) + Math.round(Math.sin(a) * d);
  return col < 0 || row < 0 || col >= PLOT_SIDE || row >= PLOT_SIDE ? -1 : row * PLOT_SIDE + col;
}

/** Where the bytes of a plot's land begin (land.js). */
export const cellOf = (plot) => ((Math.floor(plot / PLOT_SIDE) * LAND_SIDE + (plot % PLOT_SIDE)) * PLOT_CELLS) * 4;
/** 0 to 1: what the land there is like, whatever is done to its soil. */
export const richness = (plot) => Land.cells[cellOf(plot) + FERTILE] / 255;
export const wetOf = (plot) => Land.cells[cellOf(plot) + WET] / 255;
export const warmOf = (plot) => Land.cells[cellOf(plot) + WARM] / 255;
/** Whether anything can grow there: dry land, and not bare rock or sand. */
export const grows = (plot) => Land.cells[cellOf(plot) + FERTILE] > 14;
/** Whether there is fresh water on it. */
export const freshAt = (plot) => Land.cells[cellOf(plot) + WET] === FRESH;
/** Whether it is by the water: the sea's, or a river's. */
export function shore(plot) {
  const height = Land.cells[cellOf(plot) + HEIGHT];
  if (height < SEA || height >= BARE || freshAt(plot)) return false;
  if (height < SEA + 5) return true;
  const col = plot % PLOT_SIDE;
  return (col > 0 && freshAt(plot - 1)) || (col < PLOT_SIDE - 1 && freshAt(plot + 1)) || (plot >= PLOT_SIDE && freshAt(plot - PLOT_SIDE)) ||
    (plot < PLOTS - PLOT_SIDE && freshAt(plot + PLOT_SIDE));
}
/** Whether it is bare rock, below where the snow is always. */
export function rocky(plot) {
  const height = Land.cells[cellOf(plot) + HEIGHT];
  return height >= BARE && height < BARE + 14;
}
/** Whether that species can have that plot: most want land, and some the water's edge, the water, or the rock. */
export const has = (species, plot) => (species.shore === true ? shore(plot) : species.floats === true ? freshAt(plot) : species.rocky === true ? rocky(plot) : grows(plot));
/** Whether there is a species for it. */
export const lives = (plot) => grows(plot) || shore(plot) || freshAt(plot) || rocky(plot);

/** Who gets to a place: everybody on foot, who swims, or who climbs. Whoever flies gets to them all. */
export const [LEVEL, DEEP, STEEP] = [0, 1, 2];
export function placeOf(plot) {
  if (plot < 0) return LEVEL;
  const height = Land.cells[cellOf(plot) + HEIGHT];
  return height < SEA ? DEEP : height >= BARE ? STEEP : LEVEL;
}

/** Takes the plot for one plant: false when another has it. Any worker may ask. */
export const takePlot = (plot) => Soil.who.compareExchange(0, 1, plot) === 0;

/** Plant i stands on the plot it took. */
export const standOn = (plot, i) => Soil.who.store(i + 2, plot);

/** The plant on a plot, or -1. */
export function plantOn(plot) {
  const who = Soil.who.load(plot);
  return who > 1 ? who - 2 : -1;
}

export const leavePlot = (plot) => Soil.who.store(0, plot);

/** 0 to 1: how tired of a species a plot is: how many of the eight round it have one, and whether the last one there was. */
export function tiredOf(plot, species, speciesOf) {
  let same = Soil.was[plot] === species + 1 ? 3 : 0;
  for (let r = -1; r <= 1; r++) {
    for (let c = -1; c <= 1; c++) {
      const at = plot + r * PLOT_SIDE + c;
      const j = at === plot || at < 0 || at >= PLOTS ? -1 : plantOn(at);
      if (j >= 0 && speciesOf[j] === species) same++;
    }
  }
  return Math.min(1, same / 9);
}

/** A tree casts its shade on the eight plots round it. It goes little by little once nobody does (dim). */
export function castShade(plot, much) {
  for (let r = -1; r <= 1; r++) {
    for (let c = -1; c <= 1; c++) {
      const at = plot + r * PLOT_SIDE + c;
      if (at !== plot && at >= 0 && at < PLOTS && Soil.shade[at] < much) Soil.shade[at] = much;
    }
  }
}

/** What is dead on a plot and on the eight round it rots sooner: a mushroom's threads go that far. Returns how much there was. */
export function recycle(plot, part) {
  let found = 0;
  for (let row = -1; row <= 1; row++) {
    for (let col = -1; col <= 1; col++) {
      const at = plot + row * PLOT_SIDE + col;
      if (at < 0 || at >= PLOTS) continue;
      found += litter(Soil.ground, at * NUMBERS);
      rot(Soil.ground, at * NUMBERS, part);
    }
  }
  return found;
}

/** A tick's worth of light comes back to a plot. */
export function dim(plot) {
  const { shade } = Soil;
  if (shade[plot] > 0) shade[plot] = Math.max(0, shade[plot] - 9);
}

/** Something falls to rot on a plot, with that much of each. */
export function feed(plot, n, p, k) {
  const at = plot * NUMBERS;
  Soil.ground[at + OLD_N] += n;
  Soil.ground[at + OLD_P] += p;
  Soil.ground[at + OLD_K] += k;
}

/** A seed falls on a plot. If one lies there already, it stays as often as not. */
export function dropSeed(plot, species, genes, row, years, line, rng) {
  if (!has(FLORA[species], plot) || (Soil.seed[plot] !== 0 && rng() < 0.6)) return;
  Soil.seed[plot] = 0;
  const to = plot * PLANT_GENES;
  for (let g = 0; g < PLANT_GENES; g++) Soil.seedGenes[to + g] = genes[row + g];
  Soil.seedYears[plot] = years;
  Soil.seedLine[plot] = line;
  Soil.seed[plot] = species + 1;
}

/**
 * Fills the soil of a new land (on the page, after makeLand): what the rock and the climate made of it before anyone came, and
 * so many times as much of each thing (options.js); `ph` is added to its own. `every`: as makeLand's.
 */
export function makeSoil(ground, seed, options, every) {
  soilMaker(ground, seed, options, every)(0, PLOT_SIDE);
}

/** The same by parts: a function that makes the rows of plots from one to another. */
export function soilMaker(ground, seed = SEED, { nitrogen = 1, phosphorus = 1, potassium = 1, organic = 1, ph = 0 } = {}, every = 1) {
  const times = [nitrogen, phosphorus, potassium];
  const rock = new Noise2D(seed * 7 + 1);
  const rich = [2, 3, 4].map((k) => new Noise2D(seed * 7 + k));
  return (first, end) => {
    for (let plot = first * PLOT_SIDE; plot < end * PLOT_SIDE; plot++) {
      const col = plot % PLOT_SIDE;
      const row = Math.floor(plot / PLOT_SIDE);
      if (row % every !== 0 || col % every !== 0) {
        // Like the first of its square.
        const like = ((row - (row % every)) * PLOT_SIDE + col - (col % every)) * NUMBERS;
        ground.copyWithin(plot * NUMBERS, like, like + NUMBERS);
        continue;
      }
      const u = col / 90;
      const v = row / 90;
      const at = plot * NUMBERS;
      // The water leaves its mud along the shore.
      const good = Math.max(richness(plot), shore(plot) ? 0.35 : freshAt(plot) ? 0.5 : rocky(plot) ? 0.12 : 0);
      // Rain washes a soil sour; dry land is limy.
      ground[at + ROCK] = Math.max(4.6, Math.min(8.4, 6.5 + ph + rock.fbm(u, v, 4) * 3.4 - (wetOf(plot) - 0.5) * 1.1));
      ground[at + PH] = ground[at + ROCK];
      for (let e = 0; e < 3; e++) {
        const some = 0.16 + 0.46 * good + rich[e].fbm(u * 1.6, v * 1.6, 4) * 0.5;
        ground[at + [N, P, K][e]] = good > 0 ? Math.max(0.03, some * [0.8, 1, 1][e]) * times[e] : 0;
        ground[at + [OLD_N, OLD_P, OLD_K][e]] = 0.14 * good * organic;
      }
    }
  };
}

/** The eight plots round one, as columns and rows from it. */
const ROUND = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
/** What Soil.toWater says of a plot with water, or by it. */
export const HERE = 9;

/** Finds the way to fresh water from everywhere (on the page, once the land is made). Returns whether there is any. */
export function findWater() {
  const { toWater, waterFar } = Soil;
  const { cells } = Land;
  toWater.fill(0);
  waterFar.fill(255);
  let edge = [];
  for (let plot = 0; plot < PLOTS; plot++) {
    if (!freshAt(plot) || cells[cellOf(plot) + HEIGHT] < SEA) continue;
    toWater[plot] = HERE;
    waterFar[plot] = 0;
    edge.push(plot);
  }
  const any = edge.length > 0;
  for (let far = 1; edge.length > 0; far++) {
    const next = [];
    for (const plot of edge) {
      const col = plot % PLOT_SIDE;
      for (let k = 0; k < 8; k++) {
        const c = col + ROUND[k][0];
        const to = plot + ROUND[k][1] * PLOT_SIDE + ROUND[k][0];
        if (c < 0 || c >= PLOT_SIDE || to < 0 || to >= PLOTS || toWater[to] !== 0) continue;
        const height = cells[cellOf(to) + HEIGHT];
        if (height < SEA || height >= BARE) continue;
        // Back the way it was reached.
        toWater[to] = ((k + 4) % 8) + 1;
        waterFar[to] = Math.min(254, far);
        next.push(to);
      }
    }
    edge = next;
  }
  // From the rock, for who climbs, the way down to it.
  for (let plot = 0; plot < PLOTS; plot++) if (toWater[plot] !== 0) edge.push(plot);
  while (edge.length > 0) {
    const next = [];
    for (const plot of edge) {
      const col = plot % PLOT_SIDE;
      for (let k = 0; k < 8; k++) {
        const c = col + ROUND[k][0];
        const to = plot + ROUND[k][1] * PLOT_SIDE + ROUND[k][0];
        if (c < 0 || c >= PLOT_SIDE || to < 0 || to >= PLOTS || toWater[to] !== 0 || cells[cellOf(to) + HEIGHT] < BARE) continue;
        toWater[to] = ((k + 4) % 8) + 1;
        waterFar[to] = Math.min(254, waterFar[plot] + 1);
        next.push(to);
      }
    }
    edge = next;
  }
  return any;
}

/** The plot some steps nearer to the water, or -1 when none can be reached. */
export function towardsWater(plot, steps) {
  for (let k = 0; k < steps; k++) {
    const way = Soil.toWater[plot];
    if (way === 0) return -1;
    if (way === HERE) return plot;
    plot += ROUND[way - 1][1] * PLOT_SIDE + ROUND[way - 1][0];
  }
  return plot;
}

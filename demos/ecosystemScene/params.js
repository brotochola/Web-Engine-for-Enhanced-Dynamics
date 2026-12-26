// params.js: what the page's URL can change, besides the world's own numbers (rules.js).
//
//   ?plants=<n>   about how many plants there are at the start (default 80 000)
//   ?rabbits=<n>, ?foxes=<n>, ?bears=<n>…  and how many of each species of animal (fauna.js), by its name in the plural
//   ?maxAnimals=<n>  the most animals there may ever be (default 150 000): the size of their pool. Food is to keep them well
//                 under it. The plants' limit is the land: one to a plot
//   ?land=<n>     cells of land a side, 24 px each (default 1024: a world 24 576 px wide; 128 to 2048)
//   ?seed=<n>     another land
//   ?sight=<px>   the farthest an animal may see (default 130): the reach of its neighbour list
//   ?lists=<n>    frames an animal's neighbour list lasts, in tens (default 20; the animals tick every 10)
//   ?logic=<n>, ?spatial=<n>  how many workers of each

const param = (name) => WEED.params?.get(name) ?? null;

function numberParam(name, fallback, least, most) {
  const raw = param(name);
  const value = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
}

const count = (name, fallback, least, most) => Math.round(numberParam(name, fallback, least, most));

/** In fours: the land's wide noise is worked out once in four cells, and a plot of soil (soil.js) is two cells a side. */
export const LAND_SIDE = count('land', 1024, 128, 2048) & ~3;
/** One to a plot. */
export const MAX_PLANTS = (LAND_SIDE / 2) ** 2;
export const PLANTS = count('plants', 80_000, 1, MAX_PLANTS);
/** How many animals of a species there are at the start. */
export const startsWith = (name, many) => count(name.toLowerCase(), many, 0, 50_000);
/** With the plants, under the engine's ceiling for a scene's pools (1 048 575). */
export const MAX_ANIMALS = Math.min(count('maxAnimals', 150_000, 100, 1_000_000), 1_048_000 - MAX_PLANTS);
export const SEED = count('seed', 7, 0, 1e9);
export const SIGHT = numberParam('sight', 130, 30, 400);
export const LISTS_EVERY = Math.round(numberParam('lists', 20, 10, 60) / 10) * 10;

const CORES = globalThis.navigator?.hardwareConcurrency || 4;
export const LOGIC_WORKERS = count('logic', CORES >= 8 ? 3 : 2, 1, 8);
export const SPATIAL_WORKERS = count('spatial', CORES >= 8 ? 2 : 1, 1, 8);

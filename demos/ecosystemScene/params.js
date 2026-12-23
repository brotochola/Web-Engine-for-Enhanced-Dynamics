// params.js: what the page's URL can change, besides the world's own numbers (rules.js).
//
//   ?animals=<n>, ?plants=<n>        how many there are at the start (default 300 and 3000)
//   ?maxAnimals=<n>, ?maxPlants=<n>  the most there may ever be (default 200 000 and 400 000): the size of their pools. Food and soil
//                 are to keep them well under it. The two together stay under the engine's ceiling, 1 048 575 entities
//   ?land=<n>     cells of land a side, 16 px each (default 2048: a world 32 768 px wide; 256 to 4096)
//   ?seed=<n>     another land
//   ?sight=<px>   how far an animal sees (default 100): the reach of its neighbour list
//   ?lists=<n>    frames an animal's neighbour list lasts, in tens (default 20; the animals tick every 10)
//   ?logic=<n>, ?spatial=<n>  how many workers of each

const param = (name) => WEED.params?.get(name) ?? null;

function numberParam(name, fallback, least, most) {
  const raw = param(name);
  const value = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
}

const count = (name, fallback, least, most) => Math.round(numberParam(name, fallback, least, most));

/** The engine's ceiling for a scene's pools, less room for the few entities that are neither. */
const MOST_ENTITIES = 1_048_000;

export const MAX_ANIMALS = count('maxAnimals', 200_000, 100, MOST_ENTITIES - 100);
export const MAX_PLANTS = Math.min(count('maxPlants', 400_000, 100, MOST_ENTITIES), MOST_ENTITIES - MAX_ANIMALS);
export const ANIMALS = count('animals', 300, 1, MAX_ANIMALS);
export const PLANTS = count('plants', 3000, 1, MAX_PLANTS);
/** Even: a plot of soil (soil.js) is two cells a side. */
export const LAND_SIDE = count('land', 2048, 256, 4096) & ~1;
export const SEED = count('seed', 7, 0, 1e9);
export const SIGHT = numberParam('sight', 100, 30, 400);
export const LISTS_EVERY = Math.round(numberParam('lists', 20, 10, 60) / 10) * 10;

const CORES = globalThis.navigator?.hardwareConcurrency || 4;
export const LOGIC_WORKERS = count('logic', CORES >= 8 ? 3 : 2, 1, 8);
export const SPATIAL_WORKERS = count('spatial', CORES >= 8 ? 2 : 1, 1, 8);

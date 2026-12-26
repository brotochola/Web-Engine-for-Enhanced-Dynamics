// params.js: what the page's URL can change, besides the world's own numbers (rules.js).
//
//   ?menu=0      no menu at the start: straight in, with what the rest of the URL says
//   ?<option>=<n>  what the menu starts from: how many there are of each species, by its name in the plural (?rabbits=300,
//                 ?apple-trees=50), and all that is in options.js. The menu leaves them in the URL: it is the world's address
//   ?plants=<n>   about how many plants there are at the start in all (default 80 000, on the land of 1024)
//   ?maxAnimals=<n>  the most animals there may ever be (default 150 000): the size of their pool. Food is to keep them well
//                 under it. The plants' limit is the land: one to a plot
//   ?land=<n>     cells of land a side, 24 px each (default 1024: a world 24 576 px wide; 128 to 8192, 196 608 px)
//   ?seed=<n>     another land
//   ?sight=<px>   the farthest an animal may see (default 130): the reach of its neighbour list
//   ?lists=<n>    frames an animal's neighbour list lasts, in tens (default 20; the animals tick every 10)
//   ?logic=<n>, ?spatial=<n>  how many workers of each

const param = (name) => WEED.params?.get(name) ?? null;

/** A number of the page's URL, or `fallback`. */
export function numberParam(name, fallback, least, most) {
  const raw = param(name);
  const value = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
}

const count = (name, fallback, least, most) => Math.round(numberParam(name, fallback, least, most));

/** In fours: the land's wide noise is worked out once in four cells, and a plot of soil (soil.js) is two cells a side. */
export const LAND_SIDE = count('land', 1024, 128, 8192) & ~3;
/** How many times the usual land it is, by its area. */
export const AREA = (LAND_SIDE / 1024) ** 2;
/** One to a plot, and on the largest lands as many as leave room for the animals under the engine's ceiling. */
export const MAX_PLANTS = Math.min((LAND_SIDE / 2) ** 2, 850_000);
export const PLANTS = count('plants', Math.min(Math.round(80_000 * AREA), Math.round(MAX_PLANTS * 0.8)), 0, MAX_PLANTS);
/** Whether the scene opens on its menu. */
export const MENU = param('menu') !== '0';
/** With the plants, under the engine's ceiling for a scene's pools (1 048 575). */
export const MAX_ANIMALS = Math.min(count('maxAnimals', 150_000, 100, 1_000_000), 1_048_000 - MAX_PLANTS);
export const SEED = count('seed', 7, 0, 1e9);
export const SIGHT = numberParam('sight', 130, 30, 400);
export const LISTS_EVERY = Math.round(numberParam('lists', 20, 10, 60) / 10) * 10;

const CORES = globalThis.navigator?.hardwareConcurrency || 4;
export const LOGIC_WORKERS = count('logic', CORES >= 12 && AREA > 1.5 ? 6 : CORES >= 8 ? 3 : 2, 1, 8);
export const SPATIAL_WORKERS = count('spatial', CORES >= 8 ? 2 : 1, 1, 8);

/** Frames between two ticks of a plant. On a wide land, where there are many more, they think less often. */
export const PLANTS_EVERY = 60 * Math.round(Math.min(4, Math.max(1, AREA)));

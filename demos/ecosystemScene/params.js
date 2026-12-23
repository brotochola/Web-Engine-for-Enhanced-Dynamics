// params.js: what the page's URL can change.
//
//   ?animals=<n>  how many (default 100 000)
//   ?plants=<n>   how many (default 200 000); the two together stay under the engine's ceiling, 1 048 575 entities
//   ?land=<n>     cells of land a side, 16 px each (default 2048: a world 32 768 px wide; 256 to 4096)
//   ?seed=<n>     another land
//   ?sight=<px>   how far an animal sees (default 100): the reach of its neighbour list
//   ?logic=<n>, ?spatial=<n>  how many workers of each; ?backend=webgpu

const param = (name) => WEED.params?.get(name) ?? null;

function numberParam(name, fallback, least, most) {
  const raw = param(name);
  const value = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
}

const count = (name, fallback, least, most) => Math.round(numberParam(name, fallback, least, most));

/** The engine's ceiling for a scene's pools, less room for the few entities that are neither. */
const MOST_ENTITIES = 1_048_000;

export const ANIMALS = count('animals', 100_000, 1, MOST_ENTITIES - 1);
export const PLANTS = Math.min(count('plants', 200_000, 1, MOST_ENTITIES - 1), MOST_ENTITIES - ANIMALS);
export const LAND_SIDE = count('land', 2048, 256, 4096);
export const SEED = count('seed', 7, 0, 1e9);
export const SIGHT = numberParam('sight', 100, 30, 400);
export const BACKEND = param('backend') === 'webgpu' ? 'webgpu' : 'webgl';

const CORES = globalThis.navigator?.hardwareConcurrency || 4;
export const LOGIC_WORKERS = count('logic', CORES >= 8 ? 3 : 2, 1, 8);
export const SPATIAL_WORKERS = count('spatial', CORES >= 8 ? 2 : 1, 1, 8);

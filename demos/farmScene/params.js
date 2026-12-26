// params.js: what the page's URL can change, besides the world's own numbers (rules.js).
//
//   ?land=<n>     cells of land a side, 24 px each (default 512: a valley 12 288 px wide; 256 to 1024)
//   ?seed=<n>     another valley (default 21); &warmth=<n> and &rain=<n>, another climate: how much more of each, -0.4 to 0.4
//   ?plants=<n>   about how many wild plants there are at the start (default 15 000)
//   ?hour=<s>     real seconds an hour of the game lasts (default 40: a day from six to midnight is twelve minutes)
//   ?day=<n>      the day of the year it starts on, 1 to 40
//   ?coins=<n>    to start with
//   ?fresh=1      straight into a new farm, with no title

const param = (name) => WEED.params?.get(name) ?? null;

/** A number of the page's URL, or `fallback`. */
export function numberParam(name, fallback, least, most) {
  const raw = param(name);
  const value = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
}

const count = (name, fallback, least, most) => Math.round(numberParam(name, fallback, least, most));

/** In fours: the land's wide noise is worked out once in four cells, and a plot of soil (soil.js) is two cells a side. */
export const LAND_SIDE = count('land', 512, 256, 1024) & ~3;
/** One to a plot. */
export const MAX_PLANTS = (LAND_SIDE / 2) ** 2;
export const PLANTS = count('plants', Math.round(15_000 * (LAND_SIDE / 512) ** 2), 0, MAX_PLANTS * 0.8);
export const SEED = count('seed', 21, 0, 1e9);
/** What the valley's climate is, over what its seed says (land.js). */
export const CLIMATE = { warmth: numberParam('warmth', -0.035, -0.4, 0.4), rain: numberParam('rain', 0, -0.4, 0.4) };
/** Real seconds in an hour of the game. */
export const HOUR_SECONDS = numberParam('hour', 40, 1, 600);
export const START_DAY = count('day', 1, 1, 40);
export const COINS = count('coins', 250, 0, 1e9);
export const FRESH = param('fresh') === '1';

/** Frames between two ticks of a plant, and between two passes of the Rain over a plot. */
export const PLANTS_EVERY = 60;

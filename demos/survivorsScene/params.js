// params.js: the scene's sizes and what the page's URL can change.
//
//   ?cops=<n>       the most cops at once (default 10 000)
//   ?minute=<m>     start at this minute of the run (its crowd, its cops), with the levels a run has by then
//   ?hour=<h>       the hour of the day a run starts at (default 16); ?day=<minutes> how long a day lasts (default 6)
//   ?god=1          the hero takes no damage
//   ?bot=1          the hero plays by itself and picks its own upgrades (for watching a long run, and for testing)
//   ?speed=<s>      the scene's clock, times this (0.1 to 4)
//   ?grass=<n>      tufts of grass (default 60 000); ?mist=<n> puffs in the morning's mist (default 26 000)
//   ?zoom=<z>       the camera's zoom at the start; ?shadows=0 no cast shadows; ?backend=webgpu

const param = (name) => WEED.params?.get(name) ?? null;

export function numberParam(name, fallback, min, max) {
  const value = parseFloat(param(name) ?? '');
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

export const WORLD_W = 5200;
export const WORLD_H = 3900;
/** The hero stays this far inside the world's edge: past it, the woods. */
export const EDGE = 130;

/** The camera the art is drawn for: the floor this tall for its width, a px of height rising this many on the screen. */
export const FLOOR_Y = 0.7364193217154872;
export const HEIGHT_Y = 0.7516549042792687;
/** World px a metre (the standard objects' sizes are in metres). */
export const PX_PER_M = 18;

export const MAX_COPS = Math.round(numberParam('cops', 10000, 1, 20000));
export const START_MINUTE = numberParam('minute', 0, 0, 120);
export const START_HOUR = numberParam('hour', 16, 0, 24);
export const DAY_MINUTES = numberParam('day', 6, 0, 1440);
export const GOD = param('god') === '1';
export const BOT = param('bot') === '1';
export const SPEED = numberParam('speed', 1, 0.1, 4);
export const GRASS = Math.round(numberParam('grass', 60000, 0, 300000));
export const MIST_PUFFS = Math.round(numberParam('mist', 26000, 0, 2 ** 18));
export const ZOOM = numberParam('zoom', 0, 0, 4);
export const SHADOWS = param('shadows') !== '0';
export const BACKEND = param('backend') === 'webgpu' ? 'webgpu' : 'webgl';

/** Collision layers (Collider.collisionLayer) and their bits. Layer 0 is what the grid's queries ask as. */
export const LAYER = Object.freeze({ COP: 2, HERO: 3, SOLID: 4 });
export const COPS_MASK = 1 << LAYER.COP;
export const SOLIDS_MASK = 1 << LAYER.SOLID;
/** What each side's bullets hit (BulletPool's `hits`): they fly through their own. */
export const HERO_SHOOTS = [LAYER.COP, LAYER.SOLID];
export const COPS_SHOOT = [LAYER.HERO, LAYER.SOLID];
export const QUERY_BIT = 1;

/** A person's circle on the floor, px, and the guns' height over it. */
export const PERSON_RADIUS = 4.6;
export const GUN_HEIGHT = 20;

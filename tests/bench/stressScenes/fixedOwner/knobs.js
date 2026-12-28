/** fixedOwnerStressScene's knobs: its header says what each one is. */
const param = (name, fallback, least, most) => {
  const raw = WEED.params?.get(name) ?? null;
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.min(most, Math.max(least, n)) : fallback;
};
const count = (name, fallback, least, most) => Math.round(param(name, fallback, least, most));

export const LOGIC = count('logic', 2, 1, 4);
export const WALKERS = count('n', 100_000, 1000, 1_000_000);
export const CHURN = count('churn', 2000, 0, 20_000);
export const PINS = param('pins', 0, 0, 1);
export const TICK = WEED.params?.get('mode') === 'tick';
export const FIGHTERS = count('fighters', 4000, 0, 30_000);
/** The loads that need fighters are off without them. */
const withFighters = (n) => (FIGHTERS > 0 ? n : 0);
export const GHOST_DEATHS = withFighters(count('deaths', 20, 0, 1000));
export const SWAPS = withFighters(count('swaps', 20, 0, 1000));
export const SWAPPERS = count('swappers', LOGIC, 1, LOGIC);
export const BULLETS = withFighters(count('bullets', 2000, 0, 20_000));
export const LETTERS = withFighters(count('messages', 4000, 0, 100_000));
export const COINS = withFighters(count('coins', 4000, 0, 30_000));
export const REMINT = count('remint', 0, 0, 1) === 1;
export const STAY = count('stay', 0, 0, 1) === 1;
export const QUERIES = count('queries', 1, 0, 10);
export const WORK = count('work', 0, 0, 100_000);

// Each pool is what lives plus a frame's deaths: those slots are the next frame's births. The entities that die and are
// born are the last ones create() makes, after the veterans, which live for the whole run. A pool hands its slots out from
// the last down (each logic worker's part of it, with several), so those that die are below their worker's veterans, and
// every row of its list after them moves at every birth and death.

/** Of the walkers, those that die and are born. */
export const YOUNG = CHURN === 0 ? 0 : Math.min(WALKERS >> 1, Math.max(4000, CHURN * 4));
export const WALKER_POOL = WALKERS + CHURN;

/** Of the fighters, the ghosts: triggers no bullet hits, which die and are born in the middle of their contacts. */
const GHOSTS = GHOST_DEATHS + SWAPS === 0 ? 0 : Math.min(FIGHTERS >> 1, Math.max(FIGHTERS >> 3, (GHOST_DEATHS + SWAPS) * 4));
export const FIGHTER_POOL = FIGHTERS + GHOST_DEATHS;
export const VETERANS = FIGHTERS - GHOSTS;

/** The fighters' arena, a walled square with 30 x 30 px for each. */
export const ARENA = Math.max(600, Math.ceil(Math.sqrt(FIGHTERS) * 30));
export const MARGIN = 200;
export const WORLD = Math.max(4096, ARENA + 2 * MARGIN);
export const WALL = 60;
export const RADIUS = 8;
export const SPEED = 300;

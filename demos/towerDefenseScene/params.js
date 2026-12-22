// params.js: what the page's URL can change, and the numbers this scene shares with Cops & Crops.
//
//   ?cops=<n>    the most cops at once (default 15 000)
//   ?wave=<n>    start at this wave, with the money a player has seen by then
//   ?hour=<h>    the hour it starts at (default 15); ?day=<minutes> how long a day lasts (default 7, 0: it stands still)
//   ?money=<n>   the money to start with; ?god=1 the barn takes no harm
//   ?bot=1       it plays by itself (for watching a long siege, and for testing)
//   ?speed=<s>   the scene's clock, times this (0.1 to 4)
//   ?grass=<n>   tufts of grass; ?shadows=0 no cast shadows; ?backend=webgpu

import { numberParam } from '../survivorsScene/params.js';

export { BACKEND, COPS_MASK, FLOOR_Y, HEIGHT_Y, LAYER, QUERY_BIT, SHADOWS, numberParam } from '../survivorsScene/params.js';

const param = (name) => WEED.params?.get(name) ?? null;

export const MAX_COPS = Math.round(numberParam('cops', 15000, 1, 30000));
export const START_WAVE = Math.round(numberParam('wave', 1, 1, 99));
export const START_HOUR = numberParam('hour', 15, 0, 24);
export const DAY_MINUTES = numberParam('day', 7, 0, 1440);
export const START_MONEY = numberParam('money', 0, 0, 1e7);
export const GOD = param('god') === '1';
export const BOT = param('bot') === '1';
export const SPEED = numberParam('speed', 1, 0.1, 4);
export const GRASS = Math.round(numberParam('grass', 19000, 0, 60000));

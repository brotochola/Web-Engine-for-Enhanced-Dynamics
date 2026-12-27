// levels.js: how hard the rival is, as data, and what else is picked before a skirmish.

/**
 * By level. The rival's head (rival.js): `pace` how fast it builds and trains; `workers` it wants; `first` how many its first
 * attack has, `grows` how much more each next one, `most` at most; `restS` between two of them; `guard`: who stay at home besides
 * those of the next attack, and it trains no more than that (Infinity: it trains all it can, and all of them attack); `tanks` and
 * `buildings` it has at most; `thinkMs`; `sky`: whether it throws bombs; `raids`: whether carriers go round to the workers. `truce`: minutes it attacks nobody at first, unless another
 * is picked. `takes`: the share of the damage the player's people and buildings take. A mission's: `foes` how many there are for
 * each it was written with, `goods` the player's purse and `time` its clock, times these.
 */
export const LEVELS = Object.freeze([
  { name: 'Easy', about: 'They are few and slow, and hit softly', pace: 0.34, workers: 12, first: 8, grows: 1.2, most: 45, restS: 170, guard: 10, tanks: 2, buildings: 9, thinkMs: 3800, sky: false, raids: false, truce: 10, takes: 0.5, foes: 0.4, goods: 2, time: 1.8 },
  { name: 'Normal', about: 'They take their time', pace: 0.52, workers: 18, first: 22, grows: 1.25, most: 160, restS: 110, guard: 30, tanks: 5, buildings: 15, thinkMs: 2900, sky: false, raids: false, truce: 5, takes: 0.75, foes: 0.65, goods: 1.5, time: 1.4 },
  { name: 'Hard', about: 'They come early, and come back', pace: 0.72, workers: 25, first: 60, grows: 1.25, most: 2600, restS: 0, guard: Infinity, tanks: Infinity, buildings: Infinity, thinkMs: 2200, sky: true, raids: true, truce: 0, takes: 1, foes: 0.85, goods: 1.2, time: 1.15 },
  { name: 'Super hard', about: 'As quick as you are', pace: 1, workers: 45, first: 110, grows: 1.4, most: 2600, restS: 0, guard: Infinity, tanks: Infinity, buildings: Infinity, thinkMs: 1300, sky: true, raids: true, truce: 0, takes: 1, foes: 1, goods: 1, time: 1 },
  { name: 'Mega hard', about: 'Quicker than anybody', pace: 1.35, workers: 70, first: 160, grows: 1.5, most: 2600, restS: 0, guard: Infinity, tanks: Infinity, buildings: Infinity, thinkMs: 800, sky: true, raids: true, truce: 0, takes: 1, foes: 1.3, goods: 1, time: 1 },
].map(Object.freeze));
/** What plays the player's side with ?bot=1. */
export const BOT_LEVEL = 3;

/** Minutes of truce to pick from. */
export const TRUCES = Object.freeze([0, 3, 5, 10, 15, 20]);

/** What a side starts with, [food, wood, gold, oil]: the rival always the second. */
export const PURSES = Object.freeze([
  { name: 'Little', goods: [450, 400, 250, 50] },
  { name: 'Normal', goods: [800, 700, 500, 100] },
  { name: 'Plenty', goods: [3000, 2600, 2200, 900] },
  { name: 'A fortune', goods: [15000, 15000, 15000, 8000] },
]);

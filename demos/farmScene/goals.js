// goals.js: the farm's journal: one thing to try after another, which is also how it is learnt. And the notices on the board.

import { SEASONS, SEASON_DAYS, seasonOf, today } from './clock.js';
import { speciesOf } from './crops.js';
import { Farm } from './farm.js';
import { GRADES, givesOf, usualPrice } from './items.js';
import { chance } from './weather.js';

/** `done` is asked with the page's counts of what happened (hud.js). */
export const GOALS = [
  { key: 'sow', tell: 'Sow the seeds in your bag on tilled earth', most: 6, has: () => Farm.sown[0], pays: 20 },
  { key: 'water', tell: 'Water what you sowed', most: 6, has: (n) => n.watered, pays: 20 },
  { key: 'sleep', tell: 'Go to bed at your door', most: 1, has: (n) => n.nights, pays: 20 },
  { key: 'lens', tell: 'Look at a plant through the magnifying glass', most: 1, has: (n) => n.looked, pays: 20 },
  { key: 'pick', tell: 'Pick your first crop', most: 1, has: () => Farm.picked[0], pays: 40 },
  { key: 'sell', tell: 'Put something to sell in the crate', most: 1, has: (n) => n.sold, pays: 40 },
  { key: 'compost', tell: 'Mow weeds and rot them in the heap', most: 1, has: (n) => n.rotted, pays: 60 },
  { key: 'spread', tell: 'Feed a tired plot: compost, ash or lime', most: 3, has: (n) => n.spread, pays: 60 },
  { key: 'clover', tell: 'Grow clover, and till it in', most: 4, has: (n) => n.clover, pays: 80 },
  { key: 'seeds', tell: 'Keep the seeds of a plant you like', most: 1, has: (n) => n.strains, pays: 80 },
  { key: 'order', tell: 'Fill an order from the notice board', most: 1, has: (n) => n.orders, pays: 80 },
  { key: 'gold', tell: 'Pick forty of gold grade', most: 40, has: () => Farm.gold[0], pays: 120 },
  { key: 'tree', tell: 'Plant a fruit tree', most: 1, has: (n) => n.trees, pays: 120 },
  { key: 'beast', tell: 'Give a duck or a sheep a home', most: 1, has: (n) => n.beasts, pays: 120 },
  { key: 'earn', tell: 'Earn 5,000 coins', most: 5000, has: (n) => n.earned, pays: 250 },
  { key: 'year', tell: 'See the second spring', most: SEASON_DAYS * SEASONS.length, has: () => today(), pays: 400 },
];

/** Who writes on the board, and how. */
const NEIGHBOURS = [
  { who: 'otto', name: 'Otto, at the mill', asks: ['For the harvest table.', 'My cellar is empty.', 'I pay well for good ones.'] },
  { who: 'nina', name: 'Nina, the baker', asks: ['For Sunday’s pies.', 'The oven waits!', 'A wedding, and no time.'] },
  { who: 'mara', name: 'Mara, at the stall', asks: ['A customer from the city wants them.', 'I promised these to somebody.', 'They sell before noon.'] },
];
/** What is asked for in each season, by when it can be had. */
const WANTED = [
  ['Strawberry', 'Bean', 'Strawberry', 'Sunflower'],
  ['Maize', 'Bean', 'Eggplant', 'Sunflower', 'Berry bush'],
  ['Pumpkin', 'Bean', 'Strawberry', 'Apple tree', 'Maize'],
  ['Apple tree', 'Pumpkin', 'Mushroom', 'Strawberry'],
];
const LASTS = 8;

/** A new notice for a day: { species, many, grade, pays, until, by, says }. */
export function newOrder(day, k) {
  const c = (q) => chance(day * 7 + k, 20 + q);
  const season = seasonOf(day);
  const wanted = WANTED[season];
  const species = speciesOf(wanted[Math.floor(c(0) * wanted.length)]);
  const price = usualPrice(species);
  const grade = day > SEASON_DAYS && c(1) < 0.4 ? 1 + Math.floor(c(2) * 1.6) : 0;
  const many = Math.max(2, Math.round((130 + 240 * c(3) + day * 6) / price));
  const by = NEIGHBOURS[Math.floor(c(4) * NEIGHBOURS.length)];
  return {
    species, many, grade, until: day + LASTS, by: by.name, who: by.who, says: by.asks[Math.floor(c(5) * by.asks.length)],
    pays: Math.round((many * price * GRADES[grade][2] * (1.35 + 0.35 * c(6))) / 5) * 5,
  };
}

export const wantsOf = ({ species, many, grade }) => `${many} ${grade > 0 ? `${GRADES[grade][1]} ` : ''}${givesOf(species)[many === 1 ? 0 : 1].toLowerCase()}`;

// crops.js: how long everything takes, a plant at a time, in days of the clock (clock.js). This is where to say that one gives
// more, or twice a year.
//
//   grows     days from its seed to full size
//   fruit     from its flower to a fruit of full size
//   ripens    and from there to ripe
//   rests     from one picking to its next flowers
//   hangs     ripe, until it falls
//   old       that it lives
//   once      it gives one crop and dies
//   flowersIn the seasons it flowers in, once in each; or, if not said, whenever it is warm enough for it
//   takes     nitrogen, that its leaves take of its plot to grow
//
// All that is with what it needs and in weather it likes. Short of something it is slower, and gives less. When in the year each
// can be grown nobody says here: it comes out of the warmth it likes, and of the frost it stands.

import { YEAR_DAYS } from './clock.js';
import { WILD } from './herbarium.js';

const [SPRING, SUMMER, AUTUMN] = [0, 1, 2];

/** By its name in herbarium.js. `traits`, over those of its card. */
const PACES = {
  'Clover':      { grows: 3, fruit: 1, ripens: 1.5, rests: 2, hangs: 3, old: 30, takes: 0.16, traits: { fixes: [0.75, 0.3, 1], frost: [0.24, 0.12, 0.36] } },
  'Bean':        { grows: 2.4, fruit: 1.3, ripens: 0.9, once: true, hangs: 5, old: 16, takes: 0.12 },
  'Strawberry':  { grows: 2.4, fruit: 1.3, ripens: 0.9, rests: 0.9, hangs: 4, old: 80, takes: 0.1, traits: { warm: [0.53, 0.32, 0.76], stands: [0.23, 0.15, 0.35], frost: [0.25, 0.13, 0.35] } },
  'Sunflower':   { grows: 4, fruit: 1.8, ripens: 0.9, once: true, hangs: 6, old: 20, takes: 0.14 },
  'Maize':       { grows: 4.6, fruit: 2, ripens: 1.1, once: true, hangs: 6, old: 20, takes: 0.17, traits: { warm: [0.76, 0.54, 0.98], frost: [0.42, 0.3, 0.52] } },
  'Eggplant':    { grows: 4.6, fruit: 1.9, ripens: 1.1, rests: 0.6, hangs: 4, old: 40, takes: 0.17, traits: { warm: [0.8, 0.58, 1], frost: [0.44, 0.32, 0.54] } },
  'Pumpkin':     { grows: 4.6, fruit: 3.6, ripens: 1.4, once: true, hangs: 8, old: 26, takes: 0.2, traits: { fruits: [2, 1, 4.4] } },
  'Berry bush':  { grows: 13, fruit: 5, ripens: 2, rests: 1, hangs: 6, old: 280, takes: 0.16, flowersIn: [SPRING, SUMMER], traits: { stands: [0.26, 0.17, 0.4], ph: [5.8, 4.9, 6.8], phStands: [0.9, 0.5, 1.5] } },
  'Apple tree':  { grows: 26, fruit: 13, ripens: 4, rests: 1, hangs: 6, old: 1000, takes: 0.6, flowersIn: [SPRING], traits: { fruits: [6, 3, 6.4] } },
  'Orange tree': { grows: 28, fruit: 8, ripens: 2.5, rests: 1, hangs: 6, old: 800, takes: 0.6, flowersIn: [SPRING, SUMMER], traits: { fruits: [6, 3, 6.4], frost: [0.32, 0.2, 0.44] } },
  'Oak':         { grows: 90, fruit: 12, ripens: 5, rests: 1, hangs: 5, old: 2400, takes: 0.6, flowersIn: [SPRING] },
  'Pine':        { grows: 70, fruit: 12, ripens: 6, rests: 1, hangs: 5, old: 1500, takes: 0.5, flowersIn: [SPRING] },
  'Palm':        { grows: 60, fruit: 9, ripens: 4, rests: 1, hangs: 8, old: 1200, takes: 0.3, flowersIn: [SUMMER] },
  'Grass':       { grows: 5, fruit: 1.5, ripens: 2, rests: 3, hangs: 3, old: 100, takes: 0.08 },
  'Thistle':     { grows: 8, fruit: 2, ripens: 2, rests: 3, hangs: 3, old: 50, takes: 0.07 },
  'Wild flower': { grows: 4, fruit: 1.5, ripens: 1.5, rests: 2, hangs: 3, old: 22, takes: 0.05 },
  'Mushroom':    { grows: 2, fruit: 1.2, ripens: 0.8, once: true, hangs: 4, old: 9, takes: 0.02, flowersIn: [SPRING, AUTUMN] },
  'Lavender':    { grows: 9, fruit: 2, ripens: 2, rests: 4, hangs: 5, old: 180, takes: 0.05 },
};

/** A trait whose typical value is this many days, with the reach its genes have over it. */
const span = (days) => [days / YEAR_DAYS, (days * 0.74) / YEAR_DAYS, (days * 1.4) / YEAR_DAYS];

/** What a plant of a card has over to make fruit with, a year, if it is a typical one in good weather and with all it needs. */
const surplus = ({ vigour, poison, fixes }) => 0.85 * vigour[0] * (1 - 0.3 * poison[0] - 0.22 * fixes[0]) - 0.1;
export const sugarOf = (size, sweet) => size * (0.5 + 1.4 * sweet);

export const FLORA = WILD.map((card) => {
  const pace = PACES[card.name] ?? { grows: card.traits.adult[0] * YEAR_DAYS, fruit: 2.5, ripens: 2.5, rests: 3, hangs: 3, old: card.traits.old[0] * YEAR_DAYS, takes: 0.08 };
  // The simulation's `adult` is a little more than what it takes one to be grown in good weather.
  const traits = { ...card.traits, ...pace.traits, adult: span(pace.grows / 0.91), old: span(pace.old) };
  return {
    ...card, ...pace, traits,
    surplus: surplus(traits),
    demand: sugarOf(traits.fruitSize[0], traits.sweet[0]) * Math.min(6, Math.max(1, Math.round(traits.fruits[0]))),
  };
});

export const speciesOf = (name) => FLORA.findIndex((card) => card.name === name);

// rules.js: the numbers that set how the world lives, in one place, to tune. Each can be given in the page's URL too, by its name:
// ?plant.spreads=5&animal.living=0.8. Times are in years, distances in px; shares go from 0 to 1. What is each species' own is
// in its card (species.js, fauna.js).
//
// Sugar is what all of it runs on: a full-grown plant that lacks nothing makes about 1 a year. Nobody else makes any.

/** `rules`, with those of its numbers the URL gives as `<kind>.<name>`. */
function tuned(kind, rules) {
  for (const key of Object.keys(rules)) {
    const raw = WEED.params?.get(`${kind}.${key}`);
    if (raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) rules[key] = Number(raw);
  }
  return Object.freeze(rules);
}

export const GENE_RULES = tuned('gene', {
  apart: 0.17, // two of a species whose genomes are farther apart than this no longer breed (two at random are about 0.33 apart)
  drift: 14, // how many generations of mutations there are between the lines of the start
});

export const PLANT_RULES = tuned('plant', {
  luxury: 0.5, // of its sugar, what the hardiest and least demanding one makes less than the most delicate
  living: 0.1, // the sugar that being alive costs a full-grown one
  poison: 0.3, // of its sugar, what the most poisonous put in it
  sweetness: 1.4, // how much more sugar a sweet fruit takes than a plain one
  fruit: 0.055, // the sugar of a middling fruit
  ripens: 0.12, // from full size to ripe
  hangs: 0.09, // ripe, until it may fall
  falls: 14, // how many a year of a plant's ripe ones fall
  flowers: 24, // how soon it flowers again: times a year
  dies: 0.12, // how long a dead one stands
  chill: 9, // of its life a year, for each 0.1 of warmth it is short of what it stands
  takesN: 0.32, // of the soil's nitrogen, for each sugar it makes
  fixing: 0.22, // of its sugar, for one that takes all its nitrogen from the air
  litter: 0.3, // that there has to be, on its plot and the eight round it, for one that lives off it to do its best
  recycles: 1.2, // how much sooner it rots round one, a year
  tastes: 0.15, // of the poison of its leaves, what is in its fruit
  spreads: 3, // the plots its seeds go
  carried: 0.05, // the share of them that the wind takes much farther
  far: 45, // up to so many plots
  tires: 0.93, // of the seeds that sprout among their own kind on all sides, how many are lost
  forgets: 1.2, // how soon a bare plot is rid of what the last one there left in it: times a year
  sprouts: 30, // how fast a seed sprouts once it can: times a year
});

/** Energy: a thousand is the sugar that a full-grown plant makes in a year. */
export const ANIMAL_RULES = tuned('animal', {
  living: 70, // a year, for one of a kilo; it goes with the 3/4 power of the weight
  walking: 0.5, // a year, for each px a second it goes at; it goes with the weight as well
  running: 1.5, // how much dearer running is, for the same px
  flying: 3.5, // and flying
  holds: 160, // that a kilo can hold
  flesh: 125, // in a kilo of body
  thrift: 0.5, // of what living costs, what it costs one with next to no energy left
  cold: 2.4, // how much dearer living is in the cold, for each 1 of warmth under `mild`, with no coat
  mild: 0.36,
  // By the second, with a year of a minute (in a shorter one all of it goes faster, Clock.haste):
  chews: 90, // of leaves or fruit, for one of a kilo
  tears: 190, // of flesh
  grubs: 26, // of worms and grubs, where there is a lot dead in the ground, and
  wormy: 0.03, // how much there has to be for it to dig there at all, and
  turns: 0.45, // how much of that is gone for it
  strikes: 420, // off who it bites
  feeds: 1.5, // how much more it gets of leaves and fruit than the sugar there is in them: the way from one to the next is most of its time
  mouthful: 8, // of what it would get of a plant, for one of a kilo, what is not worth going for
  thirst: 1.15, // times a year that one of them has to fill up with water, if what it eats has none
  drinks: 2.4, // how fast it does, times a second
  thirsty: 0.4, // it goes to drink when it has less than this
  parched: 3, // how much dearer living is with no water left
  juice: 0.5, // of its water, what a kilo gets of a kilo's worth of leaves
  spare: 0.5, // it looks for a mate from this share of the energy it can hold
  rest: 0.085, // between two litters, of its life: who lives long breeds seldom
  young: 0.14, // what one weighs when it is born, of what it will
  milk: 900, // a year that its mother gives a young one of a kilo, and
  weaned: 0.45, // how grown it is when she stops, and
  hunts: 0.75, // if it has to hunt to eat
  moving: 0.8, // the years it has to get to a new home
  poor: 0.35, // with less than this of its energy and too many round it, one that is grown may leave for another place
  leaves: 5, // how soon: times a year
  full: 0.97, // it eats until this share of what it can hold
  dungs: 9, // times a year
  dung: 0.4, // of what the soil had that is in it, what goes in each
  rots: 1.4, // of its flesh, a year at a middling warmth, that nobody gets
  poison: 1.3, // what the most poisonous leaf does to one that does not resist it, of what it feeds
  roams: 260, // px from where it was born that it keeps within, if it is one to stay home
});

/** What a fruit takes of the soil: nitrogen, phosphorus and potassium. */
export const FRUIT_TAKES = [0.012, 0.022, 0.032];

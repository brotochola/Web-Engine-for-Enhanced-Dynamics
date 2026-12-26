// rules.js: the numbers that set how the valley lives, in one place, to tune. Each can be given in the page's URL too, by its
// name: ?plant.spreads=5&soil.dries=0.2. Shares go from 0 to 1, and distances are in plots. What is each species' own, and how
// long it takes over everything, is in its card (herbarium.js, crops.js).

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
  dies: 3, // days that a dead one stands, as straw
  chill: 9, // of its life a year, for each 0.1 of warmth it is short of what it stands
  soaked: 0.25, // how much wetter than it likes its plot may be, with no harm to it
  upkeep: 0.3, // of the nitrogen that growing takes, what one that is grown takes in the same time
  falling: 0.55, // of the nitrogen that is in a tree, what goes back to the ground round it with its leaves in autumn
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

/** The water in a plot, 0 to 1. Days, and shares of it a day. */
export const WATER_RULES = tuned('water', {
  dries: 0.1, // of what a tilled plot has over what it would keep, a day in the cold; and
  heat: 0.3, // that much more for each 1 of warmth
  keeps: 0.3, // of the water of its climate, what a tilled plot is left with when nobody waters it
  settles: 0.6, // how soon a wild one, under its turf, is back to its climate's
  rain: 1.7, // that a day of rain would bring
  can: 0.8, // what the can leaves in a plot
});

/** What there is in a load of each thing that is put on a plot: nitrogen, phosphorus and potassium at once, the same three to rot, and pH. */
export const LOADS = {
  compost: { now: [0.05, 0.03, 0.04], later: [0.07, 0.04, 0.06], ph: 0 },
  ash: { now: [0, 0.03, 0.18], later: [0, 0, 0], ph: 0.25 },
  lime: { now: [0, 0, 0], later: [0, 0, 0], ph: 0.7 },
};

/** What a fruit of size 1 takes of the soil: nitrogen, phosphorus and potassium. */
export const FRUIT_TAKES = [0.012, 0.014, 0.022];

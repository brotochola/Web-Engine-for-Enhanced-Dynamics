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
  living: 0.1, // the sugar that being alive costs a full-grown one
  poison: 0.3, // of its sugar, what the most poisonous put in it
  sweetness: 1.4, // how much more sugar a sweet fruit takes than a plain one
  fruit: 0.055, // the sugar of a middling fruit
  body: 0.15, // the sugar in the leaves of a full-grown one
  ripens: 0.12, // from full size to ripe
  hangs: 0.09, // ripe, until it may fall
  falls: 14, // how many a year of a plant's ripe ones fall
  flowers: 24, // how soon it flowers again: times a year
  dies: 0.12, // how long a dead one stands
  chill: 9, // of its life a year, for each 0.1 of warmth it is short of what it stands
  takesN: 0.32, // of the soil's nitrogen, for each sugar it makes
  fixing: 0.22, // of its sugar, for one that takes all its nitrogen from the air
  spreads: 3, // the plots its seeds go
  carried: 0.05, // the share of them that the wind takes much farther
  far: 45, // up to so many plots
  sprouts: 30, // how fast a seed sprouts once it can: times a year
});

/** What a fruit takes of the soil: nitrogen, phosphorus and potassium. */
export const FRUIT_TAKES = [0.012, 0.022, 0.032];

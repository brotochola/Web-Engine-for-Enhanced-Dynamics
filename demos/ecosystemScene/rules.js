// rules.js: every number that sets how the world lives, in one place, to tune. Each can be given in the page's URL too, by its
// name: ?plant.growsIn=12&animal.rest=40. Times are in seconds, distances in px; shares go from 0 to 1.

/** `rules`, with those of its numbers the URL gives as `<kind>.<name>`. */
function tuned(kind, rules) {
  for (const key of Object.keys(rules)) {
    const raw = WEED.params?.get(`${kind}.${key}`);
    if (raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) rules[key] = Number(raw);
  }
  return Object.freeze(rules);
}

export const SOIL_RULES = tuned('soil', {
  renewsIn: 140, // a wholly spent plot of the best land comes back in this long, bare; the poorest takes four times that
});

export const PLANT_RULES = tuned('plant', {
  growsIn: 18, // from nothing to full size on the best fresh soil
  starvesIn: 260, // from full size to nothing on a soil that gives nothing
  spendsIn: 260, // a full-grown one spends its whole plot, more or less
  returns: 0.25, // of its plot, when it dies on its feet
  poor: 0.12, // the least a soil has to have to give for a seed to sprout, and by chance up to 0.2 more
  seedLife: 0.12, // its life as it sprouts, 0 to 1
  adult: 0.5, // it throws seeds from this life up
  seeds: 0.4, // the chance of one at each of its ticks (200 frames)
  near: 110, // most fall within this
  far: 2600, // a few, within this
  carried: 0.06, // the share of those few
  windEvery: 2400, // a bare plot gets a seed from nowhere in particular once in this long, on the average
});

export const ANIMAL_RULES = tuned('animal', {
  holds: 100, // the energy one of 5 px can hold
  living: 0.32, // energy a second, for one of 5 px
  walking: 0.012, // energy a px walked, for one of 5 px
  thrift: 0.45, // of what living costs, what it costs one with next to no energy left
  old: 260, // the age at which living costs twice what it cost when young; it grows with the cube of the age
  adult: 30, // it gives birth from this age
  rest: 24, // and once in this long at most
  spare: 0.88, // with this share of the energy it can hold, or more
  gives: 0.45, // and gives the young this share of it
  plantEnergy: 70, // what a whole plant gives; one of half its life gives a quarter
  bites: 0.25, // of a plant's life a second
  hungry: 0.7, // it looks for food under this share of its energy
  full: 0.97, // and eats until this one
  worth: 0.35, // it chooses no plant with less life than this
  drops: 0.06, // the chance a second that it drops a seed it carries, with its dung
  dung: 0.2, // what its dung gives a bare plot back, of what the plot can give
  stroll: 0.35, // its pace when it is not hungry, of its speed
});

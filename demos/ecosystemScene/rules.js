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

export const GENE_RULES = tuned('gene', {
  slips: 0.08, // the chance of each gene to change a little in a child
  slip: 0.09, // by this much at most
  leaps: 0.003, // and to become any number
  species: 0.16, // two whose genomes are farther apart than this cannot breed (two at random are about 0.33 apart)
  animals: 6, // how many species of animals there are at the start
  hunters: 2, // how many of those eat meat
  plants: 14, // and of plants
});

export const SOIL_RULES = tuned('soil', {
  renewsIn: 140, // a wholly spent plot of the best land comes back in this long, bare; the poorest takes four times that
});

// These are for a middling body: each one's genes move them (plantBody.js, animalBody.js).
export const PLANT_RULES = tuned('plant', {
  growsIn: 14, // from nothing to full size on the best fresh soil, in a climate that suits it
  starvesIn: 260, // from full size to nothing on a soil that gives nothing
  spendsIn: 260, // a full-grown one spends its whole plot
  returns: 0.25, // of its plot, when it dies on its feet
  poor: 0.12, // the least a plot has to have to give a plant for its seed to sprout, and by chance up to 0.2 more
  seeds: 0.35, // the chance it throws its seeds at each of its ticks (200 frames), once adult
  seedCost: 0.3, // what a seed costs it, of the life the seed gets
  far: 2600, // a few seeds go up to this far
  carried: 0.05, // the share of those few
  windEvery: 2400, // a bare plot gets a seed from anywhere once in this long, on the average
  strangers: 0.2, // the share of those that are of a species of the start, and not of a plant that lives
});

export const ANIMAL_RULES = tuned('animal', {
  holds: 100, // the energy one of 5 px can hold
  living: 0.32, // energy a second, for one of 5 px
  walking: 0.012, // energy a px walked, for one of 5 px
  thrift: 0.45, // of what living costs, what it costs one with next to no energy left
  old: 260, // the age at which living costs twice what it cost when young; it grows with the cube of the age
  adult: 30, // it can breed from this age
  rest: 24, // and once in this long at most
  spare: 0.8, // it looks for a mate from this share of the energy it can hold, until it is down to half
  plantEnergy: 130, // what a whole plant gives to one that digests it all; one of half its life gives a quarter
  bites: 0.25, // of a plant's life a second
  strikes: 150, // the energy a second that one of 5 px and middling bite takes from who it attacks
  fightsBack: 0.5, // what the attacked strikes back with, of its own strength, at its boldest
  flesh: 90, // the energy in the body of one of 5 px, once dead
  tears: 130, // of it a second, for one of 5 px
  rots: 1.6, // of it a second, for one of 5 px, that nobody gets
  carcass: 0.5, // what a body gives back to the plot it rots on, of what the plot can give
  sprint: 1.6, // its speed after its prey or away from its hunter, of its speed
  effort: 5, // how much dearer a px of that is
  full: 0.97, // it eats until this share of its energy
  drops: 0.06, // the chance a second that it drops a seed it carries, with its dung
  dung: 0.2, // what its dung gives a bare plot back, of what the plot can give
});

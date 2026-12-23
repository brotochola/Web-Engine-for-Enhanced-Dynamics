// animalBody.js: what an animal's genes make of it.

import { ANIMAL_GENES, colour, founder, mixer } from './genes.js';
import { SEED, SIGHT } from './params.js';
import { ANIMAL_RULES as R, GENE_RULES } from './rules.js';

const TRAITS = [
  // These share one budget (below).
  'speed', 'sight', 'bite', 'digest', 'resist', 'last',
  'size', 'pace', 'hungry', 'picky', 'stroll', 'adult', 'gives', 'hue', 'shade',
  'meat', 'bold', 'fear',
];
const SHARED = 6;
const express = mixer(TRAITS, ANIMAL_GENES, 7717);
const t = new Float32Array(TRAITS.length);

/** From this much of a taste for meat, 0 to 1, it hunts. */
const HUNTS = 0.35;
const clamp = (v) => Math.min(1, Math.max(0, v));

/**
 * Reads a genome into `out`, and returns it. The first six traits share a budget: an animal that is good at one is worse at the
 * rest, so no one is good at all of them. The others cost what they cost: a big one holds more and spends more, one of quick
 * pace walks and bites faster and lives dearer.
 */
export function animalBody(bytes, at, out) {
  express(bytes, at, t);
  let sum = 0;
  for (let k = 0; k < SHARED; k++) sum += t[k];
  for (let k = 0; k < SHARED; k++) t[k] = Math.min(1, (t[k] / sum) * (SHARED / 2));
  const [speed, sight, bite, digest, resist, last, size, pace, hungry, picky, stroll, adult, gives, hue, shade, meat, bold, fear] = t;
  const quick = 0.75 + 0.5 * pace;
  out.radius = 3.5 + 7.5 * size;
  out.speed = (14 + 58 * speed) * quick;
  out.sight = 35 + (SIGHT - 35) * Math.min(1, sight * 1.3);
  out.bites = R.bites * (0.4 + 1.2 * bite) * quick;
  out.digests = 0.35 + 0.65 * digest;
  out.resists = resist;
  out.old = R.old * (0.5 + last);
  out.living = R.living * (0.65 + 0.7 * pace);
  out.hungry = 0.35 + 0.55 * hungry;
  out.worth = 0.1 + 0.55 * picky;
  out.stroll = 0.1 + 0.6 * stroll;
  out.adult = R.adult * (0.5 + adult);
  out.gives = 0.2 + 0.45 * gives;
  // Teeth and gut are for meat or for leaves: one half way is bad at both.
  const eatsMeat = clamp((meat - 0.2) / 0.6) ** 2 * (3 - 2 * clamp((meat - 0.2) / 0.6));
  out.meat = eatsMeat ** 1.3 * out.digests;
  out.leaves = (1 - eatsMeat) ** 1.3 * out.digests;
  out.hunts = eatsMeat > HUNTS ? 1 : 0;
  out.bold = bold;
  out.fear = 0.25 + 0.75 * fear;
  out.tint = colour((hue * 1.7) % 1, 0.85, 0.42 + 0.3 * shade);
  return out;
}

const tried = {};
/** Those found, by species. */
const founders = [];

/** Writes in `out` the genome of species `kind` of the start: the first ones eat meat, and the rest leaves. */
export function animalFounder(kind, out) {
  if (founders[kind]) {
    out.set(founders[kind]);
    return out;
  }
  const meat = kind < GENE_RULES.hunters;
  for (let again = 0; again < 400; again++) {
    animalBody(founder(kind + again * 1000, SEED + 2, out), 0, tried);
    if (meat ? tried.meat > 0.45 : tried.leaves > 0.45) break;
  }
  founders[kind] = out.slice();
  return out;
}

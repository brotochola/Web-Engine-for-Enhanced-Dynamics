// animalBody.js: what an animal's genes make of it.

import { ANIMAL_GENES, colour, mixer } from './genes.js';
import { SIGHT } from './params.js';
import { ANIMAL_RULES as R } from './rules.js';

const TRAITS = [
  // These share one budget (below).
  'speed', 'sight', 'bite', 'digest', 'resist', 'last',
  'size', 'pace', 'hungry', 'picky', 'stroll', 'adult', 'gives', 'hue', 'shade',
];
const SHARED = 6;
const express = mixer(TRAITS, ANIMAL_GENES, 7717);
const t = new Float32Array(TRAITS.length);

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
  const [speed, sight, bite, digest, resist, last, size, pace, hungry, picky, stroll, adult, gives, hue, shade] = t;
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
  out.tint = colour((hue * 1.7) % 1, 0.85, 0.42 + 0.3 * shade);
  return out;
}

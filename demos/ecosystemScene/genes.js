// genes.js: a genome is a sequence of numbers from 0 to 1 (kept in a byte each), and no gene means anything by itself. A fixed
// table of weights mixes them: every trait is a sum of some genes and of some pairs of them multiplied, so each gene is in
// several traits, and what one does depends on the others it comes with. Near genomes make near bodies, and near colours.
//
// The genes are read once, at birth, and written as plain numbers in the entity's columns: nobody mixes genes in a tick.

import { MAX_ANIMALS, MAX_PLANTS } from './params.js';
import { GENE_RULES } from './rules.js';

const { SharedResource, rng } = WEED;

export const PLANT_GENES = 16;
export const ANIMAL_GENES = 24;

/** One row an entity, by its place in its pool; and the genome of the seed each animal carries. */
export class Genomes extends SharedResource {
  static schema = {
    plants: { type: Uint8Array, length: MAX_PLANTS * PLANT_GENES },
    animals: { type: Uint8Array, length: MAX_ANIMALS * ANIMAL_GENES },
    seeds: { type: Uint8Array, length: MAX_ANIMALS * PLANT_GENES },
  };
}

/** Numbers from 0 to 1 that are the same on every thread and in every run: the tables and the founders come from them. */
function fixedNumbers(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SINGLES = 6;
const PAIRS = 2;

/**
 * The mix for a kind of genome: returns express(bytes, at, out), which reads the genome that starts at `at` and writes each of
 * `traits` in `out`, 0 to 1, in their order.
 */
export function mixer(traits, genes, seed) {
  const next = fixedNumbers(seed);
  const pick = () => Math.floor(next() * genes);
  const table = traits.map(() => {
    const single = [];
    while (single.length < SINGLES) {
      const g = pick();
      if (!single.includes(g)) single.push(g);
    }
    const weights = single.map(() => next() * 2 - 1);
    const length = Math.sqrt(weights.reduce((sum, w) => sum + w * w, 0));
    return {
      single, weights: weights.map((w) => (w / length) * 4),
      pairs: Array.from({ length: PAIRS }, () => [pick(), pick(), (next() < 0.5 ? -1 : 1) * 5]),
    };
  });
  return (bytes, at, out) => {
    for (let t = 0; t < table.length; t++) {
      const { single, weights, pairs } = table[t];
      let sum = 0;
      for (let k = 0; k < SINGLES; k++) sum += weights[k] * (bytes[at + single[k]] / 255 - 0.5);
      for (let k = 0; k < PAIRS; k++) {
        const pair = pairs[k];
        sum += pair[2] * (bytes[at + pair[0]] / 255 - 0.5) * (bytes[at + pair[1]] / 255 - 0.5);
      }
      out[t] = 1 / (1 + Math.exp(-sum));
    }
    return out;
  };
}

/** Writes the genome of founder `k` of a kind in `out`: the same on every thread. */
export function founder(k, seed, out) {
  const next = fixedNumbers(seed * 7919 + k * 104729 + 13);
  for (let g = 0; g < out.length; g++) out[g] = Math.floor(next() * 256);
  return out;
}

/** 0 to 1: how far apart two genomes are, gene by gene. */
export function apart(a, atA, b, atB, genes) {
  let sum = 0;
  for (let g = 0; g < genes; g++) {
    const d = a[atA + g] - b[atB + g];
    sum += d < 0 ? -d : d;
  }
  return sum / (genes * 255);
}

/** A child's genome in `out`: each gene from one parent or the other. */
export function cross(a, atA, b, atB, out) {
  for (let g = 0; g < out.length; g++) out[g] = rng() < 0.5 ? a[atA + g] : b[atB + g];
  return out;
}

/** Changes a genome as copying does: a gene now and then a little, and very seldom one altogether. */
export function mutate(out) {
  for (let g = 0; g < out.length; g++) {
    const roll = rng();
    if (roll < GENE_RULES.leaps) out[g] = Math.floor(rng() * 256);
    else if (roll < GENE_RULES.leaps + GENE_RULES.slips) {
      const to = out[g] + (rng() + rng() - 1) * 255 * GENE_RULES.slip;
      out[g] = to < 0 ? 0 : to > 255 ? 255 : Math.round(to);
    }
  }
  return out;
}

/** 0xrrggbb of a hue, a saturation and a lightness, 0 to 1 each. */
export function colour(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const part = (n) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (part(0) << 16) | (part(8) << 8) | part(4);
}

// kinds.js: whether a species is still one. Those who live apart for long, across a river or a range, change each their own way,
// until their genomes are too far from each other to breed (GENE_RULES.apart). Here a species is looked at by a sample of it: if
// it falls in two groups that hardly breed with each other, they are two kinds now, whatever their name.

import { Animal, AnimalState, breedsWithin } from './animal.js';
import { ANIMAL_GENES, Genomes, apart } from './genes.js';
import { WORLD } from './land.js';

const { Transform } = WEED;

/** How many of a species are looked at, how many there have to be, and how many of them make a kind, of the sample. */
const SAMPLE = 60;
const ENOUGH = 40;
const PART = 0.15;
/** Of the pairs with one of each group, those that can still breed; and of the pairs within one, those that can. */
const ACROSS = 0.08;
const WITHIN = 0.45;

/**
 * Whether some genomes fall in two kinds: `between(a, b)` is how far apart two of them are, by their places from 0 to `many`, and
 * under `reach` they breed. Returns the group of each, 0 or 1, or null when they are one.
 */
export function split(many, between, reach) {
  const apartness = new Float32Array(many * many);
  for (let a = 0; a < many; a++) for (let b = a + 1; b < many; b++) apartness[a * many + b] = apartness[b * many + a] = between(a, b);
  const far = (a, b) => apartness[a * many + b];
  // From the two that are farthest from each other.
  let ends = [0, 0];
  let most = 0;
  for (let a = 0; a < many; a++) {
    for (let b = a + 1; b < many; b++) {
      const d = far(a, b);
      if (d > most) [most, ends] = [d, [a, b]];
    }
  }
  if (most < reach) return null;
  let group = Array.from({ length: many }, (_, k) => (far(k, ends[0]) <= far(k, ends[1]) ? 0 : 1));
  // Each goes with those it is nearer to in all, until nobody moves.
  for (let round = 0; round < 6; round++) {
    const next = group.map((own, k) => {
      const [sum, n] = [[0, 0], [0, 0]];
      for (let j = 0; j < many; j++) {
        if (j === k) continue;
        sum[group[j]] += far(k, j);
        n[group[j]]++;
      }
      if (n[0] === 0 || n[1] === 0) return own;
      return sum[0] / n[0] <= sum[1] / n[1] ? 0 : 1;
    });
    const same = next.every((g, k) => g === group[k]);
    group = next;
    if (same) break;
  }
  const second = group.reduce((sum, g) => sum + g, 0);
  if (Math.min(second, many - second) < many * PART) return null;
  const pairs = [[0, 0], [0, 0]];
  for (let a = 0; a < many; a++) {
    for (let b = a + 1; b < many; b++) {
      const kind = group[a] === group[b] ? 0 : 1;
      pairs[kind][0]++;
      if (far(a, b) < reach) pairs[kind][1]++;
    }
  }
  return pairs[1][1] <= pairs[1][0] * ACROSS && pairs[0][1] >= pairs[0][0] * WITHIN ? group : null;
}

const SIDES = [['north-west', 'north', 'north-east'], ['west', 'middle', 'east'], ['south-west', 'south', 'south-east']];

/**
 * The two kinds that an animal species has become: { sides: the part of the land each lives in, tints: a mean colour each }, or
 * null while it is one.
 */
export function kindsOf(species) {
  const all = Animal.getAllActive().filter((i) => AnimalState.species[i] === species && AnimalState.dead[i] === 0);
  if (all.length < ENOUGH) return null;
  const step = Math.max(1, all.length / SAMPLE);
  const some = Array.from({ length: Math.min(SAMPLE, all.length) }, (_, k) => all[Math.floor(k * step)]);
  const row = (i) => (i - Animal.startIndex) * ANIMAL_GENES;
  const group = split(some.length, (a, b) => apart(Genomes.animals, row(some[a]), Genomes.animals, row(some[b]), ANIMAL_GENES), breedsWithin());
  if (group === null) return null;
  const parts = [0, 1].map((g) => some.filter((_, k) => group[k] === g));
  const middle = parts.map((ids) => ['x', 'y'].map((axis) => ids.reduce((sum, i) => sum + Transform[axis][i], 0) / ids.length));
  // By where each is from the other, if they are apart at all.
  const [[ax, ay], [bx, by]] = middle;
  const off = WORLD * 0.06;
  const third = (d) => (d < -off ? 0 : d > off ? 2 : 1);
  const sides = [SIDES[third(ay - by)][third(ax - bx)], SIDES[third(by - ay)][third(bx - ax)]];
  const tints = parts.map((ids) => [16, 8, 0].map((shift) => ids.reduce((sum, i) => sum + ((AnimalState.tint[i] >> shift) & 255), 0) / ids.length));
  return { sides, tints };
}

// plant.js: One Plant's life (demos/onePlantScene), for a field of a hundred thousand. A plant is a sprite that never moves,
// and each of its fruits a decoration. It thinks once a second, all of its fruits grow as one, and nothing is animated: a
// ripe fruit is gone from the plant, its plot is fed, and with some luck its seeds are other plants on bare plots nearby.
//
// What it lacks most of is what holds it back. Nitrogen makes its leaves, and with them its sugar: short of it, it is slow and
// pale. Phosphorus makes its flowers: short of it, they are few. Potassium takes the sugar to the fruits: short of it, they
// are slow and small.

import { cross } from '../ecosystemScene/genes.js';
import { blend, fruitColour, fruitShape, leafColour } from '../onePlantScene/colours.js';
import { GENES, bean, bodyOf, eggplant, mutate, typical } from '../onePlantScene/species.js';
import { Field, MOST_FRUITS, PLANTS, PLOTS, TICK_EVERY, near, phAt, plotX, plotY, richAt, warmAt, wetAt } from './field.js';
import { K, N, OLD_K, OLD_N, OLD_P, P, PH, SOIL_NUMBERS, age as ageSoil, freeP, take } from './soil.js';

const { GameObject, Component, Decoration, SpriteRenderer, SpriteSheetRegistry, Transform, rng } = WEED;

export const SPECIES = [eggplant, bean];
const BEANS = 0.35; // of the lines at the start

const STAGES = 12;
const SIZES = 5; // of the pictures of a fruit
/** Where they hang from, from the plant's foot: draw.py puts the caps there. */
const HANG = [[-13, -23], [12, -27], [3, -18], [-21, -17], [20, -19], [-5, -33]];
// As in One Plant: the sugar that living, poison and a fruit take. Times in years.
const LIVING = 0.1;
const POISON = 0.3;
const FRUIT_COST = 0.055;
const SWEET_COST = 1.4;
const RIPENS = 0.12;
const HOLDS = 0.05;
const DIES = 0.12;
const FALLS = 20; // how many a year of a plant's ripe ones fall
const FLOWERS = 24; // how soon it flowers again: times a year
// What it takes of the soil: nitrogen by the sugar it makes, and phosphorus and potassium with each fruit.
const TAKES_N = 0.32;
const FRUIT_TAKES = [0.012, 0.022, 0.032];
const FIX_COST = 0.22; // of its sugar, for one that takes all its nitrogen from the air
const PALE = 0xe9dc8a;
const SEEDS = 6; // of a fruit, that may come to something
const SPROUTS = 0.6; // the chance that one that finds a bare plot sprouts
const FAR = 3; // plots that a seed goes
const CARRIED = 0.06; // the chance that the wind takes it much farther
const CARRIED_FAR = 40;
const BLOOM = 0.16;
const UNRIPE = 0x9ccf4e;
const DRY = 0xb89058;

export class PlantState extends Component {
  static ARRAY_SCHEMA = {
    plot: Int32Array,
    age: Float32Array, // years
    life: Float32Array, // 0 to 1: how much of its full size it has
    grown: Float32Array, // its fruits, 0 to 1; under BLOOM, flowers
    ripe: Float32Array, // 0 to 1, and on until they fall
    hangs: Uint8Array, // how many it has
    stage: Uint8Array, // the picture it wears, plus 1
    look: Uint8Array, // the one its fruits wear, plus 1
    generation: Uint16Array,
    species: Uint8Array, // of SPECIES
    pale: Uint8Array, // 0 to 4: how short of nitrogen it looks
    // What is in it, that goes back to the soil:
    holdsN: Float32Array,
    holdsP: Float32Array,
    holdsK: Float32Array,
    // How much of what it needs it had at its last tick, 0 to 1 each (the panel shows it):
    hasN: Float32Array,
    hasP: Float32Array,
    hasK: Float32Array,
    hasPh: Float32Array,
    // From its genes, where it stands:
    makes: Float32Array, // the sugar a year that its leaves make on good soil
    needsN: Float32Array,
    needsP: Float32Array,
    needsK: Float32Array,
    ph: Float32Array,
    phStands: Float32Array,
    fixes: Float32Array,
    rock: Float32Array, // the pH its plot goes back to
    poison: Float32Array, // the share of it that goes to poison
    sweet: Float32Array,
    adult: Float32Array,
    old: Float32Array,
    cost: Float32Array, // the sugar of one fruit
    fruits: Uint8Array, // how many at a time
    size: Float32Array,
    fruitSize: Float32Array,
    full: Float32Array, // that of the fruits it has now, by their potassium
    shape: Uint8Array,
    leafTint: Uint32Array,
    fruitTint: Uint32Array,
  };
}

const next = new Uint8Array(GENES);
const body = {};
/** Ids of the pictures, looked up once a thread. */
let pictures = null;
function lookUp() {
  const id = (name) => SpriteSheetRegistry.getTextureId(`field_${name}`);
  pictures = { flower: id('flower'), fruit: [0, 1, 2].map((shape) => Array.from({ length: SIZES }, (_, s) => id(`fruit${shape}${s}`))) };
}

export class Plant extends GameObject {
  static components = [SpriteRenderer, PlantState];
  static isStatic = true;
  static tickInterval = TICK_EVERY;
  static pace = 1;

  /** Its plot is taken already, and its genome is in `next`. */
  static onSpawned(i, { plot = 0, age = 0, generation = 1, species = 0 } = {}) {
    const S = PlantState;
    Field.genes.set(next, (i - this.startIndex) * GENES);
    bodyOf(SPECIES[species], next, body);
    const x = Transform.x[i];
    const y = Transform.y[i];
    const warm = warmAt(x, y) - body.warm;
    const wet = wetAt(x, y) - body.wet;
    S.plot[i] = plot;
    S.age[i] = age * body.old;
    S.life[i] = Math.min(1, 0.05 + (age * body.old) / body.adult);
    S.grown[i] = S.ripe[i] = S.hangs[i] = S.stage[i] = S.look[i] = 0;
    S.generation[i] = generation;
    S.species[i] = species;
    S.pale[i] = S.holdsN[i] = S.holdsP[i] = S.holdsK[i] = 0;
    S.hasN[i] = S.hasP[i] = S.hasK[i] = S.hasPh[i] = 1;
    for (const trait of ['needsN', 'needsP', 'needsK', 'ph', 'phStands', 'fixes']) S[trait][i] = body[trait];
    S.rock[i] = phAt(x, y);
    S.makes[i] = body.vigour * Math.exp(-(warm * warm + wet * wet) / (2 * body.stands * body.stands));
    S.poison[i] = POISON * body.poison;
    S.sweet[i] = body.sweet;
    S.adult[i] = body.adult;
    S.old[i] = body.old;
    S.cost[i] = FRUIT_COST * body.fruitSize * (0.5 + SWEET_COST * body.sweet);
    S.fruits[i] = Math.min(MOST_FRUITS, Math.max(1, Math.round(body.fruits)));
    S.size[i] = body.size;
    S.fruitSize[i] = body.fruitSize;
    S.shape[i] = fruitShape(body);
    S.leafTint[i] = leafColour(body);
    S.fruitTint[i] = fruitColour(body);
    SpriteRenderer.setAnchor(i, 0.5, 60 / 64);
    SpriteRenderer.setScale(i, body.size);
    SpriteRenderer.setTint(i, S.leafTint[i]);
    SpriteRenderer.setAlpha(i, 1);
    wear(i);
    Field.who.store(i + 2, plot);
  }

  static onDespawned(i) {
    shed(i, PlantState.hangs[i]);
    Field.who.store(0, PlantState.plot[i]);
  }

  static tickAll(list, count, dtRatio) {
    const S = PlantState;
    const { plot, age, life, grown, ripe, hangs, makes, poison, adult, old, cost, fruits, fixes, holdsN, hasN, hasP, hasK, hasPh } = S;
    const { soil } = Field;
    if (pictures === null) lookUp();
    this.pace += (dtRatio - this.pace) * 0.05;
    const years = (this.pace * TICK_EVERY) / 60 / Math.max(1, Field.yearSeconds[0]);
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const at = plot[i] * SOIL_NUMBERS;
      age[i] += years;
      ageSoil(soil, at, years, S.rock[i], age[i] > old[i] ? 0 : fixes[i] * life[i]);
      if (age[i] > old[i] || life[i] <= 0) {
        // Dry, then gone: what was in it goes back to the soil.
        if (age[i] > old[i] + DIES || life[i] <= 0) {
          soil[at + OLD_N] += holdsN[i];
          soil[at + OLD_P] += S.holdsP[i];
          soil[at + OLD_K] += S.holdsK[i];
          this.despawn(i);
          continue;
        }
        if (hangs[i] > 0) fall(i, plot[i], hangs[i]);
        SpriteRenderer.setTint(i, blend(S.leafTint[i], DRY, Math.min(1, ((age[i] - old[i]) / DIES) * 1.4)));
        continue;
      }
      const ph = soil[at + PH] - S.ph[i];
      hasPh[i] = Math.exp(-(ph * ph) / (2 * S.phStands[i] * S.phStands[i]));
      hasN[i] = Math.min(1, fixes[i] + soil[at + N] / S.needsN[i]);
      hasP[i] = Math.min(1, (soil[at + P] * freeP(soil[at + PH])) / S.needsP[i]);
      hasK[i] = Math.min(1, soil[at + K] / S.needsK[i]);
      const made = makes[i] * (0.25 + 0.75 * life[i]) * hasPh[i] * (0.15 + 0.85 * hasN[i]);
      const left = made * (1 - poison[i] - FIX_COST * fixes[i]) - LIVING * (0.3 + 0.7 * life[i]);
      // Its nitrogen: some from the air, if it can, and the rest from the soil.
      const wants = TAKES_N * made * years;
      holdsN[i] += wants * fixes[i] + take(soil, at, N, wants * (1 - fixes[i]));
      fade(i);
      if (life[i] < 1 || left <= 0) {
        life[i] = Math.max(0, Math.min(1, life[i] + ((left * 2.33) / adult[i]) * years));
        wear(i);
        continue;
      }
      if (hangs[i] === 0) {
        // No more flowers than it has time to ripen, nor than its phosphorus is for.
        const n = Math.round(fruits[i] * hasP[i]);
        if (n > 0 && age[i] < old[i] - 0.2 && rng() < years * FLOWERS) flower(i, n, at);
      } else if (grown[i] < 1) {
        const speed = 0.25 + 0.75 * hasK[i];
        grown[i] = Math.min(1, grown[i] + Math.min((left * years * speed) / (cost[i] * hangs[i]), years * 5));
        dress(i);
      } else {
        ripe[i] += years / RIPENS;
        if (ripe[i] > 1 + HOLDS / RIPENS) {
          if (rng() < years * FALLS) fall(i, plot[i], 1);
        } else dress(i);
      }
    }
  }
}

/** Short of nitrogen, its leaves are pale. */
function fade(i) {
  const { pale, hasN, leafTint } = PlantState;
  const now = Math.round((1 - hasN[i]) * 4);
  if (now === pale[i]) return;
  pale[i] = now;
  SpriteRenderer.setTint(i, blend(leafTint[i], PALE, now * 0.2));
}

/** The plant's picture: how grown it is, or with the caps of the fruits it has. */
function wear(i) {
  const { life, grown, hangs, stage, full } = PlantState;
  let now = Math.min(STAGES - 1, Math.floor(life[i] * STAGES));
  if (hangs[i] > 0 && grown[i] >= BLOOM) now = STAGES + (hangs[i] - 1) * 2 + (step(grown[i], full[i]) > 1 ? 1 : 0);
  if (stage[i] === now + 1) return;
  stage[i] = now + 1;
  SpriteRenderer.setSprite(i, NAMES[now]);
}
const NAMES = [
  ...Array.from({ length: STAGES }, (_, k) => `field_plant${k}`),
  ...Array.from({ length: MOST_FRUITS * 2 }, (_, k) => `field_with${(k >> 1) + 1}${k & 1 ? 'b' : 's'}`),
];

/** Which of the pictures of a fruit, by its size. */
const step = (grown, size) => {
  const s = Math.floor(Math.sqrt((grown - BLOOM) / (1 - BLOOM)) * (0.45 + 0.55 * size) * SIZES);
  return s < SIZES ? s : SIZES - 1;
};

/** n flowers open, and it takes from its plot, at `at`, what their fruits will need. */
function flower(i, n, at) {
  const { hangs, grown, ripe, look, size, holdsN, holdsP, holdsK, hasK, fruitSize, full } = PlantState;
  full[i] = fruitSize[i] * (0.6 + 0.4 * hasK[i]);
  const row = (i - Plant.startIndex) * MOST_FRUITS;
  const x = Transform.x[i];
  const y = Transform.y[i];
  const s = size[i];
  let got = 0;
  for (; got < n; got++) {
    const [dx, dy] = HANG[got];
    // In front of the leaves of its plant, whose picture sorts by its lower edge.
    const id = Decoration.spawn({
      x: x + dx * s, y: y + dy * s, texture: 'field_flower', scaleX: s, scaleY: s, anchorX: 0.5, anchorY: 0.3, sortOffsetY: 6 * s - dy * s,
      tint: blend(0xffffff, PlantState.fruitTint[i], 0.35),
    });
    // The pool is full: it has those it got.
    if (id < 0) break;
    Field.fruits[row + got] = id;
  }
  holdsN[i] += take(Field.soil, at, N, FRUIT_TAKES[0] * got);
  holdsP[i] += take(Field.soil, at, P, FRUIT_TAKES[1] * got);
  holdsK[i] += take(Field.soil, at, K, FRUIT_TAKES[2] * got);
  hangs[i] = got;
  grown[i] = 0.02;
  ripe[i] = 0;
  look[i] = 1;
}

/** Its fruits' picture and colour, where they change. */
function dress(i) {
  const { hangs, grown, ripe, look, shape, full, fruitTint } = PlantState;
  if (grown[i] < BLOOM) return;
  // By size while they grow, and by quarters while they ripen.
  const s = step(grown[i], full[i]);
  const now = 2 + s + SIZES * Math.min(4, Math.floor(ripe[i] * 4));
  if (look[i] === now) return;
  const first = look[i] === 1;
  look[i] = now;
  const row = (i - Plant.startIndex) * MOST_FRUITS;
  const tint = blend(UNRIPE, fruitTint[i], Math.min(1, Math.floor(ripe[i] * 4) / 4));
  for (let k = 0; k < hangs[i]; k++) {
    const id = Field.fruits[row + k];
    if (first) Decoration.setAnchorY(id, 1 / 32);
    Decoration.setTextureId(id, pictures.fruit[shape[i]][s]);
    Decoration.setTint(id, tint);
  }
  wear(i);
}

/** n of its fruits are no more on it, the last ones first. */
function shed(i, n) {
  const row = (i - Plant.startIndex) * MOST_FRUITS;
  for (let k = 0; k < n; k++) Decoration.despawn(Field.fruits[row + --PlantState.hangs[i]]);
}

/** n of its fruits fall: they rot into its plot, and each has seeds. */
function fall(i, plot, n) {
  shed(i, n);
  wear(i);
  Field.fell.add(n);
  const { holdsN, holdsP, holdsK } = PlantState;
  const at = plot * SOIL_NUMBERS;
  const back = (holds, e, old) => {
    const gives = Math.min(holds[i], FRUIT_TAKES[e] * n);
    holds[i] -= gives;
    Field.soil[at + old] += gives;
  };
  back(holdsN, 0, OLD_N);
  back(holdsP, 1, OLD_P);
  back(holdsK, 2, OLD_K);
  // An unripe one has no seeds yet.
  if (PlantState.ripe[i] >= 1) for (let k = 0; k < n * SEEDS; k++) seed(i, plot);
}

/** A seed of plant i, crossed with a neighbour, looks for a bare plot. */
function seed(i, plot) {
  const to = near(plot, rng() < CARRIED ? CARRIED_FAR : FAR, rng);
  if (to < 0 || Field.who.load(to) !== 0 || rng() > SPROUTS || Field.who.compareExchange(0, 1, to) !== 0) return;
  const mother = (i - Plant.startIndex) * GENES;
  const by = near(plot, 1, rng);
  const other = by < 0 ? 0 : Field.who.load(by);
  const { species, generation } = PlantState;
  const father = other > 1 && species[other - 2] === species[i] ? (other - 2 - Plant.startIndex) * GENES : mother;
  mutate(cross(Field.genes, mother, Field.genes, father, next), Field.mutation[0], rng);
  if (Plant.spawnIndex({ x: plotX(to), y: plotY(to), plot: to, generation: generation[i] + 1, species: species[i] }) < 0) Field.who.store(0, to);
  else Field.born.add(1);
}

/** The bare plots go on too: as often as a plant would, what fell there rots and the rain washes it. */
export class Rain extends GameObject {
  static components = [];
  static pace = 1;

  onSpawned() {
    this.plot = 0;
  }

  tick(dtRatio) {
    Rain.pace += (dtRatio - Rain.pace) * 0.05;
    const years = (Rain.pace * TICK_EVERY) / 60 / Math.max(1, Field.yearSeconds[0]);
    const until = Math.min(PLOTS, this.plot + Math.ceil(PLOTS / TICK_EVERY));
    for (; this.plot < until; this.plot++) {
      if (Field.who.load(this.plot) === 0) ageSoil(Field.soil, this.plot * SOIL_NUMBERS, years, phAt(plotX(this.plot), plotY(this.plot)), 0);
    }
    if (this.plot === PLOTS) this.plot = 0;
  }
}

/** Sows the field as the scene starts, some thousands of plants a frame: of every age, and each patch with a line of its own. */
export class Sower extends GameObject {
  static components = [];

  onSpawned() {
    this.plot = 0;
  }

  tick() {
    const patches = Math.max(3, Math.round(PLOTS / 500));
    const until = Math.min(PLOTS, this.plot + 4000);
    for (; this.plot < until; this.plot++) {
      const plot = this.plot;
      const x = plotX(plot);
      const y = plotY(plot);
      const at = plot * SOIL_NUMBERS;
      for (let e = 0; e < 3; e++) {
        Field.soil[at + e] = richAt(x, y, e) * (0.8 + 0.4 * rng());
        Field.soil[at + OLD_N + e] = 0.1 * rng();
      }
      Field.soil[at + PH] = phAt(x, y);
      if (rng() > PLANTS / PLOTS) continue;
      const { genes, species } = founder(patchOf(x, y, patches));
      next.set(genes);
      mutate(next, 0.08, rng);
      Field.who.store(1, plot);
      if (Plant.spawnIndex({ x, y, plot, species, age: rng() * 0.95 }) >= 0) Field.sown.add(1);
    }
    if (this.plot < PLOTS) return;
    Rain.spawn();
    this.despawn();
  }
}

const centres = [];
const founders = new Map();

/** The nearest of the patches' middles. */
function patchOf(x, y, patches) {
  while (centres.length < patches) centres.push([rng() * plotX(PLOTS - 1), rng() * plotY(PLOTS - 1)]);
  let best = 0;
  let least = Infinity;
  for (let p = 0; p < patches; p++) {
    const d = (centres[p][0] - x) ** 2 + (centres[p][1] - y) ** 2;
    if (d < least) [best, least] = [p, d];
  }
  return best;
}

/** A line that has been in its patch for a time: of some that could be, the one that does best there. */
function founder(patch) {
  if (!founders.has(patch)) {
    const [x, y] = centres[patch];
    const species = rng() < BEANS ? 1 : 0;
    let best = null;
    let most = -1;
    for (let tries = 0; tries < 12; tries++) {
      const genes = typical(new Uint8Array(GENES));
      for (let k = 0; k < 20; k++) mutate(genes, 0.4, rng);
      bodyOf(SPECIES[species], genes, body);
      const [warm, wet, ph] = [warmAt(x, y) - body.warm, wetAt(x, y) - body.wet, phAt(x, y) - body.ph];
      const does = body.vigour * Math.exp(-(warm * warm + wet * wet) / (2 * body.stands ** 2) - (ph * ph) / (2 * body.phStands ** 2));
      if (does > most) [best, most] = [genes, does];
    }
    founders.set(patch, { genes: best, species });
  }
  return founders.get(patch);
}

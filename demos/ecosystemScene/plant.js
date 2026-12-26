// plant.js: the plants. One stands on a plot of soil. Its leaves make sugar out of the air and the light, as much as the
// weather, the soil and its genes let them; living and poison take their part, and what is left goes to more leaves while it
// is young and to its fruits when it is adult. A sweeter fruit takes more of that sugar, not more of the soil.
//
// What it lacks most of is what holds it back (nutrients.js). Nitrogen makes its leaves, and with them its sugar: short of it, it
// is slow and pale. Phosphorus makes its flowers: short of it, they are few. Potassium takes the sugar to the fruits: short of
// it, they are slow and small. In the cold it sleeps, and in more cold than it stands it dies.
//
// A plant is a sprite that never moves, and each of its fruits a decoration. It thinks once a second and nothing is
// animated: a ripe fruit falls and is gone, rots into its plot, and its seeds lie on the plots nearby until one can sprout
// (Rain). What species it is, nothing here asks: its card says it all (species.js).

import { Census } from './census.js';
import { Clock, yearsIn } from './clock.js';
import { FALLS, MOST_FRUITS, PICTURES, SCALE, SHAPES, SIZES, STAGES, blend, fruitColour, fruitPicture, leafColour } from './flora.js';
import { Genomes, apart, cross } from './genes.js';
import { FLORA } from './herbarium.js';
import { walkable } from './land.js';
import { FIXING_SOURS, K, N, NUMBERS, P, PH, age as ageSoil, freeP, take } from './nutrients.js';
import { Start } from './options.js';
import { MAX_PLANTS, PLANTS_EVERY } from './params.js';
import { FRUIT_TAKES, GENE_RULES, PLANT_RULES as R } from './rules.js';
import {
  PLOTS, Soil, castShade, dim, dropSeed, feed, has, leavePlot, lives, near, placeOf, plantOn, plotX, plotY, recycle, standOn, takePlot, tiredOf, warmOf, wetOf,
} from './soil.js';
import { GENES, along, bodyOf, mutate } from './species.js';

const { GameObject, Component, SharedResource, Decoration, SpriteRenderer, SpriteSheetRegistry, Transform, rng } = WEED;

const TICK_EVERY = PLANTS_EVERY;
/** Its fruits are flowers until they are this much grown. */
const BLOOM = 0.16;
/** Bitten, or starved, down to this much of its leaves, it has nothing left to hold its flowers and fruits up. */
const HOLDS_UP = 0.75;
const UNRIPE = 0x9ccf4e;
const DRY = 0xb89058;
const PALE = 0xe9dc8a;
const ASLEEP = 0xc08a4a;
/** With this much warmth to spare the leaves turn, once the summer is past its middle; and with this much, they are gone. */
const TURNS = 0.24;
const BARE = 0.08;

/** Each plant's fruits: the ids of their decorations, a row a plant. */
export class Fruits extends SharedResource {
  static schema = { ids: { type: Int32Array, length: MAX_PLANTS * MOST_FRUITS } };
}

export class PlantState extends Component {
  static ARRAY_SCHEMA = {
    seat: Int32Array, // its place in its pool: a save gives it another, and this says which one it had (comeBack.js)
    species: Uint8Array, // of FLORA
    plot: Int32Array,
    line: Uint16Array, // its generation
    age: Float32Array, // years
    life: Float32Array, // 0 to 1: how much of its full size it has
    dies: Float32Array, // years since it died on its feet; 0: it lives
    grown: Float32Array, // its fruits, 0 to 1; under BLOOM, flowers
    ripe: Float32Array, // 0 to 1, and on until they fall
    hangs: Uint8Array, // how many it has
    taken: Uint8Array, // of them, those somebody ate since its last tick
    full: Float32Array, // the size of the fruits it has now, by their potassium
    stage: Uint8Array, // the picture it wears, plus 1
    look: Uint8Array, // the one its fruits wear, plus 1; 0 with any on it: they are to be hung yet
    faded: Uint8Array, // how pale and how asleep it looks
    leaves: Uint8Array, // 0: green; 1: they turn; 2: it has none (of those that shed them)
    // What of the soil is in it, and goes back to it:
    holdsN: Float32Array,
    holdsP: Float32Array,
    holdsK: Float32Array,
    // How much of what it needs it had at its last tick, 0 to 1 each (the panel shows it):
    hasN: Float32Array,
    hasP: Float32Array,
    hasK: Float32Array,
    hasPh: Float32Array,
    hasWarm: Float32Array,
    hasWet: Float32Array,
    hasLight: Float32Array,
    // From its genes:
    warm: Float32Array,
    wet: Float32Array,
    stands: Float32Array,
    vigour: Float32Array,
    adult: Float32Array,
    old: Float32Array,
    size: Float32Array,
    poison: Float32Array, // 0 to 1
    fruits: Uint8Array, // how many at a time
    fruitSize: Float32Array,
    sweet: Float32Array,
    needsN: Float32Array,
    needsP: Float32Array,
    needsK: Float32Array,
    ph: Float32Array,
    phStands: Float32Array,
    fixes: Float32Array,
    frost: Float32Array,
    keeps: Float32Array,
    shade: Float32Array,
    shape: Uint8Array, // of its fruit's picture
    place: Uint8Array, // who gets to it: soil.js's placeOf
    luxury: Float32Array, // 0 to 1: how much of what is good to have it has
    leafTint: Uint32Array,
    fruitTint: Uint32Array,
  };
}

/** The columns its card fills by the same name. */
const FROM_CARD = [
  'warm', 'wet', 'stands', 'vigour', 'adult', 'old', 'size', 'poison', 'fruitSize', 'sweet', 'needsN', 'needsP', 'needsK', 'ph', 'phStands',
  'fixes', 'frost', 'keeps', 'shade',
];

/** The genome of the next plant to spawn on this thread, and the body it makes. */
export const next = new Uint8Array(GENES);
const body = {};
/** Ids of the pictures of the fruits, looked up once a thread. */
let pictures = null;
function lookUp() {
  const id = (name) => SpriteSheetRegistry.getTextureId(`flora_${name}`);
  pictures = Array.from({ length: SHAPES }, (_, shape) => Array.from({ length: SIZES }, (_, s) => id(`fruit${shape}${s}`)));
}

/** What a plant is the better for in any place, and has to be paid for in sugar: and the same for one that asks for little. */
const GOOD = ['stands', 'phStands', 'shade', 'keeps', 'old', 'vigour'];
const LACKS = ['adult', 'needsN', 'needsP', 'needsK'];
function luxuryOf(traits, has) {
  let sum = 0;
  for (const trait of GOOD) sum += along(traits[trait], has[trait]);
  for (const trait of LACKS) sum += 1 - along(traits[trait], has[trait]);
  return sum / (GOOD.length + LACKS.length);
}

const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Plant extends GameObject {
  static components = [SpriteRenderer, PlantState];
  static isStatic = true;
  static serializable = true;
  static tickInterval = TICK_EVERY;
  /** The frames' dtRatio, smoothed (each logic worker its own). */
  static pace = 1.01;

  /** Its plot is taken already, and its genome is in `next`. */
  static onSpawned(i, { plot = 0, species = 0, line = 1, age = 0 } = {}) {
    const S = PlantState;
    Genomes.plants.set(next, (i - this.startIndex) * GENES);
    bodyOf(FLORA[species], next, 0, body);
    for (const trait of FROM_CARD) S[trait][i] = body[trait];
    S.seat[i] = i;
    S.species[i] = species;
    S.plot[i] = plot;
    S.place[i] = placeOf(plot);
    S.line[i] = line;
    S.age[i] = age * body.old;
    S.life[i] = Math.min(1, 0.05 + S.age[i] / body.adult);
    S.dies[i] = S.grown[i] = S.ripe[i] = S.hangs[i] = S.taken[i] = S.stage[i] = S.look[i] = S.faded[i] = S.leaves[i] = 0;
    S.holdsN[i] = S.holdsP[i] = S.holdsK[i] = 0;
    S.hasN[i] = S.hasP[i] = S.hasK[i] = S.hasPh[i] = S.hasWarm[i] = S.hasWet[i] = S.hasLight[i] = 1;
    S.luxury[i] = luxuryOf(FLORA[species].traits, body);
    S.fruits[i] = Math.min(MOST_FRUITS, Math.max(1, Math.round(body.fruits)));
    S.shape[i] = fruitPicture(body, FLORA[species]);
    S.leafTint[i] = leafColour(body);
    S.fruitTint[i] = fruitColour(body);
    SpriteRenderer.setAnchor(i, 0.5, 0.9);
    SpriteRenderer.setScale(i, body.size * SCALE);
    SpriteRenderer.setTint(i, S.leafTint[i]);
    SpriteRenderer.setAlpha(i, 1);
    wear(i);
    standOn(plot, i);
  }

  static onDespawned(i) {
    shed(i, PlantState.hangs[i]);
    Soil.was[PlantState.plot[i]] = PlantState.species[i] + 1;
    leavePlot(PlantState.plot[i]);
  }

  static tickAll(list, count, dtRatio) {
    const S = PlantState;
    const { plot, age, life, dies, grown, ripe, hangs, taken, size, poison, fixes, holdsN, hasN, hasP, hasK, hasPh, hasWarm, hasWet, hasLight } = S;
    const { ground } = Soil;
    if (pictures === null) lookUp();
    this.pace += (dtRatio - this.pace) * 0.05;
    const years = yearsIn((this.pace * TICK_EVERY) / 60);
    const warmer = Clock.warmer[0];
    const growth = Start.growth[0];
    // From the middle of the summer on, the days get shorter.
    const waning = Clock.year[0] % 1 > 0.35;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const at = plot[i] * NUMBERS;
      const warmth = warmOf(plot[i]) + warmer;
      age[i] += years;
      const card = FLORA[S.species[i]];
      ageSoil(ground, at, years, warmth, dies[i] > 0 ? 0 : (fixes[i] * FIXING_SOURS + (card.sours ?? 0)) * life[i]);
      if (card.tall === true && dies[i] === 0 && life[i] > 0.35) castShade(plot[i], life[i] * 235);
      if (card.rots === true) {
        // What the light is to the rest.
        hasLight[i] = Math.min(1, recycle(plot[i], Math.min(0.5, R.recycles * life[i] * years)) / R.litter);
      } else hasLight[i] = 1 - (Soil.shade[plot[i]] / 255) * (1 - S.shade[i]);
      dim(plot[i]);
      if (hangs[i] > 0 && S.look[i] === 0) hangAgain(i);
      if (taken[i] > 0) {
        shed(i, Math.min(taken[i], hangs[i]));
        taken[i] = 0;
        wear(i);
      }

      if (dies[i] > 0 || life[i] <= 0) {
        // Dry, then gone: what is left in it goes back to the soil. One eaten whole is gone at once.
        dies[i] += years;
        if (dies[i] > R.dies || life[i] <= 0) {
          feed(plot[i], holdsN[i], S.holdsP[i], S.holdsK[i]);
          this.despawn(i);
        } else SpriteRenderer.setTint(i, blend(S.leafTint[i], DRY, Math.min(1, (dies[i] / R.dies) * 1.5)));
        continue;
      }

      // The weather, and what it finds in the soil.
      const short = S.frost[i] - warmth;
      const awake = clamp(-short / 0.09);
      const reach = 2 * S.stands[i] * S.stands[i];
      const dw = warmth - S.warm[i];
      const dr = wetOf(plot[i]) - S.wet[i];
      const dp = ground[at + PH] - S.ph[i];
      hasWarm[i] = Math.exp(-(dw * dw) / reach) * awake;
      hasWet[i] = Math.exp(-(dr * dr) / reach);
      hasPh[i] = Math.exp(-(dp * dp) / (2 * S.phStands[i] * S.phStands[i]));
      hasN[i] = Math.min(1, fixes[i] + ground[at + N] / S.needsN[i]);
      hasP[i] = Math.min(1, (ground[at + P] * freeP(ground[at + PH])) / S.needsP[i]);
      hasK[i] = Math.min(1, ground[at + K] / S.needsK[i]);
      const made = growth * (1 + R.luxury * (0.5 - S.luxury[i])) * S.vigour[i] * size[i] * (0.25 + 0.75 * life[i]) * hasWarm[i] * hasWet[i] * hasPh[i] * hasLight[i] * (0.15 + 0.85 * hasN[i]);
      const costs = R.living * size[i] * (0.3 + 0.7 * life[i]) * (0.1 + 0.9 * awake);
      const left = made * (1 - R.poison * poison[i] - R.fixing * fixes[i]) - costs;
      const wants = R.takesN * made * years;
      holdsN[i] += wants * fixes[i] + take(ground, at, N, wants * (1 - fixes[i]));

      // It grows, or eats itself.
      if (life[i] < 1 || left < 0) life[i] = Math.min(1, life[i] + ((left * 2.33) / (S.adult[i] * size[i])) * years);
      if (short > 0) life[i] -= R.chill * (short / 0.1) * years;
      if (age[i] > S.old[i] || life[i] < 0.02) {
        if (life[i] >= 0.02) Census.old.add(1);
        else if (short > 0) Census.frozen.add(1);
        else Census.withered.add(1);
        life[i] = Math.max(0.02, life[i]);
        dies[i] = years;
        if (hangs[i] > 0) fall(i, hangs[i]);
        continue;
      }
      if (card.sheds !== undefined) turn(i, warmth - S.frost[i], waning);
      fade(i, awake);
      const { blooms = 0.92 } = card;
      if (life[i] < Math.min(HOLDS_UP, blooms) && hangs[i] > 0) fall(i, hangs[i]);
      if (life[i] < blooms || left <= 0) {
        wear(i);
        continue;
      }

      // On a wide land, or in a short year, much goes by between two ticks: it takes it by parts.
      const parts = Math.min(8, Math.ceil(years / 0.04));
      for (let part = 0; part < parts; part++) bear(i, at, left, years / parts);
    }
  }
}

/** Its flowers and its fruits, for so many years; `left` is the sugar it has for them, a year. */
function bear(i, at, left, years) {
  const S = PlantState;
  const { age, grown, ripe, hangs, hasP, hasK } = S;
  if (hangs[i] === 0) {
    // No more flowers than it has time to ripen, nor than its phosphorus is for.
    const n = Math.round(S.fruits[i] * hasP[i]);
    if (n > 0 && age[i] < S.old[i] - 0.2 && rng() < years * R.flowers) flower(i, n, at);
    else wear(i);
  } else if (grown[i] < 1) {
    const each = R.fruit * S.fruitSize[i] * (0.5 + R.sweetness * S.sweet[i]) * hangs[i];
    grown[i] = Math.min(1, grown[i] + Math.min((left * years * (0.25 + 0.75 * hasK[i])) / each, years * 5));
    dress(i);
  } else {
    ripe[i] += years / R.ripens;
    if (ripe[i] > 1 + R.hangs / R.ripens && rng() < years * R.falls) fall(i, 1);
    else dress(i);
  }
}

/** The plant's picture: how grown it is, or with the caps of the fruits it has. */
function wear(i) {
  const { species, life, grown, hangs, stage, full, leaves } = PlantState;
  let now = Math.max(0, Math.min(STAGES - 1, Math.floor(life[i] * STAGES)));
  // A mushroom is its stems from the first.
  if (hangs[i] > 0 && (grown[i] >= BLOOM || FLORA[species[i]].rots) && now > STAGES - 3) now = STAGES + (hangs[i] - 1) * 2 + (sizeOf(grown[i], full[i]) > 1 ? 1 : 0);
  if (leaves[i] > 0) now = FALLS + ((leaves[i] - 1) * STAGES) / 2 + (Math.min(now, STAGES - 1) >> 1);
  if (stage[i] === now + 1) return;
  stage[i] = now + 1;
  SpriteRenderer.setSprite(i, PICTURES[species[i]][now]);
}

/** Its leaves turn as the cold comes, and fall; and the spring gives it others. `spare`: how much warmer it is than it needs. */
function turn(i, spare, waning) {
  const { leaves } = PlantState;
  const now = spare < BARE ? 2 : waning && spare < TURNS ? 1 : 0;
  if (now === leaves[i]) return;
  leaves[i] = now;
  PlantState.faded[i] = 255;
  wear(i);
}

/** Short of nitrogen its leaves are pale, and in the cold they are brown. */
function fade(i, awake) {
  const { faded, hasN, leafTint, leaves } = PlantState;
  if (leaves[i] > 0) {
    // Each its own colour, of those of its kind; and its bare wood, the wood's.
    if (faded[i] !== 255) return;
    faded[i] = 254;
    const [a, b] = FLORA[PlantState.species[i]].sheds;
    SpriteRenderer.setTint(i, leaves[i] === 2 ? 0xffffff : blend(a, b, (Math.imul(i, 0x9e3779b1) >>> 16) / 65536));
    return;
  }
  const pale = Math.round((1 - hasN[i]) * 4);
  const asleep = Math.round((1 - awake) * 4);
  const now = pale + asleep * 5;
  if (now === faded[i]) return;
  faded[i] = now;
  SpriteRenderer.setTint(i, blend(blend(leafTint[i], PALE, pale * 0.2), ASLEEP, asleep * 0.21));
}

/** Which of the pictures of a fruit, by its size. */
function sizeOf(grown, full) {
  const s = Math.floor(Math.sqrt((grown - BLOOM) / (1 - BLOOM)) * (0.45 + 0.55 * full) * SIZES);
  return s < SIZES ? s : SIZES - 1;
}

const rowOf = (i) => (i - Plant.startIndex) * MOST_FRUITS;

/** Hangs n flowers on plant i, where its card says they go. Returns how many: fewer, if their pool is full. */
function hang(i, n) {
  const { species, size, fruitTint } = PlantState;
  const { hang: places, bears, flower: big = 1, blossom = 'flower' } = FLORA[species[i]];
  if (bears === null) return n;
  const row = rowOf(i);
  const x = Transform.x[i];
  const y = Transform.y[i];
  const s = size[i] * SCALE;
  // In front of the leaves of its plant, whose picture sorts by its lower edge: the taller, the farther under its foot.
  const front = (4 - 0.17 * Math.min(...places.map(([, up]) => up))) * s;
  for (let k = 0; k < n; k++) {
    const [dx, dy] = places[k];
    const id = Decoration.spawn({
      x: x + dx * s, y: y + dy * s, texture: `flora_${blossom}`, scaleX: s * big, scaleY: s * big, anchorX: 0.5, anchorY: 0.1, sortOffsetY: front - dy * s,
      tint: bears === 'flower' ? fruitTint[i] : blend(0xffffff, fruitTint[i], 0.35),
    });
    if (id < 0) return k;
    Fruits.ids[row + k] = id;
  }
  return n;
}

/** The flowers and fruits it had when it was saved, which come without their decorations. */
function hangAgain(i) {
  const { hangs, look } = PlantState;
  hangs[i] = hang(i, hangs[i]);
  look[i] = 1;
  if (hangs[i] > 0) dress(i);
}

/** n flowers open, and it takes from its plot, at `at`, what their fruits will need. */
function flower(i, n, at) {
  const { hangs, grown, ripe, look, holdsN, holdsP, holdsK, hasK, fruitSize, full } = PlantState;
  const got = hang(i, n);
  holdsN[i] += take(Soil.ground, at, N, FRUIT_TAKES[0] * got);
  holdsP[i] += take(Soil.ground, at, P, FRUIT_TAKES[1] * got);
  holdsK[i] += take(Soil.ground, at, K, FRUIT_TAKES[2] * got);
  hangs[i] = got;
  grown[i] = 0.02;
  ripe[i] = 0;
  look[i] = 1;
  full[i] = fruitSize[i] * (0.6 + 0.4 * hasK[i]);
  wear(i);
}

/** Its fruits' picture and colour, where they change. */
function dress(i) {
  const { species, hangs, grown, ripe, look, shape, full, fruitTint } = PlantState;
  if (grown[i] < BLOOM) return;
  // By size while they grow, and by quarters while they ripen.
  const s = sizeOf(grown[i], full[i]);
  const now = 2 + s + SIZES * Math.min(4, Math.floor(ripe[i] * 4));
  if (look[i] === now) return;
  look[i] = now;
  if (FLORA[species[i]].bears === 'fruit') {
    const row = rowOf(i);
    const tint = blend(FLORA[species[i]].unripe ?? UNRIPE, fruitTint[i], Math.min(1, Math.floor(ripe[i] * 4) / 4));
    for (let k = 0; k < hangs[i]; k++) {
      const id = Fruits.ids[row + k];
      Decoration.setTextureId(id, pictures[shape[i]][s]);
      Decoration.setTint(id, tint);
    }
  }
  wear(i);
}

/** n of its fruits are no more on it, the last ones first. */
function shed(i, n) {
  const { species, hangs, look } = PlantState;
  const drawn = FLORA[species[i]].bears !== null && look[i] !== 0;
  const row = rowOf(i);
  for (let k = 0; k < n; k++) {
    hangs[i]--;
    if (drawn) Decoration.despawn(Fruits.ids[row + hangs[i]]);
  }
}

/** n of its fruits fall: they rot into its plot, and if they were ripe their seeds go about. */
function fall(i, n) {
  const { species, plot, ripe, holdsN, holdsP, holdsK } = PlantState;
  shed(i, n);
  wear(i);
  const gives = [holdsN, holdsP, holdsK].map((holds, e) => {
    const some = Math.min(holds[i], FRUIT_TAKES[e] * n);
    holds[i] -= some;
    return some;
  });
  feed(plot[i], ...gives);
  if (ripe[i] < 1) return;
  for (let k = n * FLORA[species[i]].seeds; k > 0; k--) {
    const to = near(plot[i], rng() < R.carried ? R.far : R.spreads, rng);
    // Most fall where nothing can come of them: no need to make those.
    if (to < 0 || !has(FLORA[species[i]], to) || rng() < 0.4) continue;
    seedOf(i, next);
    dropSeed(to, species[i], next, 0, PlantState.keeps[i], PlantState.line[i] + 1, rng);
  }
}

/** The genome of a seed of plant i, in `out`: a cross with a neighbour of its species, if one is near enough to it, and mutations. */
export function seedOf(i, out) {
  const { species, plot } = PlantState;
  const mother = (i - Plant.startIndex) * GENES;
  const by = near(plot[i], 2, rng);
  const other = by < 0 ? -1 : plantOn(by);
  const father = other >= 0 && species[other] === species[i] ? (other - Plant.startIndex) * GENES : mother;
  const kin = father === mother || apart(Genomes.plants, mother, Genomes.plants, father, GENES) < GENE_RULES.apart;
  return mutate(cross(Genomes.plants, mother, Genomes.plants, kin ? father : mother, out), Clock.mutation[0], rng);
}

// What animals ask of the cards of the plants they see, thousands of times a frame: by species, in plain numbers.
const TALL = Uint8Array.from(FLORA, ({ tall }) => (tall === true ? 1 : 0));
const FRUITS = Uint8Array.from(FLORA, ({ bears }) => (bears === 'fruit' ? 1 : 0));
const TOXIC = Float32Array.from(FLORA, ({ toxic = R.tastes }) => toxic);

/** The energy (rules.js) in the leaves of a plant like j, full grown: what it took to grow them. */
export const leavesOf = (j) => (Math.min(PlantState.adult[j], 0.45) / 2.33) * PlantState.size[j] * 1000;
/** And in one of its fruits, ripe. */
export const fruitOf = (j) => R.fruit * PlantState.fruitSize[j] * (0.5 + R.sweetness * PlantState.sweet[j]) * 1000;

/** The share of plant j's full size that no one who eats like that can take: of a grown tree, all; or all but its lowest leaves. */
export function outOfReach(j, { reaches = false }) {
  if (PlantState.life[j] < 0.3 || TALL[PlantState.species[j]] === 0) return 0;
  return reaches ? 0.7 : 1;
}
/** How much of the good of its leaves gets to one that eats like that (fauna.js): some are for few. */
export const digestible = (j, { gets }) => gets[PlantState.species[j]];
/** Whether it has a ripe fruit for the taking, or for who eats `seeds`, a head of them. */
export function offers(j, { seeds = false }) {
  const { species, hangs, taken, ripe, dies } = PlantState;
  return hangs[j] > taken[j] && ripe[j] >= 1 && dies[j] === 0 && (seeds || FRUITS[species[j]] === 1);
}
/** 0 to 1: the poison in its fruit. */
export const fruitPoison = (j) => PlantState.poison[j] * TOXIC[PlantState.species[j]];

/** What the last bite took of nitrogen, phosphorus and potassium: they go on in who bit. */
export const bitten = new Float32Array(3);

/**
 * An animal's bite, from any logic worker: takes up to `energy` of the leaves of plant j there and then, but for `spares` of its
 * full size, and returns how much. The plant sees to the rest at its next tick, and dies if nothing is left. Two bites of the
 * same instant on two workers may count as one.
 */
export function biteLeaves(j, energy, spares) {
  const { life, holdsN, holdsP, holdsK } = PlantState;
  const all = leavesOf(j) * life[j];
  if (all <= 0) return 0;
  const got = Math.max(0, Math.min(all * (1 - spares / life[j]), energy));
  const part = got / all;
  holdsN[j] -= bitten[0] = holdsN[j] * part;
  holdsP[j] -= bitten[1] = holdsP[j] * part;
  holdsK[j] -= bitten[2] = holdsK[j] * part;
  life[j] *= 1 - part;
  if (life[j] < 0.03) {
    life[j] = 0;
    Census.eaten.add(1);
  }
  return got;
}

/** An animal takes a ripe fruit off plant j. Returns its energy. */
export function biteFruit(j) {
  const { taken, holdsN, holdsP, holdsK } = PlantState;
  taken[j]++;
  holdsN[j] -= bitten[0] = Math.min(holdsN[j], FRUIT_TAKES[0]);
  holdsP[j] -= bitten[1] = Math.min(holdsP[j], FRUIT_TAKES[1]);
  holdsK[j] -= bitten[2] = Math.min(holdsK[j], FRUIT_TAKES[2]);
  return fruitOf(j);
}

/** The years between two passes of the Rain over a plot. */
const PASS = TICK_EVERY;

/**
 * Goes over every plot as often as a plant would, one of these pinned to each logic worker, with a share of them: on the bare
 * ones what lies there rots and the rain washes it, and a seed that waits there sprouts when the weather is right for it.
 */
export class Rain extends GameObject {
  static components = [];

  onSpawned({ part = 0, parts = 1 } = {}) {
    // Plain fields: a pinned entity lives on one worker.
    this.first = Math.floor((PLOTS * part) / parts);
    this.end = Math.floor((PLOTS * (part + 1)) / parts);
    this.plot = this.first;
    this.pace = 1;
  }

  tick(dtRatio) {
    this.pace += (dtRatio - this.pace) * 0.05;
    const years = yearsIn((this.pace * PASS) / 60);
    const warmer = Clock.warmer[0];
    const until = Math.min(this.end, this.plot + Math.ceil((this.end - this.first) / PASS));
    for (; this.plot < until; this.plot++) {
      const plot = this.plot;
      if (!lives(plot)) continue;
      const bare = Soil.who.load(plot) === 0;
      if (bare) {
        ageSoil(Soil.ground, plot * NUMBERS, years, warmOf(plot) + warmer, 0);
        dim(plot);
      }
      // In time it forgets who stood there.
      if (Soil.was[plot] !== 0 && rng() < years * R.forgets) Soil.was[plot] = 0;
      if (Soil.seed[plot] === 0) continue;
      Soil.seedYears[plot] -= years;
      if (Soil.seedYears[plot] <= 0) Soil.seed[plot] = 0;
      else if (bare && rng() < years * R.sprouts) sprout(plot, warmOf(plot) + warmer);
    }
    if (this.plot >= this.end) this.plot = this.first;
  }
}

/** The seed on a bare plot sprouts, if it can live there now. */
function sprout(plot, warmth) {
  const species = Soil.seed[plot] - 1;
  if (warmth < FLORA[species].traits.frost[1]) return;
  const from = plot * GENES;
  for (let g = 0; g < GENES; g++) next[g] = Soil.seedGenes[from + g];
  bodyOf(FLORA[species], next, 0, body);
  // Too cold yet: it waits.
  if (warmth < body.frost + 0.07) return;
  if (suits(body, plot, warmth) < 0.22) {
    // Not a place for it: most of those that try are lost.
    Soil.seedYears[plot] -= 0.4;
    return;
  }
  // Those of its own round it left the soil full of what lives on them: most of its seeds are lost there, and others' are not.
  if (rng() < tiredOf(plot, species, PlantState.species) * R.tires) {
    Soil.seed[plot] = 0;
    return;
  }
  if (!roots(species, plot)) {
    // Its plot is dry, but not just there.
    Soil.seed[plot] = 0;
    return;
  }
  if (!takePlot(plot)) return;
  if (Plant.spawnIndex({ x: plotX(plot), y: plotY(plot), plot, species, line: Soil.seedLine[plot] }) < 0) {
    // No room for more plants: it waits.
    leavePlot(plot);
    return;
  }
  Soil.seed[plot] = 0;
  Census.sprouted.add(1);
}

/** Whether just where a plant of that species would stand on a plot there is what it wants: a plot may be half in the sea. */
function roots(species, plot) {
  const { floats, rocky } = FLORA[species];
  return floats === true || rocky === true || walkable(plotX(plot), plotY(plot));
}

/** 0 to 1: how well a plant of that body does on a plot at that warmth, but for what the soil feeds it. */
export function suits(of, plot, warmth) {
  const dw = warmth - of.warm;
  const dr = wetOf(plot) - of.wet;
  const dp = Soil.ground[plot * NUMBERS + PH] - of.ph;
  const light = 1 - (Soil.shade[plot] / 255) * (1 - of.shade);
  return light * Math.exp(-(dw * dw + dr * dr) / (2 * of.stands * of.stands) - (dp * dp) / (2 * of.phStands * of.phStands));
}

/** The genome is in `next`: a plant of it on a plot that is free, `age` of its life along. Whether there was room. */
export function plantAt(plot, species, age) {
  if (!roots(species, plot) || !takePlot(plot)) return false;
  if (Plant.spawnIndex({ x: plotX(plot), y: plotY(plot), plot, species, age }) >= 0) return true;
  leavePlot(plot);
  return false;
}

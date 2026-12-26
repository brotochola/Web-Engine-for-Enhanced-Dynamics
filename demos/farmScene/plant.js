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
// (Rain). What species it is, nothing here asks: its card says it all (species.js, crops.js). How well it was looked after is
// kept as it grows (`care`), and says how good its fruit is.

import { Clock, YEAR_DAYS } from './clock.js';
import { FLORA, sugarOf } from './crops.js';
import { FALLS, MOST_FRUITS, PICTURES, SCALE, SHAPES, SIZES, STAGES, blend, fruitColour, fruitPicture, leafColour } from './flora.js';
import { Genomes, apart, cross } from './genes.js';
import { walkable } from './land.js';
import { FIXING_SOURS, K, N, NUMBERS, P, PH, age as ageSoil, freeP } from './nutrients.js';
import { MAX_PLANTS, PLANTS_EVERY } from './params.js';
import { FRUIT_TAKES, GENE_RULES, PLANT_RULES as R } from './rules.js';
import {
  PLOTS, Soil, castShade, dim, dropSeed, dry, feed, feedRound, free, has, leavePlot, lives, near, plantOn, plotX, plotY, reachOf, recycle, standOn, takeUp,
  tiredOf, warmOf, wetOf,
} from './soil.js';
import { GENES, along, bodyOf, mutate } from './species.js';
import { Weather } from './weather.js';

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
    seat: Int32Array, // its place in its pool: a save gives it another, and this says which one it had (saves.js)
    seen: Float64Array, // the year of its last tick
    species: Uint8Array, // of FLORA
    plot: Int32Array,
    line: Uint16Array, // its generation
    age: Float32Array, // years
    life: Float32Array, // 0 to 1: how much of its full size it has
    dies: Float32Array, // years since it died on its feet; 0: it lives
    grown: Float32Array, // its fruits, 0 to 1; under BLOOM, flowers
    ripe: Float32Array, // 0 to 1, and on until they fall
    hangs: Uint8Array, // how many it has
    bloomed: Uint8Array, // the last season it flowered in, of those there have been, and 1
    fell: Uint16Array, // the last autumn its leaves fell, and 1
    care: Float32Array, // 0 to 1: how much of what it needs it has had while it grew, of late
    strain: Uint8Array, // of whose seed it is (strains.js); 0: nobody's
    sown: Uint8Array, // 1: you sowed it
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

  /** Its genome is in `next`. */
  static onSpawned(i, { plot = 0, species = 0, line = 1, age = 0, strain = 0, sown = 0 } = {}) {
    const S = PlantState;
    Genomes.plants.set(next, (i - this.startIndex) * GENES);
    bodyOf(FLORA[species], next, 0, body);
    for (const trait of FROM_CARD) S[trait][i] = body[trait];
    S.seat[i] = i;
    S.species[i] = species;
    S.plot[i] = plot;
    S.seen[i] = Clock.year[0];
    S.strain[i] = strain;
    S.sown[i] = sown;
    S.care[i] = 1;
    S.line[i] = line;
    S.age[i] = age * body.old;
    S.life[i] = Math.min(1, 0.05 + S.age[i] / body.adult);
    S.dies[i] = S.grown[i] = S.ripe[i] = S.hangs[i] = S.bloomed[i] = S.fell[i] = S.stage[i] = S.look[i] = S.faded[i] = S.leaves[i] = 0;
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

  static tickAll(list, count) {
    const S = PlantState;
    const { plot, seen, age, life, dies, hangs, ripe, size, poison, fixes, holdsN, hasN, hasP, hasK, hasPh, hasWarm, hasWet, hasLight, care } = S;
    const { ground } = Soil;
    if (pictures === null) lookUp();
    const now = Clock.year[0];
    const warmer = Clock.warmer[0];
    // From the middle of the summer on, the days get shorter.
    const waning = now % 1 > 0.45;
    const autumns = Math.floor(now - LEAVES_FALL) + 2;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const at = plot[i] * NUMBERS;
      const warmth = warmOf(plot[i]) + warmer;
      const years = now - seen[i];
      seen[i] = now;
      if (hangs[i] > 0 && S.look[i] === 0) hangAgain(i);
      if (years <= 0) continue;
      age[i] += years;
      const card = FLORA[S.species[i]];
      const wide = card.sort === 'wood';
      ageSoil(ground, at, years, warmth, dies[i] > 0 ? 0 : (fixes[i] * FIXING_SOURS + (card.sours ?? 0)) * life[i]);
      if (card.tall === true && dies[i] === 0 && life[i] > 0.35) castShade(plot[i], life[i] * 235);
      if (card.rots === true) {
        // What the light is to the rest.
        hasLight[i] = Math.min(1, recycle(plot[i], Math.min(0.5, R.recycles * life[i] * years)) / R.litter);
      } else hasLight[i] = 1 - (Soil.shade[plot[i]] / 255) * (1 - S.shade[i]);
      dim(plot[i]);

      if (dies[i] > 0) {
        // Dry, then gone: what is left in it goes back to the soil.
        dies[i] += years;
        const gone = (dies[i] * YEAR_DAYS) / R.dies;
        if (gone > 1) {
          feed(plot[i], holdsN[i], S.holdsP[i], S.holdsK[i]);
          this.despawn(i);
        } else SpriteRenderer.setTint(i, blend(S.leafTint[i], DRY, Math.min(1, 0.35 + gone * 1.5)));
        continue;
      }

      // The weather, and what it finds in the soil.
      const short = S.frost[i] - warmth;
      const awake = clamp(-short / 0.09);
      const reach = 2 * S.stands[i] * S.stands[i];
      const dw = warmth - S.warm[i];
      const wetter = Soil.damp[plot[i]] - S.wet[i];
      const dr = wetter > 0 ? Math.max(0, wetter - R.soaked) : wetter;
      const dp = ground[at + PH] - S.ph[i];
      hasWarm[i] = Math.exp(-(dw * dw) / reach) * awake;
      hasWet[i] = Math.exp(-(dr * dr) / reach);
      hasPh[i] = Math.exp(-(dp * dp) / (2 * S.phStands[i] * S.phStands[i]));
      hasN[i] = Math.min(1, fixes[i] + reachOf(plot[i], N, wide) / S.needsN[i]);
      hasP[i] = Math.min(1, (reachOf(plot[i], P, wide) * freeP(ground[at + PH])) / S.needsP[i]);
      hasK[i] = Math.min(1, reachOf(plot[i], K, wide) / S.needsK[i]);
      const made = (1 + R.luxury * (0.5 - S.luxury[i])) * S.vigour[i] * size[i] * (0.25 + 0.75 * life[i]) * hasWarm[i] * hasWet[i] * hasPh[i] * hasLight[i] * (0.15 + 0.85 * hasN[i]);
      const costs = R.living * size[i] * (0.3 + 0.7 * life[i]) * (0.1 + 0.9 * awake);
      const left = made * (1 - R.poison * poison[i] - R.fixing * fixes[i]) - costs;
      // Its leaves take nitrogen as it grows, and some more to keep them.
      const wants = ((card.takes * made) / (S.vigour[i] * S.adult[i])) * (life[i] < 1 ? 1 : R.upkeep) * years;
      holdsN[i] += wants * fixes[i] + takeUp(plot[i], N, wants * (1 - fixes[i]), wide);
      if (awake > 0.5) care[i] += (Math.min(hasN[i], hasP[i], hasK[i], hasWet[i], hasPh[i]) - care[i]) * Math.min(1, (years * 1.6) / S.adult[i] + years * YEAR_DAYS * 0.06);
      if (wide && S.fell[i] !== autumns) {
        if (S.fell[i] !== 0) dropLeaves(i);
        S.fell[i] = autumns;
      }

      // It grows, or eats itself.
      if (life[i] < 1 || left < 0) life[i] = Math.min(1, life[i] + ((left * 2.33) / (S.adult[i] * size[i])) * years);
      if (short > 0) life[i] -= R.chill * (short / 0.1) * years;
      // One that is old finishes the fruit it has.
      if ((age[i] > S.old[i] && (hangs[i] === 0 || ripe[i] >= 1)) || life[i] < 0.02) {
        life[i] = Math.max(0.02, life[i]);
        wither(i);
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
      // Asleep, much goes by between two ticks: it takes it by parts.
      const parts = Math.min(8, Math.ceil(years * YEAR_DAYS * 6));
      for (let part = 0; part < parts && dies[i] === 0; part++) bear(i, left, years / parts, now);
    }
  }
}

/** The year's turn at which the leaves fall. */
const LEAVES_FALL = 0.7;

/** It dies on its feet, and lets go of what it had. */
function wither(i) {
  if (PlantState.hangs[i] > 0) fall(i, PlantState.hangs[i]);
  PlantState.dies[i] = 1e-6;
}

/** What it took is not all for it: part goes back to the ground round it, with its leaves. */
function dropLeaves(i) {
  const { plot, holdsN, holdsP, holdsK } = PlantState;
  const gives = [holdsN, holdsP, holdsK].map((holds) => {
    const some = holds[i] * R.falling;
    holds[i] -= some;
    return some;
  });
  feedRound(plot[i], ...gives);
}

/** Its flowers and its fruits, for so many years; `left` is the sugar it has for them, a year. */
function bear(i, left, years, now) {
  const S = PlantState;
  const { grown, ripe, hangs, hasP, hasK, bloomed, species } = S;
  const card = FLORA[species[i]];
  const days = years * YEAR_DAYS;
  if (hangs[i] === 0) {
    // No more flowers than its phosphorus is for.
    const n = Math.round(S.fruits[i] * hasP[i]);
    const season = Math.floor(now * 4);
    const time = card.flowersIn === undefined || (card.flowersIn.includes(season % 4) && bloomed[i] !== (season & 127) + 1);
    if (n > 0 && time && rng() < days / Math.max(0.12, card.once ? 0.12 : (card.rests ?? 1) * 0.8)) {
      bloomed[i] = (season & 127) + 1;
      flower(i, n);
    } else wear(i);
  } else if (grown[i] < 1) {
    // As sweet and as big as they are, so much longer it takes; and so much sooner, the more sugar it has over.
    const asked = (sugarOf(S.fruitSize[i], S.sweet[i]) * hangs[i]) / card.demand;
    grown[i] = Math.min(1, grown[i] + (days / card.fruit) * Math.min(1.5, ((left / card.surplus) * (0.25 + 0.75 * hasK[i])) / asked));
    dress(i);
  } else {
    ripe[i] += days / card.ripens;
    if (ripe[i] > 1 + card.hangs / card.ripens && rng() < days) {
      fall(i, 1);
      if (hangs[i] === 0 && card.once) wither(i);
    } else dress(i);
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

/** n flowers open, and it takes from the soil what their fruits will need. */
function flower(i, n) {
  const { species, plot, hangs, grown, ripe, look, holdsN, holdsP, holdsK, hasK, fruitSize, full } = PlantState;
  const wide = FLORA[species[i]].sort === 'wood';
  const got = hang(i, n);
  holdsN[i] += takeUp(plot[i], N, FRUIT_TAKES[0] * got * fruitSize[i], wide);
  holdsP[i] += takeUp(plot[i], P, FRUIT_TAKES[1] * got * fruitSize[i], wide);
  holdsK[i] += takeUp(plot[i], K, FRUIT_TAKES[2] * got * fruitSize[i], wide);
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
    const some = Math.min(holds[i], FRUIT_TAKES[e] * n * PlantState.fruitSize[i]);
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

/** 0 to 1000 and more: the energy in one of its fruits, ripe, which is what it is worth. */
export const fruitOf = (j) => 55 * sugarOf(PlantState.fruitSize[j], PlantState.sweet[j]);
/** Whether it has a crop for the taking. */
export const offers = (j) => PlantState.hangs[j] > 0 && PlantState.ripe[j] >= 1 && PlantState.dies[j] === 0;

/** Everything ripe on plant j is picked: how many there were. What was in them of the soil goes with them. */
export function pick(j) {
  const { species, hangs, holdsN, holdsP, holdsK } = PlantState;
  const n = hangs[j];
  shed(j, n);
  [holdsN, holdsP, holdsK].forEach((holds, e) => { holds[j] = Math.max(0, holds[j] - FRUIT_TAKES[e] * n * PlantState.fruitSize[j]); });
  if (FLORA[species[j]].once) PlantState.dies[j] = 1e-6;
  wear(j);
  return n;
}

/** Plant j is taken out: what is in it stays on its plot to rot (`left`), or leaves with who takes it. */
export function uproot(j, left) {
  const { plot, holdsN, holdsP, holdsK } = PlantState;
  if (left) feed(plot[j], holdsN[j], holdsP[j], holdsK[j]);
  Plant.despawn(j);
}

/** Frames between two passes of the Rain over a plot. */
const PASS = TICK_EVERY;

/**
 * Goes over every plot as often as a plant would: the water in it dries or the rain brings more; on the bare ones what lies
 * there rots, and a seed that waits there sprouts when the weather is right for it.
 */
export class Rain extends GameObject {
  static components = [];

  onSpawned() {
    this.plot = 0;
    this.from = Clock.year[0];
    this.years = 0;
  }

  tick() {
    if (this.plot === 0) {
      this.years = Clock.year[0] - this.from;
      this.from = Clock.year[0];
    }
    const { years } = this;
    const until = Math.min(PLOTS, this.plot + Math.ceil(PLOTS / PASS));
    if (years > 0) for (let plot = this.plot; plot < until; plot++) pass(plot, years);
    this.plot = until >= PLOTS ? 0 : until;
  }
}

/** So many years go by on a plot. */
export function pass(plot, years) {
  if (!lives(plot)) return;
  const warmth = warmOf(plot) + Clock.warmer[0];
  dry(plot, years * YEAR_DAYS, warmth, Weather.falls[0]);
  const bare = plantOn(plot) < 0;
  if (bare) {
    ageSoil(Soil.ground, plot * NUMBERS, years, warmth, 0);
    dim(plot);
  }
  // In time it forgets who stood there.
  if (Soil.was[plot] !== 0 && rng() < years * R.forgets) Soil.was[plot] = 0;
  if (Soil.seed[plot] === 0) return;
  Soil.seedYears[plot] -= years;
  if (Soil.seedYears[plot] <= 0) Soil.seed[plot] = 0;
  else if (free(plot) && rng() < years * R.sprouts) sprout(plot, warmth);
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
  Plant.spawnIndex({ x: plotX(plot), y: plotY(plot), plot, species, line: Soil.seedLine[plot] });
  Soil.seed[plot] = 0;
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
export function plantAt(plot, species, age = 0, strain = 0, sown = 0) {
  if (!free(plot) || !roots(species, plot)) return false;
  return Plant.spawnIndex({ x: plotX(plot), y: plotY(plot), plot, species, age, strain, sown }) >= 0;
}

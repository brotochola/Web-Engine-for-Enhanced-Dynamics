// changes.js: what the genes of each species have come to, for the panel: its mean body against the one it began with, its
// mean colour, what it eats and what it dies of.

import { Animal, AnimalState } from './animal.js';
import { AGE, ENDS, FOODS, HUNGER, Web } from './census.js';
import { FAUNA } from './fauna.js';
import { FLORA } from './herbarium.js';
import { Plant, PlantState } from './plant.js';

const { Transform } = WEED;

const percent = (v) => `${Math.round(v * 100)} %`;
const plain = (v) => String(+v.toFixed(v < 10 ? 1 : 0));

/** What is told of the animals: a trait's name, how its value is said, and what is said of a species that has come to have less of it, or more. */
const ANIMAL_TRAITS = {
  weight: ['Weight', null, 'are smaller', 'are bigger'],
  speed: ['Walks at', (v) => `${plain(v / 20)} km/h`, 'are slower', 'are quicker'],
  sprint: ['Runs, of its walk', (v) => `${plain(v)} times`, 'run worse', 'run better'],
  wind: ['Runs for', (v) => `${plain(v)} s`, 'tire sooner', 'run for longer'],
  sight: ['Sees to', (v) => `${plain(v / 4)} m`, 'see less far', 'see farther'],
  digests: ['Gets of its food', percent, 'digest worse', 'digest better'],
  resists: ['Stands poison', percent, 'stand less poison', 'stand more poison'],
  coat: ['Thick fur', percent, 'have thinner coats', 'have thicker coats'],
  moults: ['White in winter', percent, 'turn less white in winter', 'turn whiter in winter'],
  adult: ['Grown at', (v) => `${v.toFixed(2)} years`, 'grow up sooner', 'grow up later'],
  old: ['Lives to', (v) => `${plain(v)} years`, 'live less', 'live longer'],
  litter: ['Young at a time', plain, 'have smaller litters', 'have bigger litters'],
  spares: ['Leaves of a plant', percent, 'strip their plants more', 'spare their plants more'],
  minds: ['Minds a bitter leaf', percent, 'mind bitter leaves less', 'mind bitter leaves more'],
  bold: ['Bold', percent, 'are meeker', 'are bolder'],
  fear: ['Wary', percent, 'are more careless', 'are warier'],
  social: ['Keeps with its own', percent, 'keep more to themselves', 'keep closer together'],
  home: ['Keeps to its home', percent, 'wander more', 'keep nearer home'],
};
const PLANT_TRAITS = {
  size: ['Size', percent, 'are smaller', 'are bigger'],
  vigour: ['Grows', percent, 'grow slower', 'grow faster'],
  adult: ['Grown at', (v) => `${v.toFixed(2)} years`, 'grow up sooner', 'grow up later'],
  old: ['Lives to', (v) => `${plain(v)} years`, 'live less', 'live longer'],
  poison: ['Poison', percent, 'are milder', 'are more poisonous'],
  fruits: ['Fruits at a time', plain, 'bear less fruit', 'bear more fruit'],
  fruitSize: ['Size of its fruit', percent, 'bear smaller fruit', 'bear bigger fruit'],
  sweet: ['Sweet', percent, 'are less sweet', 'are sweeter'],
  warm: ['Likes a warmth of', percent, 'like it colder', 'like it warmer'],
  wet: ['Likes a rain of', percent, 'like it drier', 'like it wetter'],
  frost: ['Sleeps under', percent, 'stand more cold', 'stand less cold'],
  shade: ['Stands the shade', percent, 'stand less shade', 'stand more shade'],
  needsN: ['Wants nitrogen', percent, 'make do with less nitrogen', 'want more nitrogen'],
  ph: ['Likes a pH of', plain, 'like sourer soil', 'like limier soil'],
  keeps: ['Its seeds keep', (v) => `${plain(v)} years`, 'have seeds that keep less', 'have seeds that keep longer'],
};

/** Everybody that is counted, by the place it has in the panel: the animals, and then the plants. */
export const KINDS = [
  ...FAUNA.map((card, species) => ({ card, species, traits: ANIMAL_TRAITS, state: AnimalState, animal: true })),
  ...FLORA.map((card, species) => ({ card, species, traits: PLANT_TRAITS, state: PlantState, animal: false })),
];

/** Plants are so many that one in this many tells. */
const enough = (many) => Math.max(1, Math.floor(many / 20_000));

/** The mean of every trait and colour of each kind, now: { n, traits: {name: value}, tint: [r, g, b], line }. */
export function means() {
  const all = KINDS.map(({ traits }) => ({ n: 0, traits: Object.fromEntries(Object.keys(traits).map((t) => [t, 0])), tint: [0, 0, 0], line: 0 }));
  const add = (kind, i, tint) => {
    const { state, traits } = KINDS[kind];
    const sum = all[kind];
    sum.n++;
    sum.line += state.line[i];
    for (const t in traits) sum.traits[t] += state[t][i];
    for (let c = 0; c < 3; c++) sum.tint[c] += ((tint >> (16 - 8 * c)) & 255) ** 2;
  };
  for (const i of Animal.getAllActive()) if (AnimalState.dead[i] === 0) add(AnimalState.species[i], i, AnimalState.tint[i]);
  const plants = Plant.getAllActive();
  for (let k = 0, step = enough(plants.length); k < plants.length; k += step) {
    const i = plants[k];
    add(FAUNA.length + PlantState.species[i], i, PlantState.leafTint[i]);
  }
  for (const sum of all) {
    if (sum.n === 0) continue;
    for (const t in sum.traits) sum.traits[t] /= sum.n;
    sum.tint = sum.tint.map((v) => Math.sqrt(v / sum.n));
    sum.line /= sum.n;
  }
  return all;
}

/**
 * How kind k has changed from `before` to `now` (of `means`), the most changed trait first:
 * [{ name, was, is, words, much }], where `much` is of all that its card lets it change that way, 0 to 1.
 */
export function changes(k, before, now) {
  const { card, traits } = KINDS[k];
  return Object.entries(traits).map(([t, [name, say, less, more]]) => {
    const [, least, most] = card.traits[t];
    const [was, is] = [before.traits[t], now.traits[t]];
    const d = is - was;
    const tell = say ?? ((v) => weighs(v * card.kilos));
    return { name, was: tell(was), is: tell(is), words: d < 0 ? less : more, much: most > least ? Math.abs(d) / ((most - least) / 2) : 0 };
  }).sort((a, b) => b.much - a.much);
}

/** Web as it is now, to tell what came since. */
export const webNow = () => Object.fromEntries([['fed', FOODS], ['fell', ENDS]].map(([key, wide]) => [key, Int32Array.from({ length: FAUNA.length * wide }, (_, k) => Web[key].load(k))]));

const small = ({ many }) => many.toLowerCase();
/** The few that count the most of a row, in words: `off` is what there was before. */
function mostly(now, off, row, wide, name) {
  const parts = Array.from({ length: wide }, (_, k) => [now[row * wide + k] - off[row * wide + k], k]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]);
  const all = parts.reduce((sum, [n]) => sum + n, 0);
  const top = parts.slice(0, 3).filter(([n]) => n > all * 0.04);
  return top.map(([n, k]) => `${name(k)} ${percent(n / all)}`).join(', ');
}

/** What animal species k eats, and what it dies of, from one `webNow` to another: [name, words], but for what there is nothing of. */
export function livesOff(k, before, now) {
  const food = (f) => (f === FOODS - 1 ? 'worms and grubs' : small(f < FAUNA.length ? FAUNA[f] : FLORA[f - FAUNA.length]));
  const end = (e) => (e === HUNGER ? 'hunger' : e === AGE ? 'old age' : small(FAUNA[e]));
  return [['Eats', mostly(now.fed, before.fed, k, FOODS, food)], ['Dies of', mostly(now.fell, before.fell, k, ENDS, end)]].filter(([, words]) => words !== '');
}

export const weighs = (kg) => (kg < 1 ? `${Math.round(kg * 1000)} g` : `${kg.toFixed(kg < 10 ? 1 : 0)} kg`);

/** Where one of kind k is, by chance: [x, y], or null. */
export function oneOf(k) {
  const { species, state, animal } = KINDS[k];
  const all = (animal ? Animal : Plant).getAllActive();
  const from = Math.floor(Math.random() * all.length);
  for (let n = 0; n < all.length; n++) {
    const i = all[(from + n) % all.length];
    if (state.species[i] === species && !(animal && state.dead[i] === 1)) return [Transform.x[i], Transform.y[i]];
  }
  return null;
}

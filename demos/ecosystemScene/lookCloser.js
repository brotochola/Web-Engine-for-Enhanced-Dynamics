// lookCloser.js: what the panel says of the animal, the plant or the plot that was clicked.

import { Animal, AnimalState, DOES } from './animal.js';
import { weighs } from './changes.js';
import { Clock } from './clock.js';
import { FAUNA } from './fauna.js';
import { K, N, NUMBERS, OLD_K, OLD_N, OLD_P, P, PH } from './nutrients.js';
import { Start } from './options.js';
import { PlantState } from './plant.js';
import { ANIMAL_RULES } from './rules.js';
import { Soil, plantOn, plotAt, warmOf, wetOf } from './soil.js';
import { FLORA } from './herbarium.js';

const { Transform } = WEED;

const percent = (v) => `${Math.round(v * 100)} %`;

/** What may hold a plant back, by the column that says how much of it it has. */
const LACKS = { hasN: 'nitrogen', hasP: 'phosphorus', hasK: 'potassium', hasPh: 'the pH', hasWarm: 'the weather', hasWet: 'the rain', hasLight: 'the shade' };

/** What it says of its fruits, by what the species bears. */
const BEARS = {
  fruit: (S, i) => ['Fruit', `${S.hangs[i]}, ${S.sweet[i] > 0.6 ? 'very sweet' : S.sweet[i] > 0.25 ? 'mild' : 'bland'}`],
  flower: (S, i) => ['Flowers', String(S.hangs[i])],
  null: () => ['Fruit', 'none, only seeds'],
};

function tellPlant(i) {
  const S = PlantState;
  const { rots } = FLORA[S.species[i]];
  const least = Object.keys(LACKS).reduce((a, b) => (S[b][i] < S[a][i] ? b : a));
  const rows = [
    ['Age', S.dies[i] > 0 ? 'dead' : `${S.age[i].toFixed(1)} of ${S.old[i].toFixed(1)} years`],
    ['Held back by', S[least][i] > 0.9 ? 'nothing here' : `${rots && least === 'hasLight' ? 'how little is dead there' : LACKS[least]} (has ${percent(S[least][i])})`],
    BEARS[FLORA[S.species[i]].bears](S, i),
    [rots ? 'Poison in its caps' : 'Poison in its leaves', percent(S.poison[i])],
    ['Likes a pH of', `${S.ph[i].toFixed(1)}, give or take ${S.phStands[i].toFixed(1)}`],
  ];
  if (S.fixes[i] > 0) rows.push(['Nitrogen from the air', percent(S.fixes[i])]);
  return { title: `${FLORA[S.species[i]].name}, generation ${S.line[i]}`, rows };
}

/** Its traits that are the farthest from the typical one of its species, in words. */
const OWN = {
  weight: ['small', 'big'], speed: ['slow', 'quick'], sprint: ['a poor runner', 'a good runner'], wind: ['short of breath', 'tireless'],
  sight: ['short-sighted', 'sharp-eyed'], digests: ['a poor gut', 'a good gut'], resists: ['weak to poison', 'hard to poison'], coat: ['thin fur', 'thick fur'],
  spares: ['strips its plants', 'spares its plants'], litter: ['few young', 'many young'], minds: ['eats bitter leaves', 'hates bitter leaves'], bold: ['meek', 'bold'], fear: ['careless', 'wary'],
  social: ['a loner', 'sociable'], home: ['a wanderer', 'keeps to its home'],
};

function tellAnimal(i) {
  const S = AnimalState;
  const { name, traits, kilos, diet, eats } = FAUNA[S.species[i]];
  const title = `${name}, generation ${S.line[i]}`;
  if (S.dead[i] === 1) return { title, rows: [['Now', 'dead']] };
  // Of who eats no leaves, nothing about them.
  const far = Object.keys(OWN).filter((trait) => eats.leaves > 0 || !['spares', 'minds'].includes(trait)).map((trait) => {
    const [middle, least, most] = traits[trait];
    const d = S[trait][i] - middle;
    return [trait, d < 0 ? d / (middle - least || 1) : d / (most - middle || 1)];
  });
  const own = far.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2).map(([trait, d]) => OWN[trait][d < 0 ? 0 : 1]);
  return {
    title,
    rows: [
      ['Now', DOES[S.does[i]]],
      ['Energy', percent(S.energy[i] / (ANIMAL_RULES.holds * S.kg[i]))],
      ...(Start.thirst[0] > 0 ? [['Water', percent(S.water[i])]] : []),
      ['Age', `${S.age[i].toFixed(1)} of ${S.old[i].toFixed(1)} years`],
      ['Weighs', weighs(S.kg[i] * kilos)],
      ['Eats', diet],
      ['Against this ground', S.shows[i] > 0.75 ? 'plain to see' : S.shows[i] > 0.5 ? 'hard to see' : 'nearly unseen'],
      ['Seeds in its gut', S.seeds[i] > 0 ? `${S.seeds[i]}, ${FLORA[S.seedKind[i]].name.toLowerCase()}` : 'none'],
      ['Stands out', own[0]],
      ['Also', own[1]],
    ],
  };
}

/** The animal at a place of the world, or -1: the one whose body is nearest. */
function animalAt(x, y) {
  let found = -1;
  let near = Infinity;
  for (const i of Animal.getAllActive()) {
    const r = AnimalState.radius[i] + 6;
    const d = Math.sqrt((Transform.x[i] - x) ** 2 + (Transform.y[i] - r * 0.7 - y) ** 2);
    if (d < r && d < near) [near, found] = [d, i];
  }
  return found;
}

function tellPlot(plot) {
  const g = Soil.ground;
  const at = plot * NUMBERS;
  return [
    ['Nitrogen', percent(g[at + N])],
    ['Phosphorus', percent(g[at + P])],
    ['Potassium', percent(g[at + K])],
    ['In organic matter', percent(g[at + OLD_N] + g[at + OLD_P] + g[at + OLD_K])],
    ['pH', g[at + PH].toFixed(1)],
    ['Rain', percent(wetOf(plot))],
    ['Warmth now', percent(warmOf(plot) + Clock.warmer[0])],
    ['Seed waiting', Soil.seed[plot] > 0 ? FLORA[Soil.seed[plot] - 1].name.toLowerCase() : 'none'],
  ];
}

export const look = {
  /** What is at a place of the world. */
  at(x, y) {
    const animal = animalAt(x, y);
    if (animal >= 0) return { animal, tag: AnimalState.tag[animal], plot: -1 };
    // A plant stands on the lower part of its plot, and its leaves are over the plot behind.
    const below = plotAt(x, y + 18);
    return { plot: below >= 0 && plantOn(below) >= 0 ? below : plotAt(x, y) };
  },

  /** { title, rows: [name, value] } of what `at` found, as it is now. */
  tell({ plot, animal = -1, tag = 0 }) {
    // Its place in the pool may be somebody else's by now.
    if (animal >= 0) return Transform.active[animal] === 1 && AnimalState.tag[animal] === tag ? tellAnimal(animal) : { title: 'It is gone', rows: [] };
    if (plot < 0) return { title: 'Nothing there', rows: [] };
    const i = plantOn(plot);
    const plant = i < 0 ? { title: 'Bare ground', rows: [] } : tellPlant(i);
    return { title: plant.title, rows: [...plant.rows, ...tellPlot(plot)] };
  },
};

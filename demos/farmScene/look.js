// look.js: what the magnifying glass says of a plot: what is in its soil, how much of each its plant wants, and what holds it back.

import { Clock } from './clock.js';
import { FLORA } from './crops.js';
import { K, N, NUMBERS, OLD_K, OLD_N, OLD_P, P, PH } from './nutrients.js';
import { PlantState, offers } from './plant.js';
import { Soil, arable, freshAt, plantOn, warmOf } from './soil.js';

/** What may hold a plant back, by the column that says how much of it it has. */
const LACKS = {
  hasN: 'It is short of nitrogen', hasP: 'It is short of phosphorus', hasK: 'It is short of potassium', hasPh: ['The soil is too sour for it', 'The soil is too limy for it'],
  hasWarm: ['It is too cold for it', 'It is too hot for it'], hasWet: ['It is thirsty', 'It is drowning'], hasLight: 'It is in the shade',
};
/** The gauges go up to this much of each. */
const MOST = 0.8;
const PHS = [4.4, 8.4];
const clamp = (v) => Math.max(0, Math.min(1, v));

/** { title, tells, bad, gauges, plant } of a plot. */
export function lookAt(plot, nameOfStrain) {
  if (plot < 0 || !arable(plot)) return { title: plot >= 0 && freshAt(plot) ? 'Fresh water' : 'Nothing to see', tells: 'Point at a plot near you', bad: false, gauges: [], plant: false };
  const g = Soil.ground;
  const at = plot * NUMBERS;
  const j = plantOn(plot);
  const S = PlantState;
  const ph = (v) => clamp((v - PHS[0]) / (PHS[1] - PHS[0]));
  const plant = j >= 0;
  const gauges = [
    { name: 'Nitrogen', value: clamp(g[at + N] / MOST), color: '#3f8fd0', needs: plant ? S.needsN[j] * (1 - S.fixes[j]) / MOST : undefined, says: Math.round(g[at + N] * 100) },
    { name: 'Phosphorus', value: clamp(g[at + P] / MOST), color: '#d9782f', needs: plant ? S.needsP[j] / MOST : undefined, says: Math.round(g[at + P] * 100) },
    { name: 'Potassium', value: clamp(g[at + K] / MOST), color: '#9a62c8', needs: plant ? S.needsK[j] / MOST : undefined, says: Math.round(g[at + K] * 100) },
    { name: 'Water', value: clamp(Soil.damp[plot]), color: '#4ba3c7', needs: plant ? clamp(S.wet[j] - 0.1) : undefined, says: Math.round(Soil.damp[plot] * 100) },
    { name: 'Rotting', value: clamp((g[at + OLD_N] + g[at + OLD_P] + g[at + OLD_K]) / 0.8), color: '#7a5a34', says: Math.round((g[at + OLD_N] + g[at + OLD_P] + g[at + OLD_K]) * 100) },
    { name: 'pH', value: ph(g[at + PH]), color: '#26332a', from: plant ? ph(S.ph[j] - S.phStands[j]) : 0, to: plant ? ph(S.ph[j] + S.phStands[j]) : 0, says: g[at + PH].toFixed(1) },
  ];
  if (!plant) return { title: Soil.tilled[plot] === 1 ? 'Tilled earth' : 'Bare ground', tells: Soil.seed[plot] > 0 ? `A seed of ${FLORA[Soil.seed[plot] - 1].name.toLowerCase()} waits in it` : 'Nothing grows here', bad: false, gauges, plant };
  const card = FLORA[S.species[j]];
  const title = S.strain[j] > 0 ? nameOfStrain(S.strain[j]) : S.sown[j] === 1 ? card.name : `${card.name}, wild`;
  if (S.dies[j] > 0) return { title, tells: 'Dry straw. Left there, it feeds the soil', bad: false, gauges, plant };
  const least = Object.keys(LACKS).reduce((a, b) => (S[b][j] < S[a][j] ? b : a));
  if (S[least][j] < 0.8) {
    const why = LACKS[least];
    const more = { hasPh: g[at + PH] > S.ph[j], hasWarm: warmOf(plot) + Clock.warmer[0] > S.warm[j], hasWet: Soil.damp[plot] > S.wet[j] }[least];
    return { title, tells: `${typeof why === 'string' ? why : why[more ? 1 : 0]} (${Math.round(S[least][j] * 100)} %)`, bad: true, gauges, plant };
  }
  const tells = offers(j) ? 'Ripe' : S.hangs[j] > 0 ? (S.grown[j] < 0.16 ? 'In flower, and lacks nothing' : 'Its fruit is growing, and it lacks nothing') : `${Math.round(S.life[j] * 100)} % grown, and lacks nothing`;
  return { title, tells, bad: false, gauges, plant };
}

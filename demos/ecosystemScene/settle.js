// settle.js: who is there at the start, and where: plants round the best place of the land, each of the species that suits its
// place best, and the animals in herds near it, a herd a species.

import { Animal } from './animal.js';
import { WORLD, fertility, walkable } from './land.js';
import { ANIMALS, PLANTS } from './params.js';
import { plantFounder } from './plant.js';
import { GENE_RULES } from './rules.js';

/** px between two of them, on the average. */
const PLANTS_APART = 47;
const ANIMALS_APART = 26;
/** How big a herd of hunters is, of another's. */
const HUNTERS = 0.3;
/** px from the middle to the herds. */
const HERDS_AT = 700;

/** Spawns the first ones (on the page, as the scene starts). Returns the middle of it all. */
export function settle(rng) {
  const [x, y] = greenest(rng);
  spread(rng, PLANTS, x, y, PLANTS_APART, plantFounder);
  const herds = Math.max(1, Math.round(GENE_RULES.animals));
  for (let kind = 0; kind < herds; kind++) {
    const a = (kind / herds) * Math.PI * 2;
    const at = herds > 1 ? HERDS_AT : 0;
    // Fewer of those that live off the others.
    const many = (ANIMALS / herds) * (kind < GENE_RULES.hunters ? HUNTERS : 1);
    spread(rng, Math.ceil(many), x + Math.cos(a) * at, y + Math.sin(a) * at, ANIMALS_APART,
      (px, py) => walkable(px, py) && Animal.spawnIndex({ x: px, y: py, kind }) >= 0);
  }
  return [x, y];
}

/** Has `takes` take `count` places round (x, y), as far out as gives each one `apart` px (a poor land gets fewer). */
function spread(rng, count, x, y, apart, takes) {
  const reach = apart * Math.sqrt(count);
  for (let made = 0, tries = count * 30; made < count && tries > 0; tries--) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * reach;
    if (takes(x + Math.cos(a) * d, y + Math.sin(a) * d)) made++;
  }
}

/** The best of some places, by the soil round them. */
function greenest(rng) {
  let best = [WORLD / 2, WORLD / 2];
  let most = -1;
  for (let t = 0; t < 400; t++) {
    const x = WORLD * (0.2 + rng() * 0.6);
    const y = WORLD * (0.2 + rng() * 0.6);
    let sum = 0;
    for (let k = 0; k < 24; k++) sum += fertility(x + Math.cos(k * 2.4) * k * 50, y + Math.sin(k * 2.4) * k * 50);
    if (sum > most) {
      most = sum;
      best = [x, y];
    }
  }
  return best;
}

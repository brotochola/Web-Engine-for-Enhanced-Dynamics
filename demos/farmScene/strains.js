// strains.js: the seeds one keeps. A strain is a genome with a name: that of a plant whose seeds went in the pouch, crossed with a
// neighbour's if one was near. All its seeds are alike, but for a small mutation in each. Strain 0 is the seed that is sold:
// of every kind a typical one, more or less.

import { PLANT_GENES } from './genes.js';

const { SharedResource } = WEED;

export const STRAINS = 64;

export class Strains extends SharedResource {
  static schema = {
    species: { type: Uint8Array, length: STRAINS }, // plus 1; 0: nobody's
    genes: { type: Uint8Array, length: STRAINS * PLANT_GENES },
    born: { type: Uint16Array, length: STRAINS }, // the day it was kept, and
    from: { type: Uint8Array, length: STRAINS }, // the strain it came from
  };
}

/** Room for another, or -1. */
export function newStrain() {
  for (let k = 1; k < STRAINS; k++) if (Strains.species[k] === 0) return k;
  return -1;
}

export const genesOf = (strain) => Strains.genes.subarray(strain * PLANT_GENES, (strain + 1) * PLANT_GENES);

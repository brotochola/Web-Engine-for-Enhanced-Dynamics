import { Land, makeLand } from './land.js';
import { LAND_SIDE } from './params.js';

const { CustomWorker } = WEED;

/**
 * Makes the land, each copy its share of the rows, before the scene starts (the engine waits for every copy's create).
 * It has no update, so afterwards its threads sleep.
 */
export class LandWorker extends CustomWorker {
  create() {
    const { workerIndex: k, workerCount: n } = this;
    makeLand(Land.cells, LAND_SIDE, Math.floor((LAND_SIDE * k) / n), Math.floor((LAND_SIDE * (k + 1)) / n));
  }
}

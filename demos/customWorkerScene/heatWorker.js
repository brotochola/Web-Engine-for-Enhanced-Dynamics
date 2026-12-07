import WEED from '/src/index.js';
import { HEAT_COLS, HEAT_ROWS, HeatGrid } from './heatGrid.js';

const { CustomWorker } = WEED;

// How wide the warm spot is, in cells.
const SPOT_RADIUS = 4;

// `?heat=busy` is a bench knob (CUSTOM_WORKERS_PLAN.md CW-7): the scene runs this worker as fast as it can, and each
// step keeps its core busy for BUSY_MS more, to measure what a busy custom worker costs the engine's workers.
const BUSY = WEED.params?.get('heat') === 'busy';
const BUSY_MS = 10;

/**
 * Moves a warm spot around the world and writes the heat of every cell into HeatGrid. The scene declares it with
 * `fixedFps: 10`: ten steps a second, each with deltaTime 100 ms, on a thread of its own. The game's frames never wait
 * for it.
 */
export class HeatWorker extends CustomWorker {
  constructor() {
    super();
    // Seconds since the start, for the spot's path.
    this.time = 0;
  }

  update(dtRatio, deltaTime) {
    this.time += deltaTime / 1000;
    // A slow loop over the world (in cells).
    const spotX = (0.5 + 0.38 * Math.cos(this.time * 0.45)) * HEAT_COLS;
    const spotY = (0.5 + 0.36 * Math.sin(this.time * 0.7)) * HEAT_ROWS;
    const heat = HeatGrid.heat;
    const spread = 2 * SPOT_RADIUS * SPOT_RADIUS;
    for (let row = 0; row < HEAT_ROWS; row++) {
      for (let col = 0; col < HEAT_COLS; col++) {
        const dx = col + 0.5 - spotX;
        const dy = row + 0.5 - spotY;
        heat[row * HEAT_COLS + col] = Math.exp(-(dx * dx + dy * dy) / spread);
      }
    }
    if (BUSY) keepBusy(BUSY_MS);
  }
}

/** Plain arithmetic for `ms` milliseconds (the bench knob above). */
function keepBusy(ms) {
  const until = performance.now() + ms;
  let x = 0;
  while (performance.now() < until) {
    for (let k = 0; k < 1000; k++) x = Math.sin(x + k);
  }
  return x;
}

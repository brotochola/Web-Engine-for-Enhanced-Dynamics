import WEED from '/src/index.js';
import { JitterFlocker } from './neighborAggregates/jitterFlocker.js';

const { Scene, Camera } = WEED;

const START = 200;
const SPACING = 20;

/** `?entities=N` (default 8000): the load. The grid grows with N at the same spacing, so each keeps its ~78 neighbours. */
const ENTITIES = (() => {
  const n = Number(new URLSearchParams(globalThis.location?.search || '').get('entities'));
  return n > 0 ? Math.floor(n) : 8000;
})();
const COLS = Math.ceil(Math.sqrt(ENTITIES));
const WORLD = START * 2 + COLS * SPACING;

export const stressSceneConfig = { requested: { entities: ENTITIES } };

/** One spatial worker that builds neighbour lists and their aggregates every frame, and nothing else: no physics, no light. */
export class NeighborAggregatesStressScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 64, maxNeighbors: 128, noLimitFPS: false },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: 'webgl', noLimitFPS: false },
    lighting: { enabled: false },
  };

  static entities = [[JitterFlocker, ENTITIES]];

  create() {
    for (let i = 0; i < ENTITIES; i++) {
      const col = i % COLS;
      const row = (i / COLS) | 0;
      JitterFlocker.spawn({ x: START + col * SPACING, y: START + row * SPACING, side: (col + row) & 1 ? 1 : -1 });
    }
    Camera.centerOn(WORLD / 2, WORLD / 2);
    Camera.setZoom(0.45);
  }
}

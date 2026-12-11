import WEED from '/src/index.js';
import { FreeBody } from './freeBodies/freeBody.js';

const { Scene, Camera } = WEED;

const params = new URLSearchParams(globalThis.location?.search || '');
const param = (name, fallback) => (params.has(name) ? Math.max(0, Math.floor(Number(params.get(name)))) : fallback);

/** `?bodies=N` (default 40000): the load. */
const BODIES = param('bodies', 40000);
/** `?pool=N`: the slots they are taken from; a fresh pool hands out every 8th slot eight times over, so holes are regular. */
const POOL = Math.max(BODIES, param('pool', Math.ceil(BODIES * 1.6)));
/** `?spin=0`: bodies that move without turning. */
const SPIN = param('spin', 1);
const BODIES_PER_FRAME = 1000;

const SPACING = 20;
const DRIFT = 10;
const START = 200;
const COLS = Math.ceil(Math.sqrt(BODIES));
const WORLD = START * 2 + COLS * SPACING + 2000;

export const stressSceneConfig = { requested: { bodies: BODIES, pool: POOL, spin: SPIN } };

/** The physics worker with bodies that all move and never touch: the step's integration, its exports and the published pose. */
export class FreeBodiesStressScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, noLimitFPS: false },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: {
      subStepCount: 1,
      gravity: { x: 0, y: 0 },
      sleeping: false,
      noLimitFPS: false,
      commandRingCapacity: 16384,
      wasmMemoryMB: Math.min(2048, Math.max(128, Math.ceil(POOL / 500))),
    },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: 64 },
    lighting: { enabled: false },
  };

  static entities = [[FreeBody, POOL]];

  create() {
    this.bodiesSpawned = 0;
    Camera.centerOn(WORLD / 2, WORLD / 2);
  }

  update() {
    const upTo = Math.min(BODIES, this.bodiesSpawned + BODIES_PER_FRAME);
    for (let i = this.bodiesSpawned; i < upTo; i++) {
      FreeBody.spawn({ x: START + (i % COLS) * SPACING, y: START + ((i / COLS) | 0) * SPACING, drift: DRIFT, spin: SPIN });
    }
    this.bodiesSpawned = upTo;
  }
}

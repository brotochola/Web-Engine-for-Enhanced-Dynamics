/**
 * A type on a long tickInterval that is born and dies all the time (an ecosystem's plants): what a logic worker pays to
 * keep the type's interval buckets, beside ticking one of them a frame. Plants are a sprite that is never drawn; no
 * neighbour lists, no physics.
 *
 * `?pool=<n>` (default 200 000): the plants' pool. `?alive=<0..1>` (default 0.95): the share of it alive, the free slots
 * strewn over the pool.
 * `?interval=<n>` (default 200): the plants' tickInterval.
 * `?churn=<n>` (default 40): plants that die and are born each frame (0: none, the list never changes).
 * `?mode=tickAll` (default) or `?mode=tick`: a static tickAll, or tick() on instances.
 * `?logic=<n>` (default 1): logic workers.
 *
 * Primary: logic STEP_MS. ENTITIES_PROCESSED is the load (alive / interval).
 */
import { INTERVAL, Plant, Reaper, TickPlant } from './tickBucketChurn/plants.js';

const { Scene, Camera } = WEED;

const param = (name, fallback, least, most) => {
  const raw = WEED.params?.get(name) ?? null;
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.min(most, Math.max(least, n)) : fallback;
};

const POOL = Math.round(param('pool', 200_000, 16, 2_000_000));
const ALIVE = param('alive', 0.95, 0.0001, 1);
const CHURN = Math.round(param('churn', 40, 0, 4096));
const LOGIC = Math.round(param('logic', 1, 1, 8));
const TICK = (WEED.params?.get('mode') ?? 'tickAll') === 'tick';
const PLANT = TICK ? TickPlant : Plant;
const WORLD = 16_384;

export const stressSceneConfig = {
  requested: { pool: POOL, alive: ALIVE, interval: INTERVAL, churn: CHURN, logic: LOGIC, mode: TICK ? 'tick' : 'tickAll' },
};

export class TickBucketChurnScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: 0x71cb,
    entityIdWidth: 32,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 1024, maxNeighbors: 0, noLimitFPS: false },
    logic: { numberOfLogicWorkers: LOGIC, staggeredUpdates: true, noLimitFPS: false },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 0 },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: 256, ySort: false },
    lighting: { enabled: false },
  };

  static assets = { textures: {} };

  static entities = [
    [PLANT, POOL],
    [Reaper, 1],
  ];

  create() {
    const rng = this.rng;
    const ids = [];
    for (let k = 0; k < POOL; k++) ids.push(PLANT.spawnIndex({ x: rng() * WORLD, y: rng() * WORLD }));
    // The free slots strewn over the pool: the whole pool spawned, then the share that is not to live despawned.
    const living = Math.max(1, Math.round(POOL * ALIVE));
    while (ids.length > living) {
      const at = (rng() * ids.length) | 0;
      PLANT.despawn(ids[at]);
      ids[at] = ids[ids.length - 1];
      ids.pop();
    }
    if (CHURN > 0) Reaper.spawn({ churn: CHURN, ids, tick: TICK });
    Camera.centerOn(WORLD / 2, WORLD / 2);
    Camera.setZoom(1);
  }
}

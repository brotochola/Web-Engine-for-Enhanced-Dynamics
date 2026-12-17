/**
 * Spawn storm: a driver on a logic worker despawns and spawns `storm` entities every tick, each a collider with a
 * sprite, on a grid of 80 x 50 places (36 px apart) the camera sees whole. Physics creates and destroys a static body
 * for each, the spatial grid bins it, the renderer draws it.
 *
 * `?storm=N` (default 1 800, at most 40 000): the entities despawned and spawned a tick. Raise it to put the physics
 * worker's body sync above the 3 ms floor (E-91). The pool, the renderer's rows, the grid's cells and Box2D's memory
 * grow with it, and each is today's value up to 6 000 (the old cap, set by the 8 192-entity pool): see the sizes below.
 * Past 4 000 alive the places repeat, so several entities share one (static bodies: they make no contacts).
 * `?logicWorkers=N` (default 1, at most 4): see below.
 *
 * Primary: logic0_STEP_MS (the spawns, the despawns and the active lists), then physics' (the bodies). Load:
 * ENTITIES_PROCESSED, BODY_COUNT.
 */
import { SpawnStormDriver } from './spawnStorm/spawnStormDriver.js';
import { SpawnStormEntity } from './spawnStorm/spawnStormEntity.js';

const { Scene, Camera, SpriteRenderer } = WEED;

export const STORM = (() => {
  try {
    const n = Number(new URLSearchParams(globalThis.location?.search || '').get('storm'));
    return n > 0 ? Math.min(n | 0, 40000) : 1800;
  } catch {
    return 1800;
  }
})();

/** The entities create() places before the first tick. */
const INITIAL = 2000;
/**
 * The most alive at once: a tick kills what the active list held and spawns `storm`, so when the first tick's list
 * does not hold create()'s entities yet, they stay beside each tick's storm.
 */
const LIVE_MOST = STORM + INITIAL;
/** The pool: the most alive, and the 192 spare slots the old cap left (6 000 + 2 000 + 192 = 8 192, today's pool). */
const POOL = Math.max(8192, LIVE_MOST + 192);
/**
 * The spatial grid's room a cell. At most 16 of the driver's 4 000 places touch one 128 px cell (with the colliders'
 * 6 px radius), each holding about LIVE_MOST / 4 000 entities; a quarter more for kills that take the active list's
 * order, not the oldest. The engine's default (64) up to a storm of 10 000, and 255 at most (the engine's ceiling),
 * which the 40 000 cap keeps.
 */
const CELL_ROOM = Math.min(255, Math.max(64, 20 * Math.ceil(LIVE_MOST / 4000)));
/** Box2D's memory: the engine's default 128 MB, or 4 KB a pooled body when that is more (past a pool of 32 000). */
const BOX2D_MB = Math.min(2048, Math.max(128, Math.ceil(POOL / 250)));

/**
 * `?logicWorkers=N`: logic workers (default 1, at most 4). With more than one, the driver's spawns and despawns reach
 * logic0 as list updates from another worker (E-208's load).
 */
export const LOGIC_WORKERS = (() => {
  try {
    const n = Number(new URLSearchParams(globalThis.location?.search || '').get('logicWorkers'));
    return n > 0 ? Math.min(n | 0, 4) : 1;
  } catch {
    return 1;
  }
})();

export const stressSceneConfig = {
  requested: { storm: STORM, logicWorkers: LOGIC_WORKERS },
};

export class SpawnStormScene extends Scene {
  static config = {
    worldWidth: 4000,
    worldHeight: 3000,
    seed: 909090,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 64,
      maxEntitiesPerCell: CELL_ROOM,
      noLimitFPS: false,
    },
    logic: {
      noLimitFPS: false,
      numberOfLogicWorkers: LOGIC_WORKERS,
    },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
      wasmMemoryMB: BOX2D_MB,
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      // Every entity is in view: today's 8 000, or the most alive when that is more.
      maxVisibleRenderables: Math.max(8000, LIVE_MOST),
    },
    lighting: { enabled: false },
  };

  static assets = {
    textures: { ball: '/demos/img/bola.png' },
  };

  static entities = [
    [SpawnStormDriver, 1],
    [SpawnStormEntity, POOL],
  ];

  static queries = [[SpriteRenderer]];

  create() {
    // With more than one logic worker the driver runs on logic1, so its spawns and despawns reach logic0 as list
    // updates (E-208).
    SpawnStormDriver.spawn(LOGIC_WORKERS > 1 ? { perTick: STORM, forceProcessOnLogicWorker: 1 } : { perTick: STORM });
    for (let i = 0; i < INITIAL; i++) {
      SpawnStormEntity.spawn({
        x: 200 + (i % 32) * 36,
        y: 200 + ((i / 32) | 0) * 36,
      });
    }
    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(0.55);
  }
}

/**
 * Bullet storm: 8 shooters fire bullets from fixed origins in random directions inside a walled 4000 x 3000 world
 * with 64 props. The bullets fly on the misc worker and die on a wall, a prop or at the end of their 1 s lifespan.
 * Two variants: one logic worker (BulletStormScene1W) and three (BulletStormScene3W, the one the sweeps run).
 *
 * `?bullets=N` (default 8 192): bullet.maxBullets, the most bullets alive at once. The shooters ask for more than the
 * pool holds (640 shots a tick, about 38 000 a second, for bullets that fly up to a second), so the pool stays full and
 * N is the bullets alive. Without `spawnPerTick` the rate grows with N, so the pool stays as full as at the default.
 * `?spawnPerTick=N` (default 80 x bullets / 8 192, so 80): each shooter's shots a tick (8 shooters: 640 a tick by
 * default). A shooter stops for the tick at the first shot the full pool refuses.
 *
 * The bullets are GPU particles (DX-GPUBULLETS), not render-queue rows, so the renderer's 12 000 rows hold at any N.
 *
 * Primary: misc STEP_MS (the bullets' flight and hits); the logic workers' for the shots. Load: ACTIVE_BULLETS.
 */
import { RayStressEntity } from './ray/rayStressEntity.js';
import { BulletStormDriver } from './bullets/bulletStressDriver.js';

const { Scene, Camera } = WEED;

/** A positive whole number from the page's query, or the fallback. */
function countParam(name, fallback) {
  try {
    const n = Math.floor(Number(new URLSearchParams(globalThis.location?.search || '').get(name)));
    return n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

const SEED = 0xb011e7;
const INTERIOR = 64;
const WALL = 48;
const WORLD_W = 4000;
const WORLD_H = 3000;
const SHOOTERS = 8;
const DEFAULT_BULLETS = 8192;
const DEFAULT_SPAWN_PER_TICK = 80;

export const BULLETS = countParam('bullets', DEFAULT_BULLETS);
export const SPAWN_PER_TICK = countParam(
  'spawnPerTick',
  Math.max(1, Math.round((DEFAULT_SPAWN_PER_TICK * BULLETS) / DEFAULT_BULLETS)),
);

export const stressSceneConfig = {
  requested: { bullets: BULLETS, spawnPerTick: SPAWN_PER_TICK },
};

function stormConfig(numberOfLogicWorkers) {
  return {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 64,
      maxEntitiesPerCell: 96,
      noLimitFPS: false,
    },
    logic: {
      noLimitFPS: false,
      numberOfLogicWorkers,
      staggeredUpdates: false,
    },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    // Three times the shots a tick at the default rate, so every hit of a frame has its impact: a cap that the hits pass
    // is a load of its own (a bullet that waits for room, or one gone without its impact, is not the flight measured).
    bullet: { maxBullets: BULLETS, maxImpactsPerFrame: Math.max(256, BULLETS >> 2) },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      maxVisibleRenderables: 12000,
    },
    lighting: { enabled: false },
    // The scene's own setting (a top-level key the engine does not read). Every logic worker reads its config, and a
    // shooter's tick moves between the three workers of BulletStormScene3W, where a spawn config reaches only the
    // worker that set the spawn up: BulletStormDriver takes its rate from here.
    bulletStorm: { spawnPerTick: SPAWN_PER_TICK },
  };
}

const STORM_ASSETS = {
  textures: { ball: '/demos/img/bola.png' },
};

const STORM_ENTITIES = [
  [RayStressEntity, INTERIOR + 4],
  [BulletStormDriver, SHOOTERS],
];

function plantStorm(scene) {
  let a = SEED >>> 0;
  const rng = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  RayStressEntity.spawn({
    x: WORLD_W * 0.5,
    y: WALL * 0.5,
    shape: 'box',
    width: WORLD_W,
    height: WALL,
  });
  RayStressEntity.spawn({
    x: WORLD_W * 0.5,
    y: WORLD_H - WALL * 0.5,
    shape: 'box',
    width: WORLD_W,
    height: WALL,
  });
  RayStressEntity.spawn({
    x: WALL * 0.5,
    y: WORLD_H * 0.5,
    shape: 'box',
    width: WALL,
    height: WORLD_H,
  });
  RayStressEntity.spawn({
    x: WORLD_W - WALL * 0.5,
    y: WORLD_H * 0.5,
    shape: 'box',
    width: WALL,
    height: WORLD_H,
  });

  const inner = WALL + 80;
  for (let i = 0; i < INTERIOR; i++) {
    RayStressEntity.spawn({
      x: inner + rng() * (WORLD_W - 2 * inner),
      y: inner + rng() * (WORLD_H - 2 * inner),
      shape: rng() >= 0.7 ? 'box' : 'circle',
      radius: 6 + rng() * 18,
      width: 12 + rng() * 28,
      height: 8 + rng() * 28,
    });
  }

  for (let s = 0; s < SHOOTERS; s++) {
    BulletStormDriver.spawn({ seed: SEED + s * 97, spawnPerTick: SPAWN_PER_TICK });
  }

  Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
  Camera.setZoom(0.22);
}

export class BulletStormScene1W extends Scene {
  static config = stormConfig(1);
  static assets = STORM_ASSETS;
  static entities = STORM_ENTITIES;
  create() {
    plantStorm(this);
  }
}

export class BulletStormScene3W extends Scene {
  static config = stormConfig(3);
  static assets = STORM_ASSETS;
  static entities = STORM_ENTITIES;
  create() {
    plantStorm(this);
  }
}

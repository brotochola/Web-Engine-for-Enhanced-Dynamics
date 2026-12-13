import WEED from '/src/index.js';
import { DecoChurnDriver } from './decorations/decoChurnDriver.js';

const { Scene, Camera, Decoration } = WEED;

const SEED = 0xdec0c4;
const DRIVERS_MAX = 8;
/** `?churn=N`: spawns and despawns per driver tick (default 8); `?liveCap=N`: each driver's live decorations (default
 * 500, at most 2400: eight drivers under maxDecorations, so every driver reaches its cap and churns; at 2500 the pool
 * filled first and the drivers short of their cap never despawned). The despawn cost grows with both. */
const knob = (name, fallback, max) => {
  // The page's query (WEED has no params object: these knobs read nothing before E-650's scene).
  const n = Number(new URLSearchParams(globalThis.location?.search || '').get(name));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
};
const SPAWN_PER_TICK = knob('churn', 8, 256);
const DESPAWN_PER_TICK = SPAWN_PER_TICK;
const LIVE_CAP = knob('liveCap', 500, 2400);
/** E-650: `?drivers=N` (1..8, default 8) churning drivers; `?planted=N` (at most 1 000 000) still decorations over a world
 * of Buenos Aires' size (18 540 x 8 550), 4 % of them swaying, seen at zoom 1: the list one change makes the particle
 * worker redo. `?planted=336000&drivers=1&churn=1` is one spawn and one despawn a tick among Buenos Aires' count. */
const DRIVERS = knob('drivers', DRIVERS_MAX, DRIVERS_MAX);
const PLANTED = knob('planted', 0, 1000000);
const WORLD_W = PLANTED > 0 ? 18540 : 4000;
const WORLD_H = PLANTED > 0 ? 8550 : 3000;
/** E-650: `?tints=N`, `?alphas=N`, `?moves=N` (each at most 4096): that many random still decorations of `?planted=` get a new
 * tint, alpha or place each driver tick; `?victims=random`: a driver despawns a random one of its own, not the newest. */
const TINTS = knob('tints', 0, 4096);
const ALPHAS = knob('alphas', 0, 4096);
const MOVES = knob('moves', 0, 4096);
const RANDOM_VICTIMS = new URLSearchParams(globalThis.location?.search || '').get('victims') === 'random';

function churnConfig(numberOfLogicWorkers) {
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
    particle: { maxParticles: 0, decals: false },
    decoration: { maxDecorations: Math.max(20000, PLANTED + DRIVERS * LIVE_CAP), swayDecimation: 1 },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      maxVisibleRenderables: 8000,
    },
    lighting: { enabled: false },
  };
}

/** The still decorations of `?planted=`: 96 % still, 4 % swaying, over the whole world. */
function plantStill() {
  const swaying = Math.round(PLANTED * 0.04);
  const common = { x: { min: 0, max: WORLD_W }, y: { min: 0, max: WORLD_H }, texture: 'ball', scaleX: 0.2, scaleY: 0.2,
    alpha: 0.9, anchorX: 0.5, anchorY: 1 };
  Decoration.spawnMany({ ...common, count: PLANTED - swaying, sway: false });
  Decoration.spawnMany({ ...common, count: swaying, sway: true, swayAmplitude: 0.05 });
}

function plantChurnDrivers(scene) {
  if (PLANTED > 0) plantStill();
  for (let s = 0; s < DRIVERS; s++) {
    DecoChurnDriver.spawn({
      seed: SEED + s * 41,
      spawnPerTick: SPAWN_PER_TICK,
      despawnPerTick: DESPAWN_PER_TICK,
      liveCap: LIVE_CAP,
      planted: PLANTED,
      worldW: WORLD_W,
      worldH: WORLD_H,
      tints: TINTS,
      alphas: ALPHAS,
      moves: MOVES,
      randomVictims: RANDOM_VICTIMS,
    });
  }
  Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
  Camera.setZoom(PLANTED > 0 ? 1 : 0.22);
}

export class DecoChurnStressScene1W extends Scene {
  static config = churnConfig(1);
  static assets = { textures: { ball: '/demos/img/bola.png' } };
  static entities = [[DecoChurnDriver, DRIVERS_MAX]];
  create() {
    plantChurnDrivers(this);
  }
}

export class DecoChurnStressScene3W extends Scene {
  static config = churnConfig(3);
  static assets = { textures: { ball: '/demos/img/bola.png' } };
  static entities = [[DecoChurnDriver, DRIVERS_MAX]];
  create() {
    plantChurnDrivers(this);
  }
}

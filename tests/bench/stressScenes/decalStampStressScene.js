/**
 * Decal stamps: one driver on logic0 floods the floor with seeded blood stamps every tick (blend modes, tints, scales
 * and alphas mixed); the renderer drains the stamp ring each frame and draws them into its decal pages (DX-GPUDECALS).
 *
 * `?stamps=N` (default 768): the stamps a tick, at most 65 536. Stamps past what the engine's stamp ring holds between
 * two of the renderer's drains are dropped (src/core/decal.js STAMP_RING_DEFAULT_CAPACITY), so past the ring's size
 * DECAL_STAMPS stops growing with N.
 * `?resolution=` sets decalsResolution, the tile pixels per world unit: 1 gives each tile four times the pixels
 * of the default 0.5, which loads Pixi's per-tile premultiply and upload past the 3 ms floor (W21c's owner pair).
 *
 * Primary: pixi_STEP_MS (the stamps drawn); logic0's makes them. Load: DECAL_STAMPS.
 */
import { DecalStampDriver } from './decals/decalStampDriver.js';

const { Scene, Camera } = WEED;

const SEED = 0xdec411;

function decalQueryNumber(name, fallback) {
  try {
    const raw = new URLSearchParams(globalThis.location?.search || '').get(name);
    const n = Number(raw);
    return raw !== null && Number.isFinite(n) && n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}
const DECAL_RESOLUTION = decalQueryNumber('resolution', 0.5);
export const STAMPS = Math.min(Math.floor(decalQueryNumber('stamps', 768)), 65536) || 768;

export const stressSceneConfig = {
  requested: { stamps: STAMPS },
};

/** L2 intermediate bench: seeded blood-decal stamp flood each tick. */
export class DecalStampStressScene extends Scene {
  static config = {
    worldWidth: 1920,
    worldHeight: 1080,
    particle: {
      maxParticlesPerThread: 4000,
      decals: true,
      decalsTileSize: 256,
      decalsResolution: DECAL_RESOLUTION,
    },
    logic: {
      noLimitFPS: false,
      numberOfLogicWorkers: 1,
    },
    physics: {
      gravity: { x: 0, y: 0 },
      noLimitFPS: false,
    },
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 32,
      noLimitFPS: false,
    },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      maxVisibleRenderables: 2000,
    },
    lighting: {
      enabled: false,
    },
  };

  static assets = {
    textures: {
      blood: '/demos/img/blood.png',
    },
  };

  static entities = [[DecalStampDriver, 1]];

  create() {
    // The driver ticks on logic0, the one logic worker, which also runs its onSpawned: the spawn config reaches it.
    DecalStampDriver.spawn({ seed: SEED, stampsPerTick: STAMPS });

    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(0.6);
  }
}

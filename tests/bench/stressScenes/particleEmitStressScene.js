import { ParticleEmitDriver, ParticleEmitDriver32 } from './particles/particleEmitDriver.js';

const { Scene, Camera } = WEED;

const SEED = 0xc0ffee;

/**
 * ?shots=N (E-589): each tick fires N of Predator's shots (two muzzle sprites and 10 to 19 sparks each, its presets)
 * instead of the flat burst: the emit path of Predator's fight (a texture list, a spread direction, a rotation drawn
 * per particle), at a load the knob sets. 0 or absent: the burst. About 43 particles of a shot are alive at once (1 100
 * shots a tick, about 47 000 alive), so the pool holds 64 a shot past the burst's 65 535 (at most 2^24, the engine's
 * most a thread): the load keeps growing with the knob instead of stopping at a full pool.
 */
const SHOTS = (() => {
  try {
    const n = Number(new URLSearchParams(globalThis.location?.search || '').get('shots'));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
})();

const PARTICLES_PER_THREAD = Math.min(1 << 24, Math.max(65535, SHOTS * 64));

/** L2 intermediate bench: a fixed-rate burst of short-lived flat particles, what the emit costs its worker. No decals. */
export class ParticleEmitStressScene extends Scene {
  static config = {
    worldWidth: 4000,
    worldHeight: 3000,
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
      numberOfLogicWorkers: 1,
      staggeredUpdates: false,
    },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
    },
    particle: {
      maxParticlesPerThread: PARTICLES_PER_THREAD,
      decals: false,
    },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      maxVisibleRenderables: 60000,
    },
    lighting: {
      enabled: false,
    },
  };

  static entities = [[ParticleEmitDriver, 1]];

  create() {
    ParticleEmitDriver.spawn({ seed: SEED, shots: SHOTS });

    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(0.3);
  }
}

export class ParticleEmitStressScene3W extends Scene {
  static config = {
    ...ParticleEmitStressScene.config,
    logic: {
      ...ParticleEmitStressScene.config.logic,
      numberOfLogicWorkers: 3,
    },
  };

  static entities = [[ParticleEmitDriver32, 4]];

  create() {
    for (let i = 0; i < 4; i++) {
      ParticleEmitDriver32.spawn({ seed: SEED + i * 17, emitPerTick: 32 });
    }
    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(0.3);
  }
}

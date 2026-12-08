import WEED from '/src/index.js';
import { ParticleIntegrateDriver } from './particles/particleIntegrateDriver.js';

const { Scene, Camera } = WEED;

const SEED = 0xc0ffee;

/**
 * `?tween=1`: every particle fades and shrinks over its life with a rotating
 * ease, so the integrate loop runs the ease per particle (E-59). Default 0
 * keeps the untweened population.
 */
export const TWEEN = (() => {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get('tween') === '1' ? 1 : 0;
  } catch {
    return 0;
  }
})();

/**
 * `?spin=1`: every particle also turns and changes colour over its life (a
 * rotation tween, an angular velocity and a tint tween), so the integrate runs
 * sin/cos and the tint lerp per particle. A load knob for the particle worker
 * (E-80). Default 0.
 */
export const SPIN = (() => {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get('spin') === '1' ? 1 : 0;
  } catch {
    return 0;
  }
})();

/**
 * `?camRot=<radians>` turns the camera. A turned view culls particles with the
 * box around it, about twice the view at 45° on 16:9 (review E-51b). Default 0.
 */
export const CAM_ROT = (() => {
  try {
    const raw = new URLSearchParams(globalThis.location?.search || '').get('camRot');
    const v = raw ? Number(raw) : 0;
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
})();

/**
 * `?maxParticles=<n>`: the pool (particle.maxParticles), default 65535. Past 65 535 the pool takes 32-bit slot
 * ids (E-129) and the render queue is sized to the pool, so every particle in view is drawn; at the default it
 * keeps the scene's 55 000 rows. The driver's burst and top-up fill a larger pool in a few seconds and keep it
 * full (the emitter warns once that it is exhausted).
 */
export const MAX_PARTICLES = (() => {
  try {
    const raw = new URLSearchParams(globalThis.location?.search || '').get('maxParticles');
    const n = raw ? parseInt(raw, 10) : NaN;
    return Number.isFinite(n) && n > 0 ? n : 65535;
  } catch {
    return 65535;
  }
})();

/**
 * `?waitForPose=0`: pre-render does not wait for each vsync's physics pose (preRender.waitForPose false, E-198). The wait
 * turns itself off for 120 frames after a timeout, and pre-render's own step reads about 0.6 ms longer in the frames it
 * did not wait (seen in N-521's first A/B): an A/B whose sides spent different
 * shares of the window waiting reads pre-render's STEP_MS - WAIT_MS apart for the same work (N-521). Default on.
 */
export const WAIT_FOR_POSE = (() => {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get('waitForPose') !== '0';
  } catch {
    return true;
  }
})();

export const stressSceneConfig = {
  requested: { tween: TWEEN, spin: SPIN, camRot: CAM_ROT, maxParticles: MAX_PARTICLES, waitForPose: WAIT_FOR_POSE ? 1 : 0 },
};

/** L2 intermediate bench: large heighted (gravity + despawnOnGroundContact) population. No decals. */
export class ParticleIntegrateStressScene extends Scene {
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
      maxParticles: MAX_PARTICLES,
      decals: false,
    },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      maxVisibleRenderables: MAX_PARTICLES > 65535 ? MAX_PARTICLES + 16 : 55000,
    },
    lighting: {
      enabled: false,
    },
    preRender: {
      waitForPose: WAIT_FOR_POSE,
    },
  };

  static entities = [[ParticleIntegrateDriver, 1]];

  create() {
    ParticleIntegrateDriver.spawn({ seed: SEED, tween: TWEEN, spin: SPIN });

    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(0.3);
    if (CAM_ROT) Camera.setAngle(CAM_ROT);
  }
}

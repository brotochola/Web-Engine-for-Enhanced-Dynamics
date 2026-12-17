import { RayStressDriver } from './ray/rayStressDriver.js';
import { RayStressDriverNextFrame } from './ray/rayStressDriverNextFrame.js';
import { RayStressEntity } from './ray/rayStressEntity.js';
import { RayStressBusyBall } from './ray/rayStressBusyBall.js';

const { Scene, Camera } = WEED;

const OBSTACLE_COUNT = 2000;
const SEED = 0xc0ffee;

/**
 * Query knobs (E-57): `?singleCasts=N` sets the single sync casts per tick of the
 * box2d-single scenes; `?physicsLoad=busy` adds the bouncing balls to any of them,
 * and `?busyBalls=N` how many (800), so the physics step has a baseline over the
 * protocol floors. `?casts=N` (DX-SCORELOAD) sets the batched casts per tick of the other scenes (the driver's
 * default without it), so a slower machine's scoreboard can raise their load over its floor. `?queries=nextFrame`
 * (DX-QUERYHOOK): the box2d-single casts asked with Box2d.castRayClosestNextFrame and heard through onPhysicsQuery.
 */
function queryParam(name) {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get(name);
  } catch {
    return null;
  }
}
const BUSY_BALL_COUNT = parseInt(queryParam('busyBalls'), 10) > 0 ? parseInt(queryParam('busyBalls'), 10) : 800;
const NEXT_FRAME = queryParam('queries') === 'nextFrame';
const DRIVER = NEXT_FRAME ? RayStressDriverNextFrame : RayStressDriver;
// Both drivers are exports of the scene module, so every worker binds both: a worker reads no page query, so its copy
// of the module picks RayStressDriver whatever the page spawned.
export { RayStressDriver, RayStressDriverNextFrame };

/**
 * Shared L2 Ray vs Box2D stress scene.
 * Subclasses set static backend ('weedjs'|'box2d') and static physicsLoad ('idle'|'busy').
 */
export class RayVsBox2dStressScene extends Scene {
  static backend = 'weedjs';
  static physicsLoad = 'idle';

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
      // The heavy scene's 1 536 casts a tick, asked next frame.
      ...(NEXT_FRAME ? { queryRingCapacity: 2048 } : {}),
    },
    particle: {
      maxParticlesPerThread: 0,
      decals: false,
    },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      maxVisibleRenderables: 4000,
    },
    lighting: {
      enabled: false,
    },
  };

  static assets = {
    textures: {
      ball: '/demos/img/bola.png',
    },
  };

  static entities = [
    [DRIVER, 1],
    [RayStressEntity, OBSTACLE_COUNT],
    [RayStressBusyBall, BUSY_BALL_COUNT],
  ];

  create() {
    const backend = this.constructor.backend;
    const busy = (queryParam('physicsLoad') || this.constructor.physicsLoad) === 'busy';
    // The busy balls once set physics.gravity here, after the physics worker had its config: it never reached Box2D
    // (gravity applies at load), and every sitting on record ran with the static config's zero gravity, which stays.

    let a = SEED >>> 0;
    const rng = () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const margin = 64;
    const worldW = this.config.worldWidth;
    const worldH = this.config.worldHeight;

    for (let i = 0; i < OBSTACLE_COUNT; i++) {
      const isBox = rng() >= 0.7;
      RayStressEntity.spawn({
        x: margin + rng() * (worldW - 2 * margin),
        y: margin + rng() * (worldH - 2 * margin),
        shape: isBox ? 'box' : 'circle',
        radius: 4 + rng() * 16,
        width: 8 + rng() * 32,
        height: 8 + rng() * 32,
        collisionLayer: (rng() * 6) | 0,
      });
    }

    if (busy) {
      // Floor strip so the pile stays awake/colliding.
      RayStressEntity.spawn({
        x: worldW * 0.5,
        y: worldH - 40,
        shape: 'box',
        width: worldW - 80,
        height: 40,
        collisionLayer: 0,
      });
      for (let i = 0; i < BUSY_BALL_COUNT; i++) {
        RayStressBusyBall.spawn({
          x: margin + 200 + rng() * (worldW - 2 * margin - 400),
          y: margin + rng() * (worldH * 0.55),
          radius: 6 + rng() * 10,
        });
      }
    }

    const castsKnob = parseInt(queryParam('singleCasts'), 10);
    const singleCasts = castsKnob > 0 ? castsKnob : this.constructor.singleCasts;
    const batchKnob = parseInt(queryParam('casts'), 10);
    DRIVER.spawn({ seed: SEED, backend, singleCasts, ...(batchKnob > 0 ? { casts: batchKnob } : {}) });

    Camera.centerOn(worldW * 0.5, worldH * 0.5);
    Camera.setZoom(0.45);
  }
}

export class RayVsBox2dWeedIdleScene extends RayVsBox2dStressScene {
  static backend = 'weedjs';
  static physicsLoad = 'idle';
}

export class RayVsBox2dWeedBusyScene extends RayVsBox2dStressScene {
  static backend = 'weedjs';
  static physicsLoad = 'busy';
}

export class RayVsBox2dBoxIdleScene extends RayVsBox2dStressScene {
  static backend = 'box2d';
  static physicsLoad = 'idle';
}

/** Eight single sync casts per tick, each its own round trip (review E-56). */
export class RayVsBox2dBoxSingleScene extends RayVsBox2dStressScene {
  static backend = 'box2d-single';
  static physicsLoad = 'idle';
  static singleCasts = 8;
}

/** The same at a load whose baseline clears the protocol's step floors. */
export class RayVsBox2dBoxSingleHeavyScene extends RayVsBox2dBoxSingleScene {
  static singleCasts = 1536;
}

export class RayVsBox2dBoxBusyScene extends RayVsBox2dStressScene {
  static backend = 'box2d';
  static physicsLoad = 'busy';
}

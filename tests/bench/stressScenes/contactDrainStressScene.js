import {
  ContactDrainBody,
  ContactDrainBodyGas,
  ContactDrainBodyNoStay,
  ContactDrainBodyStatic,
  ContactDrainBodyStaticNoStay,
} from './contactDrain/contactDrainBody.js';

const { Scene, Camera } = WEED;

const SEED = 0xc0a7;
// ?balls=N: the pile's size (2048). ?stay=0: bodies without onCollisionStay, as in Predator, so the logic worker
// keeps no stay walk (E-302's owner scene). ?hooks=static: the same bodies with static collision hooks (E-528), which
// the logic worker calls with no instance. ?gas=1: no pile, balls that fly about the whole world with no gravity and
// bounce off each other for ever (static hooks and no stay): physics' event rings at a steady flood, every bounce a
// contact that begins, one that ends and a hit (N-732). 8 000 balls make about 3 000 of each a frame. ?logic=N: the logic
// workers, 1 to 4; each of them reads every event.
const BALLS = Number(WEED.params?.get('balls')) > 0 ? Math.floor(Number(WEED.params.get('balls'))) : 2048;
const NO_STAY = WEED.params?.get('stay') === '0';
const STATIC_HOOKS = WEED.params?.get('hooks') === 'static';
const GAS = WEED.params?.get('gas') === '1';
const LOGIC_WORKERS = Math.min(4, Math.max(1, Math.floor(Number(WEED.params?.get('logic')) || 1)));
/** The gas: px/s of each ball, along a direction of its own. */
const GAS_SPEED = 400;
const Body = GAS
  ? ContactDrainBodyGas
  : STATIC_HOOKS
    ? NO_STAY ? ContactDrainBodyStaticNoStay : ContactDrainBodyStatic
    : NO_STAY ? ContactDrainBodyNoStay : ContactDrainBody;
const WORLD_W = 2400;
const WORLD_H = 2400;

/** Seeded overlapping pile with CollisionListener so logic0 drains begin/stay/end every tick. */
export class ContactDrainStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 64,
      maxEntitiesPerCell: 255,
      noLimitFPS: false,
    },
    logic: { noLimitFPS: false, numberOfLogicWorkers: LOGIC_WORKERS },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: GAS ? 0 : 980 },
      sleeping: false,
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
    },
    lighting: { enabled: false },
  };

  static assets = {
    textures: { ball: '/demos/img/bola.png' },
  };

  static entities = [[Body, BALLS + 4]];

  create() {
    let a = SEED >>> 0;
    const rng = () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    Body.spawn({
      x: WORLD_W * 0.5,
      y: WORLD_H - 24,
      shape: 'box',
      width: WORLD_W - 80,
      height: 48,
      isStatic: true,
    });
    Body.spawn({
      x: 24,
      y: WORLD_H * 0.5,
      shape: 'box',
      width: 48,
      height: WORLD_H,
      isStatic: true,
    });
    Body.spawn({
      x: WORLD_W - 24,
      y: WORLD_H * 0.5,
      shape: 'box',
      width: 48,
      height: WORLD_H,
      isStatic: true,
    });

    const cx = WORLD_W * 0.5;
    if (GAS) {
      this._spawnGas(rng);
      Camera.centerOn(cx, WORLD_H * 0.5);
      Camera.setZoom(0.4);
      return;
    }
    const pileTop = 220;
    for (let i = 0; i < BALLS; i++) {
      const col = i % 32;
      const row = (i / 32) | 0;
      Body.spawn({
        x: cx - 240 + col * 15 + rng() * 4,
        y: pileTop + row * 13 + rng() * 4,
        radius: 8 + rng() * 4,
        shape: 'circle',
        isStatic: false,
      });
    }

    Camera.centerOn(cx, WORLD_H * 0.62);
    Camera.setZoom(0.55);
  }

  /** ?gas=1: a ceiling, then the balls on a grid over the world between the walls, each off in a direction of its own. */
  _spawnGas(rng) {
    Body.spawn({ x: WORLD_W * 0.5, y: 24, shape: 'box', width: WORLD_W - 80, height: 48, isStatic: true });
    const columns = Math.ceil(Math.sqrt(BALLS));
    const step = (WORLD_W - 140) / columns;
    for (let i = 0; i < BALLS; i++) {
      const angle = rng() * 2 * Math.PI;
      Body.spawn({
        x: 70 + ((i % columns) + 0.5) * step,
        y: 70 + (Math.floor(i / columns) + 0.5) * step,
        radius: 6 + rng() * 3,
        vx: Math.cos(angle) * GAS_SPEED,
        vy: Math.sin(angle) * GAS_SPEED,
      });
    }
  }
}

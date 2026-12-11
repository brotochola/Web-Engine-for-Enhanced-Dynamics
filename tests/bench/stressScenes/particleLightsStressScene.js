import WEED from '/src/index.js';

const { Scene, GameObject, ParticleEmitter, Camera, SharedResource, BLEND_MODES, LAYER_KIND, rng } = WEED;

// Sparks that light the ground at night (an emit's lightRadius, with lighting.particleLights): fountains of them all over a
// terrain, falling and bouncing, each with its own pool of light. What the particles' lights cost, and how they look.
//   ?lit=<n>       sparks with a light alive at once (default 1000)
//   ?unlit=<n>     sparks without one, in the same layer (default 0): what the lights' draw costs over them
//   ?radius=<px>   the largest light; the smallest is a quarter of it (default 60)
//   ?light=0.5     lighting.resolution (default 1)
//   ?backend=webgpu
function query(key, fallback) {
  try {
    const value = new URLSearchParams(globalThis.location?.search || '').get(key);
    const number = Number(value);
    return value === null || !Number.isFinite(number) ? fallback : number;
  } catch {
    return fallback;
  }
}

const BACKEND = /[?&]backend=webgpu/.test(globalThis.location?.search || '') ? 'webgpu' : 'webgl';
const LIT = query('lit', 1000);
const UNLIT = query('unlit', 0);
const RADIUS = query('radius', 60);

export const stressSceneConfig = { requested: { backend: BACKEND, lit: LIT, unlit: UNLIT, radius: RADIUS } };

/** The page's knobs, for the logic worker (which does not see the page's query string). */
export class SparkLoad extends SharedResource {
  static schema = { alive: Float32Array, radius: Float32Array };
}

const VIEW_W = 1280;
const VIEW_H = 720;
/** Where the view stands on the terrain. */
const VIEW_X = 1800;
const VIEW_Y = 1400;
const LIFE_MS = 1000;
const FOUNTAINS = 40;
const SPARKS_A_CALL = 8;

const SPARK = {
  layer: 'sparks',
  count: SPARKS_A_CALL,
  x: 0,
  y: 0,
  z: 4,
  angleXY: { min: 0, max: 360 },
  speed: { min: 0.3, max: 2.5 },
  vz: { min: 2, max: 6 },
  gravity: 0.25,
  bounces: 2,
  bounciness: 0.5,
  lifespan: LIFE_MS,
  scale: 0.08,
  tint: { min: 0xff7020, max: 0xffe080 },
  alpha: { from: 1, to: 0.2 },
  texture: '_whiteCircle_64x64',
};

/** Keeps as many sparks of each kind alive as asked for, a few from a fountain at a time. */
export class SparkFountains extends GameObject {
  static components = [];

  onSpawned() {
    this.owed = new Float64Array(2); // sparks of each kind due, lit and unlit
    this.places = Array.from({ length: FOUNTAINS }, () => ({ x: VIEW_X + rng() * VIEW_W, y: VIEW_Y + rng() * VIEW_H }));
    this.next = 0;
  }

  tick(dtRatio, deltaTime) {
    for (let kind = 0; kind < 2; kind++) {
      this.owed[kind] += (SparkLoad.alive[kind] * deltaTime) / LIFE_MS;
      const radius = kind === 0 ? SparkLoad.radius[0] : 0;
      for (; this.owed[kind] >= SPARKS_A_CALL; this.owed[kind] -= SPARKS_A_CALL) {
        const { x, y } = this.places[this.next++ % FOUNTAINS];
        ParticleEmitter.emit({ ...SPARK, x, y, lightRadius: radius > 0 ? { min: radius / 4, max: radius } : 0 });
      }
    }
  }
}

export class ParticleLightsStressScene extends Scene {
  static config = {
    worldWidth: 9984,
    worldHeight: 4992,
    seed: 0x11f7,
    physics: { enabled: false },
    logic: { numberOfLogicWorkers: 1 },
    renderer: { backend: BACKEND, ySort: true },
    particle: { decals: false },
    layers: {
      ground: { kind: LAYER_KIND.TILEMAP, tilemap: 'terrain', scale: 1, zIndex: 0.5 },
      sparks: { kind: LAYER_KIND.GPU_PARTICLES, zIndex: 4.5, maxParticles: Math.max(1024, 2 * (LIT + UNLIT)), blendMode: BLEND_MODES.ADD },
    },
    lighting: { enabled: true, baseAmbient: 0.12, resolution: query('light', 1), particleLights: true, sun: { enabled: false } },
  };

  static assets = {
    tilemaps: { terrain: { json: '/demos/map_n_flowfield/tilemap.json', png: '/demos/img/tilemap/2.png' } },
  };
  static entities = [[SparkFountains, 1]];
  static sharedResources = [[SparkLoad, SparkLoad.schema]];

  create() {
    SparkLoad.alive[0] = LIT;
    SparkLoad.alive[1] = UNLIT;
    SparkLoad.radius[0] = RADIUS;
    SparkFountains.spawn();
    Camera.centerOn(VIEW_X + VIEW_W / 2, VIEW_Y + VIEW_H / 2);
  }
}

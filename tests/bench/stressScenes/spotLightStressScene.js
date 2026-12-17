import { mulberry32 } from '../benchMath.js';
import { SpotCar, SpotProp } from './spotLight/spotLightEntities.js';

const { Scene, Camera, Decoration, LAYER_KIND } = WEED;

/**
 * Headlights at night, seen from straight above (DX-SPOT): cars driving circles over a top-down terrain tilemap, each
 * with one light at its front bumper, and rocks and parked cars casting shadows from them (basic lighting, sprite
 * shadows). The load knob is `?cars=`; `?cone=1` turns each headlight into a cone (`?aperture=` degrees, default 60;
 * `?softness=`, default 0.3), `?cone=0` (the default) leaves the same lights round: the arm to measure a cone's cost
 * against.
 *
 * `?cars=` (default 48), `?props=` (default 300), `?shadowLights=` (default 48: lighting.maxShadowCastingLights, at most
 * the cars; raise it with the cars to load the stamp), `?cone=`, `?aperture=`, `?softness=`, `?shadowRange=` (default 0: the
 * radius), `?groundScaleY=` (default 1: straight down), `?backend=webgpu`, `?faces=1` (one face decoration out of view,
 * which turns the G-buffer on by itself: the faces branch's cost alone), `?still=1` (the cars parked where they start: still frames to compare),
 * `?ambient=` (lighting.baseAmbient, default 0.06; 1 shows the ground as it is drawn).
 */
const VIEW_W = 1280;
const VIEW_H = 720;
/** The tilemap's size (416 × 208 tiles of 24 px); the view sits on its grass and paths. */
const WORLD_W = 9984;
const WORLD_H = 4992;
const VX = 1800;
const VY = 1400;
const SEED = 0x5b07;

function query(key) {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get(key);
  } catch {
    return null;
  }
}

function queryNumber(key, fallback) {
  const raw = query(key);
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const CARS = Math.max(1, Math.floor(queryNumber('cars', 48)));
export const PROPS = Math.max(0, Math.floor(queryNumber('props', 300)));
export const SHADOW_LIGHTS = Math.max(1, Math.floor(queryNumber('shadowLights', 48)));
export const CONE = queryNumber('cone', 0) === 1;
export const APERTURE = (queryNumber('aperture', 60) * Math.PI) / 180;
export const SOFTNESS = queryNumber('softness', 0.3);
export const SHADOW_RANGE = queryNumber('shadowRange', 0);
export const GROUND_SCALE_Y = queryNumber('groundScaleY', 1);
export const BACKEND = query('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const FACES = queryNumber('faces', 0) === 1;
export const STILL = queryNumber('still', 0) === 1;
export const AMBIENT = queryNumber('ambient', 0.06);

export const stressSceneConfig = {
  requested: {
    cars: CARS, props: PROPS, cone: CONE ? 1 : 0, aperture: APERTURE, softness: SOFTNESS, groundScaleY: GROUND_SCALE_Y,
    backend: BACKEND,
  },
};

const ROCKS = ['rock1', 'rock2', 'rock3', 'rock4'];

export class SpotLightStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 64, maxEntitiesPerCell: 255 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { subStepCount: 1, gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    // ?faces=1: room for its one face.
    ...(FACES ? { decoration: { maxDecorations: 8 } } : {}),
    // N-693: a row for each car, its headlight's glow and each prop, with room for the rest (4 000 up to ~1 600 cars, as
    // before): a fixed 4 000 left cars undrawn at the map's ?cars=4096.
    renderer: { backend: BACKEND, maxVisibleRenderables: Math.max(4000, 2 * CARS + PROPS + 512), ySort: false },
    layers: {
      ground: { kind: LAYER_KIND.TILEMAP, tilemap: 'terrain', scale: 1, zIndex: 0.5 },
    },
    camera: { floorScaleY: GROUND_SCALE_Y },
    lighting: {
      enabled: true,
      baseAmbient: AMBIENT,
      maxLights: CARS,
      shadows: true,
      maxShadowCastingLights: Math.min(CARS, SHADOW_LIGHTS),
      maxShadowsPerLight: 64,
      sun: { enabled: false },
    },
  };
  static assets = {
    textures: {
      car: '/demos/img/zenithal_car.png',
      rock1: '/demos/img/rock1.png',
      rock2: '/demos/img/rock2.png',
      rock3: '/demos/img/rock3.png',
      rock4: '/demos/img/rock4.png',
    },
    tilemaps: {
      terrain: { json: '/demos/map_n_flowfield/tilemap.json', png: '/demos/img/tilemap/2.png' },
    },
  };
  // The cars' pool holds today's 256 and grows with `?cars=` past it (the map of edges' searches).
  static entities = [
    [SpotCar, Math.max(256, CARS)],
    [SpotProp, 2048],
  ];

  create() {
    const rng = mulberry32(SEED);
    // ?faces=1: one face out of view, a decoration with a normal: the G-buffer turns on by itself (DX-BARRIOS).
    if (FACES) Decoration.spawn({ x: -4096, y: -4096, texture: 'rock1', faceNormalX: 0, faceNormalY: 1, faceNormalZ: 0, faceHeight: 0 });
    for (let i = 0; i < PROPS; i++) {
      const x = VX + rng() * VIEW_W;
      const y = VY + rng() * VIEW_H;
      // One in eight a parked car, the rest rocks.
      if (rng() < 0.125) {
        SpotProp.spawn({ x, y, texture: 'car', scale: 0.5, rotation: rng() * Math.PI * 2, height: 0.25 });
      } else {
        SpotProp.spawn({ x, y, texture: ROCKS[Math.floor(rng() * 4)], scale: 0.6 + rng() * 0.6, rotation: rng() * 6.283 });
      }
    }
    for (let i = 0; i < CARS; i++) {
      SpotCar.spawn({
        cx: VX + 120 + rng() * (VIEW_W - 240),
        cy: VY + 100 + rng() * (VIEW_H - 200),
        r: 60 + rng() * 140,
        // The same draws with ?still=1, so the cars stand where the moving ones start.
        w: (rng() < 0.5 ? -1 : 1) * (0.3 + rng() * 0.6) * (STILL ? 0 : 1),
        p: rng() * Math.PI * 2,
        cone: CONE ? APERTURE : 0,
        softness: SOFTNESS,
        shadowRange: SHADOW_RANGE,
      });
    }
    Camera.centerOn(VX + VIEW_W * 0.5, VY + VIEW_H * 0.5);
  }
}

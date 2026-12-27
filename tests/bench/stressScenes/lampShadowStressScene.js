import { mulberry32 } from '../benchMath.js';
import { StressBlock, StressLamp, StressWalker } from './lampShadow/lampShadowEntities.js';

const { Scene, Camera, LAYER_KIND } = WEED;

/**
 * The lamps' shadows at night (DX-SHADOW3D F7): raised lamps that cast shadows over a crowd of walkers, seen by an
 * oblique camera. The owner scene of the lamps' shadow maps (a tile a lamp); the load knobs are `?lamps=` and
 * `?walkers=`.
 *
 * `?lamps=` (default 48), `?walkers=` (default 2000), `?tile=` (lighting.lampShadowTile,
 * default 256; `auto`), `?sway=0` (the lamps still), `?elevation=` (px, default 70), `?backend=webgpu`. `?still=1`: nothing moves
 * (the walkers stand where their loops start, the lamps do not sway), for byte-for-byte captures (compareCaptures.mjs).
 * `?volumes=` (default 0): still blocks that cast box volumes, as the barrio's houses (the lamps' map draws every volume
 * once a lamp).
 * `?reach=` (px, default 300 to 380 a lamp): every lamp's radius, at half the brightness (E-593: a lamp whose shadows reach
 * much farther than the view).
 * `?perEntity=` (default 0, none): lighting.maxShadowsPerEntity, each walker's shadows from its nearest lamps only (N-330).
 * `?run=` (px/s, default 0): every lamp runs along x from one side of the world to the other and back, with `?still=1` too
 * (N-731: a fast lamp's shadows must start at the lamp; 1200 shows a step's 20 px).
 */
const WORLD_W = 2400;
const WORLD_H = 1400;
const SEED = 0x1a3b;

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

export const LAMPS = Math.max(1, Math.floor(queryNumber('lamps', 48)));
export const WALKERS = Math.max(0, Math.floor(queryNumber('walkers', 2000)));
export const TILE = query('tile') === 'auto' ? 'auto' : Math.max(32, Math.floor(queryNumber('tile', 256)));
export const REACH = Math.max(0, queryNumber('reach', 0));
export const STILL = queryNumber('still', 0) === 1;
export const SWAY = queryNumber('sway', 1) !== 0 && !STILL;
export const ELEVATION = queryNumber('elevation', 70);
export const BACKEND = query('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const VOLUMES = Math.max(0, Math.floor(queryNumber('volumes', 0)));
export const PER_ENTITY = Math.max(0, Math.floor(queryNumber('perEntity', 0)));
export const RUN = Math.max(0, queryNumber('run', 0));
/** N-185: `?ids32=1` binds 32-bit entity ids (config.entityIdWidth), as a scene past 65 535 entities does: the wide G-buffer ids. */
export const IDS32 = queryNumber('ids32', 0) === 1;
/** `?lightInterval=` (lighting.updateInterval, default 1 as the engine's): the light and the shadow maps every N frames. */
export const LIGHT_INTERVAL = Math.max(1, Math.floor(queryNumber('lightInterval', 1)));

export const stressSceneConfig = {
  requested: {
    lamps: LAMPS, walkers: WALKERS, tile: TILE, sway: SWAY ? 1 : 0, elevation: ELEVATION, backend: BACKEND,
    still: STILL ? 1 : 0, volumes: VOLUMES, perEntity: PER_ENTITY, reach: REACH, lightInterval: LIGHT_INTERVAL, run: RUN,
  },
};

export class LampShadowStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    ...(IDS32 ? { entityIdWidth: 32 } : {}),
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 64, maxEntitiesPerCell: 255 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { subStepCount: 1, gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: BACKEND, maxVisibleRenderables: Math.max(4000, WALKERS + 512) },
    camera: { pitch: 0.82 },
    layers: {
      ground: { kind: LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 },
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.08,
      shadows: true,
      maxLights: Math.max(64, LAMPS),
      maxShadowCastingLights: LAMPS,
      lampShadowTile: TILE,
      updateInterval: LIGHT_INTERVAL,
      ...(PER_ENTITY > 0 ? { maxShadowsPerEntity: PER_ENTITY } : {}),
      ...(VOLUMES > 0 ? { maxVolumes: VOLUMES + 16 } : {}),
      sun: { enabled: false },
    },
  };
  static assets = {
    textures: {
      ground: '/demos/img/box_100_100.png',
      walker: '/demos/img/bola.png',
    },
  };
  // The pools hold today's 256 lamps and 20 000 walkers, and grow with the knobs past them (the map of edges' searches).
  static entities = [
    [StressLamp, Math.max(256, LAMPS)],
    [StressWalker, Math.max(20000, WALKERS)],
    [StressBlock, Math.max(1, VOLUMES)],
  ];

  create() {
    const rng = mulberry32(SEED);
    // The lamps on a grid with some jitter; the walkers anywhere, each pacing its own small loop.
    const cols = Math.ceil(Math.sqrt(LAMPS * (WORLD_W / WORLD_H)));
    const rows = Math.ceil(LAMPS / cols);
    for (let i = 0; i < LAMPS; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      const x = ((c + 0.5) / cols) * WORLD_W + (rng() - 0.5) * 60;
      const y = ((r + 0.5) / rows) * WORLD_H + (rng() - 0.5) * 60;
      const lampRadius = 300 + rng() * 80;
      StressLamp.spawn({
        x,
        y,
        elevation: ELEVATION,
        radius: REACH > 0 ? REACH : lampRadius,
        ...(REACH > 0 ? { brightness: 0.7 } : {}),
        sway: SWAY ? 12 : 0,
        run: RUN,
        track: WORLD_W,
        phase: rng() * 6.283,
      });
    }
    for (let i = 0; i < WALKERS; i++) {
      StressWalker.spawn({
        x: rng() * WORLD_W,
        y: rng() * WORLD_H,
        r: 20 + rng() * 60,
        pace: 0.4 + rng() * 0.8,
        phase: rng() * 6.283,
        scale: 0.35 + rng() * 0.3,
        still: STILL,
      });
    }
    // The blocks after the walkers, from their own seed: the walkers stand where they did without them.
    const blockRng = mulberry32(SEED ^ 0x5eed);
    for (let i = 0; i < VOLUMES; i++) {
      StressBlock.spawn({
        x: blockRng() * WORLD_W,
        y: blockRng() * WORLD_H,
        width: 30 + blockRng() * 50,
        depth: 20 + blockRng() * 40,
        height: 30 + blockRng() * 60,
      });
    }
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
  }
}

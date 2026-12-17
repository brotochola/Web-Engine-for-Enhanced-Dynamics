import { DecalCapWalkDriver } from './decals/decalCapWalkDriver.js';

const { Scene } = WEED;

/**
 * DX-GPUDECALS step 6: the floor's cap in a world much larger than it holds. The camera walks a 40 000 px world back
 * and forth and stamps under itself; `?mb=` sets `particle.decalsMaxMegabytes` (8 by default: 128 tiles of 128 px; the
 * view and the stamps ahead of it take about 45), so the tiles left behind give their slots to the new ones. `?walk=`
 * is the camera's speed, world px a second (900 by default; 450 films at about 8 px a frame, which filmScene's jump
 * detector follows). Read DECAL_MB (at most the cap), DECAL_TILES_RECYCLED (above 0) and DECAL_STAMPS_DROPPED (0), and
 * film it: no stain in view goes.
 */
function capQueryNumber(name, fallback) {
  try {
    const raw = new URLSearchParams(globalThis.location?.search || '').get(name);
    const n = Number(raw);
    return raw !== null && Number.isFinite(n) && n >= 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

const WORLD_W = 40000;
const WORLD_H = 1200;

export class DecalCapWalkScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    particle: {
      maxParticlesPerThread: 4000,
      decals: true,
      decalsTileSize: 256,
      decalsResolution: 0.5,
      decalsMaxMegabytes: capQueryNumber('mb', 8),
    },
    logic: { noLimitFPS: false, numberOfLogicWorkers: 1 },
    physics: { gravity: { x: 0, y: 0 }, noLimitFPS: false },
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 32, noLimitFPS: false },
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: 2000 },
    lighting: { enabled: false },
  };

  static assets = {
    textures: {
      blood: '/demos/img/blood.png',
    },
  };

  static entities = [[DecalCapWalkDriver, 1]];

  create() {
    DecalCapWalkDriver.spawn({ worldWidth: WORLD_W, worldHeight: WORLD_H, walkPxS: capQueryNumber('walk', 900) });
  }
}

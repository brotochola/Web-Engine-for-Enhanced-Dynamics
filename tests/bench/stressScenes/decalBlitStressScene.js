/**
 * Decal *tile draw* stress: a floor of 16 384 tiles stamped every tick, so the renderer's stamp passes and its floor
 * pass (a quad for each tile in view) carry the load. Not DecalStampStressScene (that row is the Decal.stamp flood).
 * Primary: pixi_STEP_MS. Load: DECAL_TILES_DRAWN.
 */
import { DecalBlitDriver } from './decals/decalBlitDriver.js';

const { Scene, Camera } = WEED;

export const TILE_SIZE = 32;
export const WORLD_W = 4096;
export const WORLD_H = 4096;
export const TILES_X = WORLD_W / TILE_SIZE;
export const TILES_Y = WORLD_H / TILE_SIZE;
export const STAMPS_PER_TICK = 1024;

export class DecalBlitStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0xdecb11,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 32,
      noLimitFPS: false,
    },
    logic: { noLimitFPS: false, numberOfLogicWorkers: 1 },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
    },
    particle: {
      maxParticlesPerThread: 0,
      decals: true,
      decalsTileSize: TILE_SIZE,
      decalsResolution: 0.5,
    },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
    },
    lighting: { enabled: false },
  };

  static assets = {
    textures: {
      blood: '/demos/img/blood.png',
    },
  };

  static entities = [[DecalBlitDriver, 1]];

  create() {
    DecalBlitDriver.spawn({
      seed: 0xdecb11,
      tilesX: TILES_X,
      tilesY: TILES_Y,
      tileSize: TILE_SIZE,
      stampsPerTick: STAMPS_PER_TICK,
      cx: WORLD_W * 0.5,
      cy: WORLD_H * 0.5,
    });
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
    Camera.setZoom(0.45);
  }
}

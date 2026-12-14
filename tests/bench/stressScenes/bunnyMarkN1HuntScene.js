/**
 * Playable Bunny Mark shape at N=1 prerender (it hunted a full on-screen flag reset each frame; those flags are gone).
 * Headed hunt only. Not the 20k stress row.
 */
import { Bunny } from '/demos/bunnyMarkScene/gameObjects/bunny.js';

const { Scene, Camera } = WEED;

const N = 250000;

export class BunnyMarkN1HuntScene extends Scene {
  static config = {
    worldWidth: 1920,
    worldHeight: 1080,
    entityIdWidth: 32,
    seed: 1,
    spatial: {
      numberOfSpatialWorkers: 0,
      cellSize: 1024,
      maxNeighbors: 0,
      noLimitFPS: false,
    },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
      ySort: false,
      maxVisibleRenderables: N,
    },
    preRender: {
      skipCull: true,
      packGpuSprites: 'pixi',
      interpolation: false,
    },
    lighting: { enabled: false },
  };

  static assets = { textures: { bunny: '/demos/img/bunny.png' } };

  static entities = [[Bunny, N]];

  create() {
    const rng = globalThis.rng;
    const w = this.config.worldWidth;
    const h = this.config.worldHeight;
    for (let i = 0; i < N; i++) {
      Bunny.spawn({ x: w * rng(), y: h * rng() });
    }
    Camera.setZoom(1);
    Camera.centerOn(w * 0.5, h * 0.5);
  }
}

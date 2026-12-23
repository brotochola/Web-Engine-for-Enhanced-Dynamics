// Ecosystem: a land made with Perlin noise, and the plants and animals that live on it. Only to look at: drag, WASD or the
// arrows move the view, the wheel or a pinch zooms. README.md has the plan; params.js, what the URL can change.

import { Animal } from './animal.js';
import { CELL, Land, WORLD, curveAt, fertility, walkable } from './land.js';
import { LandWorker } from './landWorker.js';
import { ANIMALS, BACKEND, LAND_SIDE, LOGIC_WORKERS, PLANTS, SEED, SPATIAL_WORKERS } from './params.js';
import { Plant } from './plant.js';
import { Walk } from './walk.js';

const { Scene, Camera, Layer } = WEED;

const SHADERS = '/demos/ecosystemScene/shaders/';
const MAX_ZOOM = 3;

export class EcosystemScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: SEED,
    physics: { enabled: false },
    // Only the animals are in the grid (plant.js), and an animal's list is made afresh for each of its ticks, no oftener.
    spatial: {
      cellSize: 128, maxNeighbors: 64, maxEntitiesPerCell: 96, neighborTickInterval: 10, neighborReuseSkin: 0,
      numberOfSpatialWorkers: SPATIAL_WORKERS,
    },
    logic: { numberOfLogicWorkers: LOGIC_WORKERS, staggeredUpdates: true },
    particle: { maxParticlesPerThread: 0, decals: false },
    lighting: { enabled: false },
    // Every plant's picture. From far off they are under a pixel, and the land's own green stands for them.
    decoration: { maxDecorations: PLANTS },
    preRender: { startFadingDecorationsAtZoom: 0.16, hideDecorationsAtZoom: 0.08 },
    renderer: { backend: BACKEND, ySort: false, atlasScaleMode: 'linear' },
    layers: {
      land: {
        zIndex: 0,
        shader: {
          fragment: { webgl: SHADERS + 'land.frag', webgpu: SHADERS + 'land.wgsl' },
          worldRect: { width: WORLD, height: WORLD },
          textures: [{ name: 'land', format: 'rgba8unorm', size: { width: LAND_SIDE, height: LAND_SIDE } }],
          uniforms: { uSide: { value: LAND_SIDE, type: 'f32' } },
        },
      },
      // Over the land and under the animals.
      plants: { zIndex: 1, maxItems: PLANTS, ySort: false },
    },
  };

  static sharedResources = [[Land, Land.schema]];
  static customWorkers = [[LandWorker, { count: 4 }]];

  static entities = [
    [Plant, PLANTS],
    [Animal, ANIMALS],
    [Walk, LOGIC_WORKERS],
  ];

  _touches = new Map();
  _stopListening = null;

  create() {
    Layer.get('land').updateTexture('land', Land.cells);
    Camera.setFree(true, { maxZoom: MAX_ZOOM, panSpeed: 14, smoothing: 0.25 });
    this.listen();
  }

  createNewGame() {
    this.settle(Plant, PLANTS, (x, y) => fertility(x, y) > this.rng());
    this.settle(Animal, ANIMALS, (x, y) => walkable(x, y) && 0.05 + fertility(x, y) > this.rng());
    for (let k = 0; k < LOGIC_WORKERS; k++) Walk.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
    const [x, y] = this.greenest();
    Camera.setZoom(0.6);
    Camera.centerOn(x, y);
  }

  /**
   * Spawns `count` of a class at random places that `suits` takes (a land with next to none gets fewer), in the order of
   * a curve that keeps near places together. Ids go up along it, so those who live close are close in memory too: with
   * ids strewn at random over the land, the spatial worker waited on memory for most of its time.
   */
  settle(Class, count, suits) {
    const { rng } = this;
    const places = [];
    for (let tries = count * 60; places.length < count && tries > 0; tries--) {
      const x = rng() * WORLD;
      const y = rng() * WORLD;
      if (suits(x, y)) places.push({ x, y, at: curveAt(x / CELL, y / CELL) });
    }
    places.sort((a, b) => a.at - b.at);
    for (const { x, y } of places) Class.spawnIndex({ x, y });
  }

  /** Where to look first: the best of some places, by the soil round them. */
  greenest() {
    let best = [WORLD / 2, WORLD / 2];
    let most = -1;
    for (let t = 0; t < 400; t++) {
      const x = WORLD * (0.2 + this.rng() * 0.6);
      const y = WORLD * (0.2 + this.rng() * 0.6);
      let sum = 0;
      for (let k = 0; k < 24; k++) sum += fertility(x + Math.cos(k * 2.4) * k * 50, y + Math.sin(k * 2.4) * k * 50);
      if (sum > most) {
        most = sum;
        best = [x, y];
      }
    }
    return best;
  }

  /** A drag moves the view, two fingers zoom it. */
  listen() {
    const touches = this._touches;
    let spread = 0;
    const down = (event) => {
      if (event.target.closest?.('button, .debug-ui-header')) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      spread = 0;
    };
    const move = (event) => {
      const from = touches.get(event.pointerId);
      if (!from) return;
      const zoom = Camera.zoom * (innerWidth / (Camera.canvasWidth || innerWidth));
      Camera.centerOn(
        Camera.centerX - (event.clientX - from.x) / zoom / touches.size,
        Camera.centerY - (event.clientY - from.y) / zoom / touches.size,
      );
      from.x = event.clientX;
      from.y = event.clientY;
      if (touches.size !== 2) return;
      const [a, b] = [...touches.values()];
      const now = Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
      if (spread > 0) Camera.setZoom(Math.min(MAX_ZOOM, (Camera.zoom * now) / spread));
      spread = now;
    };
    const up = (event) => touches.delete(event.pointerId);
    const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]];
    for (const [type, listener] of listeners) addEventListener(type, listener);
    this._stopListening = () => listeners.forEach(([type, listener]) => removeEventListener(type, listener));
  }

  async destroy() {
    this._stopListening?.();
    this._stopListening = null;
    await super.destroy();
  }
}

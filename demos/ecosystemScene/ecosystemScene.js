// Ecosystem: a land made with Perlin noise, and the plants and animals that live on it. Only to look at: drag, WASD or the
// arrows move the view, the wheel or a pinch zooms. README.md has the plan; params.js, what the URL can change.

import { Animal } from './animal.js';
import { Census } from './census.js';
import { Hud } from './hud.js';
import { Land, WORLD, fertility, makeLand, walkable } from './land.js';
import { ANIMALS, LAND_SIDE, LISTS_EVERY, LOGIC_WORKERS, MAX_ANIMALS, MAX_PLANTS, PLANTS, SEED, SPATIAL_WORKERS } from './params.js';
import { Plant, Wind, sow } from './plant.js';
import { plantTextures } from './plantKinds.js';
import { Soil } from './soil.js';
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
    // Animals and plants are in the grid; only the animals have a list. It says who is near, and their places are read as
    // they are, so it may last a few of their ticks.
    spatial: {
      cellSize: 128, maxNeighbors: 128, maxEntitiesPerCell: 128, neighborTickInterval: LISTS_EVERY, neighborReuseMaxFrames: LISTS_EVERY + 10,
      neighborReuseSkin: 0,
      numberOfSpatialWorkers: SPATIAL_WORKERS,
    },
    logic: { numberOfLogicWorkers: LOGIC_WORKERS, staggeredUpdates: true },
    particle: { maxParticlesPerThread: 0, decals: false },
    lighting: { enabled: false },
    renderer: { backend: 'webgl', ySort: true, atlasScaleMode: 'linear' },
    layers: {
      land: {
        zIndex: 0,
        shader: {
          fragment: { webgl: SHADERS + 'land.frag' },
          worldRect: { width: WORLD, height: WORLD },
          textures: [{ name: 'land', format: 'rgba8unorm', size: { width: LAND_SIDE, height: LAND_SIDE } }],
          uniforms: { uSide: { value: LAND_SIDE, type: 'f32' } },
        },
      },
    },
  };

  static assets = { textures: plantTextures };

  static sharedResources = [[Land, Land.schema], [Soil, Soil.schema], [Census, Census.schema]];

  static entities = [
    [Plant, MAX_PLANTS],
    [Animal, MAX_ANIMALS],
    [Walk, LOGIC_WORKERS],
    [Wind, 1],
  ];

  _touches = new Map();
  _stopListening = null;
  _hud = null;

  create() {
    makeLand(Land.cells, LAND_SIDE);
    Layer.get('land').updateTexture('land', Land.cells);
    Camera.setFree(true, { maxZoom: MAX_ZOOM, panSpeed: 14, smoothing: 0.25 });
    this.listen();
  }

  /** A few of each, in the best place of the land: what becomes of them is the thing to watch. */
  createNewGame() {
    const { rng } = this;
    const [x, y] = this.greenest();
    this.settle(PLANTS, x, y, 47, (px, py) => sow(px, py, 0.3 + rng() * 0.7));
    this.settle(ANIMALS, x, y, 40, (px, py) => walkable(px, py) && Animal.spawnIndex({ x: px, y: py }) >= 0);
    for (let k = 0; k < LOGIC_WORKERS; k++) Walk.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
    Wind.spawn();
    Camera.setZoom(0.5);
    Camera.centerOn(x, y);
    this._hud = new Hud();
  }

  update() {
    this._hud?.update();
  }

  /** Has `settles` take `count` places round (x, y), as far out as gives each one `apart` px (a poor land gets fewer). */
  settle(count, x, y, apart, settles) {
    const { rng } = this;
    const reach = apart * Math.sqrt(count);
    for (let made = 0, tries = count * 30; made < count && tries > 0; tries--) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * reach;
      if (settles(x + Math.cos(a) * d, y + Math.sin(a) * d)) made++;
    }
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
      if (event.target.closest?.('button, .eco-hud, .debug-ui-header')) return;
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
    this._hud?.remove();
    this._hud = null;
    await super.destroy();
  }
}

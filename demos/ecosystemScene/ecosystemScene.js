// Ecosystem: a land made with Perlin noise, and the plants and animals that live on it. Only to look at: drag, WASD or the
// arrows move the view, the wheel or a pinch zooms. README.md has the plan; params.js, what the URL can change.

import { Animal } from './animal.js';
import { Census } from './census.js';
import { dragView } from './dragView.js';
import { Genomes } from './genes.js';
import { Hud } from './hud.js';
import { Land, WORLD, makeLand } from './land.js';
import { LAND_SIDE, LISTS_EVERY, LOGIC_WORKERS, MAX_ANIMALS, MAX_PLANTS, SEED, SPATIAL_WORKERS } from './params.js';
import { Plant, Wind } from './plant.js';
import { plantTextures } from './plantBody.js';
import { settle } from './settle.js';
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

  static assets = { textures: { ...plantTextures, hunter: '/demos/ecosystemScene/img/hunter.png' } };

  static sharedResources = [[Land, Land.schema], [Soil, Soil.schema], [Census, Census.schema], [Genomes, Genomes.schema]];

  static entities = [
    [Plant, MAX_PLANTS],
    [Animal, MAX_ANIMALS],
    [Walk, LOGIC_WORKERS],
    [Wind, 1],
  ];

  _stopListening = null;
  _hud = null;

  create() {
    makeLand(Land.cells, LAND_SIDE);
    Layer.get('land').updateTexture('land', Land.cells);
    Camera.setFree(true, { maxZoom: MAX_ZOOM, panSpeed: 14, smoothing: 0.25 });
    this._stopListening = dragView(MAX_ZOOM, 'button, .eco-hud, .debug-ui-header');
  }

  /** A few of each: what becomes of them is the thing to watch. */
  createNewGame() {
    const [x, y] = settle(this.rng);
    for (let k = 0; k < LOGIC_WORKERS; k++) Walk.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
    Wind.spawn();
    Camera.setZoom(0.45);
    Camera.centerOn(x, y);
    this._hud = new Hud();
  }

  update() {
    this._hud?.update();
  }

  async destroy() {
    this._stopListening?.();
    this._stopListening = null;
    this._hud?.remove();
    this._hud = null;
    await super.destroy();
  }
}

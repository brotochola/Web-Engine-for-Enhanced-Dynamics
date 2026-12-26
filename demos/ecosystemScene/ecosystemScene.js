// Ecosystem: a land made with Perlin noise, and the plants and animals that live on it. Only to look at: drag, WASD or the
// arrows move the view, the wheel or a pinch zooms, and a click tells how an animal, a plant or a plot is. README.md has
// the rules; params.js and rules.js, what the URL can change.

import { Animal } from './animal.js';
import { Calls } from './calls.js';
import { Census } from './census.js';
import { Clock, Sky } from './clock.js';
import { dragView } from './dragView.js';
import { MOST_FRUITS } from './flora.js';
import { Genomes } from './genes.js';
import { GroundView } from './groundView.js';
import { Hud } from './hud.js';
import { Land, WORLD, makeLand } from './land.js';
import { LAND_SIDE, LISTS_EVERY, LOGIC_WORKERS, MAX_ANIMALS, MAX_PLANTS, SEED, SPATIAL_WORKERS } from './params.js';
import { Fruits, Plant, Rain } from './plant.js';
import { Settler, greenest } from './settle.js';
import { PLOT_SIDE, Soil, makeSoil } from './soil.js';
import { Walk } from './walk.js';

const { Scene, Camera, Layer } = WEED;

const HERE = '/demos/ecosystemScene/';
const MAX_ZOOM = 4;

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
    // The fruits. From far, where they are under a pixel, they are not drawn (preRender.hideDecorationsAtZoom).
    decoration: { maxDecorations: Math.min(1_048_575, MAX_PLANTS * MOST_FRUITS) },
    lighting: { enabled: false },
    renderer: { backend: 'webgl', ySort: true, atlasScaleMode: 'nearest' },
    layers: {
      land: {
        zIndex: 0,
        shader: {
          fragment: { webgl: `${HERE}shaders/land.frag` },
          worldRect: { width: WORLD, height: WORLD },
          textures: [
            { name: 'land', format: 'rgba8unorm', size: { width: LAND_SIDE, height: LAND_SIDE } },
            { name: 'soil', format: 'rgba8unorm', size: { width: PLOT_SIDE, height: PLOT_SIDE } },
          ],
          uniforms: {
            uSide: { value: LAND_SIDE, type: 'f32' }, uShown: { value: 0, type: 'f32' }, uWarmer: { value: 0, type: 'f32' }, uYear: { value: 0, type: 'f32' },
          },
        },
      },
    },
  };

  static assets = {
    spritesheets: Object.fromEntries(['flora', 'fauna'].map((name) => [name, { json: `${HERE}img/${name}.json`, png: `${HERE}img/${name}.png` }])),
  };

  static sharedResources = [Land, Soil, Clock, Census, Calls, Genomes, Fruits].map((Class) => [Class, Class.schema]);

  static entities = [
    [Plant, MAX_PLANTS],
    [Animal, MAX_ANIMALS],
    [Walk, LOGIC_WORKERS],
    [Rain, LOGIC_WORKERS],
    [Sky, 1],
    [Settler, 1],
  ];

  _stopListening = null;
  _hud = null;
  _ground = null;

  create() {
    makeLand(Land.cells, LAND_SIDE);
    makeSoil(Soil.ground);
    Layer.get('land').updateTexture('land', Land.cells);
    this._ground = new GroundView();
    this._hud = new Hud(this._ground);
    this._ground.show(null);
    Camera.setFree(true, { maxZoom: MAX_ZOOM, panSpeed: 14, smoothing: 0.25 });
    this._stopListening = dragView(MAX_ZOOM, 'button, .eco-hud, .debug-ui-header');
  }

  createNewGame() {
    const [x, y] = greenest(this.rng);
    Sky.spawn();
    Settler.spawn({ x, y });
    for (let k = 0; k < LOGIC_WORKERS; k++) {
      Rain.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
      Walk.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
    }
    Camera.setZoom(1);
    Camera.centerOn(x, y);
  }

  update() {
    this._ground?.update();
    Layer.get('land').setUniform('uWarmer', Clock.warmer[0]);
    Layer.get('land').setUniform('uYear', Clock.year[0] % 1);
    this._hud?.update();
  }

  async destroy() {
    this._stopListening?.();
    this._stopListening = null;
    this._hud?.remove();
    this._hud = this._ground = null;
    await super.destroy();
  }
}

// Ecosystem: a land made with Perlin noise, and the plants and animals that live on it. It opens on a menu with all that a world
// can start from (startMenu.js), and then it is only to look at: drag, WASD or the arrows move the view, the wheel or a pinch
// zooms, and a click tells how an animal, a plant or a plot is. README.md has the rules; params.js and rules.js, what the URL
// can change.

import { Animal } from './animal.js';
import { Calls } from './calls.js';
import { Census, Web } from './census.js';
import { Clock, Sky } from './clock.js';
import { comeBack } from './comeBack.js';
import { dragView } from './dragView.js';
import { MOST_FRUITS } from './flora.js';
import { Genomes, fixedNumbers } from './genes.js';
import { GroundView } from './groundView.js';
import { Hud } from './hud.js';
import { Land, WORLD, landMaker, makeLand } from './land.js';
import { Newcomers } from './newcomers.js';
import { Start, fromUrl, homeFromUrl, writeStart } from './options.js';
import { LAND_SIDE, LISTS_EVERY, LOGIC_WORKERS, MAX_ANIMALS, MAX_PLANTS, MENU, SEED, SPATIAL_WORKERS } from './params.js';
import { Fruits, Plant, Rain } from './plant.js';
import { CAST, leave, newSlot, noteOf, save } from './saves.js';
import { Settler, greenest } from './settle.js';
import { PLOTS, PLOT_SIDE, Soil, findWater, grows, makeSoil, soilMaker } from './soil.js';
import { StartMenu } from './startMenu.js';
import { Walk } from './walk.js';

const { Scene, Camera, Layer } = WEED;

const HERE = '/demos/ecosystemScene/';
const MAX_ZOOM = 4;
/** Rows of the land that are made in one go. */
const PART = 256;

export class EcosystemScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: SEED,
    physics: { enabled: false },
    // Animals and plants are in the grid; only the animals have a list. It says who is near, and their places are read as
    // they are, so it may last a few of their ticks.
    spatial: {
      cellSize: LAND_SIDE > 1536 ? 192 : 128, maxNeighbors: 128, maxEntitiesPerCell: 128, neighborTickInterval: LISTS_EVERY, neighborReuseMaxFrames: LISTS_EVERY + 10,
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

  static sharedResources = [Land, Soil, Clock, Census, Web, Calls, Genomes, Fruits, Start].map((Class) => [Class, Class.schema]);

  static entities = [
    [Plant, MAX_PLANTS],
    [Animal, MAX_ANIMALS],
    [Walk, LOGIC_WORKERS],
    [Rain, LOGIC_WORKERS],
    [Sky, 1],
    [Settler, 1],
    [Newcomers, 1],
  ];

  _stopListening = null;
  _hud = null;
  _menu = null;
  _ground = null;
  _flight = null;
  /** Whether the land has fresh water, once `finish` knows. */
  _watered = null;
  /** The id this world is saved by, once it was, and what the last save tells of it (saves.js). */
  _slot = null;
  note = null;

  create() {
    this._ground = new GroundView();
    Camera.setFree(true, { maxZoom: MAX_ZOOM, panSpeed: 14, smoothing: 0.25 });
    this._stopListening = dragView(MAX_ZOOM, 'button, .eco-hud, .eco-menu, .debug-ui-header');
    this.remake(fromUrl(), 'land', MENU);
    this._ground.show(null);
  }

  /**
   * The land and its soil, or only the soil, as that world says (options.js); a sketch of them, if it is only to look at.
   * Returns on how many plots things can grow.
   */
  remake(world, what, sketch = false) {
    const every = sketch ? Math.max(2, LAND_SIDE >> 10) : 1;
    if (what === 'land') {
      makeLand(Land.cells, LAND_SIDE, world.seed, world, every);
      Layer.get('land').updateTexture('land', Land.cells);
    }
    makeSoil(Soil.ground, world.seed, world, every);
    let plots = 0;
    for (let plot = 0; plot < PLOTS; plot++) if (grows(plot)) plots++;
    return plots;
  }

  /** The same for good, by parts, for a wide land takes some seconds. `tell` is told how far it is, 0 to 1. */
  async finish(world, tell) {
    // A frame for what is told to be seen.
    const seen = () => new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve)); });
    tell(0);
    await seen();
    // The rivers of all of it are made here, before the first row: some seconds on the widest.
    const land = landMaker(Land.cells, LAND_SIDE, world.seed, world);
    const soil = soilMaker(Soil.ground, world.seed, world);
    const parts = Math.ceil(LAND_SIDE / PART);
    for (const [maker, side, share, done] of [[land, LAND_SIDE, 0.7, 0], [soil, PLOT_SIDE, 0.3, 0.7]]) {
      for (let k = 0; k < parts; k++) {
        tell(done + (share * k) / parts);
        await seen();
        maker(Math.floor((side * k) / parts), Math.floor((side * (k + 1)) / parts));
      }
    }
    Layer.get('land').updateTexture('land', Land.cells);
    tell(1);
    await seen();
    this._watered = findWater();
  }

  createNewGame() {
    const best = (seed, fits) => greenest(fixedNumbers(seed), fits);
    if (!MENU) {
      const world = fromUrl();
      this.begin(world, homeFromUrl() ?? best(world.seed));
      return;
    }
    // All of the land that fits.
    Camera.setZoom(Camera.minZoom);
    Camera.centerOn(WORLD / 2, WORLD / 2);
    this._menu = new StartMenu({
      remake: (world, what) => this.remake(world, what, true), finish: (world, tell) => this.finish(world, tell), best,
      paint: (view) => this._ground.show(view),
      start: (world, home) => {
        this._menu = null;
        this.begin(world, home);
      },
    });
  }

  /** Lets life loose on the land, round `home`. */
  begin(world, [x, y]) {
    writeStart(world);
    Start.thirst[0] = (this._watered ?? findWater()) ? 1 : 0;
    Clock.yearSeconds[0] = world.year;
    Clock.seasons[0] = world.seasons;
    Clock.mutation[0] = world.mutation;
    Clock.year[0] = world.begins / 4;
    Settler.spawn({ x, y });
    this.turn();
    this._hud = this.panel();
    this._flight = flight([x, y], MENU && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 1600 : 0);
  }

  /** What makes the year go round, the rain fall, the animals walk and the lost return: nobody that a save has to keep. */
  turn() {
    Sky.spawn();
    Newcomers.spawn();
    for (let k = 0; k < LOGIC_WORKERS; k++) {
      Rain.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
      Walk.spawn({ forceProcessOnLogicWorker: k, part: k, parts: LOGIC_WORKERS });
    }
  }

  panel(kept) {
    return new Hud(this._ground, () => this.save(), kept);
  }

  /** Puts this world away, over what was last kept of it. */
  async save() {
    this._slot ??= newSlot();
    return save(this, this._slot);
  }

  /** What a save has to keep besides the land, its soil and who lives there. */
  onSaveGame() {
    this.note = noteOf();
    return { slot: this._slot, note: this.note, panel: this._hud?.keeps() ?? null };
  }

  onLoadGame({ custom, allEntitiesRestored = false }) {
    if (!allEntitiesRestored && (custom?.note?.cast !== CAST || custom.note.side !== LAND_SIDE)) {
      // Of a page that had other species, or of another land than this address's.
      leave();
      return;
    }
    // The land and its soil came with it, but not their pictures.
    Layer.get('land').updateTexture('land', Land.cells);
    this._ground.show(null);
    comeBack();
    // The view is where it was: the free camera goes on from there, and not from where `create` turned it on.
    Camera.setFreeTarget(Camera.centerX, Camera.centerY);
    if (!allEntitiesRestored) this.turn();
    this._slot = custom?.slot ?? null;
    this._hud = this.panel(custom?.panel);
  }

  update() {
    this._ground?.update();
    Layer.get('land').setUniform('uWarmer', Clock.warmer[0]);
    Layer.get('land').setUniform('uYear', Clock.year[0] % 1);
    this._menu?.update();
    this._hud?.update();
    if (this._flight?.() === true) this._flight = null;
  }

  async destroy() {
    this._stopListening?.();
    this._stopListening = null;
    this._hud?.remove();
    this._menu?.remove();
    this._hud = this._menu = this._ground = null;
    await super.destroy();
  }
}

/** Takes the view from where it is down to a place, in so many ms: a function to call each frame, true when it is there. */
function flight([x, y], ms) {
  const [x0, y0, zoom0] = [Camera.centerX, Camera.centerY, Camera.zoom];
  const from = performance.now();
  return () => {
    const t = ms === 0 ? 1 : Math.min(1, (performance.now() - from) / ms);
    const eased = t * t * (3 - 2 * t);
    const zoom = zoom0 * (1 / zoom0) ** eased;
    // It closes in on the place as the land around it goes out of sight.
    const left = (1 / zoom - 1) / (1 / zoom0 - 1 || 1);
    Camera.setZoom(zoom);
    Camera.centerOn(x + (x0 - x) * (ms === 0 ? 0 : left), y + (y0 - y) * (ms === 0 ? 0 : left));
    return t === 1;
  };
}

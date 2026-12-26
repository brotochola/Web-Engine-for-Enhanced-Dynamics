// The farm: a game in the valley of the ecosystem (demos/ecosystemScene). The soil and the plants are its simulation, with nothing
// hidden: what a crop takes of a plot is gone from it, weeds are plants whose seeds fell there, and the seeds one keeps have
// the genes of the plant they came from. README.md tells how it is played and what is where.
//
// All that lives runs on one logic worker, and the page draws the ground, the panels and nothing else.

import { Beast, Rabbit } from './beasts.js';
import { DAWN, DAY, Clock, dayOfSeason, hourNow, seasonOf, today, turnClock } from './clock.js';
import { Farm, PLAYING, WAITING, itemInHand, startBag } from './farm.js';
import { Farmer, plotsOf } from './farmer.js';
import { MOST_FRUITS } from './flora.js';
import { Genomes } from './genes.js';
import { GroundView } from './groundView.js';
import { Hud } from './hud.js';
import { CAN, HOE, SCYTHE } from './items.js';
import { Land, WORLD, makeLand } from './land.js';
import { CLIMATE, FRESH, LAND_SIDE, MAX_PLANTS, SEED, START_DAY } from './params.js';
import { findHome, layOut, placeAt } from './place.js';
import { Fruits, Plant, Rain } from './plant.js';
import { comeBack, keep } from './saves.js';
import { Settler } from './settle.js';
import { Sky } from './sky.js';
import { PLOTS, PLOT_SIDE, Soil, makeSoil, wetOf } from './soil.js';
import { Strains } from './strains.js';
import { Builder, Lamp, Placed, Thing, Villager } from './things.js';
import { Weather } from './weather.js';

const { Scene, Camera, Layer, Sun, Transform } = WEED;

const HERE = '/demos/farmScene/';
/** The view is about so many px of the world high. */
const VIEW = 480;
const [NEAREST, FARTHEST] = [3, 0.75];
/** How much of one and the next is alike in the first plants of a species. */
const MUTATION = 0.12;

/** How light it is by the hour: one can work from six till past eight. */
const LIGHT = [[0, 0.05], [4.4, 0.05], [5.2, 0.5], [6, 0.9], [7, 1], [17, 1], [18.6, 0.86], [19.8, 0.52], [20.8, 0.2], [21.8, 0.05], [24, 0.05]];
function daylight(hour) {
  const k = LIGHT.findIndex(([at]) => at > hour);
  if (k <= 0) return LIGHT[0][1];
  const [[h0, a], [h1, b]] = [LIGHT[k - 1], LIGHT[k]];
  return a + ((b - a) * (hour - h0)) / (h1 - h0);
}

const sound = (name, volume, low = 0.94, high = 1.06) => ({ src: `${HERE}sounds/${name}.mp3`, channel: 'sfx', volume, pitch: [low, high] });

export class FarmScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: SEED,
    physics: { enabled: false },
    spatial: { cellSize: 192, maxNeighbors: 4, maxEntitiesPerCell: 128, numberOfSpatialWorkers: 1 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: true },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: Math.min(1_048_575, MAX_PLANTS * MOST_FRUITS) },
    audio: {
      channels: {
        main: { volume: 1, pan: 0, maxVoices: 8 },
        sfx: { volume: 0.7, pan: 0, maxVoices: 24 },
        air: { volume: 0.5, pan: 0, maxVoices: 4 },
        ui: { volume: 0.7, pan: 0, maxVoices: 8 },
      },
    },
    lighting: {
      enabled: true, baseAmbient: 0.05, shadows: false, resolution: 0.5,
      sun: {
        enabled: true, intensity: 1, startHour: 6, skyLight: 0.6, maxElevation: 1.1,
        dayCycle: { enabled: false },
        night: { intensity: 0.4, color: 0x7088d8, from: 0.45, to: 0.06 },
        colors: [
          { hour: 0, color: 0x5a6cb0 }, { hour: 4.6, color: 0x7a84b8 }, { hour: 5.6, color: 0xf0c0b0 }, { hour: 6.4, color: 0xffecd4 }, { hour: 8, color: 0xfff8ea },
          { hour: 12, color: 0xffffff }, { hour: 16.5, color: 0xfff4dc }, { hour: 18.4, color: 0xffdcb4 }, { hour: 19.6, color: 0xf0b4a0 }, { hour: 21, color: 0x8080bc }, { hour: 24, color: 0x5a6cb0 },
        ],
      },
    },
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
            { name: 'worked', format: 'rgba8unorm', size: { width: PLOT_SIDE, height: PLOT_SIDE } },
          ],
          uniforms: {
            uSide: { value: LAND_SIDE, type: 'f32' }, uShown: { value: 0, type: 'f32' }, uWarmer: { value: 0, type: 'f32' }, uYear: { value: 0, type: 'f32' },
            uAim: { value: [-1, -1, -1, -1], type: 'vec4<f32>' },
          },
        },
      },
      sky: {
        zIndex: 6,
        shader: {
          fragment: { webgl: `${HERE}shaders/sky.frag` },
          worldRect: { width: WORLD, height: WORLD },
          uniforms: { uRain: { value: 0, type: 'f32' }, uTime: { value: 0, type: 'f32' }, uFlash: { value: 0, type: 'f32' }, uSnow: { value: 0, type: 'f32' } },
        },
      },
    },
  };

  static assets = {
    spritesheets: {
      flora: { json: '/demos/ecosystemScene/img/flora.json', png: '/demos/ecosystemScene/img/flora.png' },
      ...Object.fromEntries(['people', 'farmstead', 'livestock'].map((name) => [name, { json: `${HERE}img/${name}.json`, png: `${HERE}img/${name}.png` }])),
    },
  };

  static audios = {
    hoe: sound('hoe', 0.6), chop: sound('chop', 0.6), fell: sound('fell', 0.8), reap: sound('reap', 0.45), water: sound('water', 0.55), pick: sound('pick', 0.55), sow: sound('sow', 0.5),
    fill: sound('fill', 0.6), coin: { ...sound('coin', 0.5, 1, 1), channel: 'ui' }, no: { ...sound('no', 0.45, 1, 1), channel: 'ui' }, page: { ...sound('page', 0.5, 1, 1), channel: 'ui' },
    dawn: { ...sound('dawn', 0.5, 1, 1), channel: 'ui' }, goal: { ...sound('goal', 0.55, 1, 1), channel: 'ui' }, thunder: sound('thunder', 0.8),
    rain: { ...sound('rain', 1, 1, 1), channel: 'air', loop: true },
  };

  static sharedResources = [Land, Soil, Clock, Weather, Farm, Strains, Genomes, Fruits].map((Class) => [Class, Class.schema]);

  static entities = [
    [Plant, MAX_PLANTS],
    [Rain, 1],
    [Sky, 1],
    [Settler, 1],
    [Builder, 1],
    [Farmer, 1],
    [Thing, 32],
    [Placed, 256],
    [Lamp, 16],
    [Villager, 8],
    [Beast, 12],
    [Rabbit, 8],
  ];

  _hud = null;
  _ground = null;
  _onWheel = null;
  _seconds = 0;

  create() {
    makeLand(Land.cells, LAND_SIDE, SEED, CLIMATE, 1);
    makeSoil(Soil.ground, SEED, {}, 1);
    Layer.get('land').updateTexture('land', Land.cells);
    this._ground = new GroundView();
    this._hud = new Hud(this, this._ground);
    this._onWheel = ({ deltaY, target }) => {
      if (target instanceof HTMLCanvasElement) this._hud.scroll(Math.sign(deltaY));
    };
    addEventListener('wheel', this._onWheel, { passive: true });
    Camera.setZoom(this.zoom());
  }

  /** The zoom that shows as much of the farm in any window. */
  zoom() {
    return Math.min(NEAREST, Math.max(FARTHEST, Math.round((innerHeight / VIEW) * 4) / 4));
  }

  createNewGame() {
    Clock.seasons[0] = 1;
    Clock.mutation[0] = MUTATION;
    Clock.runs[0] = 0;
    Clock.year[0] = 0;
    turnClock((START_DAY - 1 + DAWN / 24) * DAY);
    Farm.phase[0] = WAITING;
    Farm.home[0] = findHome();
    Farm.aim[0] = -1;
    for (let plot = 0; plot < PLOTS; plot++) Soil.damp[plot] = wetOf(plot);
    layOut(Farm.home[0]);
    startBag();
    const [x, y] = placeAt(Farm.home[0], [0, 0.55]);
    Camera.centerOn(x, y + 40);
    this.turn();
    Settler.spawn();
    Farmer.spawn({ x, y });
    this._hud.open(FRESH);
  }

  /** Who is not saved. */
  turn() {
    this._ground.show(null);
    Sky.spawn();
    Rain.spawn();
    Builder.spawn();
  }

  onSaveGame() {
    return keep(this._hud.keeps());
  }

  onLoadGame({ custom, allEntitiesRestored = false }) {
    comeBack();
    Layer.get('land').updateTexture('land', Land.cells);
    if (!allEntitiesRestored) this.turn();
    else this._ground.show(null);
    Farm.phase[0] = PLAYING;
    Farm.held[0] = 0;
    this._hud.goOn(custom?.panel);
  }

  /** To the page's first frames, and to its tests. */
  now() {
    return { day: dayOfSeason(), season: seasonOf(), hour: hourNow(), plants: Plant.getAllActive().length };
  }

  update(dtRatio) {
    this._seconds += Math.min(6, dtRatio) / 60;
    this._ground.update();
    const hour = hourNow();
    Sun.setTimeOfDay(hour);
    Sun.intensity = daylight(hour) * (1 - 0.28 * Weather.falls[0]);
    const land = Layer.get('land');
    land.setUniform('uWarmer', Clock.warmer[0]);
    land.setUniform('uYear', (((Clock.year[0] - 0.08) % 1) + 1) % 1);
    land.setUniform('uAim', this.aim());
    const sky = Layer.get('sky');
    const cold = Soil.damp.length > 0 && Clock.warmer[0] < -0.27;
    sky.setUniform('uRain', cold ? 0 : Weather.falls[0]);
    sky.setUniform('uSnow', cold ? Weather.falls[0] : 0);
    sky.setUniform('uTime', this._seconds);
    sky.setUniform('uFlash', Weather.flash[0]);
    const zoom = this.zoom();
    if (Math.abs(Camera.targetZoom - zoom) > 0.01) Camera.targetZoom = zoom;
    this._hud.update();
  }

  /** The corners of what the thing in the hand would be used on. */
  aim() {
    const plot = Farm.aim[0];
    const item = itemInHand();
    if (plot < 0 || item === 0) return [-1, -1, -1, -1];
    let plots = [plot];
    if ([HOE, CAN, SCYTHE].includes(item)) {
      const x = Transform.x[Farmer.startIndex];
      const y = Transform.y[Farmer.startIndex];
      const dx = ((plot % PLOT_SIDE) + 0.5) * 48 - x;
      const dy = (Math.floor(plot / PLOT_SIDE) + 0.5) * 48 - y;
      plots = plotsOf(plot, item, Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up');
    }
    const cols = plots.map((p) => p % PLOT_SIDE);
    const rows = plots.map((p) => Math.floor(p / PLOT_SIDE));
    return [Math.min(...cols), Math.min(...rows), Math.max(...cols), Math.max(...rows)];
  }

  async destroy() {
    removeEventListener('wheel', this._onWheel);
    this._hud?.remove();
    this._hud = this._ground = null;
    await super.destroy();
  }
}

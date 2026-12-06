// Sun Street — a day on a street, with the sun, night and mesh options on one screen. An oblique view: height only
// rises on the screen, so a house is a volume: a sprite's silhouette, flipped from its foot, cannot shadow it.
//
//   lighting.sun.night     the night's own blue light, which leaves Sun.intensity alone (N)
//   lighting.sun.colors    this scene's colours by hour: the deep orange dusk
//   Sun's publish          E overrides the day cycle in update, every frame, and nothing flickers: workers only see
//                          what the main thread leaves at the end of its frame
//   alphaBySun             windows and lamp halos come up with 'night', clouds go with a ramp, no code in update
//   layer.alpha            L, on a sprite layer and a MESH layer
//   shadowCaster.setBox    houses and cars say what they are (setBox, addLevel: volumes, with room in lighting.maxVolumes),
//                          and the GPU moves their shadows with the sun; trees and people cast their sprite, and the
//                          shadows agree
//   lamps.setWall          R: houses and cars stop the lamps and headlights (walls: lighting.walls; ?walls=0 asks for
//                          none); R sets their shadowCaster.opacity
//   LightEmitter.offsetX   the headlights sit ahead of the car and turn with it (O); the cars are carScene's
//   setSprite({ frame })   T: the trees cast another tree's silhouette, their sprite stays
//   mesh range uploads     the flag rewrites its vertices every frame and the still tufts are not sent again: the
//                          renderer's time in the panel does not grow with ?tufts=
//   WEED.params            ?carSpeed= is read on the logic worker
//   LAYER_KIND.SCREEN      P: two passes over the whole frame, a grading by the hour (warm at dusk, cool at night)
//                          and a vignette, their uniforms set from update with Layer.x.setUniform
//
// URL: ?hour=20 (start hour), ?paused=1, ?dayMinutes=1 (a whole day), ?cars=6, ?carSpeed=4, ?tufts=60000, ?walls=0, ?backend=webgpu,
// ?still=1 (nothing moves: the clock stopped, the cars, walkers, clouds and flag held, so two captures compare byte for
// byte: compareCaptures.mjs). WASD or arrows pan, the wheel zooms, H hides the panel.

import WEED from '/src/index.js';
import { LAP, ROAD_CX, ROAD_CY, ROAD_WIDTH, WORLD_H, WORLD_W } from './streetLayout.js';
import { FlagPole, GrassTufts, RoadBand, RoadDashes, StreetFlag } from './gameObjects/streetMeshes.js';
import { StreetCar, StreetCloud, StreetHouse, StreetLamp, StreetTree, StreetWalker } from './gameObjects/streetSprites.js';
import { CAR_SHEETS } from './streetCars.js';
import { SunPanel } from './sunPanel.js';

const { Scene, Camera, Decoration, GameObject, Keyboard, Layer, Sun, BLEND_MODES, LAYER_KIND } = WEED;

const param = (key, fallback) => Number(WEED.params?.get(key) ?? fallback);
const START_HOUR = param('hour', 16.5);
const DAY_MINUTES = param('dayMinutes', 1);
const CARS = Math.max(0, Math.floor(param('cars', 6)));
const TUFTS = Math.max(1, Math.floor(param('tufts', 60000)));
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const WALLS = param('walls', 1) === 1;
const STILL = WEED.params?.get('still') === '1';

const NIGHT_INTENSITY = 0.14;
const ECLIPSE_INTENSITY = 0.02;
const FADED_ALPHA = 0.3;
const CLOUD_ALPHA = 0.55;
const HEADLIGHT_OFFSET = 110;
const SCRUB_HOURS = 0.06; // per frame
const VIGNETTE = 0.4;
const shaderUrl = (file) => new URL(`./shaders/${file}`, import.meta.url).href;

/** 1 at `at`, 0 from `width` hours away. */
function near(hour, at, width) {
  const d = Math.abs(hour - at);
  return d >= width ? 0 : 1 - d / width;
}

const HOUSE_ROWS = [
  { y: 320, xs: [330, 630, 930, 1230, 1530] },
  { y: 680, xs: [480, 780, 1320] },
  { y: 1040, xs: [330, 630, 930, 1230, 1530] },
];
const HOUSES = HOUSE_ROWS.reduce((sum, row) => sum + row.xs.length, 0);
const LAMPS = [
  [555, 345], [855, 345], [1155, 345],
  [450, 852], [750, 852], [1050, 852], [1350, 852],
];
const FLAG = { x: 1020, y: 680 };
const CLOUDS = [
  { x: 200, y: 220, scale: 1.1, drift: 0.5 },
  { x: 900, y: 620, scale: 0.8, drift: 0.35 },
  { x: 1500, y: 900, scale: 1, drift: 0.42 },
];
const WALKERS = 8;
const WALKER_SHEETS = ['amarillo_01', 'female_01', 'amarillo_02', 'female_03'];

export class SunStreetScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 7,
    spatial: { cellSize: 128, maxNeighbors: 128, noLimitFPS: false },
    logic: { noLimitFPS: false },
    physics: { noLimitFPS: false, gravity: { x: 0, y: 0 } },
    particle: { noLimitFPS: false, maxParticles: 0, decals: false },
    decoration: { maxDecorations: 64 },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
      ySort: true,
      maxMeshVerts: TUFTS * 3 + 8000,
      maxMeshIndices: TUFTS * 3 + 16000,
    },
    layers: {
      grass: { kind: LAYER_KIND.TILING, texture: 'grass', tileScale: 1, parallax: 1, zIndex: 0 },
      tufts: { kind: LAYER_KIND.MESH, zIndex: 0.4 },
      sidewalk: { kind: LAYER_KIND.MESH, zIndex: 0.45 },
      street: { kind: LAYER_KIND.MESH, zIndex: 0.5 },
      flags: { kind: LAYER_KIND.MESH, zIndex: 3 },
      clouds: { zIndex: 4, ySort: false, alpha: CLOUD_ALPHA, alphaBySun: { from: 0.15, to: 0.5 } },
      nightGlows: { zIndex: 5.6, ySort: false, blendMode: BLEND_MODES.ADD, alphaBySun: 'night' },
      // Over everything, each on the frame drawn under it. Both only map a pixel's colour (pointwise), so the engine draws
      // them in one full-screen pass.
      grade: {
        kind: LAYER_KIND.SCREEN,
        zIndex: 100,
        shader: { fragment: 'streetGrade', pointwise: true, uniforms: { uWarm: { value: 0, type: 'f32' }, uNight: { value: 0, type: 'f32' } } },
      },
      vignette: {
        kind: LAYER_KIND.SCREEN,
        zIndex: 101,
        shader: { fragment: 'streetVignette', pointwise: true, uniforms: { uAmount: { value: VIGNETTE, type: 'f32' } } },
      },
    },
    lighting: {
      enabled: true,
      // The houses and the cars are walls that stop the lamps and the headlights (streetSprites.js); ?walls=0 sets none.
      walls: WALLS,
      baseAmbient: 0.06,
      shadows: true,
      maxVolumes: HOUSES + CARS, // each house's box and tank, each car's body and cabin
      maxShadowCastingLights: 8,
      maxShadowsPerLight: 24,
      sun: {
        enabled: true,
        startHour: START_HOUR,
        shadowAlpha: 0.7,
        // The noon sun 70° up, not overhead: a car keeps a shadow a third of its height long (1 / tan 70° = 0.36), so it
        // stands out at noon too.
        maxElevation: 70,
        dayCycle: { enabled: true, dayDurationMinutes: DAY_MINUTES },
        night: { intensity: NIGHT_INTENSITY, color: 0x4a6cff, from: 0.4, to: 0.1 },
        colors: [
          { hour: 0, color: 0x1a1a2e },
          { hour: 5, color: 0x2d4a6e },
          { hour: 6.5, color: 0xff8855 },
          { hour: 8, color: 0xffeedd },
          { hour: 12, color: 0xffffff },
          { hour: 16, color: 0xffeedd },
          { hour: 18, color: 0xff9a55 },
          { hour: 19.5, color: 0xff5522 },
          { hour: 21, color: 0x2d4a6e },
          { hour: 24, color: 0x1a1a2e },
        ],
      },
    },
  };

  static assets = {
    textures: {
      grass: '/demos/img/bg.png',
      house1: '/demos/img/house1.png',
      house2: '/demos/img/house2.png',
      tree1: '/demos/img/tree1.png',
      tree2: '/demos/img/tree2.png',
      tallLight: '/demos/img/tallLight.png',
      cloud: '/demos/img/cloud.png',
      halo: '/demos/sunStreetScene/halo.png',
      square: '/demos/img/10_10_square.png',
    },
    shaders: {
      streetGrade: { webgl: shaderUrl('grade.frag'), webgpu: shaderUrl('grade.wgsl') },
      streetVignette: { webgl: shaderUrl('vignette.frag'), webgpu: shaderUrl('vignette.wgsl') },
    },
    spritesheets: {
      // The standard cars (streetCars.js lists them), each under its own name.
      ...Object.fromEntries(CAR_SHEETS.map((name) => [name, { json: `/demos/img/autos/${name}.json`, png: `/demos/img/autos/${name}.png` }])),
      ...Object.fromEntries(WALKER_SHEETS.map((name) => [name, { json: '/demos/img/civil1.json', png: `/demos/img/people/${name}.png` }])),
    },
  };

  static entities = [
    [GrassTufts, 1],
    [RoadBand, 2],
    [RoadDashes, 1],
    [StreetHouse, HOUSES],
    [StreetTree, 10],
    [StreetLamp, LAMPS.length],
    [StreetWalker, WALKERS],
    [StreetCar, CARS],
    [StreetCloud, CLOUDS.length],
    [StreetFlag, 1],
    [FlagPole, 1],
  ];

  _panel = null;
  _nightOn = true;
  _eclipse = false;
  _paused = param('paused', 0) === 1 || STILL;
  _headlightsAhead = true;
  _treeShadows = false;
  _faded = false;
  _occluders = true;
  _post = true;
  _warm = -1;
  _night = -1;
  _nextReadout = 0;

  create() {
    Sun.setTimeOfDay(START_HOUR);
    Camera.setFree(true, { panSpeed: 12 });
    Camera.setFreeTarget(WORLD_W * 0.5, WORLD_H * 0.5);
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
    Camera.setZoom(Math.min(innerWidth / WORLD_W, innerHeight / WORLD_H));
    this._applyClock();

    this._panel = new SunPanel([
      { key: ' ', keyName: 'Space', label: 'Clock', note: 'Z and X move the hour, held. H hides this panel', press: () => this._togglePause() },
      { key: 'n', keyName: 'N', label: 'Night light', note: 'A blue light of its own: Sun.intensity, lamps and shadows stay', press: () => this._toggleNight() },
      { key: 'e', keyName: 'E', label: 'Eclipse', note: 'update overrides Sun.intensity after the cycle, every frame: it must not flicker', press: () => this._toggleEclipse() },
      { key: 'o', keyName: 'O', label: 'Headlights', note: 'At night. LightEmitter.offsetX: the pool ahead of the car, through the bends', press: () => this._toggleHeadlights() },
      { key: 'r', keyName: 'R', label: 'Light occluders', note: 'At night. Houses and cars stop the lamps and headlights', press: () => this._toggleOccluders() },
      { key: 't', keyName: 'T', label: 'Tree shadows', note: 'shadowCaster.setSprite({ frame }): another silhouette, the same sprite', press: () => this._toggleTreeShadows() },
      { key: 'l', keyName: 'L', label: 'layer.alpha', note: 'On the road (MESH layers) and the clouds (a sprite layer)', press: () => this._toggleFade() },
      { key: 'p', keyName: 'P', label: 'Post', note: 'LAYER_KIND.SCREEN: a grading by the hour, then a vignette, over the whole frame', press: () => this._togglePost() },
    ]);
    // ?still=1: the panel hidden, so a capture of the page holds the whole picture and no live readout (H shows it).
    if (STILL) this._panel.toggle();
    this._showStates();
  }

  createNewGame() {
    GrassTufts.spawn({ x: WORLD_W * 0.5, y: WORLD_H * 0.5, count: TUFTS });
    RoadBand.spawn({ x: ROAD_CX, y: ROAD_CY, layer: 'sidewalk', width: ROAD_WIDTH + 36, tint: 0xb4b0a4 });
    RoadBand.spawn({ x: ROAD_CX, y: ROAD_CY, layer: 'street', width: ROAD_WIDTH, tint: 0x6a6c72 });
    RoadDashes.spawn({ x: ROAD_CX, y: ROAD_CY });

    let house = 0;
    for (const row of HOUSE_ROWS) {
      for (const x of row.xs) {
        const texture = house++ % 2 === 0 ? 'house1' : 'house2';
        StreetHouse.spawn({ x, y: row.y, texture });
        Decoration.spawn({ x: x + (texture === 'house1' ? 40 : 34), y: row.y - 51, texture: 'square', layer: 'nightGlows', tint: 0xffb648, scaleX: 6.4, scaleY: 3.8, anchorY: 0.5, alpha: 0.6 });
      }
    }
    for (const row of [HOUSE_ROWS[0], HOUSE_ROWS[2]]) {
      for (let i = 0; i < row.xs.length - 1; i++) {
        StreetTree.spawn({ x: row.xs[i] + 150, y: row.y + 4, texture: i % 2 === 0 ? 'tree1' : 'tree2', scale: 0.85 });
      }
    }
    StreetTree.spawn({ x: 630, y: 640, texture: 'tree1', scale: 0.8 });
    StreetTree.spawn({ x: 1170, y: 640, texture: 'tree2', scale: 0.8 });

    for (const [x, y] of LAMPS) {
      StreetLamp.spawn({ x, y });
      Decoration.spawn({ x, y: y - 118, texture: 'halo', layer: 'nightGlows', tint: 0xffc070, scaleX: 1.6, scaleY: 1.6, anchorY: 0.5, alpha: 0.8 });
    }
    for (let i = 0; i < WALKERS; i++) {
      const y = i < WALKERS / 2 ? 336 : 844;
      StreetWalker.spawn({ x: 300 + i * 170, y, sheet: WALKER_SHEETS[i % WALKER_SHEETS.length], from: 280, to: 1520, direction: i % 2 === 0 ? 1 : -1 });
    }
    for (let i = 0; i < CARS; i++) {
      StreetCar.spawn({ x: ROAD_CX, y: ROAD_CY, sheet: CAR_SHEETS[i % CAR_SHEETS.length], distance: (i / CARS) * LAP, offset: HEADLIGHT_OFFSET });
    }
    for (const cloud of CLOUDS) StreetCloud.spawn(cloud);
    FlagPole.spawn({ x: FLAG.x, y: FLAG.y });
    StreetFlag.spawn({ x: FLAG.x + 3, y: FLAG.y - 136 });
  }

  update(dtRatio) {
    if (Keyboard.isPressed(' ')) this._togglePause();
    if (Keyboard.isPressed('n')) this._toggleNight();
    if (Keyboard.isPressed('e')) this._toggleEclipse();
    if (Keyboard.isPressed('o')) this._toggleHeadlights();
    if (Keyboard.isPressed('r')) this._toggleOccluders();
    if (Keyboard.isPressed('t')) this._toggleTreeShadows();
    if (Keyboard.isPressed('l')) this._toggleFade();
    if (Keyboard.isPressed('p')) this._togglePost();
    if (Keyboard.isPressed('h')) this._panel.toggle();
    if (Keyboard.z) Sun.setTimeOfDay((Sun.hour + 24 - SCRUB_HOURS * dtRatio) % 24);
    if (Keyboard.x) Sun.setTimeOfDay((Sun.hour + SCRUB_HOURS * dtRatio) % 24);
    // After the cycle, as a game overrides the sun. Workers read this value, never the cycle's.
    if (this._eclipse) Sun.intensity = ECLIPSE_INTENSITY;
    this._gradeByHour();

    const now = performance.now();
    if (now >= this._nextReadout) {
      this._nextReadout = now + 250;
      this._showReadout();
    }
  }

  async destroy() {
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }

  _applyClock() {
    this.config.lighting.sun.dayCycle.enabled = !this._paused;
  }

  /** The grading follows the hour: warm around dawn and dusk, cool with the night. Written only when it moves. */
  _gradeByHour() {
    const hour = Sun.hour;
    const warm = Math.round(Math.max(near(hour, 19, 1.6), 0.6 * near(hour, 6.5, 1.2)) * 100) / 100;
    const night = Math.round(Sun.nightFactor * 100) / 100;
    if (warm !== this._warm) {
      this._warm = warm;
      Layer.grade.setUniform('uWarm', warm);
    }
    if (night !== this._night) {
      this._night = night;
      Layer.grade.setUniform('uNight', night);
    }
  }

  _togglePost() {
    this._post = !this._post;
    Layer.grade.visible = this._post;
    Layer.vignette.visible = this._post;
    this._showStates();
  }

  _togglePause() {
    this._paused = !this._paused;
    this._applyClock();
    this._showStates();
  }

  _toggleNight() {
    this._nightOn = !this._nightOn;
    Sun.nightIntensity = this._nightOn ? NIGHT_INTENSITY : 0;
    this._showStates();
  }

  _toggleEclipse() {
    this._eclipse = !this._eclipse;
    if (!this._eclipse) Sun.setTimeOfDay(Sun.hour); // a stopped clock would keep the override
    this._showStates();
  }

  _toggleHeadlights() {
    this._headlightsAhead = !this._headlightsAhead;
    // Every live car by index: the page makes an entity's instance only when asked for it (GameObject.get).
    for (const i of StreetCar.getAllActive()) {
      GameObject.get(i).lightEmitter.offsetX = this._headlightsAhead ? HEADLIGHT_OFFSET : 0;
    }
    this._showStates();
  }

  _toggleOccluders() {
    this._occluders = !this._occluders;
    for (const type of [StreetHouse, StreetCar]) {
      for (const i of type.getAllActive()) {
        // How much light the wall takes out (setWall takes the caster's opacity).
        GameObject.get(i).shadowCaster.opacity = this._occluders ? 1 : 0;
      }
    }
    this._showStates();
  }

  _toggleTreeShadows() {
    this._treeShadows = !this._treeShadows;
    for (const i of StreetTree.getAllActive()) {
      const tree = GameObject.get(i);
      // The frame stands where the sprite does, at its anchor: the foot.
      if (this._treeShadows) tree.shadowCaster.setSprite({ frame: 'tree2', scaleX: 1.5, scaleY: 1.5 });
      else tree.shadowCaster.setSprite();
    }
    this._showStates();
  }

  _toggleFade() {
    this._faded = !this._faded;
    Layer.get('street').alpha = this._faded ? FADED_ALPHA : 1;
    Layer.get('sidewalk').alpha = this._faded ? FADED_ALPHA : 1;
    Layer.get('clouds').alpha = this._faded ? FADED_ALPHA * CLOUD_ALPHA : CLOUD_ALPHA;
    this._showStates();
  }

  _showStates() {
    const panel = this._panel;
    panel.show(' ', this._paused ? 'stopped' : 'running');
    panel.show('n', this._nightOn ? 'on' : 'off');
    panel.show('e', this._eclipse ? 'on' : 'off');
    panel.show('o', this._headlightsAhead ? `${HEADLIGHT_OFFSET} px ahead` : 'on the car');
    panel.show('r', !WALLS ? 'needs ?walls=1 (lighting.walls)' : this._occluders ? 'on' : 'off');
    panel.show('t', this._treeShadows ? 'a big tree' : "the sprite's");
    panel.show('l', this._faded ? String(FADED_ALPHA) : '1');
    panel.show('p', this._post ? 'on' : 'off');
  }

  _showReadout() {
    const hour = Sun.hour;
    const hh = String(Math.floor(hour)).padStart(2, '0');
    const mm = String(Math.floor((hour % 1) * 60)).padStart(2, '0');
    const ms = this.readWorkerStepMs();
    this._panel.readout.textContent =
      `${hh}:${mm}   sun ${Sun.intensity.toFixed(2)}   night ${Sun.nightFactor.toFixed(2)}   shadow ${Sun.shadowOpacity.toFixed(2)}\n` +
      `renderer ${ms.renderer.toFixed(2)} ms   pre-render ${ms.preRender.toFixed(2)} ms   logic ${ms.logic.toFixed(2)} ms\n` +
      `${TUFTS.toLocaleString('en')} still tufts beside a waving flag`;
  }
}

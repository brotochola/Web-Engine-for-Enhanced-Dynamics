// Buenos Aires: Parque Chas, a barrio of the city, as the Editor de Barrios exports it (its package is barrio/), lit by
// WeedJS's 3D light: every wall lit as the surface it is (the houses are faces with a normal each), the sun's and the
// lamps' shadows from shadow maps, each surface's self-shadow, depth by the pixel. The people are the demos'
// standard LPC characters and the cars the standard MinZiin ones, each with its height map; the loose objects are the
// standard objects. The cars keep the traffic law (traffic.js); lamps, headlights and windows come on with the hour.
//
//   barrioLoader.js   the only file that knows the package (scene file, meta.js, the gzipped binaries)
//   town.js           what every part shares; townObjects.js houses, trees, objects, traffic lights, the fountain;
//   cars.js           the cars; carModels.js which model each car is; walkers.js the people; traffic.js the law;
//   litWindows.js     the windows at dusk; standardObjects.js the objects' index, as the classes need it
//
// URL: ?hour=17.5, ?dayMinutes=8 (0 stops the clock), ?people=5000 (default 5000, 2000 on 4 logical cores or fewer; up
// to 100 000), ?view=0.05 (the share of the barrio in view: the zoom from the canvas's size),
// ?resolution=0.5, ?backend=webgpu, ?relief=0 (the floor lit flat: no kerb shadows, no cobbles in relief), ?floorCache=0
// (paint the floor every frame), ?still=1 (cars and people stopped where they are born, the panel's C and P: two loads
// show the same street), ?pan=40 (the camera drifts right by itself, world px a second), ?police=33 (how many of the
// people are police officers on foot: one in 150 by default). `people` and `view` are the barrio's load knobs, the
// capacity entries of tests/bench/runCapacity.mjs.
// The camera is WeedJS's free camera (WASD or the arrows, the wheel toward the pointer; the barrio always fills the screen), plus
// dragging and pinching; Z and X move the hour while held; H hides the panel.

import { SunPanel } from '../sunStreetScene/sunPanel.js';
import { LoadingLine } from './loadingLine.js';
import { loadBarrio, parseBarrioScene } from './barrioLoader.js';
import {
  META, BARRIO, PX_PER_M, param, OFF, TOWN_SWITCHES, TownSwitches, TRAFFIC, TRAFFIC_RESOURCE, CROSSING_STRIDE, Traffic,
  ROUNDABOUT,
} from './town.js';
import { Casa, Arbol, Prop, Semaforo, SemaforoLuz, Fuente } from './townObjects.js';
import { AutoIA, AutoEstacionado, Baliza, LuzAuto } from './cars.js';
import { Persona, Agente, PEOPLE_SHEETS, OFFICER_CHARACTERS, OFFICER_ACTIONS, LPC_UNUSED, WALK_FIELDS } from './walkers.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { CAR_DIR, CAR_SHEETS, POLICE_DRIVING_MINIMUM, chooseCarSheets } from './carModels.js';
import { LitWindows } from './litWindows.js';
import { worldToFloorMetres } from './traffic.js';
import {
  OBJECT_NAMES, OBJECT_DECORATIONS, TRAFFIC_LIGHT_OBJECT, objectNamed, objectSheetSpecs, objectDecoration, isSolid,
  solidRadiusPx,
} from './standardObjects.js';

const {
  Scene, Camera, Decoration, Keyboard, Mouse, Layer, LightEmitter, NavGrid, SharedResource, Sun,
  LAYER_KIND, rng,
} = WEED;

const SCENE_FILE = `${BARRIO}parquechas.scene.json`;
/**
 * The barrio's own files: its floor, its traffic (when it has crossings) and its scene file. Listed in static
 * assets.files, the engine fetches them beside the atlas and the sounds and hands them to preload() as this.files;
 * fetched in preload() they cost about 200 ms of every start after the workers were ready.
 */
const BARRIO_FILES = {
  floor: { url: `${BARRIO}piso.bin.gz`, decompress: 'gzip' },
  ...(TRAFFIC.n ? { traffic: { url: `${BARRIO}transito.bin.gz`, decompress: 'gzip' } } : {}),
  scene: { url: SCENE_FILE, as: 'text' },
};
const START_HOUR = param('hour', 17.5);
const DAY_MINUTES = param('dayMinutes', 8);
const RESOLUTIONS = [0.25, 0.5, 1];
const RESOLUTION = RESOLUTIONS.includes(param('resolution', 0.5)) ? param('resolution', 0.5) : 0.5;
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
/**
 * The floor is painted pixel by pixel by its shader (floor.frag), which costs about a third of the GPU's frame. The
 * engine keeps it painted while the camera holds (E-504, a worldRect layer's default). `?floorCache=0` paints it every
 * frame, to compare.
 */
const FLOOR_CACHE = WEED.params?.get('floorCache') !== '0';
/** `?still=1`: the cars and the people stopped from the start (the panel's C and P), so two loads compare picture for picture. */
const STILL = WEED.params?.get('still') === '1';
/**
 * A lid's shadow on its own box, an arm's on its body (lighting.selfShadow): the light pass walks each pixel's ray toward
 * the sun and every lamp over the faces' heights. `?selfShadow=0` turns it off, to weigh it.
 */
const SELF_SHADOW = WEED.params?.get('selfShadow') !== '0';
/**
 * The floor's relief for the light (DX-CURBS, floorNormal.frag): the kerbs' shadow strip from the sun, the kerb's face and
 * the cobbles lit by the sun and the lamps. `?relief=0` leaves it out (no normalFragment: the floor lit flat, as before);
 * the panel's R turns it off and on while the scene runs.
 */
const RELIEF = WEED.params?.get('relief') !== '0';
/**
 * The light (its shadow maps and its pass) computed every second frame, the rest every frame (lighting.updateInterval,
 * N-508). `?lightInterval=1` computes it every frame, to weigh what the interval saves and see what it shows;
 * `?lightInterval=3` every third.
 */
const LIGHT_INTERVAL = param('lightInterval', 2);
/** `?pan=40`: the camera drifts right that many world px a second by itself, to measure a view that never holds. */
const PAN_DRIFT = param('pan', 0);
/** `?panY=-60`: the same drift up or down the screen (negative: north), to film what a vertical pan does to walls. */
const PAN_DRIFT_Y = param('panY', 0);
/** `?focus=14668,5252&zoom=4`: the camera starts with that world point in the middle of the view, at that zoom, to film or
 * capture one place again (the overlay's cam is the view's top-left corner: add half the canvas over the zoom). */
const START_FOCUS = (WEED.params?.get('focus') || '').split(',').map(Number);
const START_ZOOM = param('zoom', 0);
/**
 * `?view=0.05`: the share of the barrio's area the view covers, the zoom set from the canvas's size: the load knob of the
 * drawing (BACKLOG_END_PLAN stage 7), since the more of the barrio is in view, the more walls, lamps, trees and people
 * are drawn and lit. Without it the camera starts at zoom 1.2 (or `?zoom=`), about 0.009 of the barrio on a 1920 x 1080
 * canvas; `?view=` wins over `?zoom=`. The camera keeps the barrio filling the screen, which stops the view at about 0.8
 * of it on that canvas.
 */
const VIEW_SHARE = param('view', 0);
const CORES = globalThis.navigator?.hardwareConcurrency || 4;
/**
 * How many people walk when the URL does not say: 5000, or 2000 on a machine with 4 logical cores or fewer (a 2-core
 * laptop). There every engine thread, the GPU driver and Chrome's GPU process share the same few cores, and the barrio
 * ran short of CPU with 5000 (physics took 35 ms a step on the Intel HD 620 laptop). `?people=` sets it either way.
 */
const DEFAULT_PEOPLE = CORES <= 4 ? 2000 : 5000;
/**
 * `?physicsWorkers=N`: Box2D's solver threads (physics.numberOfPhysicsWorkers; the engine's default, 4, without it), to
 * weigh them on a machine with few cores, where every thread of the engine shares them.
 */
const PHYSICS_WORKERS = param('physicsWorkers', 0);
/** The night's own blue light (lighting.sun.night), on the N key. */
const NIGHT_LIGHT = 0.25;
/** Hours the clock moves a frame while Z or X is held. */
const SCRUB_HOURS = 0.04;
/** J: noon, dusk, night, dawn. */
const HOURS = [12, 18.6, 22, 6.2];
/** The engine's load steps (Scene.onLoadProgress), as the loading screen names them. */
const STEP_NAMES = {
  audio: 'audio', scripts: 'scripts', buffers: 'shared memory', adobe: 'animations', atlas: 'sprite atlas', tilemaps: 'tile maps',
  flowfields: 'flowfields', files: 'the barrio\'s files', shaders: 'shader sources', sounds: 'sounds', workers: 'workers',
  world: 'the barrio',
};

// ---- the pools, from the package's counts (meta.js) ----

const count = (key, fallback = 0) => (Number.isFinite(META[key]) ? META[key] : fallback);
const HOUSES = count('nCasas');
const TREES = count('nArboles');
/** Every loose object the barrio places: the solid ones are entities, the rest decorations (the baked shadows' layer). */
const OBJECTS_PLACED = count('nProps');
/**
 * The loose objects that stop a car, each a Prop entity (spawnProp), not counting the traffic lights and the fountains,
 * which have pools of their own: 3 207 of Parque Chas's 32 285 objects. Sized to all of them, the pool's idle slots grew
 * the engine's block. A package without the count gets room for every object.
 */
const SOLID_PROPS = count('nPropsSolidos', OBJECTS_PLACED);
/** Every traffic light the barrio places (META.nSemaforos): those at a crossing the traffic table knows and the rest. */
const TRAFFIC_LIGHTS = count('nSemaforos', TRAFFIC.nSem | 0);
/** The barrio's fountains, each throwing its water. */
const FOUNTAINS = count('nFuentes', 4);
const CAR_PLACES = count('nAutos');
const DRIVING_CARS = count('nAutosM', CAR_PLACES);
/** The editor's police cars, and the driving ones the scene adds (carModels.js). */
const POLICE_CARS = count('nPoli', CAR_PLACES) + POLICE_DRIVING_MINIMUM;
const PARKED_CARS = Math.max(0, CAR_PLACES - DRIVING_CARS);
/** Every pool but the people's: the barrio's own entities, with room. */
const POOLS_BUT_PEOPLE =
  HOUSES + 8 + TREES + 8 + SOLID_PROPS + 64 + TRAFFIC_LIGHTS + 8 + 4 * (TRAFFIC_LIGHTS + 8) + FOUNTAINS + 4 +
  DRIVING_CARS + 8 + PARKED_CARS + 8 + DRIVING_CARS + 8 + 2 * POLICE_CARS + 8;
/**
 * The most people `?people=` takes, the barrio's load knob for its workers (BACKLOG_END_PLAN stage 7). The engine holds
 * 1 048 575 entities (N-253, DX-ENT1M; 32-bit ids past 65 535 by themselves), but memory stops the barrio first: 100 000
 * people boot (physics at 87 ms a step, logic0 at 34 ms: far past any frame), 200 000 ran Box2D out of its memory, and
 * at 400 000 Box2D's memory and the engine's block pass the 2 GB they share (headless Chrome, 2026-12-19).
 */
const PEOPLE_MAX = 100000;
const PEOPLE = Math.max(0, Math.min(PEOPLE_MAX, Math.floor(param('people', DEFAULT_PEOPLE))));
/** How many of the people are police officers on foot (`?police=`): one in 150 by default, a few in any view. */
const OFFICERS = Math.max(0, Math.min(PEOPLE, Math.floor(param('police', PEOPLE / 150))));
/**
 * Box2D's command ring (physics.commandRingCapacity): every person queues one command as it spawns (its fixed rotation),
 * all in the load's one burst, and a command the ring has no room for is lost. 65 536 holds the barrio with up to
 * 16 384 people; a bigger crowd gets twice its people plus that margin, rounded up to a power of two (32 bytes a
 * command: 8 MB at 100 000 people).
 */
const PHYSICS_COMMAND_RING = Math.max(65536, 2 ** Math.ceil(Math.log2(2 * PEOPLE + 32768)));
/**
 * Box2D's own memory (physics.wasmMemoryMB): 4 KB a body, 467 MB at 100 000 people (115 000 bodies), which runs (headless
 * Chrome, 2026-12-20). 292 MB ran out during the run, with the Prop pool at every object placed as well as at the solid
 * ones (N-705): the crowd's contacts, not the pool's spare slots, set the peak. Never less than the 128 MB the barrio
 * has with its default crowd. The engine's block shares Box2D's 2 GB and grows with the
 * entities too.
 */
const BOX2D_MEMORY_MB = Math.min(2048, Math.max(128, Math.ceil((POOLS_BUT_PEOPLE + PEOPLE) / 250)));
/** Decorations: what the package places (its count, else the sum of its kinds), and room for the beacons' glows and the headlights' shine. */
const DECORATIONS = Math.min(
  1048575,
  (Number.isFinite(META.nDecoraciones)
    ? META.nDecoraciones
    : count('nTiles') + count('nPiezasArboles') + count('nDecoProps') + count('nCables') + count('nGrafitis') +
    count('nLineas') + count('nVentanas')) + 4 * POLICE_CARS + 2 * DRIVING_CARS + 4096,
);

// ---- the assets ----

/** One of the editor's own sheets, in the package. */
const editorSheet = (name) => ({ json: `${BARRIO}img/${name}.json`, png: `${BARRIO}img/${name}.png` });

const SHEETS = {};
for (let sheet = 0; sheet < count('hojasCaras'); sheet++) SHEETS[`caras${sheet}`] = editorSheet(`caras${sheet}`);
SHEETS.arboles = editorSheet('arboles');
if (META.nGrafitis !== 0) SHEETS.grafitis = editorSheet('grafitis');
// The windows' lit panes keep their colour at night: an unshaded sheet (DX-UNSHADED).
if (META.nVentanas !== 0) SHEETS.ventanas = { ...editorSheet('ventanas'), unshaded: true };
Object.assign(SHEETS, objectSheetSpecs());
// People and cars: the demos' standard sheets with their height maps; no normal maps (the engine derives them).
for (const name of PEOPLE_SHEETS) {
  SHEETS[name] = { json: '/demos/img/civil1.json', png: `/demos/img/${name}.png`, heightMap: `/demos/img/${name}_h.png`, excludeAnimations: LPC_UNUSED };
}
for (const name of CAR_SHEETS) SHEETS[name] = { json: `${CAR_DIR}${name}.json`, png: `${CAR_DIR}${name}.png`, heightMap: `${CAR_DIR}${name}_h.png` };

/** The editor's flowfields (WeedJS's binary format, gzipped inside): the cars' lanes and the people's ways. */
const FLOWFIELDS = { calles: `${BARRIO}ff_calles.bin` };
for (const name of WALK_FIELDS) FLOWFIELDS[name] = `${BARRIO}ff_${name}.bin`;

/**
 * The scene file's decoration classes (format 1's `static decorations`, with barrioLoader's keys): what every
 * decoration of a class shares.
 */
export const DECORATION_CLASSES = {
  // The houses' walls and roofs: the editor's caras sheets (their names are the atlas's), each a face with its normal.
  Cara: { anchorX: 0.5, anchorY: 0.5 },
  // A house's accessories (water tanks, air conditioners, antennas, roof pots): pictures with no plane of their own,
  // drawn over the face behind them (the editor gives them that face's sort point and innerZ 1).
  Accesorio: { anchorX: 0.5, anchorY: 0.5 },
  // What is on a wall: graffiti, signs, climbers (the editor's grafitis sheet).
  Grafiti: { sheet: 'grafitis', anchorX: 0.5, anchorY: 0.5 },
  // The windows' lit panes: hidden; at dusk the scene lights a share of them (LitWindows).
  Ventana: { sheet: 'ventanas', anchorX: 0.5, anchorY: 0.5, hidden: true, keep: true },
  // A tree's branches with their leaves, hung from the tree, swaying about their base, each at its own pace.
  Rama: { sheet: 'arboles', anchorX: 0.5, anchorY: 1, sway: true, swayAmplitude: { min: 0.01, max: 0.02 }, swayFrequency: { min: 0.4, max: 0.7 } },
  // Loose objects that stop nothing: the standard objects, each with its own anchor, scale and sway.
  Prop: { perTexture: OBJECT_DECORATIONS },
  // The objects' drawn shadows (sh_*): on a layer that fades with the sun.
  Sombra: { perTexture: OBJECT_DECORATIONS, layer: 'bakedShadows', alpha: 0.45 },
  // Overhead cables: an 8 px white texel stretched (scaleX = length / 8) and turned, dark.
  Cable: { texture: '_white', anchorX: 0, anchorY: 0.5, scaleY: 1 / 8, tint: 0x17171b, alpha: 0.9, layer: 'cables' },
  // Lines painted on a court, flat on the floor.
  Linea: { texture: '_white', anchorX: 0, anchorY: 0.5, scaleY: 1.5 / 8, tint: 0xf2f2ea, alpha: 0.8, layer: 'stains' },
};

/** The floor's baked data (piso.bin.gz), for the floor layer's textures. */
export class FloorData extends SharedResource { }

const f32 = (value) => ({ value, type: 'f32' });
const _floor = { x: 0, y: 0 };
/** A flowfield's direction, filled by NavGrid.sampleStaticFlowfield: [0] x, [1] y. */
const _way = new Float64Array(2);

/** How rich the block at a world point is, 0 to 1 (the editor's wealth, 10 m cells). */
function wealthAt(x, y) {
  worldToFloorMetres(META, x, y, _floor);
  const column = Math.max(0, Math.min(META.WG - 1, Math.floor(_floor.x / 10)));
  const row = Math.max(0, Math.min(META.HG - 1, Math.floor(_floor.y / 10)));
  return FloorData.wealth[row * META.WG + column] / 255;
}

/** The index of what a spawn returned, -1 for nothing. */
const indexOf = (entity) => (entity ? entity.index : -1);

/** The first object with a spout: a Fuente record that names none shows it. */
const FOUNTAIN_OBJECT = OBJECT_NAMES.find((name) => Array.isArray(objectNamed(name).spout)) || '';

/** Reloads the page with one parameter changed: for what the scene reads when it loads. */
function reloadWith(key, value) {
  const url = new URL(location.href);
  url.searchParams.set(key, String(value));
  location.href = url.href;
}

export class BuenosAiresScene extends Scene {
  static config = {
    worldWidth: META.WW,
    worldHeight: META.WH,
    seed: 7,
    assets: { maxAtlasWidth: 8192, maxAtlasHeight: 4096 },
    // maxNeighbors 96: with 48 up to 16 lists a frame were cut (the drivers' 220 px range among the crowd); the longest
    // list seen in 60 s is 80, 2 of them past 64 (N-331). No spatial STEP_MS difference at 96 (2.0 ms either way).
    spatial: { cellSize: 64, maxNeighbors: 96, maxEntitiesPerCell: 192, numberOfSpatialWorkers: CORES >= 6 ? 2 : 1 },
    logic: { numberOfLogicWorkers: CORES >= 8 ? 3 : 2, staggeredUpdates: true },
    physics: {
      gravity: { x: 0, y: 0 }, sleeping: true, subStepCount: 0, commandRingCapacity: PHYSICS_COMMAND_RING,
      wasmMemoryMB: BOX2D_MEMORY_MB,
      ...(PHYSICS_WORKERS > 0 ? { numberOfPhysicsWorkers: PHYSICS_WORKERS } : {}),
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: DECORATIONS, maxAttachedDecorationsPerEntity: 32 },
    // The barrio is pixel art: its atlas is sampled nearest, so a sprite's edge is its own pixel or none. Sampled linear,
    // a scaled sprite's outline came out half transparent, and those pixels took the light of what stood behind them (a
    // bright rim round a head in shade).
    renderer: { backend: BACKEND, ySort: true, atlasScaleMode: 'nearest' },
    // The houses are decorations: they do not fade out as the camera goes back.
    preRender: { startFadingDecorationsAtZoom: 0.2, hideDecorationsAtZoom: 0.1, cullingRatio: 0.3 },
    // The barrio's camera: the floor drawn SYN as tall as it is wide, a px of height rising CZ px on the screen. The people,
    // the cars and the objects are drawn for another (0.736, 0.752: their sheets' artCamera), which the engine fits to it.
    camera: { floorScaleY: META.SYN, heightScaleY: META.CZ },
    lighting: {
      enabled: true,
      // ?lightEdges=0 stretches the light as a plain texture (DX-LIGHTEDGES off), to compare.
      lightEdges: WEED.params?.get('lightEdges') !== '0',
      baseAmbient: 0.04,
      // Every house holds a volume (its hull) for the shadow maps.
      maxVolumes: HOUSES + 16,
      shadows: true,
      selfShadow: SELF_SHADOW,
      maxShadowCastingLights: 32,
      maxShadowsPerLight: 64,
      maxShadowsPerEntity: 3,
      resolution: RESOLUTION,
      shadowResolution: RESOLUTION,
      updateInterval: LIGHT_INTERVAL,

      // The sun on the camera's side (shadowAngleOffset 0), or every wall the camera sees would be against the light, and
      // no higher than 60°, or at noon it would reach no wall. skyLight 0.5: a wall in the shade keeps half its light,
      // as the editor lit it.
      sun: {
        enabled: true, angle: (3 * Math.PI) / 4, elevation: 0.7, intensity: 1,
        color: 0xfff4e0, shadowAlpha: 0.5, startHour: START_HOUR,
        shadowAngleOffset: 0, maxElevation: Math.PI / 3, skyLight: 0.5,
        dayCycle: { enabled: DAY_MINUTES > 0, dayDurationMinutes: DAY_MINUTES || 8 },
        night: { intensity: 0, color: 0x5473f2, from: 0.4, to: 0.1 },
      },
    },
    navigation: { enabled: true, cellSize: 64 },
    layers: {
      floor: {
        zIndex: 0.5,
        shader: {
          fragment: { webgl: '/demos/buenosAiresScene/floor.frag', webgpu: '/demos/buenosAiresScene/floor.wgsl' },
          ...(RELIEF ? { normalFragment: { webgl: '/demos/buenosAiresScene/floorNormal.frag', webgpu: '/demos/buenosAiresScene/floorNormal.wgsl' } } : {}),
          cache: FLOOR_CACHE,
          worldRect: { width: META.WW, height: META.WH },
          textures: [
            { name: 'cellA', format: 'rgba8unorm', size: { width: META.CW, height: META.CH } },
            { name: 'cellB', format: 'rgba8unorm', size: { width: META.CW, height: META.CH } },
            { name: 'wealth', format: 'r8unorm', size: { width: META.WG, height: META.HG } },
            { name: 'noiseT', format: 'rgba8unorm', size: { width: 256, height: 256 } },
            { name: 'segs', format: 'rgba8unorm', size: { width: 12, height: META.NS } },
            { name: 'pits', format: 'rgba8unorm', size: { width: META.PW || 1, height: META.PH || 1 } },
          ],
          uniforms: {
            uMW: f32(META.MW), uMH: f32(META.MH), uK: f32(META.K), uSF: f32(META.SF), uSYN: f32(META.SYN), uGC: f32(META.GC),
            uCW: f32(META.CW), uCH: f32(META.CH), uWG: f32(META.WG), uHG: f32(META.HG), uPW: f32(META.PW || 1), uPH: f32(META.PH || 1),
            // The roundabout (Parque Chas has one): its centre, its island's and its road's radius, in metres.
            uRX: f32(ROUNDABOUT ? ROUNDABOUT.mx : 0), uRY: f32(ROUNDABOUT ? ROUNDABOUT.my : 0),
            uRI: f32(ROUNDABOUT ? ROUNDABOUT.ri : 0), uRE: f32(ROUNDABOUT ? ROUNDABOUT.re : 0),
            // DX-CURBS, floorNormal.frag only: relief on (the panel's R), towards the sun in the floor's metres and how
            // much of the kerbs' shadow shows (updateKerbSun).
            uRelief: f32(1), uSunX: f32(0), uSunY: f32(0), uSunZ: f32(1), uKerbSun: f32(0),
          },
        },
      },
      // Lines painted on the floor: over it, under the shadows.
      stains: { zIndex: 1.4, ySort: false, maxItems: Math.max(1000, count('nLineas') + 100) },
      // The objects' drawn shadows fade with the sun: 0 at intensity 0.143, 1 at 0.857.
      bakedShadows: { zIndex: 1.6, ySort: false, maxItems: Math.max(2000, OBJECTS_PLACED), alphaBySun: { from: 0.143, to: 0.857 } },
      // The fountain's water: GPU particles over the entities (its jet is over 3 m up: what passes in front stays under it).
      water: { kind: LAYER_KIND.PARTICLES, zIndex: 3.4, maxParticlesPerThread: 1024, pixelSnap: true },
      cables: { zIndex: 3.5, ySort: false, maxItems: Math.max(1000, count('nCables') + 100) },
    },
  };

  static assets = {
    spritesheets: SHEETS, flowfields: FLOWFIELDS, files: BARRIO_FILES,
    // The officers on foot: the city's police, only what they play in their atlas.
    LpcCharacters: Object.fromEntries(OFFICER_CHARACTERS.map((name) =>
      [name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions: allActionsBut(OFFICER_ACTIONS) }])),
  };

  static decorations = DECORATION_CLASSES;

  /**
   * The classes the barrio is spawned as. A scene built on this one (demos/buenosAiresGame) gives its own subclasses here
   * and in its entities, and the barrio is spawned as those.
   */
  static townClasses = { Casa, Arbol, Prop, Semaforo, Fuente, AutoIA, AutoEstacionado, Persona };

  /** How many of the people are police officers on foot (Agente); a scene with police of its own sets 0. */
  static officersOnFoot = OFFICERS;

  static sharedResources = [
    [FloorData, {
      cellA: { type: Uint8Array, length: META.CW * META.CH * 4 },
      cellB: { type: Uint8Array, length: META.CW * META.CH * 4 },
      wealth: { type: Uint8Array, length: META.WG * META.HG },
      noise: { type: Uint8Array, length: 256 * 256 * 4 },
      segs: { type: Uint8Array, length: META.NS * 48 },
      pits: { type: Uint8Array, length: (META.PW || 1) * (META.PH || 1) * 4 },
    }],
    TOWN_SWITCHES,
    TRAFFIC_RESOURCE,
  ];

  static entities = [
    [Casa, HOUSES + 8],
    [Arbol, TREES + 8],
    [Prop, SOLID_PROPS + 64],
    [Semaforo, TRAFFIC_LIGHTS + 8],
    [SemaforoLuz, 4 * (TRAFFIC_LIGHTS + 8)],
    [Fuente, FOUNTAINS + 4],
    [AutoIA, DRIVING_CARS + 8],
    [AutoEstacionado, PARKED_CARS + 8],
    [LuzAuto, DRIVING_CARS + 8],
    [Baliza, 2 * POLICE_CARS + 8],
    // Room for every person as a Persona: a scene with no officers on foot (demos/buenosAiresGame) spawns them all so.
    [Persona, PEOPLE + 16],
    [Agente, OFFICERS + 4],
  ];

  /** Where the camera starts, and then where a drag (or ?pan's drift) holds the free camera's target. */
  focusX = META.WW / 2;
  focusY = META.WH / 2;
  /** The zoom the camera starts at. */
  zoomTarget = 1.2;
  /** Where the pointer was when a drag started (canvas px), NaN when not dragging: no array a frame. */
  dragX = NaN;
  dragY = NaN;
  panel = null;
  paused = DAY_MINUTES <= 0;
  nightOn = false;
  /** The floor's relief shown (the panel's R; RELIEF loads it). */
  reliefOn = RELIEF;
  /** The kerbs' sun as last sent to the floor (updateKerbSun): x, y, z towards the sun, the shadow's strength. */
  kerbSun = new Float64Array([NaN, NaN, NaN, NaN]);
  people = 0;
  cars = 0;
  nextReadout = 0;
  /** The car places the scene file gives (LugarAuto): the scene chooses each one's car once the barrio stands. */
  carPlaces = [];
  /** x, y and radius of every object that stops a car, for the car places' fit. */
  solidProps = [];
  /** The scene file, parsed (preload): its things are spawned in create. */
  barrio = null;
  windows = null;
  /** Until the renderer has drawn its first frame (update), which comes after the last load step: it compiles the shaders. */
  loading = typeof document !== 'undefined' ? new LoadingLine('Buenos Aires: Parque Chas') : null;

  /** What the workers read before the barrio's things: the floor's textures and the traffic, in shared memory. */
  preload() {
    this.loading?.show(0.9, 'the barrio: its floor, its traffic and its scene file');
    // Fetched with the engine's assets (BARRIO_FILES): here already, gunzipped.
    const floorBytes = new Uint8Array(this.files.floor);
    const trafficBytes = this.files.traffic ? new Uint8Array(this.files.traffic) : null;
    this.barrio = parseBarrioScene(this.files.scene, SCENE_FILE);
    this.fillFloor(floorBytes);
    this.fillTraffic(trafficBytes, this.barrio);
    if (Array.isArray(META.inicio)) {
      this.focusX = META.inicio[0];
      this.focusY = META.inicio[1];
    }
    if (START_FOCUS.length === 2 && START_FOCUS.every(Number.isFinite)) {
      this.focusX = START_FOCUS[0];
      this.focusY = START_FOCUS[1];
    }
    if (START_ZOOM > 0) this.zoomTarget = START_ZOOM;
  }

  /** The floor's baked data, into shared memory, into the floor layer's textures (pisoPartes: where each part starts). */
  fillFloor(bytes) {
    const parts = META.pisoPartes;
    for (const [part, field] of [['cellA', 'cellA'], ['cellB', 'cellB'], ['wealth', 'wealth'], ['noise', 'noise'], ['segs', 'segs'], ['pits', 'pits']]) {
      if (parts[part]) FloorData[field].set(bytes.subarray(parts[part][0], parts[part][0] + parts[part][1]));
    }
    const floor = Layer.get('floor');
    floor.updateTexture('cellA', FloorData.cellA);
    floor.updateTexture('cellB', FloorData.cellB);
    floor.updateTexture('wealth', FloorData.wealth);
    floor.updateTexture('noiseT', FloorData.noise);
    floor.updateTexture('segs', FloorData.segs);
    if (parts.pits) floor.updateTexture('pits', FloorData.pits);
  }

  /**
   * The traffic data: transito.bin (a Uint16 a 1 m cell) and the crossings (meta.js's transito.cruces, or the scene
   * file's `cruces`: x, y, lights, the first street's heading x, y, the light cycle's offset), for every logic worker.
   */
  fillTraffic(bytes, doc) {
    if (bytes) {
      const cells = Math.min(Traffic.grid.length, bytes.byteLength >> 1);
      Traffic.grid.set(new Uint16Array(bytes.buffer, bytes.byteOffset, cells));
    }
    const crossings = (TRAFFIC.cruces || doc.cruces || []).slice(0, TRAFFIC.n | 0);
    if (TRAFFIC.n && crossings.length === 0) console.warn(`${SCENE_FILE}: the barrio has ${TRAFFIC.n} crossings and no "cruces": its traffic lights stay still`);
    crossings.forEach((crossing, id) => {
      for (let value = 0; value < CROSSING_STRIDE; value++) Traffic.crossings[id * CROSSING_STRIDE + value] = crossing[value] ?? 0;
    });
  }

  /** What each class of the scene file's entities becomes. */
  entityClasses() {
    return {
      Casa: (config) => indexOf(this.constructor.townClasses.Casa.spawn(config)),
      Arbol: (config) => indexOf(this.constructor.townClasses.Arbol.spawn(config)),
      Prop: (config, context) => this.spawnProp(config, context),
      Semaforo: (config, context) => this.spawnProp({ f: TRAFFIC_LIGHT_OBJECT, ...config }, context),
      Fuente: (config, context) => this.spawnProp({ f: FOUNTAIN_OBJECT, ...config }, context),
      LugarAuto: (config) => {
        this.carPlaces.push({
          x: config.x, y: config.y, rotation: config.rotation || 0, color: config.color,
          moving: !!config.moving, police: !!config.poli, wreck: !!config.burnt,
        });
        return -1;
      },
    };
  }

  /**
   * A standard object (`f`): one that stops a car is an entity (a fountain a Fuente, the traffic light a Semaforo, the
   * rest a Prop); one that stops nothing, a decoration (cheaper).
   */
  spawnProp(config, context) {
    const object = objectNamed(config.f);
    if (!object) {
      context.warnOnce(`the object "${config.f}" is not in demos/img/objetos/index.js: skipped`);
      return -1;
    }
    if (!isSolid(object)) {
      context.spawnDecoration(objectDecoration(config.f, config.x, config.y, !!config.fl, config.scaleX, config.scaleY));
      return -1;
    }
    this.solidProps.push(config.x, config.y, solidRadiusPx(object));
    const town = this.constructor.townClasses;
    if (Array.isArray(object.spout)) return indexOf(town.Fuente.spawn(config));
    if (config.f === TRAFFIC_LIGHT_OBJECT) return indexOf(town.Semaforo.spawn(config));
    return indexOf(town.Prop.spawn(config));
  }

  /** The scene file's things (houses, trees, props, decorations, car places), then the cars and the people. */
  async spawnBarrio() {
    const result = await loadBarrio(this.barrio, {
      where: SCENE_FILE,
      classes: this.entityClasses(),
      decorations: DECORATION_CLASSES,
      spawnDecorations: (config) => Decoration.spawnMany(config),
      spawnDecoration: (config) => Decoration.spawn(config),
      random: rng,
      onProgress: (done, total) => this.loading?.show(0.9 + (0.04 * done) / Math.max(1, total), `the barrio: ${done} of ${total} things`),
    });
    this.windows = new LitWindows(result.kept.Ventana || [], rng, (pane, alpha) => Decoration.setAlpha(pane, alpha));
    this.spawnCars();
    this.spawnPeople();
  }

  /** The cars, where the editor put them: each place's model chosen here (carModels.js); the moving ones drive. */
  spawnCars() {
    const chosen = chooseCarSheets(this.carPlaces, this.solidProps, wealthAt, rng, PX_PER_M);
    this.carPlaces.forEach((place, position) => {
      const { sheet, driveForce } = chosen[position];
      const config = { x: place.x, y: place.y, rotation: place.rotation, sheet, driveForce };
      const drives = place.moving && !place.wreck;
      const town = this.constructor.townClasses;
      if (drives ? town.AutoIA.spawn(config) : town.AutoEstacionado.spawn(config)) this.cars++;
    });
  }

  /**
   * The people, at random points of the sidewalks (where the round-the-block field has a direction): the first
   * officersOnFoot of them police officers (Agente).
   */
  spawnPeople() {
    // The field's handle once, not its name at each of the tries.
    const sidewalks = NavGrid.getStaticFlowfieldHandle('veredas');
    const Civilian = this.constructor.townClasses.Persona;
    const officers = this.constructor.officersOnFoot;
    for (let tries = 0; tries < PEOPLE * 60 && this.people < PEOPLE; tries++) {
      const x = rng() * META.WW;
      const y = rng() * META.WH;
      NavGrid.sampleStaticFlowfield(sidewalks, x, y, _way);
      const Walker = this.people < officers ? Agente : Civilian;
      if ((_way[0] !== 0 || _way[1] !== 0) && Walker.spawn({ x, y })) this.people++;
    }
  }

  /** The barrio's things (none is serializable: create spawns them on every load), then the sun, the camera, the panel. */
  async create() {
    await this.spawnBarrio();
    // The sun at the hour also with the clock stopped (?dayMinutes=0): sun.startHour sets it only on a day cycle.
    Sun.setTimeOfDay(START_HOUR);
    // WeedJS's free camera: WASD or the arrows pan, the wheel zooms toward the pointer, and the view never leaves the barrio (the
    // map is a rectangle on the screen: the editor's projection has no shear)
    Camera.setFree(true, { arrows: true, panSpeed: 12, maxZoom: 4 });
    // ?view: the view's area (canvas px over the zoom, squared) is that share of the barrio's.
    if (VIEW_SHARE > 0) this.zoomTarget = Math.sqrt((Camera.canvasWidth * Camera.canvasHeight) / (VIEW_SHARE * META.WW * META.WH));
    Camera.setZoom(this.zoomTarget);
    Camera.centerOn(this.focusX, this.focusY);
    for (let which = 0; which < 4; which++) TownSwitches.off.store(STILL && (which === OFF.CARS || which === OFF.PEOPLE) ? 1 : 0, which);
    this.panel = new SunPanel([
      { key: ' ', keyName: 'Space', label: 'Clock', note: 'Z and X move the hour while held', press: () => this.togglePause() },
      { key: 'j', keyName: 'J', label: 'Jump to', note: 'noon, dusk, night, dawn', press: () => this.jumpHour() },
      { key: 'n', keyName: 'N', label: 'Night light', note: 'lighting.sun.night: a blue light of its own, Sun.intensity stays', press: () => this.toggleNight() },
      { key: 'l', keyName: 'L', label: 'Lamps', note: 'street lamps and posts, on from 18-19 h to 6-7 h, each at its minute', press: () => this.toggleSwitch(OFF.LAMPS) },
      { key: 'o', keyName: 'O', label: 'Car lights', note: 'cone headlights (a LuzAuto child for the right one) and the police beacons', press: () => this.toggleSwitch(OFF.HEADLIGHTS) },
      { key: 'c', keyName: 'C', label: 'Cars', note: 'stopped where they are, to look at one', press: () => this.toggleSwitch(OFF.CARS) },
      { key: 'p', keyName: 'P', label: 'People', note: 'stopped where they are', press: () => this.toggleSwitch(OFF.PEOPLE) },
      { key: 'q', keyName: 'Q', label: 'Light resolution', note: 'lighting.resolution: 0.25, 0.5 or 1 (reloads)', press: () => this.nextResolution() },
      ...(RELIEF ? [{ key: 'r', keyName: 'R', label: 'Floor relief', note: 'the kerbs\' shadow and the cobbles lit in relief (?relief=0 leaves it out)', press: () => this.toggleRelief() }] : []),
    ]);
    this.showStates();
  }

  /** One of the engine's load steps finished (on the main thread, in the order they finish). */
  onLoadProgress(done, total, stage) {
    this.loading?.show((0.9 * done) / total, `${STEP_NAMES[stage] || stage} ready (${done} of ${total})`);
  }

  update(dtRatio = 1) {
    this.updateLoadingScreen();
    this.readKeys(dtRatio);
    this.dragCamera(dtRatio);
    const now = performance.now();
    this.windows?.update(Sun.hour, now);
    if (RELIEF) this.updateKerbSun();
    if (now >= this.nextReadout) {
      this.nextReadout = now + 250;
      this.showReadout();
    }
  }

  updateLoadingScreen() {
    if (this.loading === null) return;
    if (this.readWorkerStepMs().renderer > 0) {
      this.loading.remove();
      this.loading = null;
    } else {
      this.loading.show(0.95, 'the renderer compiles its shaders and draws the first frame');
    }
  }

  readKeys(dtRatio) {
    if (Keyboard.isPressed(' ')) this.togglePause();
    if (Keyboard.isPressed('j')) this.jumpHour();
    if (Keyboard.isPressed('n')) this.toggleNight();
    if (Keyboard.isPressed('l')) this.toggleSwitch(OFF.LAMPS);
    if (Keyboard.isPressed('o')) this.toggleSwitch(OFF.HEADLIGHTS);
    if (Keyboard.isPressed('c')) this.toggleSwitch(OFF.CARS);
    if (Keyboard.isPressed('p')) this.toggleSwitch(OFF.PEOPLE);
    if (Keyboard.isPressed('q')) this.nextResolution();
    if (RELIEF && Keyboard.isPressed('r')) this.toggleRelief();
    if (Keyboard.isPressed('h')) this.panel.toggle();
    if (Keyboard.z) Sun.setTimeOfDay((Sun.hour + 24 - SCRUB_HOURS * dtRatio) % 24);
    if (Keyboard.x) Sun.setTimeOfDay((Sun.hour + SCRUB_HOURS * dtRatio) % 24);
  }

  /**
   * What WeedJS's free camera does not do itself: a drag (the mouse or one finger) moves its target from where the view was when
   * the drag started; two fingers pinch the zoom; ?pan and ?panY drift the target by themselves (a view that never holds, to measure).
   */
  dragCamera(dtRatio) {
    if (Mouse.count === 1) {
      const canvasX = Mouse.canvasXAt(0);
      const canvasY = Mouse.canvasYAt(0);
      if (Number.isNaN(this.dragX)) {
        this.dragX = canvasX;
        this.dragY = canvasY;
        this.focusX = Camera.centerX;
        this.focusY = Camera.centerY;
      } else {
        const zoom = Camera.zoom || 1;
        Camera.setFreeTarget(this.focusX - (canvasX - this.dragX) / zoom, this.focusY - (canvasY - this.dragY) / zoom);
      }
    } else {
      this.dragX = NaN;
      this.dragY = NaN;
    }
    if (Mouse.count >= 2) Camera.targetZoom = Math.max(Camera.minZoom, Math.min(4, Camera.targetZoom * Mouse.pinchRatio()));
    if (PAN_DRIFT || PAN_DRIFT_Y) {
      this.focusX += (PAN_DRIFT / 60) * dtRatio;
      this.focusY += (PAN_DRIFT_Y / 60) * dtRatio;
      Camera.setFreeTarget(this.focusX, this.focusY);
    }
  }

  async destroy() {
    this.panel?.remove();
    this.loading?.remove();
    this.loading = null;
    this.panel = null;
    await super.destroy();
  }

  togglePause() {
    this.paused = !this.paused;
    this.config.lighting.sun.dayCycle.enabled = !this.paused;
    this.showStates();
  }

  jumpHour() {
    const hour = Sun.hour || 12;
    Sun.setTimeOfDay(HOURS.find((h) => h > hour + 0.1) ?? HOURS[0]);
  }

  toggleRelief() {
    this.reliefOn = !this.reliefOn;
    Layer.get('floor').setUniform('uRelief', this.reliefOn ? 1 : 0);
    this.showStates();
  }

  /**
   * DX-CURBS: the sun as floorNormal.frag needs it for the kerbs' shadow: towards the sun in the floor's metres (x, y up,
   * z) and how much of the shadow shows (0 at Sun.intensity 0.05, whole from 0.2: the sun's own term fades it after). Sent only
   * when it moved past a step (1/256 of the direction, 1/32 of the strength), since a new uniform redraws the floor's
   * normals: about once a second on the 8-minute day, never with the clock stopped.
   */
  updateKerbSun() {
    const e = Sun.elevation;
    // Sun.shadowDir is the shadows' direction on the screen, where the floor is drawn META.SYN tall and y points down.
    const dx = -Sun.shadowDirX;
    const dy = Sun.shadowDirY / META.SYN;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const q = (v, step) => Math.round(v * step) / step;
    const x = q((dx / len) * Math.cos(e), 256);
    const y = q((dy / len) * Math.cos(e), 256);
    const z = q(Math.sin(e), 256);
    const strength = q(Math.max(0, Math.min(1, (Sun.intensity - 0.05) / 0.15)), 32);
    const last = this.kerbSun;
    if (x === last[0] && y === last[1] && z === last[2] && strength === last[3]) return;
    last[0] = x;
    last[1] = y;
    last[2] = z;
    last[3] = strength;
    Layer.get('floor').setUniform('uSunX', x).setUniform('uSunY', y).setUniform('uSunZ', z).setUniform('uKerbSun', strength);
  }

  toggleNight() {
    this.nightOn = !this.nightOn;
    Sun.nightIntensity = this.nightOn ? NIGHT_LIGHT : 0;
    this.showStates();
  }

  toggleSwitch(which) {
    TownSwitches.off.store(TownSwitches.off.load(which) ? 0 : 1, which);
    this.showStates();
  }

  nextResolution() {
    reloadWith('resolution', RESOLUTIONS[(RESOLUTIONS.indexOf(RESOLUTION) + 1) % RESOLUTIONS.length]);
  }

  showStates() {
    const panel = this.panel;
    const off = (which) => TownSwitches.off.load(which) === 1;
    panel.show(' ', this.paused ? 'stopped' : 'running');
    panel.show('j', HOURS.map((h) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`).join(', '));
    panel.show('n', this.nightOn ? 'on' : 'off');
    panel.show('l', off(OFF.LAMPS) ? 'off' : 'by the hour');
    panel.show('o', off(OFF.HEADLIGHTS) ? 'off' : 'as it gets dark');
    panel.show('c', off(OFF.CARS) ? 'stopped' : 'driving');
    panel.show('p', off(OFF.PEOPLE) ? 'stopped' : 'walking');
    panel.show('q', String(RESOLUTION));
    if (RELIEF) panel.show('r', this.reliefOn ? 'on' : 'off');
  }

  showReadout() {
    const hour = Sun.hour;
    const hh = String(Math.floor(hour)).padStart(2, '0');
    const mm = String(Math.floor((hour % 1) * 60)).padStart(2, '0');
    const ms = this.readWorkerStepMs();
    let lit = 0;
    const active = LightEmitter.active;
    if (active) for (let index = 0; index < active.length; index++) if (active[index] === 1) lit++;
    this.panel.readout.textContent =
      `${META.lugar || 'Parque Chas'}  ${hh}:${mm}   sun ${Sun.intensity.toFixed(2)}   night ${Sun.nightFactor.toFixed(2)}\n` +
      `renderer ${ms.renderer.toFixed(2)} ms   pre-render ${ms.preRender.toFixed(2)} ms   logic ${ms.logic.toFixed(2)} ms\n` +
      `${HOUSES} houses, ${this.people} people, ${this.cars} cars, ${lit} lights on`;
  }
}

// PredatorScene.js - Predators vs Prey gameplay scene
// Demonstrates the new Scene-based architecture for WeedJS
//
// `?light3d=1` turns DX-LIGHT3D's pieces on (light3d.js): an oblique camera, the sun's and the lamps' shadow maps,
// self-shadow, pixel depth, the light bench's barn as each house and its trees, lamp posts that cast, glowing fires and
// bonfires; `&hour=22` pins the hour (night). Without it the scene is the engine's regression guard, as it was.

// import { Player } from "./gameObjects/player.js";
import { TallLight } from './gameObjects/tallLight.js';

import { House } from './gameObjects/house.js';

import { Tree } from './gameObjects/tree.js';
import { Barrel } from './gameObjects/barrel.js';
import { Rock } from './gameObjects/rock.js';
import { Fire } from './gameObjects/fire.js';
import { Explosion } from './gameObjects/explosion.js';
import { MySoldier } from './gameObjects/mySoldier.js';
import { Destination } from './gameObjects/destination.js';
import { DropMoney } from './gameObjects/dropMoney.js';
import { DropAk47 } from './gameObjects/dropAk47.js';
import { DropShotgun } from './gameObjects/dropShotgun.js';
import { DropPistol } from './gameObjects/dropPistol.js';
import { Civilian } from './gameObjects/civilian.js';
import { resetSquadCameraHold, updateSquadCamera } from './gameObjects/cameraController.js';
import { Trash } from './gameObjects/trash.js';
import { Bonfire } from './gameObjects/bonfire.js';
import { ART_FLOOR_SCALE_Y, ART_HEIGHT_SCALE_Y, BARN_SHEET, LIGHT3D, LIGHT3D_PITCH, farmSheet } from './light3d.js';
// import { Cloud } from './gameObjects/cloud.js';

function predatorSearchParam(name) {
  const search = globalThis.location && globalThis.location.search;
  if (typeof search !== 'string') return null;
  return new URLSearchParams(search).get(name);
}

// E-24 (a). Default stays vsync. `?noLimitFPS=1` selects setTimeout(gameLoop, 2)
// on every worker that reads the flag. The page URL is the harness query.
const predatorNoLimitFPS = predatorSearchParam('noLimitFPS') === '1';

function predatorNumberParam(name, fallback) {
  const q = predatorSearchParam(name);
  const n = q != null ? Number(q) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

// E-191: `?crowd=<f>` scales the civilians and soldiers spawned (1 by default), so the workers can be loaded past their
// floors. Their pools hold crowd 1.5's spawn, and grow with the crowd above it (scaling runs, E-224) up to 5: 80 000
// civilians and soldiers, 102 721 entities with the Flash pool (PREDATOR_FLASH_POOL). Up to crowd 2.8 the pools fit
// 16-bit entity ids; past it the engine's 'auto' width takes 32-bit ones (E-546), which double the spatial rows: at
// crowd 5 they and the gather's candidate lists take about 800 MB (1 + maxNeighbors ids an entity, each), in the block
// of Box2D's memory with the render queues.
const PREDATOR_CROWD_MAX = 5;
function predatorCrowd() {
  const f = predatorNumberParam('crowd', 1);
  return f > 0 ? Math.min(f, PREDATOR_CROWD_MAX) : 1;
}
/**
 * E-310: how many spatial workers split the neighbour search. From crowd 2, two, where the machine has logical CPUs
 * for a thread more than the engine's dozen: at crowd 2.5 one worker took 15.0 ms a frame and two 10.0 ms each, with
 * logic 3.3 % dearer and the rest alike (R-1804). A smaller crowd, or a laptop with 2 cores, keeps one.
 * `?spatialWorkers=<n>` (1 to 4) sets it.
 */
function predatorSpatialWorkers() {
  const cpus = (globalThis.navigator && globalThis.navigator.hardwareConcurrency) | 0;
  const byCrowd = predatorCrowd() >= 2 && cpus >= 12 ? 2 : 1;
  return Math.min(4, Math.max(1, Math.trunc(predatorNumberParam('spatialWorkers', byCrowd))));
}

// `?mix=1`: the soldiers spawn spread over the whole map among the civilians, as the civilians do, instead of as a squad
// in the middle. Every soldier then has civilians in sight from the first frame, so its scans, shots and the panic they
// spread load the logic all over the map, not only at the squad's edge.
const PREDATOR_MIXED_CROWD = predatorSearchParam('mix') === '1';
const PREDATOR_CIVILIAN_POOL = Math.max(15000, Math.ceil(10000 * predatorCrowd()));
const PREDATOR_SOLDIER_POOL = Math.max(10000, Math.ceil(6000 * predatorCrowd()));
// N-331: the pool of the fight's muzzle flashes and the room for its particles grow with the crowd. A full Flash pool
// drops the flashes past it, and with the debug checks on it warns. With pools out of reach (20 to 25 s from the start,
// read every 100 ms), live flashes peaked at about 630 at crowd 1, 1 700 at crowd 2.5 and 4 200 at crowd 5: every soldier
// in view fires in the first seconds, and a bigger crowd's fight lasts longer (crowd 1's is under 10 flashes after 7 s).
// Live particles peaked at about 24 000, 32 000 and 54 000 over every thread, and each logic worker has room for
// PREDATOR_MAX_PARTICLES of its own: one alone could throw the whole fight's. The emits ask for more: a worker's ring has
// a row for every two particles, and holds every emit since the oldest alive. At crowd 1 that is up to 16 000 emits in
// the first second, at crowd 2.5 120 000: more than any ring holds well, so a crowd like that loses its oldest smoke. Crowd 5's fight still fills its Flash pool
// at moments, as it fills its bullets' pool and impacts and Box2D's contact events: a crowd past the scene's capacity.
// The Flash pool counts in the entity ids' width: with it, the pools take 32-bit ids past crowd 2.8, not 3.
const PREDATOR_FLASH_POOL = Math.ceil((1024 * Math.max(1, predatorCrowd())) / 256) * 256;
const PREDATOR_MAX_PARTICLES = Math.max(65536, Math.ceil(16000 * predatorCrowd()));

/**
 * E-546: Box2D's own memory (physics.wasmMemoryMB) for the crowd, or 0 for the engine's default (128 MB) up to crowd
 * 1.5. Its heap peaked at about 136 MB at crowd 2.5 (the high water of 549 MB less the 413 MB engine block it holds,
 * R-1823's runs) and 355 MB at crowd 5 (1 412 MB less 1 057), about 88 MB more a crowd unit as the bodies and their
 * contacts grow. Up to 2.5 it keeps the 256 MB it had; past 2.5 it gets twice the heap expected, in steps of 64 MB: 384
 * at crowd 3, 768 at crowd 5. Less is not safe: 512 at crowd 5 left Box2D 91 % full (its warning counts the block), and
 * running out stops physics. The block comes on top, and the two must fit the 2 GB Box2D's memory can take (1 825 MB at
 * crowd 5).
 */
function predatorBox2dMemoryMB() {
  const crowd = predatorCrowd();
  if (crowd <= 1.5) return 0;
  if (crowd <= 2.5) return 256;
  const expectedHeapMB = 136 + 88 * (crowd - 2.5);
  return Math.ceil((2 * expectedHeapMB) / 64) * 64;
}
const PREDATOR_BOX2D_MEMORY_MB = predatorBox2dMemoryMB();

function predatorHourPin() {
  const q = predatorSearchParam('hour');
  if (q == null || q === '') return null;
  const n = Number(q);
  return Number.isFinite(n) ? n : null;
}

function predatorPositiveParam(name, fallback) {
  const n = predatorNumberParam(name, fallback);
  return n > 0 ? n : fallback;
}

const pinHour = predatorHourPin();

/**
 * `?cam=x,y`: the free camera from the start, looking at world point (x, y) (WASD and the arrows still pan it, the
 * button gives the squad camera back). For looking at one spot (a lamp, a house) and capturing it. null without it.
 */
function predatorCameraPin() {
  const parts = (predatorSearchParam('cam') || '').split(',').map(Number);
  return parts.length === 2 && parts.every(Number.isFinite) ? { x: parts[0], y: parts[1] } : null;
}
const cameraPin = predatorCameraPin();

const {
  Camera,
  Decoration,
  Layer,
  NavGrid,
  Sun,
  TileMap,
  containerRadius,
  enums: { BLEND_MODES, LAYER_KIND },
} = WEED;

const excludedLPCAnimations = [
  'spellcast_up',
  'spellcast_left',
  'spellcast_down',
  'spellcast_right',
  'thrust_up',
  'thrust_left',
  'thrust_down',
  'thrust_right',
  // "slash_up",
  // "slash_left",
  // "slash_down",
  // "slash_right",
  'climb',
  'emote_up',
  'emote_left',
  'emote_down',
  'emote_right',
];

export class PredatorScene extends WEED.Scene {
  // ========================================
  // STATIC SCENE CONFIGURATION
  // ========================================

  static config = {
    worldWidth: 10000,
    worldHeight: 5000,
    seed: 123456,
    // E-546: `?entityIdWidth=32` runs the scene on 32-bit entity ids at a crowd whose pools still fit 16-bit ones, to weigh
    // what the wider ids cost in the same battle; without it the engine's 'auto' takes 32 only once the pools pass 65 535.
    ...(predatorSearchParam('entityIdWidth') === '32' ? { entityIdWidth: 32 } : {}),

    debug: {
      maxDebugDrawEntries: 30192,
      collectDetailedStats: true,
      verboseWorkers: true,
    },

    // Spatial hash grid configuration
    spatial: {
      // N-325: `?cellSize=<px>` and `?maxEntitiesPerCell=<n>` weigh the grid against the crowds (a cell past its cap
      // leaves the rest of its entities out of every neighbour list; spatial's CELL_OVERFLOW counts them).
      cellSize: Math.trunc(predatorPositiveParam('cellSize', 128)),
      // E-546: a soldier inside the squad has about 630 entities within its 250 px sight at the spawn, up to 730 (the
      // squad packs its bodies of radius 10 at one density at any crowd: its radius grows with the root of its count), so
      // 768 would cut the densest lists at the start; 1024 keeps every one whole.
      maxNeighbors: 1024,
      // Very important: a 128 px cell must hold the densest crowd. At 32 the squad's and the crowd's packed cells
      // overflowed even at crowd 1 (about 2 900 entries a frame left out of every neighbour list, 7 600 at crowd 2.5),
      // so soldiers missed civilians beside them and flocking missed its neighbours. 64 left none at crowd 2.5, and
      // spatial was no slower there (N-325). The battle's start (every soldier firing in the same frames, packed in the
      // squads' cells) went past 64 again: about 570 to 735 entries a frame left out at crowd 1. 96 left none there but
      // up to 4 at crowd 2.5's start; 128 leaves a margin (N-331).
      maxEntitiesPerCell: Math.trunc(predatorPositiveParam('maxEntitiesPerCell', 128)),
      // E-310: two from crowd 2 on a machine with the CPUs for it (predatorSpatialWorkers), one otherwise.
      numberOfSpatialWorkers: predatorSpatialWorkers(),
      // E-295: `?rowsPerBlock=<n>` sets how many grid rows a spatial worker owns in a row (the engine's default
      // alternates blocks of 2). A search reaches past its block, so with small blocks each worker also reads the
      // cells and poses the other one reads.
      ...(predatorSearchParam('rowsPerBlock') ? { rowsPerBlock: Math.trunc(predatorPositiveParam('rowsPerBlock', 2)) } : {}),
      noLimitFPS: predatorNoLimitFPS,
      // Dense/fast flocks: smaller skin + longer reuse than engine defaults (0.04 / 15)
      neighborReuseSkin: 0.01,
      neighborReuseMaxFrames: 30,
      // Amortize neighbor rebuild like logic tickInterval (off-tick keeps last neighborData)
      neighborTickInterval: 15,
    },

    particle: {
      noLimitFPS: predatorNoLimitFPS,
      // More than the fight's peak at every crowd (N-331), and room for its emits at crowd 1.
      maxParticlesPerThread: PREDATOR_MAX_PARTICLES,
      decals: true,
      decalsTileSize: 256,
      decalsResolution: 0.5,
    },

    decoration: {
      maxDecorations: 20000, // Non-interactive decorations like grass
      maxAttachedDecorationsPerEntity: 32, // GameObject.addDecoration slots (Uint8 max 255)
    },

    bullet: {
      maxBullets: 2048,
      maxImpactsPerFrame: 1024, // the opening volley, at arm's length, passes 512
    },
    audio: {
      maxSlots: 2048,
      channels: {
        sfx: {
          volume: 0.7,
          pan: 0,
          maxVoices: 128,
          // AU-7: the fight muffles as the camera rises (open at zoom 1, this at 0.25); the ui and the music stay clear.
          zoomedOutCutoffHz: 1200,
          compressor: { threshold: 0.5, ratio: 15, attack: 0.000, release: 0.12 },
        },
        bullet_hits: {
          volume: 0.33,
          pan: 0,
          maxVoices: 32,
          zoomedOutCutoffHz: 1200,
          compressor: { threshold: 0.5, ratio: 4, attack: 0.005, release: 0.12 },
        },
        voice: {
          volume: 0.7,
          pan: 0,
          maxVoices: 32,
          zoomedOutCutoffHz: 1200,
          compressor: { threshold: 0.5, ratio: 6, attack: 0.01, release: 0.18 },
        },
        ui: {
          volume: 1,
          pan: 0,
          maxVoices: 16,
          compressor: { threshold: 1, ratio: 1, attack: 0.01, release: 0.15 },
        },
        bgm: {
          volume: 0.7,
          pan: 0,
          maxVoices: 4,
          // AU-8: the music makes room while the guns are loud.
          quieterUnder: { channel: 'sfx', volume: 0.6 },
          compressor: { threshold: 1, ratio: 1, attack: 0.01, release: 0.15 },
        },
      },
      compressor: { threshold: 0.85, ratio: 12, attack: 0.005, release: 0.12 },
    },

    // Logic configuration
    logic: {
      noLimitFPS: predatorNoLimitFPS,
      // E-530: `?logicWorkers=<n>` (1 to 4, 2 by default). One worker puts the whole logic on one thread: at crowd 2.5 that
      // lifts logic's STEP_MS over the gates' 6 ms floor once the people tick static.
      numberOfLogicWorkers: Math.min(4, Math.max(1, Math.trunc(predatorNumberParam('logicWorkers', 2)))),
      staggeredUpdates: true, // Enable tick decimation (entities tick based on their tickInterval)
    },

    // Physics configuration
    physics: {
      subStepCount: 0,
      // The spawn burst queued about 52 700 commands at once (32 bytes each); since SST-20 its spawns send no SET_TRANSFORM
      // and it queues about 16 200 (the fixed rotations). 65 536 leaves room for a bigger crowd, up to 2.5: at crowd 5 it
      // overflowed (E-546: forces and body changes lost, physics at 15 steps a second behind the logic's commands), so
      // past 2.5 the ring is twice as big (4 MB).
      commandRingCapacity: predatorCrowd() > 2.5 ? 131072 : 65536,
      // E-319: `?physicsWorkers=<n>` (1 to 8) sets Box2D's thread count, to weigh 3, 4 or more at crowd 2.5. Without it the
      // engine chooses: half the machine's logical CPUs, 1 to 4 (E-663: 2 on a 2-core laptop held more of this scene than 4).
      ...(predatorSearchParam('physicsWorkers') != null
        ? { numberOfPhysicsWorkers: Math.min(8, Math.max(1, Math.trunc(predatorNumberParam('physicsWorkers', 4)))) }
        : {}),
      // E-322: `?awakeReorder=<n>` puts Box2D's awake bodies back in body id order every n steps (0: never); without it,
      // the engine's default (30).
      ...(predatorSearchParam('awakeReorder') != null
        ? { awakeReorderInterval: Math.max(0, Math.trunc(predatorNumberParam('awakeReorder', 30))) }
        : {}),
      // E-426: `?physicsSpin=0|1` forces whether Box2D's pool threads spin through a step (without it, 'auto').
      ...(predatorSearchParam('physicsSpin') != null ? { stepSpin: predatorSearchParam('physicsSpin') !== '0' } : {}),
      noLimitFPS: predatorNoLimitFPS,
      // A crowd past 1.5 (scaling runs) needs more than Box2D's default memory for its bodies (predatorBox2dMemoryMB).
      ...(PREDATOR_BOX2D_MEMORY_MB > 0 ? { wasmMemoryMB: PREDATOR_BOX2D_MEMORY_MB } : {}),

      gravity: { x: 0, y: 0 },
    },

    renderer: {
      // E-187: `?backend=webgpu` draws on WebGPU (the scene's own backend is WebGL).
      backend: predatorSearchParam('backend') === 'webgpu' ? 'webgpu' : 'webgl',
      // E-204: `?mipmaps=0` takes the atlas's mip levels away (the engine's default gives them to a linear atlas).
      mipmaps: predatorSearchParam('mipmaps') === '0' ? false : null,
      noLimitFPS: predatorNoLimitFPS,
      ySort: true,
      // ?light3d=1 (light3d.js): each entity pixel's place on the floor corrects the painter where it has a height map.
      // `?pixelDepth=0` turns it off (it comes on by itself with an oblique camera and maps), to weigh its cost.
      ...(predatorSearchParam('pixelDepth') === '0' ? { pixelDepth: false } : LIGHT3D ? { pixelDepth: true } : {}),
      // `?atlas=nearest`: the atlas sampled nearest (the engine's default is linear, with mip levels): pixel art without
      // the soft edges a scale that is not whole gives it.
      ...(predatorSearchParam('atlas') === 'nearest' ? { atlasScaleMode: 'nearest' } : {}),
      // E-595: `?atlasMip=nearest` (or `linear`): the whole atlas read through that mip filter (renderer.atlasMipmapFilter),
      // for the GPU pairs that weigh it. Without it the scene leaves the key out: trilinear, the engine's default.
      ...(['nearest', 'linear'].includes(predatorSearchParam('atlasMip')) ? { atlasMipmapFilter: predatorSearchParam('atlasMip') } : {}),
      // DX-AUTOQUALITY: `?autoQuality=1` lets the renderer lower the quality while the frames run long
      // (renderer.autoQuality); `?renderScale=0.5` draws the frame at that share of the canvas. Without them the scene
      // leaves the keys out: the engine's defaults (off, 1).
      ...(predatorSearchParam('autoQuality') === '1' ? { autoQuality: true } : {}),
      ...(Number(predatorSearchParam('renderScale')) > 0 ? { renderScale: Number(predatorSearchParam('renderScale')) } : {}),
    },
    // ?light3d=1 packs the atlas on load (the baked one lacks the farm's renders): room for the barn's 16 views and the trees.
    ...(LIGHT3D ? { assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 } } : {}),
    preRender: {
      noLimitFPS: predatorNoLimitFPS,
      packGpuSprites: predatorSearchParam('packGpuSprites') || 'pixi',
      sortSprites: predatorSearchParam('sortSprites') || 'pixi',
      skipCull: false,
      interpolation: false,
      cullingRatio: 0.33,
      startFadingDecorationsAtZoom: 1,
      hideDecorationsAtZoom: 0.5,
    },

    // A 3/4 top-down view: the floor is drawn ~0.7 as tall as it is deep, so light pools are ellipses.
    // `?groundScaleY=1` shows the round pools of a straight-down view. ?light3d=1: an oblique camera (camera.pitch, the 3D
    // light), with the floor and heights LPC art and the farm's renders were drawn with.
    camera: LIGHT3D
      ? {
        pitch: LIGHT3D_PITCH,
        floorScaleY: predatorPositiveParam('groundScaleY', ART_FLOOR_SCALE_Y),
        heightScaleY: ART_HEIGHT_SCALE_Y,
      }
      : { floorScaleY: predatorPositiveParam('groundScaleY', 0.7) },

    lighting: {
      // The halos drawn with the entities, right after their own sprite (the engine's default); `?lightGlow=add`: on the
      // lightGlows layer over everything, to weigh the two.
      lightGlow: predatorSearchParam('lightGlow') === 'add' ? 'add' : 'sorted',
      enabled: true,
      baseAmbient: 0, // Minimum light at night (pitch black without lights)
      shadows: true,
      // Each pixel of the art lit or shaded whole, so the shadows' edges follow the LPC art's pixel grid.
      pixelArt: true,
      maxShadowCastingLights: predatorNumberParam('shadowLights', 48),
      maxShadowsPerLight: predatorPositiveParam('shadowsPerLight', 512),
      // Each entity's shadows from its 3 nearest lights. `?shadowsPerEntity=0` lifts that cap (the engine's default), so
      // `?shadowsPerLight=` alone sets the stamps a light: with the cap the stamps stop growing at 3 an entity.
      maxShadowsPerEntity: Math.max(0, Math.trunc(predatorNumberParam('shadowsPerEntity', 3))),
      // 32 was full at once at the battle's start and dropped about 1 800 spawns a second; the pool grows with the crowd
      // (N-331, PREDATOR_FLASH_POOL: 1 024 up to crowd 1, 2 560 at 2.5, 5 120 at 5).
      maxFlashes: PREDATOR_FLASH_POOL,
      // ?light3d=1: the light pass and the shadow maps at half the canvas (the sun's map is sharper).
      resolution: predatorPositiveParam('lightingRes', LIGHT3D ? 0.5 : 0.25),
      shadowResolution: predatorPositiveParam('shadowRes', LIGHT3D ? 0.5 : 0.25),
      // The light (its shadow maps and its pass) computed every second frame (lighting.updateInterval, N-508);
      // `?lightInterval=1` computes it every frame, `?lightInterval=3` every third.
      updateInterval: predatorPositiveParam('lightInterval', 2),
      // `?shadowSamples=<1..9>` (how soft the shadow maps' edges are), to compare its cost; without it the engine's default.
      ...(predatorSearchParam('shadowSamples') != null ? { shadowSamples: predatorNumberParam('shadowSamples', 5) } : {}),
      // `?lampTile=<px>`: the lamps' map's half tile fixed at that many texels (lighting.lampShadowTile), against the engine's
      // 'auto' without it (E-551: what the map costs by its texels).
      ...(predatorSearchParam('lampTile') != null ? { lampShadowTile: predatorNumberParam('lampTile', 256) } : {}),
      // `?lampShadowAlpha=<0..1>`: how much of a lamp's light its shadows take out (1, the engine's, without it).
      ...(predatorSearchParam('lampShadowAlpha') != null ? { lampShadowAlpha: predatorNumberParam('lampShadowAlpha', 1) } : {}),
      // ?light3d=1: self-shadow. maxVolumes: the houses' boxes (shadowCaster.setBox) need their room, one a house of the
      // pool. `?selfShadow=0` takes self-shadow out, to weigh it.
      ...(LIGHT3D ? { selfShadow: true, maxVolumes: 2000 } : {}),
      ...(predatorSearchParam('selfShadow') === '0' ? { selfShadow: false } : {}),
      // No walls here (nothing calls shadowCaster.setWall). With walls: true, any camera, the walls' sweep and its budget.
      // E-529: `?walls=1` turns them on, so each light that casts gets a neighbour list over its shadows' reach.
      ...(predatorSearchParam('walls') === '1' ? { walls: true } : {}),
      // maxPolygonVertices: 128,
      // Sun/directional light configuration
      sun: {
        enabled: true, // Must be explicitly enabled
        angle: Math.PI, // Radians (0=East, π/2=South, π=West, 3π/2=North) - default facing south
        elevation: Math.PI / 4, // Radians above horizon (0=horizon, π/2=overhead)
        intensity: 1, // Light intensity (0-1), affects ambient brightness
        color: 0xffffff, // Sun color (warm white default)
        // How much of the sun a shadow takes out (0-1), as dark as the light bench's: the old 0.25, long shadows lightened,
        // read 0.09 to 0.17 of darkness (the owner, 2026-11-19: "muy tenues").
        shadowAlpha: 0.6,
        startHour: 12, // Starting hour for day cycle (0-24)
        dayCycle: {
          // Auto-advance time of day; ?light3d=1&hour= pins the hour (day or night stays, for looking and captures).
          // `?dayCycle=0` stops it in either mode (the classic one with `hour` starts there and goes on, as it did).
          enabled: !(LIGHT3D && pinHour != null) && predatorSearchParam('dayCycle') !== '0',
          dayDurationMinutes: 1, // Real minutes for full day (1440 = 24 real hours)
        },
      },
    },

    navigation: {
      noLimitFPS: predatorNoLimitFPS,
      enabled: true,
      cellSize: 48,
      maxFlowfields: 16,
      maxPaths: 64,
      maxPathLength: 128,
    },

    layers: {
      ground: {
        kind: LAYER_KIND.TILEMAP,
        tilemap: 'myTilemap',
        scale: 1,
        zIndex: 0.5,
      },
      // clouds: {
      //   alpha: 0.5,
      //   zIndex: 3.5,
      //   blendMode: BLEND_MODES.MULTIPLY,     // Final display blend of the post-processed sprite
      //   resolution: 0.25,         // Half-res RT for performance
      //   maxItems: 100,
      //   ySort: false, // clouds don't need Y order among themselves
      // },
    },
  };

  // ========================================
  // STATIC ASSETS CONFIGURATION
  // ========================================

  static assets = {
    // ?light3d=1 packs its atlas on load: the baked one has no farm renders and no maps.
    ...(LIGHT3D ? {} : {
      bigAtlas: {
        data: '/demos/img/baked/PredatorScene/bigAtlas.bin',
        image: '/demos/img/baked/PredatorScene/bigAtlas.webp',
      },
    }),
    textures: {
      // cloud: '/demos/img/cloud.png',
      bullet: '/demos/img/bullet.png',
      muzzle1: '/demos/img/muzzle1.png',
      muzzle2: '/demos/img/muzzle2.png',
      muzzle3: '/demos/img/muzzle3.png',
      trash: '/demos/img/trash.png',
      rock1: '/demos/img/rock1.png',
      rock2: '/demos/img/rock2.png',
      rock3: '/demos/img/rock3.png',
      rock4: '/demos/img/rock4.png',
      bg: '/demos/img/bg.png',
      blood: '/demos/img/blood.png',
      tallLight: '/demos/img/tallLight.png',
      house1: '/demos/img/house1.png',
      house2: '/demos/img/house2.png',
      grass1: '/demos/img/g1.png',
      grass2: '/demos/img/g2.png',
      grass3: '/demos/img/g3.png',
      grass4: '/demos/img/g4.png',
      grass5: '/demos/img/g5.png',
      grass6: '/demos/img/g6.png',
      grass7: '/demos/img/g7.png',
      grass8: '/demos/img/g8.png',
      tree1: '/demos/img/tree1.png',
      tree2: '/demos/img/tree2.png',
      barrel1: '/demos/img/barrel1.png',
      barrel2: '/demos/img/barrel2.png',
      barrel3: '/demos/img/barrel3.png',
      square: '/demos/img/10_10_square.png',
      smoke: '/demos/img/smoke.png',
      target: '/demos/img/target.png',
      money: '/demos/img/drops/money.png',
      pistol: '/demos/img/drops/pistol.png',
      ak47: '/demos/img/drops/ak47.png',
      shotgun: '/demos/img/drops/shotgun.png',
      explosion_decal: '/demos/img/explosion_decal.png',
    },
    spritesheets: {
      civil1: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil1.png',
        excludeAnimations: excludedLPCAnimations,
      },
      civil2: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil2.png',
        excludeAnimations: excludedLPCAnimations,
      },
      civil3: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil3.png',
        excludeAnimations: excludedLPCAnimations,
      },
      civil4: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil4.png',
        excludeAnimations: excludedLPCAnimations,
      },
      civil5: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil5.png',
        excludeAnimations: excludedLPCAnimations,
      },
      civil6: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil6.png',
        excludeAnimations: excludedLPCAnimations,
      },
      civil7: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil7.png',
        excludeAnimations: excludedLPCAnimations,
      },
      poli: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/poli.png',
        excludeAnimations: excludedLPCAnimations,
      },
      fire: {
        json: '/demos/img/fuego/fuego.json',
        png: '/demos/img/fuego/fuego.png',
      },
      explosions: {
        json: '/demos/img/explosions/explosions.json',
        png: '/demos/img/explosions/explosions.png',
      },
      // ?light3d=1: the barn (each house: Predator's half-size copy of the light bench's) and the bench's trees, with their
      // height and normal maps.
      ...(LIGHT3D ? { granero: BARN_SHEET, arboles: farmSheet('arboles') } : {}),
    },
    tilemaps: {
      myTilemap: {
        json: '/demos/img/tilemap/2.json',
        png: '/demos/img/tilemap/2.png',
      },
    },
  };

  // Each sound once, with its channel, volume and pitch range: play(name, x, y) takes the rest from here. A sound with
  // several recordings plays one of them each time, never the same twice in a row.
  static audios = {
    ametralladora_disparo: { src: '/demos/audios/ametralladora_disparo.mp3', channel: 'sfx', volume: 0.33, pitch: [0.9, 1.1] },
    pistola_disparo: { src: '/demos/audios/pistola_disparo.mp3', channel: 'sfx', volume: 0.33, pitch: [0.9, 1.1] },
    bala_golpea_metal: {
      src: ['/demos/audios/bala_golpea_metal.mp3', '/demos/audios/bala_golpea_metal_2.mp3'],
      channel: 'bullet_hits',
      volume: 0.25,
      pitch: [0.85, 1.15],
    },
    dolor: {
      src: ['/demos/audios/dolor1.mp3', '/demos/audios/dolor2.mp3', '/demos/audios/dolor3.mp3', '/demos/audios/dolor4.mp3'],
      channel: 'voice',
      volume: 0.8,
      pitch: [0.9, 1.1],
    },
    explosion_corta: { src: '/demos/audios/explosion_corta.mp3', channel: 'sfx', pitch: [0.9, 1.1] },
    explosion_de_fuego: { src: '/demos/audios/explosion_de_fuego.mp3', channel: 'sfx', volume: 0.8, pitch: [0.9, 1.1] },
  };

  // ========================================
  // STATIC ENTITY REGISTRATION
  // ========================================

  static entities = [

    // [Player, 1],
    [House, 2000],
    [TallLight, 300],
    [Civilian, PREDATOR_CIVILIAN_POOL], // FSM-based civilians
    [Tree, 5000],
    [Barrel, 1000],
    [Rock, 5000],
    [Fire, 100],
    [Explosion, 100],
    [MySoldier, PREDATOR_SOLDIER_POOL],
    // [Cloud, 100],
    [Destination, 1],
    [DropMoney, 1000],
    [DropAk47, 1000],
    [DropPistol, 1000],
    [DropShotgun, 1000],
    [Trash, 100],
    // Grass now uses Decoration instead of GameObject
    // ?light3d=1: bonfires that keep burning, to see the flames glow and their light at night.
    ...(LIGHT3D ? [[Bonfire, 16]] : []),
  ];

  // ========================================
  // INSTANCE LIFECYCLE HOOKS
  // ========================================

  constructor(game) {
    super(game);

    this.numberOfTallLights = 200;
    this.numberOfHouses = 100;

    this.numberOfTrees = 1000;
    this.numberOfBarrels = 100;
    this.numberOfRocks = 1000;

    // this.playerEntity = null;

    this.frameCount = 0;
    this._freeCam = false;
    this._freeCamButton = null;
    this._pinZoom = predatorNumberParam('zoom', 0);
    this._pinHour = pinHour;
  }

  create() {
    // this.cloudsLayer = Layer.get('clouds');
    this._freeCam = false;
    this._createFreeCamButton();
    if (cameraPin) this.pinFreeCamera(cameraPin.x, cameraPin.y);
    this.spawnGrass(20000);
    if (this._pinHour != null && Sun.isInitialized) Sun.setTimeOfDay(this._pinHour);
  }

  async destroy() {
    this._removeFreeCamButton();
    await super.destroy();
  }

  onLoadGame(payload) {
    console.log('onLoadGame', payload);
  }

  async createNewGame() {
    this.spawnBarrels(this.numberOfBarrels);
    // The map's rocks, trees and houses come from a JSON file. Fetched here, they spawn after the rest as before,
    // and createNewGame waits for them: the scene flushes its spawns and starts the first frame after it, so they do
    // not pop in a moment later.
    const map = this.spawnRocksTreesAndHouses();
    this.spawnLights(100);
    this.spawnTrash(100);
    // Every entity spawns by index (spawnIndex): the scene keeps no entity object, and the page makes no instance for them.
    const crowd = predatorCrowd();
    this.spawnCivilians(Math.round(10000 * crowd));
    this.spawnMySoldiers(Math.round(6000 * crowd));
    this.spawnDestination();
    if (LIGHT3D) this.spawnBonfires(8);
    await map;
  }

  /** ?light3d=1: bonfires on a ring around the squad's start, in view of the first frames. */
  spawnBonfires(count) {
    const cx = this.config.worldWidth / 2;
    const cy = this.config.worldHeight / 2;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * 2 * Math.PI + this.rng() * 0.4;
      const r = 1000 + this.rng() * 400;
      Bonfire.spawnIndex({
        x: cx + Math.cos(a) * r,
        y: cy + Math.sin(a) * r * ART_FLOOR_SCALE_Y,
        scale: 1 + this.rng() * 0.5,
      });
    }
  }

  spawnTrash(count) {
    for (let i = 0; i < count; i++) {
      Trash.spawnIndex({
        x: this.rng() * this.config.worldWidth,
        y: this.rng() * this.config.worldHeight,
      });
    }
  }
  spawnRocksTreesAndHouses() {
    return fetch('/demos/trees_and_rocks.json')
      .then((response) => response.json())
      .then((data) => {
        data.rocks.forEach((rock) => {
          Rock.spawnIndex({
            x: rock.x,
            y: rock.y,
            radius: rock.radius,
          });
        });
        data.trees.forEach((tree) => {
          Tree.spawnIndex({
            x: tree.x,
            y: tree.y,
            radius: tree.radius,
          });
        });
        data.houses.forEach((house, i) => {
          if (i % 2 == 0) return;
          House.spawnIndex({
            x: house.x,
            y: house.y,
          });
        });
        this.createNavGridForTheFlowField();
      });
    // this.spawnRocks(this.numberOfRocks);
    // this.spawnTrees(this.numberOfTrees);
    // this.spawnHouses(this.numberOfHouses);
  }

  createNavGridForTheFlowField() {
    NavGrid.updateNavGrid([
      ...Tree.getAllActive(),
      ...House.getAllActive(),
      ...Rock.getAllActive(),
      ...Trash.getAllActive(),
      ...Fire.getAllActive(),
    ]);
  }

  printFPS() {
    const smoothing = this.game.debugUI?.fpsSmoothing;
    if (!smoothing) {
      console.log('DebugUI not available');
      return;
    }

    const getSmoothedFPS = (s) => (s.sum / s.values.length).toFixed(2);

    // Log all worker FPS (smoothed, same as DebugUI)
    console.log('=== Worker FPS (averaged) ===');
    for (let i = 0; i < smoothing.spatial.length; i++) {
      console.log(`Spatial ${i}: ${getSmoothedFPS(smoothing.spatial[i])} FPS`);
    }
    console.log(`Physics: ${getSmoothedFPS(smoothing.physics)} FPS`);
    console.log(`Renderer: ${getSmoothedFPS(smoothing.renderer)} FPS`);
    console.log(`Misc: ${getSmoothedFPS(smoothing.misc)} FPS`);
    for (let i = 0; i < smoothing.logic.length; i++) {
      console.log(`Logic ${i}: ${getSmoothedFPS(smoothing.logic[i])} FPS`);
    }
  }

  update(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    // if (frameNumber % (60 * 10) === 0) {
    //   this.printFPS()
    // }
    // this.cloudsLayer.alpha = Sun.intensity * 0.5;
    // // console.log(dtRatio, deltaTime, accumulatedTime, frameNumber)
    if (frameNumber % 300 === 0) {
      this.createNavGridForTheFlowField()
    }
    // N-248: the squad camera takes the pinned zoom itself; the free camera keeps it by setZoom.
    if (!this._freeCam) updateSquadCamera(dtRatio, this._pinZoom);
    else if (this._pinZoom > 0) Camera.setZoom(this._pinZoom);
  }

  _createFreeCamButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'predator-free-cam';
    btn.style.cssText =
      'position:fixed;left:12px;top:62px;z-index:901;padding:8px 12px;' +
      'border:1px solid #888;border-radius:6px;background:#222;color:#fff;' +
      'cursor:pointer;font:14px/1 sans-serif;';
    btn.addEventListener('click', () => {
      this._freeCam = !this._freeCam;
      if (this._freeCam) {
        Camera.setFree(true, { panSpeed: 14, zoomSensitivity: 0.001, maxZoom: 2, arrows: true });
      } else {
        Camera.setFree(false);
        resetSquadCameraHold();
      }
      this._refreshFreeCamButton();
    });
    document.body.appendChild(btn);
    this._freeCamButton = btn;
    this._refreshFreeCamButton();
  }

  /**
   * The free camera, looking at world point (x, y) from the next drawn frame: what `?cam=x,y` does at the start, and
   * what a capture script calls to look somewhere (window.scene.pinFreeCamera(x, y)). centerOn moves a free camera for
   * good: WASD and the wheel go on from there.
   */
  pinFreeCamera(x, y) {
    this._freeCam = true;
    Camera.setFree(true, { panSpeed: 14, zoomSensitivity: 0.001, maxZoom: 2, arrows: true });
    Camera.centerOn(x, y);
    this._refreshFreeCamButton();
  }

  _refreshFreeCamButton() {
    if (!this._freeCamButton) return;
    this._freeCamButton.textContent = this._freeCam ? 'Seguir escuadra' : 'Free camera';
  }

  _removeFreeCamButton() {
    if (this._freeCamButton && this._freeCamButton.parentNode) {
      this._freeCamButton.parentNode.removeChild(this._freeCamButton);
    }
    this._freeCamButton = null;
  }

  // ========================================
  // SPAWNING HELPERS
  // ========================================

  // spawnPlayer() {
  //   this.playerEntity = Player.spawn({
  //     x: this.config.worldWidth / 2,
  //     y: this.config.worldHeight / 2,
  //     vx: 0,
  //     vy: 0,
  //   });
  // }
  spawnHouses(count) {
    for (let i = 0; i < count; i++) {
      House.spawnIndex({
        x: this.rng() * this.config.worldWidth,
        y: this.rng() * this.config.worldHeight,
      });
    }
  }

  spawnDestination() {
    Destination.spawnIndex({
      x: 0,
      y: 0,
    });
  }

  spawnBarrels(count) {
    for (let i = 0; i < count; i++) {
      Barrel.spawnIndex({
        x: this.rng() * this.config.worldWidth,
        y: this.rng() * this.config.worldHeight,
      });
    }
  }
  spawnMySoldiers(count, soldierRadius = 10) {
    if (PREDATOR_MIXED_CROWD) {
      for (let i = 0; i < count; i++) {
        MySoldier.spawnIndex({ x: this.config.worldWidth * this.rng(), y: this.config.worldHeight * this.rng() });
      }
      return;
    }
    const centerX = this.config.worldWidth / 2;
    const centerY = this.config.worldHeight / 2;
    const spawnRadius = containerRadius(count, soldierRadius);

    for (let i = 0; i < count; i++) {
      // Uniform random distribution within a circle
      const angle = this.rng() * 2 * Math.PI;
      const r = Math.sqrt(this.rng()) * spawnRadius;
      MySoldier.spawnIndex({
        x: centerX + r * Math.cos(angle),
        y: centerY + r * Math.sin(angle),
      });
    }
  }

  // spawnClouds(count) {

  //   for (let i = 0; i < count; i++) {
  //     Cloud.spawn({
  //       x: this.rng() * this.config.worldWidth,
  //       y: this.rng() * this.config.worldHeight,
  //     });
  //   }
  // }

  spawnRocks(count) {
    for (let i = 0; i < count; i++) {
      Rock.spawnIndex({
        x: this.rng() * this.config.worldWidth,
        y: this.rng() * this.config.worldHeight,
      });
    }
  }
  spawnLights(count) {
    for (let i = 0; i < count; i++) {
      TallLight.spawnIndex({
        x: this.rng() * this.config.worldWidth,
        y: this.rng() * this.config.worldHeight,
      });
    }
  }

  spawnCivilians(count) {
    for (let i = 0; i < count; i++) {
      Civilian.spawnIndex({
        x: this.config.worldWidth * this.rng(),
        y: this.config.worldHeight * this.rng(),
      });
    }
  }

  /**
   * Pre-compute valid grass spawn positions from the "green_grass" tilemap layer.
   * Only positions where the layer has non-zero tile values are valid.
   */
  computeGrassPositions() {
    const tilemap = TileMap.get('myTilemap');
    if (!tilemap) {
      console.warn('Tilemap not loaded, grass will spawn everywhere');
      return null;
    }

    const grassLayer = tilemap.getLayer('green_grass');
    if (!grassLayer) {
      console.warn('Layer "green_grass" not found, grass will spawn everywhere');
      return null;
    }

    const { tileWidth, tileHeight, mapWidth, mapHeight } = tilemap;

    const validPositions = [];
    for (let tileY = 0; tileY < mapHeight; tileY++) {
      for (let tileX = 0; tileX < mapWidth; tileX++) {
        if (grassLayer.hasTileAt(tileX, tileY)) {
          validPositions.push({
            x: tileX * tileWidth + tileWidth / 2,
            y: tileY * tileHeight + tileHeight / 2,
            tileWidth,
            tileHeight,
          });
        }
      }
    }

    console.log(`Found ${validPositions.length} valid grass tiles in "pasto" layer`);
    return validPositions;
  }

  spawnGrass(count) {
    console.log('Spawning grass...');

    // Get valid positions from the "pasto" layer
    const validPositions = this.computeGrassPositions();

    // Spawn grass using Decoration (lightweight, no GameObject overhead)
    for (let i = 0; i < count; i++) {
      let x, y;

      if (validPositions && validPositions.length > 0) {
        // Pick a random valid tile and randomize position within it
        const tile = validPositions[Math.floor(this.rng() * validPositions.length)];
        // Random position within the tile bounds
        x = tile.x + (this.rng() - 0.5) * tile.tileWidth;
        y = tile.y + (this.rng() - 0.5) * tile.tileHeight;
      } else {
        // Fallback: spawn anywhere
        x = this.rng() * this.config.worldWidth;
        y = this.rng() * this.config.worldHeight;
      }

      // The grass PNGs are at their real size next to the LPC people (the baked bigAtlas holds them as they are):
      // drawn at 0.8 to 1.2 of it.
      const scale = 0.8 + this.rng() * 0.4;
      const grassType = Math.floor(this.rng() * 8) + 1; // grass1 to grass8
      Decoration.spawn({
        x,
        y,
        texture: 'grass' + grassType,
        scaleX: scale,
        scaleY: scale,
        alpha: 0.7 + this.rng() * 0.3,
        anchorX: 0.5,
        anchorY: 1.0, // Bottom anchor for grass
        sway: true,
        swaySkew: true,
        swayAmplitude: 0.05 + this.rng() * 0.03,
        swayFrequency: 1 + this.rng() * 2,
      });
    }
  }

  spawnTrees(count) {
    for (let i = 0; i < count; i++) {
      Tree.spawnIndex({
        x: this.rng() * this.config.worldWidth,
        y: this.rng() * this.config.worldHeight,
      });
    }
  }

  clearAllEntities() {
    if (confirm('Clear all entities?')) {
      // Broadcast to all logic workers
      this.workers.logicWorkers.forEach((worker) => {
        worker.postMessage({ msg: 'clearAll' });
      });
    }
  }
}

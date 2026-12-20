// Box2D planet — same terrain engine as destructibleTerrainScene (WorldGrid
// density SAB, chunked marching squares, simplify, Delaunay, Martinez, body
// retarget, Ship with laser) seeded as a filled disk. The only differences are
// the planet shape and radial gravity: world gravity is zero and loose chunks,
// the ship, lamps and water are pulled toward the core.
// Z draw · X erase · C laser · V shatter · [ ] brush · W/A/D thrusters · click uses tool.

import { Floor } from '/demos/ballsScene/gameObjects/floor.js';
import { TerrainIsland } from '/demos/destructibleTerrainScene/gameObjects/terrainIsland.js';
import { WorldGrid } from '/demos/destructibleTerrainScene/worldGrid.js';
import {
  TerrainPanel,
  spawnTerrainWalls,
  terrainBenchRemesh,
} from '/demos/destructibleTerrainScene/terrainSceneParts.js';
import { PlanetWorldGridManager } from './gameObjects/planetWorldGridManager.js';
import { PlanetShip } from './gameObjects/planetShip.js';
import { PlanetPull } from './gameObjects/planetPull.js';
import { PlanetLamp } from './gameObjects/planetLamp.js';
import { N, CELL, RADIUS, PARTICLE_R, SHIP_SPAWN_X, SHIP_SPAWN_Y, radialCameraAngle } from './planetGravity.js';

const {
  Scene,
  Camera,
  LAYER_KIND,
  BLEND_MODES,
  LAYER_DENSITY_SOURCE,
  LAYER_SPLAT_FALLOFF,
  LAYER_SCALE_MODE,
} = WEED;

const WORLD = N * CELL;

// ?wallDepth= (px, default 40): how far the lamps' light enters the rock from the edge it reaches (lighting.wallDepth).
const WALL_DEPTH_PARAM = Number(WEED.params?.get('wallDepth'));
const WALL_DEPTH = WALL_DEPTH_PARAM >= 0 && WEED.params?.get('wallDepth') != null ? WALL_DEPTH_PARAM : 40;

// The manager runs in the logic workers and every worker imports this scene
// module, so the disk must be configured at module scope — a create()-only
// assignment only reaches the main thread and the workers would seed the flat
// destructible landscape instead. Workers are created per scene load
// (Scene.killWorkers), so this cannot leak into other demos' workers; the
// main-thread copy is cleared in destroy().
//
// cols/rows/cellSize are plain statics, not shared memory: each realm has its
// own copy. The manager sets them in its onSpawned(), but it is forced onto
// logic worker 1 while the ship (and islands) tick on worker 0. Without the
// module-scope assignment the ship's WorldGrid.castRay() kept the destructible
// ROWS=200 bound, so laser rays fired from the lower two thirds of the disk
// started outside the grid and never hit static terrain.
WorldGrid.cols = N;
WorldGrid.rows = N;
WorldGrid.cellSize = CELL;
WorldGrid.disk = {
  cols: N,
  rows: N,
  cell: CELL,
  cx: N >> 1,
  cy: N >> 1,
  radius: RADIUS,
  bedrock: 4,
};

export class PlanetPhysicsScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: 3,

    spatial: {
      cellSize: 80,
      maxNeighbors: 256,
      noLimitFPS: false,
    },

    logic: {
      noLimitFPS: false,
      numberOfLogicWorkers: 2,
    },

    particle: {
      noLimitFPS: false,
      maxParticlesPerThread: 0, // the fx layer holds them all
      decals: false,
    },

    physics: {
      numberOfPhysicsWorkers: 4,
      subStepCount: 4,
      noLimitFPS: false,
      // Radial gravity is applied per body; the world well stays off.
      gravity: { x: 0, y: 0 },
      maxFixturePoolSize: 65535,
      // ax/ay are written every tick for loose chunks; keep them awake.
      sleeping: false,
      liquidFun: {
        enabled: true,
        radius: PARTICLE_R,
        maxCount: 4000,
        subSteps: 2,
      },
    },

    // planetWater.frag is WebGL-only.
    renderer: {
      backend: 'webgl',
      noLimitFPS: false,
    },

    // A side view. The lights pool on the backdrop, seen face on: a floor of 1, not sin(0).
    camera: { pitch: 0, floorScaleY: 1 },
    lighting: {
      enabled: true,
      // Walls: the rock (TerrainIsland's shadowCaster.setWall) stops the lights.
      walls: true,
      // The rock is a mesh (MeshRenderer), with no sprite of its own to light whole: the light enters it 40 px from its edge
      // (?wallDepth= tries another depth; 0 leaves the rock in its own shadow).
      wallDepth: WALL_DEPTH,
      shadows: false,
      baseAmbient: 0,
      maxPolygonVertices: 5000,
      // particleLights stays off: the laser's light among the planet's walls is still to be tried here.
      sun: { enabled: false },
    },

    layers: {
      terrain: {
        kind: LAYER_KIND.MESH,
        zIndex: 2,
        blendMode: BLEND_MODES.NORMAL,
        shader: {
          fragment: 'rockContour',
          containerBlend: BLEND_MODES.NORMAL,
          uniforms: {
            uCutoff: { value: 0.08, type: 'f32' },
            uRimWidth: { value: 0.0018, type: 'f32' },
            uRimColor: { value: [1, 1, 1], type: 'vec3<f32>' },
            uRimAlpha: { value: 0.85, type: 'f32' },
          },
        },
      },
      water: {
        zIndex: 3.9,
        blendMode: BLEND_MODES.NORMAL,
        resolution: 1,
        scaleMode: LAYER_SCALE_MODE.LINEAR,
        maxItems: 0,
        ySort: false,
        shader: {
          fragment: 'planetWater',
          containerBlend: BLEND_MODES.ADD,
          densitySource: LAYER_DENSITY_SOURCE.LIQUID_FUN,
          splat: {
            radius: 18,
            falloff: LAYER_SPLAT_FALLOFF.QUADRATIC,
            useParticleTint: true,
            intensity: 0.22,
          },
          uniforms: {
            uCutoff: { value: 0.18, type: 'f32' },
            uRim: { value: 0.32, type: 'f32' },
            uDepth: { value: 0.45, type: 'f32' },
            uBodyAlpha: { value: 0.88, type: 'f32' },
            uEdgeAlpha: { value: 0.55, type: 'f32' },
          },
        },
      },
      fx: {
        kind: LAYER_KIND.PARTICLES,
        maxParticlesPerThread: 4096, // the ship's laser (destructibleTerrainScene's)
        zIndex: 4.5,
        blendMode: BLEND_MODES.ADD,
      },
    },

    debug: {
      maxDebugDrawEntries: 128,
    },
  };

  static assets = {
    textures: {
      square: '/demos/img/10_10_square.png',
      rocky: '/demos/img/rocky.jpg',
    },
    shaders: {
      planetWater: '/demos/shaders/planetWater.frag',
      rockContour: {
        webgl: '/demos/shaders/rockContour.frag',
        webgpu: '/demos/shaders/rockContour.wgsl',
      },
    },
  };

  static entities = [
    [PlanetWorldGridManager, 1],
    [TerrainIsland, 2048],
    [PlanetShip, 2],
    [Floor, 8],
    [PlanetLamp, 64],
    [PlanetPull, 1],
  ];

  static sharedResources = [
    [WorldGrid, WorldGrid.schemaFor(N, N)],
  ];

  constructor(game) {
    super(game);
    this._panel = new TerrainPanel({
      id: 'planet-terrain-panel',
      title: 'Planet terrain',
      keys: 'Z draw · X erase · C laser · V shatter · [ ] brush · W/A/D fly · Q water',
      tip: 'Suelto (sin tocar el núcleo) cae hacia el centro. Q tira agua.',
    });
  }

  create() {
    spawnTerrainWalls(WORLD, WORLD);
    Camera.setZoom(0.9);
    // The ship's follow (Ship.onSpawned) puts the view on the ship at its first drawn frame, but the manager spawns
    // the ship a few ticks after the terrain: until then the view waits where it will appear. Rolled to its local up
    // there, so the ship's roll does not start with a 90 degree turn.
    Camera.setAngle(radialCameraAngle(SHIP_SPAWN_X, SHIP_SPAWN_Y));
    Camera.centerOn(SHIP_SPAWN_X, SHIP_SPAWN_Y);
    this._panel.build();
  }

  async destroy() {
    this._panel.remove();
    WorldGrid.disk = null;
    Camera.setAngle(0);
    await super.destroy();
  }

  createNewGame() {
    // The manager seeds + meshes the disk in onSpawned, then spawns the ship,
    // lamp and water emitter itself. Spawning them here would create their
    // bodies before the static terrain fixtures exist and the ship would fall
    // through the disk while the mesh is built.
    PlanetWorldGridManager.spawn({
      forceProcessOnLogicWorker: 1,
      benchRemesh: terrainBenchRemesh(),
    });
  }

  // A save restores the WorldGrid bytes, the lamp and the LiquidFun water. The manager
  // meshes the restored grid instead of seeding, then spawns the ship (and the water
  // pull, marked as already poured). Broken-off chunks are saved and come back as they
  // were (TerrainIsland.shouldSaveEntity, N-5). A hot reload or a restart after a GPU loss brought the manager back.
  onLoadGame(payload) {
    if (payload?.allEntitiesRestored) return;
    PlanetWorldGridManager.spawn({
      forceProcessOnLogicWorker: 1,
      benchRemesh: terrainBenchRemesh(),
      resume: true,
    });
  }

  update() {
    this._panel.sync();
  }
}

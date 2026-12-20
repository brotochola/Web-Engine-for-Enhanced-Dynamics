// Destructible terrain — WorldGrid SAB. Ship on logic0 (rays). Manager on logic1 (grid write).
// Loose dirt (not touching left/right/bottom) falls as one body. No welds.
// Ship: one Camera.followEntity when it spawns; the engine eases the drawn camera toward where the ship is drawn.
// Z draw · X erase · C laser · V shatter · [ ] brush · W/A/D thrusters · click uses tool.
// Headed bench: ?benchRemesh=1 holds laser straight down (no C+mouse).

import { Floor } from '/demos/ballsScene/gameObjects/floor.js';
import { TerrainIsland } from './gameObjects/terrainIsland.js';
import { WorldGridManager } from './gameObjects/worldGridManager.js';
import { Ship } from './gameObjects/ship.js';
import { WorldGrid, CELL, COLS, ROWS } from './worldGrid.js';
import { TerrainPanel, spawnTerrainWalls, terrainBenchRemesh } from './terrainSceneParts.js';

const { Scene, Camera, LAYER_KIND, BLEND_MODES } = WEED;

/** Dual-map look: query `?backend=webgl|webgpu` overrides. Missing GPUDevice stays a hard error. */
function terrainSearchParam(name) {
  const search = globalThis.location && globalThis.location.search;
  if (typeof search !== 'string') return null;
  return new URLSearchParams(search).get(name);
}

function terrainRendererBackend() {
  const q = terrainSearchParam('backend');
  if (q === 'webgl' || q === 'webgpu') return q;
  return 'webgpu';
}

const WORLD_W = COLS * CELL;
const WORLD_H = ROWS * CELL;

export class DestructibleTerrainScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 7,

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
      gravity: { x: 0, y: 1800 },
      maxFixturePoolSize: 65535,
      sleeping: true,
    },

    renderer: {
      backend: terrainRendererBackend(),
      noLimitFPS: false,
    },

    lighting: {
      enabled: true,
      baseAmbient: 0.05,
      particleLights: true, // the laser lights the rock
    },

    layers: {
      terrain: {
        kind: LAYER_KIND.MESH,
        zIndex: 2.9,
        blendMode: BLEND_MODES.NORMAL,
        resolution: 1,
        ySort: false,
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
      fx: {
        kind: LAYER_KIND.PARTICLES,
        maxParticlesPerThread: 4096, // a held laser keeps up to 600 alive at its default cooldown; the panel takes it down to 4 ms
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
      rocky: '/demos/img/rocky.jpg',
    },
    shaders: {
      rockContour: {
        webgl: '/demos/shaders/rockContour.frag',
        webgpu: '/demos/shaders/rockContour.wgsl',
      },
    },
  };

  static entities = [
    [WorldGridManager, 1],
    [TerrainIsland, 2048],
    [Ship, 2],
    [Floor, 8],
  ];

  static sharedResources = [
    [WorldGrid, WorldGrid.schemaFor(COLS, ROWS)],
  ];

  constructor(game) {
    super(game);
    this._panel = new TerrainPanel({
      id: 'destructible-terrain-panel',
      title: 'Terrain',
      keys: 'Z draw · X erase · C laser · V shatter · [ ] brush · W/A/D thrusters',
      tip: 'Suelto (sin tocar pared o piso) cae entero. Z no tira hasta X/C/V.',
    });
  }

  create() {
    spawnTerrainWalls(WORLD_W, WORLD_H);
    // Where the view is: the ship's follow (Ship.onSpawned) puts it on the ship from the first drawn frame.
    Camera.setZoom(0.9);
    this._panel.build();
  }

  async destroy() {
    this._panel.remove();
    await super.destroy();
  }

  createNewGame() {
    this._spawnShip();
    WorldGridManager.spawn({ forceProcessOnLogicWorker: 1 });
  }

  // The save holds the WorldGrid bytes and the loose (dynamic) islands; the ship,
  // the manager and the static rock are not saved: mesh the restored grid and put
  // a fresh ship in (N-5). A hot reload or a restart after a GPU loss brought them back already.
  onLoadGame(payload) {
    if (payload?.allEntitiesRestored) return;
    this._spawnShip();
    WorldGridManager.spawn({ forceProcessOnLogicWorker: 1, resume: true });
  }

  _spawnShip() {
    const bench = terrainBenchRemesh();
    Ship.spawn({
      x: WORLD_W * 0.5,
      // In-solid spawn makes castRay skip the local rock and hit the far wall.
      y: bench ? WORLD_H * 0.26 : Math.max(48, WORLD_H * 0.08),
      forceProcessOnLogicWorker: 0,
      benchRemesh: bench,
    });
  }

  update() {
    this._panel.sync();
  }
}

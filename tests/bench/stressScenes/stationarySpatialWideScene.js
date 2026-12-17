/**
 * Stationary spatial past 65 535 entities: the scene's entity ids are 32-bit ('auto' from the declared count), so
 * the spatial publish and gather run their 32-bit paths (W8b). Same density as StationarySpatial30kScene, on a
 * square grid. `?entities=` sets the count (default 70 000).
 */
import { StationarySpatialEntity } from './stationary/stationarySpatialEntity.js';

const { Scene, Camera } = WEED;

const SCENE_QUERY =
  typeof location !== 'undefined' && location.search
    ? new URLSearchParams(location.search)
    : new URLSearchParams('');
const RAW = Number(SCENE_QUERY.get('entities'));
const N = Number.isFinite(RAW) && RAW > 0 ? Math.floor(RAW) : 70000;
const COLS = Math.ceil(Math.sqrt(N));
const SPACING = 45;
const WORLD = Math.ceil(COLS * SPACING + 800);

export class StationarySpatialWideScene extends Scene {
  static config = {
    worldWidth: WORLD,
    worldHeight: WORLD,
    seed: 424242,
    spatial: {
      numberOfSpatialWorkers: 2,
      // E-295: `?rowsPerBlock=<n>` sets how many grid rows a spatial worker owns in a row (the engine's default: 2).
      ...(SCENE_QUERY.get('rowsPerBlock') ? { rowsPerBlock: Math.max(1, Number(SCENE_QUERY.get('rowsPerBlock')) | 0) } : {}),
      cellSize: 128,
      maxNeighbors: 128,
      maxEntitiesPerCell: 128,
      noLimitFPS: false,
    },
    logic: { noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    // N-693: a row for every entity. A fixed 8 000 drew 8 000 of the ~21 000 a 1920 x 1080 canvas sees at zoom 0.22
    // once the grid is wider than the view (from ~38 000 entities, the default 70 000 included).
    renderer: { backend: 'webgl', noLimitFPS: false, maxVisibleRenderables: N + 64 },
    lighting: { enabled: false },
  };

  static assets = { textures: { ball: '/demos/img/bola.png' } };

  static entities = [[StationarySpatialEntity, N]];

  create() {
    const startX = 300;
    const startY = 300;
    for (let i = 0; i < N; i++) {
      const col = i % COLS;
      const row = (i / COLS) | 0;
      StationarySpatialEntity.spawn({
        x: startX + col * SPACING,
        y: startY + row * SPACING,
        radius: 10,
        visualRange: 170,
      });
    }
    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(0.22);
  }
}

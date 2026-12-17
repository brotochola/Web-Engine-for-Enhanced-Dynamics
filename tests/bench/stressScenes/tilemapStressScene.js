/**
 * Tilemap queries: queriers on logic0 each ask `getTileId` 16 500 times a tick, at seeded places that walk the map
 * diagonally (the kernel alone is not enough). The map is not drawn: this is the queries' cost.
 *
 * `?queriers=N` (default 64): the queriers, so N x 16 500 queries a tick (1 056 000 by default).
 * `?mapTiles=N` (default 64): the map's side in tiles of 32 px. The map's size is what each query's tile costs to
 * reach: 64 x 64 tiles (16 KB) stay in the first cache, 4 096 x 4 096 (64 MB) do not. Without the knob the scene reads
 * today's file with today's querier; with it the page makes the map (the same tiles, any size) and the queriers wrap at
 * its size, read from the map (TilemapStressQuerierAnyMap), so every `mapTiles` runs the same code. At most 4 096.
 * `?backend=webgpu`: the same scene on WebGPU (E-400's captures of the cached tilemap).
 *
 * Primary: logic0_STEP_MS. Load: ENTITIES_PROCESSED (the queriers); the map's size has no counter.
 */
import { TilemapStressQuerier, TilemapStressQuerierAnyMap } from './tilemapStress/tilemapStressQuerier.js';

// Both queriers are exports of the scene module, so every worker binds both: a worker reads no page query, so its copy
// of this module picks TilemapStressQuerier even when the page spawns TilemapStressQuerierAnyMap (`?mapTiles=`), and
// the scene's own `static entities` would name only the one the worker picked.
export { TilemapStressQuerier, TilemapStressQuerierAnyMap };

const { Scene, Camera } = WEED;

const SEED = 0x711e;
const QUERY = (() => {
  try {
    return new URLSearchParams(globalThis.location?.search || '');
  } catch {
    return new URLSearchParams('');
  }
})();
/** A positive whole number from the query, or the fallback. */
function countParam(name, fallback) {
  const n = Math.floor(Number(QUERY.get(name)));
  return n > 0 ? n : fallback;
}

const BACKEND = QUERY.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const QUERIERS = countParam('queriers', 64);
/** The map's side in tiles; null without `?mapTiles=` (today's 64 x 64 file). */
export const MAP_TILES = QUERY.has('mapTiles') ? Math.min(countParam('mapTiles', 64), 4096) : null;

export const stressSceneConfig = {
  requested: MAP_TILES === null ? { queriers: QUERIERS } : { queriers: QUERIERS, mapTiles: MAP_TILES },
};

/**
 * A Tiled map of `side` x `side` tiles as a blob URL, with benchMap.json's tiles (gid 1 to 17 in turn, one layer named
 * ground). Made on the page only (a worker never sees `?mapTiles=`), once; the URL lives as long as the page, so the
 * scene can load again. The 17 gids repeat, so the layer's text is one period repeated: a 4 096-tile side is 16.7
 * million tiles, about 41 MB of JSON, made without a string per tile.
 */
function generatedMapUrl(side) {
  const tiles = side * side;
  let period = '';
  for (let g = 1; g <= 17; g++) period += `${g},`;
  const tail = period.split(',').slice(0, tiles % 17).join(',');
  let data = period.repeat(Math.floor(tiles / 17));
  data = tail.length > 0 ? data + tail : data.slice(0, -1);
  const json =
    `{"width":${side},"height":${side},"tilewidth":32,"tileheight":32,` +
    '"tilesets":[{"firstgid":1,"columns":8,"tilewidth":32,"tileheight":32}],' +
    `"layers":[{"type":"tilelayer","name":"ground","data":[${data}],"visible":true,"opacity":1}]}`;
  return URL.createObjectURL(new Blob([json], { type: 'application/json' }));
}

const MAP_JSON =
  MAP_TILES === null ? '/tests/bench/stressScenes/tilemapStress/benchMap.json' : generatedMapUrl(MAP_TILES);
const Querier = MAP_TILES === null ? TilemapStressQuerier : TilemapStressQuerierAnyMap;

/** Bench scene: seeded getTileId at a fixed rate. Kernel-only tilemap is not enough. */
export class TilemapStressScene extends Scene {
  // The world stays 2048 px at any map size: the queriers have no collider or sprite (the grid never holds them) and
  // the map is not drawn, so nothing reads the world past the camera's place.
  static config = {
    worldWidth: 2048,
    worldHeight: 2048,
    seed: SEED,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 32,
      noLimitFPS: false,
    },
    logic: { noLimitFPS: false, numberOfLogicWorkers: 1 },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
    },
    lighting: { enabled: false },
  };

  static assets = {
    tilemaps: {
      benchMap: {
        json: MAP_JSON,
        png: '/demos/img/tilemap/2.png',
      },
    },
  };

  static entities = [[Querier, QUERIERS]];

  create() {
    for (let i = 0; i < QUERIERS; i++) {
      // Eight to a row, 40 px apart; past 48 rows (384 queriers) the rows start again at the top, inside the world.
      Querier.spawn({
        x: 80 + (i % 8) * 40,
        y: 80 + (((i / 8) | 0) % 48) * 40,
        salt: i * 17,
      });
    }
    Camera.centerOn(1024, 1024);
    Camera.setZoom(0.4);
  }
}

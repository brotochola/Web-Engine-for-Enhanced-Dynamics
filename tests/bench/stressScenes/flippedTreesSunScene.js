import WEED from '/src/index.js';
import {
  ART_FLOOR_SCALE_Y,
  ART_HEIGHT_SCALE_Y,
  FARM_TREES,
  LIGHT3D_PITCH,
  farmSheet,
} from '../../../demos/predatorScene/light3d.js';

const { Scene, Camera, GameObject, SpriteRenderer, ShadowCaster, LAYER_KIND } = WEED;

/**
 * The light bench's trees (height and normal maps) under a moving sun, nothing else: no people, so a shadow that changes
 * from one frame to the next can only be the sun's map (or, with `?lamps=N`, the lamps' map). Predator ?light3d=1's
 * camera and lighting. Two rows (green trees on top, jacarandas below), the columns alternating facing right and
 * mirrored (scale x < 0), all of one size, so each mirrored tree stands beside an unmirrored twin.
 *
 * `?dayMinutes=` real minutes a whole day takes (default 1, Predator's), `?startHour=` (default 8), `?hour=` pins the
 * sun (no day cycle), `?lamps=N` street lamps between the rows, always lit (default 0), `?backend=webgpu`, `?zoom=`
 * (default 1).
 *
 * `?ways=1`: each column's trees cast a way of their own (the ShadowCaster values DX-ONEPATH item 4 sends by key), both
 * rows alike: column 0 the default card, 1 (mirrored) a frame of its own (the lamp post, scaled, with its own anchor),
 * 2 `orient: 'fixed'`, 3 (mirrored) opacity 0.45, 4 a base radius of 30 px, 5 (mirrored) no sun shadow on the top row
 * and no lamps' shadow on the bottom one. `?waysEvery=<s>` (with `?ways=1`): every s seconds the trees change, so the
 * values change while they are drawn (for films): every third step all of them go back to the default card, the other
 * steps each tree takes the next column's way. A revision without the knob draws the default.
 */
const WORLD_W = 2400;
const WORLD_H = 1600;
const COLUMNS = 6;
const COLUMN_STEP = 300;
const ROW_STEP = 420;
const TREE_SCALE = 1.25;

function query(key) {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get(key);
  } catch {
    return null;
  }
}

function queryNumber(key, fallback) {
  const raw = query(key);
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const PINNED_HOUR = query('hour') !== null && query('hour') !== '' ? queryNumber('hour', 12) : null;
const DAY_MINUTES = queryNumber('dayMinutes', 1);
const START_HOUR = PINNED_HOUR ?? queryNumber('startHour', 8);
const BACKEND = query('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const ZOOM = queryNumber('zoom', 1);
const LAMPS = Math.max(0, Math.floor(queryNumber('lamps', 0)));

export const stressSceneConfig = {
  requested: { dayMinutes: DAY_MINUTES, startHour: START_HOUR, pinnedHour: PINNED_HOUR, backend: BACKEND, zoom: ZOOM, lamps: LAMPS },
};

// Read where the trees spawn and tick (the logic worker): WEED.params carries the page's query there.
const WAYS = WEED.params?.get('ways') === '1';
const WAYS_EVERY_MS = Math.max(0, Number(WEED.params?.get('waysEvery') ?? 0) * 1000) || 0;
const WAY_COUNT = 6;
/** `?ways=1`: each tree's column and row, by entity. */
const treeWays = new Map();
let waysStart = NaN;
let waysStep = 0;

/** `?ways=1`: tree `i` back to the default card, then way `way` (the scene's comment lists them) on row `row`. */
function castWay(i, way, row) {
  ShadowCaster.setSprite(i, { orient: 'light' });
  ShadowCaster.setOpacity(i, 1);
  ShadowCaster.setBaseRadius(i, 0);
  if (way === 1) ShadowCaster.setSprite(i, { frame: 'tallLight', scaleX: 2.5, scaleY: 2.5, anchorX: 0.5, anchorY: 1 });
  else if (way === 2) ShadowCaster.setSprite(i, { orient: 'fixed' });
  else if (way === 3) ShadowCaster.setOpacity(i, 0.45);
  else if (way === 4) ShadowCaster.setBaseRadius(i, 30);
  else if (way === 5) (row === 0 ? ShadowCaster.sun : ShadowCaster.lamps).clear(i);
}

/** One tree: `{ x, y, mirrored, kind, column, row }`, kind 'arbol_verde' or 'arbol_jacaranda'. It never moves. */
export class SunTree extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  static onSpawned(i, spawnConfig) {
    SpriteRenderer.setSpritesheet(i, 'arboles');
    SpriteRenderer.setAnimation(i, spawnConfig.kind);
    SpriteRenderer.setScale(i, spawnConfig.mirrored ? -TREE_SCALE : TREE_SCALE, TREE_SCALE);
    SpriteRenderer.setAnchor(i, FARM_TREES.anchorX, FARM_TREES.anchorY);
    if (WAYS) {
      treeWays.set(i, { column: spawnConfig.column | 0, row: spawnConfig.row | 0 });
      castWay(i, (spawnConfig.column | 0) % WAY_COUNT, spawnConfig.row | 0);
    }
  }

  /** `?waysEvery=`: every so often each tree takes the next column's way, or (every third step) the default card. */
  static tickAll(list, count) {
    if (!WAYS || !(WAYS_EVERY_MS > 0) || count === 0) return;
    const now = performance.now();
    if (Number.isNaN(waysStart)) waysStart = now;
    const step = Math.floor((now - waysStart) / WAYS_EVERY_MS);
    if (step === waysStep) return;
    waysStep = step;
    const allDefault = step % 3 === 2;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const at = treeWays.get(i);
      if (at) castWay(i, allDefault ? 0 : (at.column + step) % WAY_COUNT, at.row);
    }
  }
}

/**
 * A street lamp as Predator's TallLight: its bulb 110 px up, a 1414 px light whose shadows stop at 400 px, lit all the
 * time (Predator's are lit at night only). Spawned with `?lamps=N`; with none the class still keeps the engine's
 * lighting on: it comes on only when some class has a LightEmitter (pixiWorker's lighting setup reads
 * componentData.LightEmitter), even for a scene lit by the sun alone.
 */
export class LampPost extends GameObject {
  static components = [SpriteRenderer, WEED.LightEmitter];

  static onSpawned(i) {
    const { LightEmitter } = WEED;
    SpriteRenderer.setSprite(i, 'tallLight');
    LightEmitter.color[i] = 0xffd9a0;
    LightEmitter.glowOffsetY[i] = -110;
    LightEmitter.elevation[i] = 110;
    LightEmitter.radius[i] = 1414;
    LightEmitter.active[i] = 1;
    LightEmitter.brightness[i] = 1;
    LightEmitter.shadowRange[i] = 400;
  }
}

export class FlippedTreesSunScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 0x7a3e5,
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 16, maxEntitiesPerCell: 64 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { subStepCount: 1, gravity: { x: 0, y: 0 } },
    particle: { maxParticles: 0, decals: false },
    renderer: { backend: BACKEND, ySort: true, pixelDepth: true, maxVisibleRenderables: 256 },
    assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 },
    layers: {
      ground: { kind: LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 },
    },
    camera: { pitch: LIGHT3D_PITCH, floorScaleY: ART_FLOOR_SCALE_Y, heightScaleY: ART_HEIGHT_SCALE_Y },
    lighting: {
      enabled: true,
      baseAmbient: 0.15,
      shadows: true,
      pixelArt: true,
      resolution: 0.5,
      shadowResolution: 0.5,
      selfShadow: true,
      sun: {
        enabled: true,
        intensity: 1,
        color: 0xffffff,
        shadowAlpha: 0.6,
        startHour: START_HOUR,
        dayCycle: { enabled: PINNED_HOUR === null, dayDurationMinutes: DAY_MINUTES },
      },
    },
  };

  static assets = {
    textures: { ground: '/demos/img/box_100_100.png', tallLight: '/demos/img/tallLight.png' },
    spritesheets: { arboles: farmSheet('arboles') },
  };

  static entities = [[SunTree, COLUMNS * 2], [LampPost, Math.max(1, LAMPS)]];

  create() {
    const left = WORLD_W / 2 - ((COLUMNS - 1) * COLUMN_STEP) / 2;
    const rows = ['arbol_verde', 'arbol_jacaranda'];
    for (let row = 0; row < rows.length; row++) {
      const y = WORLD_H / 2 - ROW_STEP / 2 + row * ROW_STEP + 120;
      for (let column = 0; column < COLUMNS; column++) {
        SunTree.spawn({ x: left + column * COLUMN_STEP, y, mirrored: column % 2 === 1, kind: rows[row], column, row });
      }
    }
    // ?lamps=N: on the line between the two rows, each between two columns of trees, from the left.
    for (let k = 0; k < LAMPS; k++) {
      LampPost.spawn({ x: left + (k % (COLUMNS - 1)) * COLUMN_STEP + COLUMN_STEP / 2, y: WORLD_H / 2 + 120 });
    }
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
    Camera.zoom = ZOOM;
  }
}

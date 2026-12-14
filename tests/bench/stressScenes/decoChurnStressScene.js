import { DecoChurnDriver } from './decorations/decoChurnDriver.js';

const { Scene, Camera, Decoration, GameObject, SpriteRenderer } = WEED;

const QUERY = WEED.params;
const SEED = 0xdec0c4;
const DRIVERS_MAX = 8;
/** `?churn=N`: spawns and despawns per driver tick (default 8); `?liveCap=N`: each driver's live decorations (default
 * 500, at most 2400: eight drivers under maxDecorations, so every driver reaches its cap and churns; at 2500 the pool
 * filled first and the drivers short of their cap never despawned). The despawn cost grows with both. */
const knob = (name, fallback, max) => {
  // WEED.params: the page's query on every thread (a worker's location has none, and the parents' pools must be the same
  // in the workers as on the page).
  const n = Number(QUERY.get(name));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
};
const SPAWN_PER_TICK = knob('churn', 8, 256);
const DESPAWN_PER_TICK = SPAWN_PER_TICK;
const LIVE_CAP = knob('liveCap', 500, 2400);
/** E-650: `?drivers=N` (1..8, default 8) churning drivers; `?planted=N` (at most 1 000 000) still decorations over a world
 * of Buenos Aires' size (18 540 x 8 550), 4 % of them swaying, seen at zoom 1: the list one change makes the particle
 * worker redo. `?planted=336000&drivers=1&churn=1` is one spawn and one despawn a tick among Buenos Aires' count. */
/**
 * DX-GPUDECO step 0: `?attached=K` (1 to 255; default 0, none) plants `?parents=N` parents (default 2 000, at most
 * 20 000): entities spread over the world, each holding K attached decorations (addDecoration), as a tree holds its
 * branches or a car its halos. See hangDecorations for their mix and driftParent for `?moves=`.
 */
const ATTACHED = knob('attached', 0, 255);
const PARENTS = ATTACHED > 0 ? knob('parents', 2000, 20000) : 0;
/**
 * DX-GPUDECO, the attached decorations' order (decorationRuns.js expandRuns): `?rows=R` (1 to 600) stands the parents
 * in R rows of a formation in the middle of the view (FORMATION_W x FORMATION_H), every parent of a row on one pixel
 * row, so they share one sort key and their decorations, at their mixed innerZ and sortOffsetY, interleave: the order's
 * worst case. With `?moves=N` the first N parents march down together (MARCH_STEP px a tick, back to the top at the
 * bottom), so the keys change every frame and the order is made again every frame. `?flat=1`: every decoration at one
 * innerZ and no sortOffsetY, the same formation with nothing to interleave (as the procedural tree's leaves).
 */
const ROWS = ATTACHED > 0 ? knob('rows', 0, 600) : 0;
const FLAT = QUERY.get('flat') === '1';
/** E-203: `?drivers=0` with `?planted=` (or `?attached=`): no churn at all, a still field. */
const DRIVERS = QUERY.get('drivers') === '0' && (Number(QUERY.get('planted')) > 0 || ATTACHED > 0)
  ? 0
  : knob('drivers', DRIVERS_MAX, DRIVERS_MAX);
const PLANTED = knob('planted', 0, 1000000);
const WORLD_W = PLANTED > 0 ? 18540 : 4000;
const WORLD_H = PLANTED > 0 ? 8550 : 3000;
/** E-650: `?tints=N`, `?alphas=N`, `?moves=N` (each at most 4096): that many random still decorations of `?planted=` get a new
 * tint, alpha or place each driver tick; `?victims=random`: a driver despawns a random one of its own, not the newest.
 * With `?attached=`, `?moves=N` also makes the first N parents drift (the rest stand still). */
const TINTS = knob('tints', 0, 4096);
const ALPHAS = knob('alphas', 0, 4096);
const MOVES = knob('moves', 0, 4096);
const RANDOM_VICTIMS = QUERY.get('victims') === 'random';
// `?rows=`: `?moves=` counts the marching parents up to every one (a formation marches whole).
const DRIFTING_PARENTS = Math.min(ROWS > 0 ? knob('moves', 0, 20000) : MOVES, PARENTS);
const STILL_PARENTS = PARENTS - DRIFTING_PARENTS;
/** A positive number from the query, or `fallback`. */
const floatKnob = (name, fallback) => {
  const n = Number(QUERY.get(name));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
/**
 * E-203's step 0, with `?planted=`: `?view=N` picks the zoom that puts about N of the planted in a 1920 x 1080 canvas
 * (the planted are spread evenly: zoom = sqrt(density x canvas / N)), and draws the decorations whole at that zoom (the
 * fade and the hiding moved under it); `?zoom=Z` sets it directly. `?pan=1`: the camera orbits 600 px around the
 * world's centre at that zoom, every frame, as a camera following a player. `?grass=1`: the planted are Predator's
 * tufts (g1..g8 at 0.8 to 1.2 of their size, every one swaying as a shear), not 4 % swaying balls.
 * `renderer.maxVisibleRenderables` grows with the view (2.5 x N, at least 8 000: the cull margin and the tufts' reach take more
 * than N rows; at 1.6 x the queue filled at N = 10 000).
 * With `?attached=`, the zoom is 1 by default too (at 0.22 the zoom hides every decoration, E-645, and the attached ones
 * would be measured hidden), and `?zoom=Z` draws them whole at Z; the queue also takes every parent and decoration.
 */
const VIEW = floatKnob('view', 0);
const ZOOM = PLANTED > 0 && VIEW > 0
  ? Math.sqrt(((PLANTED / (WORLD_W * WORLD_H)) * 1920 * 1080) / VIEW)
  : floatKnob('zoom', PLANTED > 0 || ATTACHED > 0 ? 1 : 0.22);
const ZOOM_SET = (PLANTED > 0 || ATTACHED > 0) && (VIEW > 0 || floatKnob('zoom', 0) > 0);
const PAN = QUERY.get('pan') === '1';
const GRASS = PLANTED > 0 && QUERY.get('grass') === '1';
/** E-203: `?sway=0`: the planted hold still (grass too), so two renderers' pictures compare byte for byte. */
const STILL = QUERY.get('sway') === '0';
/** E-203: `?backend=webgpu`: the renderer on WebGPU (WebGL otherwise), for the GPU recorders and the captures. */
const BACKEND = QUERY.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const GRASS_TEXTURES = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((k) => [`grass${k}`, `/demos/img/g${k}.png`]));
const TEXTURES = GRASS ? { ball: '/demos/img/bola.png', ...GRASS_TEXTURES } : { ball: '/demos/img/bola.png' };
const MAX_VISIBLE = Math.max(8000, Math.ceil((VIEW > 0 ? VIEW : 0) * 2.5)) + PARENTS * (ATTACHED + 1);

/** What the scene resolved from the new knobs, so the runner refuses a run whose query never reached it. */
export const stressSceneConfig = { requested: { attached: ATTACHED, parents: PARENTS, rows: ROWS, flat: FLAT } };

function churnConfig(numberOfLogicWorkers) {
  return {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    spatial: {
      numberOfSpatialWorkers: 1,
      cellSize: 128,
      maxNeighbors: 64,
      maxEntitiesPerCell: 96,
      noLimitFPS: false,
    },
    logic: {
      noLimitFPS: false,
      numberOfLogicWorkers,
      staggeredUpdates: false,
    },
    physics: {
      subStepCount: 1,
      noLimitFPS: false,
      gravity: { x: 0, y: 0 },
    },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: {
      maxDecorations: Math.max(20000, PLANTED + DRIVERS * LIVE_CAP) + PARENTS * ATTACHED,
      ...(ATTACHED > 0 ? { maxAttachedDecorationsPerEntity: ATTACHED } : {}),
    },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
      maxVisibleRenderables: MAX_VISIBLE,
      // `?attached=`: y-sorted, as Buenos Aires is, so innerZ and sortOffsetY order the decorations around their parent.
      ...(ATTACHED > 0 ? { ySort: true } : {}),
    },
    lighting: { enabled: false },
    ...(ZOOM_SET ? { preRender: { startFadingDecorationsAtZoom: Math.min(0.5, ZOOM * 0.5), hideDecorationsAtZoom: Math.min(0.25, ZOOM * 0.25) } } : {}),
  };
}

/** `?grass=1`: Predator's tufts (predatorScene's spawnGrass), one batch a texture, every one swaying as a shear. */
function plantGrass() {
  let a = SEED ^ 0x203;
  const rng = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let k = 0; k < 8; k++) {
    const count = Math.floor(PLANTED / 8) + (k < PLANTED % 8 ? 1 : 0);
    const x = new Float32Array(count);
    const y = new Float32Array(count);
    const scale = new Float32Array(count);
    const alpha = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      x[i] = rng() * WORLD_W;
      y[i] = rng() * WORLD_H;
      scale[i] = 0.8 + rng() * 0.4;
      alpha[i] = 0.7 + rng() * 0.3;
    }
    Decoration.spawnMany({ count, x, y, scaleX: scale, scaleY: scale, alpha, texture: `grass${k + 1}`, anchorX: 0.5, anchorY: 1,
      sway: !STILL, swaySkew: true, swayAmplitude: 0.05 + (k / 7) * 0.03, swayFrequency: 1 + (k / 7) * 2 });
  }
}

/** The still decorations of `?planted=`: 96 % still, 4 % swaying, over the whole world. */
function plantStill() {
  if (GRASS) {
    plantGrass();
    return;
  }
  const swaying = Math.round(PLANTED * 0.04);
  const common = { x: { min: 0, max: WORLD_W }, y: { min: 0, max: WORLD_H }, texture: 'ball', scaleX: 0.2, scaleY: 0.2,
    alpha: 0.9, anchorX: 0.5, anchorY: 1 };
  Decoration.spawnMany({ ...common, count: PLANTED - swaying, sway: false });
  Decoration.spawnMany({ ...common, count: swaying, sway: !STILL, swayAmplitude: 0.05 });
}

// ---- `?attached=K`: parents holding attached decorations ----

/** A parent is a dark ball drawn at scale 1 and unflipped, so its scale reaching its decorations (DX-GPUDECO) changes
 * nothing in the picture: the scene draws the same on today's engine and on the new one. */
const PARENT_TINT = 0x5a3d22;
/** Px between a parent and the world's edge, where a drifting parent turns back. */
const PARENT_MARGIN = 40;
const ATTACHED_TINTS = [0x6fbf4a, 0x4e9a35, 0x9ad66b, 0xffd27a];
/** innerZ around the parent's sprite: behind it (-1), level with it (0, drawn after it), in front of it (2). */
const INNER_Z_CYCLE = [-1, 0, 2];
/** World px added to the y a decoration sorts at, from its parent's sort line (25: a branch sorting at its trunk's foot). */
const SORT_OFFSET_CYCLE = [0, 12, -8, 25];
/** `?flat=1`: the one innerZ every decoration takes (in front of its parent). */
const FLAT_INNER_Z = 1;
/** `?rows=`: the formation's box, centred on the view, inside a 1280 x 720 canvas at zoom 1. */
const FORMATION_W = 1120;
const FORMATION_H = 600;
/** `?rows=` with `?moves=`: px a marching parent goes down a tick, the same for all (not scaled by the tick's time), so a
 * row stays on one pixel row: one key. */
const MARCH_STEP = 1.5;

/** A number in [0, 1) from an integer: the same on every logic worker, so a drifting parent needs no state of its own. */
function hash01(n) {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Hang ATTACHED decorations on a parent, in a ring above its foot, mixing what the attached path must handle: half of
 * them sway (one in four of those as a shear, as grass does), three in four turn with their parent and the fourth stays
 * upright (inheritParentRotation off, a halo), innerZ cycles -1, 0, 2, sortOffsetY 0, 12, -8, 25, two in five have a
 * base turn of their own and one in seven a draw offset (world px, never turned with the parent). In onSpawned, on a
 * logic worker; addDecoration puts each in the parent's attachment row, so they despawn with it.
 */
function hangDecorations(parent) {
  const ringTurn = hash01(parent.index) * Math.PI * 2;
  for (let k = 0; k < ATTACHED; k++) {
    const angle = ringTurn + (k / ATTACHED) * Math.PI * 2;
    const radius = 14 + 8 * (k % 3);
    const size = 0.9 + 0.15 * (k % 4);
    // `?sway=0` holds them still too, for captures that compare two renderers.
    const sways = k % 2 === 0 && !STILL;
    const look = {
      tint: ATTACHED_TINTS[k % ATTACHED_TINTS.length],
      alpha: 0.9,
      anchorX: 0.5,
      anchorY: 1,
      sortOffsetY: FLAT ? 0 : SORT_OFFSET_CYCLE[k % SORT_OFFSET_CYCLE.length],
      inheritParentRotation: k % 4 !== 3,
      rotation: k % 5 === 1 ? 0.4 : k % 5 === 3 ? -0.3 : 0,
      sway: sways,
      swaySkew: sways && k % 8 === 6,
      swayAmplitude: 0.03 + 0.01 * (k % 3),
      swayFrequency: 0.6 + 0.2 * (k % 4),
    };
    if (k % 7 === 6) {
      look.offsetX = 2;
      look.offsetY = -4;
    }
    const localX = Math.cos(angle) * radius;
    const localY = Math.sin(angle) * radius * 0.6 - 12;
    const innerZ = FLAT ? FLAT_INNER_Z : INNER_Z_CYCLE[k % INNER_Z_CYCLE.length];
    parent.addDecoration('ball', localX, localY, size, size, innerZ, look);
  }
}

/** A parent's sprite and decorations, at the turn its spawn gave it. */
function setUpParent(parent, config) {
  parent.setSprite('ball');
  parent.setScale(1, 1);
  parent.setTint(PARENT_TINT);
  parent.rotation = config.rotation || 0;
  hangDecorations(parent);
}

/**
 * One frame of a drifting parent: it moves along its heading, which is its rotation (so the decorations that inherit
 * it turn as it goes), at a speed (0.4 to 1.6 px a frame) and a turn (up to 0.01 rad a frame, either way) drawn from its
 * index, and turns back at the world's edges. Everything it needs is in its Transform, so whichever logic worker ticks
 * it reads the same.
 */
function driftParent(parent, dtRatio) {
  const index = parent.index;
  const step = (0.4 + 1.2 * hash01(index)) * dtRatio;
  let heading = parent.rotation + (hash01(index + 0x51ed) - 0.5) * 0.02 * dtRatio;
  let x = parent.x + Math.cos(heading) * step;
  let y = parent.y + Math.sin(heading) * step;
  if (x < PARENT_MARGIN || x > WORLD_W - PARENT_MARGIN) {
    heading = Math.PI - heading;
    x = Math.min(WORLD_W - PARENT_MARGIN, Math.max(PARENT_MARGIN, x));
  }
  if (y < PARENT_MARGIN || y > WORLD_H - PARENT_MARGIN) {
    heading = -heading;
    y = Math.min(WORLD_H - PARENT_MARGIN, Math.max(PARENT_MARGIN, y));
  }
  parent.rotation = heading;
  parent.x = x;
  parent.y = y;
}

/**
 * `?rows=`: one tick of a marching parent: MARCH_STEP px down, and back to the formation's top past its bottom. Every
 * parent of a row has the same y and does the same, so the row keeps one key, a new one every frame.
 */
function marchParent(parent) {
  const top = WORLD_H * 0.5 - FORMATION_H * 0.5;
  let y = parent.y + MARCH_STEP;
  if (y >= top + FORMATION_H) y -= FORMATION_H;
  parent.y = y;
}

/** `?attached=`: a parent that stands still (a tree). No tick: it costs its decorations and nothing else a frame. */
class StillParent extends GameObject {
  static components = [SpriteRenderer];

  onSpawned(config = {}) {
    setUpParent(this, config);
  }
}

/** `?attached=` with `?moves=`: a parent that drifts (a car), so its decorations move and turn every frame. */
class DriftingParent extends GameObject {
  static components = [SpriteRenderer];

  onSpawned(config = {}) {
    setUpParent(this, config);
  }

  tick(dtRatio) {
    if (ROWS > 0) marchParent(this);
    else driftParent(this, dtRatio);
  }
}

/** The pools: none without `?attached=`. */
const PARENT_POOLS = [
  ...(STILL_PARENTS > 0 ? [[StillParent, STILL_PARENTS]] : []),
  ...(DRIFTING_PARENTS > 0 ? [[DriftingParent, DRIFTING_PARENTS]] : []),
];

/** The parents, spread over the world from one seeded draw (the same places whatever `?moves=` says): the first
 * DRIFTING_PARENTS drift. */
function plantParents() {
  let a = SEED ^ 0x9de;
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const perRow = ROWS > 0 ? Math.ceil(PARENTS / ROWS) : 0;
  for (let p = 0; p < PARENTS; p++) {
    const config = {
      x: PARENT_MARGIN + random() * (WORLD_W - 2 * PARENT_MARGIN),
      y: PARENT_MARGIN + random() * (WORLD_H - 2 * PARENT_MARGIN),
      rotation: random() * Math.PI * 2,
    };
    if (ROWS > 0) {
      // `?rows=`: parent p in row p % ROWS, the rows evenly down the formation, each on a whole pixel (one key).
      const row = p % ROWS;
      const column = Math.floor(p / ROWS);
      config.x = WORLD_W * 0.5 - FORMATION_W * 0.5 + ((column + 0.5) / perRow) * FORMATION_W;
      config.y = Math.round(WORLD_H * 0.5 - FORMATION_H * 0.5 + ((row + 0.5) / ROWS) * FORMATION_H);
      config.rotation = 0;
    }
    if (p < DRIFTING_PARENTS) DriftingParent.spawn(config);
    else StillParent.spawn(config);
  }
}

function plantChurnDrivers(scene) {
  // The planted first: the drivers' `?moves=` and `?tints=` take pool indices 0 to PLANTED - 1 as theirs.
  if (PLANTED > 0) plantStill();
  if (PARENTS > 0) plantParents();
  for (let s = 0; s < DRIVERS; s++) {
    DecoChurnDriver.spawn({
      seed: SEED + s * 41,
      spawnPerTick: SPAWN_PER_TICK,
      despawnPerTick: DESPAWN_PER_TICK,
      liveCap: LIVE_CAP,
      planted: PLANTED,
      worldW: WORLD_W,
      worldH: WORLD_H,
      tints: TINTS,
      alphas: ALPHAS,
      moves: MOVES,
      randomVictims: RANDOM_VICTIMS,
    });
  }
  Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
  Camera.setZoom(ZOOM);
  scene._orbT = 0;
}

/** `?pan=1`: one frame of the orbit (the scene's update, on the main thread), a turn every 140 frames. */
function panCamera(scene) {
  if (!PAN) return;
  const t = (scene._orbT += 0.045);
  Camera.centerOn(WORLD_W * 0.5 + Math.cos(t) * 600, WORLD_H * 0.5 + Math.sin(t * 1.37) * 600);
}

export class DecoChurnStressScene1W extends Scene {
  static config = churnConfig(1);
  static assets = { textures: TEXTURES };
  static entities = [[DecoChurnDriver, DRIVERS_MAX], ...PARENT_POOLS];
  create() {
    plantChurnDrivers(this);
  }

  update() {
    panCamera(this);
  }
}

export class DecoChurnStressScene3W extends Scene {
  static config = churnConfig(3);
  static assets = { textures: TEXTURES };
  static entities = [[DecoChurnDriver, DRIVERS_MAX], ...PARENT_POOLS];
  create() {
    plantChurnDrivers(this);
  }

  update() {
    panCamera(this);
  }
}

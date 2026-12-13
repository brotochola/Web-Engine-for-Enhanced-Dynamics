import WEED from '/src/index.js';
import { DecoChurnDriver } from './decorations/decoChurnDriver.js';

const { Scene, Camera, Decoration } = WEED;

const SEED = 0xdec0c4;
const DRIVERS_MAX = 8;
/** `?churn=N`: spawns and despawns per driver tick (default 8); `?liveCap=N`: each driver's live decorations (default
 * 500, at most 2400: eight drivers under maxDecorations, so every driver reaches its cap and churns; at 2500 the pool
 * filled first and the drivers short of their cap never despawned). The despawn cost grows with both. */
const knob = (name, fallback, max) => {
  // The page's query (WEED has no params object: these knobs read nothing before E-650's scene).
  const n = Number(new URLSearchParams(globalThis.location?.search || '').get(name));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
};
const SPAWN_PER_TICK = knob('churn', 8, 256);
const DESPAWN_PER_TICK = SPAWN_PER_TICK;
const LIVE_CAP = knob('liveCap', 500, 2400);
/** E-650: `?drivers=N` (1..8, default 8) churning drivers; `?planted=N` (at most 1 000 000) still decorations over a world
 * of Buenos Aires' size (18 540 x 8 550), 4 % of them swaying, seen at zoom 1: the list one change makes the particle
 * worker redo. `?planted=336000&drivers=1&churn=1` is one spawn and one despawn a tick among Buenos Aires' count. */
const QUERY = new URLSearchParams(globalThis.location?.search || '');
/** E-203: `?drivers=0` with `?planted=`: no churn at all, a still field. */
const DRIVERS = QUERY.get('drivers') === '0' && Number(QUERY.get('planted')) > 0 ? 0 : knob('drivers', DRIVERS_MAX, DRIVERS_MAX);
const PLANTED = knob('planted', 0, 1000000);
const WORLD_W = PLANTED > 0 ? 18540 : 4000;
const WORLD_H = PLANTED > 0 ? 8550 : 3000;
/** E-650: `?tints=N`, `?alphas=N`, `?moves=N` (each at most 4096): that many random still decorations of `?planted=` get a new
 * tint, alpha or place each driver tick; `?victims=random`: a driver despawns a random one of its own, not the newest. */
const TINTS = knob('tints', 0, 4096);
const ALPHAS = knob('alphas', 0, 4096);
const MOVES = knob('moves', 0, 4096);
const RANDOM_VICTIMS = QUERY.get('victims') === 'random';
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
 */
const VIEW = floatKnob('view', 0);
const ZOOM = PLANTED > 0 && VIEW > 0
  ? Math.sqrt(((PLANTED / (WORLD_W * WORLD_H)) * 1920 * 1080) / VIEW)
  : floatKnob('zoom', PLANTED > 0 ? 1 : 0.22);
const ZOOM_SET = PLANTED > 0 && (VIEW > 0 || floatKnob('zoom', 0) > 0);
const PAN = QUERY.get('pan') === '1';
const GRASS = PLANTED > 0 && QUERY.get('grass') === '1';
/** E-203: `?sway=0`: the planted hold still (grass too), so two renderers' pictures compare byte for byte. */
const STILL = QUERY.get('sway') === '0';
/** E-203: `?backend=webgpu`: the renderer on WebGPU (WebGL otherwise), for the GPU recorders and the captures. */
const BACKEND = QUERY.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
const GRASS_TEXTURES = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((k) => [`grass${k}`, `/demos/img/g${k}.png`]));
const TEXTURES = GRASS ? { ball: '/demos/img/bola.png', ...GRASS_TEXTURES } : { ball: '/demos/img/bola.png' };
const MAX_VISIBLE = Math.max(8000, Math.ceil((VIEW > 0 ? VIEW : 0) * 2.5));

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
    particle: { maxParticles: 0, decals: false },
    decoration: { maxDecorations: Math.max(20000, PLANTED + DRIVERS * LIVE_CAP) },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
      maxVisibleRenderables: MAX_VISIBLE,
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

function plantChurnDrivers(scene) {
  if (PLANTED > 0) plantStill();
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
  static entities = [[DecoChurnDriver, DRIVERS_MAX]];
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
  static entities = [[DecoChurnDriver, DRIVERS_MAX]];
  create() {
    plantChurnDrivers(this);
  }

  update() {
    panCamera(this);
  }
}

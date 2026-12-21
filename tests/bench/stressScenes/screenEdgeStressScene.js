/**
 * WS-5's owner scene: onScreenEnter / onScreenExit at scale. N listeners (CameraInOutListener, the static form of both
 * hooks, which only count) spread over a world several views large while the camera travels a closed loop
 * (bunnyMarkRoamStressScene's), so every frame a few of them cross the view's edge and logic's screen pass
 * (logicWorker.js _runScreenTypes) looks at all of them to find those few. A share of the listeners drifts (a tickAll
 * type, bunnyMark's speeds), the rest stand: the screen pass visits both (neither has tick()).
 *
 * Knobs (the page's query):
 *   ?n=<count>         the listeners, the load knob; default 200 000.
 *   ?view=<share>      the share of the world the view covers at zoom 1 on a 1920 x 1080 canvas, default 0.1: the world
 *                      is 1920 / sqrt(view) x 1080 / sqrt(view) px.
 *   ?panSpeed=<px/s>   the camera's speed along its loop, default 1920 (one view width a second); 0 holds it on the
 *                      world's centre.
 *   ?moving=<share>    the share of the listeners that drift, default 0.1.
 *   ?zoomWave=<amp>    the camera's zoom breathes between 1 - amp and 1 + amp once a lap, default 0 (a still zoom).
 *   ?backend=webgl|webgpu  default webgl.
 *
 * The camera's place is a function of the logic clock alone (`accumulatedTime`): two runs see the same view at the same
 * time. Primary: logic's STEP_MS (the screen pass runs there). The hooks' counts are the scene's own (module counters in
 * the logic worker), not a stat.
 *
 *   MSYS_NO_PATHCONV=1 node tests/bench/runIntegratedWorkerBenchmark.mjs --src \
 *     --scene /tests/bench/stressScenes/screenEdgeStressScene.js --scene-export ScreenEdgeStressScene \
 *     --query n=200000 --warmup-ms 3000 --duration-ms 5000
 */
const { Scene, Camera, GameObject, SpriteRenderer, Transform, CameraInOutListener, Component } = WEED;

/** A number from the page's query (WEED.params: the same on every thread), or `fallback` when absent or not valid. */
function numberParam(name, fallback, isValid) {
  const raw = WEED.params?.get(name);
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  return isValid(n) ? n : fallback;
}

/** The view the world is sized against: a 1920 x 1080 canvas at zoom 1. */
const VIEW_W = 1920;
const VIEW_H = 1080;
/** The engine's ceiling with 32-bit ids (1 048 575 entities), less the camera's driver. */
const MOST_LISTENERS = 1048574;

export const LISTENER_COUNT = numberParam('n', 200000, (n) => Number.isInteger(n) && n >= 1 && n <= MOST_LISTENERS);
export const VIEW_SHARE = numberParam('view', 0.1, (n) => Number.isFinite(n) && n > 0 && n <= 1);
export const PAN_SPEED = numberParam('panSpeed', VIEW_W, (n) => Number.isFinite(n) && n >= 0);
export const MOVING_SHARE = numberParam('moving', 0.1, (n) => Number.isFinite(n) && n >= 0 && n <= 1);
export const ZOOM_WAVE = numberParam('zoomWave', 0, (n) => Number.isFinite(n) && n >= 0 && n < 1);
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

/** The listeners that drift, and the ones that stand. */
export const MOVING_COUNT = Math.round(LISTENER_COUNT * MOVING_SHARE);
export const STANDING_COUNT = LISTENER_COUNT - MOVING_COUNT;

/** The world: the view's aspect, its area the view's over the share. */
export const WORLD_W = Math.round(VIEW_W / Math.sqrt(VIEW_SHARE));
export const WORLD_H = Math.round(VIEW_H / Math.sqrt(VIEW_SHARE));

export const stressSceneConfig = {
  requested: {
    n: LISTENER_COUNT, view: VIEW_SHARE, panSpeed: PAN_SPEED, moving: MOVING_SHARE, zoomWave: ZOOM_WAVE, backend: BACKEND,
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// The listeners. Their hooks are the static form (no instance is made): each counts, in the logic worker that tells it.
// ---------------------------------------------------------------------------------------------------------------------

/** The hooks heard on this thread: [entered, exited]. */
export const HEARD = new Float64Array(2);

/** A drifter's speed, px a frame on each axis. */
class Drift extends Component {
  static ARRAY_SCHEMA = { vx: Float32Array, vy: Float32Array };
}

/** Half a bunny, the margin a drifter bounces at. */
const HALF = 8;

/** Drifts at bunnyMark's speeds (up to half a px a frame on each axis) and bounces inside the world. */
class Drifter extends GameObject {
  static components = [SpriteRenderer, CameraInOutListener, Drift];

  onSpawned(spawnConfig = {}) {
    const rng = globalThis.rng;
    this.setSprite('bunny');
    this.setAnchor(0.5, 0.5);
    this.x = spawnConfig.x ?? 0;
    this.y = spawnConfig.y ?? 0;
    this.drift.vx = rng() - 0.5;
    this.drift.vy = rng() - 0.5;
  }

  static onScreenEnter() {
    HEARD[0]++;
  }

  static onScreenExit() {
    HEARD[1]++;
  }

  static tickAll(list, count, dtRatio) {
    const xs = Transform.x;
    const ys = Transform.y;
    const vxs = Drift.vx;
    const vys = Drift.vy;
    const right = WORLD_W - HALF;
    const bottom = WORLD_H - HALF;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      let vx = vxs[i];
      let vy = vys[i];
      let x = xs[i] + vx * dtRatio;
      let y = ys[i] + vy * dtRatio;
      if (x < HALF || x > right) {
        x = x < HALF ? HALF : right;
        vx = -vx;
      }
      if (y < HALF || y > bottom) {
        y = y < HALF ? HALF : bottom;
        vy = -vy;
      }
      Transform.setPosition(i, x, y);
      vxs[i] = vx;
      vys[i] = vy;
    }
  }
}

/** Stands where it spawned (no tickAll): only the screen pass visits it. */
class Standing extends GameObject {
  static components = [SpriteRenderer, CameraInOutListener];

  onSpawned(spawnConfig = {}) {
    this.setSprite('bunny');
    this.setAnchor(0.5, 0.5);
    this.x = spawnConfig.x ?? 0;
    this.y = spawnConfig.y ?? 0;
  }

  static onScreenEnter() {
    HEARD[0]++;
  }

  static onScreenExit() {
    HEARD[1]++;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The camera's loop: an ellipse through the view centres that keep the view inside the world, travelled at PAN_SPEED.
// ---------------------------------------------------------------------------------------------------------------------

const WORLD_CX = WORLD_W / 2;
const WORLD_CY = WORLD_H / 2;
/** The ellipse's half axes: the box the view's centre may roam in with the whole view inside the world. */
const ROAM_HALF_W = Math.max(0, (WORLD_W - VIEW_W) / 2);
const ROAM_HALF_H = Math.max(0, (WORLD_H - VIEW_H) / 2);
/** One lap's length, px (Ramanujan's), 0 when the view covers the world (?view=1): the camera stays on the centre. */
export const LAP_LENGTH = Math.PI * (3 * (ROAM_HALF_W + ROAM_HALF_H)
  - Math.sqrt((3 * ROAM_HALF_W + ROAM_HALF_H) * (ROAM_HALF_W + 3 * ROAM_HALF_H)));

/** Moves the camera along the loop from the logic worker, every tick (the camera's only writer once the scene runs). */
class CameraDriver extends GameObject {
  static components = [];

  tick(dtRatio, deltaTime, accumulatedTime) {
    if (!(LAP_LENGTH > 0)) return;
    const angle = ((PAN_SPEED * accumulatedTime) / 1000 / LAP_LENGTH) * 2 * Math.PI;
    if (ZOOM_WAVE > 0) Camera.setZoom(1 + ZOOM_WAVE * Math.sin(angle));
    Camera.centerOn(WORLD_CX + ROAM_HALF_W * Math.cos(angle), WORLD_CY + ROAM_HALF_H * Math.sin(angle));
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export class ScreenEdgeStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    entityIdWidth: 32,
    seed: 5,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 1024, maxNeighbors: 0, noLimitFPS: false },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
      ySort: false,
      // Room for what the view holds with its cull margin and the zoom's wave, not for the world.
      maxVisibleRenderables: Math.min(LISTENER_COUNT, Math.ceil((LISTENER_COUNT * VIEW_SHARE * 3) / (1 - ZOOM_WAVE) ** 2) + 1024),
    },
    lighting: { enabled: false },
  };

  static assets = { textures: { bunny: '/demos/img/bunny.png' } };

  static entities = [
    ...(MOVING_COUNT > 0 ? [[Drifter, MOVING_COUNT]] : []),
    ...(STANDING_COUNT > 0 ? [[Standing, STANDING_COUNT]] : []),
    ...(PAN_SPEED > 0 ? [[CameraDriver, 1]] : []),
  ];

  create() {
    const rng = globalThis.rng;
    // An xy-only config rides the spawn ring (bunnyMark's way).
    for (let i = 0; i < MOVING_COUNT; i++) Drifter.spawn({ x: WORLD_W * rng(), y: WORLD_H * rng() });
    for (let i = 0; i < STANDING_COUNT; i++) Standing.spawn({ x: WORLD_W * rng(), y: WORLD_H * rng() });
    Camera.setZoom(1);
    Camera.centerOn(WORLD_CX + ROAM_HALF_W, WORLD_CY);
    if (PAN_SPEED > 0) CameraDriver.spawn();
  }
}

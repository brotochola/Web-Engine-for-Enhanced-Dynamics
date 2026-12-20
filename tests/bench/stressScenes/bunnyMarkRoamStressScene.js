/**
 * BunnyMark, roaming (BACKLOG_END_PLAN.md 1.0, item 1: the owner's ask). bunnyMark's bunnies spread over a world several
 * views large while the camera travels a closed loop, so the set of bunnies in view and their draw order change every
 * frame, as in a game. bunnyMark itself shows a world that is the window: every bunny is in view and pre-render skips the
 * cull. Here pre-render culls every bunny each frame to keep the share in view, and with ySort the painter orders a set
 * that never stays the same.
 *
 * Knobs (the page's query):
 *   ?bunnies=<n>       the bunnies, the load knob; default 100 000 (bunnyMarkStressScene's `?bunnies=` default). They are
 *                      spread evenly over the world and bounce inside it at bunnyMark's speeds.
 *   ?view=<share>      the share of the world the view covers at zoom 1 on a 1920 x 1080 canvas, default 0.25, as
 *                      bigWorldCullStressScene's `view`: the world is 1920 / sqrt(view) x 1080 / sqrt(view) px
 *                      (3840 x 2160 at 0.25).
 *   ?panSpeed=<px/s>   the camera's speed along its loop, default 1920 (one view width a second); 0 holds the camera on
 *                      the world's centre.
 *   ?ySort=0|1         the bunnies sorted by y (renderer.ySort), default 1.
 *   ?still=<share>     E-692: the share of the bunnies that never move (a class with no tickAll, spawned after the
 *                      moving ones), default 0. Logic's capture copies the poses it was told moved: a world mostly
 *                      still costs it what moves, where before it copied every live one.
 *   ?backend=webgl|webgpu  default webgl.
 *
 * The camera's loop is a rounded rectangle through the view centres that keep the view inside the world (the view touches
 * each edge of the world once a lap), a function of the logic clock alone (`accumulatedTime`): two runs see the same view
 * at the same time. A lap is about 2.9 s at the defaults.
 *
 * Primary: renderer (Pixi) and preRender STEP_MS. Load key: preRender's VISIBLE_ENTITIES, the bunnies in view (about
 * bunnies x view x 1.44 with the default cull margin, preRender.cullingRatio 0.1 a side; RENDER_QUEUE_SIZE follows it).
 *
 *   MSYS_NO_PATHCONV=1 node tests/bench/runIntegratedWorkerBenchmark.mjs --src \
 *     --scene /tests/bench/stressScenes/bunnyMarkRoamStressScene.js --scene-export BunnyMarkRoamStressScene \
 *     --query bunnies=100000 --warmup-ms 3000 --duration-ms 5000
 */
import { BunnyMotion } from '/demos/bunnyMarkScene/components/bunnyMotion.js';

const { Scene, Camera, GameObject, SpriteRenderer, Transform } = WEED;

/** A number from the page's query (WEED.params: the same on every thread), or `fallback` when absent or not valid. */
function numberParam(name, fallback, isValid) {
  const raw = WEED.params?.get(name);
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  return isValid(n) ? n : fallback;
}

/** The view the world is sized against: bigWorldCullStressScene's, a 1920 x 1080 canvas at zoom 1. */
const VIEW_W = 1920;
const VIEW_H = 1080;
/** The engine's ceiling with 32-bit ids (1 048 575 entities), less the camera's driver. */
const MOST_BUNNIES = 1048574;

export const BUNNY_COUNT = numberParam('bunnies', 100000, (n) => Number.isInteger(n) && n >= 1 && n <= MOST_BUNNIES);
export const VIEW_SHARE = numberParam('view', 0.25, (n) => Number.isFinite(n) && n > 0 && n <= 1);
export const PAN_SPEED = numberParam('panSpeed', VIEW_W, (n) => Number.isFinite(n) && n >= 0);
export const Y_SORT = numberParam('ySort', 1, (n) => n === 0 || n === 1) === 1;
export const STILL_SHARE = numberParam('still', 0, (n) => Number.isFinite(n) && n >= 0 && n <= 1);
/** The bunnies that never move, and the ones that roam. */
export const STILL_COUNT = Math.round(BUNNY_COUNT * STILL_SHARE);
export const MOVING_COUNT = BUNNY_COUNT - STILL_COUNT;
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

/** The world: the view's aspect, its area the view's over the share. */
export const WORLD_W = Math.round(VIEW_W / Math.sqrt(VIEW_SHARE));
export const WORLD_H = Math.round(VIEW_H / Math.sqrt(VIEW_SHARE));

export const stressSceneConfig = {
  requested: {
    bunnies: BUNNY_COUNT, view: VIEW_SHARE, panSpeed: PAN_SPEED, ySort: Y_SORT ? 1 : 0, backend: BACKEND,
    still: STILL_SHARE,
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// The bunnies: bunnyMark's Bunny (demos/bunnyMarkScene/gameObjects/bunny.js), bouncing off the world's edges instead of
// the window's. The bounds are module constants because blob workers cannot import the bounce helper from /src/.
// ---------------------------------------------------------------------------------------------------------------------

/** Half a bunny, the margin it bounces at (bunnyMark's). */
const BUNNY_HALF = 8;
const BUNNY_LEFT = BUNNY_HALF;
const BUNNY_RIGHT = WORLD_W - BUNNY_HALF;
const BUNNY_TOP = BUNNY_HALF;
const BUNNY_BOTTOM = WORLD_H - BUNNY_HALF;

class RoamBunny extends GameObject {
  static components = [SpriteRenderer, BunnyMotion];
  static reportMarkActive = true;

  onSpawned(spawnConfig = {}) {
    const rng = globalThis.rng;
    this.setSprite('bunny');
    this.setAnchor(0.5, 0.5);
    this.setScale(1);
    this.setTint((rng() * 0xffffff) | 0);
    this.x = spawnConfig.x ?? 0;
    this.y = spawnConfig.y ?? 0;
    // bunnyMark's speeds: up to half a px a frame on each axis.
    this.bunnyMotion.vx = rng() * 1 - 0.5;
    this.bunnyMotion.vy = rng() * 1 - 0.5;
  }

  static tickAll(list, count, dtRatio) {
    const xs = Transform.x;
    const ys = Transform.y;
    const vxs = BunnyMotion.vx;
    const vys = BunnyMotion.vy;
    const n = count | 0;
    const left = BUNNY_LEFT;
    const right = BUNNY_RIGHT;
    const top = BUNNY_TOP;
    const bottom = BUNNY_BOTTOM;
    for (let k = 0; k < n; k++) {
      const i = list[k];
      let vx = vxs[i];
      let vy = vys[i];
      let x = xs[i] + vx * dtRatio;
      let y = ys[i] + vy * dtRatio;
      if (x < left) {
        x = left;
        vx = -vx;
      } else if (x > right) {
        x = right;
        vx = -vx;
      }
      if (y < top) {
        y = top;
        vy = -vy;
      } else if (y > bottom) {
        y = bottom;
        vy = -vy;
      }
      Transform.setPosition(i, x, y);
      vxs[i] = vx;
      vys[i] = vy;
    }
  }
}

/** ?still=: a bunny that stays where it spawned (no motion, no tickAll), drawn like the roaming ones. */
class StillBunny extends GameObject {
  static components = [SpriteRenderer];

  onSpawned(spawnConfig = {}) {
    const rng = globalThis.rng;
    this.setSprite('bunny');
    this.setAnchor(0.5, 0.5);
    this.setScale(1);
    this.setTint((rng() * 0xffffff) | 0);
    this.x = spawnConfig.x ?? 0;
    this.y = spawnConfig.y ?? 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The camera's loop: a rounded rectangle, travelled clockwise from the left end of its top straight.
// ---------------------------------------------------------------------------------------------------------------------

const WORLD_CX = WORLD_W / 2;
const WORLD_CY = WORLD_H / 2;
/** Half the box the view's centre may roam in with the whole view inside the world. */
const ROAM_HALF_W = Math.max(0, (WORLD_W - VIEW_W) / 2);
const ROAM_HALF_H = Math.max(0, (WORLD_H - VIEW_H) / 2);
/** The corners' radius: half the box's shorter half side, so the straights stay as long as the corners. */
const CORNER_RADIUS = 0.5 * Math.min(ROAM_HALF_W, ROAM_HALF_H);
const STRAIGHT_X = 2 * (ROAM_HALF_W - CORNER_RADIUS); // the top and bottom straights
const STRAIGHT_Y = 2 * (ROAM_HALF_H - CORNER_RADIUS); // the right and left straights
const CORNER_ARC = 0.5 * Math.PI * CORNER_RADIUS;
/** One lap, px. 0 when the view covers the whole world (?view=1): the camera stays on the centre. */
export const LOOP_LENGTH = 2 * STRAIGHT_X + 2 * STRAIGHT_Y + 4 * CORNER_ARC;
const HALF_PI = 0.5 * Math.PI;

/** The loop's point `distance` px from its start (any distance from 0 up: it wraps), into out[0], out[1]. */
function loopPoint(distance, out) {
  if (!(LOOP_LENGTH > 0)) {
    out[0] = WORLD_CX;
    out[1] = WORLD_CY;
    return;
  }
  const left = WORLD_CX - ROAM_HALF_W;
  const right = WORLD_CX + ROAM_HALF_W;
  const top = WORLD_CY - ROAM_HALF_H;
  const bottom = WORLD_CY + ROAM_HALF_H;
  const r = CORNER_RADIUS;
  let s = distance % LOOP_LENGTH;
  // Angles of the corners' arcs are on the screen (y down): growing angles turn clockwise.
  if (s < STRAIGHT_X) return setPoint(out, left + r + s, top);
  s -= STRAIGHT_X;
  if (s < CORNER_ARC) return setArcPoint(out, right - r, top + r, -HALF_PI + s / r);
  s -= CORNER_ARC;
  if (s < STRAIGHT_Y) return setPoint(out, right, top + r + s);
  s -= STRAIGHT_Y;
  if (s < CORNER_ARC) return setArcPoint(out, right - r, bottom - r, s / r);
  s -= CORNER_ARC;
  if (s < STRAIGHT_X) return setPoint(out, right - r - s, bottom);
  s -= STRAIGHT_X;
  if (s < CORNER_ARC) return setArcPoint(out, left + r, bottom - r, HALF_PI + s / r);
  s -= CORNER_ARC;
  if (s < STRAIGHT_Y) return setPoint(out, left, bottom - r - s);
  s -= STRAIGHT_Y;
  return setArcPoint(out, left + r, top + r, Math.PI + s / r);
}

function setPoint(out, x, y) {
  out[0] = x;
  out[1] = y;
}

function setArcPoint(out, centreX, centreY, angle) {
  out[0] = centreX + CORNER_RADIUS * Math.cos(angle);
  out[1] = centreY + CORNER_RADIUS * Math.sin(angle);
}

/** The camera's place this frame, reused (one call a frame). */
const CAMERA_POINT = new Float64Array(2);

/** Moves the camera along the loop from the logic worker, every tick (the camera's only writer once the scene runs). */
class RoamCameraDriver extends GameObject {
  static components = [];

  tick(dtRatio, deltaTime, accumulatedTime) {
    loopPoint((PAN_SPEED * accumulatedTime) / 1000, CAMERA_POINT);
    Camera.centerOn(CAMERA_POINT[0], CAMERA_POINT[1]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export class BunnyMarkRoamStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    // bunnyMarkStressScene's C scene (the one the sweeps run): 32-bit ids, no physics, one logic worker, no spatial grid.
    entityIdWidth: 32,
    seed: 1,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 1024, maxNeighbors: 0, noLimitFPS: false },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
      ySort: Y_SORT,
      // Room for what the view holds with its cull margin (about 1.44 x the share), not for the world.
      maxVisibleRenderables: Math.min(BUNNY_COUNT, Math.ceil(BUNNY_COUNT * VIEW_SHARE * 3) + 1024),
    },
    // preRender keeps its defaults: skipCull 'auto' culls once the world is larger than the view.
    lighting: { enabled: false },
  };

  static assets = { textures: { bunny: '/demos/img/bunny.png' } };

  static entities = [
    ...(MOVING_COUNT > 0 ? [[RoamBunny, MOVING_COUNT]] : []),
    ...(STILL_COUNT > 0 ? [[StillBunny, STILL_COUNT]] : []),
    ...(PAN_SPEED > 0 ? [[RoamCameraDriver, 1]] : []),
  ];

  create() {
    const rng = globalThis.rng;
    for (let i = 0; i < MOVING_COUNT; i++) {
      // An xy-only config rides the spawn ring (bunnyMark's way).
      RoamBunny.spawn({ x: WORLD_W * rng(), y: WORLD_H * rng() });
    }
    for (let i = 0; i < STILL_COUNT; i++) StillBunny.spawn({ x: WORLD_W * rng(), y: WORLD_H * rng() });
    Camera.setZoom(1);
    if (PAN_SPEED > 0) {
      loopPoint(0, CAMERA_POINT);
      Camera.centerOn(CAMERA_POINT[0], CAMERA_POINT[1]);
      RoamCameraDriver.spawn();
    } else {
      Camera.centerOn(WORLD_CX, WORLD_CY);
    }
  }
}

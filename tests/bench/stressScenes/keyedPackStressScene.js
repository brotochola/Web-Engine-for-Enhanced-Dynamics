import { CHURN_TICKS, PackChurner, PackMover, PackStill, PAN, SHADOWS, VIEW, WORLD } from './keyedPack/keyedPackEntities.js';

const { Scene, Camera } = WEED;

function queryNumber(key, fallback) {
  const raw = WEED.params?.get(key) ?? null;
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * `?n=`: sprites (default 150 000), all in view: the load of Pixi's keyed pack (one row each, every frame). At most
 * 1 048 573: the engine's 1 048 575 entities (DX-ENT1M) less the two classes a mix can leave at their floor of one (`?moving=1&churn=0`
 * spawns n + 2), so a capacity search (tests/bench/runCapacity.mjs) has room past the 400 000 this cap was.
 */
export const N = Math.min(1048573, Math.max(1, Math.floor(queryNumber('n', 150000))));
/** `?moving=`: the share that moves every frame (default 0.25): poses change, statics do not. */
export const MOVING = Math.min(1, Math.max(0, queryNumber('moving', 0.25)));
/** `?churn=`: the share whose tint flips every frame (default 0.01): their keys are marked, their statics go up again. */
export const CHURN = Math.min(1, Math.max(0, queryNumber('churn', 0.01)));
/** `?gbuf=1`: lighting with unshaded on, so the batch writes each instance's G-buffer words (E-387's keyed forms). */
export const GBUF = queryNumber('gbuf', 0) === 1;
/** `?bands=1`: four zIndex values, so the painter orders by zIndex and the words carry their bands. */
export const BANDS = queryNumber('bands', 0) === 1;
/** `?scale=`: each bunny's scale (default 0.25: about 7 x 9 px, so the GPU's fill stays small). */
export const SCALE = queryNumber('scale', 0.25);
/**
 * `?pack=preRender`: pre-render packs the sprites (preRender.packGpuSprites 'preRender', the scene before N-223), for
 * pre-render's split pack and, with ?gbuf=1, its G-buffer words (E-444); no keyed frame is drawn then. Default 'pixi'.
 */
export const PACK = WEED.params?.get('pack') === 'preRender' ? 'preRender' : 'pixi';
/** `?ysort=1`: renderer.ySort on, so the painter (pre-render's with ?pack=preRender, Pixi's otherwise) orders the rows by y. */
export const YSORT = queryNumber('ysort', 0) === 1;

const MOVERS = Math.floor(N * MOVING);
const CHURNERS = Math.floor(N * CHURN);
const STILLS = Math.max(0, N - MOVERS - CHURNERS);

export const stressSceneConfig = {
  requested: {
    n: N, moving: MOVING, churn: CHURN, gbuf: GBUF ? 1 : 0, bands: BANDS ? 1 : 0, scale: SCALE, pack: PACK,
    ysort: YSORT ? 1 : 0, pan: PAN ? 1 : 0, shadows: SHADOWS ? 1 : 0, churnTicks: CHURN_TICKS,
  },
};

/**
 * The keyed pack's owner scene (E-177, E-201, E-387): N small sprites fill the view, a share drifting and a share
 * changing tint every frame, so Pixi's keyed pack (pack_sprites_keyed_rows: a row per drawn sprite, the marked keys'
 * statics, with ?gbuf=1 the G-buffer words) and the pose rows' upload carry its CPU. The primary is Pixi (STEP_MS -
 * WAIT_MS); `?n=` raises it over the 6 ms floor. No physics, no spatial, no particles, no shadows.
 */
export class KeyedPackStressScene extends Scene {
  static config = {
    worldWidth: WORLD.w,
    worldHeight: WORLD.h,
    seed: 0x4b5e,
    entityIdWidth: 32,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 1024, maxNeighbors: 0, noLimitFPS: false },
    logic: { numberOfLogicWorkers: 1, noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: {
      backend: WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl',
      noLimitFPS: false,
      ySort: YSORT,
      maxVisibleRenderables: N,
    },
    // N-223: Pixi packs (keyed frames run only where Pixi packs into the render-queue memory: pixiWorker.js E-177); with
    // the default ('preRender') this scene measured pre-render's pack and never drew a keyed frame. ?pack=preRender
    // brings that pack back (E-444's measurement).
    // ?pan=1 culls (the rows in view change as the camera pans); otherwise every sprite is in view and the cull is skipped.
    preRender: { skipCull: !PAN, noLimitFPS: false, packGpuSprites: PACK, sortSprites: PACK },
    lighting: SHADOWS
      ? {
          enabled: true, shadows: true, baseAmbient: 0.5, ...(GBUF ? { unshaded: true } : {}),
          // The sun this scene has always had: 0.6° and 0.5° (written when the sun took degrees), now in radians.
          sun: {
            enabled: true, angle: (0.6 * Math.PI) / 180, elevation: (0.5 * Math.PI) / 180, intensity: 0.5,
            shadowAlpha: 0.6, dayCycle: { enabled: false },
          },
        }
      : GBUF ? { enabled: true, unshaded: true, ambient: 0.8 } : { enabled: false },
  };

  static assets = {
    textures: { bunny: '/demos/img/bunny.png' },
  };

  static entities = [
    [PackStill, Math.max(1, STILLS)],
    [PackMover, Math.max(1, MOVERS)],
    [PackChurner, Math.max(1, CHURNERS)],
  ];

  create() {
    Camera.setZoom(1);
    Camera.centerOn(WORLD.w / 2, WORLD.h / 2);
    const rng = globalThis.rng;
    const spawn = (Type, count) => {
      for (let i = 0; i < count; i++) {
        Type.spawn({ x: WORLD.w * rng(), y: WORLD.h * rng(), scale: SCALE, z: BANDS ? (i & 3) : 0 });
      }
    };
    spawn(PackStill, STILLS);
    spawn(PackMover, MOVERS);
    spawn(PackChurner, CHURNERS);
    this._panT = 0;
  }

  /** `?pan=1`: the camera circles the world's middle, a view and a half out, about once every 20 s at 60 fps. */
  update() {
    if (!PAN) return;
    this._panT += 0.005;
    Camera.centerOn(WORLD.w / 2 + VIEW.w * Math.cos(this._panT), WORLD.h / 2 + VIEW.h * Math.sin(this._panT));
  }
}

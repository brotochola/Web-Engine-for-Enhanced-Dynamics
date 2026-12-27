import { AnimatedWalker, HaloLamp, MovingWalker } from './animatedSprite/animatedWalker.js';
import {
  BACKEND, CASTERS, DIRECTIONAL, isOneOf, LAMPS, LOGIC_WORKERS, MOVING, PACK, PLAYING, SPRITES, TILED, WORLD, Y_SORT,
} from './animatedSprite/knobs.js';

const { Scene, Camera, Sun } = WEED;

/**
 * Animated sprites at their limit (E-98g, E-727): walk animations at speeds of their own (6 to 21 frames a second), every sprite
 * in view, so pre-render's queue holds the same rows from frame to frame (its persist path) while a fifth of the sprites shows
 * another frame of its walk in every drawn one. The GPU picks those frames; the CPU keeps them for its own readers, which the
 * knobs bring in one by one. Left alone the scene is the one of its first sittings: 100 000 sprites that never move.
 *
 * `?sprites=` how many (default 100 000, at most 500 000).
 * How many of them, each `0`, `1`, `half`, `all` or a number:
 * - `?playing=` (default all) whose animation runs; the rest hold their first frame.
 * - `?moving=` (default 0) that also walk across the world, in straight lines.
 * - `?tiled=` (default 0) whose picture repeats: the GPU's record of an animation has no room for that, so the CPU gives their
 *   frame.
 * - `?shadows=` (default 0) that cast the sun's shadow, of the frame they show. Past some 20 000 the GPU is the limit.
 * `?lamps=` (default 0, at most 4096) lights with a halo, whose rows share the sprites' queue.
 * `?ysort=1` painter's order by y: a sort key a row.
 * `?directional=1` DirectionalSprite picks the walk from the way each one faces; the moving ones walk curves, so some turn in
 *   every frame, and a frame in which a sprite changes animation is not a persist one.
 * `?backend=webgpu` (default webgl), `?pack=pixi|preRender` (default the engine's), `?logic=` (default 1, at most 4).
 *
 * Owner: pre-render, then Pixi. Counts: `expected` on the scene, which tests/bench/animatedSpriteCheck.mjs holds against the rows
 * pre-render rewrote a frame.
 */
export { SPRITES };

export const stressSceneConfig = {
  requested: {
    sprites: SPRITES, playing: PLAYING, moving: MOVING, tiled: TILED, shadows: CASTERS, lamps: LAMPS, ysort: Y_SORT ? 1 : 0,
    directional: DIRECTIONAL ? 1 : 0, backend: BACKEND, pack: PACK ?? 'default', logic: LOGIC_WORKERS,
  },
};

const lighting = CASTERS === 0 && LAMPS === 0
  ? { enabled: false }
  : {
      enabled: true,
      baseAmbient: 0.3,
      resolution: 0.5,
      shadows: CASTERS > 0,
      maxLights: Math.max(64, LAMPS),
      sun: { enabled: CASTERS > 0, intensity: 0.8, shadowAlpha: 0.7, dayCycle: { enabled: false } },
    };

export class AnimatedSpriteStressScene extends Scene {
  static config = {
    worldWidth: WORLD.w,
    worldHeight: WORLD.h,
    seed: 0xa11e,
    entityIdWidth: 32,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 1024, maxNeighbors: 0, noLimitFPS: false },
    logic: { numberOfLogicWorkers: LOGIC_WORKERS, noLimitFPS: false },
    physics: { enabled: false, gravity: { x: 0, y: 0 }, noLimitFPS: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    // A lamp is two rows: its sprite and its halo.
    renderer: { backend: BACKEND, noLimitFPS: false, ySort: Y_SORT, maxVisibleRenderables: SPRITES + 2 * LAMPS },
    preRender: { skipCull: true, noLimitFPS: false, ...(PACK !== null ? { packGpuSprites: PACK, sortSprites: PACK } : {}) },
    lighting,
  };

  static assets = {
    spritesheets: {
      civil1: { json: '/demos/img/civil1.json', png: '/demos/img/civil1.png' },
    },
  };

  static entities = [
    ...(MOVING < SPRITES ? [[AnimatedWalker, SPRITES - MOVING]] : []),
    ...(MOVING > 0 ? [[MovingWalker, MOVING]] : []),
    ...(LAMPS > 0 ? [[HaloLamp, LAMPS]] : []),
  ];

  create() {
    const { w, h } = WORLD;
    Camera.setZoom(1);
    Camera.centerOn(w / 2, h / 2);
    const rng = globalThis.rng;
    /** The frames all the walkers' clocks go through in a second, together. */
    let framesPerSecond = 0;
    for (let i = 0; i < SPRITES; i++) {
      const moves = i >= SPRITES - MOVING;
      const plays = isOneOf(i, PLAYING, SPRITES);
      const walker = { x: w * rng(), y: h * rng(), walk: (rng() * 4) | 0, animSpeed: 0.1 + rng() * 0.25 };
      if (plays) framesPerSecond += walker.animSpeed * 60;
      else walker.animSpeed = 0;
      walker.tiled = isOneOf(i, TILED, SPRITES);
      walker.casts = isOneOf(i, CASTERS, SPRITES);
      if (moves) {
        walker.pace = 0.5 + rng();
        walker.turn = (rng() - 0.5) * 0.04;
      }
      (moves ? MovingWalker : AnimatedWalker).spawn(walker);
    }
    for (let k = 0; k < LAMPS; k++) HaloLamp.spawn({ x: w * rng(), y: h * rng() });
    if (CASTERS > 0) Sun.setTimeOfDay(16);
    this.expected = { sprites: SPRITES, playing: PLAYING, moving: MOVING, tiled: TILED, framesPerSecond };
  }
}
